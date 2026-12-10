// RAC-2170–2174: what the workbench's context script hands on. The passage the person selected goes on whole, every paragraph of it
// (决定 91); only the page's own headings above it are cut, on a whole character, at 120 UTF-16 units each. The text a card carries
// to the Assistant goes whole; the Host's card check keeps the one rule for brought text (CONVERSATION_ATTACHMENT_LIMITS.material_text_chars):
// past it the text brings its beginning, cut on a whole character, and its title says so. The shipped factory runs on a small page port, as
// the host sends it (the same esbuild pass as served-page-text.ts); the plugin frame's own copy of the part is cut out of the script the host sends to frames.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { transformSync } from "esbuild";
import { CLIENT_SCRIPT, CONTEXT_ACTIONS_FACTORY_SCRIPT, PANE_MESSAGES_SCRIPT, renderPluginFrameClientScript } from "@molis-ai/molis-work-app-workbench";
import { pageText } from "./fixtures/page-text.js";
import { DatabaseSync } from "node:sqlite";
import { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

// The Host marks a passage it brings only the beginning of in its own words.
installHostUiText();

const ORIGIN = "http://127.0.0.1:4173";
const PAIR = "\u{1F7E2}"; // two UTF-16 units: U+D83D U+DFE2
const HALF = "\ud83d"; // the first half of PAIR, as a page could hand it over
const lone = (text: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

interface Target { kind: string; role?: string; text: string }
interface Focus { context_id: string; targets: Target[]; surroundings?: { heading_path: string[] } }
interface Request { path: string; body: Record<string, unknown> }

/** A script as the host sends it: the same whitespace and syntax pass as `tightenServedJs` (apps/local-host/src/served-page-text.ts). */
const served = (script: string): string => transformSync(`globalThis.factory = ${script};`, { loader: "js", minifyWhitespace: true, minifySyntax: true, legalComments: "none", charset: "utf8" }).code;

/** The copy of the part that a plugin's frame runs, cut out of the script the host sends to frames (apps/workbench/src/plugin-frame.ts). */
const frameCopy = (): string => {
  const sent = renderPluginFrameClientScript(), open = "return {surfaceFocus:(", close = "),mountPluginClient:(";
  const from = sent.indexOf(open), to = sent.indexOf(close, from);
  assert.ok(from >= 0 && to > from, "the frame script still hands out the selection reader as surfaceFocus");
  return sent.slice(from + open.length, to);
};

/**
 * The page's context script on a small port: what the shipped factory asks the Host (copied out of the vm as JSON), what a surface reports
 * of the passage selected in it (likewise), and the listeners it set on the document. A copy of `contextPage()` in
 * security-invariants-pane-messages.test.ts, with a selection the person makes in a surface that declares its object, and without the
 * panes and the side panel. `frame` runs it as a plugin frame does (`surfaceOnly`: the selection reader alone); `full` is the workbench's own page.
 */
let messages = 0;
function page(script: string, mode: "frame" | "full") {
  const requests: Request[] = [], reported: Array<Focus | null> = [], timers: Array<() => void> = [];
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  const element = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const self: Record<string, unknown> = {
      hidden: true, textContent: "", className: "", dataset: {}, style: { setProperty() {} }, children: [], isConnected: true,
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      toggleAttribute() {}, hasAttribute: () => false, matches: () => false, closest: () => null, contains: () => false, remove() {}, focus() {},
      append(...nodes: unknown[]) { (self.children as unknown[]).push(...nodes); }, replaceChildren(...nodes: unknown[]) { self.children = nodes; },
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 }), getClientRects: () => [{}], ...extra,
    };
    return self;
  };
  // The surface that declares its object (data-assistant-context), the headings above the passage, and the text the person selected in it.
  let passage = "", above: string[] = [], unseen: string[] = [];
  const surface = element({
    contains: () => true,
    getAttribute: (name: string) => name === "data-assistant-context"
      ? JSON.stringify({ plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", object: { kind: "pages_document", id: "doc-1", title: "计划" } }) : null,
    // `unseen` are headings of a closed dialog (they come first in the document, as Shelf's do); the page leaves out a heading inside a closed dialog or a hidden element.
    querySelectorAll: () => [...unseen.map(textContent => ({ tagName: "H2", textContent, compareDocumentPosition: () => 4, closest: () => ({}) })),
      ...above.map(textContent => ({ tagName: "H2", textContent, compareDocumentPosition: () => 4, closest: () => null }))],
    dispatchEvent: (event: { init: { detail: Focus | null } }) => { reported.push(JSON.parse(JSON.stringify(event.init.detail)) as Focus | null); return true; },
  });
  const paragraph = element({ nodeType: 1, closest: (selector: string) => selector === "[data-assistant-context]" ? surface : null });
  const textNode = { nodeType: 3, parentElement: paragraph };
  const selection = { isCollapsed: false, rangeCount: 1, anchorNode: textNode, focusNode: textNode, toString: () => passage, getRangeAt: () => ({ startContainer: textNode }) };
  const top: Record<string, unknown> = { addEventListener() {}, dispatchEvent: () => true };
  top.parent = top;
  const document = {
    body: element({ append() {} }), documentElement: element(), activeElement: null, createElement: () => element(),
    querySelector: () => null, getElementById: () => null, dispatchEvent: () => true, querySelectorAll: () => [],
    addEventListener: (type: string, fn: (event: unknown) => void) => { (documentListeners[type] ||= []).push(fn); },
  };
  class PageElement {}
  // One write on the bar: the page turns it into a card for the Assistant (candidate.apply "record").
  const action = { capability_id: "pages.docs.update", provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" };
  const plan = { context_id: "ctx-1", primary: ["k"], more: [], candidates: [{ key: "k", title: "记下这段", hint: "", available: true, apply: "record", action, source: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" } }] };
  const context = vm.createContext({
    window: top, document, location: { origin: ORIGIN, href: ORIGIN + "/projects/p/" }, innerWidth: 1440, innerHeight: 900, Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    matchMedia: () => ({ matches: false }), getSelection: () => passage ? selection : null, addEventListener() {}, MutationObserver: class { observe() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { type: string; init: unknown; constructor(type: string, init: unknown) { this.type = type; this.init = init; } },
    // Each message the page sends has its own id, as in a browser: the Host places a card once per message.
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(messages += 1).padStart(12, "0")}` }, AbortController, HTMLIFrameElement: class {}, Element: PageElement,
    t: { text: pageText("zh") },
    molisWorkRequest: (path: string, options: { body?: Record<string, unknown> } = {}) => {
      requests.push({ path, body: JSON.parse(JSON.stringify(options.body ?? {})) as Record<string, unknown> });
      if (path.endsWith("/candidates") || path.endsWith("/judge")) return Promise.resolve({ plan, receipt: {} });
      if (path.endsWith("/prepare")) return Promise.resolve({ summary: "记下这段", action, input: { text: "x" } });
      return Promise.resolve({});
    },
  });
  const factory = vm.runInContext(`${served(script)}\nglobalThis.factory`, context) as (host: unknown) => unknown;
  factory(mode === "frame" ? { translate: (text: string) => text, surfaceOnly: true }
    : { translate: (text: string) => text, route: (path: string) => path, showToast() {}, paneMessages: vm.runInContext(PANE_MESSAGES_SCRIPT, context) });
  const settle = async () => { for (let round = 0; round < 6; round += 1) { await new Promise(resolve => setImmediate(resolve)); timers.splice(0).forEach(fn => fn()); } };
  return {
    /** The person selects `text` under the headings `titles`; what the surface reports of it (the page settles 120 ms after the selection changes). */
    select(text: string, titles: string[] = [], hidden: string[] = []): Focus | null {
      passage = text; above = titles; unseen = hidden;
      (documentListeners.selectionchange ?? []).forEach(fn => fn({}));
      timers.splice(0).forEach(fn => fn());
      return reported.at(-1) ?? null;
    },
    /** A surface reports `targets` as what is in hand, and the person picks the write on the bar: the cards the page asks the Assistant to place. */
    async cards(targets: string[]): Promise<Array<Record<string, unknown>>> {
      const editor = Object.setPrototypeOf(element(), PageElement.prototype) as Record<string, unknown>;
      const focus = { context_id: "ctx-1", plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", activity: "selecting", granularity: "range",
        object: { kind: "pages_document", id: "doc-1", title: "计划" }, targets: targets.map(text => ({ kind: "text_range", role: "paragraph", text })) };
      (documentListeners["molis:surface-focus"] ?? []).forEach(fn => fn({ target: editor, detail: focus }));
      await settle();
      (documentListeners["molis:assistant-starter-choose"] ?? []).forEach(fn => fn({ detail: { object_key: "ctx-1", key: "k" } }));
      await settle();
      return requests.filter(request => request.path === "/api/assistant/cards").map(request => request.body);
    },
  };
}

const targetsOf = (focus: Focus | null): Target[] => { assert.ok(focus, "the surface reported what is in hand"); return focus.targets; };
const SAYS = "选中的一句话";

const PASSAGES = [
  { name: "a pair across unit 2000", text: "字".repeat(1999) + PAIR + "字".repeat(5) },
  { name: "1000 pairs after one plain character", text: "a" + PAIR.repeat(1000) },
  { name: "an over-long paste of 30000 characters", text: "a".repeat(30000) },
];
// Twelve paragraphs selected at once, each longer than a screen.
const PARAGRAPHS = Array.from({ length: 12 }, (_, index) => `第${index + 1}段` + "字".repeat(3000));
const HEADINGS = [
  { name: "unit 120 is the first half of a pair", title: "章".repeat(119) + PAIR + "章".repeat(5), expected: "章".repeat(119) },
  { name: "a pair ends exactly at unit 120", title: "章".repeat(118) + PAIR + "章".repeat(5), expected: "章".repeat(118) + PAIR },
  { name: "spaces around it go before it is cut", title: "  " + "章".repeat(119) + PAIR + "章".repeat(5) + "  ", expected: "章".repeat(119) },
];
// One material's text, in UTF-16 units: the card's passage is two targets joined by a blank line ("\n\n", two units).
const ONE = CONVERSATION_ATTACHMENT_LIMITS.material_text_chars, HALF_ONE = ONE / 2;
const FIRST = "字".repeat(HALF_ONE);
const CARDS = [
  { name: `unit ${ONE} is the first half of a pair`, second: "字".repeat(HALF_ONE - 3) + PAIR + "字".repeat(5), expected: "字".repeat(HALF_ONE - 3) },
  { name: `a pair ends exactly at unit ${ONE}`, second: "字".repeat(HALF_ONE - 4) + PAIR + "字".repeat(5), expected: "字".repeat(HALF_ONE - 4) + PAIR },
];
type PlacedCard = { card: { materials?: Array<{ title: string; text: string }> } };
const materialOf = (body: Record<string, unknown>) => (body.card as { materials: Array<{ title: string; text: string }> }).materials[0]!;

for (const { name, text } of PASSAGES) {
  test(`RAC-2170 a selected passage goes on whole, however long, and is not marked cut: ${name}`, () => {
    const targets = targetsOf(page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "frame").select(text));
    assert.deepEqual(targets, [{ kind: "text_range", role: "paragraph", text }]);
  });
}

test("RAC-2170 every paragraph of a long selection goes on, each whole", () => {
  const targets = targetsOf(page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "frame").select(PARAGRAPHS.join("\n\n")));
  assert.deepEqual(targets.map(target => target.text), PARAGRAPHS);
});

for (const { name, title, expected } of HEADINGS) {
  test(`RAC-2171 a heading above the passage is cut at 120 units on a whole character: ${name}`, () => {
    const focus = page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "frame").select(SAYS, [title]);
    assert.ok(focus);
    assert.deepEqual(focus.surroundings?.heading_path, [expected]);
  });
}

// BL-952 (QA-030): Shelf keeps a closed "save to project knowledge" dialog in its page, and its h2 sits above every passage selected there.
// It is interface text; it must not be the heading the passage is "under" (Pages titles a new document by that heading).
for (const label of ["存到项目资料", "Save to project knowledge"]) {
  for (const [mode, script] of [["page", CONTEXT_ACTIONS_FACTORY_SCRIPT], ["plugin frame", frameCopy()]] as const) {
    test(`BL-952 a heading of a closed dialog (${label}) is not a heading of the passage selected below it, in the ${mode}'s reader`, () => {
      const focus = page(script, "frame").select(SAYS, [], [label]);
      assert.ok(focus);
      assert.deepEqual(focus.surroundings?.heading_path, []);
      assert.ok(!JSON.stringify(focus).includes(label), "the interface text is nowhere in what is reported");
    });
    test(`BL-952 the headings the person can see stay, the hidden one goes (${label}, ${mode})`, () => {
      assert.deepEqual(page(script, "frame").select(SAYS, ["第一章"], [label])?.surroundings?.heading_path, ["第一章"]);
    });
  }
}

for (const { name, second, expected } of CARDS) {
  test(`RAC-2172 a card carries the passage whole; the Assistant brings its beginning past one material's text, on a whole character, and says so: ${name}`, async t => {
    const bodies = await page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "full").cards([FIRST, second]);
    assert.equal(bodies.length, 1, "one card is asked for");
    const asked = materialOf(bodies[0]!);
    assert.equal(asked.text, FIRST + "\n\n" + second, "the page cuts nothing: the passage goes whole");
    // The Host takes the card (an over-long passage is not refused, the whole card is not swallowed) and keeps its beginning.
    const { card } = await (await assistantHost(t))(bodies[0]!) as PlacedCard;
    assert.equal(card.materials?.length, 1, "the card is placed with its passage");
    const held = card.materials![0]!;
    assert.equal(held.text, FIRST + "\n\n" + expected);
    assert.equal(lone(held.text), false, "no half of a character is left");
    assert.ok(held.text.length <= ONE, `one material's text is at most ${ONE} units`);
    assert.ok(held.title !== asked.title && held.title.includes(asked.title), "its title says only the beginning came along");
  });
}

test("RAC-2173 a heading of exactly 120 units stays as it is, also when it ends on a pair or on half of one a page handed over", () => {
  for (const title of ["章".repeat(118) + PAIR, "章".repeat(119) + HALF]) {
    assert.deepEqual(page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "frame").select(SAYS, [title])?.surroundings?.heading_path, [title]);
  }
});

test("RAC-2173 what a card carries, exactly one material's text, stays as it is and is not marked, also when it ends on a pair or on half of one a page handed over", async t => {
  const place = await assistantHost(t);
  for (const second of ["字".repeat(HALF_ONE - 4) + PAIR, "字".repeat(HALF_ONE - 3) + HALF]) {
    const bodies = await page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "full").cards([FIRST, second]);
    const asked = materialOf(bodies[0]!);
    assert.equal(asked.text, FIRST + "\n\n" + second);
    const { card } = await place(bodies[0]!) as PlacedCard;
    assert.deepEqual(card.materials, [{ title: asked.title, text: FIRST + "\n\n" + second }]);
  }
});

for (const { name, text } of PASSAGES) {
  test(`RAC-2174 the reader a plugin frame runs hands a passage on whole as well: ${name}`, () => {
    assert.deepEqual(targetsOf(page(frameCopy(), "frame").select(text)), [{ kind: "text_range", role: "paragraph", text }]);
  });
}

for (const { name, title, expected } of HEADINGS.slice(0, 2)) {
  test(`RAC-2174 the reader a plugin frame runs cuts a heading on a whole character as well: ${name}`, () => {
    assert.deepEqual(page(frameCopy(), "frame").select(SAYS, [title])?.surroundings?.heading_path, [expected]);
  });
}

// BL-976: the person selects a passage in an object with a long title and hands it to the Assistant. The workbench names the material
// 「选中的内容 · <object title>」; the Host's card check takes a material title of at most 200 units, and the Assistant's page messages cut
// what is in hand at 200 units. Followed through the real entries, on the workbench page and from a side pane's own document: the card the
// page places goes to the real AssistantService (offerFromPage), what is in hand goes through the Assistant's own page-message script. What
// the Assistant then holds is read back: the title shown, the passage, and the object the entry named.
/** The workbench page's script as it is served; the Assistant's page-message part is joined into it. */
const ISLAND = CLIENT_SCRIPT;
const PREFIX = "选中的内容 · ";
const TITLES = [
  { name: "a short title", title: "计划" },
  // The object's title just fits the Host's 200 units on its own (contextual-request.ts keeps it); with the prefix it is over.
  { name: "a title of exactly 200 units, over with the prefix", title: "题".repeat(200) },
  // Prefix (8 units) + 191 units, then a two-unit character across unit 200 of the material's title.
  { name: "a title whose emoji sits across unit 200 of the material's title", title: "题".repeat(191) + PAIR + "题".repeat(5) },
];
const PANE_SELECTOR = '#side-panel iframe[data-pane-owner="side"]';
const pagesAction = { capability_id: "pages.docs.update", provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" };
const pagesDefinition: ActionDefinition = { capability_id: pagesAction.capability_id, operation: "command", action: {
  title: "Update document", description: "Write into a document", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: ["pages:write"], subject_kinds: [],
  input_schema: { type: "object", properties: { text: { type: "string" } } },
  output_schema: { type: "object", properties: { saved: { type: "boolean" } }, required: ["saved"] } } };

/** The Assistant on the Host as it runs: what a page's card becomes once placed, or the Host's refusal. */
async function assistantHost(t: { after(fn: () => unknown): void }) {
  const db = new DatabaseSync(":memory:"), local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  t.after(async () => { await local.close(); db.close(); });
  const host = new AgentHost({ permissions: testPermissionService() }), project = { project_id: "p", storage_key: "memory:bl-976" };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: pagesAction.provider_id, kind: "plugin", title: "Pages" }, definitions: [pagesDefinition],
    handlers: [{ ...pagesDefinition, async handle() { return { saved: true }; } }] });
  const store = new AssistantStore(db);
  const assistant = new AssistantService(store, { pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "Project" }, "web-user");
  return async (body: Record<string, unknown>) => {
    const placed = await assistant.offers.offerFromPage(body as never, { project_ref: project });
    return { work_id: placed.work_id, card: store.card(placed.work_id, placed.card.card_id) };
  };
}

/** The Assistant's own handling of `molis:assistant-open` (assistant-page-messages.ts, as it is joined into the island): the strip's items. */
function assistantStrip() {
  const begin = ISLAND.indexOf("  const heard = new Set();"), end = ISLAND.indexOf('  window.addEventListener("molis:assistant-message"', begin);
  assert.ok(begin > 0 && end > begin, "the island still joins in the page-message part");
  // A message that asks for a new conversation goes through the island's own `startNew` (assistant-head.ts), taken as it is joined in.
  const fresh = ISLAND.indexOf("  function startNew() {"), freshEnd = ISLAND.indexOf("\n", fresh);
  assert.ok(fresh > 0 && freshEnd > fresh, "the island still joins in the new-conversation part");
  const listeners: Record<string, (event: unknown) => Promise<void>> = {};
  const files: Array<Record<string, unknown>> = [], begun: string[] = [];
  // The brought-text rule reads the page's own words (globalThis.t), as the island does in a browser.
  const run = new Function("document", "files", "begun", "globalThis", `let works=[],curId=null,curEvent=null,nextChar,talkDraft="",sel=null,background=null,view=null;
    const crypto={randomUUID:()=>"u"},paintMats=()=>{},setPanel=()=>{},input={focus(){}},loadWorks=async()=>{},switchTo=async()=>{},
      reload=async()=>{},poll=()=>{},stepRow=null,detailsPane=null,api=async()=>({}),aboutObject=async()=>{},ensureExecutors=async()=>{},
      askAssistant=()=>{},leaveDiscussion=()=>{},showWork=()=>{ begun.push("left the work in front"); },drawHead=()=>{},render=()=>{ begun.push("a new conversation"); };
    ${ISLAND.slice(fresh, freshEnd)}
    ${ISLAND.slice(begin, end)}
    globalThis.tidyMessage = tidyMessage;`);
  const scope: { t: unknown; tidyMessage?: (raw: unknown) => { text: string } | null } = { t: { text: pageText("zh") } };
  run({ addEventListener: (type: string, fn: (event: unknown) => Promise<void>) => { listeners[type] = fn; } }, files, begun, scope);
  return { files, begun, open: (detail: unknown) => listeners["molis:assistant-open"]!({ detail: JSON.parse(JSON.stringify(detail)) }),
    /** What the Assistant keeps of a page's `molis:assistant-message` before it sends its words. */
    tidy: scope.tidyMessage! };
}

/** The Assistant's own reading of a selection on the page (assistant-materials.ts, as it is joined into the island): what it holds to send. */
function assistantSelection(text: string) {
  const begin = ISLAND.indexOf('  document.addEventListener("selectionchange", () => {\n    const cur = getSelection();'), end = ISLAND.indexOf("  const declaredKinds = {};", begin);
  assert.ok(begin > 0 && end > begin, "the island still reads the selection on the page");
  let listener: () => void = () => undefined;
  const node = { nodeType: 1, closest: () => null };
  const read = new Function("document", "getSelection", "island", "joined", "removed", "paintMats", `let sel = null;
    ${ISLAND.slice(begin, end)}
    return () => sel;`)({ addEventListener: (_type: string, fn: () => void) => { listener = fn; } }, () => ({ isCollapsed: false, anchorNode: node, toString: () => text }),
    { contains: () => false }, new Set(), new Set(), () => undefined) as () => { text: string } | null;
  listener();
  return read();
}

// 决定 91: what the person selects, and the words a page hands the Assistant to send for them, go whole, however long.
const LONG_WORDS = "请把这段整理成周报：" + "原话".repeat(20000) + PAIR;
test("决定 91 the words a page hands the Assistant to send go whole, however long", () => {
  const message = assistantStrip().tidy({ message_id: "m1", purpose: "delegate", source: { surface: "pages" }, text: "  " + LONG_WORDS + "\n" });
  assert.equal(message?.text, LONG_WORDS, "only the spaces around it go");
});
test("决定 91 a selection the Assistant takes along is kept whole, however long", () => {
  assert.equal(assistantSelection(LONG_WORDS)?.text, LONG_WORDS);
});

/**
 * The workbench page and, beside it, a side pane's own document, each running the shipped context script. A surface on the left (`main`)
 * or in the pane reports the passage in an object titled `title`; the person picks the bar's one choice (a write the page turns into a
 * card, `record`, or one the page around the surface may take, `deliver`), or brings what is in hand to the Assistant. `/api/assistant/cards`
 * goes to `host`; `prepare` fails when `prepareFails` (no card can be made: the Assistant then gets what is in hand).
 */
function workbench(title: string, host: (body: Record<string, unknown>) => Promise<unknown>, options: { apply?: "record"; prepareFails?: boolean } = {}) {
  const opened: unknown[] = [], placed: unknown[] = [], refused: string[] = [], timers: Array<() => void> = [];
  const element = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const self: Record<string, unknown> = {
      hidden: true, textContent: "", className: "", dataset: {}, style: { setProperty() {} }, children: [], isConnected: true,
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      toggleAttribute() {}, hasAttribute: () => false, matches: () => false, closest: () => null, contains: () => false, remove() {}, focus() {},
      append(...nodes: unknown[]) { (self.children as unknown[]).push(...nodes); }, replaceChildren(...nodes: unknown[]) { self.children = nodes; },
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 }), getClientRects: () => [{}], ...extra,
    };
    return self;
  };
  const candidate = { key: "k", title: "记下这段", hint: "", available: true, ...(options.apply ? { apply: options.apply } : {}), action: pagesAction, source: { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" } };
  const plan = { context_id: "ctx-1", primary: ["k"], more: [], candidates: [candidate] };
  const request = (path: string, body: Record<string, unknown>) => {
    if (path.endsWith("/candidates") || path.endsWith("/judge")) return Promise.resolve({ plan, receipt: {} });
    if (path.endsWith("/prepare")) return options.prepareFails ? Promise.reject(new Error("no card")) : Promise.resolve({ summary: "记下这段", action: pagesAction, input: { text: "x" } });
    if (path.endsWith("/api/assistant/cards")) return host(body).then(out => { placed.push(out); return { work_id: (out as { work_id: string }).work_id }; },
      (error: unknown) => { refused.push(error instanceof Error ? error.message : String(error)); throw error; });
    return Promise.resolve({});
  };
  const doc = (listeners: Record<string, Array<(event: unknown) => void>>, extra: Record<string, unknown>) => ({
    body: element({ append() {}, ...extra }), documentElement: element(), activeElement: null, createElement: () => element(), querySelector: () => null, getElementById: () => null,
    dispatchEvent: (event: { type: string; init: { detail: unknown } }) => { if (event.type === "molis:assistant-open") opened.push(JSON.parse(JSON.stringify(event.init.detail))); return true; },
    addEventListener: (type: string, fn: (event: unknown) => void) => { (listeners[type] ||= []).push(fn); },
  });
  const realm = (win: Record<string, unknown>, document: unknown, href: string) => vm.createContext({
    window: win, document, location: { origin: ORIGIN, href }, innerWidth: 1440, innerHeight: 900, Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    matchMedia: () => ({ matches: false }), getSelection: () => null, addEventListener() {}, MutationObserver: class { observe() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { type: string; init: { detail?: unknown }; detail: unknown; defaultPrevented = false; constructor(type: string, init: { detail?: unknown }) { this.type = type; this.init = init; this.detail = init?.detail; } },
    parent: win.parent, crypto: { randomUUID: () => "11111111-2222-4333-8444-555555555555" }, AbortController, URL, queueMicrotask, HTMLIFrameElement: class {}, Element: class {}, t: { text: pageText("zh") },
    molisWorkRequest: (path: string, init: { body?: Record<string, unknown> } = {}) => request(path, JSON.parse(JSON.stringify(init.body ?? {})) as Record<string, unknown>),
  });
  // The workbench page, with the side pane's frame in its side panel.
  const mainDoc: Record<string, Array<(event: unknown) => void>> = {}, mainWin: Array<(event: unknown) => void> = [];
  const paneWin: Array<(event: unknown) => void> = [], paneDoc: Record<string, Array<(event: unknown) => void>> = {};
  const top: Record<string, unknown> = { addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === "message") mainWin.push(fn); }, dispatchEvent: () => true };
  top.parent = top;
  const paneParent = { postMessage: (data: unknown) => queueMicrotask(() => mainWin.forEach(fn => fn({ origin: ORIGIN, source: frame.contentWindow, data: JSON.parse(JSON.stringify(data)) }))) };
  const frame: Record<string, unknown> & { contentWindow: unknown } = element({ dataset: { paneOwner: "side" },
    contentWindow: { postMessage: (data: unknown) => queueMicrotask(() => paneWin.forEach(fn => fn({ origin: ORIGIN, source: paneParent, data: JSON.parse(JSON.stringify(data)) }))) },
    closest: (selector: string) => selector === "[data-side-panel] [data-side-body]" ? { dataset: { sideBody: "pane-1" } } : null }) as never;
  const mainDocument = { ...doc(mainDoc, {}), querySelectorAll: (selector: string) => selector === PANE_SELECTOR ? [frame] : [] };
  const mainRealm = realm(top, mainDocument, ORIGIN + "/projects/p/");
  (vm.runInContext(`${served(CONTEXT_ACTIONS_FACTORY_SCRIPT)}\nglobalThis.factory`, mainRealm) as (host: unknown) => unknown)(
    { translate: (text: string) => text, route: (path: string) => path, showToast() {}, paneMessages: vm.runInContext(PANE_MESSAGES_SCRIPT, mainRealm) });
  // The side pane's own document: embedded, its parent is the page.
  const paneWindow: Record<string, unknown> = { parent: paneParent, addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === "message") paneWin.push(fn); }, dispatchEvent: () => true };
  const paneDocument = { ...doc(paneDoc, { matches: (selector: string) => selector === "[data-pane-embedded],[data-side-view]" }), querySelectorAll: () => [] };
  const paneRealm = realm(paneWindow, paneDocument, ORIGIN + "/projects/p/?workbenchPane=pane-1");
  (vm.runInContext(`${served(CONTEXT_ACTIONS_FACTORY_SCRIPT)}\nglobalThis.factory`, paneRealm) as (host: unknown) => unknown)(
    { translate: (text: string) => text, route: (path: string) => path, showToast() {}, paneMessages: vm.runInContext(PANE_MESSAGES_SCRIPT, paneRealm) });
  const settle = async () => { for (let round = 0; round < 10; round += 1) { await new Promise(resolve => setImmediate(resolve)); timers.splice(0).forEach(fn => fn()); } };
  const focus = { context_id: "ctx-1", plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", activity: "selecting", granularity: "range",
    object: { kind: "pages_document", id: "doc-1", title }, targets: [{ kind: "text_range", role: "paragraph", text: SAYS }] };
  const report = async (where: "main" | "pane") => {
    const listeners = where === "main" ? mainDoc : paneDoc;
    (listeners["molis:surface-focus"] ?? []).forEach(fn => fn({ target: element(), detail: focus }));
    await settle();
  };
  return {
    opened, placed, refused,
    /** The person picks the bar's choice for what the surface `where` has in hand. */
    async choose(where: "main" | "pane") {
      await report(where);
      (mainDoc["molis:assistant-starter-choose"] ?? []).forEach(fn => fn({ detail: { object_key: "ctx-1", key: "k" } }));
      await settle();
    },
    /** The person brings what the pane has in hand to the Assistant (the pane's bar button). */
    async bring() {
      await report("pane");
      mainWin.forEach(fn => fn({ origin: ORIGIN, source: frame.contentWindow, data: { type: "workbench-context-assistant", context_id: "ctx-1" } }));
      await settle();
    },
  };
}

/** What the person sees and the Assistant reads, checked the same way for a card and for what is in hand. */
const checkMaterial = (held: { title: string; text?: string }, title: string) => {
  assert.equal(held.text, SAYS, "the passage is whole");
  assert.equal(lone(held.title), false, "no half of a character in the title shown");
  assert.ok(held.title.length <= 200, `the title shown fits the Assistant's 200 units (${held.title.length})`);
  assert.ok(held.title.startsWith(PREFIX), "it still says it is the selection");
  if ((PREFIX + title).length <= 200) assert.equal(held.title, PREFIX + title, "a title that fits is shown as it is");
  else assert.ok(held.title.endsWith("…") && (PREFIX + title).startsWith(held.title.slice(0, -1)), "a shortened title says it is shortened, and is the start of the whole one");
};

for (const { name, title } of TITLES) {
  for (const where of ["main", "pane"] as const) {
    for (const apply of ["record", undefined] as const) {
      test(`BL-976 a selection handed to the Assistant from the ${where === "main" ? "workbench page" : "side pane"} (${apply ?? "deliver"}) is placed as a card, ${name}`, async t => {
        const page = workbench(title, await assistantHost(t), apply ? { apply } : {});
        await page.choose(where);
        assert.deepEqual(page.refused, [], "the Host did not refuse the card");
        assert.equal(page.placed.length, 1, "one card is placed");
        const { card } = page.placed[0] as { card: { materials?: Array<{ title: string; text: string }>; source_object?: Record<string, unknown>; from?: Record<string, unknown> } };
        assert.equal(card.materials?.length, 1);
        checkMaterial(card.materials![0]!, title);
        assert.deepEqual(card.source_object, { kind: "pages_document", id: "doc-1", title }, "the object the entry named stays");
        assert.equal(card.from?.surface, "94020ba8-1177-4976-a21a-f2ee58b702e2");
      });
    }
    test(`BL-976 a selection the Assistant gets as it is in hand (no card can be made, ${where === "main" ? "workbench page" : "side pane"}) shows a readable title, ${name}`, async t => {
      const page = workbench(title, await assistantHost(t), { prepareFails: true });
      await page.choose(where);
      assert.equal(page.opened.length, 1, "the Assistant is opened with what is in hand");
      const strip = assistantStrip();
      await strip.open(page.opened[0]);
      assert.deepEqual(strip.begun, ["a new conversation"], "what is in hand starts a new conversation");
      assert.equal(strip.files.length, 1);
      const held = strip.files[0] as { title: string; text: string; object?: Record<string, unknown>; source?: Record<string, unknown> };
      checkMaterial(held, title);
      assert.deepEqual(held.object, { kind: "pages_document", id: "doc-1", title }, "the object the entry named stays");
    });
  }
  test(`BL-976 the pane's 「交给助理」 brings the selection in with a readable title, ${name}`, async t => {
    const page = workbench(title, await assistantHost(t));
    await page.bring();
    assert.equal(page.opened.length, 1);
    const strip = assistantStrip();
    await strip.open(page.opened[0]);
    assert.deepEqual(strip.begun, ["a new conversation"], "what is in hand starts a new conversation");
    const held = strip.files[0] as { title: string; text: string; object?: Record<string, unknown> };
    checkMaterial(held, title);
    assert.deepEqual(held.object, { kind: "pages_document", id: "doc-1", title });
  });
}

test("BL-976 the Assistant's page messages cut each title and the passage on a whole character", async () => {
  const strip = assistantStrip();
  const long = "题".repeat(199) + PAIR + "题";
  await strip.open({ source: { surface: "94020ba8-1177-4976-a21a-f2ee58b702e2", title: "页".repeat(79) + PAIR }, object: { kind: "pages_document", id: "doc-1", title: long },
    materials: [{ title: long, text: "字".repeat(ONE - 1) + PAIR }, { title: long, subject: { kind: "pages_document", id: "doc-2" } }] });
  for (const file of strip.files as Array<Record<string, unknown>>) {
    for (const value of [file.title, (file.object as { title?: string } | undefined)?.title, (file.source as { title?: string } | undefined)?.title, file.text]) {
      if (typeof value === "string") assert.equal(lone(value), false, `no half of a character in ${JSON.stringify(value.slice(-4))}`);
    }
  }
  assert.equal((strip.files[0] as { text: string }).text, "字".repeat(ONE - 1), `the passage is cut before the pair at unit ${ONE}`);
});

// U-LIM: a card brings at most one Send's materials, each with words in it; past that the Host says so and places nothing.
test("U-LIM a card with more passages than one Send carries, or an empty one, is refused and placed nowhere", async t => {
  const place = await assistantHost(t);
  const [body] = await page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "full").cards([FIRST]);
  const card = body!.card as { materials: Array<{ title: string; text: string }> };
  const most = CONVERSATION_ATTACHMENT_LIMITS.round_materials;
  const many = Array.from({ length: most + 1 }, (_, index) => ({ title: `第 ${index + 1} 段`, text: "一段话" }));
  await assert.rejects(place({ ...body, card: { ...card, materials: many } }), (error: unknown) => (error as { code?: string }).code === "assistant.invalid" && new RegExp(`最多 ${most} 段`).test(String((error as Error).message)));
  const { card: placed } = await place({ ...body, card: { ...card, materials: many.slice(0, most) } }) as PlacedCard;
  assert.equal(placed.materials?.length, most, "exactly one Send's worth is placed");
  await assert.rejects(place({ ...body, card: { ...card, materials: [{ title: "空", text: " \n\t " }] } }), (error: unknown) => (error as { code?: string }).code === "assistant.invalid" && /选中的内容是空的/.test(String((error as Error).message)));
});

/** The composer's upload as the workbench page serves it (assistant-attachments.ts, joined into the island), on a stub Host. */
function composerUpload(host: (path: string, body: Record<string, unknown>) => unknown) {
  const open = "const upload = (", close = ")({ readText, api });";
  const from = ISLAND.indexOf(open), to = ISLAND.indexOf(close, from);
  assert.ok(from > 0 && to > from, "the island still joins in the composer's upload");
  const asked: Array<{ path: string; body: Record<string, unknown> }> = [];
  let ids = 0;
  class FileReader { result = ""; onload = () => {}; onerror = () => {}; error = null;
    readAsDataURL(file: Blob) { void file.arrayBuffer().then(bytes => { this.result = "data:;base64," + Buffer.from(bytes).toString("base64"); this.onload(); }); } }
  const factory = new Function("FileReader", "crypto", "globalThis", `return (${ISLAND.slice(from + open.length, to)});`)(FileReader, { randomUUID: () => `u${(ids += 1)}` }, { t: { text: pageText("zh") } });
  const readText = (key: string, params?: Record<string, { number?: number }>) => key + (params?.count ? `:${params.count.number}` : "");
  const api = async (path: string, _method: string, body: Record<string, unknown>) => { asked.push({ path, body }); return host(path, body); };
  return { asked, upload: factory({ readText, api }) as { upload(file: File, beside?: unknown[]): Promise<{ state: string; reason?: string; ref?: string; title?: string }>; material(ref: string): { title: string; text: string } | null } };
}

test("U-LIM the composer says which of one Send's limits a file is past: how many and how much text, and counts no pictures (BLIND-20)", async () => {
  const limits = CONVERSATION_ATTACHMENT_LIMITS;
  const { upload } = composerUpload((_path, body) => ({ material: { material_id: `image-${String(body.name)}-${Math.random()}`, title: body.name, image: { attachment: {}, media_type: "image/png", byte_length: 4 } } }));
  const text = (name: string, chars: number) => new File(["字".repeat(chars)], name, { type: "text/plain" });
  const refs: string[] = [];
  for (let index = 0; index < limits.round_materials; index += 1) refs.push((await upload.upload(text(`${index}.txt`, 1), refs.map(ref => ({ ref })))).ref!);
  assert.deepEqual(await upload.upload(text("one-more.txt", 1), refs.map(ref => ({ ref }))), { state: "failed", reason: `workbench.assistant-attachments.most-materials-time:${limits.round_materials}` });
  // Seven pictures and more go with one Send: how many a round takes is the model runtime's to say.
  const pictures: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    const added = await upload.upload(new File([new Uint8Array(4)], `${index}.png`, { type: "image/png" }), pictures.map(ref => ({ ref })));
    assert.equal(added.state, "attached", `picture ${index + 1} goes`);
    pictures.push(added.ref!);
  }
  // BLIND-20: OOXML spreadsheets (.xlsx) and presentations (.pptx) go through the Host attachment reader; legacy binary sheets/slides and RTF still guide the user to export.
  assert.equal((await upload.upload(new File([new Uint8Array(4)], "plan.xlsx", { type: "" }))).state, "attached");
  assert.equal((await upload.upload(new File([new Uint8Array(4)], "deck.pptx", { type: "" }))).state, "attached");
  assert.deepEqual(await upload.upload(new File([new Uint8Array(4)], "plan.xls", { type: "" })), { state: "failed", reason: "workbench.assistant-attachments.sheet-save-as-csv-or-pdf" });
  assert.deepEqual(await upload.upload(new File([new Uint8Array(4)], "deck.ppt", { type: "" })), { state: "failed", reason: "workbench.assistant-attachments.document-save-as-pdf-or-text" });
  assert.deepEqual(await upload.upload(new File([new Uint8Array(4)], "notes.rtf", { type: "" })), { state: "failed", reason: "workbench.assistant-attachments.document-save-as-pdf-or-text" });
  assert.deepEqual(await upload.upload(new File([new Uint8Array(limits.image_bytes + 1)], "big.png", { type: "image/png" })), { state: "failed", reason: "workbench.assistant-attachments.image-still-over-5-mb" });
  assert.deepEqual(await upload.upload(new File([new Uint8Array(4)], "photo.heic", { type: "" })), { state: "failed", reason: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" });
  // A picture the system names no type for is known by its name and goes.
  assert.equal((await upload.upload(new File([new Uint8Array(4)], "shot.png", { type: "" }))).state, "attached");
  const full: string[] = [];
  for (let left = limits.round_text_chars; left > 0; left -= limits.material_text_chars) full.push((await upload.upload(text(`${left}.txt`, Math.min(left, limits.material_text_chars)), full.map(ref => ({ ref })))).ref!);
  assert.deepEqual(await upload.upload(text("over.txt", 1), full.map(ref => ({ ref }))), { state: "failed", reason: `workbench.assistant-attachments.text-over-total-bring-only-part-need:${limits.round_text_chars}` });
});

test("U-LIM a text file read only in part brings its beginning and its title says so; a document past the Send's room is let go on the Host", async () => {
  const limits = CONVERSATION_ATTACHMENT_LIMITS;
  const { upload, asked } = composerUpload(path => { assert.equal(path, "/attachments"); throw Object.assign(new Error("材料正文合计过长"), { code: "assistant.limit" }); });
  // Past four bytes a character, only the beginning is read: the `more` branch, even when that beginning is within one material's text.
  const big = new File(["a".repeat(limits.material_text_chars * 4 + 1)], "big.txt", { type: "text/plain" });
  const done = await upload.upload(big);
  assert.equal(done.state, "attached");
  const material = upload.material(done.ref!)!;
  assert.equal(material.text.length, limits.material_text_chars);
  assert.equal(material.title, pageText("zh")("workbench.brought-text.beginning-only", { title: "big.txt" }));
  // The rule itself, as the island joins it in: a beginning given as only a beginning is marked even when it is short.
  const rule = ISLAND.indexOf("bringText = "), ruleEnd = ISLAND.indexOf(";\n  const readBase64", rule);
  assert.ok(rule > 0 && ruleEnd > rule, "the composer still joins in the brought-text rule");
  const bringText = new Function("globalThis", `return ${ISLAND.slice(rule + "bringText = ".length, ruleEnd)};`)({ t: { text: pageText("zh") } }) as (title: string, text: string, max: number, more?: boolean) => { title: string; text: string };
  assert.deepEqual(bringText("a.txt", "短", 100, true), { title: pageText("zh")("workbench.brought-text.beginning-only", { title: "a.txt" }), text: "短" });
  assert.deepEqual(bringText("a.txt", "短", 100, false), { title: "a.txt", text: "短" });
  // A PDF goes to the Host with the room left; the Host's refusal reads as the page's own over-total reason.
  const pdf = await upload.upload(new File(["%PDF-1.4"], "brief.pdf", { type: "application/pdf" }), [{ ref: done.ref }]);
  assert.equal(asked.at(-1)!.body.room, limits.round_text_chars - limits.material_text_chars);
  assert.deepEqual(pdf, { state: "failed", reason: `workbench.assistant-attachments.text-over-total-bring-only-part-need:${limits.round_text_chars}` });
});

// 决定 91: a page's unsaved draft goes with a Send whole, however long (the frame no longer drops a long page context either).
test("决定 91 a 100,000-character unsaved draft goes with the Send whole", () => {
  const begin = ISLAND.indexOf("  const sendMaterials = () => {"), end = ISLAND.indexOf("  const takeMaterials = ", begin);
  assert.ok(begin > 0 && end > begin, "the island still gathers what a Send carries in sendMaterials");
  const draft = "草稿正文".repeat(25_000);
  const ctx = { plugin_id: "p", unsaved: true, draft_text: draft, object: { kind: "doc", id: "d1", title: "计划" } };
  const gather = new Function("pageCtx", "pageObject", "files", "curId", "joined", "removed", "readText", "objectKey",
    `${ISLAND.slice(begin, end)}\nreturn sendMaterials;`)(() => ctx, () => ({ object: ctx.object, included: true }), [], null, new Set(), new Set(),
    (key: string) => key, () => "doc:d1") as () => Array<{ material_id: string; text?: string }>;
  assert.equal(gather().find(item => item.material_id === "draft")?.text, draft);
});
