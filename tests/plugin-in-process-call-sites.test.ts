import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));

// BL-588, S-75 ⑥ (RAC-994, RAC-995): the only code that runs in the Host's process without `host` trust is what the Host's own code admitted by
// object, and every production way to build a Runtime says what it admits. The list below is the closed one of ac-trust §2 / the BL-588 design:
// the development directory's loaded plugin, and a Host's test fixtures; a new source is a change of this list and of that design.

/** How a production site says what it admits: nothing, the one plugin the development directory loaded, the Host's fixtures, or what the platform was given. */
type Admission = "none" | "loaded-plugin" | "fixtures" | "given";
const ALLOWED: Readonly<Record<string, readonly Admission[]>> = {
  "apps/local-host/src/installed-plugin-host.ts": ["none"],
  // 129-6 ②: the Home's reconciliation with the release's list installs packages that run in the extension process; it admits nothing.
  "apps/local-host/src/preinstall-reconcile.ts": ["none"],
  "apps/local-host/src/plugin-development.ts": ["loaded-plugin"],
  "apps/local-host/src/project-plugins.ts": ["fixtures"],
  "apps/local-host/src/plugin-platform.ts": ["given"],
};

const productionFiles = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "apps", "packages", "horizontal", "modules", "plugins", "server", "tooling", "scripts", "examples"],
  { cwd: root, encoding: "utf8" }).split("\0").filter(file => /\.(?:[cm]?[jt]sx?)$/u.test(file) && !/(?:^|\/)(?:tests?|dist|node_modules)\//u.test(file) && !/\.test\.[cm]?[tj]sx?$/u.test(file));

const parsed = new Map<string, ts.SourceFile>();
const sourceOf = (file: string) => {
  let source = parsed.get(file);
  if (!source) { source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.ES2022, true); parsed.set(file, source); }
  return source;
};
const at = (file: string, node: ts.Node) => `${file}:${sourceOf(file).getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

/** Direct, unconditional `name` properties on an options object literal (never inside a spread or conditional branch). */
function directPropertiesNamed(object: ts.ObjectLiteralExpression, name: string): (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[] {
  return object.properties.filter((property): property is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
    (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && property.name.getText() === name);
}

/** Any `name` property hidden inside a spread (such as `...(flag ? { inProcess: ... } : {})`), which is forbidden on production call sites. */
function spreadPropertiesNamed(object: ts.ObjectLiteralExpression, name: string): (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[] {
  const found: (ts.PropertyAssignment | ts.ShorthandPropertyAssignment)[] = [];
  const visit = (child: ts.Node): void => {
    if ((ts.isPropertyAssignment(child) || ts.isShorthandPropertyAssignment(child)) && child.name.getText() === name) found.push(child);
    ts.forEachChild(child, visit);
  };
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) visit(property.expression);
  }
  return found;
}

/** What an `inProcess: { admit: … }` initializer admits, by its shape: no other shape is a way the list knows. */
function admissionOf(property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment): Admission | "unknown" {
  if (!ts.isPropertyAssignment(property)) return "unknown";
  const value = property.initializer;
  if (ts.isPropertyAccessExpression(value) && value.getText() === "options.inProcess") return "given";
  // `fixtureAdmission(entries, installed)`: the fixtures a Host was given and the definitions its test installs by hand, as objects (home-side.ts).
  if (ts.isCallExpression(value) && value.expression.getText() === "fixtureAdmission") return "fixtures";
  if (!ts.isObjectLiteralExpression(value) || value.properties.length !== 1) return "unknown";
  const admit = value.properties[0]!;
  if (!ts.isPropertyAssignment(admit) || admit.name.getText() !== "admit") return "unknown";
  const set = admit.initializer;
  if (!ts.isNewExpression(set) || set.expression.getText() !== "Set") return "unknown";
  const [from] = set.arguments ?? [];
  if (!from) return "none";
  if (ts.isArrayLiteralExpression(from) && from.elements.length === 1 && ts.isIdentifier(from.elements[0]!)) return "loaded-plugin";
  return "unknown";
}

function collectSites(file: string, source: ts.SourceFile): { file: string; node: ts.Node; kind: "runtime" | "platform"; source: ts.SourceFile }[] {
  const found: { file: string; node: ts.Node; kind: "runtime" | "platform"; source: ts.SourceFile }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && node.expression.getText(source) === "PluginRuntime") found.push({ file, node, kind: "runtime", source });
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createPluginPlatform") found.push({ file, node, kind: "platform", source });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function sites(): { file: string; node: ts.Node; kind: "runtime" | "platform"; source: ts.SourceFile }[] {
  const found: { file: string; node: ts.Node; kind: "runtime" | "platform"; source: ts.SourceFile }[] = [];
  for (const file of productionFiles) {
    const text = readFileSync(join(root, file), "utf8");
    if (!/new PluginRuntime\b|createPluginPlatform\b/u.test(text)) continue;
    found.push(...collectSites(file, sourceOf(file)));
  }
  return found;
}

function checkSite(site: { file: string; node: ts.Node; kind: "runtime" | "platform"; source: ts.SourceFile }, allowed: Readonly<Record<string, readonly Admission[]>>): { failure?: string; admission?: Admission } {
  const { file, node, kind, source } = site;
  const location = `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const call = node as ts.NewExpression | ts.CallExpression;
  const options = [...(call.arguments ?? [])].filter(ts.isObjectLiteralExpression);
  const spread = options.flatMap(value => spreadPropertiesNamed(value, "inProcess"));
  if (spread.length > 0) {
    return { failure: `${location}: ${kind === "runtime" ? "new PluginRuntime" : "createPluginPlatform"} must pass inProcess as a direct unconditional property, never inside a spread or conditional branch` };
  }
  const named = options.flatMap(value => directPropertiesNamed(value, "inProcess"));
  if (named.length !== 1) {
    return { failure: `${location}: ${kind === "runtime" ? "new PluginRuntime" : "createPluginPlatform"} must name direct inProcess exactly once (found ${named.length})` };
  }
  const admission = admissionOf(named[0]!);
  if (admission === "unknown") {
    return { failure: `${location}: inProcess is not one of the admissions the list knows (nothing, the loaded plugin, the Host's fixtures, what the platform was given)` };
  }
  if (!allowed[file]?.includes(admission)) {
    return { failure: `${location}: ${file} may not admit "${admission}" (the closed list is in this test and in the BL-588 design)` };
  }
  return { admission };
}

test("RAC-994 every production PluginRuntime and plugin platform says what it admits to the Host's process, from the closed list of sources", () => {
  const all = sites(), failures: string[] = [];
  assert.ok(all.some(site => site.kind === "runtime") && all.some(site => site.kind === "platform"), "the source check must reach the real constructions");
  const used = new Map<string, Set<Admission>>();
  for (const site of all) {
    if (site.kind === "platform" && site.file === "apps/local-host/src/plugin-platform.ts") continue; // the definition itself, not a call
    const checked = checkSite(site, ALLOWED);
    if (checked.failure) { failures.push(checked.failure); continue; }
    used.set(site.file, (used.get(site.file) ?? new Set()).add(checked.admission!));
  }
  for (const [file, admissions] of Object.entries(ALLOWED)) {
    for (const admission of admissions) if (!used.get(file)?.has(admission)) failures.push(`${file}: the list allows "${admission}" but no construction there admits it any more; remove it from the list`);
  }
  assert.deepEqual(failures, []);
});

test("RAC-994 S-75 ⑥ the AST gate rejects conditional spreads or optional inProcess on createPluginPlatform and new PluginRuntime", () => {
  const checkSource = (file: string, code: string) => {
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.ES2022, true);
    return collectSites(file, source).map(site => checkSite(site, ALLOWED));
  };
  const conditionalPlatform = checkSource(
    "apps/local-host/src/project-plugins.ts",
    "createPluginPlatform({ ...(ports.installedByHand ? { inProcess: fixtureAdmission([], ports.installedByHand) } : {}) });",
  );
  assert.equal(conditionalPlatform.length, 1);
  assert.match(conditionalPlatform[0]!.failure ?? "", /direct unconditional property|spread/u);

  const conditionalRuntime = checkSource(
    "apps/local-host/src/plugin-development.ts",
    "new PluginRuntime(repo, exec, { ...(flag ? { inProcess: { admit: new Set() } } : {}) });",
  );
  assert.equal(conditionalRuntime.length, 1);
  assert.match(conditionalRuntime[0]!.failure ?? "", /direct unconditional property|spread/u);

  const omittedPlatform = checkSource(
    "apps/local-host/src/project-plugins.ts",
    "createPluginPlatform({ project_id: 'a' });",
  );
  assert.equal(omittedPlatform.length, 1);
  assert.match(omittedPlatform[0]!.failure ?? "", /must name direct inProcess exactly once/u);

  const unconditionalPlatform = checkSource(
    "apps/local-host/src/project-plugins.ts",
    "createPluginPlatform({ inProcess: fixtureAdmission([], ports.installedByHand) });",
  );
  assert.deepEqual(unconditionalPlatform, [{ admission: "fixtures" }]);
});

/** Production code in every source language a Host process loads, for the membersWithoutCatalog check below. */
const productionSources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "apps", "packages", "horizontal", "modules", "plugins", "server", "tooling", "scripts", "examples"],
  { cwd: root, encoding: "utf8" }).split("\0").filter(file => /\.(?:[cm]?[jt]sx?)$/u.test(file) && !/(?:^|\/)(?:tests?|dist|node_modules)\//u.test(file) && !/\.test\.[cm]?[tj]sx?$/u.test(file));

/** The files that may build a Host with membersWithoutCatalog (C-09): each Host's Home never has a catalog. */
const CATALOG_FREE_HOSTS: ReadonlySet<string> = new Set(["apps/local-host/src/local-plugin-development.ts"]);
/** Where the option is declared: the Host's options and the ports a test starts a platform with. */
const CATALOG_FREE_DECLARATIONS: ReadonlySet<string> = new Set(["apps/local-host/src/project-host-options.ts", "apps/local-host/src/project-plugins.ts"]);

/**
 * Every place in a file that names membersWithoutCatalog, by syntax: an identifier, a string (also one part of a joined name), an element
 * access or a key. Allowed are the declarations, types, reads (`x.membersWithoutCatalog` that is not assigned), and in the two allowed files
 * a plain key of the options object passed straight to `new MolisWorkLocalHost(…)` or `createMolisWorkLocalHost(…)`.
 */
function catalogFreeFindings(file: string, source: ts.SourceFile): string[] {
  const name = "membersWithoutCatalog", found: string[] = [];
  const line = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const inType = (node: ts.Node): boolean => { for (let at: ts.Node | undefined = node.parent; at; at = at.parent) if (ts.isTypeNode(at)) return true; return false; };
  const assigned = (node: ts.Node): boolean => {
    const parent = node.parent;
    if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
    if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)) return true;
    return ts.isDeleteExpression(parent);
  };
  const hostConstruction = (property: ts.Node): boolean => {
    const object = property.parent, call = object?.parent;
    if (!object || !ts.isObjectLiteralExpression(object) || !call) return false;
    if (ts.isNewExpression(call)) return call.expression.getText(source) === "MolisWorkLocalHost" && call.arguments?.[0] === object;
    return ts.isCallExpression(call) && call.expression.getText(source) === "createMolisWorkLocalHost" && call.arguments[0] === object;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertySignature(node) && node.name.getText(source) === name && ts.isIdentifier(node.name)) {
      if (!CATALOG_FREE_DECLARATIONS.has(file)) found.push(line(node));
      return;
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === name && CATALOG_FREE_HOSTS.has(file) && hostConstruction(node)) {
      visit(node.initializer);
      return;
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === name && !assigned(node)) {
      visit(node.expression);
      return;
    }
    if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node.text === name) found.push(line(node));
    else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)) && node.text.includes("WithoutCatalog") && !inType(node)) found.push(line(node));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("RAC-995 no production code hands a Host its test fixtures, and the development directory admits only the plugin it loaded", () => {
  const given: string[] = [];
  for (const file of productionFiles) {
    if (!/\bpluginFixtures\b/u.test(readFileSync(join(root, file), "utf8"))) continue;
    const visit = (node: ts.Node): void => {
      if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && node.name.getText() === "pluginFixtures") given.push(at(file, node));
      ts.forEachChild(node, visit);
    };
    visit(sourceOf(file));
  }
  assert.deepEqual(given, [], "pluginFixtures is declared on the Host's options and read by it; only a test hands it a value");
  // C-09: a partition whose membership cannot be read starts nothing the app ships. Of production code, only these exact files build a Host
  // with membersWithoutCatalog, each on a Home that never has a catalog: the demo seed's fresh temporary Home and the development door's own.
  const everyPlugin = productionSources.flatMap(file => {
    const text = readFileSync(join(root, file), "utf8");
    return text.includes("WithoutCatalog") ? catalogFreeFindings(file, ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true)) : [];
  });
  assert.deepEqual(everyPlugin, [], "no Host that serves a Home (web, MCP, CLI, desktop) is built with membersWithoutCatalog, and nothing sets it on ports");
  // The check itself: each way of setting the name outside a Host's own construction is found, and the two allowed forms are not.
  const sample = (file: string, code: string) => catalogFreeFindings(file, ts.createSourceFile(file, code, ts.ScriptTarget.ES2022, true));
  for (const code of [
    `new MolisWorkLocalHost({ "membersWithoutCatalog": "every shipped plugin" });`,
    `new MolisWorkLocalHost({ ["membersWithoutCatalog"]: "every shipped plugin" });`,
    `const membersWithoutCatalog = "every shipped plugin"; new MolisWorkLocalHost({ membersWithoutCatalog });`,
    `ports.membersWithoutCatalog = "every shipped plugin";`,
    `ports["membersWithoutCatalog"] = "every shipped plugin";`,
    `Object.assign(ports, { membersWithoutCatalog: "every shipped plugin" });`,
    `Reflect.set(ports, "membersWithoutCatalog", "every shipped plugin");`,
    `Reflect.set(ports, "members" + "WithoutCatalog", "every shipped plugin");`,
    `const { membersWithoutCatalog = "every shipped plugin" } = options;`,
  ]) assert.notDeepEqual(sample("apps/local-host/src/web-server.ts", code), [], code);
  assert.notDeepEqual(sample("apps/local-host/src/local-plugin-development.ts", `const ports = { homeDirectory, membersWithoutCatalog: "every shipped plugin" };`), [], "an allowed file sets it only on a Host it builds");
  assert.notDeepEqual(sample("apps/local-host/src/plugin.js", `module.exports = { membersWithoutCatalog: "every shipped plugin" };`), [], "a .js file is production code too");
  assert.deepEqual(sample("apps/local-host/src/local-plugin-development.ts", `const host = new MolisWorkLocalHost({ homeDirectory, membersWithoutCatalog: "every shipped plugin" });`), []);
  assert.deepEqual(sample("apps/local-host/src/local-plugin-development.ts", `host = createMolisWorkLocalHost({ homeDirectory, membersWithoutCatalog: "every shipped plugin" });`), []);
  // The loaded plugin is the object `loadDevelopmentPlugin` returned, handed on only by the file's own unexported functions: no caller can widen it.
  assert.deepEqual(developmentAdmissionFindings(sourceOf("apps/local-host/src/plugin-development.ts")), []);
  const development = (code: string) => developmentAdmissionFindings(ts.createSourceFile("plugin-development.ts", code, ts.ScriptTarget.ES2022, true));
  assert.deepEqual(development(`async function run(input) { const definition = await loadDevelopmentPlugin(input.directory); return later(() => start(definition)); }
    function start(definition) { return new PluginRuntime(repository, executor, { inProcess: { admit: new Set([definition]) } }); }`), []);
  for (const code of [
    `export function start(definition) { return new PluginRuntime(repository, executor, { inProcess: { admit: new Set([definition]) } }); }`,
    `async function run(input) { const definition = input.definition; return new PluginRuntime(repository, executor, { inProcess: { admit: new Set([definition]) } }); }`,
    `async function run(input) { let definition = await loadDevelopmentPlugin(input.directory); return new PluginRuntime(repository, executor, { inProcess: { admit: new Set([definition]) } }); }`,
    `async function run(input) { const definition = await loadDevelopmentPlugin(input.directory); return start(input.other); }
    function start(definition) { return new PluginRuntime(repository, executor, { inProcess: { admit: new Set([definition]) } }); }`,
  ]) assert.notDeepEqual(development(code), [], code);
});

/** Where a development Runtime's admitted definition comes from: each must trace back to `await loadDevelopmentPlugin(…)`, through unexported functions only. */
function developmentAdmissionFindings(source: ts.SourceFile): string[] {
  const findings: string[] = [];
  const where = (node: ts.Node) => `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const enclosing = (node: ts.Node): ts.FunctionLikeDeclaration | undefined => {
    for (let at = node.parent; at; at = at.parent) if (ts.isFunctionLike(at)) return at as ts.FunctionLikeDeclaration;
    return undefined;
  };
  const loaded = (name: string, scope: ts.Node, seen: Set<ts.Node>): boolean => {
    const owner = enclosing(scope);
    if (!owner || seen.has(owner)) return false;
    seen.add(owner);
    let constant: ts.VariableDeclaration | undefined;
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && enclosing(node) === owner) constant = node;
      ts.forEachChild(node, visit);
    };
    if (owner.body) visit(owner.body);
    if (constant) {
      const list = constant.parent;
      const value = constant.initializer;
      return ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0 && value !== undefined && ts.isAwaitExpression(value)
        && ts.isCallExpression(value.expression) && value.expression.expression.getText(source) === "loadDevelopmentPlugin";
    }
    const index = owner.parameters.findIndex(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === name);
    // A closure sees its outer function's names: `() => developPlugin(input, options, definition)` hands on the outer `definition`.
    if (index < 0 && (ts.isArrowFunction(owner) || ts.isFunctionExpression(owner))) return loaded(name, owner, seen);
    if (index < 0 || !ts.isFunctionDeclaration(owner) || !owner.name || ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export) return false;
    const calls: ts.CallExpression[] = [];
    const findCalls = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === owner.name!.text) calls.push(node);
      ts.forEachChild(node, findCalls);
    };
    findCalls(source);
    return calls.length > 0 && calls.every(call => {
      const argument = call.arguments[index];
      return argument !== undefined && ts.isIdentifier(argument) && loaded(argument.text, argument, new Set(seen));
    });
  };
  for (const site of collectSites(source.fileName, source)) {
    for (const property of [...(site.node as ts.NewExpression | ts.CallExpression).arguments ?? []].filter(ts.isObjectLiteralExpression).flatMap(value => directPropertiesNamed(value, "inProcess"))) {
      if (admissionOf(property) !== "loaded-plugin") { findings.push(`${where(property)}: a development Runtime admits only the plugin it loaded`); continue; }
      const set = ((property as ts.PropertyAssignment).initializer as ts.ObjectLiteralExpression).properties[0] as ts.PropertyAssignment;
      const admitted = ((set.initializer as ts.NewExpression).arguments![0] as ts.ArrayLiteralExpression).elements[0] as ts.Identifier;
      if (!loaded(admitted.text, admitted, new Set())) findings.push(`${where(admitted)}: ${admitted.text} is not the object loadDevelopmentPlugin returned`);
    }
  }
  return findings;
}
