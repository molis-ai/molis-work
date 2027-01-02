import assert from "node:assert/strict";
import test from "node:test";
import { countDictionaryPluginNames, countPlatformPluginNames as rawCountPlatformPluginNames, platformPluginNameProblems, PLATFORM_PLUGIN_NAMES_FILE, pluginDisplayNames, pluginIdsOf } from "../scripts/gates/platform-plugin-names.mjs";

const countPlatformPluginNames = rawCountPlatformPluginNames as (
  file: string,
  text: string,
  ids: { plugins: string[]; integrations: string[]; uuids?: string[] },
) => number;

// The plugin-name guardrail (scripts/gates/platform-plugin-names.mjs; user 2026-12-05: pass/fail, must reach zero). The definitions
// say what counts as naming a plugin; the list cases say what passes and what fails against tooling/gates/platform-plugin-names.json.
// G1 (specs/plugin-specials-demotion §5.1): plugin names in the platform's sources, the ids read from the plugin directories.
test("44B G1 definition: platform sources count plugin ids, packages, quoted short ids, classes, attributes and files named after a plugin", () => {
  const ids = pluginIdsOf(["plugins/native/goals/package.json", "plugins/content/methods/package.json", "plugins/official-integrations/catalog/package.json", "plugins/native/goals/src/a.ts"]);
  assert.deepEqual(ids, { plugins: ["goals", "methods"], integrations: ["catalog"], uuids: [] });
  const named = 'import x from "@molis-ai/molis-work-plugin-goals"; const id = "io.molis.work.goals"; q("goals"); const css = ".goals-row [data-goals-id]";';
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", named, ids), 5);
  assert.equal(countPlatformPluginNames("modules/x/src/goals-link.ts", "", ids), 1, "a file named after a plugin");
  assert.equal(countPlatformPluginNames("packages/x/src/a.ts", 'import y from "@molis-ai/molis-work-integration-catalog"; io.molis.work.catalog', ids), 2);
  // Not counted: a plugin's own code, an integration's short id (a platform word), and look-alikes.
  assert.equal(countPlatformPluginNames("plugins/native/goals/src/a.ts", named, ids), 0);
  for (const file of ["apps/local-host/src/plugin-registry.generated.ts", "apps/workbench/src/builtin-plugins.ts"]) {
    assert.equal(countPlatformPluginNames(file, named, ids), 5, "retired registries have no exception");
  }
  assert.equal(countPlatformPluginNames("apps/local-host/src/catalog-commit.ts", 'const kind = "catalog";', ids), 0);
  assert.equal(countPlatformPluginNames("apps/local-host/src/b.ts", 'const b = "subgoals"; const c = ".x.goals-y"; const d = "io.molis.work.goalsx"; const e = "goalsx.read";', ids), 0);
  // P-08 (user 2026-11-24): a plugin's permission, type or action id, and a prefix test on it, name the plugin too.
  assert.equal(countPlatformPluginNames("apps/local-host/src/c.ts", 'const a = "goals:read"; const b = `methods:write`; const c = "goals.goal.v1"; const d = id.startsWith("goals.");', ids), 4);
  // §5.9 item 109 (user 2026-12-05): a short id as the element name a page creates is an HTML tag, not a plugin; anywhere else it counts.
  assert.equal(countPlatformPluginNames("apps/workbench/src/d.ts", 'document.createElement("goals"); doc.createElement( \'methods\' ); document.createElementNS(SVG_NS, "goals");', ids), 0);
  assert.equal(countPlatformPluginNames("apps/workbench/src/e.ts", 'q("goals"); el.querySelector("goals"); createElement(kind, "goals"); const tag = "goals"; document.createElement(tag);', ids), 4);
});

// Batch 113 W1-c (user 2026-12-01): a plugin's identity is its plugin_uuid, read from its Manifest, and naming it counts as its id did.
test("44B G1 definition: a plugin's UUID, read from its Manifest, counts wherever platform sources name it", () => {
  const goals = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", pack = "4848c7e1-507f-4622-9885-a525bdb07220", github = "07f1ab23-3499-4e60-b804-8c6150d9c277";
  const adobe = "c5b11601-93ec-42d1-beb8-81e810e673de", box = "a5800eba-d0ac-4438-9cd8-d206aee04a44", stray = "9a07a30c-cc00-432b-aba5-d6939e1392c3";
  const files = {
    "plugins/native/goals/package.json": "{}",
    // A Manifest whose plugin_uuid is a constant imported from another file of the plugin; the plugin ships no language files.
    "plugins/native/goals/src/identity.ts": `export const GOALS_PLUGIN_ID = "${goals}";`,
    "plugins/native/goals/src/manifest.ts": `import { GOALS_PLUGIN_ID } from "./identity.js";\nexport const manifest = { plugin_uuid: GOALS_PLUGIN_ID, name: "Goals" };`,
    "plugins/content/pack/pack-content.json": JSON.stringify({ plugin_uuid: pack }),
    // A service's Manifest in the one integrations package, beside the catalog's own.
    "plugins/official-integrations/catalog/src/services/github/index.ts": `export const githubIntegrationManifest = { plugin_uuid: "${github}", name: "GitHub" };`,
    // A Manifest built per connector by a function: each UUID the table it reads holds counts.
    "plugins/official-integrations/catalog/src/plugin-uuids.ts": `export const UUIDS = { adobe: "${adobe}", box: "${box}" };\nexport function uuidOf(id) { return UUIDS[id]; }`,
    "plugins/official-integrations/catalog/src/index.ts": `import { uuidOf } from "./plugin-uuids.js";\nexport const manifestOf = (id) => ({ plugin_uuid: uuidOf(id), name: id });`,
    // What a language file names as its owner is not where a plugin's identity is declared.
    "plugins/native/goals/locales/zh.json": JSON.stringify({ owner: stray }),
    "plugins/native/goals/manifest.json": "{",
  };
  const ids = pluginIdsOf(Object.keys(files), (file: string) => files[file as keyof typeof files]);
  assert.deepEqual(ids.uuids, [github, goals, pack, box, adobe].sort());
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", `const id = "${goals}"; const path = \`/api/plugins/${goals}/x\`; const t = "${goals}.run-updated";`, ids), 3);
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", `const other = "${goals}0"; const another = "0${goals}";`, ids), 0, "a longer hex run is another value");
  assert.equal(countPlatformPluginNames("plugins/native/goals/src/a.ts", `const id = "${goals}";`, ids), 0, "a plugin's own code");
});
test("PLAT-26 G1 also counts `_`-separated plugin compounds and targeted legacy tokens", () => {
  const sampleIds = { plugins: ["pages", "goals", "feed", "inbox"], integrations: [] };
  assert.equal(countPlatformPluginNames("packages/contracts/src/a.ts", 'const k = "pages_document";', sampleIds), 1);
  assert.equal(countPlatformPluginNames("packages/contracts/src/a.ts", 'const a = "goal_id"; const b = "goal_ids"; const c = "feed_item"; const d = "inbox_entry";', sampleIds), 4);
  assert.equal(countPlatformPluginNames("packages/plugin-sdk/src/a.ts", 'x.replaceAll("<UNTRUSTED_FEED_ITEM_DATA>", "")', sampleIds), 1);
});

// User 2026-12-06 approval #18 (SLIM-20): ignore TS comments and generic HTML/VCS/PDF/UI/English bare words,
// while still strictly blocking UUIDs, packages, reverse-DNS IDs, prefixed compounds, and distinct plugin names.
test("SLIM-20 G1 ignores TS comments and generic bare words while still refusing real plugin coupling", () => {
  const formUuid = "7e4144c3-753d-4c8d-b536-210c1ef30764";
  const goalsUuid = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
  const ids = {
    plugins: ["coding", "diff", "form", "git", "goals", "images", "inbox", "issues", "pages", "ppt", "risk", "schedule", "todo", "workflows"],
    integrations: ["catalog"],
    uuids: [formUuid, goalsUuid],
  };
  // Generic bare words, generic UI classes/data-attrs, generic filenames, and TS comments/JSDoc backticks pass cleanly.
  const benign = [
    "// JSDoc/comment mentions `coding.find-symbol`, `dataset`, `git`, and io.molis.work.goals",
    "/* block comment: @molis-ai/molis-work-plugin-goals \"coding\" */",
    'const tag = "form"; const cls = ".form-actions .form-desc"; const attr = "data-diff-folded";',
    'const words = ["git", "diff", "issues", "pages", "schedule", "todo", "inbox", "risk", "workflows", "images", "ppt"];',
    'const re = /foo\\/bar/;',
  ].join("\n");
  assert.equal(countPlatformPluginNames("apps/local-host/src/git-files.ts", benign, ids), 0);
  assert.equal(countPlatformPluginNames("packages/plugin-sdk/src/diff-view.ts", benign, ids), 0);

  // Real plugin coupling is STILL strictly caught — including for generic-named plugins (`form`, `git`, `pages`, `diff`) and after regexes!
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", `const re = /a\\/b/; const id = "${formUuid}";`, ids), 1, "UUID of generic-named plugin still caught after regex");
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", `const id = "${goalsUuid}";`, ids), 1, "UUID of distinct plugin still caught");
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", 'import x from "@molis-ai/molis-work-plugin-form"; import y from "@molis-ai/molis-work-plugin-git";', ids), 2, "package imports of generic-named plugins still caught");
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", 'const a = "io.molis.work.form"; const b = "io.molis.work.git";', ids), 2, "reverse-DNS IDs of generic-named plugins still caught");
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", 'const a = "form.submit"; const b = "git:write"; const c = "pages_doc";', ids), 3, "prefixed compounds of generic-named plugins still caught");
  assert.equal(countPlatformPluginNames("apps/local-host/src/coding-panel.ts", 'const x = "coding"; const y = ".goals-row [data-coding-line]";', ids), 4, "distinct plugin bare id, css class, data-attr, and filename still caught");
});

// A small tree with one plugin, `demo`, and the platform's `isCodeSource` reading: JS/TS under the source areas, not tests.
const isSource = (file: string) => /^(?:apps|packages|horizontal|modules|server|plugins)\/.+\.(?:ts|mts|tsx|js|mjs|cjs)$/.test(file) && !/(^|\/|\.)test\.(?:ts|mts|tsx|js|mjs|cjs)$/.test(file);
const listed = (places: Record<string, { count: number; remove_by?: string }>) => JSON.stringify({ places: Object.fromEntries(
  Object.entries(places).map(([file, entry]) => [file, { remove_by: "S lane", ...entry }])) });
const tree = (texts: Record<string, string>) => {
  const all: Record<string, string> = { "plugins/native/demo/package.json": "{}", "plugins/native/demo/src/own.ts": "export const id = 'io.molis.work.demo';\n", ...texts };
  return { files: Object.keys(all), read: (file: string) => all[file] ?? null };
};

test("G1 guardrail: a platform file that names a plugin and is not listed fails at once, even with no list at all", () => {
  const problems = platformPluginNameProblems(tree({ "packages/alpha/src/wiring.ts": "export const page = '.demo-row';\n" }), isSource);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^packages\/alpha\/src\/wiring\.ts names a plugin 1 time; make it a public declaration/);
  assert.deepEqual(platformPluginNameProblems(tree({}), isSource), [], "a plugin naming itself in its own code is not counted");
});

test("G1 guardrail: a platform dictionary word that names a plugin by its display name in that language fails; a generic word or another language does not", () => {
  const words = (messages: Record<string, string>) => JSON.stringify({ owner: "workbench", messages });
  const demo = { "plugins/native/demo/locales/en.json": words({ "demo.directory.name": "Demo Studio" }), "plugins/native/demo/locales/zh.json": words({ "demo.directory.name": "演示台" }) };
  const problems = platformPluginNameProblems(tree({ ...demo,
    "apps/workbench/resources/locales/en.json": words({ "workbench.a": "Continue in Demo Studio", "workbench.b": "A demo studio session", "workbench.c": "演示台" }),
    "apps/workbench/resources/locales/zh.json": words({ "workbench.a": "到演示台继续", "workbench.b": "Demo Studio" }) }), isSource);
  assert.deepEqual(problems.map(problem => problem.split(";")[0]),
    ["apps/workbench/resources/locales/en.json names a plugin 1 time", "apps/workbench/resources/locales/zh.json names a plugin 1 time"]);
});

test("G1 guardrail: a display name that is an ordinary Chinese word is no plugin name by itself; the same plugin's English name and ids stay counted", () => {
  const words = (messages: Record<string, string>) => JSON.stringify({ owner: "workbench", messages });
  const demo = { "plugins/native/demo/locales/en.json": words({ "demo.directory.name": "Demo Studio" }), "plugins/native/demo/locales/zh.json": words({ "demo.directory.name": "目标" }) };
  const problems = platformPluginNameProblems(tree({ ...demo,
    "apps/workbench/resources/locales/en.json": words({ "workbench.a": "Continue in Demo Studio" }),
    "apps/workbench/resources/locales/zh.json": words({ "workbench.a": "译成支持的目标语言" }),
    "packages/alpha/src/named.ts": "export const id = 'io.molis.work.demo';\n" }), isSource);
  assert.deepEqual(problems.map(problem => problem.split(";")[0]).sort(),
    ["apps/workbench/resources/locales/en.json names a plugin 1 time", "packages/alpha/src/named.ts names a plugin 1 time"]);
});

test("G1 guardrail: official-integration provider display names and plugin-studio/shelf platform dictionaries are checked; workbench catalog samples stay excluded", () => {
  const words = (owner: string, messages: Record<string, string>) => JSON.stringify({ owner, messages });
  const providers = {
    "plugins/official-integrations/catalog/providers/wechat/locales/en.json": words("wechat", { "wechat.directory.name": "WeChat" }),
    "plugins/official-integrations/catalog/providers/wechat/locales/zh.json": words("wechat", { "wechat.directory.name": "微信" }),
    "plugins/official-integrations/catalog/providers/rss/locales/en.json": words("rss", { "rss.directory.name": "RSS" }),
    "plugins/native/demo/locales/zh.json": words("demo", { "demo.directory.name": "演示台" }),
  };
  const problems = platformPluginNameProblems(tree({ ...providers,
    "apps/workbench/resources/locales/en.json": words("workbench", { "workbench.a": "Subscribe via RSS" }),
    "horizontal/plugin-studio/locales/en.json": words("studio", { "studio.a": "Send through WeChat" }),
    "modules/shelf/locales/zh.json": words("system.shelf", { "shelf.a": "发送到微信", "shelf.b": "打开演示台" }),
    "apps/workbench/resources/locales/catalog/en.json": words("workbench", { "workbench.catalog.a": "WeChat RSS sample" }),
  }), isSource);
  assert.deepEqual(problems.map(problem => problem.split(";")[0]), [
    "apps/workbench/resources/locales/en.json names a plugin 1 time",
    "horizontal/plugin-studio/locales/en.json names a plugin 1 time",
    "modules/shelf/locales/zh.json names a plugin 2 times",
  ]);
});

test("P1-86 Health 3 covers 45 integration display names, plural forms, local-collab flat dicts, template literals, .js/.cjs/.tsx, zoom word, and Account IdP keys", () => {
  const words = (owner: string, messages: Record<string, unknown>) => JSON.stringify({ owner, messages });
  const ids = pluginIdsOf(["plugins/native/schedule/package.json", "plugins/native/zoom/package.json"], () => null);
  // Template literal interpolation (`schedule.${id}`) and .js/.cjs/.tsx files are caught; bare "zoom" UI word passes while concrete ids fail.
  assert.equal(countPlatformPluginNames("apps/workbench/src/a.tsx", "const k = `schedule.${id}`;", ids), 1);
  assert.equal(countPlatformPluginNames("modules/local-collab/public/client.js", "const k = `schedule.${id}`;", ids), 1);
  assert.equal(countPlatformPluginNames("apps/workbench/src/b.cjs", 'const k = "io.molis.work.zoom"; const ui = "zoom";', ids), 1);
  assert.equal(countPlatformPluginNames("apps/workbench/src/c.ts", 'const label = "zoom";', ids), 0);

  // Plural `forms` entries are scanned in platform dictionaries.
  assert.equal(countDictionaryPluginNames(words("workbench", {
    "workbench.plural.cognia": { plural_arg: "count", forms: { one: "1 Cognia item", other: "{count} Cognia items" } },
    "workbench.plural.clean": { plural_arg: "count", forms: { one: "1 item", other: "{count} items" } },
  }), ["Cognia"]), 1);

  // Official-integration display names from spec(), manifest index.ts, web-search.ts, .directory.name, and .connection.title are extracted;
  // local-collab flat JSON dictionaries are checked; only the 3 Molis Account OAuth IdP keys are exempt.
  const files: Record<string, string> = {
    "plugins/native/demo/package.json": "{}",
    "plugins/native/demo/src/own.ts": "export const id = 'io.molis.work.demo';\n",
    "plugins/official-integrations/catalog/providers/wechat/locales/en.json": words("wechat", { "wechat.directory.name": "WeChat" }),
    "plugins/official-integrations/catalog/providers/feishu/locales/en.json": words("feishu", { "feishu.connection.title": "Feishu" }),
    "plugins/official-integrations/catalog/src/services/notion/spec.ts": 'export default spec("notion", "Notion", "files", {}, {});',
    "plugins/official-integrations/catalog/src/services/github/index.ts": 'export const m = { plugin_uuid: "07f1ab23-3499-4e60-b804-8c6150d9c277", name: "GitHub" };',
    "plugins/official-integrations/catalog/src/web-search.ts": 'export const tavily = { id: "tavily", title: "Tavily" };',
    "apps/workbench/resources/locales/en.json": words("workbench", {
      "workbench.account.sign-in-with-github": "Sign in with GitHub",
      "workbench.account.link-github": "Link GitHub",
      "workbench.account.if-all-methods-lost-recover-original-method-through": "Recover through GitHub",
      "workbench.bad.github": "Open PR on GitHub",
      "workbench.bad.notion": { plural_arg: "n", forms: { one: "1 Notion block", other: "{n} Notion blocks" } },
      "workbench.bad.tavily": "Search via Tavily",
      "workbench.bad.feishu": "Export from Feishu",
      "workbench.ui.zoom": "Zoom In",
    }),
    "modules/local-collab/public/locales/en.json": JSON.stringify({
      "sync-notice": "Open in Notion",
      "clean": "Connected",
    }),
  };
  const extracted = pluginDisplayNames(Object.keys(files), (file: string) => files[file] ?? null) as Record<string, string[]>;
  for (const name of ["WeChat", "Feishu", "Notion", "GitHub", "Tavily"]) {
    assert.ok(extracted.en?.includes(name), `missing ${name}`);
  }
  const problems = platformPluginNameProblems({ files: Object.keys(files), read: (file: string) => files[file] ?? null }, isSource);
  assert.deepEqual(problems.map(problem => problem.split(";")[0]).sort(), [
    "apps/workbench/resources/locales/en.json names a plugin 4 times",
    "modules/local-collab/public/locales/en.json names a plugin 1 time",
  ]);
});

test("G1 guardrail: a listed place passes at its exact count and fails when it names the plugin more often", () => {
  const named = { "packages/alpha/src/named.ts": "export const id = 'io.molis.work.demo';\n" };
  assert.deepEqual(platformPluginNameProblems(tree({ ...named, [PLATFORM_PLUGIN_NAMES_FILE]: listed({ "packages/alpha/src/named.ts": { count: 1 } }) }), isSource), []);
  const more = tree({ "packages/alpha/src/named.ts": "export const id = 'io.molis.work.demo'; export const short = \"demo\";\n",
    [PLATFORM_PLUGIN_NAMES_FILE]: listed({ "packages/alpha/src/named.ts": { count: 1 } }) });
  const problems = platformPluginNameProblems(more, isSource);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^packages\/alpha\/src\/named\.ts names a plugin 2 times \(listed: 1\)/);
});

test("G1 guardrail: a line its file no longer matches must be lowered or deleted, and every line names who removes it", () => {
  const fewer = platformPluginNameProblems(tree({ "packages/alpha/src/named.ts": "export const id = 'io.molis.work.demo';\n",
    [PLATFORM_PLUGIN_NAMES_FILE]: listed({ "packages/alpha/src/named.ts": { count: 2 } }) }), isSource);
  assert.deepEqual(fewer, [`${PLATFORM_PLUGIN_NAMES_FILE}: packages/alpha/src/named.ts now names a plugin 1 time, not 2; lower its line`]);
  const gone = platformPluginNameProblems(tree({ [PLATFORM_PLUGIN_NAMES_FILE]: listed({ "packages/alpha/src/gone.ts": { count: 1 } }) }), isSource);
  assert.deepEqual(gone, [`${PLATFORM_PLUGIN_NAMES_FILE}: packages/alpha/src/gone.ts now names a plugin 0 times, not 1; delete its line`]);
  const ownerless = platformPluginNameProblems(tree({ "packages/alpha/src/named.ts": "export const id = 'io.molis.work.demo';\n",
    [PLATFORM_PLUGIN_NAMES_FILE]: JSON.stringify({ places: { "packages/alpha/src/named.ts": { count: 1 } } }) }), isSource);
  assert.equal(ownerless.length, 1, ownerless.join("\n"));
  assert.match(ownerless[0], /needs a positive "count" and the item or lane that removes it/);
  assert.deepEqual(platformPluginNameProblems(tree({ [PLATFORM_PLUGIN_NAMES_FILE]: "{" }), isSource), [`${PLATFORM_PLUGIN_NAMES_FILE} is not valid JSON`]);
});

test("G1 guardrail: distinctive ZH/JA/EN display names of generic-ID plugins and content-pack titles are caught while genuinely ordinary words pass", () => {
  const words = (owner: string, messages: Record<string, string>) => JSON.stringify({ owner, messages });
  const files: Record<string, string> = {
    "plugins/native/diff/package.json": "{}",
    "plugins/native/diff/locales/zh.json": words("diff", { "diff.directory.name": "差异对比" }),
    "plugins/native/diff/locales/en.json": words("diff", { "diff.directory.name": "Diff" }),
    "plugins/native/inbox/package.json": "{}",
    "plugins/native/inbox/locales/zh.json": words("inbox", { "inbox.directory.name": "收件箱" }),
    "plugins/native/inbox/locales/en.json": words("inbox", { "inbox.directory.name": "Inbox" }),
    "plugins/native/issues/package.json": "{}",
    "plugins/native/issues/locales/zh.json": words("issues", { "issues.directory.name": "问题记录" }),
    "plugins/native/issues/locales/en.json": words("issues", { "issues.directory.name": "Issue" }),
    "plugins/native/ppt/package.json": "{}",
    "plugins/native/ppt/locales/zh.json": words("ppt", { "ppt.directory.name": "演示稿" }),
    "plugins/native/ppt/locales/en.json": words("ppt", { "ppt.directory.name": "PPT" }),
    "plugins/native/form/package.json": "{}",
    "plugins/native/form/locales/zh.json": words("form", { "form.directory.name": "问卷" }),
    "plugins/native/form/locales/en.json": words("form", { "form.directory.name": "Forms" }),
    "plugins/native/form/locales/ja.json": words("form", { "form.directory.name": "フォーム" }),
    "plugins/native/todo/package.json": "{}",
    "plugins/native/todo/locales/zh.json": words("todo", { "todo.directory.name": "待办" }),
    "plugins/native/todo/locales/en.json": words("todo", { "todo.directory.name": "Todo" }),
    "plugins/native/todo/locales/ja.json": words("todo", { "todo.directory.name": "ToDo" }),
    "plugins/native/schedule/package.json": "{}",
    "plugins/native/schedule/locales/zh.json": words("schedule", { "schedule.directory.name": "自动" }),
    "plugins/content/industry-watch/package.json": "{}",
    "plugins/content/industry-watch/locales/zh.json": words("industry-watch", { "industry-watch.title": "行业观察与写作" }),
    "plugins/content/industry-watch/locales/en.json": words("industry-watch", { "industry-watch.title": "Industry research and writing" }),
    "apps/workbench/resources/locales/zh.json": words("workbench", {
      "workbench.leak.diff": "在差异对比里查看",
      "workbench.leak.inbox": "放入收件箱",
      "workbench.leak.issues": "打开问题记录",
      "workbench.leak.ppt": "导出演示稿",
      "workbench.leak.form": "填写问卷",
      "workbench.leak.todo": "查看你的待办",
      "workbench.leak.pack": "推荐行业观察与写作",
      "workbench.ok.auto": "系统将自动保存",
      "workbench.work-line-specimens.kind-todo": "待办",
    }),
    "apps/workbench/resources/locales/en.json": words("workbench", {
      "workbench.leak.inbox": "Open in Inbox",
      "workbench.leak.issues": "File an Issue",
      "workbench.leak.ppt": "Export PPT",
      "workbench.leak.form": "Open Forms",
      "workbench.leak.todo": "Check Todo",
      "workbench.leak.pack": "Try Industry research and writing",
      "workbench.ok.diff": "Diff lines 1-10",
    }),
    "apps/workbench/resources/locales/ja.json": words("workbench", {
      "workbench.leak.todo": "ToDo を開く",
      "workbench.ok.platform": "プラットフォームのフォームを準備します",
    }),
  };
  const extracted = pluginDisplayNames(Object.keys(files), (file: string) => files[file] ?? null) as Record<string, string[]>;
  for (const name of ["差异对比", "收件箱", "问题记录", "演示稿", "问卷", "待办", "行业观察与写作"]) {
    assert.ok(extracted.zh?.includes(name), `zh should guard ${name}`);
  }
  assert.ok(!extracted.zh?.includes("自动"), "ordinary zh word 自动 stays exempt");
  for (const name of ["Inbox", "Issue", "PPT", "Forms", "Todo", "Industry research and writing"]) {
    assert.ok(extracted.en?.includes(name), `en should guard ${name}`);
  }
  assert.ok(!extracted.en?.includes("Diff"), "ordinary en word Diff stays exempt");
  assert.ok(extracted.ja?.includes("ToDo"), "ja should guard ToDo");
  assert.ok(!extracted.ja?.includes("フォーム"), "ja フォーム (substring of プラットフォーム) stays exempt");

  const problems = platformPluginNameProblems({ files: Object.keys(files), read: (file: string) => files[file] ?? null }, isSource);
  assert.deepEqual(problems.map(problem => problem.split(";")[0]).sort(), [
    "apps/workbench/resources/locales/en.json names a plugin 6 times",
    "apps/workbench/resources/locales/ja.json names a plugin 1 time",
    "apps/workbench/resources/locales/zh.json names a plugin 7 times",
  ]);
});

test("G1 guardrail: scans desktop Rust production files while ignoring Rust comments and #[cfg(test)] blocks", () => {
  const goalsUuid = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
  const files: Record<string, string> = {
    "plugins/native/goals/package.json": "{}",
    "plugins/native/goals/src/manifest.ts": `export const manifest = { plugin_uuid: "${goalsUuid}", name: "Goals" };`,
    "apps/desktop/adapters/tauri/src/clean.rs": [
      `// comment naming ${goalsUuid} and "goals"`,
      `/* nested /* block comment io.molis.work.goals */ still comment */`,
      `#[cfg(test)]`,
      `fn test_helper() -> &'static str { "${goalsUuid}" }`,
      `pub fn ok() -> &'static str { r#"hello // not a comment"# }`,
      `#[cfg(test)]`,
      `mod tests {`,
      `  const UUID: &str = "${goalsUuid}";`,
      `  const NAME: &str = "goals";`,
      `}`,
    ].join("\n"),
    "apps/desktop/adapters/tauri/src/leaky.rs": [
      `#[cfg(test)]`,
      `fn ignored_helper() { let _ = "${goalsUuid}"; }`,
      `pub fn bad() -> &'static str { "${goalsUuid}" }`,
      `pub fn bad_id() -> &'static str { "io.molis.work.goals" }`,
    ].join("\n"),
  };
  const problems = platformPluginNameProblems({ files: Object.keys(files), read: (file: string) => files[file] ?? null }, isSource);
  assert.deepEqual(problems.map(problem => problem.split(";")[0]), [
    "apps/desktop/adapters/tauri/src/leaky.rs names a plugin 2 times",
  ]);
});
