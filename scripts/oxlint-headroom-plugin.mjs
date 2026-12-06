const LIVE_FIXTURE_RE = /headroom-worst\\?\.json/;
const HARDCODED_SHIFT_RE =
  /\\?"(?:noteShifts|chordShift)\\?"\s*:\s*(?:\\?\[)?\s*-?\d/;
const CASE_IDENTITY_WORD_RE =
  /\b(?:reed|bow|cello|locrian|dorian|mixolydian|aeolian|ionian|phrygian|lydian)\b/i;

const CASE_IDENTITY_FIELDS = new Set([
  'sound',
  'mode',
  'root',
  'from',
  'fromRoot',
  'fromMode',
  'via',
  'kind',
  'octave',
  'chordFrets',
]);

const MEASURED_VALUE_FIELDS = new Set([
  'noteShifts',
  'chordShift',
  'prediction',
  'confirmed',
]);

const EQUALITY_ASSERTS = new Set([
  'equal',
  'strictEqual',
  'deepEqual',
  'deepStrictEqual',
]);

const LIVE_FIXTURE_MESSAGE =
  'Do not read the bot-rewritten tests/fixtures/headroom-worst.json in unit tests; use a frozen fixture (tests/fixtures/headroom-timing-grid.json or tests/fixtures/headroom-pr41-baseline.json), or put structural-only checks in tests/headroom-live-fixture.test.ts.';

const LIVE_PIN_MESSAGE =
  'tests/headroom-live-fixture.test.ts must stay value-agnostic; do not pin specific case identities or measured shift/peak values from the bot-rewritten headroom-worst.json.';

function isTestNamed(filename, name) {
  return filename === `tests/${name}` || filename.endsWith(`/tests/${name}`);
}

function staticString(node) {
  if (!node) return null;
  if (node.type === 'Literal') {
    if (typeof node.value === 'string') return node.value;
    if (typeof node.regex?.pattern === 'string') return node.regex.pattern;
    return null;
  }
  if (node.type === 'TemplateLiteral') {
    let out = '';
    for (let i = 0; i < node.quasis.length; i += 1) {
      out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw;
      if (i < node.expressions.length) {
        const part = staticString(node.expressions[i]);
        if (part === null) return null;
        out += part;
      }
    }
    return out;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left);
    const right = staticString(node.right);
    if (left !== null && right !== null) return left + right;
  }
  return null;
}

function memberPropName(node) {
  if (!node || node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property?.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed) return staticString(node.property);
  return null;
}

function isNumericOrArrayLiteral(node) {
  if (!node) return false;
  if (node.type === 'Literal' && typeof node.value === 'number') return true;
  if (
    node.type === 'UnaryExpression' &&
    (node.operator === '-' || node.operator === '+') &&
    node.argument?.type === 'Literal' &&
    typeof node.argument.value === 'number'
  ) {
    return true;
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.every((el) => el && isNumericOrArrayLiteral(el));
  }
  return false;
}

function isPinnedFieldExpr(node, allowedFields) {
  if (!node || node.type !== 'MemberExpression') return false;
  const prop = memberPropName(node);
  if (prop && allowedFields.has(prop)) return true;
  if (node.computed && node.object?.type === 'MemberExpression') {
    const inner = memberPropName(node.object);
    if (inner && allowedFields.has(inner)) return true;
  }
  return false;
}

function isCasesLengthExpr(node) {
  if (!node || node.type !== 'MemberExpression') return false;
  if (memberPropName(node) !== 'length') return false;
  return (
    node.object?.type === 'MemberExpression' &&
    memberPropName(node.object) === 'cases'
  );
}

const plugin = {
  meta: {
    name: 'progger-headroom',
  },
  rules: {
    'no-live-headroom-fixture': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Keep unit tests off the nightly-rewritten tests/fixtures/headroom-worst.json and keep live-fixture checks value-agnostic.',
        },
        schema: [],
      },
      create(context) {
        const filename = (context.filename ?? '').replace(/\\/g, '/');
        if (!/(?:^|\/)tests\/.+\.(?:[cm]?[jt]sx?)$/.test(filename)) return {};
        if (
          isTestNamed(filename, 'drone-peak.test.ts') ||
          isTestNamed(filename, 'headroom-lint-rule.test.ts')
        ) {
          return {};
        }

        const isLiveInvariantFile = isTestNamed(
          filename,
          'headroom-live-fixture.test.ts',
        );
        const isWorkflowFile = isTestNamed(
          filename,
          'headroom-workflow.test.ts',
        );

        const checkStringLike = (node) => {
          const text = staticString(node);
          if (!text) return;

          if (isLiveInvariantFile) {
            if (
              HARDCODED_SHIFT_RE.test(text) ||
              CASE_IDENTITY_WORD_RE.test(text)
            ) {
              context.report({ node, message: LIVE_PIN_MESSAGE });
            }
            return;
          }

          if (isWorkflowFile) {
            // Workflow tests may assert CLI invocations in YAML regexes, but
            // must never open or load headroom-worst.json as a fixture file.
            if (node.type === 'Literal' && node.regex) return;
            if (LIVE_FIXTURE_RE.test(text)) {
              context.report({ node, message: LIVE_FIXTURE_MESSAGE });
            }
            return;
          }

          if (LIVE_FIXTURE_RE.test(text)) {
            context.report({ node, message: LIVE_FIXTURE_MESSAGE });
          }
        };

        const visitors = {
          Literal: checkStringLike,
          TemplateLiteral: checkStringLike,
          BinaryExpression(node) {
            if (node.operator === '+') {
              checkStringLike(node);
              return;
            }
            if (!isLiveInvariantFile) return;
            if (
              node.operator !== '===' &&
              node.operator !== '==' &&
              node.operator !== '!==' &&
              node.operator !== '!='
            ) {
              return;
            }
            const sides = [
              [node.left, node.right],
              [node.right, node.left],
            ];
            for (const [expr, val] of sides) {
              if (
                isPinnedFieldExpr(expr, CASE_IDENTITY_FIELDS) &&
                staticString(val) !== null
              ) {
                context.report({ node, message: LIVE_PIN_MESSAGE });
                return;
              }
              if (
                (isPinnedFieldExpr(expr, MEASURED_VALUE_FIELDS) ||
                  isCasesLengthExpr(expr)) &&
                isNumericOrArrayLiteral(val)
              ) {
                context.report({ node, message: LIVE_PIN_MESSAGE });
                return;
              }
            }
          },
        };

        if (isLiveInvariantFile) {
          visitors.CallExpression = (node) => {
            const method = memberPropName(node.callee);
            if (!method || !EQUALITY_ASSERTS.has(method)) return;
            const [left, right] = node.arguments;
            if (!left || !right) return;
            const pairs = [
              [left, right],
              [right, left],
            ];
            for (const [expr, val] of pairs) {
              if (
                (isPinnedFieldExpr(expr, MEASURED_VALUE_FIELDS) ||
                  isCasesLengthExpr(expr)) &&
                isNumericOrArrayLiteral(val)
              ) {
                context.report({ node, message: LIVE_PIN_MESSAGE });
                return;
              }
              if (
                isPinnedFieldExpr(expr, CASE_IDENTITY_FIELDS) &&
                staticString(val) !== null
              ) {
                context.report({ node, message: LIVE_PIN_MESSAGE });
                return;
              }
            }
          };
        }

        return visitors;
      },
    },
  },
};

export default plugin;
