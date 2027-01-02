import assert from "node:assert/strict";
import test from "node:test";
import { checkPluginTranslations, repositoryProblems, scanFile, scanTree, summarise, workingTreeSnapshot } from "../scripts/gates/translations.mjs";

const DIR = "plugins/native/alpha", ID = "example.publisher.alpha";
const ZH = DIR + "/locales/zh.json", EN = DIR + "/locales/en.json", UI = DIR + "/src/ui.ts";
const manifest = DIR + "/src/manifest.ts";
const messages = (locale: string, words: Record<string, unknown>, owner = ID) =>
  JSON.stringify({ format_version: 1, owner, locale, messages: words });
const core = () => ({
  [manifest]: 'import { OWNER as id } from "./id.js"; export const manifest = { plugin_uuid: id, ui: { contributions: [], locales: { default: "zh", available: ["en", "zh"], text_prefix: "alpha" } } };',
  [DIR + "/src/id.ts"]: 'export const OWNER = "example.publisher.alpha";',
  [ZH]: messages("zh", { "alpha.page.open": "打开{name}", "alpha.page.close": "关闭", "alpha.page.unused": "旧" }),
  [EN]: messages("en", { "alpha.page.open": "Open {name}", "alpha.page.close": "Close", "alpha.page.unused": "Old" }),
  [UI]: [
    'import { t as sayOwn } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'const labels = Object.freeze({ open: "alpha.page.open", close: "alpha.page.close" });',
    'export const render = (opened: boolean) => sayOwn.text(opened ? labels.open : labels.close);',
    '// sayOwn("alpha.page.comment")',
  ].join("\n"),
  "tests/skip.test.ts": 'L("source from a test")',
  [DIR + "/dist/built.ts"]: 'L("built file")',
});
function read(files: Record<string, string>) {
  return scanTree({ files: Object.keys(files), read: (file: string) => files[file] ?? null });
}

test("the repository scans .ts/.mts/.tsx/.js/.mjs/.cjs source scope and retains the readText convention", () => {
  const files = core();
  const result = read({ ...files,
    [DIR + "/src/view.spec.ts"]: 'readText("alpha.page.missing");',
    [DIR + "/src/view.mts"]: 'const captions = ["原文"]; readText(captions[i]);',
    [DIR + "/src/view.test.mts"]: 'readText("alpha.page.test");',
    [DIR + "/src/view.tsx"]: 'readText("alpha.page.tsx");',
    [DIR + "/src/view.js"]: 'readText("alpha.page.js");',
    [DIR + "/src/view.mjs"]: 'readText("alpha.page.mjs");',
    [DIR + "/src/view.cjs"]: 'readText("alpha.page.cjs");',
  });
  assert.deepEqual(
    result.calls.filter(call => call.callee === "readText").map(call => call.key).sort(),
    ["alpha.page.cjs", "alpha.page.js", "alpha.page.missing", "alpha.page.mjs", "alpha.page.tsx", "原文"],
  );
});

test("PRM-10 4c: an unused word, a key built at runtime, a missing translation and a different argument each block the repository, and pass once undone", () => {
  const words = (zh: Record<string, string>, en: Record<string, string>) => ({ [ZH]: messages("zh", zh), [EN]: messages("en", en) });
  const zh = { "alpha.page.open": "打开{name}", "alpha.page.close": "关闭" }, en = { "alpha.page.open": "Open {name}", "alpha.page.close": "Close" };
  const clean = { ...core(), ...words(zh, en) };
  const blocks = (files: Record<string, string>) => repositoryProblems(read(files));
  assert.deepEqual(blocks(clean), []);
  assert.equal(blocks({ ...clean, ...words({ ...zh, "alpha.page.extra": "多" }, { ...en, "alpha.page.extra": "More" }) }).length, 1, "a word nothing reads");
  assert.equal(blocks({ ...clean, [DIR + "/src/state.ts"]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const said = (state: string) => t.text("alpha.page." + state);' }).length, 1,
    "a key built at runtime");
  assert.ok(blocks({ ...clean, ...words(zh, { "alpha.page.open": "Open {name}" }) })
    .some(issue => issue.includes("ui.locale_missing_key alpha.page.close")));
  assert.ok(blocks({ ...clean, ...words(zh, { ...en, "alpha.page.open": "Open {title}" }) })
    .some(issue => issue.includes("ui.locale_args alpha.page.open")));
});

test("104-2 a raise site's message written in a person's words blocks the repository; an English one naming its words by key passes", () => {
  const zh = { "alpha.page.open": "打开{name}", "alpha.page.close": "关闭" }, en = { "alpha.page.open": "Open {name}", "alpha.page.close": "Close" };
  const clean = { ...core(), [ZH]: messages("zh", zh), [EN]: messages("en", en),
    [DIR + "/src/errors.ts"]: 'import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk"; export const alphaErrors = defineErrorCodes("alpha", { gone: "not_found" });' };
  const raised = (code: string) => repositoryProblems(read({ ...clean, [DIR + "/src/use.ts"]: 'import { alphaErrors } from "./errors.js";\n' + code }))
    .filter(issue => issue.includes("raise site"));
  assert.deepEqual(raised('export const a = () => alphaErrors.gone("Note not found", { key: "alpha.page.close" });'), []);
  assert.deepEqual(raised('export const a = (why: string) => alphaErrors.gone(why, { key: "alpha.page.close" });'), [], "a message passed on is not written here");
  for (const code of [
    'export const a = () => alphaErrors.gone("没有找到这条", { key: "alpha.page.close" });',
    'export const a = (reason: "gone") => alphaErrors[reason]("没有找到");',
    'export const a = () => new ActionError("actions.not_found", "找不到");',
    'export const a = (name: string) => new Error(`读取 ${name} 失败`);',
    'export const a = (name: string) => new Error("Reading " + name + "失败");',
    'export const a = () => new Error("エラー");',
    'export const a = () => Error("タイムアウト");',
    'export const a = () => new SyntaxError("解析エラー");',
    'export const a = () => URIError("不正なURL");',
    'const msg = "読み取り失敗"; export const a = () => new Error(msg);',
    'const msg = "タイムアウト"; export const a = () => alphaErrors.gone(msg);',
    // P2-6: same const name in a later function must not overwrite an earlier function's lexical const.
    'export function a() { const msg = "读取失败"; return new Error(msg); }\nexport function b() { const msg = "ok"; return new Error(msg); }',
    'const msg = "ok";\nexport function a() { const msg = "读取失败"; return new Error(msg); }\nexport function b() { return new Error(msg); }',
    'const msg = "读取失败";\nexport function a() { const msg = "ok"; return new Error(msg); }\nexport function b() { return new Error(msg); }',
    'const part = "失败";\nexport const a = () => new Error(part + ": " + part);',
  ]) assert.equal(raised(code).length, 1, code);
  // Shadowing by a parameter or cyclic const references do not produce false positives or crash.
  assert.deepEqual(raised('const msg = "读取失败";\nexport const a = (msg: string) => new Error(msg);'), []);
  assert.deepEqual(raised('const a: string = b; const b: string = a;\nexport const f = () => new Error(a);'), []);
  // Renamed import and typed defineErrorCodes declaration are detected via AST.
  const typedAndRenamed = read({
    ...clean,
    [DIR + "/src/errors.ts"]: 'import { defineErrorCodes as makeErrors } from "@molis-ai/molis-work-plugin-sdk"; type Raiser = { gone: (m: string, t?: { key: string }) => Error }; export const typedErr: Raiser = makeErrors("alpha", { gone: "not_found" });',
    [DIR + "/src/use.ts"]: 'import { typedErr } from "./errors.js"; export const a = () => typedErr.gone("エラー", { key: "alpha.error.missing" });',
  });
  assert.ok(typedAndRenamed.problems.some(issue => issue.includes("raise site")), typedAndRenamed.problems.join("\n"));
  assert.ok(typedAndRenamed.problems.some(issue => issue.includes("alpha.error.missing")), typedAndRenamed.problems.join("\n"));
});

test("FSS-53 the locale gate reads the declared owner, t aliases, constants and both languages", () => {
  const result = read(core());
  assert.deepEqual(result.problems, []);
  assert.deepEqual(new Set(result.calls.map(call => call.key)), new Set(["alpha.page.open", "alpha.page.close"]));
  assert.deepEqual(result.dead, ["alpha.page.unused"]);
});

test("only a computed table index reads every possible word", () => {
  const render = (value: string) => read({ ...core(), [UI]: `const view = { title: "alpha.page.open", route: "alpha.page.route" }; readText(${value});` });
  for (const field of ["view.title", 'view["title"]']) {
    assert.deepEqual(render(field).calls.map(call => call.key), ["alpha.page.open"]);
  }
  assert.deepEqual(render("view[state]").calls.map(call => call.key).sort(), ["alpha.page.open", "alpha.page.route"]);
  const shorthand = read({ ...core(), [UI]: 'const title = "alpha.page.open"; const view = { title, route: makeRoute() }; readText(view.title);' });
  assert.deepEqual(shorthand.calls.map(call => call.key), ["alpha.page.open"]);
  assert.deepEqual(shorthand.dynamicCalls, []);
});

test("a string table parameter cannot vouch for a translation or a TextRef", () => {
  const result = read({ ...core(), [UI]: [
    'import { t } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'function show(labels: Record<string, string>, s: string) { return t.text(labels[s]); }',
    'type Labels = Readonly<{ [K in "open" | "close"]: string }>;',
    'function mapped(labels: Labels) { return t(labels.open); }',
    'function pair(labels: readonly [string, string]) { return t(labels[0]); }',
    'const mk = (keys: Record<string, string>) => ({ key: keys.x });',
    'mk({ x: `alpha.page.${s}` });',
    'const mixed = { open: "alpha.page.open", close: `alpha.page.${s}` } as const;',
    'type Mixed = (typeof mixed)[keyof typeof mixed];',
    'function fromMixed(keys: Record<string, Mixed>) { return t(keys.close); }',
  ].join("\n") });
  assert.deepEqual(result.dynamicCalls.map(call => [call.line, call.callee]), [[2, "t.text"], [4, "t"], [5, "t"], [6, "key"], [10, "t"]]);
});

test("a table parameter exposes its literal keys at the read, including a misspelling", () => {
  const result = read({ ...core(), [UI]: [
    'const labels = { open: "alpha.page.opne", close: "alpha.page.close" } as const;',
    'type Label = (typeof labels)[keyof typeof labels];',
    'type Labels = Readonly<Record<string, Label>>;',
    'function show(words: Labels, s: string) { return readText(words[s]); }',
    'const topics = { page: { open: "alpha.page.open", close: "alpha.page.close" } } as const;',
    'type Topic = (typeof topics)[keyof typeof topics]["open" | "close"];',
    'type Words = { titles: { [K in "page"]: Topic }; pair: readonly [first: Topic, second: Topic] };',
    'function help({ titles, pair }: Words) { return readText(titles.page) + readText(pair[0]); }',
  ].join("\n") });
  assert.deepEqual(result.dynamicCalls, []);
  assert.deepEqual(result.problems, [UI + ":4: no registered default word for alpha.page.opne"]);
  assert.deepEqual(new Set(result.calls.map(call => call.key)), new Set(["alpha.page.opne", "alpha.page.close", "alpha.page.open"]));
});

test("an SDK helper reads the owner's actual const table when constructing a TextRef", () => {
  const sdk = "packages/plugin-sdk/src/words.ts";
  const check = (value: string) => read({ ...core(),
    [sdk]: 'export function word<const Keys extends Record<string, string>>(keys: Keys) { return { key: keys.open }; }',
    [UI]: 'import { word as ref } from "@molis-ai/molis-work-plugin-sdk"; ref({ open: ' + value + ' });',
  });
  assert.deepEqual(check('"alpha.page.open"').dynamicCalls, []);
  assert.deepEqual(check('"alpha.page.opne"').problems, [sdk + ":1: no registered default word for alpha.page.opne"]);
  assert.deepEqual(check('`alpha.page.${s}`').dynamicCalls.map(call => call.callee), ["key"]);
});

test("TextRefs are checked where made and only text references pass their keys on", () => {
  const result = read({ ...core(), [UI]: [
    'const labels = { ready: "alpha.page.open", done: "alpha.page.close" } as const;',
    'const ref = { key: labels[state] }; readText(ref.key);',
    'const built = { key: "alpha.page." + state };',
    'const refusal = { reason, text_key: `alpha.page.${state}` }; readText(refusal.text_key);',
    'function show(word: TextRef) { return readText(word.key); }',
    'function keydown(event: KeyboardEvent) { return readText(event.key); }',
    'readText(record.key);',
    'const owned = { owner, key: makeKey(state), args };',
    'const row = { key: `row.${id}`, value };',
    'const key = `alpha.page.${state}`; const pending = { key };',
    'function field(event: Record<string, string>) { return readText(event.key); }',
    'const changed: TextRef = { ...ref, key: makeKey(state) };',
    'const partial = { ready: "alpha.page.open", done: makeKey(state) }; const bad = { key: partial[state] };',
  ].join("\n") });
  assert.deepEqual(result.dynamicCalls.map(call => call.line), [3, 4, 6, 7, 8, 10, 11, 12, 13]);
});

test("a lone key handed to a function names a record unless the function reads words", () => {
  const result = read({ ...core(), [UI]: [
    'import { say } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'export function find(key: string) { return lookup({ key }); }',
    'export function open(row: { id: string }) {',
    '  const key = row.id; lookup({ key }); lookup({ key: row.id }); lookup({ key: `row.${row.id}` }); find("session-7");',
    '  say.text({ key: row.id });',
    '}',
  ].join("\n") });
  assert.deepEqual(result.dynamicCalls.map(call => [call.line, call.callee]), [[5, "key"]]);
  assert.deepEqual(result.problems, []);
});

test("a built-in plugin reads under the text_prefix it declares, whatever its folder is called", () => {
  const dir = "plugins/native/beta-kit", owner = "example.publisher.beta", ui = dir + "/src/ui.ts";
  const result = read({ ...core(),
    [dir + "/src/manifest.ts"]: 'export const manifest = { plugin_uuid: "' + owner + '", ui: { contributions: [], locales: { default: "zh", available: ["en", "zh"], text_prefix: "bk" } } };',
    [dir + "/locales/zh.json"]: messages("zh", { "bk.page.open": "打开" }, owner),
    [dir + "/locales/en.json"]: messages("en", { "bk.page.open": "Open" }, owner),
    [ui]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("bk.page.open"); t("alpha.page.open", { name });',
  });
  assert.deepEqual(result.problems, [ui + ":1: alpha.page.open belongs to another producer"]);
});

test("same-owner named imports carry only exported translation parameters across modules", () => {
  const words = DIR + "/src/words.ts", errors = DIR + "/src/errors.ts";
  const result = read({ ...core(),
    [UI]: [
      'import { failure as fail } from "./errors.js";',
      'import { privateLabel, unrelated } from "./words.js";',
      'fail("alpha.raw-id", "alpha.page.typo");',
      'fail("alpha.raw-id", `alpha.page.${state}`);',
      'privateLabel("alpha.private"); unrelated("alpha.id");',
    ].join("\n"),
    [errors]: 'import { label } from "./words.js"; export function failure(id, key) { return label(key); }',
    [words]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const label = key => t.text(key); const privateLabel = key => t(key); export const unrelated = id => id;',
    "plugins/native/beta/src/view.ts": 'import { label } from "../../alpha/src/words.js"; label("beta.unrelated");',
  });
  assert.deepEqual(result.calls.map(call => call.key), ["alpha.page.typo"]);
  assert.equal(result.problems.length, 1);
  assert.ok(result.problems[0]?.includes("alpha.page.typo"));
  assert.deepEqual(result.dynamicCalls.map(call => [call.file, call.line]), [[UI, 4]]);
});

test("122-4 a word read through a translator that a neighbour file hands on is checked like one read through the SDK's own", () => {
  const ui = DIR + "/src/kit.ts", bound = 'import type * as sdk from "@molis-ai/molis-work-plugin-sdk/ui"; type Renderers = Pick<typeof sdk, "t" | "icon">; ';
  for (const [how, kit] of [["typed as the SDK's", bound + 'export let t: Renderers["t"]; export let icon: Renderers["icon"];'],
    ["passed on", 'export { t, icon } from "@molis-ai/molis-work-plugin-sdk/ui";'], ["imported, then exported", 'import { t, icon } from "@molis-ai/molis-work-plugin-sdk/ui"; export { t, icon };']] as const) {
    const result = read({ ...core(), [ui]: kit, [UI]: 'import { t as say, icon } from "./kit.js"; say.text("alpha.page.gone"); say("alpha.page.typo"); icon("alpha.page.icon");' });
    assert.deepEqual(result.calls.map(call => call.key), ["alpha.page.gone", "alpha.page.typo"], how);
    assert.equal(result.problems.length, 2, how);
  }
  assert.deepEqual(read({ ...core(), [ui]: "export const t = { text: id => id };", [UI]: 'import { t } from "./kit.js"; t.text("alpha.page.id");' }).calls, [], "a neighbour's own thing of the same name reads no word");
});

test("122-4 an indexed translator type must come from the SDK UI, even through a renamed type import", () => {
  const scan = (types: string) => read({ ...core(),
    [DIR + "/src/types.ts"]: types,
    [DIR + "/src/local.ts"]: 'export const t = { text: (id: string) => id }; export const tryUiText = (id: string) => id; export const icon = () => "icon";',
    [DIR + "/src/kit.ts"]: 'import type { Tools as T } from "./types.js"; export let lookup: T["t"]; export let other: T["tryUiText"];',
    [UI]: 'import { lookup, other } from "./kit.js"; lookup.text("alpha.page.id"); other("alpha.page.other");',
  });
  const local = scan('export type Tools = { t: { text(id: string): string }; tryUiText(id: string): string };');
  assert.deepEqual(local.calls, []);
  assert.deepEqual(local.problems, []);
  const pick = 'export type Tools = Pick<typeof controls, "t" | "tryUiText">;';
  for (const shape of [
    pick,
    'type Tools = Pick<typeof controls, "t" | "tryUiText">; export type { Tools };',
    'type Ports = Pick<typeof controls, "t" | "tryUiText">; export type { Ports as Tools };',
    'export type Tools = Readonly<Pick<typeof controls, "t" | "tryUiText">>;',
    'export type Tools = Required<Partial<Omit<typeof controls, "icon">>>;',
    'export type Tools = Pick<typeof controls, "icon" | "tryUiText"> & Pick<typeof controls, "t">;',
    'type Port<K extends keyof typeof controls> = Pick<typeof controls, K>; export type Tools = Port<"t"> & Port<"tryUiText">;',
    'type Frozen<T> = Readonly<T>; type WithIcons<R> = Frozen<R & Pick<typeof controls, "icon">>; export type Tools = WithIcons<Pick<typeof controls, "t" | "tryUiText">>;',
    'type Icons = { icon: unknown }; export type Tools = Omit<typeof controls, keyof Icons> & Icons;',
    'interface Base { t: unknown; tryUiText: unknown } interface Fields extends Base { icon: unknown } export type Tools = Pick<typeof controls, keyof Fields>;',
    'interface Base { t: unknown; tryUiText: unknown } interface Fields extends Base {} export type Tools = Pick<typeof controls, keyof Fields> & { icon: unknown };',
  ]) {
    const sdk = scan('import type * as controls from "@molis-ai/molis-work-plugin-sdk/ui"; ' + shape);
    assert.deepEqual(sdk.calls.map(call => call.key), ["alpha.page.id", "alpha.page.other"], shape);
    assert.equal(sdk.problems.length, 2, shape);
    assert.deepEqual(scan('import type * as controls from "./local.js"; ' + shape).calls, [], shape);
  }
  const mixed = (parts: string) => scan('import type * as sdk from "@molis-ai/molis-work-plugin-sdk/ui"; type Local = typeof import("./local.js"); ' + parts);
  for (const shape of [
    'export type Tools = Pick<typeof sdk, "icon"> & Local;',
    'type Hidden = "t" | "tryUiText"; export type Tools = Local & Omit<typeof sdk, Hidden>;',
    'type Port<K extends keyof typeof sdk> = Pick<typeof sdk, K>; export type Tools = Port<"icon"> & Local;',
    'type Fields<K extends keyof typeof sdk> = K | "icon"; export type Tools = Pick<typeof sdk, Fields<"icon">> & Local;',
    'type Hidden<K extends keyof typeof sdk> = K | "tryUiText"; export type Tools = Omit<typeof sdk, Hidden<"t">> & Local;',
    'export type Tools = Omit<typeof sdk, keyof Local> & Local;',
    'interface Base { t: unknown; tryUiText: unknown } interface Fields extends Base { icon: unknown } export type Tools = Omit<typeof sdk, keyof Fields> & Local;',
  ]) assert.deepEqual(mixed(shape).calls, [], shape);
  assert.deepEqual(mixed('export type Tools = Pick<typeof sdk, keyof Local> & Pick<typeof sdk, "icon">;').calls.map(call => call.key),
    ["alpha.page.id", "alpha.page.other"]);
  const split = mixed('export type Tools = Readonly<Pick<Local, "t"> & Pick<typeof sdk, "tryUiText">>;');
  assert.deepEqual(split.calls.map(call => call.key), ["alpha.page.other"]);
  assert.equal(split.problems.length, 1);
  assert.deepEqual(scan('import type * as controls from "@molis-ai/molis-work-plugin-sdk/ui"; type Readonly<T> = typeof import("./local.js"); export type Tools = Readonly<typeof controls>;').calls, []);
  assert.deepEqual(scan('export type Tools = typeof import("@molis-ai/molis-work-plugin-sdk/ui");').calls.map(call => call.key),
    ["alpha.page.id", "alpha.page.other"]);
});

test("62-4B-2e a word read through a platform package's entry is checked like one read through a relative import", () => {
  const kit = "packages/alpha-kit", file = "apps/demo/src/use.ts";
  const files: Record<string, string> = {
    [file]: [
      'import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";',
      'import { label, type AlphaKey } from "@molis-ai/molis-work-alpha-kit";',
      'label("workbench.alpha.typo");',
      'export function refuse({ key }: { key: AlphaKey | "" }) { return new ActionError("x", "y", { text_key: key }); }',
    ].join("\n"),
    [kit + "/package.json"]: JSON.stringify({ name: "@molis-ai/molis-work-alpha-kit" }),
    // `cycle.ts` re-exports the entry back: the search stops there instead of going round.
    [kit + "/src/index.ts"]: 'export * from "./cycle.js";\nexport * from "./words.js";\nexport { ALPHA_KEYS as KEYS, type AlphaKey } from "./keys.js";',
    [kit + "/src/cycle.ts"]: 'export * from "./index.js";',
    [kit + "/src/words.ts"]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const label = key => t.text(key);',
    [kit + "/src/keys.ts"]: 'export const ALPHA_KEYS = ["workbench.alpha.open", "workbench.alpha.close"] as const; export type AlphaKey = (typeof ALPHA_KEYS)[number];',
  };
  const result = read(files);
  // The wrapper is found through `export *`, the key type through a renamed re-export; neither reads as a key built at runtime.
  assert.deepEqual(result.calls.filter(call => call.file === file).map(call => call.key).sort(),
    ["workbench.alpha.close", "workbench.alpha.open", "workbench.alpha.typo"]);
  assert.deepEqual(result.dynamicCalls, []);
});

test("Manifest TextRefs and declared methods and roles count only their display fields", () => {
  const files = core();
  const words = {
    "alpha.directory.title": "A", "alpha.permission.reason": "B", "alpha.skill.guide.description": "C",
    "alpha.skill.guide.when-to-use": "D", "alpha.skill.guide.when-not-to-use": "E",
    "alpha.agent-role.team-lead.name": "F", "alpha.agent-role.team-lead.purpose": "G", "alpha.agent-role.other.name": "H",
  };
  const result = read({ ...files, [ZH]: messages("zh", words), [EN]: messages("en", words),
    [manifest]: 'import { methods } from "./ui.js";' + files[manifest].replace("ui: {", `name_text: { key: "alpha.directory.title" },
      permissions: [{ reason_text: { key: "alpha.permission.reason" } }],
      methods, agent: { roles: [{ role_id: "team.lead", name: "Lead" }] }, ui: {`),
    [DIR + "/src/id.ts"]: files[DIR + "/src/id.ts"] + 'export const GUIDE = "guide";',
    [UI]: `import { GUIDE as id } from "./id.js";
      export const methods = [{ skill_id: id, name: "Guide", summary: "Help", tools: [], description: "Help", when_to_use: "Now" }];
      const selection = { role_id: "other" };`,
  });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.dead.sort(), ["alpha.agent-role.other.name", "alpha.skill.guide.when-not-to-use"]);
});

test("content words follow pack TextRefs and SDK-parsed SKILL.md declarations, independent of the body", () => {
  const root = "plugins/content/handbook/", body = root + "skills/guide/SKILL.md";
  const words = { "alpha.directory.name": "A", "alpha.directory.summary": "B", "alpha.skill.guide.name": "C",
    "alpha.skill.guide.description": "D", "alpha.skill.guide.when-not-to-use": "E", "alpha.skill.else.name": "F" };
  const files = {
    [root + "pack-content.json"]: JSON.stringify({ plugin_uuid: ID, name_text: { key: "alpha.directory.name" },
      summary_text: { key: "alpha.directory.summary" }, locales: { default: "zh", available: ["zh", "en"], text_prefix: "alpha" } }),
    [root + "locales/zh.json"]: messages("zh", words), [root + "locales/en.json"]: messages("en", words),
    [body]: "---\nname: guide\ndescription: Example\napplies_to: both\n---\nalpha.skill.else.name",
  };
  const result = read(files);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.dead.sort(), ["alpha.skill.else.name", "alpha.skill.guide.when-not-to-use"]);
  // 118-2: a pack's scene names its words by key too; what neither file names is still dead, and a broken scene is reported.
  const scene = read({ ...files, [root + "blueprint.json"]: JSON.stringify({ title: { key: "alpha.skill.else.name" }, parts: [{ proposal: { name: { key: "alpha.skill.guide.when-not-to-use" } } }] }) });
  assert.deepEqual([scene.problems, scene.dead], [[], []]);
  assert.deepEqual(read({ ...files, [root + "blueprint.json"]: JSON.stringify({ title: { literal: "alpha.skill.else.name" } }) }).dead.sort(), result.dead, "only a key reference counts");
  assert.ok(read({ ...files, [root + "blueprint.json"]: "{" }).problems.some(problem => problem.includes("blueprint.json")));
  const wrongId = read({ ...files, [body]: files[body].replace("name: guide", "name: different") });
  assert.ok(wrongId.problems.some(problem => problem.includes(body)));
  assert.ok(wrongId.dead.includes("alpha.skill.guide.description"));
});

// 47-1 C (user 2026-11-22): a platform package's framed surface (the plugin studio) declares its words in its Manifest, as a plugin does.
test("FSS-53 a platform package's surface Manifest owns its words like a plugin's, and an undeclared horizontal pack fails", () => {
  const moved = Object.fromEntries(Object.entries(core()).map(([file, text]) => [file.replace(DIR, "horizontal/alpha-studio"), text]));
  const result = read(moved);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(new Set(result.calls.map((call: { key: string }) => call.key)), new Set(["alpha.page.open", "alpha.page.close"]));
  const orphan = read({ ...moved, "horizontal/alpha-studio/src/manifest.ts": "export const manifest = {};" }).problems;
  assert.ok(orphan.some((problem: string) => problem.includes("horizontal/alpha-studio/locales/en.json: no locale declaration reaches this file")), orphan.join("\n"));
});

test("FSS-53 the locale gate refuses missing English, invalid key shapes and dropped declarations", () => {
  const files = core();
  const missing = read({ ...files, [EN]: messages("en", { "alpha.page.close": "Close", "alpha.page.unused": "Old" }) }).problems;
  assert.equal(missing.length, 1);
  assert.match(missing[0], /ui\.locale_missing_key alpha\.page\.open/);
  assert.ok(read({ ...files, [UI]: files[UI] + '\nsayOwn("原文"); sayOwn("alpha.page.absent");' }).problems
    .some(problem => problem.includes('expected a stable text key at sayOwn: "原文"')));
  const dropped = read({ ...files, [manifest]: files[manifest].replace(/, locales: \{.*?\}/u, "") });
  assert.ok(dropped.problems.some(problem => problem.includes("declare the owner's ui.locales")));
  assert.ok(dropped.problems.some(problem => problem.includes(EN + ": no locale declaration")));
  // Batch 113 W1-c2: whose keys a file holds comes only from its owner's Manifest, so a pack whose owner names no prefix is refused.
  const unprefixed = read({ ...files, [manifest]: files[manifest].replace(', text_prefix: "alpha"', "") }).problems;
  assert.ok(unprefixed.some(problem => problem.includes(manifest + ": declare ui.locales.text_prefix")), unprefixed.join("\n"));
});

test("FSS-53 duplicate words, argument mismatches and a foreign file fail the locale gate", () => {
  const files = core();
  const duplicate = files[EN].replace('"alpha.page.close":"Close"', '"alpha.page.close":"Close","alpha.page.close":"Other"');
  assert.ok(read({ ...files, [EN]: duplicate }).problems.some(problem => problem.includes("alpha.page.close") && problem.includes("ui.json_repeated_name")));
  const wrongArgs = files[EN].replace("{name}", "{person}");
  assert.ok(read({ ...files, [EN]: wrongArgs }).problems.some(problem => problem.includes("ui.locale_args alpha.page.open")));
  assert.ok(read({ ...files, [EN]: files[EN].replace("alpha.page.close", "beta.page.close") }).problems
    .some(problem => problem.includes("beta.page.close") && problem.includes("ui.locale_key_owner")));
});

test("FSS-53 a browser program's forwarded title and hint count, independently of script escaping", () => {
  const frame = DIR + "/src/frame.ts", view = DIR + "/src/frame-view.ts";
  const files = core();
  const result = read({ ...files,
    [frame]: 'import { VIEW } from "./frame-view.js";\nexport const FRAME = String.raw`\nconst words = (title,hint) => globalThis.t(title) + globalThis.t.text(hint);\n` + VIEW;',
    [view]: 'export const VIEW = String.raw`\nconst urls = /^https?:\\/\\//; const line = "\\n";\nwords("alpha.page.open", "alpha.page.missing");\n`;',
    [DIR + "/src/other.ts"]: 'export const OTHER = `words("alpha.page.unrelated", "alpha.page.unrelated")`;',
  });
  assert.deepEqual(result.problems, [view + ":3: no registered default word for alpha.page.missing"]);
  assert.ok(result.calls.some(call => call.file === view && call.key === "alpha.page.open" && call.embedded));
});

test("FSS-53 SDK translator aliases cannot hide a missing or source-language key", () => {
  const files = core();
  const result = read({ ...files, [UI]: files[UI] + '\n' + [
    'export const renderPage = () => { const words = sayOwn; return `<p>${words("原句")}</p>`; };',
    'export const program = String.raw`const words = globalThis.t; const draw = words.text; draw("alpha.page.missing");`;',
  ].join('\n') });
  assert.ok(result.problems.some(problem => problem.includes('expected a stable text key at words: "原句"')));
  assert.ok(result.calls.some(call => call.embedded && call.key === "alpha.page.missing"));
  assert.ok(result.problems.some(problem => problem.includes('no registered default word for alpha.page.missing')));
});

test("FSS-53 only platform common words cross a plugin owner boundary", () => {
  const registry = "packages/design-system/resources/registry.json", owner = "apps/workbench/resources/locales/";
  const file = core()[UI] + '\nsayOwn("workbench.control.private"); sayOwn("common.control.save");';
  const platform = (locale: string) => messages(locale, { "workbench.control.private": "Private", "common.control.save": "Save",
    "workbench.skin.name": "Skin", "workbench.skin.title": "Title", "workbench.skin.unused": "Unused" }, "workbench");
  const result = read({ ...core(), [UI]: file,
    [registry]: JSON.stringify({ resources: [
      { kind: "locale", owner: "workbench", package: "@molis/workbench", path: "resources/locales" },
      { kind: "skin", owner: "design-system", package: "@molis/workbench", path: "resources/skin.json",
        title_text: { key: "workbench.skin.title" } },
    ] }),
    "apps/workbench/resources/skin.json": JSON.stringify({ name: { key: "workbench.skin.name" }, id: "workbench.skin.unused" }),
    "apps/workbench/resources/other.json": JSON.stringify({ name: { key: "workbench.skin.unused" } }),
    "apps/workbench/package.json": JSON.stringify({ name: "@molis/workbench" }),
    "apps/workbench/resources/languages.json": JSON.stringify({ format_version: 1, default: "zh", languages: [
      { tag: "zh", html_lang: "zh-CN", intl: "zh-CN", direction: "ltr", name: "简体中文" },
      { tag: "en", html_lang: "en", intl: "en-US", direction: "ltr", name: "English" },
    ] }),
    [owner + "zh.json"]: platform("zh"), [owner + "en.json"]: platform("en"),
  });
  assert.deepEqual(result.problems, [UI + ":5: workbench.control.private belongs to another producer"]);
  assert.deepEqual(result.dead.sort(), ["alpha.page.unused", "workbench.skin.unused"]);
});

test("FSS-52 the gate flags the removed translator and manifest fields even with an otherwise valid pack", () => {
  const files = core();
  const result = read({ ...files, [UI]: files[UI] + '\nLF("alpha", "中文"); globalThis.L("中文");',
    [manifest]: files[manifest].replace("contributions: []", 'contributions: [], messages: {}, translations: {}'),
  });
  assert.equal(result.problems.filter(problem => problem.includes("retired translator")).length, 2);
  assert.ok(result.problems.some(problem => problem.includes("replaced by ui.locales")));
  assert.equal(scanFile(UI, '// L("a comment")').retired.length, 0);
});

test("FSS-53 typed translators and dynamic English coverage fail on their own", () => {
  const port = DIR + "/src/words.ts", files = core();
  const typed = read({ ...files,
    [port]: 'export type Wording = (key: string, values?: Record<string, string | number>) => string;',
    [UI]: [
      'import type { Wording as Words } from "./words.js";',
      'function render(word: Words) { return word("还在使用原句"); }',
      'function inline(say: (key: string, args?: Record<string, string | number>) => string) { return say("alpha.page.absent"); }',
      'function dynamic(word: Words, status: string) { return word("alpha.page." + status); }',
    ].join("\n"),
    [EN]: messages("en", { "alpha.page.open": "Open {name}", "alpha.page.close": "Close" }),
  });
  assert.ok(typed.problems.some(problem => problem.includes("expected a stable text key at word")));
  assert.ok(typed.problems.some(problem => problem.includes("no registered default word for alpha.page.absent")));
  assert.ok(typed.dynamicCalls.some(call => call.prefix === "alpha.page."));
  assert.ok(typed.problems.some(problem => problem.includes("ui.locale_missing_key alpha.page.unused")));
});

test("FSS-53 the build-free gate refuses the same malformed packs as the SDK", () => {
  const files = core(), values = { "alpha.page.open": "Open {name}", "alpha.page.close": "Close", "alpha.page.unused": "Old" };
  assert.deepEqual(read({ ...files, [EN]: JSON.stringify({ ...JSON.parse(files[EN]), format_version: 2 }) }).problems, []);
  assert.deepEqual(read({ ...files, [EN]: JSON.stringify({ ...JSON.parse(files[EN]), ui_messages: {} }) }).problems, []);
  for (const [raw, code] of [
    [messages("en", { ...values, "alpha.page.open": { plural_arg: "x-y", forms: { other: "Open {name}" } } }), "ui.locale_placeholder"],
    [messages("en", { ...values, "alpha.page.open": "Open {name|file|files}" }), "ui.locale_old_plural"],
  ]) assert.ok(read({ ...files, [EN]: raw }).problems.some(problem => problem.includes(code)), code);
});

// D5-07 (user decision 100): the official integrations are one package whose Manifests are only in code. The gate reads its own words'
// declaration (`CATALOG_TEXT`), each service's Manifest under `src/services/<id>/`, and the catalog's table, and still refuses a missing
// pack, two owners of one directory and a declaration without a prefix; a declaration it cannot read, or a service file with no Manifest,
// is a problem too, as are the retired ui text fields.
test("D5-07 FSS-53 the one integrations package: own words, each service's Manifest and each table connector own their packs", () => {
  const ROOT = "plugins/official-integrations/catalog/", OWN = "bbf17499-9103-410e-a91d-7f34b49bffb7", MAIL = "141b6974-4801-4c93-a485-4b4349aa2342";
  const pack = (directory: string, owner: string, key: string) => Object.fromEntries(["zh", "en"].map(tag => [`${ROOT}${directory}/${tag}.json`, messages(tag, { [key]: tag }, owner)]));
  const files: Record<string, string> = {
    [ROOT + "src/fallback-text.ts"]: `const CATALOG_LOCALES = { default: "zh", available: ["zh", "en"], text_prefix: "catalog" } as const;\nexport const CATALOG_TEXT = { owner: "${OWN}", locales: CATALOG_LOCALES } as const;`,
    [ROOT + "src/services/mail/index.ts"]: `export const mailIntegrationManifest = { plugin_uuid: "${MAIL}", name: "Mail", ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "mail" } } };`,
    [ROOT + "src/index.ts"]: 'export function catalogIntegrationManifest(id) { return { plugin_uuid: id, ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: id } } }; }',
    [ROOT + "src/catalog.ts"]: 'const CATALOG = [spec("notes", "Notes")];',
    ...pack("locales", OWN, "catalog.title"), ...pack("providers/mail/locales", MAIL, "mail.title"), ...pack("providers/notes/locales", "notes-owner", "notes.title"),
  };
  assert.deepEqual(read(files).problems, []);
  const without = { ...files };
  delete without[ROOT + "providers/mail/locales/en.json"];
  assert.ok(read(without).problems.some(problem => problem.includes(ROOT + "providers/mail/locales/en.json: declared file missing")), "a declared pack that is missing");
  const twice = read({ ...files, [ROOT + "src/catalog.ts"]: 'const CATALOG = [spec("notes", "Notes"), spec("mail", "Mail")];' }).problems;
  assert.ok(twice.some(problem => problem === ROOT + "providers/mail/locales: invalid or duplicate connector locale declaration"), twice.join("\n"));
  const service = read({ ...files, [ROOT + "src/services/mail/index.ts"]: files[ROOT + "src/services/mail/index.ts"].replace(', text_prefix: "mail"', "") }).problems;
  assert.ok(service.some(problem => problem.includes(ROOT + "providers/mail/locales: declare ui.locales.text_prefix")), service.join("\n"));
  const own = read({ ...files, [ROOT + "src/fallback-text.ts"]: files[ROOT + "src/fallback-text.ts"].replace(', text_prefix: "catalog"', "") }).problems;
  assert.ok(own.some(problem => problem.includes(ROOT + "locales: declare ui.locales.text_prefix")), own.join("\n"));
  // What the gate cannot read is a problem, never a pack it skips.
  const noText = { ...files };
  delete noText[ROOT + "src/fallback-text.ts"];
  for (const tree of [noText, { ...files, [ROOT + "src/fallback-text.ts"]: "export const OTHER_TEXT = {};" }]) {
    const unread = read(tree).problems;
    assert.ok(unread.includes(ROOT + "src/fallback-text.ts: cannot read CATALOG_TEXT, the locale declaration of the package's own words"), unread.join("\n"));
  }
  const MAIL_INDEX = ROOT + "src/services/mail/index.ts";
  const noManifest = read({ ...files, [MAIL_INDEX]: 'export const mailIntegrationManifest = { name: "Mail" };' }).problems;
  assert.ok(noManifest.includes(MAIL_INDEX + ": declares no Manifest (an object with plugin_uuid)"), noManifest.join("\n"));
  const noLocales = read({ ...files, [MAIL_INDEX]: `export const mailIntegrationManifest = { plugin_uuid: "${MAIL}", ui: { contributions: [], locales: languages() } };` }).problems;
  assert.ok(noLocales.includes(MAIL_INDEX + ": cannot read ui.locales of the service's Manifest"), noLocales.join("\n"));
  const retired = read({ ...files, [MAIL_INDEX]: files[MAIL_INDEX].replace("ui: { contributions: []", 'ui: { messages: {}, contributions: []') }).problems;
  assert.ok(retired.includes(MAIL_INDEX + ": retired ui text fields"), retired.join("\n"));
});

test("P1-28 literal text_key and TextRef.key are validated in both repository mode and CLI plugin mode (including files without t imports)", () => {
  const files = core();
  const repoResult = read({ ...files,
    [DIR + "/src/errors.ts"]: [
      'export const badErr = () => ({ text_key: "alpha.error.missing" });',
      'export const badRef = () => ({ key: "alpha.page.missing" });',
      'export const goodErr = () => ({ text_key: "alpha.page.open" });',
    ].join("\n"),
  });
  assert.ok(repoResult.problems.some(p => p.includes("alpha.error.missing")), repoResult.problems.join("\n"));
  assert.ok(repoResult.problems.some(p => p.includes("alpha.page.missing")), repoResult.problems.join("\n"));
  assert.ok(!repoResult.problems.some(p => p.includes("alpha.page.open")), repoResult.problems.join("\n"));

  const pluginManifest = {
    plugin_uuid: ID,
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "alpha" } },
  };
  const pluginFiles: Record<string, string> = {
    "locales/zh.json": messages("zh", { "alpha.error.known": "已知", "alpha.page.open": "打开" }),
    "locales/en.json": messages("en", { "alpha.error.known": "Known", "alpha.page.open": "Open" }),
    // No t() import at all — only error text_key and a defineErrorCodes raiser's words { key } after its message
    "src/errors.js": [
      'export const a = () => ({ text_key: "alpha.error.missing" });',
      'const errs = defineErrorCodes("alpha", { bad: "invalid" });',
      'export const b = () => errs.bad("msg", { key: "alpha.error.typo" });',
      'export const c = (k) => ({ text_key: "alpha.error." + k });',
      'export const d = () => ({ text_key: "alpha.error.known" });',
      // The message can be anything that names it: words read for it, a variable, a concatenation.
      'export const e = (why) => errs.bad(ui.text("alpha.page.open"), { key: "alpha.error.read-message" });',
      'export const f = (why) => errs.bad(why, { key: "alpha.error.variable-message" });',
      'export const g = (why) => errs.bad("failed: " + why, { key: "alpha.error.joined-message" });',
      // A call that is not a raiser passes its `{ key }` as data: no words are read from it.
      'export const i = (client, action, name) => client.invoke(action, { key: name });',
      // A message in a person's words is noted for a third-party plugin, not blocked (104-2).
      'export const h = () => new ActionError("alpha.broken", "坏了");',
    ].join("\n"),
    // CJS require tryUiText
    "src/cjs.js": [
      'const ui = require("@molis-ai/molis-work-plugin-sdk/ui");',
      'export const label = () => ui.tryUiText("alpha.page.absent") ?? ui.t("alpha.page.open");',
    ].join("\n"),
  };
  const issues = checkPluginTranslations({ files: Object.keys(pluginFiles), read: f => pluginFiles[f] ?? null }, pluginManifest);
  assert.ok(issues.some(i => i.code === "ui.locale_missing_key" && i.key === "alpha.error.missing" && i.blocking), JSON.stringify(issues));
  assert.ok(issues.some(i => i.code === "ui.locale_missing_key" && i.key === "alpha.error.typo" && i.blocking), JSON.stringify(issues));
  for (const key of ["alpha.error.read-message", "alpha.error.variable-message", "alpha.error.joined-message"])
    assert.ok(issues.some(i => i.code === "ui.locale_missing_key" && i.key === key && i.blocking), key + " " + JSON.stringify(issues));
  assert.ok(issues.some(i => i.code === "ui.locale_missing_key" && i.key === "alpha.page.absent" && i.blocking), JSON.stringify(issues));
  assert.deepEqual(issues.filter(i => i.code === "ui.locale_dynamic_key").map(i => i.prefix), ["alpha.error."], JSON.stringify(issues));
  assert.deepEqual(issues.filter(i => i.code === "ui.raise_message_language").map(i => [i.file, i.blocking]), [["src/errors.js", false]]);
  assert.ok(!issues.some(i => i.key === "alpha.error.known"), JSON.stringify(issues));
});

test("P1-08 plugin mode ignores heuristic { key } data literals while blocking explicit text keys and keeping repository mode strict", () => {
  // 1. Third-party plugin without ui.locales: plain data objects with `{ key }` must not block or warn.
  const noLocalesManifest = { plugin_uuid: ID, ui: {} };
  const plainDataFiles: Record<string, string> = {
    "src/data.ts": [
      'export const tabs = [{ key: "cache.v1" }];',
      'export const row = { owner: "alice", key: "cache.record" };',
      'export const typed: { owner: string; key: string } = { owner: "alice", key: "cache.typed" };',
      'export const makeTab = (k: string) => ({ key: k });',
      'export const sample = makeTab("cache.v2");',
      'export const unlink = () => api("unlink", { key: "cache.link" });',
    ].join("\n"),
  };
  assert.deepEqual(
    checkPluginTranslations({ files: Object.keys(plainDataFiles), read: f => plainDataFiles[f] ?? null }, noLocalesManifest),
    [],
  );

  // Without ui.locales, explicit text reads still block with DECLARE_LOCALES guidance.
  const explicitNoLocales: Record<string, string> = {
    "src/explicit.ts": [
      'import { t } from "@molis-ai/molis-work-plugin-sdk/ui";',
      'export const a = () => t("notes.missing.t");',
      'export const b = () => ({ text_key: "notes.missing.err" });',
      'export const c = () => say({ key: "notes.missing.say" });',
    ].join("\n"),
  };
  const noLocaleIssues = checkPluginTranslations(
    { files: Object.keys(explicitNoLocales), read: f => explicitNoLocales[f] ?? null },
    noLocalesManifest,
  );
  assert.deepEqual(
    noLocaleIssues.filter(i => i.code === "ui.locale_missing_key" && i.blocking).map(i => i.key).sort(),
    ["notes.missing.err", "notes.missing.say", "notes.missing.t"],
  );

  // 2. Third-party plugin with ui.locales: heuristic `{ key }` / `{ owner, key }` data literals do not block,
  // while explicit t / say / say({ key }) / host.text({ key }) / TextRef-typed / text_key still block.
  const notesManifest = {
    plugin_uuid: ID,
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "notes" } },
  };
  const baseLocales: Record<string, string> = {
    "locales/zh.json": messages("zh", { "notes.known": "已知" }),
    "locales/en.json": messages("en", { "notes.known": "Known" }),
  };
  const benignFiles: Record<string, string> = {
    ...baseLocales,
    "src/benign.ts": [
      'import { t, say } from "@molis-ai/molis-work-plugin-sdk/ui";',
      'export const ok = () => t("notes.known");',
      'export const passthrough = (ref: OwnedTextRef) => say(ref);',
      'export const row = { owner: "alice", key: "notes.record" };',
      'export const tabs = [{ key: "notes.cache" }];',
      'export const typedRow: { owner: string; key: string } = { owner: "alice", key: "notes.typed" };',
      'export const makeTab = () => ({ key: "notes.tab" });',
      'export const lookupTab = (id: string) => lookup({ key: id });',
    ].join("\n"),
  };
  assert.deepEqual(
    checkPluginTranslations({ files: Object.keys(benignFiles), read: f => benignFiles[f] ?? null }, notesManifest),
    [],
  );

  const explicitErrors: Record<string, string> = {
    ...baseLocales,
    "src/explicit.ts": [
      'import { t, say, say as speak } from "@molis-ai/molis-work-plugin-sdk/ui";',
      'export const known = () => t("notes.known");',
      'export const a = () => t("notes.missing.t");',
      'export const b = () => say("notes.missing.say-str");',
      'export const c = () => say({ key: "notes.missing.say-ref" });',
      'export const d = () => say({ owner: "notes", key: "notes.missing.say-owned" }, { locale: "en" });',
      'export const e = () => speak({ key: "notes.missing.say-alias" });',
      'export const f = () => host.text({ key: "notes.missing.host-text" });',
      'export const g = () => ({ text_key: "notes.missing.text-key" });',
      'export const h: TextRef = { key: "notes.missing.typed-ref" };',
      'export const i: OwnedTextRef = { owner: "notes", key: "notes.missing.owned-ref" } as const;',
      'export const j = { key: "notes.missing.satisfies-ref" } satisfies TextRef;',
      'export const k = (): TextRef => ({ key: "notes.missing.fn-ref" });',
    ].join("\n"),
    "src/t-alias.cjs": [
      'const { t: say } = require("@molis-ai/molis-work-plugin-sdk/ui");',
      'exports.run = () => say("notes.missing.t-alias");',
    ].join("\n"),
  };
  const explicitIssues = checkPluginTranslations(
    { files: Object.keys(explicitErrors), read: f => explicitErrors[f] ?? null },
    notesManifest,
  );
  assert.deepEqual(
    explicitIssues.filter(i => i.code === "ui.locale_missing_key" && i.blocking).map(i => i.key).sort(),
    [
      "notes.missing.fn-ref",
      "notes.missing.host-text",
      "notes.missing.owned-ref",
      "notes.missing.satisfies-ref",
      "notes.missing.say-alias",
      "notes.missing.say-owned",
      "notes.missing.say-ref",
      "notes.missing.say-str",
      "notes.missing.t",
      "notes.missing.t-alias",
      "notes.missing.text-key",
      "notes.missing.typed-ref",
    ],
  );
  assert.deepEqual(explicitIssues.filter(i => i.code === "ui.locale_dynamic_key"), []);

  // 3. Repository mode retains full heuristic detection (not weakened).
  const repoResult = read({
    ...core(),
    [DIR + "/src/heuristic.ts"]: [
      'export const tabs = [{ key: "alpha.page.missing-tab" }];',
      'export const row = { owner: "alpha", key: "alpha.page.missing-row" };',
    ].join("\n"),
  });
  assert.ok(repoResult.problems.some(p => p.includes("alpha.page.missing-tab")), repoResult.problems.join("\n"));
  assert.ok(repoResult.problems.some(p => p.includes("alpha.page.missing-row")), repoResult.problems.join("\n"));
});

test("P1-08 discoverWrappers aligns with scanFile in plugin mode for text_key, shorthand, say, and TextRef wrappers", () => {
  const notesManifest = {
    plugin_uuid: ID,
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "notes" } },
  };
  const pluginFiles: Record<string, string> = {
    "locales/zh.json": messages("zh", { "notes.known": "已知" }),
    "locales/en.json": messages("en", { "notes.known": "Known" }),
    "src/wrappers.ts": [
      'const err = (k: string) => ({ text_key: k });',
      'const shortErr = (text_key: string) => ({ text_key });',
      'const speak = (k: string) => say({ key: k });',
      'const makeRef = (k: string): TextRef => ({ key: k });',
      'const fail = (msg: string, k: string) => ({ msg, ...err(k) });',
      'export const run = () => [',
      '  err("notes.missing.wrap"),',
      '  err("notes.known"),',
      '  shortErr("notes.missing.short"),',
      '  speak("notes.missing.speak"),',
      '  makeRef("notes.missing.ref"),',
      '  fail("raw-msg", "notes.missing.chain"),',
      '];',
      'export const dyn = (s: string) => fail("raw-msg", "notes.dyn." + s);',
    ].join("\n"),
  };
  const issues = checkPluginTranslations(
    { files: Object.keys(pluginFiles), read: f => pluginFiles[f] ?? null },
    notesManifest,
  );
  // Forwarding parameters inside wrappers must not trigger false ui.locale_dynamic_key; only the dynamic caller does.
  assert.deepEqual(
    issues.filter(i => i.code === "ui.locale_dynamic_key").map(i => [i.line, i.prefix]),
    [[14, "notes.dyn."]],
  );
  // All caller arguments forwarded into explicit text keys are tracked without blocking on ordinary wrapper params.
  assert.deepEqual(
    issues.filter(i => i.code === "ui.locale_missing_key").map(i => [i.key, i.blocking]).sort(([a], [b]) => String(a).localeCompare(String(b))),
    [
      ["notes.missing.chain", false],
      ["notes.missing.ref", false],
      ["notes.missing.short", false],
      ["notes.missing.speak", false],
      ["notes.missing.wrap", false],
    ],
  );
  assert.ok(!issues.some(i => i.key === "notes.known"), JSON.stringify(issues));
  assert.ok(!issues.some(i => i.key === "raw-msg"), JSON.stringify(issues));
});

test("P1-87 cross-owner enforcement spans apps, packages, modules, horizontal, and catalog services with a strict bidirectional tracker", () => {
  const TRACKER = "tooling/gates/translation-cross-owner.json";
  const CATALOG = "plugins/official-integrations/catalog/";
  const OWN = "bbf17499-9103-410e-a91d-7f34b49bffb7";
  const MAIL = "141b6974-4801-4c93-a485-4b4349aa2342";
  const pack = (directory: string, owner: string, key: string) => Object.fromEntries(["zh", "en"].map(tag => [`${directory}/${tag}.json`, messages(tag, { [key]: tag }, owner)]));
  const base: Record<string, string> = {
    ...core(),
    "packages/design-system/resources/registry.json": JSON.stringify({ resources: [{ kind: "locale", owner: "workbench", package: "@molis/workbench", path: "resources/locales" }] }),
    "apps/workbench/package.json": JSON.stringify({ name: "@molis/workbench" }),
    "apps/workbench/resources/languages.json": JSON.stringify({ format_version: 1, default: "zh", languages: [
      { tag: "zh", html_lang: "zh-CN", intl: "zh-CN", direction: "ltr", name: "简体中文" },
      { tag: "en", html_lang: "en", intl: "en-US", direction: "ltr", name: "English" },
    ] }),
    ...pack("apps/workbench/resources/locales", "workbench", "workbench.title"),
    [CATALOG + "src/fallback-text.ts"]: `const CATALOG_LOCALES = { default: "zh", available: ["zh", "en"], text_prefix: "catalog" } as const;\nexport const CATALOG_TEXT = { owner: "${OWN}", locales: CATALOG_LOCALES } as const;`,
    [CATALOG + "src/services/mail/index.ts"]: `export const mailManifest = { plugin_uuid: "${MAIL}", name: "Mail", ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "mail" } } };`,
    [CATALOG + "src/index.ts"]: 'export function catalogIntegrationManifest(id) { return { plugin_uuid: id, ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: id } } }; }',
    [CATALOG + "src/catalog.ts"]: 'const CATALOG = [spec("notes", "Notes")];',
    ...pack(CATALOG + "locales", OWN, "catalog.title"),
    ...pack(CATALOG + "providers/mail/locales", MAIL, "mail.title"),
    ...pack(CATALOG + "providers/notes/locales", "notes-owner", "notes.title"),
    "horizontal/studio/src/manifest.ts": 'export const manifest = { plugin_uuid: "studio-id", ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "studio" } } };',
    ...pack("horizontal/studio/locales", "studio-id", "studio.title"),
    "modules/shelf/src/manifest.ts": "export const m = {};",
    ...pack("modules/shelf/locales", "system.shelf", "shelf.title"),
  };

  // Unlisted cross-owner calls fail across apps, packages, modules, horizontal surface, and catalog services (service-to-service & service-to-workbench).
  const crossFiles: Record<string, string> = {
    ...base,
    "apps/workbench/src/a.ts": 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("alpha.page.open", { name: "x" });',
    "packages/demo/src/a.ts": 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("alpha.page.open", { name: "x" });',
    "modules/other/src/a.ts": 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("alpha.page.open", { name: "x" });',
    "horizontal/studio/src/browser/a.ts": 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("workbench.title");',
    [CATALOG + "src/services/mail/a.ts"]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("notes.title"); t("workbench.title");',
    [CATALOG + "src/shared.ts"]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("workbench.title");',
    "modules/shelf/src/ok.ts": 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("shelf.title"); t("workbench.title");',
  };
  const problems = read(crossFiles).problems.filter(p => p.includes("belongs to another producer"));
  assert.deepEqual(problems.map(p => p.split(":")[0]).sort(), [
    "apps/workbench/src/a.ts",
    "horizontal/studio/src/browser/a.ts",
    "modules/other/src/a.ts",
    "packages/demo/src/a.ts",
    CATALOG + "src/services/mail/a.ts",
    CATALOG + "src/services/mail/a.ts",
    CATALOG + "src/shared.ts",
  ].sort(), problems.join("\n"));

  // Bidirectional exact-count tracker: exact count passes, increase fails, stale higher count fails.
  const shared = CATALOG + "src/shared.ts";
  const trackedExact = read({
    ...base,
    [shared]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("workbench.title");',
    [TRACKER]: JSON.stringify({ places: { [shared]: { count: 1, remove_by: "PR-57" } } }),
  });
  assert.equal(trackedExact.problems.filter(p => p.includes("belongs to another producer") || p.includes(TRACKER)).length, 0, trackedExact.problems.join("\n"));

  const trackedIncrease = read({
    ...base,
    [shared]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("workbench.title"); t("workbench.title");',
    [TRACKER]: JSON.stringify({ places: { [shared]: { count: 1, remove_by: "PR-57" } } }),
  });
  assert.ok(trackedIncrease.problems.some(p => p.startsWith(shared) && p.includes("belongs to another producer")), trackedIncrease.problems.join("\n"));

  const trackedStale = read({
    ...base,
    [shared]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("workbench.title");',
    [TRACKER]: JSON.stringify({ places: { [shared]: { count: 2, remove_by: "PR-57" } } }),
  });
  assert.ok(trackedStale.problems.some(p => p.includes(TRACKER) && p.includes("lower its line")), trackedStale.problems.join("\n"));
});

test("call-site placeholder validation blocks omitted or mismatched args while allowing dynamic vars, spreads, and textArgs", () => {
  const zh = { "alpha.page.open": "打开{name}", "alpha.page.pair": "{a} 和 {b}", "alpha.page.close": "关闭" };
  const en = { "alpha.page.open": "Open {name}", "alpha.page.pair": "{a} and {b}", "alpha.page.close": "Close" };
  const base = { ...core(), [ZH]: messages("zh", zh), [EN]: messages("en", en) };
  const scanCode = (code: string) => repositoryProblems(read({ ...base, [UI]: code }));

  // Smuggled zero-arg / wrong-arg calls fail across t.text, tryUiText, globalThis.t.text, and say.text.
  const bad = scanCode([
    'import { say, t, textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'export const a = () => t.text("alpha.page.open");',
    'export const b = () => t.text("alpha.page.open", { title: "x" });',
    'export const c = () => tryUiText("alpha.page.pair", { a: "1" });',
    'export const d = () => globalThis.t.text("alpha.page.open");',
    `export const e = () => say.text({ owner: "${ID}", key: "alpha.page.open" });`,
    `export const f = () => say.text({ owner: "${ID}", key: "alpha.page.pair", args: textArgs({ a: "1" }) });`,
    `export const g = () => say.text({ owner: "${ID}", key: "alpha.page.close" });`,
  ].join("\n"));
  const missingArgProblems = bad.filter(p => p.includes("omits required placeholder argument"));
  assert.equal(missingArgProblems.length, 6, missingArgProblems.join("\n"));
  assert.ok(missingArgProblems.some(p => p.includes(":2:") && p.includes("{name}")));
  assert.ok(missingArgProblems.some(p => p.includes(":3:") && p.includes("{name}")));
  assert.ok(missingArgProblems.some(p => p.includes(":4:") && p.includes("{b}")));
  assert.ok(missingArgProblems.some(p => p.includes(":5:") && p.includes("{name}")));
  assert.ok(missingArgProblems.some(p => p.includes(":6:") && p.includes("{name}")));
  assert.ok(missingArgProblems.some(p => p.includes(":7:") && p.includes("{b}")));

  // Valid literal args, dynamic vars, spread objects, and textArgs(vars) produce 0 errors.
  const good = scanCode([
    'import { say, t, textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'export const a = (name: string) => t.text("alpha.page.open", { name });',
    'export const b = (vars: Record<string, string>) => t.text("alpha.page.pair", vars);',
    'export const c = (rest: Record<string, string>) => tryUiText("alpha.page.pair", { a: "1", ...rest });',
    `export const d = (name: string) => say.text({ owner: "${ID}", key: "alpha.page.open", args: textArgs({ name }) });`,
    `export const e = (args: { name: string; kind: "text"; text: string }[]) => say.text({ owner: "${ID}", key: "alpha.page.pair", args });`,
    `export const f = () => say.text({ owner: "${ID}", key: "alpha.page.pair", args: [{ name: "a", kind: "text", text: "1" }, { name: "b", kind: "text", text: "2" }] });`,
    'export const g = () => t.text("alpha.page.close");',
  ].join("\n"));
  assert.deepEqual(good, []);
});

test("undeclared locale packs are blocked across all shipping directories, and TextArgs ports and embedded say/tryUiText are scanned", () => {
  const zh = { "alpha.page.open": "打开{name}", "alpha.page.close": "关闭" };
  const en = { "alpha.page.open": "Open {name}", "alpha.page.close": "Close" };
  const stray = read({
    ...core(),
    [ZH]: messages("zh", zh),
    [EN]: messages("en", en),
    [UI]: 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const ok = (name: string) => [t.text("alpha.page.open", { name }), t.text("alpha.page.close")];',
    "modules/local-collab/public/locales/zh.json": JSON.stringify({ title: "Flat island" }),
    "packages/demo/locales/en.json": messages("en", { "demo.x": "X" }, "demo"),
    "server/locales/ja.json": messages("ja", { "server.x": "X" }, "server"),
    "apps/local-host/locales/zh.json": messages("zh", { "host.x": "X" }, "host"),
  });
  for (const file of [
    "modules/local-collab/public/locales/zh.json",
    "packages/demo/locales/en.json",
    "server/locales/ja.json",
    "apps/local-host/locales/zh.json",
  ]) {
    assert.ok(stray.problems.some(p => p.includes(`${file}: no locale declaration reaches this file`)), stray.problems.join("\n"));
  }

  // TextArgs typed port is scanned without shadowing a multi-arg top-level wrapper of the same name,
  // and embedded scripts calling tryUiText / say / globalThis.say are inspected.
  const portScan = read({
    ...core(),
    [ZH]: messages("zh", zh),
    [EN]: messages("en", en),
    [UI]: [
      'import { say, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";',
      'import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";',
      'type Port = (key: string, args?: TextArgs) => string;',
      'export const wrap = (port: Port | undefined, key: string, args?: TextArgs) => (port ?? ((k: string) => k))(key, args);',
      'export const bad = (p: Port) => [p("alpha.page.missing"), p("alpha.page.open", { name: "ok" })];',
      'export const safe = (wrap: Port) => wrap("alpha.page.close");',
      `export const script = \`tryUiText("alpha.page.script-missing"); say({ owner: "${ID}", key: "alpha.page.open" });\`;`,
      `export const globalSay = \`globalThis.say.text({ owner: "${ID}", key: "alpha.page.open" });\`;`,
    ].join("\n"),
  });
  assert.ok(portScan.problems.some(p => p.includes("alpha.page.missing")), portScan.problems.join("\n"));
  assert.ok(portScan.problems.some(p => p.includes("alpha.page.script-missing")), portScan.problems.join("\n"));
  assert.equal(portScan.problems.filter(p => p.includes("omits required placeholder argument") && p.includes("{name}")).length, 2, portScan.problems.join("\n"));
  assert.ok(portScan.calls.some(c => c.key === "alpha.page.open" && c.line === 5), JSON.stringify(portScan.calls));
  assert.ok(portScan.calls.some(c => c.key === "alpha.page.script-missing" && c.embedded), JSON.stringify(portScan.calls));
  assert.deepEqual(portScan.dynamicCalls, []);
  const uiScan = portScan.files.find(file => file.file === UI);
  assert.ok((uiScan?.scripts ?? 0) >= 1, "embedded tryUiText/say script is inspected");
});

test("FSS-53 the real working tree has registered packs and no translation violations", () => {
  const scan = scanTree(workingTreeSnapshot(process.cwd()));
  assert.deepEqual(repositoryProblems(scan), []);
  const result = summarise(scan);
  assert.ok(result.packs > 2);
  assert.ok(result.calls > 100);
  assert.deepEqual(result.errors, []);
});
