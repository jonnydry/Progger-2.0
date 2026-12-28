const VALID_POPUP_ROLES = new Set(['listbox', 'tree', 'grid', 'dialog']);

const OPTION_ROLES_BY_POPUP = {
  listbox: new Set(['option']),
  tree: new Set(['treeitem']),
  grid: new Set(['gridcell', 'row']),
  dialog: null,
};

const IMPLICIT_GRID_ROLES = new Set(['tr', 'td', 'th']);

const DISALLOWED_LISTBOX_SEMANTIC_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'nav',
  'main',
  'header',
  'footer',
]);

function extractStaticStrings(expr) {
  if (!expr) return [];
  if (expr.type === 'Literal' && typeof expr.value === 'string') {
    return [expr.value];
  }
  if (expr.type === 'TemplateLiteral' && expr.expressions.length === 0) {
    return [
      expr.quasis
        .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
        .join(''),
    ];
  }
  if (expr.type === 'ConditionalExpression') {
    return [
      ...extractStaticStrings(expr.consequent),
      ...extractStaticStrings(expr.alternate),
    ];
  }
  if (expr.type === 'LogicalExpression') {
    return [
      ...extractStaticStrings(expr.left),
      ...extractStaticStrings(expr.right),
    ];
  }
  return [];
}

function staticJsxAttrStrings(attr) {
  if (!attr || attr.type !== 'JSXAttribute') return [];
  if (!attr.value) return [];
  if (attr.value.type === 'Literal' && typeof attr.value.value === 'string') {
    return [attr.value.value];
  }
  if (attr.value.type === 'JSXExpressionContainer') {
    return extractStaticStrings(attr.value.expression);
  }
  return [];
}

function staticJsxAttrValue(attr) {
  const values = staticJsxAttrStrings(attr);
  return values.length === 1 ? values[0] : null;
}

function getJsxAttr(opening, name) {
  if (!opening || !Array.isArray(opening.attributes)) return null;
  for (const attr of opening.attributes) {
    if (
      attr.type === 'JSXAttribute' &&
      attr.name?.type === 'JSXIdentifier' &&
      attr.name.name === name
    ) {
      return attr;
    }
  }
  return null;
}

function hasJsxSpread(opening) {
  return (
    Array.isArray(opening?.attributes) &&
    opening.attributes.some((attr) => attr.type === 'JSXSpreadAttribute')
  );
}

function jsxTagName(opening) {
  if (!opening?.name) return '';
  if (opening.name.type === 'JSXIdentifier') return opening.name.name;
  return '';
}

function isNativeHtmlTag(opening) {
  const tag = jsxTagName(opening);
  return tag.length > 0 && /^[a-z]/.test(tag);
}

function isHiddenOrPresentational(opening) {
  const role = staticJsxAttrValue(getJsxAttr(opening, 'role'));
  if (role === 'presentation' || role === 'none') return true;
  const hidden = getJsxAttr(opening, 'aria-hidden');
  if (!hidden) return false;
  if (!hidden.value) return true;
  if (
    hidden.value.type === 'Literal' &&
    (hidden.value.value === 'true' || hidden.value.value === true)
  ) {
    return true;
  }
  if (
    hidden.value.type === 'JSXExpressionContainer' &&
    hidden.value.expression?.type === 'Literal' &&
    (hidden.value.expression.value === true ||
      hidden.value.expression.value === 'true')
  ) {
    return true;
  }
  return false;
}

function walkJsxSubtree(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'JSXElement') {
    visit(node);
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === 'string') walkJsxSubtree(item, visit);
      }
    } else if (value && typeof value.type === 'string') {
      walkJsxSubtree(value, visit);
    }
  }
}

const plugin = {
  meta: {
    name: 'progger-a11y',
  },
  rules: {
    'valid-combobox-popup': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Require role="combobox" aria-controls targets to declare a WAI-ARIA 1.2 popup role (listbox, tree, grid, or dialog) and valid option roles/attributes inside listboxes.',
        },
        schema: [],
      },
      create(context) {
        const scopes = [
          {
            comboboxes: [],
            elementsById: new Map(),
          },
        ];
        const allScopes = [scopes[0]];

        function pushScope() {
          const scope = { comboboxes: [], elementsById: new Map() };
          scopes.push(scope);
          allScopes.push(scope);
        }

        function popScope() {
          if (scopes.length > 1) scopes.pop();
        }

        function currentScope() {
          return scopes[scopes.length - 1];
        }

        function addElementId(map, id, node) {
          let list = map.get(id);
          if (!list) {
            list = [];
            map.set(id, list);
          }
          list.push(node);
        }

        function findPopups(scope, id) {
          const local = scope.elementsById.get(id);
          if (local && local.length > 0) return local;
          const fileWide = [];
          for (const candidate of allScopes) {
            const list = candidate.elementsById.get(id);
            if (list) fileWide.push(...list);
          }
          return fileWide;
        }

        return {
          FunctionDeclaration: pushScope,
          'FunctionDeclaration:exit': popScope,
          FunctionExpression: pushScope,
          'FunctionExpression:exit': popScope,
          ArrowFunctionExpression: pushScope,
          'ArrowFunctionExpression:exit': popScope,
          JSXElement(node) {
            const opening = node.openingElement;
            const scope = currentScope();
            for (const id of staticJsxAttrStrings(getJsxAttr(opening, 'id'))) {
              if (id) addElementId(scope.elementsById, id, node);
            }
            const role = staticJsxAttrValue(getJsxAttr(opening, 'role'));
            if (role === 'combobox') {
              scope.comboboxes.push(node);
            }
          },
          'Program:exit'() {
            for (const scope of allScopes) {
              for (const combo of scope.comboboxes) {
                const opening = combo.openingElement;
                const controlsStrings = staticJsxAttrStrings(
                  getJsxAttr(opening, 'aria-controls'),
                );
                if (controlsStrings.length === 0) continue;

                const hasActiveDescendant = Boolean(
                  getJsxAttr(opening, 'aria-activedescendant'),
                );
                const controlledIds = new Set(
                  controlsStrings
                    .flatMap((raw) => raw.trim().split(/\s+/))
                    .filter(Boolean),
                );

                for (const id of controlledIds) {
                  for (const popup of findPopups(scope, id)) {
                    const popupOpening = popup.openingElement;
                    if (
                      !isNativeHtmlTag(popupOpening) ||
                      hasJsxSpread(popupOpening)
                    ) {
                      continue;
                    }

                    const tag = jsxTagName(popupOpening);
                    const explicitRole = staticJsxAttrValue(
                      getJsxAttr(popupOpening, 'role'),
                    );
                    const effectiveRole =
                      explicitRole ?? (tag === 'dialog' ? 'dialog' : null);

                    const hasValidPopupRole =
                      effectiveRole !== null &&
                      VALID_POPUP_ROLES.has(effectiveRole);

                    if (!hasValidPopupRole) {
                      context.report({
                        node: popupOpening,
                        message: `Combobox aria-controls="${id}" must target a WAI-ARIA 1.2 popup role (listbox, tree, grid, or dialog), not <${tag}> with role "${effectiveRole ?? 'none'}". Add role="listbox" (or matching popup role) on #${id}.`,
                      });
                    }

                    const expectedOptionRoles =
                      hasValidPopupRole &&
                      effectiveRole in OPTION_ROLES_BY_POPUP
                        ? OPTION_ROLES_BY_POPUP[effectiveRole]
                        : !hasValidPopupRole && hasActiveDescendant
                          ? new Set(['option'])
                          : null;

                    if (!expectedOptionRoles) continue;

                    const isListboxLike =
                      effectiveRole === 'listbox' || !hasValidPopupRole;
                    let sawExpectedOptionRole = false;
                    let sawCustomDescendant = false;

                    for (const child of popup.children) {
                      walkJsxSubtree(child, (descendant) => {
                        const descOpening = descendant.openingElement;
                        if (
                          !isNativeHtmlTag(descOpening) ||
                          hasJsxSpread(descOpening)
                        ) {
                          sawCustomDescendant = true;
                          return;
                        }
                        const descTag = jsxTagName(descOpening);
                        const descRole = staticJsxAttrValue(
                          getJsxAttr(descOpening, 'role'),
                        );

                        if (descRole && expectedOptionRoles.has(descRole)) {
                          sawExpectedOptionRole = true;
                        } else if (
                          effectiveRole === 'grid' &&
                          IMPLICIT_GRID_ROLES.has(descTag)
                        ) {
                          sawExpectedOptionRole = true;
                        }

                        if (!isListboxLike) return;

                        const pressedAttr = getJsxAttr(
                          descOpening,
                          'aria-pressed',
                        );
                        if (pressedAttr) {
                          context.report({
                            node: pressedAttr,
                            message: `Options inside combobox popup #${id} must use role="option" and aria-selected instead of aria-pressed.`,
                          });
                        }

                        if (effectiveRole === 'listbox') {
                          const isInteractiveOption =
                            descTag === 'button' ||
                            descTag === 'a' ||
                            Boolean(getJsxAttr(descOpening, 'onClick'));

                          if (isInteractiveOption && descRole !== 'option') {
                            context.report({
                              node: descOpening,
                              message: `Interactive <${descTag}> inside combobox listbox #${id} must declare role="option" and aria-selected.`,
                            });
                          }
                          if (
                            descRole === 'option' &&
                            !getJsxAttr(descOpening, 'aria-selected')
                          ) {
                            context.report({
                              node: descOpening,
                              message: `Element with role="option" inside combobox listbox #${id} must declare aria-selected.`,
                            });
                          }
                          if (
                            DISALLOWED_LISTBOX_SEMANTIC_TAGS.has(descTag) &&
                            descRole !== 'option' &&
                            !isHiddenOrPresentational(descOpening)
                          ) {
                            context.report({
                              node: descOpening,
                              message: `<${descTag}> inside combobox listbox #${id} violates WAI-ARIA 1.2 required owned elements; move empty/status copy outside role="listbox" or mark group labels role="presentation".`,
                            });
                          }
                        }
                      });
                    }

                    if (
                      hasActiveDescendant &&
                      !sawExpectedOptionRole &&
                      !sawCustomDescendant
                    ) {
                      const expectedList = [...expectedOptionRoles].join(
                        '" or "',
                      );
                      context.report({
                        node: popupOpening,
                        message: `Combobox with aria-activedescendant controls #${id}, which contains no descendant with role="${expectedList}". Add role="${[...expectedOptionRoles][0]}" to selectable items inside #${id}.`,
                      });
                    }
                  }
                }
              }
            }
          },
        };
      },
    },
  },
};

export default plugin;
