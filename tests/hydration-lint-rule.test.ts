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
          'progger/no-action-retry-loop': 'error',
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

void test('progger/no-action-retry-loop flags ad-hoc try/catch, .catch(), and 2-arg .then() retry loops in browser tests', () => {
  const tryCatchLoop = lintFixture(
    'tests/retry-loop.test.ts',
    [
      "import { gotoApp } from './app-page.ts';",
      'export async function run(page: { getByRole: (...args: unknown[]) => any; keyboard: { press: (k: string) => Promise<void> } }) {',
      '  void gotoApp;',
      "  const jump = page.getByRole('combobox', { name: 'Jump to fret' });",
      "  const openOption = page.getByRole('option', { name: 'Open', exact: true });",
      '  for (let attempt = 0; attempt < 4; attempt += 1) {',
      '    try {',
      '      await jump.scrollIntoViewIfNeeded();',
      '      await jump.click();',
      "      await openOption.waitFor({ state: 'visible', timeout: 2000 });",
      '      await openOption.click();',
      '      break;',
      '    } catch {',
      "      await page.keyboard.press('Escape').catch(() => {});",
      '    }',
      '  }',
      '}',
    ].join('\n'),
  );
  assert.notEqual(tryCatchLoop.status, 0);
  assert.match(tryCatchLoop.output, /progger\(no-action-retry-loop\)/);
  assert.match(tryCatchLoop.output, /selectOption\/searchOption/);

  const promiseCatchLoop = lintFixture(
    'tests/retry-catch.test.ts',
    [
      "import type { Page } from 'playwright';",
      'export async function run(_page: Page, button: { click: () => Promise<void> }) {',
      '  let tries = 0;',
      '  while (tries < 3) {',
      '    tries += 1;',
      '    const ok = await button.click().then(() => true, () => false);',
      '    if (ok) break;',
      '  }',
      '}',
    ].join('\n'),
  );
  assert.notEqual(promiseCatchLoop.status, 0);
  assert.match(promiseCatchLoop.output, /progger\(no-action-retry-loop\)/);

  const helperRetryLoop = lintFixture(
    'tests/retry-helper.test.ts',
    [
      "import * as appPage from './app-page.ts';",
      'export async function run(page: never) {',
      '  for (let attempt = 0; attempt < 3; attempt += 1) {',
      '    try {',
      '      await appPage.waitForHydrated(page);',
      '      return;',
      '    } catch {',
      '      // retry',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  );
  assert.notEqual(helperRetryLoop.status, 0);
  assert.match(helperRetryLoop.output, /progger\(no-action-retry-loop\)/);

  const chainedThenCatch = lintFixture(
    'tests/retry-chain.test.ts',
    [
      "import { gotoApp } from './app-page.ts';",
      'export async function run(button: { click: () => Promise<void> }) {',
      '  void gotoApp;',
      '  for (let i = 0; i < 3; i += 1) {',
      '    await Promise.resolve().then(() => button.click()).catch(() => {});',
      '  }',
      '}',
    ].join('\n'),
  );
  assert.notEqual(chainedThenCatch.status, 0);
  assert.match(chainedThenCatch.output, /progger\(no-action-retry-loop\)/);
});

void test('progger/no-action-retry-loop allows phrase re-roll loops, diagnostic rethrows, and pure unit tests', () => {
  const validBrowser = lintFixture(
    'tests/valid-loops.test.ts',
    [
      "import { gotoApp } from './app-page.ts';",
      'export async function run(page: { locator: (s: string) => { click: () => Promise<void>; count: () => Promise<number> } }) {',
      '  void gotoApp;',
      '  for (let attempt = 0; attempt < 6; attempt += 1) {',
      "    if ((await page.locator('.chromatic').count()) > 0) break;",
      "    await page.locator('.deck-key-new').click();",
      '  }',
      '  for (const selector of [".a", ".b"]) {',
      '    try {',
      '      await page.locator(selector).click();',
      '    } catch (error) {',
      '      console.error(selector);',
      '      throw error;',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  );
  assert.equal(validBrowser.status, 0, validBrowser.output);

  const pureUnitTest = lintFixture(
    'tests/unit-fill.test.ts',
    [
      'export function run(buffers: Float32Array[]) {',
      '  for (const buf of buffers) {',
      '    try {',
      '      buf.fill(0);',
      '    } catch {',
      '      continue;',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  );
  assert.equal(pureUnitTest.status, 0, pureUnitTest.output);
});
