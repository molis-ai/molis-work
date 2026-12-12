import path from "node:path";
import ts from "typescript";
import { parseLocalePack, parseUiLanguageCatalog, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { literalText, nameOf, sourceOf, title, unwrap } from "./scan.js";
import type { TranslationSnapshot } from "./types.js";

export interface PackDefinition {
  directory: string;
  languages: readonly string[];
  default: string;
  prefix: string;
  owner?: string;
  contentPack?: boolean;
}

type Owners = Map<string, PackDefinition>;
type Locales = { default: string | null; available: (string | null)[]; text_prefix?: string };
type Registry = { resources: { kind: string; owner: string; package: string; path: string }[] };

const PLATFORM_REGISTRY = "packages/design-system/resources/registry.json";

function readJson<T>(snapshot: TranslationSnapshot, file: string, problems: string[]): T | null {
  const raw = snapshot.read(file);
  if (!raw) { problems.push(`${file}: declared file missing`); return null; }
  const tree = ts.parseJsonText(file, raw);
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Set();
      for (const property of node.properties) {
        const name = nameOf(property.name);
        if (name === null) continue;
        if (seen.has(name)) problems.push(`${file}:${title(property, tree)}: repeated key ${name}`);
        seen.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  try { return JSON.parse(raw) as T; } catch { problems.push(`${file}: invalid JSON`); return null; }
}

const byKey = (obj: ts.ObjectLiteralExpression | null, key: string) =>
  obj?.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && nameOf(property.name) === key)?.initializer;
const recordAt = (obj: ts.ObjectLiteralExpression, key: string) => { const value = unwrap(byKey(obj, key)); return value && ts.isObjectLiteralExpression(value) ? value : null; };
const constantIn = (source: ts.SourceFile, name: string) => source.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
  .find(item => ts.isIdentifier(item.name) && item.name.text === name)?.initializer;
// A Manifest's `text_prefix` as written: a literal, or a constant of its own file or of a file it imports by a relative path (`GOALS_TEXT_PREFIX`).
function declaredText(snapshot: TranslationSnapshot, file: string, source: ts.SourceFile, expression?: ts.Expression) {
  const node = unwrap(expression);
  if (!node || !ts.isIdentifier(node)) return literalText(node);
  const local = constantIn(source, node.text);
  if (local) return literalText(local);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier) || !statement.moduleSpecifier.text.startsWith(".")) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings) || !bindings.elements.some(element => element.name.text === node.text)) continue;
    const imported = path.posix.join(path.posix.dirname(file), statement.moduleSpecifier.text).replace(/\.js$/u, ".ts");
    const text = snapshot.read(imported);
    return text === null ? null : literalText(constantIn(sourceOf(imported, text), node.text));
  }
  return null;
}

const OFFICIAL_PLUGINS = "plugins/official-integrations/";
const CATALOG_PLUGIN = OFFICIAL_PLUGINS + "catalog/";
const WORKBENCH_SUBPACKS = ["scene", "catalog"];

function addContentPackOwners(snapshot: TranslationSnapshot, owners: Owners, problems: string[]) {
  for (const file of snapshot.files.filter(file => /^plugins\/content\/[^/]+\/pack-content\.json$/u.test(file))) {
    const manifest = readJson<{ locales?: Locales }>(snapshot, file, problems);
    if (!manifest?.locales) continue;
    const directory = path.posix.dirname(file) + "/locales";
    const { default: fallback, available } = manifest.locales;
    if (!Array.isArray(available) || !available.includes(fallback)
      || available.some(tag => typeof tag !== "string" || !tag) || new Set(available).size !== available.length
      || [...owners.values()].some(entry => entry.directory === directory)) {
      problems.push(directory + ": invalid or duplicate content pack locale declaration");
      continue;
    }
    const prefix = manifest.locales.text_prefix;
    if (typeof prefix !== "string") { problems.push(file + ": declare locales.text_prefix, the first segment of the pack's keys"); continue; }
    owners.set(directory, { directory, languages: available as string[], default: fallback!, contentPack: true, prefix });
  }
}

function addConnectorOwner(owners: Owners, problems: string[], directory: string, locales: Locales) {
  const { default: fallback, available } = locales;
  if (!Array.isArray(available) || !available.includes(fallback)
    || available.some(tag => typeof tag !== "string" || !tag) || new Set(available).size !== available.length
    || [...owners.values()].some(entry => entry.directory === directory)) {
    problems.push(directory + ": invalid or duplicate connector locale declaration");
    return;
  }
  if (typeof locales.text_prefix !== "string") { problems.push(directory + ": declare ui.locales.text_prefix, the first segment of the connector's keys"); return; }
  owners.set(directory, { directory, languages: available as string[], default: fallback!, prefix: locales.text_prefix });
}

// A `ui.locales` written in code (a literal object, or a constant of its own file): its languages and its `text_prefix`.
function localesIn(snapshot: TranslationSnapshot, file: string, source: ts.SourceFile, expression?: ts.Expression): Locales | null {
  const node = unwrap(expression);
  const record = node && ts.isIdentifier(node) ? unwrap(constantIn(source, node.text)) : node;
  if (!record || !ts.isObjectLiteralExpression(record)) return null;
  const available = unwrap(byKey(record, "available"));
  return { default: literalText(byKey(record, "default")), available: available && ts.isArrayLiteralExpression(available) ? available.elements.map(literalText) : [],
    text_prefix: declaredText(snapshot, file, source, byKey(record, "text_prefix")) ?? undefined };
}

// The official integrations are one package (D5-07; user decision 100: only the Manifest in code is kept). Its own words in `locales/`
// are declared by `CATALOG_TEXT`; each service that came into it declares its Manifest in `src/services/<id>/index.ts`, its words in
// `providers/<id>/locales/`; and each connector of the catalog's table has its words in `providers/<id>/locales/`.
function addOfficialConnectorOwners(snapshot: TranslationSnapshot, owners: Owners, problems: string[]) {
  if (!snapshot.files.some(file => file.startsWith(CATALOG_PLUGIN))) return;
  const text = CATALOG_PLUGIN + "src/fallback-text.ts", textSource = snapshot.read(text);
  const textTree = textSource === null ? null : sourceOf(text, textSource), declared = textTree && unwrap(constantIn(textTree, "CATALOG_TEXT"));
  const ownLocales = declared && ts.isObjectLiteralExpression(declared) ? localesIn(snapshot, text, textTree, byKey(declared, "locales")) : null;
  if (ownLocales) addConnectorOwner(owners, problems, CATALOG_PLUGIN + "locales", ownLocales);
  else problems.push(text + ": cannot read CATALOG_TEXT, the locale declaration of the package's own words");
  for (const file of snapshot.files) {
    const service = new RegExp(`^${CATALOG_PLUGIN}src/services/([^/]+)/index\\.ts$`, "u").exec(file)?.[1];
    if (!service) continue;
    const source = sourceOf(file, snapshot.read(file) ?? "");
    let manifests = 0;
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node) && byKey(node, "plugin_uuid")) {
        manifests++;
        const ui = recordAt(node, "ui");
        if (ui && (byKey(ui, "messages") || byKey(ui, "translations"))) problems.push(file + ": retired ui text fields");
        const declared = ui && byKey(ui, "locales"), locales = declared && localesIn(snapshot, file, source, declared);
        if (locales) addConnectorOwner(owners, problems, CATALOG_PLUGIN + "providers/" + service + "/locales", locales);
        else problems.push(file + ": cannot read ui.locales of the service's Manifest");
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (manifests === 0) problems.push(file + ": declares no Manifest (an object with plugin_uuid)");
  }
  const model = CATALOG_PLUGIN + "src/catalog.ts", factory = CATALOG_PLUGIN + "src/index.ts";
  const factorySource = sourceOf(factory, snapshot.read(factory) ?? "");
  const manifest = factorySource.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "catalogIntegrationManifest");
  const body = manifest?.body?.statements.find(ts.isReturnStatement)?.expression;
  const ui = body && ts.isObjectLiteralExpression(body) ? recordAt(body, "ui") : null;
  const declaration = unwrap(byKey(ui, "locales"));
  if (!declaration) return;
  const catalog = unwrap(constantIn(sourceOf(model, snapshot.read(model) ?? ""), "CATALOG"));
  const language = unwrap(ts.isIdentifier(declaration) ? constantIn(factorySource, declaration.text) : declaration);
  if (!catalog || !ts.isArrayLiteralExpression(catalog) || !language || !ts.isObjectLiteralExpression(language)) {
    problems.push(factory + ": cannot read the connector locale declarations");
    return;
  }
  const fallback = literalText(byKey(language, "default")), available = unwrap(byKey(language, "available"));
  const locales = { default: fallback, available: available && ts.isArrayLiteralExpression(available) ? available.elements.map(literalText) : [] };
  for (const row of catalog.elements) {
    const id = ts.isCallExpression(row) && literalText(row.arguments[0]);
    if (!id || !/^[a-z][a-z0-9-]*$/u.test(id)) { problems.push(model + ": invalid locale owner in catalog entry"); continue; }
    addConnectorOwner(owners, problems, CATALOG_PLUGIN + "providers/" + id + "/locales", { ...locales, text_prefix: id });
  }
}

export function declaredOwners(snapshot: TranslationSnapshot, problems: string[]): Owners {
  const owners: Owners = new Map(), known = new Set(snapshot.files), hasRegistry = known.has(PLATFORM_REGISTRY);
  if (hasRegistry) {
    const registry = readJson<Registry>(snapshot, PLATFORM_REGISTRY, problems);
    const packages = new Map(snapshot.files.filter(file => /^(apps|packages|horizontal)\/[^/]+\/package.json$/u.test(file))
      .map(file => { const record = readJson<{ name: string }>(snapshot, file, problems); return [record?.name, path.posix.dirname(file)]; }));
    const platform = registry?.resources?.find(row => row.kind === "locale" && row.owner === "workbench");
    const descriptor = platform && packages.has(platform.package) ? packages.get(platform.package) + "/" + path.posix.dirname(platform.path) + "/languages.json" : null;
    const raw = descriptor ? snapshot.read(descriptor) : null;
    const checked = typeof raw === "string" ? parseUiLanguageCatalog(raw, descriptor!) : null;
    if (checked && !checked.ok) for (const issue of checked.problems) problems.push(`${issue.file}:${issue.line ?? 1} ${issue.path}: ${issue.code}: ${issue.reason}`);
    if (descriptor && !checked) problems.push(descriptor + ": language catalog missing");
    for (const row of registry?.resources ?? []) {
      if (row.kind !== "locale") continue;
      const root = packages.get(row.package);
      if (!root || !checked?.ok || owners.has(row.owner)) { problems.push(`${PLATFORM_REGISTRY}: invalid locale owner ${row.owner}`); continue; }
      owners.set(row.owner, { owner: row.owner, directory: root + "/" + row.path, languages: checked.value.languages.map(row => row.tag), default: checked.value.default,
        prefix: row.owner.slice(row.owner.lastIndexOf(".") + 1) });
    }
    if (!owners.has("workbench")) problems.push(`${PLATFORM_REGISTRY}: workbench locale owner missing`);
    const workbench = owners.get("workbench");
    if (workbench) {
      for (const subpack of WORKBENCH_SUBPACKS) {
        const subDir = `${workbench.directory}/${subpack}`;
        if (!snapshot.files.some(file => file.startsWith(`${subDir}/`) && file.endsWith(".json"))) continue;
        owners.set(`workbench/${subpack}`, {
          owner: workbench.owner,
          directory: subDir,
          languages: workbench.languages,
          default: workbench.default,
          prefix: "workbench",
        });
      }
    }
  }
  // A built-in plugin's Manifest, and a platform package's framed surface that declares one (the plugin studio, 47-1 C; user
  // 2026-11-22; Shelf's surface in its Module, 44B): each names its words' owner and the locale files beside its src/.
  for (const file of snapshot.files.filter(file => /^(?:(?:plugins\/native|horizontal)\/[^/]+\/src|modules\/[^/]+\/src\/surface)\/manifest\.ts$/u.test(file))) {
    const owner = file.split("/")[file.startsWith("plugins/") ? 2 : 1], src = sourceOf(file, snapshot.read(file) ?? "");
    let words: ts.ObjectLiteralExpression | null = null;
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const ui = recordAt(node, "ui");
        if (ui && byKey(ui, "contributions") && byKey(node, "plugin_uuid")) {
          if (byKey(ui, "messages") || byKey(ui, "translations")) problems.push(`${file}: ui.messages and ui.translations have been replaced by ui.locales`);
          words ??= recordAt(ui, "locales");
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
    const list = unwrap(byKey(words, "available")), def = literalText(byKey(words, "default"));
    if (!words || !list || !ts.isArrayLiteralExpression(list) || !def) { problems.push(`${file}: declare the owner's ui.locales and its default language`); continue; }
    const languages = list.elements.map(literalText);
    if (!languages.includes(def) || new Set(languages).size !== languages.length || languages.some(tag => !tag)) { problems.push(`${file}: invalid ui.locales languages`); continue; }
    const prefix = declaredText(snapshot, file, src, byKey(words, "text_prefix"));
    if (!prefix) { problems.push(`${file}: declare ui.locales.text_prefix, the first segment of the owner's keys`); continue; }
    const root = file.startsWith("modules/") ? file.split("/").slice(0, 2).join("/") : path.posix.dirname(path.posix.dirname(file));
    owners.set(owner, { directory: `${root}/locales`, languages: languages as string[], default: def, prefix });
  }
  addOfficialConnectorOwners(snapshot, owners, problems);
  addContentPackOwners(snapshot, owners, problems);
  return owners;
}

export function readMessages(snapshot: TranslationSnapshot, definition: PackDefinition, locale: string, problems: string[]) {
  const file = `${definition.directory}/${locale}.json`, raw = snapshot.read(file);
  if (raw === null) { problems.push(`${file}: declared file missing`); return null; }
  // Whose file it is comes from the declaration, never from the file (batch 113 W1-c2): a platform owner's name, else the owner the file names, held
  // to the prefix its Manifest declares; the Host matches a plugin's owner with its plugin_uuid when it loads it.
  let named;
  try { named = JSON.parse(raw)?.owner; } catch { named = undefined; }
  const owner = { owner: definition.owner ?? (typeof named === "string" && named !== "" ? named : "?"), prefix: definition.prefix } as TextOwner;
  const result = parseLocalePack(raw, { file, owner, ...(definition.contentPack ? { contentPack: true } : {}) });
  if (!result.ok) {
    for (const issue of result.problems) problems.push(`${issue.file}:${issue.line} ${issue.path}: ${issue.code}: ${issue.reason}`);
    return null;
  }
  // Only the platform's own packs name a fixed owner here; a plugin's file is matched with its plugin_uuid when the Host loads it.
  if ((definition.owner !== undefined && result.value.owner !== definition.owner) || result.value.locale !== locale) {
    problems.push(`${file}: wrong owner or language`); return null;
  }
  return result.value;
}

export function checkUndeclaredPacks(snapshot: TranslationSnapshot, files: Set<string>, problems: string[]) {
  for (const file of snapshot.files) if (/^(?:plugins\/native\/[^/]+|plugins\/content\/[^/]+|horizontal\/[^/]+|modules\/[^/]+|plugins\/official-integrations\/[^/]+(?:\/providers\/[^/]+)?|apps\/workbench\/resources)\/locales\/(?:[^/]+\/)*[^/]+\.json$/u.test(file)
    && !files.has(file)) problems.push(`${file}: no locale declaration reaches this file`);
}
