const REACT_INTERNAL_RE =
  /__react(?:Props|Fiber|Events|Container|Listeners|Handles)?\b/;

const REACT_INTERNAL_MESSAGE =
  'Do not probe React internals (__reactProps/__reactFiber/__reactEvents); wait for [data-hydrated="true"] via waitForHydrated/gotoApp from tests/app-page.ts.';

function literalText(node) {
  if (!node) return null;
  if (node.type === 'Literal') {
    if (typeof node.value === 'string') return node.value;
    if (typeof node.regex?.pattern === 'string') return node.regex.pattern;
  }
  if (node.type === 'TemplateLiteral') {
    return node.quasis
      .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
      .join('');
  }
  return null;
}

function memberName(node) {
  if (!node || node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property?.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed) {
    return literalText(node.property);
  }
  return null;
}

function isBrowserLocation(object) {
  if (!object) return false;
  if (object.type === 'Identifier' && object.name === 'location') return true;
  if (object.type === 'MemberExpression') {
    const prop = memberName(object);
    const root = object.object;
    if (
      prop === 'location' &&
      root?.type === 'Identifier' &&
      (root.name === 'window' ||
        root.name === 'globalThis' ||
        root.name === 'self')
    ) {
      return true;
    }
  }
  return false;
}

function importedName(spec) {
  if (spec.imported?.type === 'Identifier') return spec.imported.name;
  if (
    spec.imported?.type === 'Literal' &&
    typeof spec.imported.value === 'string'
  ) {
    return spec.imported.value;
  }
  return null;
}

function isDevServerSource(node) {
  const text = literalText(node);
  return typeof text === 'string' && text.endsWith('dev-server.ts');
}

function isDevServerImport(node) {
  if (node.type !== 'ImportDeclaration') return false;
  if (!isDevServerSource(node.source)) return false;
  return node.specifiers.some(
    (spec) =>
      spec.type === 'ImportNamespaceSpecifier' ||
      (spec.type === 'ImportSpecifier' &&
        importedName(spec) === 'acquireDevServer'),
  );
}

const plugin = {
  meta: {
    name: 'progger',
  },
  rules: {
    'no-react-internals': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Disallow probing React internal DOM properties such as __reactProps or __reactFiber.',
        },
        schema: [],
      },
      create(context) {
        const filename = (context.filename ?? '').replace(/\\/g, '/');
        if (filename.endsWith('oxlint-hydration-plugin.mjs')) return {};
        const checkText = (node) => {
          const text = literalText(node);
          if (text && REACT_INTERNAL_RE.test(text)) {
            context.report({ node, message: REACT_INTERNAL_MESSAGE });
          }
        };
        return {
          Literal: checkText,
          TemplateLiteral: checkText,
          MemberExpression(node) {
            if (
              !node.computed &&
              node.property?.type === 'Identifier' &&
              REACT_INTERNAL_RE.test(node.property.name)
            ) {
              context.report({ node, message: REACT_INTERNAL_MESSAGE });
            }
          },
          Property(node) {
            if (
              !node.computed &&
              node.key?.type === 'Identifier' &&
              REACT_INTERNAL_RE.test(node.key.name)
            ) {
              context.report({ node, message: REACT_INTERNAL_MESSAGE });
            }
          },
        };
      },
    },
    'hydrated-app-navigation': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Require app browser tests and test helpers to navigate with gotoApp/reloadApp so SSR controls wait for hydration.',
        },
        schema: [],
      },
      create(context) {
        const filename = (context.filename ?? '').replace(/\\/g, '/');
        if (
          filename.endsWith('/tests/app-page.ts') ||
          filename === 'tests/app-page.ts'
        ) {
          return {};
        }
        const isTestFile = filename.endsWith('.test.ts');
        const isTestHelper =
          !isTestFile &&
          /(?:^|\/)tests\/[^/]+\.ts$/.test(filename) &&
          !filename.endsWith('/dev-server.ts');
        if (!isTestFile && !isTestHelper) return {};
        let drivesApp = isTestHelper;
        const navCalls = [];
        return {
          ImportDeclaration(node) {
            if (isDevServerImport(node)) drivesApp = true;
          },
          ImportExpression(node) {
            if (isDevServerSource(node.source)) drivesApp = true;
          },
          CallExpression(node) {
            const callee =
              node.callee?.type === 'ChainExpression'
                ? node.callee.expression
                : node.callee;
            const method = memberName(callee);
            if (method !== 'goto' && method !== 'reload') return;
            if (method === 'reload' && isBrowserLocation(callee.object)) return;
            navCalls.push({ node, method });
          },
          'Program:exit'() {
            if (!drivesApp) return;
            for (const { node, method } of navCalls) {
              const replacement = method === 'goto' ? 'gotoApp' : 'reloadApp';
              context.report({
                node,
                message: `Use ${replacement}() from ./app-page.ts instead of raw .${method}() in app browser tests so clicks wait for [data-hydrated="true"].`,
              });
            }
          },
        };
      },
    },
  },
};

export default plugin;
