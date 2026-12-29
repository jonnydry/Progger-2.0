import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  MODAL_FOCUSABLE_SELECTOR,
  focusModalTab,
  modalFocusMove,
} from '../lib/modal-dialog.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOOK_FILE = 'components/use-modal-dialog.ts';

function uiSourceFiles(): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(full);
    }
  }
  walk(join(ROOT, 'app'));
  walk(join(ROOT, 'components'));
  return out.sort();
}

function staticStringValue(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function isAriaModalTrue(attr: ts.JsxAttribute): boolean {
  if (!ts.isIdentifier(attr.name) || attr.name.text !== 'aria-modal') {
    return false;
  }
  if (!attr.initializer) return true;
  if (ts.isStringLiteral(attr.initializer)) {
    return attr.initializer.text === 'true';
  }
  if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
    const expr = attr.initializer.expression;
    if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
    return staticStringValue(expr) === 'true';
  }
  return false;
}

function isUseModalDialogSource(specifier: string): boolean {
  return (
    specifier === '@/components/use-modal-dialog' ||
    specifier === '@/components/use-modal-dialog.ts' ||
    /(?:^|\/)use-modal-dialog(?:\.ts)?$/.test(specifier)
  );
}

function isTraySource(specifier: string): boolean {
  return (
    specifier === '@/lib/tray' ||
    specifier === '@/lib/tray.ts' ||
    /(?:^|\/)tray(?:\.ts)?$/.test(specifier)
  );
}

function inspectUiSource(source: string, filename: string) {
  const sf = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let hasAriaModal = false;
  let managesInert = false;
  let duplicatesFocusableSelector = false;
  let importsLegacyTrayFocus = false;
  const modalHookNames = new Set<string>();
  const modalHookNamespaces = new Set<string>();
  let callsModalHook = false;

  function visit(node: ts.Node) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.importClause &&
      node.importClause.phaseModifier !== ts.SyntaxKind.TypeKeyword
    ) {
      const from = node.moduleSpecifier.text;
      const bindings = node.importClause.namedBindings;
      if (isUseModalDialogSource(from) && bindings) {
        if (ts.isNamespaceImport(bindings)) {
          modalHookNamespaces.add(bindings.name.text);
        } else if (ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (el.isTypeOnly) continue;
            const imported = el.propertyName?.text ?? el.name.text;
            if (imported === 'useModalDialog') {
              modalHookNames.add(el.name.text);
            }
          }
        }
      }
      if (isTraySource(from) && bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (el.isTypeOnly) continue;
          const imported = el.propertyName?.text ?? el.name.text;
          if (imported === 'focusTrayTab' || imported === 'trayFocusMove') {
            importsLegacyTrayFocus = true;
          }
        }
      }
    }

    if (ts.isJsxAttribute(node) && isAriaModalTrue(node)) {
      hasAriaModal = true;
    }

    if (ts.isCallExpression(node)) {
      if (
        ts.isIdentifier(node.expression) &&
        modalHookNames.has(node.expression.text)
      ) {
        callsModalHook = true;
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        modalHookNamespaces.has(node.expression.expression.text) &&
        node.expression.name.text === 'useModalDialog'
      ) {
        callsModalHook = true;
      }

      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        if (
          (method === 'setAttribute' ||
            method === 'removeAttribute' ||
            method === 'toggleAttribute') &&
          node.arguments[0] &&
          staticStringValue(node.arguments[0]) === 'inert'
        ) {
          managesInert = true;
        }
      }
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'inert'
    ) {
      managesInert = true;
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (
        node.text.includes('button:not([disabled])') &&
        node.text.includes('[tabindex]:not([tabindex="-1"])')
      ) {
        duplicatesFocusableSelector = true;
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return {
    hasAriaModal,
    managesInert,
    duplicatesFocusableSelector,
    importsLegacyTrayFocus,
    usesModalHook:
      (modalHookNames.size > 0 || modalHookNamespaces.size > 0) &&
      callsModalHook,
  };
}

void test('modalFocusMove wraps Tab at both ends and recovers when focus sits outside', () => {
  assert.equal(modalFocusMove({ count: 0, index: 0, shift: false }), null);
  assert.equal(modalFocusMove({ count: 1, index: 0, shift: false }), 0);
  assert.equal(modalFocusMove({ count: 1, index: 0, shift: true }), 0);
  assert.equal(modalFocusMove({ count: 4, index: 3, shift: false }), 0);
  assert.equal(modalFocusMove({ count: 4, index: 0, shift: true }), 3);
  assert.equal(modalFocusMove({ count: 4, index: -1, shift: false }), 0);
  assert.equal(modalFocusMove({ count: 4, index: -1, shift: true }), 3);
  assert.equal(modalFocusMove({ count: 4, index: 1, shift: false }), null);
  assert.equal(modalFocusMove({ count: 4, index: 2, shift: true }), null);
});

void test('focusModalTab focuses the wrapped target and reports whether focus moved', () => {
  const hits: number[] = [];
  const items = [0, 1, 2, 3].map((idx) => ({
    focus() {
      hits.push(idx);
    },
  }));
  assert.equal(focusModalTab(items, 3, false), true);
  assert.equal(focusModalTab(items, 0, true), true);
  assert.equal(focusModalTab(items, -1, false), true);
  assert.equal(focusModalTab(items, 1, false), false);
  assert.equal(focusModalTab([], 0, false), false);
  assert.deepEqual(hits, [0, 3, 0]);
  assert.match(MODAL_FOCUSABLE_SELECTOR, /button:not\(\[disabled\]\)/);
});

void test('AST modal guard catches bypasses and ignores comments', () => {
  const commented = inspectUiSource(
    `// aria-modal="true"\n// el.setAttribute('inert', '')\nexport function Popover() { return <div />; }`,
    'components/popover.tsx',
  );
  assert.equal(commented.hasAriaModal, false);
  assert.equal(commented.managesInert, false);

  const bypasses = inspectUiSource(
    `import { trayFocusMove } from '@/lib/tray';
export function BadModal() {
  document.body.inert = true;
  return <dialog aria-modal={true} data-s={'button:not([disabled]), [tabindex]:not([tabindex="-1"])'} />;
}`,
    'components/bad-modal.tsx',
  );
  assert.equal(bypasses.hasAriaModal, true);
  assert.equal(bypasses.managesInert, true);
  assert.equal(bypasses.duplicatesFocusableSelector, true);
  assert.equal(bypasses.importsLegacyTrayFocus, true);
  assert.equal(bypasses.usesModalHook, false);

  const aliased = inspectUiSource(
    `import { useModalDialog as useModal } from './use-modal-dialog';
export function GoodModal() {
  useModal({} as never);
  return <dialog aria-modal />;
}`,
    'components/good-modal.tsx',
  );
  assert.equal(aliased.hasAriaModal, true);
  assert.equal(aliased.usesModalHook, true);
});

void test('modal dialog components in app/ and components/ share useModalDialog without duplicating inert or focus-trap plumbing', () => {
  const modalComponents: string[] = [];
  for (const file of uiSourceFiles()) {
    const rel = relative(ROOT, file).split(sep).join('/');
    const source = readFileSync(file, 'utf8');
    const result = inspectUiSource(source, rel);
    if (rel !== HOOK_FILE) {
      assert.equal(
        result.managesInert,
        false,
        `${rel} manages sibling inert directly; use useModalDialog from @/components/use-modal-dialog`,
      );
      assert.equal(
        result.duplicatesFocusableSelector,
        false,
        `${rel} duplicates the modal focusable selector; use useModalDialog from @/components/use-modal-dialog`,
      );
      assert.equal(
        result.importsLegacyTrayFocus,
        false,
        `${rel} imports focusTrayTab/trayFocusMove from @/lib/tray; use useModalDialog from @/components/use-modal-dialog or @/lib/modal-dialog`,
      );
    }
    if (result.hasAriaModal) {
      modalComponents.push(rel);
      assert.equal(
        result.usesModalHook,
        true,
        `${rel} renders aria-modal without calling useModalDialog from @/components/use-modal-dialog`,
      );
    }
  }
  assert.ok(
    modalComponents.length >= 2,
    `expected at least 2 modal dialog components, found ${modalComponents.join(', ')}`,
  );
});
