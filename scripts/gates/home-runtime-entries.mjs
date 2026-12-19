// Validate the build inputs of preinstalled packages without executing any plugin.
import ts from "typescript";

export const REGISTRATION_CONTRACT = "packages/contracts/src/platform/plugin-registration.ts";
const PACKAGE_ROOT = /^plugins\/(?:native|official-integrations)\/[^/]+$/u;
const RETIRED_LISTS = ["apps/workbench/src/builtin-plugins.ts", "apps/local-host/src/plugin-registry.generated.ts"];
const REGISTRATION_FILE = "src/registration.ts";

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const keyOf = (property) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : null;
const unwrap = (node) => {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression;
  return node;
};

/** The member names of the interfaces a plugin's `registration` and `workbench` exports are written against. */
export function contractKeys(snapshot) {
  const text = snapshot.read(REGISTRATION_CONTRACT);
  if (text === null) return { problems: [`${REGISTRATION_CONTRACT} does not exist`] };
  const members = (name) => {
    const found = parse(REGISTRATION_CONTRACT, text).statements.find((statement) => ts.isInterfaceDeclaration(statement) && statement.name.text === name);
    return found ? new Set(found.members.map(keyOf).filter(Boolean)) : null;
  };
  const top = members("PluginRegistration"), workbench = members("PluginWorkbenchRegistration");
  if (!top || !workbench) return { problems: [`${REGISTRATION_CONTRACT} no longer declares PluginRegistration and PluginWorkbenchRegistration`] };
  return { top, workbench, problems: [] };
}

function packageInputs(snapshot, packages) {
  const result = [], problems = [], unregistered = [];
  for (const entry of packages.filter((item) => PACKAGE_ROOT.test(item.path))) {
    const manifestText = snapshot.read(`${entry.path}/package.json`);
    if (manifestText === null) { problems.push(`${entry.name}: ${entry.path}/package.json does not exist`); continue; }
    let json;
    try { json = JSON.parse(manifestText); } catch { problems.push(`${entry.name}: ${entry.path}/package.json is not JSON`); continue; }
    if (json.name !== entry.name) problems.push(`${entry.path}/package.json: expected package name ${entry.name}`);
    const file = `${entry.path}/${REGISTRATION_FILE}`, source = snapshot.read(file);
    const declared = json["molis-work"]?.registration, exported = json.exports?.["./registration"];
    if (declared === undefined && source === null) { unregistered.push({ entry, file }); continue; }
    if (declared === undefined) { problems.push(`${entry.name}: has ${REGISTRATION_FILE} but its package.json does not declare it ("molis-work": { "registration": "./registration" })`); continue; }
    if (declared !== "./registration") problems.push(`${entry.name}: "molis-work".registration must be "./registration", not ${JSON.stringify(declared)}`);
    if (exported?.import !== "./dist/registration.js" || exported?.types !== "./dist/registration.d.ts") problems.push(`${entry.name}: package.json exports "./registration" must be { "types": "./dist/registration.d.ts", "import": "./dist/registration.js" }`);
    if (source === null) { problems.push(`${entry.name}: package.json declares a registration but ${file} does not exist`); continue; }
    result.push({ name: entry.name, file, source });
  }
  // A scratch repository may contain only package metadata, without the plugin build contract.
  if (result.length || problems.length || snapshot.read(REGISTRATION_CONTRACT) !== null) {
    for (const { entry, file } of unregistered) problems.push(`${entry.name}: has no registration; every plugin package writes ${file} and declares it in package.json`);
  }
  return { packages: result, problems };
}

/** One registration file read as syntax: check both exports against the contract. */
function readRegistration(pkg, keys) {
  const problems = [], say = (problem) => problems.push(`${pkg.name}: ${pkg.file} ${problem}`);
  const tree = parse(pkg.file, pkg.source);
  const exported = (name) => tree.statements.filter(ts.isVariableStatement)
    .filter((statement) => statement.modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword))
    .flatMap((statement) => statement.declarationList.declarations.map((declaration) => ({ statement, declaration })))
    .filter(({ declaration }) => ts.isIdentifier(declaration.name) && declaration.name.text === name);
  const initializer = (name) => {
    const declarations = exported(name);
    if (declarations.length !== 1) { say(`must export one \`${name}\``); return null; }
    const [{ statement, declaration }] = declarations, object = unwrap(declaration.initializer);
    if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) say(`must declare \`${name}\` with const`);
    return object;
  };
  const properties = (literal, allowed, where, contract) => {
    const found = new Map();
    for (const property of literal.properties) {
      const key = keyOf(property);
      if (!key || !(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))) { say(`has ${where}a member that is not a plain property (${property.getText().slice(0, 40)})`); continue; }
      if (!allowed.has(key)) say(`has ${where}key "${key}", which ${contract} does not declare`);
      if (found.has(key)) say(`repeats ${where}key "${key}"`);
      found.set(key, ts.isPropertyAssignment(property) ? unwrap(property.initializer) : property.name);
    }
    return found;
  };
  // A service package can supply one registration per Manifest. Check the actual object it returns,
  // without loading plugin code or permitting spreads and computed properties.
  const input = initializer("registration");
  let registration = input;
  const mapped = input && ts.isCallExpression(input) && ts.isPropertyAccessExpression(input.expression)
    && input.expression.name.text === "map" && input.arguments.length === 1 && ts.isArrowFunction(input.arguments[0]);
  if (mapped) {
    const body = input.arguments[0].body;
    const returns = ts.isBlock(body) ? body.statements.filter(ts.isReturnStatement) : [];
    registration = ts.isBlock(body) ? (returns.length === 1 ? unwrap(returns[0].expression) : null) : unwrap(body);
  }
  if (!registration || !ts.isObjectLiteralExpression(registration)) {
    say("must give `registration` an object literal or map Manifests to one");
  } else {
    const allowed = mapped ? new Set([...keys.top, "readLocale"]) : keys.top;
    const fields = properties(registration, allowed, "", "PluginRegistration");
    for (const key of ["manifest", "create", "factory_export"]) if (!fields.has(key)) say(`must declare "${key}"`);
    const packageName = fields.get("package_name");
    if (!packageName || !ts.isStringLiteralLike(packageName) || packageName.text !== pkg.name) say(`must give "package_name" as its own package name, ${JSON.stringify(pkg.name)}`);
    const factory = fields.get("factory_export");
    if (!mapped && (!factory || !ts.isStringLiteralLike(factory) || !factory.text)) say("must give factory_export as a nonempty string literal");
  }
  if (!mapped || exported("workbench").length) {
    const workbench = initializer("workbench");
    if (!workbench || !ts.isObjectLiteralExpression(workbench)) say("must give `workbench` an object literal");
    else properties(workbench, keys.workbench, "workbench ", "PluginWorkbenchRegistration");
  }
  return problems;
}

/** The same workspace packages the packer reads. Never generate a second list in the Host or shell. */
export function pluginPackageProblems(snapshot, packages) {
  const inputs = packageInputs(snapshot, packages);
  const problems = [...inputs.problems];
  const known = new Set(packages.filter(item => PACKAGE_ROOT.test(item.path)).map(item => item.path));
  for (const file of snapshot.files ?? []) {
    if (!file.endsWith(`/${REGISTRATION_FILE}`)) continue;
    const dir = file.slice(0, -REGISTRATION_FILE.length - 1);
    if (PACKAGE_ROOT.test(dir) && !known.has(dir)) problems.push(`${file} belongs to no package in scripts/workspace-packages.mjs`);
  }
  for (const file of RETIRED_LISTS) {
    if (snapshot.read(file) !== null) problems.push(`${file} is a retired plugin registry. Only the package build can assemble plugins`);
  }
  if (inputs.packages.length) {
    const keys = contractKeys(snapshot);
    if (keys.problems.length) problems.push(...keys.problems);
    else for (const pkg of inputs.packages) problems.push(...readRegistration(pkg, keys));
  }
  const names = new Set(packages.filter(item => PACKAGE_ROOT.test(item.path)).map(item => item.name));
  for (const file of ["package.json", "apps/local-host/package.json", "apps/workbench/package.json"]) {
    const text = snapshot.read(file);
    if (text === null) continue;
    let manifest;
    try { manifest = JSON.parse(text); } catch { problems.push(`${file} is not JSON`); continue; }
    for (const group of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const name of Object.keys(manifest[group] ?? {})) if (names.has(name)) problems.push(`${file}: ${group} must not include plugin package ${name}`);
    }
  }
  return problems;
}
