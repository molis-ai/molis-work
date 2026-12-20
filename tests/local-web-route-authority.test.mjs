import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const sources = new URL("../apps/local-host/src/", import.meta.url);

// PG-008 / F-TEST-06: discover all Local Host HTTP/Web/action-entry files by symbol and role, not a narrow filename whitelist.
const WEB_OR_ENTRY_FILE = /(?:^|\/)(?:.*-http|.*-routes|web-.*|assistant-person-actions|assistant-executor-input|local-web-actions|project-review-.*|surface-actions|space-web-server|room)\.ts$/u;
const WEB_OR_ENTRY_SYMBOL = /\b(?:localWebActionContext|localOwnerContext|bindLocalWebActions|bindWebEntryActions|dispatchNativePluginJsonHttp|sendLocalWebJson|sendLocalWebRefusal|projectReviewPerson|pluginPageRequest)\b/u;

const AUTHORITY_RESOLVER_IMPORTS = new Set([
  "localWebActionContext",
  "localOwnerContext",
  "localWebActionContextWithCatalog",
  "openProjectPersonContext",
  "restrictLocalCallerToHome",
  "projectReviewPerson",
]);
const AUTHORITY_RESOLVER_METHODS = new Set(["localPersonContext"]);
const AUTHORITY_DOOR_SUFFIXES = ["SettingsDoor"];
const AUTHORITY_CALLER_TYPE_NAMES = new Set(["ProtectedReviewEntry", "ReadReviewEntry", "ActionCallContext"]);
const CLIENT_METHODS = new Set(["invoke", "discover", "discoverOne"]);

async function collectAllTsFiles(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await collectAllTsFiles(new URL(`${entry.name}/`, directory), rel));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      files.push(rel);
    }
  }
  return files.sort();
}

function unwrapped(node) {
  while (
    node && (
      ts.isParenthesizedExpression(node)
      || ts.isAsExpression(node)
      || ts.isSatisfiesExpression(node)
      || ts.isNonNullExpression(node)
      || ts.isAwaitExpression(node)
    )
  ) {
    node = node.expression;
  }
  return node;
}

function isRawHostClientCall(node) {
  const expr = unwrapped(node);
  if (!expr || !ts.isCallExpression(expr)) return false;
  const callee = unwrapped(expr.expression);
  return Boolean(
    callee && ts.isPropertyAccessExpression(callee)
    && (callee.name.text === "actionClient" || callee.name.text === "homeActionClient"),
  );
}

function isRawHostClientExpr(node, clientVars) {
  const expr = unwrapped(node);
  if (!expr) return false;
  if (ts.isIdentifier(expr)) return clientVars.has(expr.text);
  if (ts.isConditionalExpression(expr)) {
    return isRawHostClientExpr(expr.whenTrue, clientVars) || isRawHostClientExpr(expr.whenFalse, clientVars);
  }
  return isRawHostClientCall(expr);
}

function propName(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return undefined;
}

function isExplicitZeroPermissionCallerLiteral(objectNode) {
  let hasEmptyPermissions = false;
  let hasAuthorityCheck = false;
  for (const prop of objectNode.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = propName(prop.name);
    if (key === "permissions") {
      const init = unwrapped(prop.initializer);
      if (init && ts.isArrayLiteralExpression(init) && init.elements.length === 0) hasEmptyPermissions = true;
    } else if (key === "validate_authority" || key === "assert_authority_current") {
      hasAuthorityCheck = true;
    }
  }
  return hasEmptyPermissions && hasAuthorityCheck;
}

function isTypedAuthorityParam(param) {
  const typeNode = param.type;
  if (!typeNode) return false;
  if (ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
    return AUTHORITY_CALLER_TYPE_NAMES.has(typeNode.typeName.text);
  }
  if (ts.isFunctionTypeNode(typeNode)) {
    const ret = typeNode.type;
    if (ts.isTypeReferenceNode(ret) && ts.isIdentifier(ret.typeName) && ret.typeName.text === "Promise") {
      const inner = ret.typeArguments?.[0];
      return Boolean(inner && ts.isTypeReferenceNode(inner) && ts.isIdentifier(inner.typeName) && AUTHORITY_CALLER_TYPE_NAMES.has(inner.typeName.text));
    }
    return ts.isTypeReferenceNode(ret) && ts.isIdentifier(ret.typeName) && AUTHORITY_CALLER_TYPE_NAMES.has(ret.typeName.text);
  }
  return false;
}

function isDoorEnterCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = unwrapped(node.expression);
  return Boolean(
    callee && ts.isPropertyAccessExpression(callee)
    && callee.name.text === "enter"
    && ts.isIdentifier(callee.expression)
    && AUTHORITY_DOOR_SUFFIXES.some(suffix => callee.expression.text.endsWith(suffix)),
  );
}

function collectAuthorityBindings(source) {
  const resolvers = new Set(AUTHORITY_RESOLVER_IMPORTS);
  const resolvedValues = new Set();
  const resolvedObjects = new Set();
  const resolvedMaps = new Set();
  const resolvedContextMaps = new Set();
  const doorEntryParams = new Set();
  const typedEntryParams = new Set();
  const zeroPermCallers = new Set();
  const defaultResolvedParams = new Set();

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (AUTHORITY_RESOLVER_IMPORTS.has(imported)) resolvers.add(element.name.text);
    }
  }

  // Record parameters supplied directly by `*.SettingsDoor.enter(..., entry => ...)` or explicitly typed review/caller contracts.
  const collectParams = node => {
    if (isDoorEnterCall(node)) {
      const callback = unwrapped(node.arguments[2]);
      if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
        const param = callback.parameters[0]?.name;
        if (param && ts.isIdentifier(param)) doorEntryParams.add(param.text);
      }
    }
    if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)) {
      for (const param of node.parameters) {
        if (ts.isIdentifier(param.name) && isTypedAuthorityParam(param)) {
          if (param.type && ts.isFunctionTypeNode(param.type)) resolvers.add(param.name.text);
          else typedEntryParams.add(param.name.text);
        }
      }
    }
    ts.forEachChild(node, collectParams);
  };
  collectParams(source);

  const objectCarriesResolvedCaller = node => {
    const expr = unwrapped(node);
    if (!expr || !ts.isObjectLiteralExpression(expr)) return false;
    return expr.properties.some(prop => {
      if (ts.isShorthandPropertyAssignment(prop)) return prop.name.text === "caller" && isResolvedExpr(prop.name);
      if (ts.isPropertyAssignment(prop) && propName(prop.name) === "caller") return isResolvedExpr(prop.initializer);
      return false;
    });
  };

  const isMapGetCall = (expr, mapSet) => {
    const n = unwrapped(expr);
    if (!n || !ts.isCallExpression(n)) return false;
    const callee = unwrapped(n.expression);
    return Boolean(callee && ts.isPropertyAccessExpression(callee) && callee.name.text === "get"
      && ts.isIdentifier(callee.expression) && mapSet.has(callee.expression.text));
  };

  const isResolvedExpr = node => {
    const expr = unwrapped(node);
    if (!expr) return false;
    if (ts.isIdentifier(expr)) {
      return resolvedValues.has(expr.text)
        || doorEntryParams.has(expr.text)
        || zeroPermCallers.has(expr.text)
        || typedEntryParams.has(expr.text)
        || defaultResolvedParams.has(expr.text);
    }
    if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
      if (expr.name.text === "caller" && (typedEntryParams.has(expr.expression.text) || resolvedObjects.has(expr.expression.text))) return true;
      if (expr.name.text === "context" && resolvedObjects.has(expr.expression.text)) return true;
    }
    if (isMapGetCall(expr, resolvedMaps)) return true;
    if (ts.isBinaryExpression(expr) && (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken || expr.operatorToken.kind === ts.SyntaxKind.EqualsToken)) {
      return isResolvedExpr(expr.right);
    }
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      return isResolvedExpr(expr.left) && isResolvedExpr(expr.right);
    }
    if (ts.isCallExpression(expr)) {
      const callee = unwrapped(expr.expression);
      if (callee && ts.isIdentifier(callee) && resolvers.has(callee.text)) return true;
      if (callee && ts.isPropertyAccessExpression(callee)) {
        if (AUTHORITY_RESOLVER_METHODS.has(callee.name.text)) return true;
        if (callee.name.text === "then" && isResolvedExpr(callee.expression)) return true;
      }
    }
    if (ts.isObjectLiteralExpression(expr)) {
      if (isExplicitZeroPermissionCallerLiteral(expr)) return true;
      return expr.properties.some(prop => ts.isSpreadAssignment(prop) && isResolvedExpr(prop.expression));
    }
    if (ts.isConditionalExpression(expr)) return isResolvedExpr(expr.whenTrue) && isResolvedExpr(expr.whenFalse);
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      const body = expr.body;
      if (!ts.isBlock(body)) return isResolvedExpr(body);
      const returns = [];
      const walk = n => {
        if (ts.isReturnStatement(n) && n.expression) returns.push(n.expression);
        if (n !== body && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n))) return;
        ts.forEachChild(n, walk);
      };
      walk(body);
      return returns.length > 0 && returns.every(isResolvedExpr);
    }
    return false;
  };

  const returnsOf = body => {
    const returns = [];
    const walk = n => {
      if (ts.isReturnStatement(n) && n.expression) returns.push(n.expression);
      if (n !== body && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n))) return;
      ts.forEachChild(n, walk);
    };
    walk(body);
    return returns;
  };

  // Fixed-point propagation across local declarations, cached Maps, destructured wrappers, and helpers within this file.
  let changed = true;
  while (changed) {
    changed = false;
    const step = node => {
      // Track `map.set(key, resolved)` and `map.set(key, { context: resolved })`.
      if (ts.isCallExpression(node)) {
        const callee = unwrapped(node.expression);
        if (callee && ts.isPropertyAccessExpression(callee) && callee.name.text === "set" && ts.isIdentifier(callee.expression)) {
          const val = node.arguments[1];
          const valObj = val ? unwrapped(val) : undefined;
          const hasContextProp = Boolean(valObj && ts.isObjectLiteralExpression(valObj) && valObj.properties.some(prop =>
            (ts.isShorthandPropertyAssignment(prop) && prop.name.text === "context" && isResolvedExpr(prop.name))
            || (ts.isPropertyAssignment(prop) && propName(prop.name) === "context" && isResolvedExpr(prop.initializer))));
          if (val && hasContextProp && !resolvedContextMaps.has(callee.expression.text)) {
            resolvedContextMaps.add(callee.expression.text);
            changed = true;
          } else if (val && isResolvedExpr(val) && !resolvedMaps.has(callee.expression.text)) {
            resolvedMaps.add(callee.expression.text);
            changed = true;
          }
        }
      }
      // Track parameter defaults referencing an already-resolved caller (e.g. `(context = caller) => client.invoke(context, ...)`).
      if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.initializer && isResolvedExpr(node.initializer)) {
        if (!defaultResolvedParams.has(node.name.text)) {
          defaultResolvedParams.add(node.name.text);
          changed = true;
        }
      }
      // Track reassignment `pending = localWebActionContext(...)` on `let pending;`.
      if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.EqualsToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken)
        && ts.isIdentifier(node.left) && isResolvedExpr(node.right) && !resolvedValues.has(node.left.text)) {
        resolvedValues.add(node.left.text);
        changed = true;
      }
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const init = unwrapped(node.initializer);
        if (ts.isIdentifier(node.name)) {
          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
            if (!resolvers.has(node.name.text) && isResolvedExpr(init)) {
              resolvers.add(node.name.text);
              changed = true;
            }
          } else if (ts.isObjectLiteralExpression(init) && isExplicitZeroPermissionCallerLiteral(init)) {
            if (!zeroPermCallers.has(node.name.text)) {
              zeroPermCallers.add(node.name.text);
              changed = true;
            }
          } else if (isResolvedExpr(init)) {
            if (!resolvedValues.has(node.name.text)) {
              resolvedValues.add(node.name.text);
              changed = true;
            }
          } else if (
            isMapGetCall(init, resolvedContextMaps)
            || objectCarriesResolvedCaller(init)
            || (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && resolvedObjects.has(init.expression.text))
            || (ts.isBinaryExpression(init) && init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
              && ts.isCallExpression(unwrapped(init.right)) && ts.isIdentifier(unwrapped(init.right).expression)
              && resolvedObjects.has(unwrapped(init.right).expression.text)
              && ts.isIdentifier(unwrapped(init.left)) && isOptionalParamTypedAsReturnOf(source, unwrapped(init.left).text, unwrapped(init.right).expression.text))
          ) {
            if (!resolvedObjects.has(node.name.text)) {
              resolvedObjects.add(node.name.text);
              changed = true;
            }
          }
        } else if (ts.isObjectBindingPattern(node.name)) {
          // Handle `const { caller } = await current()` and `const { personContext } = assistantPersonActions(host, () => localWebActionContext(...))`.
          const callerBinding = node.name.elements.find(el => (el.propertyName ? propName(el.propertyName) : undefined) === "caller" || (ts.isIdentifier(el.name) && el.name.text === "caller"));
          if (callerBinding && ts.isIdentifier(callerBinding.name) && (isResolvedExpr(init) || (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && resolvedObjects.has(init.expression.text)))) {
            if (!resolvedValues.has(callerBinding.name.text)) {
              resolvedValues.add(callerBinding.name.text);
              changed = true;
            }
          }
          if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === "assistantPersonActions") {
            const supplier = unwrapped(init.arguments[1]);
            if (supplier && isResolvedExpr(supplier)) {
              for (const el of node.name.elements) {
                if (ts.isIdentifier(el.name) && (el.propertyName?.getText() ?? el.name.text) === "personContext" && !resolvers.has(el.name.text)) {
                  resolvers.add(el.name.text);
                  changed = true;
                }
              }
            }
          }
        }
      }
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        const returns = returnsOf(node.body);
        if (returns.length > 0 && returns.every(isResolvedExpr) && !resolvers.has(node.name.text)) {
          resolvers.add(node.name.text);
          changed = true;
        } else if (returns.length > 0 && returns.every(objectCarriesResolvedCaller) && !resolvedObjects.has(node.name.text)) {
          resolvedObjects.add(node.name.text);
          changed = true;
        }
      }
      ts.forEachChild(node, step);
    };
    step(source);
  }

  return { resolvers, resolvedValues, doorEntryParams, typedEntryParams, zeroPermCallers, isResolvedExpr };
}

function isOptionalParamTypedAsReturnOf(source, paramName, fnName) {
  let matched = false;
  const visit = node => {
    if (matched) return;
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === paramName && node.type) {
      const text = node.type.getText(source);
      if (text.includes(`typeof ${fnName}`)) matched = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return matched;
}

function collectRawClientVars(source) {
  const clientVars = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    const visit = node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !clientVars.has(node.name.text)) {
        if (isRawHostClientExpr(node.initializer, clientVars)) {
          clientVars.add(node.name.text);
          changed = true;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return clientVars;
}

function directWebClients(name, text) {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(source.parseDiagnostics.length, 0, `${name}: production source must parse`);
  const bindings = new Set();
  const namespaces = new Set();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const imports = statement.importClause?.namedBindings;
    if (imports && ts.isNamespaceImport(imports)) namespaces.add(imports.name.text);
    if (imports && ts.isNamedImports(imports)) {
      for (const binding of imports.elements) {
        if ((binding.propertyName ?? binding.name).text === "bindActionClient") bindings.add(binding.name.text);
      }
    }
  }
  const clientVars = collectRawClientVars(source);
  const authority = collectAuthorityBindings(source);
  const findings = [];
  const lineOf = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const routeOf = node => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (!ts.isObjectLiteralExpression(parent)) continue;
      const id = parent.properties.find(property => ts.isPropertyAssignment(property) && propName(property.name) === "id");
      if (id && ts.isStringLiteral(id.initializer)) return id.initializer.text;
    }
    return undefined;
  };
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const bound = unwrapped(node.expression);
      const isBinder = bound && (
        (ts.isIdentifier(bound) && bindings.has(bound.text))
        || (ts.isPropertyAccessExpression(bound) && ts.isIdentifier(bound.expression) && namespaces.has(bound.expression.text) && bound.name.text === "bindActionClient")
      );
      if (isBinder && isRawHostClientExpr(node.arguments[0], clientVars)) {
        const callerArg = node.arguments[1];
        if (!callerArg || !authority.isResolvedExpr(callerArg)) {
          findings.push({ file: name, kind: "bindActionClient", route: routeOf(node), line: lineOf(node) });
        }
      }
      if (bound && ts.isPropertyAccessExpression(bound) && CLIENT_METHODS.has(bound.name.text) && isRawHostClientExpr(bound.expression, clientVars)) {
        const callerArg = node.arguments[0];
        if (!callerArg || !authority.isResolvedExpr(callerArg)) {
          findings.push({ file: name, kind: bound.name.text, route: routeOf(node), line: lineOf(node) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

test("RAC-651-ROUTES Web and HTTP entrypoints do not bind or invoke raw Host action clients without resolved authority", async () => {
  const all = await collectAllTsFiles(sources);
  const loaded = await Promise.all(all.map(async name => [name, await readFile(new URL(name, sources), "utf8")]));
  const scanned = loaded.filter(([name, text]) =>
    (text.includes("actionClient") || text.includes("homeActionClient") || text.includes("bindActionClient"))
    && (WEB_OR_ENTRY_FILE.test(name) || WEB_OR_ENTRY_SYMBOL.test(text)),
  );
  const names = scanned.map(([name]) => name);
  assert.ok(names.includes("acceptance-http.ts"), "scans acceptance-http.ts (.invoke)");
  assert.ok(names.includes("agent-definitions/skill-settings-http.ts"), "scans nested *-http.ts with const client");
  assert.ok(names.includes("assistant/assistant-person-actions.ts"), "scans non-http assistant action entrypoints");
  assert.ok(names.includes("assistant/assistant-executor-input.ts"), "scans executor input action wrapper");
  assert.ok(names.includes("local-web-actions.ts"), "scans local-web-actions.ts");
  assert.ok(names.includes("project-review-entry.ts"), "scans project-review-entry.ts");
  assert.ok(names.includes("project-review-commands.ts"), "scans project-review-commands.ts");
  assert.ok(names.includes("evaluation/room.ts"), "scans evaluation/room.ts");

  // Confirm cross-file authority supplier passed into assistantPersonActions resolves via localWebActionContext.
  const assistantHttp = loaded.find(([name]) => name === "assistant/assistant-http.ts")?.[1] ?? "";
  assert.match(assistantHttp, /assistantPersonActions\([^,]+,\s*\([^)]*\)\s*=>\s*localWebActionContext\(/u);

  const clients = scanned.flatMap(([name, text]) => directWebClients(name, text));
  assert.deepEqual(clients, [],
    "Web entrypoints must resolve the person's authority from installation grants (or an explicit fenced zero-permission caller) before binding or invoking an action");
});

test("RAC-651-ROUTES catches const-client intermediaries, direct .invoke(), and function-level exemption leaks", () => {
  const viaConstClient = directWebClients("nested/custom-route.ts", `
    import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
    export function route(host: any, project: any, rawCaller: any) {
      const client = host.actionClient(project);
      return bindActionClient(client, () => rawCaller).invoke({ capability_id: "x" }, {});
    }
  `);
  assert.equal(viaConstClient.length, 1);
  assert.equal(viaConstClient[0].kind, "bindActionClient");

  const viaDirectInvoke = directWebClients("nested/custom-route.ts", `
    export function route(host: any, project: any, rawCaller: any) {
      const client = project ? host.actionClient(project) : host.homeActionClient();
      return client.invoke(rawCaller, { capability_id: "x" }, {});
    }
  `);
  assert.equal(viaDirectInvoke.length, 1);
  assert.equal(viaDirectInvoke[0].kind, "invoke");

  const functionResolverLeak = directWebClients("nested/custom-route.ts", `
    import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
    import { localWebActionContext } from "../local-web-actions.js";
    export async function route(host: any, project: any, rawCaller: any, flag: boolean) {
      if (flag) await localWebActionContext(host, project, []);
      return bindActionClient(host.actionClient(project), () => rawCaller);
    }
  `);
  assert.equal(functionResolverLeak.length, 1);

  const zeroPermissionLeak = directWebClients("nested/custom-route.ts", `
    import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
    export function route(host: any, project: any, rawCaller: any) {
      const unrelated = { permissions: [] };
      return [unrelated, bindActionClient(host.actionClient(project), () => rawCaller)];
    }
  `);
  assert.equal(zeroPermissionLeak.length, 1);

  const untrustedMapLeak = directWebClients("nested/custom-route.ts", `
    export function route(host: any, project: any, rawCaller: any) {
      const bad = new Map();
      bad.set("k", rawCaller);
      const cached = bad.get("k");
      return host.actionClient(project).invoke(cached, { capability_id: "x" }, {});
    }
  `);
  assert.equal(untrustedMapLeak.length, 1);

  const validDirect = directWebClients("nested/custom-route.ts", `
    import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
    import { localWebActionContext } from "../local-web-actions.js";
    export async function route(host: any, project: any) {
      const caller = await localWebActionContext(host, project, []);
      const client = host.actionClient(project);
      return bindActionClient(client, () => caller).invoke({ capability_id: "x" }, {});
    }
  `);
  assert.deepEqual(validDirect, []);
});
