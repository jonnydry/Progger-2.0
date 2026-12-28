import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { drivesBrowser } from '../scripts/run-tests.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TESTS_DIR = join(ROOT, 'tests');
const HELPERS_FILE = join(TESTS_DIR, 'phrase-panel-helpers.ts');

function loadSharedHelperNames(): Set<string> {
  const source = readFileSync(HELPERS_FILE, 'utf8');
  const sf = ts.createSourceFile(
    'tests/phrase-panel-helpers.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names = new Set<string>();
  for (const stmt of sf.statements) {
    const exported =
      ts.canHaveModifiers(stmt) &&
      ts
        .getModifiers(stmt)
        ?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      names.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) names.add(decl.name.text);
      }
    }
  }
  return names;
}

const SHARED_HELPER_NAMES = loadSharedHelperNames();
const CORE_PHRASE_PANEL_TESTS = [
  'tests/phrase-history-panel.test.ts',
  'tests/phrase-queue-panel.test.ts',
  'tests/phrase-panel-loop.test.ts',
];

function browserTestFiles(): string[] {
  return readdirSync(TESTS_DIR)
    .filter(
      (name) =>
        name.endsWith('.test.ts') && name !== 'phrase-test-helpers.test.ts',
    )
    .sort()
    .map((name) => join(TESTS_DIR, name))
    .filter((file) => drivesBrowser(file));
}

function isSimpleStatement(stmt: ts.Statement): boolean {
  return (
    ts.isExpressionStatement(stmt) ||
    ts.isVariableStatement(stmt) ||
    ts.isReturnStatement(stmt)
  );
}

function walkShallow(node: ts.Node, visit: (current: ts.Node) => boolean) {
  if (visit(node)) return;
  ts.forEachChild(node, (child) => {
    if (
      ts.isBlock(child) ||
      ts.isFunctionLike(child) ||
      ts.isIfStatement(child) ||
      ts.isTryStatement(child) ||
      ts.isIterationStatement(child, false)
    ) {
      return;
    }
    walkShallow(child, visit);
  });
}

function isNewPhraseClickStatement(stmt: ts.Statement): boolean {
  if (!isSimpleStatement(stmt)) return false;
  let found = false;
  walkShallow(stmt, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'click'
    ) {
      const targetText = node.expression.expression.getText();
      if (
        /['"`]New phrase['"`]|\/New phrase\/|\.deck-key-new/.test(targetText)
      ) {
        found = true;
        return true;
      }
    }
    return false;
  });
  return found;
}

function settlesPhraseState(
  stmt: ts.Statement,
  changedNames: Set<string>,
): boolean {
  if (!isSimpleStatement(stmt)) return false;
  let settled = false;
  walkShallow(stmt, (node) => {
    if (ts.isCallExpression(node)) {
      if (
        ts.isIdentifier(node.expression) &&
        changedNames.has(node.expression.text)
      ) {
        settled = true;
        return true;
      }
      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        if (
          method === 'seedChangedFrom' ||
          method === 'waitForFunction' ||
          method === 'waitFor' ||
          method === 'waitForSelector'
        ) {
          settled = true;
          return true;
        }
      }
    }
    return false;
  });
  return settled;
}

function readsOneShotSeed(
  stmt: ts.Statement,
  seedOfNames: Set<string>,
): boolean {
  if (!isSimpleStatement(stmt)) return false;
  let found = false;
  walkShallow(stmt, (node) => {
    if (ts.isCallExpression(node)) {
      if (
        ts.isIdentifier(node.expression) &&
        seedOfNames.has(node.expression.text)
      ) {
        found = true;
        return true;
      }
      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        if (method === 'seedOf') {
          found = true;
          return true;
        }
        if (
          method === 'inputValue' &&
          node.expression.expression.getText().includes('.phrase-seed')
        ) {
          found = true;
          return true;
        }
      }
    }
    return false;
  });
  return found;
}

function isInlineBar2WindowWait(node: ts.CallExpression): boolean {
  if (
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== 'waitForFunction'
  ) {
    return false;
  }
  const fnArg = node.arguments[0];
  if (!fnArg) return false;
  const text = fnArg.getText();
  const hasLeftWindow = /\bstyle\.left\b|\bparseFloat\b/.test(text);
  if (!hasLeftWindow) return false;

  const hasPlayhead =
    text.includes('phrasePlayhead') || text.includes('data-phrase-playhead');
  if (!hasPlayhead) return false;

  const checksBar1 =
    /(?:===|!==|==|!=)\s*['"`]?1['"`]?(?:\b|$)|data-phrase-playhead=['"]1['"]/.test(
      text,
    );
  const checksBar2 =
    /(?:===|!==|==|!=)\s*['"`]?2['"`]?(?:\b|$)|data-phrase-playhead=['"]2['"]/.test(
      text,
    );
  return checksBar2 && !checksBar1;
}

function inspectPhrasePanelTest(source: string, filename: string) {
  const sf = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let importsSharedHelpers = false;
  const duplicatedHelpers: string[] = [];
  const unsettledSeedOfLines: number[] = [];
  const inlineBar2WaitLines: number[] = [];
  const seedOfNames = new Set<string>(['seedOf']);
  const seedChangedNames = new Set<string>(['seedChangedFrom']);

  function lineOf(node: ts.Node): number {
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  }

  function visit(node: ts.Node) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.importClause &&
      node.importClause.phaseModifier !== ts.SyntaxKind.TypeKeyword
    ) {
      const spec = node.moduleSpecifier.text;
      if (
        spec === './phrase-panel-helpers.ts' ||
        spec === './phrase-panel-helpers'
      ) {
        const bindings = node.importClause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) {
          importsSharedHelpers = true;
        } else if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (el.isTypeOnly) continue;
            importsSharedHelpers = true;
            const imported = el.propertyName?.text ?? el.name.text;
            if (imported === 'seedOf') seedOfNames.add(el.name.text);
            if (imported === 'seedChangedFrom') {
              seedChangedNames.add(el.name.text);
            }
          }
        }
      }
    }

    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      SHARED_HELPER_NAMES.has(node.name.text)
    ) {
      duplicatedHelpers.push(node.name.text);
    }

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (
        SHARED_HELPER_NAMES.has(node.name.text) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer))
      ) {
        duplicatedHelpers.push(node.name.text);
      }
    }

    if (ts.isBlock(node)) {
      let pendingNewPhrase = false;
      for (const stmt of node.statements) {
        if (isNewPhraseClickStatement(stmt)) {
          pendingNewPhrase = true;
          continue;
        }
        if (pendingNewPhrase) {
          if (settlesPhraseState(stmt, seedChangedNames)) {
            pendingNewPhrase = false;
            continue;
          }
          if (readsOneShotSeed(stmt, seedOfNames)) {
            unsettledSeedOfLines.push(lineOf(stmt));
            pendingNewPhrase = false;
            continue;
          }
          if (!isSimpleStatement(stmt)) {
            pendingNewPhrase = false;
          }
        }
      }
    }

    if (ts.isCallExpression(node) && isInlineBar2WindowWait(node)) {
      inlineBar2WaitLines.push(lineOf(node));
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return {
    importsSharedHelpers,
    duplicatedHelpers,
    unsettledSeedOfLines,
    inlineBar2WaitLines,
  };
}

void test('AST guard detects duplicated helpers (function or arrow), separated one-shot seedOf races, and inline Bar-2 waits', () => {
  assert.ok(SHARED_HELPER_NAMES.has('playLooping'));
  assert.ok(SHARED_HELPER_NAMES.has('seedChangedFrom'));

  const bad = inspectPhrasePanelTest(
    `import { type Page } from './phrase-panel-helpers.ts';
const seedOf = async (page: Page) => page.locator('.phrase-seed input').inputValue();
async function run(page: Page) {
  await page.getByRole('button', { name: 'New phrase' }).click();
  const notes = await phraseNotes(page);
  const nextSeed = await seedOf(page);
  await page.waitForFunction(() => {
    const head = document.querySelector<HTMLElement>('[data-phrase-playhead]');
    if (head?.dataset.phrasePlayhead !== '2') return false;
    return Number.parseFloat(head.style.left) < 40;
  });
  return { notes, nextSeed };
}`,
    'tests/sample-panel.test.ts',
  );
  assert.equal(bad.importsSharedHelpers, false);
  assert.deepEqual(bad.duplicatedHelpers, ['seedOf']);
  assert.deepEqual(bad.unsettledSeedOfLines, [6]);
  assert.deepEqual(bad.inlineBar2WaitLines, [7]);

  const good = inspectPhrasePanelTest(
    `import { seedOf as readSeed, seedChangedFrom } from './phrase-panel-helpers.ts';
async function run(page) {
  const before = await readSeed(page);
  if (before) {
    await page.getByRole('button', { name: 'New phrase' }).click();
    await seedChangedFrom(page, before);
  }
  const settled = await readSeed(page);
  return settled;
}`,
    'tests/good-panel.test.ts',
  );
  assert.equal(good.importsSharedHelpers, true);
  assert.deepEqual(good.duplicatedHelpers, []);
  assert.deepEqual(good.unsettledSeedOfLines, []);
  assert.deepEqual(good.inlineBar2WaitLines, []);
});

void test('browser tests share tests/phrase-panel-helpers.ts and avoid one-shot seedOf and Bar-2 playhead timing races', () => {
  const files = browserTestFiles();
  const importedBy = new Set<string>();
  const failures: string[] = [];
  for (const file of files) {
    const rel = relative(ROOT, file).split(sep).join('/');
    const source = readFileSync(file, 'utf8');
    const report = inspectPhrasePanelTest(source, rel);
    if (report.importsSharedHelpers) importedBy.add(rel);
    if (report.duplicatedHelpers.length > 0) {
      failures.push(
        `${rel}: duplicates shared phrase helpers (${report.duplicatedHelpers.join(', ')}); import from ./phrase-panel-helpers.ts`,
      );
    }
    if (report.unsettledSeedOfLines.length > 0) {
      failures.push(
        `${rel}: reads seedOf() after "New phrase" without seedChangedFrom() (lines ${report.unsettledSeedOfLines.join(', ')})`,
      );
    }
    if (report.inlineBar2WaitLines.length > 0) {
      failures.push(
        `${rel}: inlines Bar-2 phrasePlayhead window wait (lines ${report.inlineBar2WaitLines.join(', ')}); use playLooping() from ./phrase-panel-helpers.ts`,
      );
    }
  }
  for (const rel of CORE_PHRASE_PANEL_TESTS) {
    if (!importedBy.has(rel)) {
      failures.push(
        `${rel}: must import shared phrase-panel helpers from ./phrase-panel-helpers.ts`,
      );
    }
  }
  assert.deepEqual(failures, []);
});
