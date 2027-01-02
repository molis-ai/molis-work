import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { buildSync } from "esbuild";
import ts from "typescript";
import { pluginFrameServedStylesheet, renderMolisWorkPluginBaseStylesheet } from "@molis-ai/molis-work-app-workbench";
import type { PluginManifest, RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_FRAME_STYLE_FEATURES } from "@molis-ai/molis-work-contracts/platform/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { answersUnnamed, drawnIn, movedProblems, PLUGIN_STUDIO_HOME_TABLES, sdkDeclarations, StudioDrafts, StudioQa, studioQaVerdict, studioTeamCheck } from "@molis-ai/molis-work-plugin-studio";
import { toolPage } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installTextForTest, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);
const CHAPTER = readFileSync("skills/molis-plugin-dev/parts.md", "utf8"), [TOOL, PAGE, CALLS] = [...CHAPTER.matchAll(/```ts\n([\s\S]*?)```/gu)].map(([, code]) => code!);

/** What the compiler says of the chapter's code, written where a package's code would be, against the types a plugin author gets. */
function typeProblems(code: string): string[] {
  const file = resolve("tests/handbook-parts.ts"), options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, resolveJsonModule: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: ["node"] };
  const host = ts.createCompilerHost(options), { getSourceFile, fileExists } = host;
  host.fileExists = name => name === file || fileExists(name);
  host.getSourceFile = (name, ...rest) => name === file ? ts.createSourceFile(name, code, ts.ScriptTarget.ES2022, true) : getSourceFile(name, ...rest);
  return ts.getPreEmitDiagnostics(ts.createProgram([file], options, host)).map(({ messageText, start }) => `${code.slice(0, start ?? 0).split("\n").length}: ${ts.flattenDiagnosticMessageText(messageText, " ")}`);
}

test("every part the handbook shows is called as it is written, and looks as the component board does on any plugin's page", { timeout: 120_000 }, async () => {
  assert.deepEqual([...typeProblems(TOOL!.replace("../manifest.json", "../examples/plugin-sample/manifest.json")), ...typeProblems(PAGE!), ...typeProblems(CALLS!)], []);
  const { text } = buildSync({ stdin: { contents: CALLS!, resolveDir: process.cwd(), loader: "ts" }, bundle: true, format: "esm", platform: "node", write: false }).outputFiles[0]!;
  const { samples } = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`) as { samples: Record<string, string> };
  const base = renderMolisWorkPluginBaseStylesheet(), charts = pluginFrameServedStylesheet("feature-charts")!, styled = (css: string, name: string) => new RegExp(`\\.${name}(?![\\w-])`, "u").test(css);
  assert.ok((PLUGIN_FRAME_STYLE_FEATURES as readonly string[]).includes("charts"));
  const charted = new Set(["figure", "columns", "trend", "shares"]);
  for (const [name, html] of Object.entries(samples)) {
    const classes = [...new Set([...html.matchAll(/class="([^"]*)"/gu)].flatMap(([, names]) => names!.split(" ")).filter(one => one.startsWith("mw-")))];
    assert.ok(classes.length, name);
    // The part itself or what it is made of has a rule on the page it is told to stand on.
    assert.ok(classes.some(one => styled(base, one) || charted.has(name) && styled(charts, one)), `${name}: ${classes.join(" ")}`);
    const own = classes.filter(one => one.includes("__") && !styled(base, one) && !(charted.has(name) && styled(charts, one)));
    assert.deepEqual(own, [], name);
  }
});

test("the team reads the exact declaration of anything a draft may import, and finds its name by what it is for", () => {
  const { declarations: [button, host, model, ...along], unknown, found, mentioned } = sdkDeclarations({ names: ["renderButton", "UiPluginClientHost", "PluginModelImage", "renderNothing"], words: ["picture"] });
  assert.deepEqual([button!.from, button!.text.includes("renderButton(options: MwButtonOptions): string"), unknown], ["@molis-ai/molis-work-plugin-sdk/ui", true, ["renderNothing"]]);
  assert.ok(host!.text.includes("readonly root: Element") && model!.text.startsWith("/**") && model!.text.includes("interface PluginModelImage"));
  assert.ok(found!.some(({ name, about }) => name === "PluginImageGenerationClient" && about) && found!.length <= 60);
  // What they mention comes with them, once each and within a bound; the rest is named.
  assert.ok(along.some(({ name, text }) => name === "MwButtonOptions" && text.includes("label: string")) && new Set(along.map(({ name }) => name)).size === along.length);
  assert.ok(along.reduce((sum, { text }) => sum + text.length, 0) <= 16_000 && mentioned!.length > 0 && !mentioned!.some(name => along.some(one => one.name === name)));
  // Every part the handbook names can be looked up, where the handbook says it is imported from.
  const parts = [...new Set([...CHAPTER.matchAll(/`(render[A-Z][A-Za-z]+)`/gu)].map(([, name]) => name!))];
  for (const part of parts) assert.deepEqual(sdkDeclarations({ names: [part] }).declarations[0]?.from, "@molis-ai/molis-work-plugin-sdk/ui", part);
});

test("what an answer has no word for is named before the person meets it, and what nobody reads by its name is not", () => {
  const word = { title_text: { key: "units.word" } }, action = (audiences: string[], output: object, more: object = {}) => ({ audiences, output_schema: { type: "object", properties: output }, ...more });
  const list = { type: "array", items: { type: "object", properties: { id: { type: "string" }, symbol: { type: "string" }, name: { type: "string", ...word } } } };
  const found = answersUnnamed({ actions: [
    { capability_id: "units.convert", action: action(["user", "agent"], { said: { type: "string" }, value: { type: "number", ...word }, category: { type: "string" }, kind: { type: "string", enum: ["length"], ...word }, scale: { type: "string", oneOf: [{ const: "si", ...word }], ...word } }, { result_view: { summary: "Converted", title_pointer: "/said" } }) },
    { capability_id: "units.list", action: action(["user"], { units: list, next_cursor: { type: "string" } }) },
    { capability_id: "units.check", action: action(["plugin"], { ok: { type: "boolean" } }) },
  ] } as never);
  assert.deepEqual(found, [{ capability_id: "units.convert", unnamed: ["category", "kind (its choices)"] }, { capability_id: "units.list", unnamed: ["units.symbol"] }]);
  // What holds others is said before them, but for the one thing, and the one list, that an answer is. Whether it was cut short has a sentence of the platform's.
  const made = { type: "object", properties: { country: { type: "string", ...word }, years: { type: "array", items: { type: "number" } } } }, unnamed = (output: object, more: object = {}) => answersUnnamed({ actions: [{ capability_id: "a", action: action(["user"], output, more) }] } as never).flatMap(one => one.unnamed);
  assert.deepEqual(unnamed({ units: { type: "array", items: { type: "object", properties: { made } } } }), ["units.made", "units.made.years"]);
  assert.deepEqual([unnamed({ unit: { type: "object", properties: { made } } }), unnamed({ unit: { type: "object", properties: { made, name: { type: "string", ...word } } } })], [[], ["unit.made", "unit.made.years"]]);
  assert.deepEqual(unnamed({ near: list, far: { ...list, ...word } }).filter(name => !name.includes(".")), ["near"]);
  assert.deepEqual(unnamed({ units: { ...list, items: { type: "string" } }, cut: { type: "boolean" } }, { result_view: { summary: "Listed", truncated_pointer: "/cut" } }), []);
});

/** What the standard page shows of an answer, in the order it is read. Only the places it draws into are here, and nobody presses anything. */
async function answered(action: object, answer: unknown): Promise<string[]> {
  const places = new Map<string, { innerHTML: string; hidden: boolean }>(), place = (name: string) => places.get(name) ?? places.set(name, { innerHTML: "", hidden: false }).get(name)!;
  const querySelector = (name: string) => name === "[type=submit]" || name === "[data-choose]" ? null : name === "[data-tool-page]" ? Object.assign(place(name), { querySelector }) : place(name);
  const host = { root: { innerHTML: "", querySelector, addEventListener() {} }, scope: { signal: new AbortController().signal, alive: true }, onRefresh() {}, invokeAction: async () => answer };
  toolPage({ plugin_uuid: crypto.randomUUID(), name: "Orders", actions: [{ capability_id: "orders.read", operation: "query", action: { title: "Read", audiences: ["user"], ...action } }] })(host as never);
  await new Promise(resolve => setImmediate(resolve));
  return place("[data-answer]").innerHTML.replace(/<svg.*?<\/svg>/gsu, "").split(/<[^>]+>/u).map(one => one.trim()).filter(Boolean);
}

test("the standard page shows all that the rows of an answer hold, however deep it stands in them, and says when an answer was cut short", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const list = (properties: object) => ({ output_schema: { type: "object", properties: { orders: { type: "array", items: { type: "object", properties } } } } });
  const customer = { title: "Customer", anyOf: [{ type: "object", properties: { name: { type: "string", title: "Name" }, lives: { type: "object", title: "Lives", properties: { city: { type: "string", title: "City" } } } } }, { type: "null" }] };
  const [ann, ben] = [{ name: "Ann", lives: { city: "Lyon" } }, { name: "Ben", lives: { city: "Turin" } }], heads = ["Customer · Name", "Customer · Lives · City"];
  assert.deepEqual(await answered(list({ customer, total: { type: "number", title: "Total" } }), { orders: [{ customer: ann, total: 5 }, { customer: null, total: 8 }] }), [...heads, "Total", "Ann", "Lyon", "5", "8"]);
  assert.deepEqual(await answered(list({ customer }), { orders: [{ customer: ann }, { customer: ben }] }), [...heads, "Ann", "Lyon", "Ben", "Turin"], "a row of nothing else is no empty table");
  const items = { type: "array", title: "Items", items: { type: "object", properties: { what: { type: "string", title: "What" } } } }, trip = { type: "object", title: "Trip", properties: { days: { type: "number", title: "Days" }, items } };
  assert.deepEqual(await answered(list({ trip }), { orders: [{ trip: { days: 3, items: [{ what: "Train" }] } }] }), ["3", "Trip · Items", "What", "Train"], "a list inside it stands under its row, by its name");
  assert.deepEqual(await answered({}, { orders: [{ by: { who: "Ann" } }] }), ["by · who", "Ann"], "where nothing has a word, each goes by its own name");

  // A list with nothing in it is none: a table stays one, and a row whose own is empty says nothing of it. Two in one row are told apart.
  const what = { type: "string", title: "What" }, words = (title?: string) => ({ type: "array", ...(title ? { title } : {}), items: { type: "string" } }), tagged = { type: "object", title: "Customer", properties: { name: { type: "string", title: "Name" }, tags: words("Tags"), places: words("Places") } };
  const given = (name: string, tags: string[], places: string[] = []) => ({ customer: { name, tags, places } });
  assert.deepEqual(await answered(list({ what, customer: tagged }), { orders: [{ what: "Train", ...given("Ann", []) }, { what: "Taxi", ...given("Ben", []) }] }), ["What", "Customer · Name", "Train", "Ann", "Taxi", "Ben"]);
  assert.deepEqual(await answered(list({ customer: tagged }), { orders: [given("Ann", ["Often"], ["Lyon"]), given("Ben", [])] }), ["Ann", "Customer · Tags", "Often", "Customer · Places", "Lyon", "Ben"]);
  // What nobody gave a word is not said by what it is called in the code, nor by a usual word that might be anybody's.
  const open = { type: "object", properties: { surface: { type: "string" }, title: { type: "string" }, rows: words() } }, held = { orders: [{ what: "Train", open: { surface: "main", title: "Train 7", rows: ["4"] } }] };
  assert.deepEqual(await answered(list({ what, open }), held), ["What", "Train"]);
  assert.deepEqual(await answered(list({ what, open: { ...open, properties: { ...open.properties, title: { type: "string", title: "Headline" } } } }), held), ["What", "Headline", "Train", "Train 7"]);
  // Nor is what has a word left out because the list it stands in has none: it goes without a heading. One of bare numbers still says nothing.
  const legs = { type: "array", items: { type: "object", properties: { to: { type: "string", title: "To" }, title: { type: "string" } } } }, numbers = { type: "array", items: { type: "number" } };
  assert.deepEqual(await answered(list({ what, legs, numbers }), { orders: [{ what: "Train", legs: [{ to: "Lyon", title: "L-7" }], numbers: [3, 4] }, { what: "Taxi", legs: [{ title: "T-1" }] }] }), ["Train", "To", "Lyon", "Taxi"]);
  assert.deepEqual(await answered(list({ what, days: { type: "array", items: { type: "object", properties: { legs, numbers } } } }), { orders: [{ what: "Train", days: [{ legs: [{ to: "Lyon" }], numbers: [3] }] }] }), ["Train", "To", "Lyon"], "however deep that stands");
  assert.deepEqual(await answered(list({ what, legs }), { orders: [{ what: "Train", legs: [{ title: "L-7" }] }] }), ["What", "Train"], "a usual word might be anybody's there as well");
  // Rows in which nothing stands are no content; only an answer without any is an act that is done.
  const empty = await answered(list({ what }), { orders: [] });
  for (const orders of [[{}, {}], [[]], [{ legs: [] }]]) assert.deepEqual(await answered(list({ what, legs }), { orders }), empty);
  assert.deepEqual(await answered(list({ what, legs }), { orders: [[1, 2], [3, 4]] }), ["1 · 2", "3 · 4"]);
  assert.notDeepEqual(await answered({}, {}), empty);

  const view = { result_view: { summary: "Summed up", title_pointer: "/said", truncated_pointer: "/cut" } }, [whole, cut] = [await answered(view, { said: "So far", cut: false }), await answered(view, { said: "So far", cut: true })];
  assert.deepEqual(whole, ["So far"]);
  assert.deepEqual([cut.length, cut[0]], [2, "So far"], "what came is there, and that it is not all of it");
  const named = { output_schema: { type: "object", properties: { cut: { type: "boolean", title: "Cut short" }, parts: words("Parts") } }, result_view: { summary: "Summed up", truncated_pointer: "/cut" } };
  assert.deepEqual(await answered(named, { cut: false, parts: ["One"] }), ["One"], "what only says whether it was cut is no part of the answer, by whatever name");
});

test("a control or a look that a page draws itself is found where it stands, and what only places its parts is not", () => {
  const page = [
    "root.innerHTML = `<style>.page { display: grid; gap: 16px; margin: 0 auto; border: 0 } .row:hover { color: var(--ink) }</style>",
    "<button type=\"button\" data-act=\"${act}\"></button><input type=\"file\" hidden><button class=\"mw-btn\"></button>",
    "<p style=\"margin: 0\">${renderButton({ label })}</p><p style=\"font-size: 11px\"></p>`;",
    "list.append(document.createElement('select'));",
  ].join("\n");
  assert.deepEqual(drawnIn("src/client.ts", page).map(({ line, what, take }) => [line, what, take]), [
    [1, "color", "the parts bring their own look: keep only what places them"], [2, "<button>", "renderButton"], [3, "font-size", "the parts bring their own look: keep only what places them"], [4, "createElement(\"select\")", "renderSelect"],
  ]);
  assert.deepEqual(drawnIn("client.css", "/* color: red */\n.a { display: flex }\n@media (max-width: 600px) { .a { gap: 4px; background: none } }"), []);
  assert.deepEqual(drawnIn("client.css", ".a { gap: 4px }\n.b { border-top: 1px solid var(--line); box-shadow: 0 1px 2px #000 }").map(({ line, what }) => [line, what]), [[2, "border-top, box-shadow"]]);
});

test("a page that draws its own controls is not done until the person asked for a look of its own", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-parts-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), qa = new StudioQa(home), draft = await drafts.create("Expenses"), { build_uuid } = draft;
  const written = (body: string) => writeFileSync(join(drafts.folders(build_uuid).draft, "src", "client.ts"), `import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";\nexport default (host: { root: { innerHTML: string } }) => { host.root.innerHTML = ${body}; };\n`);
  const state = () => qa.state(build_uuid, drafts.version(build_uuid), drafts.drawn(build_uuid));
  const passed = () => { const { version, requirements } = state(); qa.record(build_uuid, version!, "qa", requirements.map(({ requirement_id }) => ({ requirement_id, result: "passed", evidence: "seen" }))); return studioQaVerdict(state()); };
  qa.save(build_uuid, [{ via: "page", where: "Its page", keeps: "plugin", statement: "Add an entry", expected: "It is listed" }]);

  written('"<button>Add</button>"');
  assert.equal((await drafts.build(build_uuid)).ok, true, "it can still be built and tried");
  assert.deepEqual([passed(), state().drawn], ["continue", ["src/client.ts:2 <button>: renderButton"]]);

  written('renderButton({ label: "+" })');
  await drafts.build(build_uuid);
  assert.deepEqual([passed(), state().drawn], ["met", []]);

  // A letter the plugin writes is no page of its own, and neither is what the code says of itself.
  const letter = join(drafts.folders(build_uuid).draft, "src", "letter.ts"), entry = join(drafts.folders(build_uuid).draft, "src", "index.ts"), server = readFileSync(entry, "utf8");
  writeFileSync(letter, 'export const letter = (rows: string) => `<table style="color: #333"><tr><td>${rows}</td></tr></table>`;\n');
  writeFileSync(entry, `import { letter } from "./letter.js";\nexport const sent = letter("one");\n${server}`);
  written('/* not a <button>, and no <table> */ renderButton({ label: "https://example.test" }) // nor a <select>\n  ');
  assert.equal((await drafts.build(build_uuid)).ok, true);
  assert.deepEqual([passed(), state().drawn], ["met", []]);
  // The same table, drawn on the page, is.
  writeFileSync(join(drafts.folders(build_uuid).draft, "src", "client.ts"), 'import { letter } from "./letter.js";\nexport default (host: { root: { innerHTML: string } }) => { host.root.innerHTML = letter("one"); };\n');
  await drafts.build(build_uuid);
  assert.deepEqual([passed(), state().drawn.map(line => line.split(" ").slice(0, 2).join(" "))], ["continue", ["src/letter.ts:1 <table>:", "src/letter.ts:1 color:"]]);
  writeFileSync(entry, server);
  written('renderButton({ label: "+" })');
  await drafts.build(build_uuid);

  // A figure has its look only with its group of styles, which the Manifest asks for.
  const { draft: folder } = drafts.folders(build_uuid), client = join(folder, "src", "client.ts"), manifest = join(folder, "manifest.json"), declared = readFileSync(manifest, "utf8");
  writeFileSync(client, readFileSync(client, "utf8").replaceAll("renderButton", "renderFigure").replace("label:", "value:"));
  await drafts.build(build_uuid);
  assert.match(state().drawn.join("\n"), /^src\/client\.ts:2 .*style_features": \["charts"\]/u);
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(declared), ui: { ...JSON.parse(declared).ui, style_features: ["charts"] } }));
  await drafts.build(build_uuid);
  assert.deepEqual([passed(), state().drawn], ["met", []]);

  written('"<button>Add</button>"');
  await drafts.build(build_uuid);
  qa.save(build_uuid, state().requirements, undefined, { look: "Like the paper form, in green" });
  assert.deepEqual([passed(), state().drawn, state().look], ["met", [], "Like the paper form, in green"]);
  qa.save(build_uuid, state().requirements);
  assert.equal(state().look, "Like the paper form, in green", "a list saved again leaves it as it was");
  qa.save(build_uuid, state().requirements, undefined, { look: null });
  assert.equal(studioQaVerdict(state()), "continue");
  await drafts.remove(build_uuid);
  assert.equal(state().look, null);
});

const ENTRIES = "CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, amount TEXT);", SECOND = "CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, amount TEXT, currency TEXT);", THIRD = "CREATE TABLE IF NOT EXISTS entries_3 (id TEXT PRIMARY KEY, amount TEXT);";
const FIRST_STEP = { from: "entries", key: "id", to: "entries_2", to_key: "id" }, SECOND_STEP = { from: "entries_2", key: "id", to: "entries_3", to_key: "id" };
const keeps = (schema: string, ...moved: RowMove[]) => ({ databases: { partition: { version: 1, read_permission: "r", write_permission: "w", schema, ...(moved.length ? { moved } : {}) } } }) as unknown as PluginManifest;
/** The code of each problem and the declared names it is about, which every language says. */
const compared = (installed: PluginManifest | undefined, next: PluginManifest) => movedProblems(installed, next).map(({ code, text_key, text_args }) => {
  for (const locale of ["en", "zh", "ja"]) { const said = readWorkbenchText(text_key, locale, textArgs(text_args)); assert.ok(!said.includes(text_key) && !/[{}]/u.test(said) && Object.values(text_args).every(name => said.includes(name)), `${locale} ${text_key}: ${said}`); }
  return [code.replace("plugin.declaration.", ""), ...Object.entries(text_args).flatMap(([name, value]) => name === "path" ? [] : [value])];
});

test("a version that moves the installed one's rows as it should raises nothing, and one that leaves a step, a table or what refers to it behind is told which", () => {
  const trigger = "CREATE TRIGGER IF NOT EXISTS stamp AFTER INSERT ON entries BEGIN UPDATE entries SET amount = amount; END;", index = "CREATE INDEX IF NOT EXISTS by_amount ON entries (amount) WHERE amount <> 'x';";
  for (const [installed, next] of [[keeps(ENTRIES), keeps(ENTRIES)], [keeps(ENTRIES + trigger + index), keeps(ENTRIES + SECOND + trigger + index, FIRST_STEP)], [keeps(ENTRIES + SECOND, FIRST_STEP), keeps(ENTRIES + SECOND + THIRD, FIRST_STEP, SECOND_STEP)],
    [{} as PluginManifest, keeps(ENTRIES)], [keeps(ENTRIES + index), keeps(ENTRIES + "create index  by_amount\n on \"entries\" ( amount ) -- as it was\n where amount <> 'x';")]] as const) assert.deepEqual(compared(installed, next), []);

  const two = keeps(ENTRIES + SECOND, FIRST_STEP);
  assert.deepEqual(compared(two, keeps(ENTRIES + SECOND + THIRD, SECOND_STEP)), [["moved_step_missing", "entries", "entries_2"]]);
  assert.deepEqual(compared(two, keeps(ENTRIES + SECOND, { ...FIRST_STEP, key: "amount" })), [["moved_step_missing", "entries", "entries_2"], ["moved_key_repeats", "entries", "amount"]], "by other ids every row would be another");
  assert.deepEqual(compared(two, {} as PluginManifest), [["moved_step_missing", "entries", "entries_2"], ["moved_table_dropped", "entries"]]);
  assert.deepEqual(compared(two, keeps(SECOND + THIRD, FIRST_STEP, SECOND_STEP)), [["moved_table_dropped", "entries"]]);
  assert.deepEqual(compared(keeps(ENTRIES), keeps(SECOND, FIRST_STEP)), [["moved_table_dropped", "entries"]]);
  assert.deepEqual(compared(undefined, keeps(ENTRIES, FIRST_STEP)), [["moved_table_missing", "entries_2"]], "said before it was ever installed, too");

  const notes = "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, entry TEXT REFERENCES Entries(id));", notes2 = "CREATE TABLE IF NOT EXISTS notes_2 (id TEXT PRIMARY KEY, entry TEXT REFERENCES entries_2(id));";
  assert.deepEqual(compared(keeps(ENTRIES + notes), keeps(ENTRIES + notes + SECOND, FIRST_STEP)), [["moved_reference_left", "notes", "entry", "Entries"]]);
  assert.deepEqual(compared(keeps(ENTRIES + notes), keeps(ENTRIES + notes + SECOND + notes2, FIRST_STEP, { from: "notes", key: "id", to: "notes_2", to_key: "id" })), []);
});

test("the id column of a step has to tell the rows apart, or two rows would arrive as one", () => {
  const tags = (made: string) => `CREATE TABLE IF NOT EXISTS tags (entry TEXT NOT NULL, tag TEXT NOT NULL${made});`, tags2 = (made: string) => `CREATE TABLE IF NOT EXISTS tags_2 (entry TEXT NOT NULL${made}, tag TEXT NOT NULL);`;
  const step = { from: "tags", key: "entry", to: "tags_2", to_key: "entry" }, tried = (from: string, to: string) => compared(keeps(from), keeps(from + to, step)).map(([code, table]) => [code, table]);
  assert.deepEqual(tried(tags(", PRIMARY KEY (entry, tag)"), tags2("")), [["moved_key_repeats", "tags"], ["moved_key_repeats", "tags_2"]]);
  assert.deepEqual(tried(tags(", PRIMARY KEY (Entry)"), tags2(" UNIQUE")), []);
  assert.deepEqual(tried(tags("") + "CREATE UNIQUE INDEX one_tag ON tags (entry) WHERE tag <> '';", tags2(" PRIMARY KEY")), [["moved_key_repeats", "tags"]], "an index of some of the rows");
});

test("an index of a table that stays has to stay as it is, and one bad row may not hold up a new table", () => {
  const index = (what: string) => keeps(ENTRIES + `CREATE ${what};`);
  for (const what of ["UNIQUE INDEX by_amount ON entries (amount)", "INDEX by_amount ON entries (amount DESC)", "INDEX by_amount ON entries (amount) WHERE amount <> 'X'"]) assert.deepEqual(compared(index("INDEX by_amount ON entries (amount) WHERE amount <> 'x'"), index(what)), [["index_changed", "by_amount", "entries"]], what);

  const made = (columns: string) => ENTRIES + `CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, under TEXT REFERENCES entries_2(id) ${columns});`;
  assert.deepEqual(compared(keeps(ENTRIES), keeps(made("DEFERRABLE INITIALLY DEFERRED, name TEXT UNIQUE ON CONFLICT ROLLBACK"), FIRST_STEP)), [["moved_reference_deferred", "entries_2"], ["moved_conflict_rollback", "entries_2"]]);
  assert.deepEqual(compared(keeps(ENTRIES), keeps(made("NOT DEFERRABLE INITIALLY DEFERRED, name TEXT DEFAULT 'ON CONFLICT ROLLBACK' /* DEFERRABLE INITIALLY DEFERRED */"), FIRST_STEP)), []);
  assert.deepEqual(compared(keeps(made("DEFERRABLE INITIALLY DEFERRED"), FIRST_STEP), keeps(made("DEFERRABLE INITIALLY DEFERRED"), FIRST_STEP)), [], "one that is there already stays as it was made");
  assert.deepEqual(compared(keeps(ENTRIES), keeps(ENTRIES + "CREATE TABLE entries_2 (id INTEGER PRIMARY KEY);", FIRST_STEP)), [["moved_key_type", "entries.id", "entries_2.id"]]);
});

test("114-3b: how often QA sent a draft back is counted by build, and a check that was cut off found nothing", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-checks-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { build_uuid } = await new StudioDrafts(home, () => join(home, "projects", "personal")).create("Expenses"), qa = new StudioQa(home);
  const [add, list] = qa.save(build_uuid, [{ via: "action", where: "Its page", keeps: "plugin", statement: "Add an entry", expected: "It is kept" }, { via: "action", where: "Its page", keeps: "plugin", statement: "List them", expected: "All of them" }]).map(({ requirement_id }) => requirement_id) as [string, string];
  const found = (version: string, result: "passed" | "failed") => qa.record(build_uuid, version, "qa", [add, list].map(requirement_id => ({ requirement_id, result, evidence: "seen" })));
  found("first", "failed");
  found("second", "passed");
  qa.begin(build_uuid, "second", "qa", list, "sandbox");
  assert.deepEqual(qa.checks(build_uuid), [{ version: "first", passed: 0, failed: 2, unverifiable: 0 }, { version: "second", passed: 1, failed: 0, unverifiable: 0 }]);
});

test("114-3: a requirement that failed in three checks since the person last wrote holds the team no longer, is not done for that, and is counted anew once they write or it passes", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-stuck-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), { build_uuid } = await drafts.create("Reading"), qa = new StudioQa(home);
  const [kept, listed] = qa.save(build_uuid, [{ via: "page_saved", where: "Its page", keeps: "plugin", statement: "The place is kept", expected: "It opens there" }, { via: "page", where: "Its page", keeps: "plugin", statement: "Books are listed", expected: "All of them" }]).map(({ requirement_id }) => requirement_id) as [string, string];
  const check = (version: string, session: string, result: "passed" | "failed" | "unverifiable", requirement_id = kept) => qa.record(build_uuid, version, session, [{ requirement_id, result, evidence: `${version} ${result}` }]);
  const at = (version: string) => { const state = qa.state(build_uuid, version); return [state.requirements[0]!.stuck, studioTeamCheck(state), studioQaVerdict(state)]; };
  check("a", "qa1", "failed"); check("a", "qa1", "failed");
  // What nobody can check here has not failed, however often that is found: it is the person's to look at on the newest build as on any.
  for (const version of ["u", "v", "w"]) check(version, "qa1", "unverifiable");
  qa.begin(build_uuid, "a", "qa2", kept, "sandbox");
  check("b", "qa1", "failed");
  assert.deepEqual(at("b"), [undefined, "continue", "continue"], "said again in one check, or cut off, it is no other check");
  check("c", "qa3", "failed");
  assert.deepEqual(at("d"), [3, "continue", "continue"], "the other one was never looked at");
  check("d", "qa3", "passed", listed);
  // Nobody has to look at it on the newest build either, and what was found last is still told.
  assert.deepEqual(at("d"), [3, "park", "continue"]);
  const { result, evidence } = qa.state(build_uuid, "d").requirements[0]!;
  assert.deepEqual([result, evidence], [null, "c failed"]);
  qa.anew(build_uuid);
  assert.deepEqual(at("d"), [undefined, "continue", "continue"]);
  for (const version of ["e", "f"]) check(version, "qa4", "failed");
  check("g", "qa4", "passed"); check("h", "qa4", "failed");
  assert.deepEqual(at("h"), [undefined, "continue", "continue"], "it passed in between");
  for (const version of ["i", "j"]) check(version, "qa4", "failed");
  assert.equal(at("j")[0], 3);
  qa.save(build_uuid, [{ via: "page_saved", where: "Its page", keeps: "plugin", statement: "The place is kept", expected: "It opens at the line" }]);
  assert.equal(at("j")[0], undefined, "asked otherwise, it is another requirement");
});
