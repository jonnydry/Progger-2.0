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
const PLUGIN_PATH = resolve(ROOT, 'scripts/oxlint-hydration-plugin.mjs');

function lintFixture(relativePath: string, code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'progger-hydration-lint-'));
  try {
    const configPath = join(dir, 'oxlint.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        jsPlugins: [PLUGIN_PATH],
        rules: {
          'progger/no-react-internals': 'error',
          'progger/hydrated-app-navigation': 'error',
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

void test('app/page.tsx sets documentElement.dataset.hydrated on client mount', () => {
  const source = readFileSync(resolve(ROOT, 'app/page.tsx'), 'utf8');
  assert.match(
    source,
    /document\.documentElement\.dataset\.hydrated\s*=\s*'true'/,
  );
});

void test('progger/hydrated-app-navigation flags raw goto/reload including computed and namespace imports', () => {
  const acquire = `${'acquire'}DevServer`;
  const named = lintFixture(
    'tests/sample.test.ts',
    [
      `import { ${acquire} } from './dev-server.ts';`,
      'export async function run(page: { goto: (u: string) => Promise<void>; reload: () => Promise<void> }) {',
      `  const server = await ${acquire}();`,
      '  await page.goto(server.origin);',
      "  await page['reload']();",
      '}',
    ].join('\n'),
  );
  assert.notEqual(named.status, 0);
  assert.match(named.output, /progger\(hydrated-app-navigation\)/);
  assert.match(named.output, /gotoApp\(\)/);
  assert.match(named.output, /reloadApp\(\)/);

  const namespaced = lintFixture(
    'tests/ns.test.ts',
    [
      "import * as ds from './dev-server.ts';",
      'export async function run(page: { goto: (u: string) => Promise<void> }) {',
      '  await page.goto(String(ds));',
      '}',
    ].join('\n'),
  );
  assert.notEqual(namespaced.status, 0);
  assert.match(namespaced.output, /progger\(hydrated-app-navigation\)/);

  const helper = lintFixture(
    'tests/custom-helper.ts',
    [
      'export async function open(page: { goto: (u: string) => Promise<void> }, url: string) {',
      '  await page.goto(url);',
      '}',
    ].join('\n'),
  );
  assert.notEqual(helper.status, 0);
  assert.match(helper.output, /progger\(hydrated-app-navigation\)/);
});

void test('progger/hydrated-app-navigation allows gotoApp/reloadApp, browser location.reload, and non-app probes', () => {
  const acquire = `${'acquire'}DevServer`;
  const valid = lintFixture(
    'tests/valid.test.ts',
    [
      `import { ${acquire} } from './dev-server.ts';`,
      "import { gotoApp, reloadApp } from './app-page.ts';",
      'export async function run(page: { evaluate: (fn: () => void) => Promise<void> }) {',
      `  const server = await ${acquire}();`,
      '  await gotoApp(page as never, server.origin);',
      '  await reloadApp(page as never);',
      '  await page.evaluate(() => window.location.reload());',
      '}',
    ].join('\n'),
  );
  assert.equal(valid.status, 0, valid.output);

  const probe = lintFixture(
    'tests/probe.test.ts',
    [
      'export async function run(page: { goto: (u: string) => Promise<void> }) {',
      "  await page.goto('http://127.0.0.1:9999/');",
      '}',
    ].join('\n'),
  );
  assert.equal(probe.status, 0, probe.output);
});

void test('progger/no-react-internals flags string, regex, template, and member React DOM probes', () => {
  const reactProps = ['__', 'reactProps'].join('');
  const reactEvents = ['__', 'reactEvents'].join('');
  const result = lintFixture(
    'tests/react-internals.test.ts',
    [
      'export function check(node: Record<string, unknown>) {',
      `  const a = Object.keys(node).some((key) => key.startsWith("${reactProps}"));`,
      `  const b = Object.keys(node).some((key) => /${reactEvents}/.test(key));`,
      '  return a || b;',
      '}',
    ].join('\n'),
  );
  assert.notEqual(result.status, 0);
  assert.match(result.output, /progger\(no-react-internals\)/);
  assert.match(result.output, /waitForHydrated\/gotoApp/);
});
