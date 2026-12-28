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
const PLUGIN_PATH = resolve(ROOT, 'scripts/oxlint-a11y-plugin.mjs');

function lintFixture(relativePath: string, code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'progger-a11y-lint-'));
  try {
    const configPath = join(dir, 'oxlint.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        jsPlugins: [PLUGIN_PATH],
        rules: {
          'progger-a11y/valid-combobox-popup': 'error',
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

void test('.oxlintrc.json wires progger-a11y/valid-combobox-popup as an error', () => {
  const config = JSON.parse(
    readFileSync(resolve(ROOT, '.oxlintrc.json'), 'utf8'),
  ) as {
    jsPlugins?: string[];
    rules?: Record<string, string>;
  };
  assert.ok(
    config.jsPlugins?.includes('./scripts/oxlint-a11y-plugin.mjs'),
    'missing a11y oxlint plugin in .oxlintrc.json',
  );
  assert.equal(config.rules?.['progger-a11y/valid-combobox-popup'], 'error');
});

void test('progger-a11y/valid-combobox-popup rejects PR #122 section + aria-pressed button combobox pattern', () => {
  const broken = lintFixture(
    'components/broken-combobox.tsx',
    `export function Broken({ activeId }: { activeId?: string }) {
  return (
    <div>
      <input
        role="combobox"
        aria-expanded="true"
        aria-controls="quick-ref-options-list"
        aria-activedescendant={activeId}
      />
      <section id="quick-ref-options-list" aria-label="Matching scales">
        <button id="opt-dorian" type="button" aria-pressed={true}>
          Dorian
        </button>
      </section>
    </div>
  );
}
`,
  );
  assert.notEqual(broken.status, 0);
  assert.match(broken.output, /progger-a11y\(valid-combobox-popup\)/);
  assert.match(broken.output, /role="listbox"/);
  assert.match(broken.output, /aria-selected instead of aria-pressed/);
  assert.match(broken.output, /contains no descendant with role="option"/);
});

void test('progger-a11y/valid-combobox-popup catches conditional aria-controls, duplicate IDs, clickable divs, and semantic <p> inside listbox', () => {
  const conditionalBroken = lintFixture(
    'components/conditional.tsx',
    `export function Cond({ open }: { open: boolean }) {
  return (
    <div>
      <input role="combobox" aria-expanded={open} aria-controls={open ? 'opts' : undefined} />
      <section id="opts"><button type="button">Dorian</button></section>
    </div>
  );
}
`,
  );
  assert.notEqual(conditionalBroken.status, 0);
  assert.match(conditionalBroken.output, /role="listbox"/);

  const duplicateIds = lintFixture(
    'components/duplicate-ids.tsx',
    `export function BrokenFirst() {
  return (
    <div>
      <input role="combobox" aria-expanded="true" aria-controls="opts" />
      <section id="opts" />
    </div>
  );
}
export function ValidSecond() {
  return (
    <div>
      <input role="combobox" aria-expanded="true" aria-controls="opts" />
      <div id="opts" role="listbox">
        <button type="button" role="option" aria-selected={true}>A</button>
      </div>
    </div>
  );
}
`,
  );
  assert.notEqual(duplicateIds.status, 0);
  assert.match(duplicateIds.output, /not <section>/);

  const badChildren = lintFixture(
    'components/bad-children.tsx',
    `export function BadChildren({ onPick }: { onPick: () => void }) {
  return (
    <div>
      <input role="combobox" aria-expanded="true" aria-controls="choices" />
      <div id="choices" role="listbox">
        <p>Empty state</p>
        <div onClick={onPick}>Dorian</div>
        <button type="button" role="option">Missing selected</button>
      </div>
    </div>
  );
}
`,
  );
  assert.notEqual(badChildren.status, 0);
  assert.match(badChildren.output, /<p> inside combobox listbox/);
  assert.match(badChildren.output, /Interactive <div> inside combobox listbox/);
  assert.match(badChildren.output, /must declare aria-selected/);
});

void test('progger-a11y/valid-combobox-popup accepts valid listbox, custom Base UI wrappers, spreads, and grid popups', () => {
  const valid = lintFixture(
    'components/valid-combobox.tsx',
    `declare const Combobox: { List: (props: { id: string; children?: unknown }) => unknown; Item: (props: { children?: unknown }) => unknown };
export function Valid({ activeId, open, spreadProps }: { activeId?: string; open: boolean; spreadProps: Record<string, unknown> }) {
  return (
    <div>
      <input
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? 'quick-ref-options-list' : undefined}
        aria-activedescendant={activeId}
      />
      <div id="quick-ref-options-list" role="listbox" aria-label="Matching scales">
        <div role="group" aria-labelledby="group-0">
          <div id="group-0" role="presentation">Modes</div>
          <button id="opt-dorian" type="button" role="option" tabIndex={-1} aria-selected={true}>
            Dorian
          </button>
        </div>
      </div>

      <input role="combobox" aria-expanded="true" aria-controls="custom-popup" aria-activedescendant={activeId} />
      <Combobox.List id="custom-popup">
        <Combobox.Item>Dorian</Combobox.Item>
      </Combobox.List>

      <input role="combobox" aria-expanded="true" aria-controls="spread-popup" />
      <div id="spread-popup" {...spreadProps} />

      <input role="combobox" aria-expanded="true" aria-controls="grid-popup" aria-activedescendant={activeId} />
      <table id="grid-popup" role="grid">
        <tbody>
          <tr>
            <td><button type="button" aria-pressed={true}>Toggle</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
`,
  );
  assert.equal(valid.status, 0, valid.output);
});
