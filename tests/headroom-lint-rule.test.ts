import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');
const OXLINT = resolve(ROOT, 'node_modules/.bin/oxlint');
const PLUGIN_PATH = resolve(ROOT, 'scripts/oxlint-headroom-plugin.mjs');

function lintFixture(relativePath: string, code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'progger-headroom-lint-'));
  try {
    const configPath = join(dir, 'oxlint.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        jsPlugins: [PLUGIN_PATH],
        rules: {
          'progger-headroom/no-live-headroom-fixture': 'error',
        },
      }),
    );
    const file = join(dir, relativePath);
    mkdirSync(resolve(file, '..'), { recursive: true });
    writeFileSync(file, code);
    const run = spawnSync(OXLINT, ['-c', configPath, file], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    return {
      status: run.status,
      output: `${run.stdout}${run.stderr}`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void test('.oxlintrc.json wires progger-headroom/no-live-headroom-fixture as an error', () => {
  const config = JSON.parse(
    readFileSync(resolve(ROOT, '.oxlintrc.json'), 'utf8'),
  ) as {
    jsPlugins?: string[];
    rules?: Record<string, string>;
  };
  assert.ok(
    config.jsPlugins?.includes('./scripts/oxlint-headroom-plugin.mjs'),
    'missing headroom oxlint plugin in .oxlintrc.json',
  );
  assert.equal(
    config.rules?.['progger-headroom/no-live-headroom-fixture'],
    'error',
  );
});

void test('progger-headroom/no-live-headroom-fixture flags unit tests reading headroom-worst.json (literal, regex, or concat)', () => {
  const direct = lintFixture(
    'tests/sample-offset.test.ts',
    [
      "import { readFileSync } from 'node:fs';",
      "export const raw = readFileSync(new URL('./fixtures/headroom-worst.json', import.meta.url), 'utf8');",
    ].join('\n'),
  );
  assert.notEqual(direct.status, 0);
  assert.match(direct.output, /progger-headroom\(no-live-headroom-fixture\)/);
  assert.match(direct.output, /headroom-timing-grid\.json/);

  const concat = lintFixture(
    'tests/sample-concat.test.ts',
    "export const p = './fixtures/' + 'headroom-worst' + '.json';\n",
  );
  assert.notEqual(concat.status, 0);
  assert.match(concat.output, /progger-headroom\(no-live-headroom-fixture\)/);

  const regex = lintFixture(
    'tests/sample-regex.test.ts',
    'export const re = /headroom-worst\\.json/;\n',
  );
  assert.notEqual(regex.status, 0);
  assert.match(regex.output, /progger-headroom\(no-live-headroom-fixture\)/);
});

void test('progger-headroom/no-live-headroom-fixture allows frozen fixtures, drone-peak, and workflow YAML regexes', () => {
  const frozen = lintFixture(
    'tests/sample-offset.test.ts',
    [
      "import { readFileSync } from 'node:fs';",
      "export const raw = readFileSync(new URL('./fixtures/headroom-timing-grid.json', import.meta.url), 'utf8');",
    ].join('\n'),
  );
  assert.equal(frozen.status, 0, frozen.output);

  const dronePeak = lintFixture(
    'tests/drone-peak.test.ts',
    "export const url = new URL('./fixtures/headroom-worst.json', import.meta.url);\n",
  );
  assert.equal(dronePeak.status, 0, dronePeak.output);

  const workflowRegex = lintFixture(
    'tests/headroom-workflow.test.ts',
    'export const ok = /scripts\\/headroom-fixture-changed\\.ts tests\\/fixtures\\/headroom-worst\\.json/.test("");\n',
  );
  assert.equal(workflowRegex.status, 0, workflowRegex.output);

  const workflowRead = lintFixture(
    'tests/headroom-workflow.test.ts',
    "export const bad = new URL('./fixtures/headroom-worst.json', import.meta.url);\n",
  );
  assert.notEqual(workflowRead.status, 0);
  assert.match(
    workflowRead.output,
    /progger-headroom\(no-live-headroom-fixture\)/,
  );
});

void test('progger-headroom/no-live-headroom-fixture flags each pinned-value pattern in headroom-live-fixture.test.ts individually', () => {
  const regexShift = lintFixture(
    'tests/headroom-live-fixture.test.ts',
    'export const ok = /"noteShifts": \\[0, -0\\.016\\]/.test("");\n',
  );
  assert.notEqual(regexShift.status, 0, 'escaped regex noteShifts should fail');
  assert.match(regexShift.output, /value-agnostic/);

  const arrayShift = lintFixture(
    'tests/headroom-live-fixture.test.ts',
    [
      'export function check(assert: { deepEqual: (a: unknown, b: unknown) => void }, item: { noteShifts: number[] }) {',
      '  assert.deepEqual(item.noteShifts, [-0.02, 0.02]);',
      '}',
    ].join('\n'),
  );
  assert.notEqual(arrayShift.status, 0, 'deepEqual on noteShifts should fail');
  assert.match(arrayShift.output, /value-agnostic/);

  const chordShift = lintFixture(
    'tests/headroom-live-fixture.test.ts',
    [
      'export function check(assert: { equal: (a: unknown, b: unknown) => void }, item: { chordShift: number }) {',
      '  assert.equal(item.chordShift, -0.004);',
      '}',
    ].join('\n'),
  );
  assert.notEqual(chordShift.status, 0, 'equal on chordShift should fail');
  assert.match(chordShift.output, /value-agnostic/);

  const caseIdentity = lintFixture(
    'tests/headroom-live-fixture.test.ts',
    [
      'export function check(rows: Array<{ mode: string }>) {',
      "  return rows.some((row) => row.mode === 'Locrian');",
      '}',
    ].join('\n'),
  );
  assert.notEqual(caseIdentity.status, 0, 'case identity literal should fail');
  assert.match(caseIdentity.output, /value-agnostic/);

  const rootCompare = lintFixture(
    'tests/headroom-live-fixture.test.ts',
    [
      'export function check(rows: Array<{ root: string }>) {',
      "  return rows.some((row) => row.root === 'C');",
      '}',
    ].join('\n'),
  );
  assert.notEqual(rootCompare.status, 0, 'root comparison should fail');
  assert.match(rootCompare.output, /value-agnostic/);
});

void test('progger-headroom/no-live-headroom-fixture allows structural checks in headroom-live-fixture.test.ts', () => {
  const result = lintFixture(
    'tests/headroom-live-fixture.test.ts',
    [
      "import { readFileSync } from 'node:fs';",
      "const raw = readFileSync(new URL('./fixtures/headroom-worst.json', import.meta.url), 'utf8');",
      'export const compact = /"noteShifts": \\[-?\\d+(?:\\.\\d+)?(?:, -?\\d+(?:\\.\\d+)?)*\\]/.test(raw);',
    ].join('\n'),
  );
  assert.equal(result.status, 0, result.output);
});
