import assert from "node:assert/strict";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { ASSISTANT_ISLAND_FACTORY_SCRIPT } from "../apps/workbench/dist/scripts/client/assistant-island.js";
import { ASSISTANT_PAGE_MESSAGES_PART } from "../apps/workbench/dist/scripts/client/assistant-page-messages.js";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { LOGIN_URLS_OPENED, LOGIN_URLS_REFUSED, loginOpens } from "./fixtures/connection-login-urls.js";

// The bottom bar's client script is one template string: a single slip (a name declared twice, an unescaped newline)
// stops the whole Assistant, search and plugin switching with it, and only a browser run would show it otherwise.
test("the Assistant's bottom-bar script parses as one function", () => {
  assert.doesNotThrow(() => new Function(`return (${ASSISTANT_ISLAND_FACTORY_SCRIPT});`));
});

// What the person did not write must not reach the Host as something they typed (memory's 「你说过」 rests on it): the Send the bottom bar composes itself
// carries the page's mark, and so does a plugin's hand-over that goes out on a click. A Send added later without the mark fails here.
test("every Send the bottom bar writes itself is marked as the page's; only the composer's own Send can carry the person's words", async () => {
  const script = ASSISTANT_ISLAND_FACTORY_SCRIPT;
  // The argument of each api("/send", "POST", …) call: up to the parenthesis that closes it, skipping what is inside quotes.
  const calls = [...script.matchAll(/api\("\/send", "POST", /g)].map(found => {
    const start = found.index! + found[0].length;
    let depth = 1, quote = "", index = start;
    for (; index < script.length && depth > 0; index += 1) {
      const char = script[index]!;
      if (quote) { if (char === "\\") index += 1; else if (char === quote) quote = ""; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
    }
    return script.slice(start, index - 1).trim();
  });
  assert.equal(calls.length, 5, "the bottom bar sends from five places: the browser hand-back, asking a closed question again (D5), doing a round again with other Skills (SKL-11), the one Send (`post`) and a receipt's correction");
  assert.equal(calls.filter(call => call === "intent.body, intent.route").length, 1, "the composer sends the frozen body and trusted route it captured");
  // RCPT-326: a correction is what the person typed in the receipt's form, so it is theirs, with the input it corrects.
  const correction = "{ work_id: work(), text, about, request_id: key }";
  assert.equal(calls.filter(call => call === correction).length, 1, "a receipt's correction sends the person's words, the input it corrects and the receipt's key");
  for (const call of calls.filter(call => call !== "intent.body, intent.route" && call !== correction)) assert.match(call, /written_by: "page"/, call.slice(0, 100));
  // K3: the one Send carries the mark it is given; the composer gives none (the words are the person's), a page's hand-over gives the page's.
  assert.match(script, /const body = \{[^\n]*\n[^\n]*\.\.\.\(extra\.written_by \? \{ written_by: extra\.written_by \} : \{\}\)/, "the one Send marks what it is told is the page's");
  assert.ok(script.includes(ASSISTANT_PAGE_MESSAGES_PART), "the island uses the page hand-over under test");
  const sent: Array<[string, { named: string; written_by: string }]> = [];
  const delegate = new Function("say", `
    const document = { addEventListener() {} }, window = document;
    const materialRevision = 0, sending = false, files = [], paintMats = () => {};
    const aboutObject = async () => {}, ensureExecutors = async () => {};
    ${ASSISTANT_PAGE_MESSAGES_PART}
    return delegate;
  `)((...args: typeof sent[number]) => sent.push(args));
  assert.doesNotMatch(delegate.toString(), /input\.value =|setWords\(/, "the page's words never go through the person's input");
  const text = "from the page", long = "page-message-".repeat(8);
  for (const message_id of ["handover", long + "a", long + "a", long + "b"]) {
    await delegate({ message_id, text, materials: [] });
  }
  assert.equal(sent.length, 4);
  for (const [words, options] of sent) {
    assert.equal(words, text);
    assert.equal(options.written_by, "page");
    assert.match(options.named, /^[A-Za-z0-9-]{8,80}$/u, "the Host accepts the request key");
  }
  const keys = sent.map(([, options]) => options.named);
  assert.equal(keys[0], "msg-handover");
  assert.equal(keys[1], keys[2], "retrying a long message keeps its request key");
  assert.notEqual(keys[1], keys[3], "the last character of a long message id still counts");
});

// A sentence the person reads is one translated text with its own punctuation: gluing a translated word to a Chinese colon
// ("Viewing：Notes") puts a full-width colon in English. The object the bottom bar says it is looking at is such a sentence.
test("what the bottom bar is looking at is one translated sentence, with the object's name as a parameter", () => {
  assert.doesNotMatch(ASSISTANT_ISLAND_FACTORY_SCRIPT, /L\("正在看"\)/, "no word-plus-colon glue for the page's object");
  assert.match(ASSISTANT_ISLAND_FACTORY_SCRIPT, /readText\("workbench\.assistant-materials\.viewing-title", \{ title: name \}\)/);
  assert.equal(pageText("zh")("workbench.assistant-materials.viewing-title", { title: "需求说明" }), "正在看：需求说明");
  assert.equal(pageText("en")("workbench.assistant-materials.viewing-title", { title: "Notes" }), "Viewing: Notes", "English keeps its own colon");
  // The strip names it with that sentence, never with its prefix cut off by a pattern. (The 「材料」 button's short name is gone with
  // the button: the strip took its place, context-program §21.2 point 1.)
  assert.doesNotMatch(ASSISTANT_ISLAND_FACTORY_SCRIPT, /replace\(\/\^正在看/);
  assert.match(ASSISTANT_ISLAND_FACTORY_SCRIPT, /el\("span", "assistant-strip-label", item\.label\)/);
});

// Where an object lives is named by the plugin catalog (the host passes the tab workspace's names, which hold the catalog and
// the plugins installed at run time), not by whatever the plugin switcher's list shows in the page (specs/BACKLOG BL-086).
test("a plugin's name in the bottom bar comes from the catalog, not from the plugin list in the page", async () => {
  const body = ASSISTANT_ISLAND_FACTORY_SCRIPT.match(/const surfaceName = \(surf\) => [^\n]*\n/)?.[0] ?? "";
  assert.match(body, /host\.pluginTitle/);
  assert.doesNotMatch(body, /plugin-rail-items|querySelector/);
  const { renderMolisWorkWorkbenchClientScript } = await import("./workbench-renderer-fixture.js");
  // The served build shortens local bindings; the forwarding relation must remain unchanged.
  assert.match(renderMolisWorkWorkbenchClientScript(), /pluginTitle:\s*\(?([\w$]+)\)?\s*=>\s*[\w$]+\?\.pluginTitle\(\1\)/);
  assert.match(renderMolisWorkWorkbenchClientScript(), /pluginTitle:\s*[\w$]+\.pluginTitle/);
});

// K3: the bar's line is the platform composer now, which folds its controls behind 更多 on a narrow box by its own sheet: the island
// measures nothing and takes no parts off. What it still does is tell the sheets above the bar how tall the bar is (one variable).
test("the bottom bar measures no line of its own and gives the bar's height to the sheets above it through --dock-h", () => {
  assert.doesNotMatch(ASSISTANT_ISLAND_FACTORY_SCRIPT, /const fitInput = |dataset\.crowded|dataset\.measuring/, "no line fitting left in the island");
  assert.match(ASSISTANT_ISLAND_FACTORY_SCRIPT, /new ResizeObserver\(\(\) => \{\s*const height = bar\.offsetHeight;\s*if \(height\) document\.body\.style\.setProperty\("--dock-h", height \+ "px"\); else document\.body\.style\.removeProperty\("--dock-h"\);/, "the bar's measured height is --dock-h");
  // BL-102: a bar that is not drawn says so, so the side panel's narrow-window rule does not make room for it.
  assert.match(ASSISTANT_ISLAND_FACTORY_SCRIPT, /bar\.toggleAttribute\("data-dock-hidden", !height\);/, "an undrawn bar is marked for the side panel");
});

// S-plugin-connection-card B1: the Assistant's connection card checks the login address with the card's own function, written into
// the script from it (on the one loopback spelling); the same addresses are opened and refused as by the shell's card.
test("S-plugin-connection-card B1 the Assistant's card opens only an https login or one on this computer, never one with a user name in it", () => {
  const script = ASSISTANT_ISLAND_FACTORY_SCRIPT, start = script.indexOf("const isLoopbackHostname = "), end = script.indexOf("let state = null", start);
  assert.ok(start > 0 && end > start, "the card writes the check in");
  assert.equal(/127\\\.0\\\.0\\\.1\|localhost\)\[:\/\]/u.test(script), false, "no second spelling of this computer is left");
  const check = new Function(`${script.slice(start, end)}; return isConnectionLoginUrl;`)() as (value: string) => boolean;
  for (const url of LOGIN_URLS_OPENED) assert.equal(check(url), true, url);
  for (const url of LOGIN_URLS_REFUSED) assert.equal(check(url), false, url);
});

test("S-plugin-connection-card B1 the Assistant's card checks the login address before it opens the browser or the window it reserved", () => {
  const { opens, unchecked } = loginOpens(ASSISTANT_ISLAND_FACTORY_SCRIPT);
  assert.equal(opens, 2, "the card opens the login in the system browser or in the window it reserved");
  assert.deepEqual(unchecked, [], "each open comes after isConnectionLoginUrl");
});

test("D0007 D0337 actual list script rejects late A/B/A responses and preserves current drafts", async () => {
  const begin = ASSISTANT_ISLAND_FACTORY_SCRIPT.indexOf("  let worksRead = ");
  const end = ASSISTANT_ISLAND_FACTORY_SCRIPT.indexOf("  const reload = ", begin);
  assert.ok(begin > 0 && end > begin);
  const pending: Array<{ route: string; resolve(value: { items: Array<{ work_id: string; draft: string; draft_revision?: number }>; next_cursor?: string | null }): void }> = [];
  let route = "A";
  const script = new Function("host", "api", `let works=[],curId=null,tabs=[],view=null;
    const island={isConnected:true}, remember=()=>{},saveTabs=()=>{},openTab=()=>{},paintList=()=>{},paintAim=()=>{},paintSum=()=>{},drawTabs=()=>{};
    ${ASSISTANT_ISLAND_FACTORY_SCRIPT.slice(begin,end)}
    return {loadWorks,read:()=>works,edit:(id,text,revision)=>{curId=id;works=works.map(work=>work.work_id===id?{...work,draft:text,draft_revision:revision}:work);}};`);
  const list = script({ route: () => route }, (_path: string, _method: string, _body: unknown, at: string) => new Promise(resolve => pending.push({ route: at, resolve })));
  const a = list.loadWorks(); route = "B"; const b = list.loadWorks(); route = "A"; const again = list.loadWorks();
  assert.deepEqual(pending.map(item => item.route), ["A", "B", "A"]);
  const work = assistantWorkFixture;
  const older = { ...work, work_id: "older-work" };
  pending[2]!.resolve({ items: [work], next_cursor: "older" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(pending[3]?.route, "A?cursor=older");
  pending[3]!.resolve({ items: [older], next_cursor: null }); await again;
  pending[1]!.resolve({ items: [{ work_id: "foreign", draft: "" }] }); await b;
  pending[0]!.resolve({ items: [] }); await a;
  assert.deepEqual(list.read(), [work, older], "old replies cannot clear the latest work or unsent draft");
  list.edit(work.work_id, "new local text", 7);
  const refresh = list.loadWorks();
  pending[4]!.resolve({ items: [{ ...work, draft: "older server text", draft_revision: 2 }] }); await refresh;
  assert.equal(list.read()[0].draft, "new local text", "refresh preserves the person's current draft");
  assert.equal(list.read()[0].draft_revision, 7, "the draft and its revision remain one observation");
});

test("a work in front takes the new conversation's starting points out of its details, so they never show its state as it was", () => {
  const begin = ASSISTANT_ISLAND_FACTORY_SCRIPT.indexOf("  const emptyList = ");
  const end = ASSISTANT_ISLAND_FACTORY_SCRIPT.indexOf("  /* ─── The event the conversation is about", begin);
  assert.ok(begin > 0 && end > begin);
  type Node = { cls: string; text?: string; kids: Node[]; dataset: Record<string, string> };
  const list = { dataset: {} as Record<string, string>, kids: [] as Node[], replaceChildren(...kids: Node[]) { this.kids = kids; } };
  const script = new Function("list", `let curId=null,curEvent=null,works=[],project=null;
    const island={querySelector:()=>list}, readText=(key)=>key, input={focus(){}}, startersFor=()=>[], useStarter=()=>false, switchTo=()=>{};
    const stateLabel=(state)=>"state:"+state, markOf=()=>"";
    const el=(tag,cls,text)=>({cls,text,kids:[],dataset:{},type:"",append(...kids){this.kids.push(...kids);},addEventListener(){}});
    ${ASSISTANT_ISLAND_FACTORY_SCRIPT.slice(begin, end)}
    return {paintEmpty,set:(next)=>{({curId=curId,curEvent=curEvent,works=works}=next);}};`);
  const island = script(list) as { paintEmpty(): void; set(next: { curId?: string | null; curEvent?: string | null; works?: unknown[] }): void };
  const states = () => list.kids.flatMap(node => node.kids).filter(node => node.cls === "assistant-start-state").map(node => node.text);
  // A new conversation offers the recent works to go back to, each with its state.
  island.set({ works: [{ work_id: "w1", title: "Draft the plan", state: "running", updated_at: "2026-12-03T01:00:00Z" }] });
  island.paintEmpty();
  assert.deepEqual(states(), ["state:running"]);
  // That work is opened and finishes: its details no longer carry the list, nor a 「进行中」 for it.
  island.set({ curId: "w1", works: [{ work_id: "w1", title: "Draft the plan", state: "completed", updated_at: "2026-12-03T01:05:00Z" }] });
  island.paintEmpty();
  assert.deepEqual(list.kids, [], "the starting points are gone while a work is in front");
  // Back to a new conversation, the list is painted afresh with the state as it is now.
  island.set({ curId: null });
  island.paintEmpty();
  assert.deepEqual(states(), ["state:completed"]);
});

test("D0007: served Assistant response fixtures compile against the owning public contract", async () => {
  const ts = (await import("typescript")).default;
  const fixture = new URL("./fixtures/assistant-browser-contract.ts", import.meta.url).pathname;
  const program = ts.createProgram([fixture], { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext });
  const errors = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(errors.map(item => ts.flattenDiagnosticMessageText(item.messageText, "\n")), [], "a renamed required field must fail this test, rather than be erased by tsx");
});

test("D0007 D0009: the served usage client reads empty, running and failed responses and never reuses an older round's model or tokens", async () => {
  const { assistantViewFixtures } = await import("./fixtures/assistant-browser-contract.js");
  const { ASSISTANT_SIDE_USAGE_FACTORY_SCRIPT } = await import("../apps/workbench/dist/scripts/client/assistant-side-context.js");
  class Node {
    children: Array<Node | string> = []; hidden = false; dataset: Record<string, string> = {};
    querySelector() { return null; }
    append(...values: Array<Node | string>) { this.children.push(...values); }
    replaceChildren(...values: Array<Node | string>) { this.children = values; }
    text(): string { return this.children.map(value => typeof value === "string" ? value : value.text()).join(" "); }
  }
  const create = new Function("globalThis", `return (${ASSISTANT_SIDE_USAGE_FACTORY_SCRIPT});`)({ t: { text: pageText("zh") } });
  for (const [name, view] of Object.entries(assistantViewFixtures)) {
    const box = new Node();
    const client = create({ el: (_tag: string, _class: string, text?: string) => { const node = new Node(); if (text) node.append(text); return node; },
      progress: () => new Node(), box: () => box, current: () => JSON.parse(JSON.stringify(view)) });
    client.paint(view.work);
    assert.equal(box.hidden, name === "empty");
    assert.doesNotMatch(box.text(), /old-model|777|888/, name);
    if (name === "running" || name === "latestWithoutUsage") assert.ok(box.text().includes(pageText("zh")("workbench.assistant-side-context.progress")));
    if (name === "failed") assert.ok(box.text().includes(pageText("zh")("workbench.assistant-side-context.unavailable")));
  }
});

// E3 (2026-11-11 review): the page's glyph in 「发给」 comes from the island's own rendered platform glyphs, not from the
// composer's DOM: reaching into `.mw-composer__to svg` made the bottom bar depend on the component's internals.
test("the page's glyph in 「发给」 is drawn from the assistant's own rendered glyphs, not read out of the composer", () => {
  const script = ASSISTANT_ISLAND_FACTORY_SCRIPT;
  assert.doesNotMatch(script, /keepGlyph|pageGlyphs|\.mw-composer__to svg/, "no composer DOM is read for a glyph");
  assert.match(script, /const glyphSprite = island\.querySelector\("\[data-assistant-glyphs\]"\)/);
  assert.match(script, /const pageGlyph = \(name\) => \{/);
  assert.match(script, /mark = named \? pageGlyph\(named\.icon\) : null/, "the 「发给」 row's mark comes from the receiver's icon name");
});

// E8 (2026-11-11 review): files the side pane takes are dropped silently when a page in front has the bar. The path is
// defensive today (the panel is the Assistant's, so that page does not take the bar then), but a silent drop is the wrong
// failure: say why, so a later path that does reach it cannot lose the person's files without a word.
test("files the side pane takes say why they were not added while a page has the bar", () => {
  const script = ASSISTANT_ISLAND_FACTORY_SCRIPT;
  const addFiles = script.match(/function addFiles\(chosen\) \{[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.ok(addFiles, "addFiles is found");
  assert.match(addFiles, /if \(boundPage\) \{ host\.showToast\?\.\(/);
  assert.match(addFiles, /composer\?\.attach\(chosen\)/);
  assert.doesNotMatch(addFiles, /^\s*if \(!boundPage\) composer\?\.attach\(chosen\);\s*$/m, "the old silent guard is gone");
});

// Batch 101-1: Assistant problem action routing and material/group labels must not match Chinese text.
test("101-1: assistant-island routes problem actions by action_kind and translates material kinds and work groups", () => {
  const script = ASSISTANT_ISLAND_FACTORY_SCRIPT;
  assert.doesNotMatch(script, /\/模型\/\.test|shown\.action === "打开设置"/, "no Chinese regex or literal action routing");
  assert.match(script, /shown\.action_kind === "open_model_settings"/);
  assert.match(script, /problem\.action_kind === "open_model_settings"/);
  assert.match(script, /const problemOf = \(next\) =>/);
  assert.match(script, /workbench\.assistant-island\.material-kind-image/);
  assert.match(script, /workbench\.assistant-island\.group-waiting/);
  assert.equal(pageText("en")("workbench.assistant-island.open-model-settings"), "Open model settings");
  assert.equal(pageText("zh")("workbench.assistant-island.group-waiting"), "等你");
  assert.equal(pageText("en")("workbench.assistant-island.group-waiting"), "Waiting on you");
});

test("slash catalogs follow the new work selection or saved work and discard replies from the previous partition", async () => {
  const script = ASSISTANT_ISLAND_FACTORY_SCRIPT;
  const selection = script.slice(script.indexOf("  const personalSpaceId ="), script.indexOf("  const executorOffer ="));
  const catalog = script.slice(script.indexOf("  let catalog ="), script.indexOf('  compose.addEventListener("focusin"'));
  const pending: Array<{ route: string; resolve(value: unknown): void }> = [];
  const menu = new Function("api", `let project = null, nextScope = "personal", curEvent = null, work = null;
    const getWork = () => work, input = { value: "" }, document = {}, json = JSON.stringify;
    ${selection}
    ${catalog}
    return { readCatalog, rows: () => catalogReady() ? rows : null, page: id => project = { id }, select: id => nextScope = id,
      openWork: id => work = { scope: { kind: "project", project_id: id } } };`)(
    (_path: string, _method: string, _body: unknown, route: string) => new Promise(resolve => pending.push({ route, resolve })));
  const checkRequests = (partition: string) => {
    const pair = pending.splice(0);
    assert.deepEqual(pair.map(request => request.route), ["capabilities", "methods"].map(name => `/projects/${partition}/api/assistant/${name}`));
    return () => { pair[0]!.resolve({ capabilities: [{ title: partition, enabled: true }] }); pair[1]!.resolve({ methods: [{ name: partition }] }); };
  };
  const home = menu.readCatalog(); checkRequests("personal")(); await home;
  menu.page("board");
  assert.equal(menu.rows().methods[0].name, "personal");
  menu.select("project");
  assert.equal(menu.rows(), null);
  const board = menu.readCatalog(), finishBoard = checkRequests("board");
  menu.openWork("saved");
  const saved = menu.readCatalog(); checkRequests("saved")(); await saved;
  finishBoard(); await board;
  assert.deepEqual(menu.rows(), { capabilities: [{ title: "saved", enabled: true }], methods: [{ name: "saved" }] });
});

test("the context pane keeps both previews for identically named files and lists a reused file only once", async () => {
  const { ASSISTANT_SIDE_CONTEXT_FACTORY_SCRIPT } = await import("../apps/workbench/dist/scripts/client/assistant-side-context.js");
  const create = new Function("globalThis", "window", `return (${ASSISTANT_SIDE_CONTEXT_FACTORY_SCRIPT});`)({ t: { text: pageText("zh") } }, {});
  const previews: string[] = [], node = { dataset: {} };
  const file = (material_id: string) => ({ kind: "text", material_id, title: "budget.txt" });
  const rounds = [{ run_id: "r1", materials: [file("a")] }, { run_id: "r2", materials: [file("b"), file("a")] }];
  const el = () => ({ append() {}, addEventListener() {} });
  const client = create({ el, group: el, tile: el, glyph: el, sideAct: el, kinds: {}, paintBlock() {},
    block: () => node, keepFocus: (_: unknown, paint: () => void) => paint(), sidePanelHere: () => true,
    current: () => ({ work: { work_id: "w1" }, rounds }), pending: () => [],
    readBack: (material: { material_id: string }) => { previews.push(material.material_id); } });
  client.paint();
  assert.deepEqual(previews, ["b", "a"]);
  rounds[1]!.materials[0] = file("c");
  client.paint();
  assert.deepEqual(previews.slice(2), ["c", "a"], "replacing one file by another with the same name refreshes the preview");
});

test("the sidebar starts reading a new work or revision immediately and ignores old surroundings", async () => {
  const { ASSISTANT_SIDE_SURROUNDINGS_FACTORY_SCRIPT } = await import("../apps/workbench/dist/scripts/client/assistant-side-context.js");
  const factory = new Function("globalThis", "return (" + ASSISTANT_SIDE_SURROUNDINGS_FACTORY_SCRIPT + ");")({ t: { text: pageText("zh") } });
  const env = { dataset: {} }, tools = {}, reads: Array<{ url: string; answer: (title: string) => void }> = [];
  const shown: string[] = [];
  const sidebar = factory({ environmentBlock: () => env, toolsBlock: () => tools, el: () => ({ children: [], append() {} }),
    keepFocus: (_node: unknown, fn: () => void) => fn(), card: (value: unknown) => value, stack: (values: unknown[]) => values, group: () => null,
    paintBlock(node: unknown, _label: string, _icon: string, rows: Array<{ title: string }> | null) { if (node === env && rows) shown.push(rows[0]!.title); },
    api: (url: string) => new Promise(resolve => reads.push({ url, answer: title => resolve({ environment: { scope: { project_id: "sample", title } },
      connections: [], tools: { callable: [], unavailable: { items: [], next_cursor: null } } }) })),
  });
  sidebar.paint({ work_id: "a", revision: 1 });
  sidebar.paint(null);
  sidebar.paint({ work_id: "b", revision: 1 });
  sidebar.paint({ work_id: "b", revision: 2 });
  assert.deepEqual(reads.map(read => read.url.split("/")[2]), ["a", "b", "b"]);
  reads[2]!.answer("latest");
  reads[1]!.answer("stale");
  reads[0]!.answer("older");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(shown, ["latest"]);
});
