// Per-file source counts for scripts/check-health-gates.mjs (specs/archive/repository-anti-corruption §4.13). Each rule counts
// per file; scripts/check-health-gates.mjs turns every rule here into a metric that measures the head and the merge-base with
// this same code, so a change of definition needs no re-baselining, and --update cannot launder growth. A rule with `absolute`
// fails on any hit whatever the merge-base holds.
//
// Batch 113-2 (user 2026-11-29, first pile item 5) deleted the number locks that guarded only form: old names, empty catches
// and `*_SCRIPT` constants in browser programs, direct ellipsis cuts, raw fetch in browser programs and packed statements.
// What stays guards a hard rule of AGENTS.md: no plugin names in the platform, unified partitions, zero dual track, and the
// one place the timing curves are written.
//
// COUNTING DEFINITIONS. This header is the one place they are written down (tooling/gates/README.md repeats them for readers).
//
// Which files: the TypeScript sources under apps, horizontal, modules, packages, plugins, server and tooling (not tests,
// fixtures, dist or .d.ts), the entry's isSource. These rules read sources only, because a test names things as fixtures.
//
// curveLiterals         POLISH-33 (specs/screen-polish, roadmap decision 61): a `cubic-bezier(` followed by a number, anywhere
//                       in the text of a SOURCE (code, a style in a template literal, a comment). The product's curves are
//                       written once, in the design system's baseline (`packages/design-system/resources/`, JSON, not scanned
//                       here) and reach a style as `var(--ease-…)` and a script as the computed value of that variable. The
//                       resolver that writes the function from the baseline's numbers (`cubic-bezier(${…})`) is not a literal.
//                       Tests are out of scope. Absolutely zero: a file with one fails whatever the merge-base holds.
import path from "node:path";
import ts from "typescript";
import { measureZeroDualTrack, zeroDualTrackRetiredProblems } from "./zero-dual-track.mjs";

// POLISH-33: a timing curve written out with its numbers.
const CURVE_LITERAL = /cubic-bezier\(\s*[-+.\d]/gi;

const TEST_SOURCE_FILE = /^tests\/.+\.(?:ts|mts|mjs)$/;
const ASSERT_RECEIVER = /^(?:assert|strict|nodeAssert)$/;

function unwrapTypeNodes(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    node = node.expression;
  }
  return node;
}

function isStringOrUndefinedMatcher(expression) {
  const node = unwrapTypeNodes(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return true;
  if (ts.isIdentifier(node) && node.text === "undefined") return true;
  if (ts.isVoidExpression(node)) return true;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return isStringOrUndefinedMatcher(node.left) || isStringOrUndefinedMatcher(node.right);
  }
  if (ts.isCallExpression(node)) {
    const callee = unwrapTypeNodes(node.expression);
    if (ts.isIdentifier(callee) && callee.text === "String") return true;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "JSON" && callee.name.text === "stringify") return true;
  }
  return false;
}

/**
 * F-TEST-03: `assert.throws(fn, "message")` and `assert.rejects(p, "message")` pass a string as Node's 2nd argument (`validateError`),
 * which Node treats as a failure message ONLY when no error is thrown and otherwise accepts ANY error (even a TypeError or SyntaxError).
 * Exported for unit and mutation tests.
 */
export function findStringAssertMatchers(file, text) {
  if (!TEST_SOURCE_FILE.test(file) || file.endsWith(".d.ts") || typeof text !== "string") return [];
  if (!text.includes("throws") && !text.includes("rejects")) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const violations = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length === 2) {
      const callee = unwrapTypeNodes(node.expression);
      let method = null;
      let receiver = null;
      if (ts.isPropertyAccessExpression(callee)) {
        method = callee.name.text;
        receiver = unwrapTypeNodes(callee.expression);
      } else if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
        method = callee.argumentExpression.text;
        receiver = unwrapTypeNodes(callee.expression);
      }
      const isAssert = receiver !== null && (
        (ts.isIdentifier(receiver) && ASSERT_RECEIVER.test(receiver.text))
        || (ts.isPropertyAccessExpression(receiver) && ASSERT_RECEIVER.test(receiver.name.text))
      );
      if ((method === "throws" || method === "rejects") && isAssert && isStringOrUndefinedMatcher(node.arguments[1])) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(`${file}:${line + 1}: assert.${method}() with 2 arguments passes a string or undefined as validateError; pass an error matcher (RegExp, Error constructor, object, or predicate) as argument 2 and move the message to argument 3`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

/** Absolute gate across all tracked `tests/**` files forbidding 2-argument string/undefined `assert.throws` / `assert.rejects`. */
export function testAssertMatcherProblems(snapshot) {
  const problems = [];
  for (const file of snapshot.files) {
    if (!TEST_SOURCE_FILE.test(file) || file.endsWith(".d.ts")) continue;
    const text = snapshot.read(file);
    if (text !== null) problems.push(...findStringAssertMatchers(file, text));
  }
  return problems;
}

/** Counts one file. `text` is the whole file; `inSource` is false for tests. Exported for the tests of the definitions. */
export const countFile = (file, text, { inSource = false } = {}) => {
  const counts = { curveLiterals: 0 };
  if (inSource) counts.curveLiterals = (text.match(CURVE_LITERAL) ?? []).length;
  return counts;
};

// One pass over a snapshot serves the counter above; identical file text across head and merge-base parses once.
const passes = new WeakMap();
const fileCountCache = new Map();
const measureSnapshot = (snapshot, { isSource }) => {
  let result = passes.get(snapshot);
  if (result) return result;
  result = { curveLiterals: {} };
  for (const file of snapshot.files) {
    if (isSource(file)) {
      const text = snapshot.read(file);
      if (text === null) {
        continue;
      }
      const cached = fileCountCache.get(file);
      const counts = cached && cached.text === text ? cached.counts : countFile(file, text, { inSource: true });
      if (!cached || cached.text !== text) {
        fileCountCache.set(file, { text, counts });
      }
      for (const [rule, count] of Object.entries(counts)) {
        if (count) {
          result[rule][file] = count;
        }
      }
    }
  }
  passes.set(snapshot, result);
  return result;
};

// G1 (specs/plugin-specials-demotion/spec.md §5.1, 44B): the platform names no plugin. In the platform's sources (apps, packages,
// horizontal, modules, server; the two generated plugin registries are not counted) each of these counts one: a plugin id as
// `io.molis.work.<id>`, a plugin package `@molis-ai/molis-work-plugin-<id>`, a short id as a whole quoted string, a quoted string that
// starts with the short id and `.`, `:` or `_` (a type `coding.report.v1`, an action `goals.create`, a permission `feed:read`,
// a subject kind `pages_document`, a prefix test `startsWith("goals.")`; user 2026-11-24, 44B review P-08, tightened in PR #2),
// targeted legacy compound tokens (`"goal_id"`, `"goal_ids"`, `"feed_item"`, `"inbox_entry"`, `UNTRUSTED_FEED_ITEM_DATA`),
// a `.<id>-…` class and a `data-<id>-…` attribute; a file named after a plugin. A short id quoted as the element name of
// `createElement(…)` / `createElementNS(ns, …)` is an HTML tag name and does not count (user 2026-12-05, §5.9 item 109)
// (`<id>-….ts`, `<id>.ts`) counts one more. An official integration counts
// by its package `@molis-ai/molis-work-integration-<id>` and `io.molis.work.<id>` (its short ids, such as `catalog`, are platform words
// too). The ids are read from the plugin directories of the same snapshot (plugins/native, plugins/content and
// plugins/official-integrations), never written here. Since batch 113 W1-c a plugin's identity is its `plugin_uuid`: each UUID a plugin
// directory's Manifests declare as `plugin_uuid` counts one wherever it appears, as `io.molis.work.<id>` did (user 2026-12-01).
const PLATFORM_SOURCE = /^(?:apps|packages|horizontal|modules|server)\//;
const GENERATED_PLUGIN_REGISTRIES = new Set(["apps/local-host/src/plugin-registry.generated.ts", "apps/workbench/src/builtin-plugins.ts"]);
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
  return { plugins: of(false), integrations: of(true), uuids: read ? pluginUuidsOf(files, read) : [], hostPermissions: read ? hostPermissionsOf(files, read) : [] };
};

/** The file that owns the Manifest permission names the Host's own plugin services check (`schedule:read` is the Host scheduler's). */
const HOST_PERMISSIONS_FILE = "apps/local-host/src/plugin-service-permissions.ts";
/** Those names, read from the owner's quoted `<namespace>:<name>` strings in the same snapshot: never written down here. */
const hostPermissionsOf = (files, read) => !files.includes(HOST_PERMISSIONS_FILE) ? []
  : [...new Set([...(read(HOST_PERMISSIONS_FILE) ?? "").matchAll(/"([a-z][a-z0-9_-]*:[a-z][a-z0-9_]*)"/g)].map((match) => match[1]))].sort();

const namePatterns = new Map();
/** Counts the plugin names one platform source carries (G1). Exported for tests. */
export const countPlatformPluginNames = (file, text, { plugins, integrations, uuids = [], hostPermissions = [] }) => {
  if (!PLATFORM_SOURCE.test(file) || GENERATED_PLUGIN_REGISTRIES.has(file) || !plugins.length || typeof text !== "string") return 0;
  const either = (ids) => ids.map((id) => id.replace(/[-.]/g, "\\$&")).join("|");
  const key = `${plugins.join(",")};${integrations.join(",")};${uuids.join(",")};${hostPermissions.join(",")}`, alternatives = either(plugins), all = either([...plugins, ...integrations]);
  let patterns = namePatterns.get(key);
  if (!patterns) {
    patterns = [
      new RegExp(`\\bio\\.molis\\.work\\.(?:${all})(?![a-z0-9-])`, "g"),
      new RegExp(`@molis-ai/molis-work-plugin-(?:${alternatives})(?![a-z0-9-])`, "g"),
      ...(integrations.length ? [new RegExp(`@molis-ai/molis-work-integration-(?:${either(integrations)})(?![a-z0-9-])`, "g")] : []),
      // A quoted short id in a DOM element-name position (`createElement("form")`, the name after `createElementNS(ns, …)`) names an
      // HTML element, not a plugin (user 2026-12-05, §5.9 item 109); every other position still counts.
      new RegExp(`(?<!\\bcreateElement\\(\\s*|\\bcreateElementNS\\(\\s*[^,()]*,\\s*)(["'\`])(?:${alternatives})\\1`, "g"),
      // A permission the Host's own plugin service checks (`schedule:read`, the Host scheduler's) is the platform's word, read from its
      // owner (user 2026-12-05, §5.9 item 109); a plugin's own permission, type or action id still counts (P-08).
      new RegExp(`(["'\`])${hostPermissions.length ? `(?!(?:${either(hostPermissions)})\\1)` : ""}(?:(?:${alternatives})[.:_](?:[a-z]|\\1)|(?:goal_ids?|feed_item|inbox_entry)\\1)`, "g"),
      /\bUNTRUSTED_FEED_ITEM_DATA\b/g,
      new RegExp(`(?<![\\w.-])\\.(?:${alternatives})-[a-z]`, "g"),
      new RegExp(`\\bdata-(?:${alternatives})-[a-z]`, "g"),
      ...(uuids.length ? [new RegExp(`(?<![0-9a-f-])(?:${uuids.join("|")})(?![0-9a-f-])`, "g")] : []),
    ];
    namePatterns.set(key, patterns);
  }
  const base = file.slice(file.lastIndexOf("/") + 1);
  return patterns.reduce((count, pattern) => count + (text.match(pattern) ?? []).length, 0)
    + (plugins.some((id) => base.startsWith(`${id}-`) || base.startsWith(`${id}.`)) ? 1 : 0);
};

// G3, the path half (specs/plugin-specials-demotion §8, user 2026-11-24 「106 先加路径半」): a platform loop over partitions takes them from
// `listPartitions()` (the personal space first, its root from `partitionRoot()`), never by listing the `projects/` directory itself or by
// iterating `listProjects()`, which leaves the personal space out. Counted per platform source, so each file may only fall: a direct
// `readdir`/`readdirSync` of a `projects…` path, and a `for … of …listProjects()` or `listProjects().forEach/map/flatMap/filter/some/every/reduce`.
// A list the person sees (their projects, without the personal space) is the one use of `listProjects()` that stays; it reads the same as
// a loop, so it is counted too and may only not grow in its file. Exported for tests.
const PARTITION_PATH_PATTERNS = [
  /\breaddir(?:Sync)?\(\s*(?:(?:path\.)?join\([^)]*?)?(?:\bprojects\w*\b|(["'`])projects\1)/g,
  /\bfor\s*\((?:const|let|var)\s[^;)]*?\sof\s[^)]*?\blistProjects\(\s*\)/g,
  /\blistProjects\(\s*\)\s*\.(?:forEach|map|flatMap|filter|some|every|reduce)\(/g,
];
// The owner of the partition layout (`partitionRoot()`, `listPartitions()`, `partitionRootsOnDisk()`) is the one file that lists `projects/`.
const PARTITION_LAYOUT_OWNER = "modules/projects/src/project-paths.ts";
export const countPartitionPathScans = (file, text) => {
  if (!PLATFORM_SOURCE.test(file) || file === PARTITION_LAYOUT_OWNER || typeof text !== "string") return 0;
  return PARTITION_PATH_PATTERNS.reduce((count, pattern) => count + (text.match(pattern) ?? []).length, 0);
};
const measurePartitionPathScans = (snapshot, { isSource }) => {
  const result = {};
  for (const file of snapshot.files) {
    if (!isSource(file) || !PLATFORM_SOURCE.test(file)) continue;
    const count = countPartitionPathScans(file, snapshot.read(file));
    if (count) result[file] = count;
  }
  return result;
};

// G3, the SQL half (specs/plugin-specials-demotion implementation plan §8, batches 107–109): a plugin's data lives in its partition, so its business
// SQL needs no `project_id` filter and its tables no `project_id` column. Counted per plugin source, so each file may only fall: a comparison of
// `project_id` with a bound parameter (`project_id = ?`, `project_id IN (?…`, `project_id = :name` / `@name` / `$name`) and a `project_id`
// column declared `TEXT` or `INTEGER`. The text is read as written, so SQL built from pieces (a column name in a variable) is not seen; review
// reads it by the rule. Exported for tests.
const PARTITION_PROJECT_ID_SQL_PATTERNS = [
  /\bproject_id\s*(?:=|\bIN\s*\(?)\s*(?:\?|[:@$][A-Za-z_]\w*)/gi,
  /\bproject_id\s+(?:TEXT|INTEGER)\b/gi,
];
const PLUGIN_SOURCE = /^plugins\//;
export const countPartitionProjectIdSql = (file, text) => {
  if (!PLUGIN_SOURCE.test(file) || typeof text !== "string") return 0;
  return PARTITION_PROJECT_ID_SQL_PATTERNS.reduce((count, pattern) => count + (text.match(pattern) ?? []).length, 0);
};
const measurePartitionProjectIdSql = (snapshot, { isSource }) => {
  const result = {};
  for (const file of snapshot.files) {
    if (!isSource(file) || !PLUGIN_SOURCE.test(file)) continue;
    const count = countPartitionProjectIdSql(file, snapshot.read(file));
    if (count) result[file] = count;
  }
  return result;
};

const platformNamePasses = new WeakMap();
const measurePlatformPluginNames = (snapshot, { isSource }) => {
  let result = platformNamePasses.get(snapshot);
  if (result) return result;
  result = {};
  const ids = pluginIdsOf(snapshot.files, (file) => snapshot.read(file));
  for (const file of snapshot.files) {
    if (!isSource(file) || !PLATFORM_SOURCE.test(file)) continue;
    const count = countPlatformPluginNames(file, snapshot.read(file), ids);
    if (count) result[file] = count;
  }
  platformNamePasses.set(snapshot, result);
  return result;
};

/**
 * The rules, in the shape the entry turns into metrics. `measure(snapshot, scope)` returns { file: count } for a snapshot
 * (a file list plus a reader) and the entry's `isSource` predicate.
 */
export const SOURCE_COUNT_RULES = [...[
  { id: "curveLiterals", title: "Timing curves written out with their numbers in sources", summary: "curve literals",
    what: "cubic-bezier literals", hint: "use var(--ease-quint), var(--ease-spring) or var(--ease-reveal); a script reads the variable's computed value",
    absolute: (counts) => Object.entries(counts).map(([file, count]) => `curveLiterals: ${file} writes ${count} cubic-bezier literal${count === 1 ? "" : "s"}; the curves are written only in packages/design-system/resources/ — use var(--ease-quint), var(--ease-spring) or var(--ease-reveal), and in a script read the variable's computed value`) },
].map((rule) => ({ ...rule, measure: (snapshot, scope) => measureSnapshot(snapshot, scope)[rule.id] })),
  { id: "platformPluginNames", title: "Plugin names in platform sources (G1)", summary: "plugin names in the platform",
    what: "plugin names in a platform source", hint: "make it a public declaration any plugin can make (specs/plugin-specials-demotion §5), or move it into the plugin",
    measure: (snapshot, scope) => measurePlatformPluginNames(snapshot, scope) },
  { id: "partitionPathScans", title: "Platform loops that list projects/ or iterate listProjects() (G3 path half)", summary: "partition path scans",
    what: "platform loops over partitions that list projects/ or iterate listProjects()",
    hint: "walk listPartitions() and take each root from partitionRoot(); listProjects() is only the person's own list of projects",
    measure: (snapshot, scope) => measurePartitionPathScans(snapshot, scope) },
  { id: "partitionProjectIdSql", title: "project_id filters and columns in plugin SQL (G3 SQL half)", summary: "project_id in plugin SQL",
    what: "project_id filters or columns in a plugin's SQL",
    hint: "a plugin's database belongs to one partition: drop the project_id column and filter, and take the project from the call when it is needed",
    measure: (snapshot, scope) => measurePartitionProjectIdSql(snapshot, scope),
    // Batch 109-3: every plugin library is its partition's own, so the count is absolute zero (specs/unified-partition-plugins/unified-assembly-design.md, G3).
    absolute: (counts) => Object.entries(counts ?? {}).map(([file, count]) => `partitionProjectIdSql: ${file} has ${count} project_id filter${count === 1 ? "" : "s"} or column${count === 1 ? "" : "s"} in its SQL; a plugin's database belongs to one partition, so take the project from the call when it is needed`) },
  { id: "zeroDualTrackRetired", title: "Names of the mechanisms batch 109-3 deleted (G2 retired)", summary: "retired dual-track names",
    what: "names of a deleted dual-track or privileged mechanism",
    hint: "a plugin runs once in each partition it is added to; only a Host surface runs in the Home (scripts/gates/zero-dual-track.mjs)",
    measure: (snapshot, { isSource }) => measureZeroDualTrack(snapshot, isSource, "retired"), absolute: zeroDualTrackRetiredProblems },
  { id: "zeroDualTrackPending", title: "Names of the dual-track and privileged mechanisms still being removed (G2 pending)", summary: "pending dual-track names",
    what: "names of a dual-track or privileged mechanism still being removed",
    hint: "these only fall: read the plugin's facts from its partition instance and the Home install table (scripts/gates/zero-dual-track.mjs)",
    measure: (snapshot, { isSource }) => measureZeroDualTrack(snapshot, isSource, "pending") },
];
