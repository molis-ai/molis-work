import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { UiFileResult, UiLocalePack, UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { parseLocalePack, platformTextOwner, pluginTextOwner, projectedLocalePack, type LocalePackOptions, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** The platform's own owners of words, keyed by the last segment of their names (`workbench`, `im-ui`, `system.shelf`). */
const PLATFORM_OWNERS = new Set(["workbench", "im-ui", "system.shelf"]);

/**
 * A built-in's Manifest beside its `locales/` (`src/manifest.ts`, or a Module's `src/surface/manifest.ts`), read from its source with the
 * TypeScript parser, following a `const` the Manifest imports. The fixture reads the source rather than importing the built package so a
 * test that reads a package from its source does not also load that package's build through this fixture (`testImportSplits`).
 */
const sources = new Map<string, ts.SourceFile>();
function sourceAt(file: string): ts.SourceFile {
  let source = sources.get(file);
  if (!source) sources.set(file, source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  return source;
}
function unwrap(node: ts.Expression): ts.Expression {
  return ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
}
function textOf(file: string, node: ts.Expression | undefined, depth: number): string | undefined {
  if (!node) return undefined;
  const value = unwrap(node);
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
  return ts.isIdentifier(value) && depth < 4 ? constantOf(file, value.text, depth + 1) : undefined;
}
function constantOf(file: string, name: string, depth: number): string | undefined {
  for (const statement of sourceAt(file).statements) {
    if (ts.isVariableStatement(statement)) {
      const found = statement.declarationList.declarations.find(item => ts.isIdentifier(item.name) && item.name.text === name);
      if (found) return textOf(file, found.initializer, depth);
    }
    const from = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier
      && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith(".") ? statement.moduleSpecifier.text : null;
    if (!from) continue;
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : ts.isExportDeclaration(statement) ? statement.exportClause : undefined;
    const element = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements.find(item => item.name.text === name) : undefined;
    if (element) return constantOf(join(dirname(file), from.replace(/\.js$/u, ".ts")), (element.propertyName ?? element.name).text, depth);
  }
  return undefined;
}
function property(node: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const item of node.properties) {
    if (ts.isPropertyAssignment(item) && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name) return item.initializer;
    if (ts.isShorthandPropertyAssignment(item) && item.name.text === name) return item.name;
  }
  return undefined;
}
function sourceManifest(file: string): { readonly plugin_uuid: string; readonly ui: { readonly locales: { readonly text_prefix?: string } } } | undefined {
  let found: ReturnType<typeof sourceManifest>;
  const visit = (node: ts.Node): void => {
    if (found) return;
    const ui = ts.isObjectLiteralExpression(node) ? property(node, "ui") : undefined;
    const uuid = ts.isObjectLiteralExpression(node) ? textOf(file, property(node, "plugin_uuid"), 0) : undefined;
    if (ui && uuid && ts.isObjectLiteralExpression(unwrap(ui))) {
      const locales = property(unwrap(ui) as ts.ObjectLiteralExpression, "locales");
      const prefix = locales && ts.isObjectLiteralExpression(unwrap(locales)) ? textOf(file, property(unwrap(locales) as ts.ObjectLiteralExpression, "text_prefix"), 0) : undefined;
      found = { plugin_uuid: uuid, ui: { locales: prefix === undefined ? {} : { text_prefix: prefix } } };
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceAt(file));
  return found;
}

/**
 * Whose words a shipped language file holds, read as the Host reads it (batch 113 W1-c2): from its owner's Manifest, never from the file.
 * A built-in's Manifest is its `src/manifest.ts`; a package's is the `manifest.json` or `pack-content.json` beside its `locales/`; an Integration
 * catalog provider, which has neither, is keyed by its connector id (`createCatalogIntegrationPlugin`'s `text_prefix`), the folder it is in.
 */
export function shippedTextOwner(owner: string, file: string): TextOwner {
  if (PLATFORM_OWNERS.has(owner)) return platformTextOwner(owner);
  const folder = dirname(dirname(file));
  for (const name of [join("src", "manifest.ts"), join("src", "surface", "manifest.ts")]) {
    const path = join(folder, name);
    const manifest = existsSync(path) ? sourceManifest(path) : undefined;
    if (manifest?.plugin_uuid === owner) return pluginTextOwner(manifest);
  }
  for (const name of ["manifest.json", "pack-content.json"]) {
    const path = join(folder, name);
    if (!existsSync(path)) continue;
    const manifest = JSON.parse(readFileSync(path, "utf8")) as { plugin_uuid: string; ui?: unknown };
    if (manifest.plugin_uuid === owner) return pluginTextOwner(manifest);
  }
  if (relative(ROOT, folder).startsWith(join("plugins", "official-integrations", "catalog", "providers"))) {
    return pluginTextOwner({ plugin_uuid: owner, ui: { locales: { text_prefix: folder.slice(folder.lastIndexOf("/") + 1) } } });
  }
  throw new Error(`no Manifest found for the owner ${owner} of ${file}`);
}

/** A language file the repository ships, parsed for its owner as the Host would. */
export function parseShippedLanguageFile(file: string | URL, options: Omit<LocalePackOptions, "owner"> = {}): UiFileResult<UiLocalePack> {
  const path = typeof file === "string" ? (file.startsWith("/") ? file : join(ROOT, file)) : fileURLToPath(file);
  const source = readFileSync(path, "utf8");
  const owner = (JSON.parse(source) as { owner?: unknown }).owner;
  if (typeof owner !== "string") throw new Error(`${path} names no owner`);
  return parseLocalePack(source, { file: options.file ?? path, ...options, owner: shippedTextOwner(owner, path) });
}

/**
 * A shipped language file as the Host projects it to a page (`projectedLocalePack`): with the prefix its owner's keys take, so
 * `installTextForTest` and `createTextReader` find its words by key as a page does.
 */
export function shippedPack(file: string | URL): UiProjectedLocalePack {
  const path = typeof file === "string" ? (file.startsWith("/") ? file : join(ROOT, file)) : fileURLToPath(file);
  const parsed = parseShippedLanguageFile(path);
  if (!parsed.ok) throw new Error(`${path} does not parse: ${JSON.stringify(parsed.problems)}`);
  return projectedLocalePack(parsed.value, shippedTextOwner(parsed.value.owner, path));
}
