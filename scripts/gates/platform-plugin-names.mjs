// Platform code names no plugin (AGENTS.md「平台-插件彻底解耦」, decision 70; user 2026-12-05: kept as a pass/fail guardrail that
// must reach zero; user 2026-12-06 approval #18: keep strict blocking on plugin UUIDs, packages, reverse-DNS IDs, prefixed compounds,
// and distinct plugin names while ignoring TypeScript comments and generic HTML/VCS/PDF/UI/English bare words). Platform sources are
// apps/, packages/, horizontal/, modules/ and server/ (TypeScript that is not a test, fixture or declaration). The ids are read from the plugin directories and their Manifests, never written here.
//
// tooling/gates/platform-plugin-names.json lists every place on main that still names a plugin, one line per file, with its count
// and the item or lane that removes it. Any other platform file that names a plugin fails at once, a listed file that names more
// than its line fails, and a line that no longer matches its file (fewer, or none) fails until it is lowered or deleted, so the
// list only ever describes what is still there. No merge-base comparison and no baseline: the list is reviewed like code.
import path from "node:path";
import ts from "typescript";

export const PLATFORM_PLUGIN_NAMES_FILE = "tooling/gates/platform-plugin-names.json";
const PLATFORM_SOURCE = /^(?:apps|packages|horizontal|modules|server)\//;
const PLATFORM_RUST_SOURCE = /^apps\/desktop\/.+\.rs$/;
const PLUGIN_PACKAGE_FILE = /^plugins\/(native|official-integrations|content)\/([a-z0-9-]+)\/package\.json$/;

const PLUGIN_UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PLUGIN_JSON_MANIFEST = /^plugins\/(?:native|official-integrations|content)\/[^/]+\/(?:manifest|pack-content)\.json$/;
const PLUGIN_TS_SOURCE = /^plugins\/(?:native|official-integrations|content)\/[^/]+\/src\/.+\.ts$/;
/**
 * The UUIDs the plugin directories' Manifests declare as `plugin_uuid`: a JSON Manifest's own field, and in a plugin's TypeScript
 * every Manifest-shaped object (`plugin_uuid` beside `name`). Its value is followed through what it names (a constant, a function and
 * the table it reads, in the same file or one imported by a relative path), and every UUID literal reached counts, so a Manifest
 * built per connector by a function names each UUID its table holds. Nothing here names a plugin (user 2026-12-01).
 */
const pluginUuidsOf = (files, read) => {
  const uuids = new Set(), known = new Set(files), sources = new Map();
  const sourceAt = (file) => {
    if (!sources.has(file)) {
      const text = known.has(file) ? read(file) : null;
      sources.set(file, typeof text === "string" ? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) : null);
    }
    return sources.get(file);
  };
  const declarationOf = (file, name) => {
    const source = sourceAt(file);
    if (!source) return null;
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement)) {
        const found = statement.declarationList.declarations.find((item) => ts.isIdentifier(item.name) && item.name.text === name);
        if (found) return { file, node: found.initializer };
      }
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return { file, node: statement.body };
      const from = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier
        && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith(".") ? statement.moduleSpecifier.text : null;
      if (!from) continue;
      const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
      const element = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements.find((item) => item.name.text === name) : null;
      if (element) return declarationOf(path.posix.join(path.posix.dirname(file), from).replace(/\.js$/u, ".ts"), (element.propertyName ?? element.name).text);
    }
    return null;
  };
  const followed = new Set();
  const collect = (file, node, depth) => {
    if (!node || depth > 6) return;
    if (ts.isStringLiteralLike(node)) { if (PLUGIN_UUID_TEXT.test(node.text)) uuids.add(node.text); return; }
    if (ts.isIdentifier(node)) {
      const key = file + "#" + node.text;
      if (followed.has(key)) return;
      followed.add(key);
      const found = declarationOf(file, node.text);
      if (found) collect(found.file, found.node, depth + 1);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) { collect(file, node.expression, depth); return; }
    ts.forEachChild(node, (child) => collect(file, child, depth));
  };
  const property = (object, name) => object.properties.find((item) => (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item))
    && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name);
  for (const file of files) {
    if (PLUGIN_JSON_MANIFEST.test(file)) {
      try {
        const uuid = JSON.parse(read(file) ?? "null")?.plugin_uuid;
        if (typeof uuid === "string" && PLUGIN_UUID_TEXT.test(uuid)) uuids.add(uuid);
      } catch { /* a file that is not JSON declares nothing */ }
      continue;
    }
    if (!PLUGIN_TS_SOURCE.test(file) || /\.(?:test|d)\.ts$/u.test(file) || !(read(file) ?? "").includes("plugin_uuid")) continue;
    const visit = (node) => {
      if (ts.isObjectLiteralExpression(node) && property(node, "name")) {
        const uuid = property(node, "plugin_uuid");
        if (uuid) collect(file, ts.isShorthandPropertyAssignment(uuid) ? uuid.name : uuid.initializer, 0);
      }
      ts.forEachChild(node, visit);
    };
    const source = sourceAt(file);
    if (source) visit(source);
  }
  return [...uuids].sort();
};

/** The plugin and integration ids of a snapshot: the directory names of its packages, and with a reader the plugins' UUIDs. Exported for tests. */
export const pluginIdsOf = (files, read) => {
  const found = files.map((file) => PLUGIN_PACKAGE_FILE.exec(file)).filter(Boolean);
  const of = (integration) => [...new Set(found.filter((match) => (match[1] === "official-integrations") === integration).map((match) => match[2]))].sort();
  return { plugins: of(false), integrations: of(true), uuids: read ? pluginUuidsOf(files, read) : [] };
};

// Short plugin directory names that collide with generic HTML/CSS/VCS/PDF/UI/English vocabulary (user 2026-12-06 approval #18).
// Bare quoted strings, generic CSS/data selectors, and generic filenames for these words are not counted as plugin coupling; every
// concrete plugin identity (UUID, `io.molis.work.<id>`, `@molis-ai/molis-work-{plugin,integration}-<id>`, `<id>[.:_]<x>` compounds,
// and legacy tokens) stays strictly blocked for ALL plugins including these words.
const GENERIC_PLATFORM_WORDS = new Set([
  "form", "git", "diff", "issues", "pages", "schedule", "todo", "inbox", "risk", "workflows", "images", "ppt", "zoom",
]);

/** Blank out TypeScript line/block/JSDoc comments via the TS AST while preserving newlines and every runtime token. */
function stripTypeScriptComments(file, text) {
  if (!text.includes("//") && !text.includes("/*")) return text;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const ranges = [];
  const seen = new Set();
  const collect = (list) => {
    if (!list) return;
    for (const range of list) {
      const key = `${range.pos}:${range.end}`;
      if (!seen.has(key)) { seen.add(key); ranges.push(range); }
    }
  };
  const visit = (node) => {
    collect(ts.getLeadingCommentRanges(text, node.pos));
    collect(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  if (!ranges.length) return text;
  ranges.sort((a, b) => a.pos - b.pos);
  let out = "", cursor = 0;
  for (const { pos, end } of ranges) {
    if (pos < cursor) continue;
    out += text.slice(cursor, pos) + text.slice(pos, end).replace(/[^\n]/g, " ");
    cursor = end;
  }
  return out + text.slice(cursor);
}

// Blank out Rust line/nested-block comments and #[cfg(test)] items while preserving newlines and string literals.
function stripRustCommentsAndTests(text) {
  let out = "", i = 0;
  const n = text.length;
  const blank = (from, to) => { out += text.slice(from, to).replace(/[^\n]/g, " "); };
  const skipString = (start) => {
    let j = start + 1;
    while (j < n) {
      if (text[j] === "\\") { j += 2; continue; }
      if (text[j] === '"') return j + 1;
      j++;
    }
    return n;
  };
  const matchRawString = (pos) => {
    let j = pos;
    if (text[j] === "b" && text[j + 1] === "r") j += 2;
    else if (text[j] === "r") j += 1;
    else return -1;
    let hashes = 0;
    while (j < n && text[j] === "#") { hashes++; j++; }
    if (text[j] !== '"') return -1;
    j++;
    const close = '"' + "#".repeat(hashes);
    const end = text.indexOf(close, j);
    return end === -1 ? n : end + close.length;
  };
  const skipBlockComment = (start) => {
    let j = start + 2, depth = 1;
    while (j < n && depth > 0) {
      if (text[j] === "/" && text[j + 1] === "*") { depth++; j += 2; }
      else if (text[j] === "*" && text[j + 1] === "/") { depth--; j += 2; }
      else j++;
    }
    return j;
  };
  const skipWsAndComments = (pos) => {
    let j = pos;
    while (j < n) {
      if (/\s/.test(text[j])) { j++; continue; }
      if (text[j] === "/" && text[j + 1] === "/") {
        const nl = text.indexOf("\n", j + 2);
        j = nl === -1 ? n : nl + 1;
        continue;
      }
      if (text[j] === "/" && text[j + 1] === "*") { j = skipBlockComment(j); continue; }
      break;
    }
    return j;
  };
  const skipBalanced = (start, open, close) => {
    let j = start + 1, depth = 1;
    while (j < n && depth > 0) {
      if (text[j] === "/" && text[j + 1] === "/") {
        const nl = text.indexOf("\n", j + 2);
        j = nl === -1 ? n : nl + 1;
        continue;
      }
      if (text[j] === "/" && text[j + 1] === "*") { j = skipBlockComment(j); continue; }
      const rawEnd = (text[j] === "r" || text[j] === "b") ? matchRawString(j) : -1;
      if (rawEnd !== -1) { j = rawEnd; continue; }
      if (text[j] === '"') { j = skipString(j); continue; }
      if (text[j] === "'") {
        if (text[j + 1] === "\\") {
          j += 2;
          if (j < n) j++;
          while (j < n && text[j] !== "'" && text[j] !== "\n") j++;
          if (j < n && text[j] === "'") j++;
          continue;
        }
        if (text[j + 1] !== "'" && text[j + 2] === "'") {
          j += 3;
          continue;
        }
      }
      if (text[j] === open) depth++;
      else if (text[j] === close) depth--;
      j++;
    }
    return j;
  };
  const skipCfgTestItem = (start) => {
    let j = start;
    while (j < n) {
      j = skipWsAndComments(j);
      if (text[j] === "#" && text[j + 1] === "[") { j = skipBalanced(j + 1, "[", "]"); continue; }
      break;
    }
    while (j < n) {
      if (text[j] === "/" && text[j + 1] === "/") {
        const nl = text.indexOf("\n", j + 2);
        j = nl === -1 ? n : nl + 1;
        continue;
      }
      if (text[j] === "/" && text[j + 1] === "*") { j = skipBlockComment(j); continue; }
      const rawEnd = (text[j] === "r" || text[j] === "b") ? matchRawString(j) : -1;
      if (rawEnd !== -1) { j = rawEnd; continue; }
      if (text[j] === '"') { j = skipString(j); continue; }
      if (text[j] === "{") return skipBalanced(j, "{", "}");
      if (text[j] === ";") return j + 1;
      j++;
    }
    return n;
  };
  while (i < n) {
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      const end = nl === -1 ? n : nl;
      blank(i, end);
      i = end;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      const end = skipBlockComment(i);
      blank(i, end);
      i = end;
      continue;
    }
    const rawEnd = (text[i] === "r" || text[i] === "b") ? matchRawString(i) : -1;
    if (rawEnd !== -1) { out += text.slice(i, rawEnd); i = rawEnd; continue; }
    if (text[i] === '"') { const end = skipString(i); out += text.slice(i, end); i = end; continue; }
    if (text[i] === "#" && text[i + 1] === "[") {
      const attrEnd = skipBalanced(i + 1, "[", "]");
      const attrBody = text.slice(i + 2, attrEnd - 1);
      if (/^\s*cfg\s*\(\s*(?:test|all\s*\(\s*test\b)/u.test(attrBody)) {
        const itemEnd = skipCfgTestItem(attrEnd);
        blank(i, itemEnd);
        i = itemEnd;
        continue;
      }
      out += text.slice(i, attrEnd);
      i = attrEnd;
      continue;
    }
    out += text[i++];
  }
  return out;
}

const namePatterns = new Map();
/** Counts the plugin names one platform source carries (G1). Exported for tests. */
export const countPlatformPluginNames = (file, text, { plugins, integrations, uuids = [] }) => {
  if (!PLATFORM_SOURCE.test(file) || !plugins.length || typeof text !== "string") return 0;
  const either = (ids) => ids.map((id) => id.replace(/[-.]/g, "\\$&")).join("|");
  const distinct = plugins.filter((id) => !GENERIC_PLATFORM_WORDS.has(id));
  const key = `${plugins.join(",")};${integrations.join(",")};${uuids.join(",")}`;
  const alternatives = either(plugins), all = either([...plugins, ...integrations]), distinctAlt = either(distinct);
  let patterns = namePatterns.get(key);
  if (!patterns) {
    patterns = [
      new RegExp(`\\bio\\.molis\\.work\\.(?:${all})(?![a-z0-9-])`, "g"),
      new RegExp(`@molis-ai/molis-work-plugin-(?:${alternatives})(?![a-z0-9-])`, "g"),
      ...(integrations.length ? [new RegExp(`@molis-ai/molis-work-integration-(?:${either(integrations)})(?![a-z0-9-])`, "g")] : []),
      // A quoted short id in a DOM element-name position (`createElement("goals")`, `createElementNS(ns, …)`) names an
      // element, not a plugin (user 2026-12-05, §5.9 item 109); distinct plugin names in every other code position still count.
      ...(distinct.length ? [new RegExp(`(?<!\\bcreateElement\\(\\s*|\\bcreateElementNS\\(\\s*[^,()]*,\\s*)(["'\`])(?:${distinctAlt})\\1`, "g")] : []),
      new RegExp(`(["'\`])(?:(?:${alternatives})[.:_](?:[a-z]|\\1)|(?:goal_ids?|feed_item|inbox_entry)\\1)|\`(?:${alternatives})[.:_]\\$\\{`, "g"),
      /\bUNTRUSTED_FEED_ITEM_DATA\b/g,
      ...(distinct.length ? [new RegExp(`(?<![\\w.-])\\.(?:${distinctAlt})-[a-z]`, "g")] : []),
      ...(distinct.length ? [new RegExp(`\\bdata-(?:${distinctAlt})-[a-z]`, "g")] : []),
      ...(uuids.length ? [new RegExp(`(?<![0-9a-f-])(?:${uuids.join("|")})(?![0-9a-f-])`, "g")] : []),
    ];
    namePatterns.set(key, patterns);
  }
  const code = file.endsWith(".rs") ? stripRustCommentsAndTests(text) : stripTypeScriptComments(file, text);
  const base = file.slice(file.lastIndexOf("/") + 1);
  return patterns.reduce((count, pattern) => count + (code.match(pattern) ?? []).length, 0)
    + (distinct.some((id) => base.startsWith(`${id}-`) || base.startsWith(`${id}.`)) ? 1 : 0);
};

// The platform's own interface words (decision 97, user 2026-12-14): a sentence there says what a plugin does without naming one. A plugin
// is named by its display name in each language, read from its own dictionary (`<prefix>.directory.name` and `<prefix>.connection.title`,
// including official-integration provider dictionaries under `plugins/official-integrations/catalog/providers/<id>/locales/`), and for
// catalog integrations that declare their display name in code (`spec(id, name, ...)`, manifest `name`, or web-search `{ id, title }`).
// Short generic ids are left out as in code. `apps/workbench/resources/locales/catalog/*.json` holds dev component-board sample copy, not
// shipped platform copy, so it is intentionally excluded. `modules/local-collab/public/locales/*.json` uses a flat key->string map.
// This list only makes the guardrail stricter (decision 90).
const PLATFORM_DICTIONARY = /^(?:apps\/workbench\/resources|horizontal\/plugin-studio|modules\/shelf|modules\/local-collab\/public)\/locales\/([a-z]{2}(?:-[A-Za-z]+)?)\.json$/;
const PLUGIN_DICTIONARY = /^plugins\/(?:(?:native|official-integrations|content)|official-integrations\/catalog\/providers)\/([a-z0-9-]+)\/locales\/([a-z]{2}(?:-[A-Za-z]+)?)\.json$/;
const INTEGRATION_SPEC_SOURCE = /^plugins\/official-integrations\/catalog\/src\/(?:services\/([^/]+)\/(?:spec|index)\.ts|web-search\.ts)$/;
// Molis Account OAuth login IdP keys name the external sign-in provider, not a plugin (coordinator ruling #220).
// `workbench.work-line-specimens.kind-todo` is a dev component-board specimen label (`/__ui/catalog/work-line`, analogous to `catalog/*.json`).
const EXEMPT_PLATFORM_KEYS = new Set([
  "workbench.account.sign-in-with-github",
  "workbench.account.link-github",
  "workbench.account.if-all-methods-lost-recover-original-method-through",
  "workbench.work-line-specimens.kind-todo",
]);
const messagesOf = (text) => {
  try {
    const parsed = JSON.parse(text ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (parsed.messages && typeof parsed.messages === "object" && !Array.isArray(parsed.messages)) return parsed.messages;
      return parsed;
    }
    return {};
  } catch { return {}; }
};
const stringsOf = (value) => {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object" && !Array.isArray(value) && value.forms && typeof value.forms === "object" && !Array.isArray(value.forms)) {
    return Object.values(value.forms).filter((entry) => typeof entry === "string");
  }
  return [];
};

// Plugin display names that are genuinely ordinary vocabulary or shared platform concepts in that specific language (decision 90:
// exemption is strictly by display value, never by plugin directory id, so distinctive ZH/JA/EN display names such as 差异对比,
// 收件箱/Inbox, 问题记录/Issue, 演示稿/PPT, 问卷/Forms, 待办/Todo/ToDo stay strictly blocked).
const ORDINARY_DISPLAY_NAMES = new Set([
  // Ordinary Chinese words / platform concepts (existing + empirically verified platform vocabulary):
  "目标", "订阅", "简报", "数据表", "自动", "图片", "文档", "工作流", "风险", "编写代码",
  // Ordinary Japanese words / platform concepts (`フォーム` is also a substring of `プラットフォーム`):
  "画像", "フォーム", "ワークフロー", "リスク",
  // Ordinary English/Latin technical or platform-concept words:
  "Diff", "Git", "Images", "Pages", "Risk", "Schedule", "Workflows", "Zoom",
]);

/** Each plugin's display name per locale: { locale: [names] }. Exported for tests. */
export const pluginDisplayNames = (files, read) => {
  const byLocale = new Map();
  const locales = new Set();
  const add = (locale, id, value) => {
    if (!id || typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed || ORDINARY_DISPLAY_NAMES.has(trimmed)) return;
    locales.add(locale);
    if (!byLocale.has(locale)) byLocale.set(locale, new Set());
    byLocale.get(locale).add(trimmed);
  };
  const shared = [];
  for (const file of files) {
    const match = PLUGIN_DICTIONARY.exec(file);
    if (match) {
      locales.add(match[2]);
      const isContentPack = file.startsWith("plugins/content/");
      for (const [key, value] of Object.entries(messagesOf(read(file)))) {
        if ((key.endsWith(".directory.name") || key.endsWith(".connection.title") || (isContentPack && key === `${match[1]}.title`)) && typeof value === "string") {
          add(match[2], match[1], value);
        }
      }
      continue;
    }
    const specMatch = INTEGRATION_SPEC_SOURCE.exec(file);
    if (!specMatch) continue;
    const text = read(file);
    if (typeof text !== "string") continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const prop = (object, name) => object.properties.find((item) => ts.isPropertyAssignment(item)
      && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name);
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "spec"
        && node.arguments.length >= 2 && ts.isStringLiteralLike(node.arguments[0]) && ts.isStringLiteralLike(node.arguments[1])) {
        shared.push([node.arguments[0].text, node.arguments[1].text]);
      } else if (ts.isObjectLiteralExpression(node)) {
        if (specMatch[1] && file.endsWith("/index.ts")) {
          const uuid = prop(node, "plugin_uuid"), name = prop(node, "name");
          if (uuid && name && ts.isStringLiteralLike(name.initializer)) shared.push([specMatch[1], name.initializer.text]);
        } else if (file.endsWith("/web-search.ts")) {
          const id = prop(node, "id"), title = prop(node, "title");
          if (id && title && ts.isStringLiteralLike(id.initializer) && ts.isStringLiteralLike(title.initializer)) {
            shared.push([id.initializer.text, title.initializer.text]);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const file of files) {
    const dict = PLATFORM_DICTIONARY.exec(file);
    if (dict) locales.add(dict[1]);
  }
  for (const locale of locales) for (const [id, name] of shared) add(locale, id, name);
  const names = {};
  for (const [locale, set] of byLocale) names[locale] = [...set];
  return names;
};

/** How many words of one platform dictionary name a plugin; a Latin name counts as a whole word. Exported for tests. */
export const countDictionaryPluginNames = (text, names) => {
  const patterns = names.map((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return /^[\x20-\x7e]+$/.test(name) ? new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`) : new RegExp(escaped);
  });
  return Object.entries(messagesOf(text)).filter(([key, value]) => !EXEMPT_PLATFORM_KEYS.has(key)
    && stringsOf(value).some((entry) => patterns.some((pattern) => pattern.test(entry)))).length;
};

/** Plugin names per platform source file (TS/JS + desktop Rust) and platform dictionary: { file: count }, only files with at least one.
 * Note: `apps/local-host/src/release-profiles.json` is release-distribution JSON configuration (`defaultProjectPlugins`, decision Q5), not platform code. */
export function measurePlatformPluginNames(snapshot, isSource) {
  const read = (file) => snapshot.read(file);
  const ids = pluginIdsOf(snapshot.files, read);
  const names = pluginDisplayNames(snapshot.files, read);
  const counts = {};
  for (const file of snapshot.files) {
    const dictionary = PLATFORM_DICTIONARY.exec(file);
    const count = dictionary ? countDictionaryPluginNames(read(file), names[dictionary[1]] ?? [])
      : ((isSource(file) && PLATFORM_SOURCE.test(file)) || PLATFORM_RUST_SOURCE.test(file))
        ? countPlatformPluginNames(file, read(file), ids) : 0;
    if (count) counts[file] = count;
  }
  return counts;
}

const HINT = "make it a public declaration any plugin can make (specs/plugin-specials-demotion §5), or move it into the plugin";

/** The guardrail: every platform place that names a plugin is listed with its exact count; anything else is a problem line. */
export function platformPluginNameProblems(snapshot, isSource) {
  const counts = measurePlatformPluginNames(snapshot, isSource);
  const text = snapshot.read(PLATFORM_PLUGIN_NAMES_FILE);
  let places = {};
  if (text !== null) {
    try {
      places = JSON.parse(text).places ?? {};
    } catch {
      return [`${PLATFORM_PLUGIN_NAMES_FILE} is not valid JSON`];
    }
  }
  const problems = [];
  for (const [file, entry] of Object.entries(places)) {
    if (!Number.isInteger(entry?.count) || entry.count < 1 || typeof entry?.remove_by !== "string" || !entry.remove_by.trim()) {
      problems.push(`${PLATFORM_PLUGIN_NAMES_FILE}: ${file} needs a positive "count" and the item or lane that removes it ("remove_by")`);
    }
  }
  for (const [file, count] of Object.entries(counts)) {
    const listed = places[file]?.count ?? 0;
    if (count > listed) problems.push(`${file} names a plugin ${count} time${count === 1 ? "" : "s"}${listed ? ` (listed: ${listed})` : ""}; ${HINT}`);
  }
  for (const [file, entry] of Object.entries(places)) {
    const count = counts[file] ?? 0;
    if (Number.isInteger(entry?.count) && count < entry.count) {
      problems.push(`${PLATFORM_PLUGIN_NAMES_FILE}: ${file} now names a plugin ${count} time${count === 1 ? "" : "s"}, not ${entry.count}; ${count ? "lower" : "delete"} its line`);
    }
  }
  return problems;
}
