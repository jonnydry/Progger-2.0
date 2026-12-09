const REACT_INTERNAL_RE =
  /__react(?:Props|Fiber|Events|Container|Listeners|Handles)?\b/;

const REACT_INTERNAL_MESSAGE =
  'Do not probe React internals (__reactProps/__reactFiber/__reactEvents); wait for [data-hydrated="true"] via waitForHydrated/gotoApp from tests/app-page.ts.';

const ACTION_RETRY_LOOP_MESSAGE =
  'Do not wrap UI clicks or waits in an ad-hoc retry loop; fix the underlying readiness or focus bug and use waitForHydrated/gotoApp/reloadApp/openPhrases/selectOption/searchOption from ./app-page.ts.';

const UI_ACTION_METHODS = new Set([
  'click',
  'dblclick',
  'tap',
  'fill',
  'type',
  'press',
  'check',
  'uncheck',
  'selectOption',
  'waitFor',
  'waitForSelector',
  'waitForFunction',
  'scrollIntoViewIfNeeded',
]);

const UI_HELPER_NAMES = new Set([
  'waitForHydrated',
  'gotoApp',
  'reloadApp',
  'openPhrases',
  'selectOption',
  'searchOption',
]);

function unwrapChain(node) {
  return node?.type === 'ChainExpression' ? node.expression : node;
}

function isFunctionNode(node) {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  );
}

function isLoopNode(node) {
  return (
    node.type === 'ForStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'ForOfStatement' ||
    node.type === 'WhileStatement' ||
    node.type === 'DoWhileStatement'
  );
}

function walkAst(node, visit, options = {}) {
  if (!node || typeof node !== 'object') return false;
  if (visit(node)) return true;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (!item || typeof item.type !== 'string') continue;
        if (options.skipFunctions && isFunctionNode(item)) continue;
        if (options.skipLoops && isLoopNode(item)) continue;
        if (walkAst(item, visit, options)) return true;
      }
    } else if (value && typeof value.type === 'string') {
      if (options.skipFunctions && isFunctionNode(value)) continue;
      if (options.skipLoops && isLoopNode(value)) continue;
      if (walkAst(value, visit, options)) return true;
    }
  }
  return false;
}

function isUiActionCall(node) {
  if (node.type !== 'CallExpression') return false;
  const callee = unwrapChain(node.callee);
  if (callee?.type === 'Identifier' && UI_HELPER_NAMES.has(callee.name)) {
    return true;
  }
  const method = memberName(callee);
  return (
    method !== null &&
    (UI_ACTION_METHODS.has(method) || UI_HELPER_NAMES.has(method))
  );
}

function containsUiActionCall(node, options = { skipFunctions: true }) {
  return walkAst(node, isUiActionCall, options);
}

function catchAlwaysRethrows(handler) {
  const body = handler?.body?.body;
  if (!Array.isArray(body) || body.length === 0) return false;
  return body[body.length - 1]?.type === 'ThrowStatement';
}

function loopHasActionRetry(loopBody) {
  return walkAst(
    loopBody,
    (node) => {
      if (
        node.type === 'TryStatement' &&
        node.handler &&
        !catchAlwaysRethrows(node.handler) &&
        containsUiActionCall(node.block)
      ) {
        return true;
      }
      if (node.type === 'CallExpression') {
        const callee = unwrapChain(node.callee);
        const method = memberName(callee);
        const swallowsRejection =
          method === 'catch' ||
          (method === 'then' && (node.arguments?.length ?? 0) >= 2);
        if (
          swallowsRejection &&
          callee?.type === 'MemberExpression' &&
          containsUiActionCall(callee.object, { skipFunctions: false })
        ) {
          return true;
        }
      }
      return false;
    },
    { skipFunctions: true, skipLoops: true },
  );
}

function staticLiteralText(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis
      .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
      .join('');
  }
  return null;
}

function isBrowserTestSource(node) {
  const text = staticLiteralText(node);
  if (typeof text !== 'string') return false;
  return (
    text === 'playwright' ||
    text.endsWith('dev-server.ts') ||
    text.endsWith('browser-launch.ts') ||
    text.endsWith('app-page.ts')
  );
}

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
    return staticLiteralText(node.property);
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
    'no-action-retry-loop': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Disallow ad-hoc try/catch or .catch() retry loops around Playwright UI clicks and waits in browser tests.',
        },
        schema: [],
      },
      create(context) {
        const filename = (context.filename ?? '').replace(/\\/g, '/');
        if (!/(?:^|\/)tests\/.+\.[cm]?[jt]sx?$/.test(filename)) return {};
        if (filename.endsWith('/dev-server.ts')) return {};
        const isTestHelper = !filename.endsWith('.test.ts');
        let drivesBrowser = isTestHelper;
        const flaggedLoops = [];
        const checkLoop = (node) => {
          if (loopHasActionRetry(node.body)) {
            flaggedLoops.push(node);
          }
        };
        return {
          ImportDeclaration(node) {
            if (isBrowserTestSource(node.source)) drivesBrowser = true;
          },
          ImportExpression(node) {
            if (isBrowserTestSource(node.source)) drivesBrowser = true;
          },
          ForStatement: checkLoop,
          ForInStatement: checkLoop,
          ForOfStatement: checkLoop,
          WhileStatement: checkLoop,
          DoWhileStatement: checkLoop,
          'Program:exit'() {
            if (!drivesBrowser) return;
            for (const node of flaggedLoops) {
              context.report({ node, message: ACTION_RETRY_LOOP_MESSAGE });
            }
          },
        };
      },
    },
  },
};

export default plugin;
