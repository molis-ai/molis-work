import { CONTEXT_TOOLBAR_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { browserExport, browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
// RAC-2170–2174: what the workbench's context script hands on. The passage the person selected goes on whole, every paragraph of it
// (决定 91); the headings naming its location also travel whole. The text a card carries
// to the Assistant goes whole, and the Host's card keeps it whole past DEFAULT_ASSISTANT_BUDGETS.materialChars too (决定 91;
// the round splits it into parts on whole characters when it is sent). The shipped factory runs on a small page port, as
// the host sends it (the same esbuild pass as served-page-text.ts); the plugin frame's own copy of the part is cut out of the script the host sends to frames.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync, transformSync } from "esbuild";
import { LINGGUANG_PLUGIN_ID } from "@molis-ai/molis-work-plugin-lingguang";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { DatabaseSync } from "node:sqlite";
import { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { createComposer } from "../apps/workbench/src/browser/assistant/composer.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

const PANE_MESSAGES_SCRIPT = browserExport("shell/pane-messages", "paneMessages");
const CONTEXT_ACTIONS_FACTORY_SCRIPT = `(host) => ${browserExport("contextual/entry", "mount")}(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), ${browserExport("shell/pane-messages", "sideFrameFrom")})`;
const CONTEXT_PANE_FACTORY_SCRIPT = `(host) => ${browserExport("contextual/pane", "mount")}(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}))`;

// The Host marks a passage it brings only the beginning of in its own words.
installHostUiText();

const ORIGIN = "http://127.0.0.1:4173";
const PAIR = "\u{1F7E2}"; // two UTF-16 units: U+D83D U+DFE2
const HALF = "\ud83d"; // the first half of PAIR, as a page could hand it over
const lone = (text: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

interface Target { kind: string; role?: string; text: string }
interface Focus { context_id: string; targets: Target[]; selection_text?: string; surroundings?: { heading_path: string[] } }
interface Request { path: string; body: Record<string, unknown> }

/** A script as the host sends it: the same whitespace and syntax pass as `tightenServedJs` (apps/local-host/src/served-page-text.ts). */
const served = (script: string): string => transformSync(`globalThis.factory = ${script};`, { loader: "js", minifyWhitespace: true, minifySyntax: true, legalComments: "none", charset: "utf8" }).code;

/** Use the plugin frame's own UI port with its real selection reader and toolbar. */
const frameCopy = () => `(() => {
  (${browserExport("plugin-frame/entry", "startFrame")})({
    toolbar: (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), installControls() {}, lifecycle() {}, receipts() {}
  });
  return globalThis.molisFrameUi().surfaceFocus;
})()`;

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
    window: top, parent: top, TextEncoder, TextDecoder, document, location: { origin: ORIGIN, href: ORIGIN + "/projects/p/" }, innerWidth: 1440, innerHeight: 900, Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    matchMedia: () => ({ matches: false }), getSelection: () => passage ? selection : null, addEventListener() {}, MutationObserver: class { observe() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { type: string; init: unknown; constructor(type: string, init: unknown) { this.type = type; this.init = init; } },
    // Each message the page sends has its own id, as in a browser: the Host places a card once per message.
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(messages += 1).padStart(12, "0")}` }, AbortController, HTMLIFrameElement: class {}, Element: PageElement,
    t: { text: pageText("zh") },
    molisWorkRequest: Object.assign((path: string, options: { body?: Record<string, unknown> } = {}) => {
      requests.push({ path, body: JSON.parse(JSON.stringify(options.body ?? {})) as Record<string, unknown> });
      if (path.endsWith("/candidates") || path.endsWith("/judge")) return Promise.resolve({ plan, receipt: {} });
      if (path.endsWith("/prepare")) return Promise.resolve({ summary: "记下这段", action, input: { text: "x" } });
      return Promise.resolve({});
    }, { toast() {} }),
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
    async cards(input: string[] | string): Promise<Array<Record<string, unknown>>> {
      const editor = Object.setPrototypeOf(element(), PageElement.prototype) as Record<string, unknown>;
      const focus = typeof input === "string" ? { ...this.select(input), context_id: "ctx-1" }
        : { context_id: "ctx-1", plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", activity: "selecting", granularity: "range",
          object: { kind: "pages_document", id: "doc-1", title: "计划" }, targets: input.map(text => ({ kind: "text_range", role: "paragraph", text })) };
      passage = "";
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
  { name: "unit 120 is the first half of a pair", title: "章".repeat(119) + PAIR + "章".repeat(5), expected: "章".repeat(119) + PAIR + "章".repeat(5) },
  { name: "a pair ends exactly at unit 120", title: "章".repeat(118) + PAIR + "章".repeat(5), expected: "章".repeat(118) + PAIR + "章".repeat(5) },
  { name: "only surrounding spaces are trimmed", title: "  " + "章".repeat(119) + PAIR + "章".repeat(5) + "  ", expected: "章".repeat(119) + PAIR + "章".repeat(5) },
];
// One material's text, in UTF-16 units: the card's passage is two targets joined by a blank line ("\n\n", two units).
const ONE = DEFAULT_ASSISTANT_BUDGETS.materialChars, HALF_ONE = ONE / 2;
const FIRST = "字".repeat(HALF_ONE);
const CARDS = [
  { name: `unit ${ONE} is the first half of a pair`, second: "字".repeat(HALF_ONE - 3) + PAIR + "字".repeat(5) },
  { name: `a pair ends exactly at unit ${ONE}`, second: "字".repeat(HALF_ONE - 4) + PAIR + "字".repeat(5) },
];
type PlacedCard = { card: { materials?: Array<{ title: string; text: string }> } };
const materialOf = (body: Record<string, unknown>) => (body.card as { materials: Array<{ title: string; text: string }> }).materials[0]!;

for (const { name, text } of PASSAGES) {
  test(`RAC-2170 a selected passage goes on whole, however long, and is not marked cut: ${name}`, () => {
    const targets = targetsOf(page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "frame").select(text));
    assert.deepEqual(targets, [{ kind: "text_range", role: "paragraph", text }]);
  });
}

test("RAC-2170 a long selection retains every whole paragraph and the blank lines between them", () => {
  const targets = targetsOf(page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "frame").select(PARAGRAPHS.join("\n\n")));
  const lines = PARAGRAPHS.flatMap((text, index) => index === 0 ? [text] : ["", text]);
  assert.deepEqual(targets, lines.map(text => ({ kind: "text_range", role: "paragraph", text })));
});

test("Decision 91: the Assistant card keeps the spaces and line breaks between selected parts", async () => {
  const text = "第一段\r\n\t有缩进的第二段\n\n\n  结尾";
  const [placed] = await page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "full").cards(`  ${text}\n`);
  assert.ok(placed);
  assert.equal(materialOf(placed).text, text);
});

for (const { name, title, expected } of HEADINGS) {
  test(`RAC-2171 a heading above the passage stays whole: ${name}`, () => {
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

// Decision 91: the placed card keeps the entire selection and its title, even past one material's inline budget.
for (const { name, second } of CARDS) {
  test(`RAC-2172 a card carries the passage whole past one material's text, and the Assistant holds it whole, unmarked: ${name}`, async t => {
    const bodies = await page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "full").cards([FIRST, second]);
    assert.equal(bodies.length, 1, "one card is asked for");
    const asked = materialOf(bodies[0]!);
    assert.equal(asked.text, FIRST + "\n\n" + second, "the page cuts nothing: the passage goes whole");
    assert.ok(asked.text.length > ONE, `the passage is longer than one material's ${ONE} units`);
    // The Host takes the card (an over-long passage is not refused, the whole card is not swallowed) and keeps it as it came.
    const { card } = await (await assistantHost(t))(bodies[0]!) as PlacedCard;
    assert.deepEqual(card.materials, [{ title: asked.title, text: FIRST + "\n\n" + second }], "the card holds the passage whole under its own title");
    assert.equal(lone(card.materials![0]!.text), false, "no half of a character is left");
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
  test(`RAC-2174 the reader a plugin frame runs keeps headings whole as well: ${name}`, () => {
    assert.deepEqual(page(frameCopy(), "frame").select(SAYS, [title])?.surroundings?.heading_path, [expected]);
  });
}

// BL-976: the person selects a passage in an object with a long title and hands it to the Assistant. The workbench names the material
// 「选中的内容 · <object title>」. Follow the complete title on the workbench page and from a side view's own document: the card the
// page places goes to the real AssistantService (offerFromPage), what is in hand goes through the Assistant's own page-message script. What
// the Assistant then holds is read back: the title shown, the passage, and the object the entry named.

const PREFIX = "选中的内容 · ";
const TITLES = [
  { name: "a short title", title: "计划" },
  { name: "a title of exactly 200 units, over with the prefix", title: "题".repeat(200) },
  // Prefix (8 units) + 191 units, then a two-unit character across unit 200 of the material's title.
  { name: "a title whose emoji sits across unit 200 of the material's title", title: "题".repeat(191) + PAIR + "题".repeat(5) },
];
const SIDE_FRAME_SELECTOR = '#side-panel iframe[data-side-frame]';
const pagesAction = { capability_id: "pages.docs.update", provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" };
const pagesDefinition: ActionDefinition = { capability_id: pagesAction.capability_id, operation: "command", action: {
  title: "Update document", description: "Write into a document", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: ["pages:write"], subject_kinds: [],
  input_schema: { type: "object", properties: { text: { type: "string" } } },
  output_schema: { type: "object", properties: { saved: { type: "boolean" } }, required: ["saved"] } } };

/** The Assistant on the Host as it runs: what a page's card becomes once placed, or the Host's refusal. */
async function assistantHost(t: { after(fn: () => unknown): void }) {
  const db = new DatabaseSync(":memory:"), local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  t.after(async () => { await local.close(); db.close(); });
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), project = { project_id: "p", storage_key: "memory:bl-976" };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: pagesAction.provider_id, kind: "plugin", title: "Pages" }, definitions: [pagesDefinition],
    handlers: [{ ...pagesDefinition, async handle() { return { saved: true }; } }] });
  const store = new AssistantStore(db);
  const assistant = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work), projectTitle: async () => "Project" }, "web-user");
  return async (body: Record<string, unknown>) => {
    const placed = await assistant.offers.offerFromPage(body as never, { project_ref: project });
    return { work_id: placed.work_id, card: store.card(placed.work_id, placed.card.card_id) };
  };
}

type Composer = ReturnType<typeof createComposer>;

/** The Assistant's message box with nothing else holding it. Typed as the whole of what the product hands over: a method added there is a type error here. */
function idleComposer(): Composer {
  const unused = (name: string) => () => { throw new Error(`the strip does not use composer.${name}`); };
  return {
    askAssistant() {}, offer: unused("offer"), toastUnread: unused("toastUnread"), handsOn: unused("handsOn"), name: unused("name"), checkingReceipt: () => false, unsent: async () => "",
    syncComposer: unused("syncComposer"), stripPending: unused("stripPending"), hasPending: unused("hasPending"), hasMaterials: unused("hasMaterials"),
    externalMentions: unused("externalMentions"), addFiles: unused("addFiles"), bringFiles: unused("bringFiles"), pickFile: unused("pickFile"), getDraft: () => null,
    openConversation: unused("openConversation"), say: unused("say"), destroyComposer: unused("destroyComposer"),
  };
}

/** What a real composer shares with the page messages, and the realm both run in. */
interface Realm { globals: Record<string, unknown>; session: object; editorState: object; display: object; readText: unknown; heading: object; setPanel: (open: boolean) => void }

/** Deliver a real open event and read the resulting material strip across the browser realm. */
function assistantStrip(makeComposer: (realm: Realm) => Composer = idleComposer) {
  const listeners: Record<string, (event: unknown) => Promise<void>> = {};
  const files: Array<Record<string, unknown>> = [], begun: string[] = [];
  const noop = () => {};
  const readText = pageText("zh");
  // Flights the strip asks the shell for (spatial transfer): what was brought flies into it.
  const flights: Array<{ type: string; detail: unknown }> = [];
  const document = {
    addEventListener(type: string, fn: (event: unknown) => Promise<void>) { listeners[type] = fn; },
    dispatchEvent(event: { type: string; detail: unknown }) { flights.push({ type: event.type, detail: JSON.parse(JSON.stringify(event.detail)) }); return true; },
  };
  const CustomEvent = class { type: string; detail: unknown; constructor(type: string, init: { detail?: unknown }) { this.type = type; this.detail = init?.detail; } };
  const globals = { document, window: { addEventListener: noop }, t: { text: readText }, crypto, TextEncoder, CustomEvent };
  const editorState = { boundPage: null, declined: null, sending: 0 }, display = {}, panel = { open: false };
  const setPanel = (open: boolean) => { panel.open = open; };
  const session = { signal: new AbortController().signal, works: [], eventTabs: [], curId: null, curEvent: null };
  const heading = assistantModule("head", globals).createHead({
    session, readText, display, host: {}, targeting: { nextDoneWhen: { another: noop } }, thread: { addEventListener: noop },
    island: { dataset: {}, querySelector: () => null }, askAssistant: () => composer.askAssistant(),
    showWork: () => begun.push("left the work in front"), render: () => begun.push("a new conversation"),
  });
  const composer = makeComposer({ globals, session, editorState, display, readText, heading, setPanel });
  const threadReply = assistantModule("thread-reply", globals).createThreadReply({});
  const { createPageMessages, pageRequestKey } = assistantModule("page-messages", globals);
  const { tidyMessage, take } = createPageMessages({
    session, heading, threadReply, info: {}, tray: { files, materialRevision: 0, delegatedMaterials: new WeakSet() },
    materials: { paintMats: noop }, composer, editorState, setPanel, input: { focus: noop },
  });
  return { get files() { return structuredClone(files); }, begun, flights, panel,
    open: (detail: unknown) => listeners["molis:assistant-open"]!({ detail: structuredClone(detail), preventDefault() {} }),
    tidy: tidyMessage, request: pageRequestKey, take };
}

/** Give the materials controller a page with a selection or an explicitly included document. */
function assistantMaterials(text: string, context?: { object: { kind: string; id: string } }) {
  let select = () => {};
  const surface = { isConnected: true, getClientRects: () => [{}], closest: () => null, getAttribute: () => JSON.stringify(context) };
  const document = {
    querySelector: () => null, querySelectorAll: () => context ? [surface] : [],
    addEventListener(type: string, fn: () => void) { if (type === "selectionchange") select = fn; },
  };
  const getSelection = () => ({ isCollapsed: false, anchorNode: { nodeType: 1, closest: () => null }, toString: () => text });
  const joined = new Set(context ? [context.object.kind + ":" + context.object.id] : []);
  const tray = { joined, removed: new Set(), files: [], sel: null as { text: string } | null };
  const readText = pageText("zh");
  const materials = assistantModule("materials", { document, getSelection, AbortController, t: { text: readText } }).createMaterials({
    tray, readText, session: { signal: new AbortController().signal }, kit: { kindGlyphs: {} }, blocks: {},
    api: async (path: string) => path === "/surface-kinds" ? { kinds: {}, glyphs: {} } : { works: [] },
    island: { dataset: {}, contains: () => false, querySelector: () => null, addEventListener() {} },
    conversation: { sidePanelHere: () => false }, heading: { paintEmpty() {} }, externalMentions: () => [], stripPending: () => [],
  });
  return { selection() { select(); return tray.sel; }, sendMaterials: materials.sendMaterials };
}

// 决定 91: what the person selects, and the words a page hands the Assistant to send for them, go whole, however long.
const LONG_WORDS = "请把这段整理成周报：" + "原话".repeat(20000) + PAIR;
test("决定 91 the words a page hands the Assistant to send go whole, however long", () => {
  const message = assistantStrip().tidy({ message_id: "m1", purpose: "delegate", source: { surface: builtinPluginUuid("pages") }, text: "  " + LONG_WORDS + "\n" });
  assert.equal(message?.text, LONG_WORDS, "only the spaces around it go");
});
test("决定 91 a selection the Assistant takes along is kept whole, however long", () => {
  assert.equal(assistantMaterials(LONG_WORDS).selection()?.text, LONG_WORDS);
});

/**
 * The workbench page and, beside it, a side view's own document, each running the shipped context script. A surface on the left (`main`)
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
    molisWorkRequest: Object.assign((path: string, init: { body?: Record<string, unknown> } = {}) => request(path, JSON.parse(JSON.stringify(init.body ?? {})) as Record<string, unknown>), { toast() {} }),
  });
  // The workbench page, with the tool frame in its side panel.
  const mainDoc: Record<string, Array<(event: unknown) => void>> = {}, mainWin: Array<(event: unknown) => void> = [];
  const paneWin: Array<(event: unknown) => void> = [], paneDoc: Record<string, Array<(event: unknown) => void>> = {};
  const top: Record<string, unknown> = { addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === "message") mainWin.push(fn); }, dispatchEvent: () => true };
  top.parent = top;
  const paneParent = { postMessage: (data: unknown) => queueMicrotask(() => mainWin.forEach(fn => fn({ origin: ORIGIN, source: frame.contentWindow, data: JSON.parse(JSON.stringify(data)) }))) };
  const frame: Record<string, unknown> & { contentWindow: unknown } = element({ dataset: { sideFrame: "" },
    contentWindow: { postMessage: (data: unknown) => queueMicrotask(() => paneWin.forEach(fn => fn({ origin: ORIGIN, source: paneParent, data: JSON.parse(JSON.stringify(data)) }))) },
    closest: (selector: string) => selector === "[data-side-panel] [data-side-body]" ? { dataset: { sideBody: "plugin:notes/list" } } : null }) as never;
  const mainDocument = { ...doc(mainDoc, {}), querySelectorAll: (selector: string) => selector === SIDE_FRAME_SELECTOR ? [frame] : [] };
  const mainRealm = realm(top, mainDocument, ORIGIN + "/projects/p/");
  (vm.runInContext(`${served(CONTEXT_ACTIONS_FACTORY_SCRIPT)}\nglobalThis.factory`, mainRealm) as (host: unknown) => unknown)(
    { translate: (text: string) => text, route: (path: string) => path, showToast() {} });
  // The tool runs the side view script in its own document.
  const paneWindow: Record<string, unknown> = { parent: paneParent, addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === "message") paneWin.push(fn); }, dispatchEvent: () => true };
  const paneDocument = { ...doc(paneDoc, { matches: (selector: string) => selector === "[data-side-view]" }), querySelectorAll: () => [] };
  const paneRealm = realm(paneWindow, paneDocument, ORIGIN + "/projects/p/side/notes/list");
  (vm.runInContext(`${served(CONTEXT_PANE_FACTORY_SCRIPT)}\nglobalThis.factory`, paneRealm) as (host: unknown) => unknown)(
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
  assert.equal(held.title, PREFIX + title, "the label and full original name are kept together");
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
      assert.deepEqual(strip.flights, [{ type: "molis-work:transfer-animate", detail: { to: { kind: "assistant-composer" }, count: 1 } }],
        "what was brought flies into the composer");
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

/**
 * The bottom's box as the product runs it, held by somebody else: a plugin page in front that writes to its own conversation, or a
 * discussion. `receiver` is who the box writes to now.
 */
function heldBox() {
  const noop = () => {};
  const node = (): Record<string, unknown> => ({ dataset: {}, isConnected: true, addEventListener: noop, setAttribute: noop, toggleAttribute: noop, hasAttribute: () => false,
    removeAttribute(name: string) { if (name === "data-receiver") delete (this.dataset as Record<string, string>).receiver; }, querySelector: () => null, contains: () => false, focus: noop, value: "" });
  const island = node(), page = { key: "coding:tab", placeholder: "", options: { kind: "ai", entry: "session", labels: {} }, itemTabId: () => "tab", bind: noop };
  let box!: Composer;
  const make = ({ globals, session, editorState, display, readText, heading, setPanel }: Realm): Composer => {
    Object.assign(globals.document as object, { querySelector: () => null });
    Object.assign(globals.window as object, { molisComposer: () => ({ files: () => [], materials: () => [], refresh: noop, setRunning: noop, destroy: noop }) });
    const draft = { read: async () => "", write: async () => {} };
    Object.assign(globals, { navigator: { platform: "Mac" }, molisBarReceivers: { front: () => page } });
    return box = assistantModule("composer", globals).createComposer({
      session, editorState, display, readText, heading: { ...heading, drawHead: noop, eventOf: () => null }, setPanel, island, compose: node(), input: node(), panel: null, host: {},
      permissions: { needsPermission: () => false }, targeting: {}, choices: {},
      drafts: { draftFor: () => draft, draftAdapters: new Map(), noteLeft: noop }, materials: { paintMats: noop, bindDraft: noop, pageToAdd: () => null }, sender: { checkingReceipt: () => false, previousReceipt: noop },
      paintAim: (sync?: boolean) => { if (sync) box.syncComposer(); }, newDraftKey: () => "new", getWork: () => null, paintItemPill: noop, closeSendTo: noop,
    });
  };
  return { make, get box() { return box; }, get receiver() { return (island.dataset as { receiver?: string }).receiver ?? "assistant"; } };
}

for (const panelOpen of [true, false]) {
  test(`BL-976 pressing 「交给助理」 brings the selection to the Assistant, not to the plugin page's own conversation that holds the box, with the panel ${panelOpen ? "open" : "closed"}`, async t => {
    const page = workbench("计划", await assistantHost(t));
    await page.bring();
    const held = heldBox(), strip = assistantStrip(held.make);
    held.box.syncComposer();
    assert.equal(held.receiver, "page", "somebody else has the box before the press");
    strip.panel.open = panelOpen;
    await strip.open(page.opened[0]);
    assert.equal(held.receiver, "assistant", "what the person writes next goes to the Assistant");
    assert.equal(strip.panel.open, panelOpen, "the panel stays as the person left it (POLISH-49)");
    assert.equal(strip.files.length, 1);
    checkMaterial(strip.files[0] as { title: string; text: string }, "计划");
  });
}

test("BL-976 two pages and objects with identical long prefixes keep their names and identities on the page and in saved cards", async t => {
  const strip = assistantStrip(), place = await assistantHost(t);
  const results = [];
  for (const suffix of ["甲", "乙"]) {
    const title = "プロジェクト".repeat(50) + suffix;
    const source = { surface: "surface".repeat(25) + suffix, title };
    const object = { kind: "document".repeat(11) + suffix, id: "doc".repeat(90) + suffix, title };
    const materials = [{ title, text: SAYS }];
    const message_id = "page-message-".repeat(19) + (suffix === "甲" ? "a" : "b");
    const message = strip.tidy({ message_id, source, object, materials, purpose: "delegate", text: "send" });
    assert.ok(message);
    let filled: string | undefined;
    await strip.take(message, (text: string) => { filled = text; });
    assert.equal(filled, message.text);
    const file = strip.files.at(-1)!;
    assert.deepEqual(file.source, source);
    assert.deepEqual(file.object, object);
    assert.equal(file.title, title);
    const request = await strip.request(message_id);
    assert.match(request, /^[a-zA-Z0-9-]{8,80}$/u);
    assert.equal(await strip.request(message_id), request);
    const card = { title, summary: title.repeat(3), source_object: object, reference: pagesAction, input: { text: SAYS }, materials };
    const stored = await place({ message_id, source, card });
    assert.deepEqual(stored.card.from, source);
    assert.deepEqual(stored.card.source_object, object);
    assert.deepEqual(stored.card.materials, materials);
    assert.equal(stored.card.title, title);
    assert.equal(stored.card.summary, card.summary);
    assert.equal((await place({ message_id, source, card })).card.card_id, stored.card.card_id);
    results.push({ request, material: file.material_id, card: stored.card.card_id });
  }
  assert.equal(strip.files.length, 2);
  assert.notEqual(results[0]!.material, results[1]!.material);
  assert.notEqual(results[0]!.request, results[1]!.request);
  assert.notEqual(results[0]!.card, results[1]!.card);
});

test("BL-976 page materials keep their complete titles and passages", async () => {
  const strip = assistantStrip();
  const long = "题".repeat(199) + PAIR + "题";
  await strip.open({ source: { surface: "94020ba8-1177-4976-a21a-f2ee58b702e2", title: "页".repeat(79) + PAIR }, object: { kind: "pages_document", id: "doc-1", title: long },
    materials: [{ title: long, text: "字".repeat(ONE - 1) + PAIR }, { title: long, subject: { kind: "pages_document", id: "doc-2" } }] });
  for (const file of strip.files as Array<Record<string, unknown>>) {
    for (const value of [file.title, (file.object as { title?: string } | undefined)?.title, (file.source as { title?: string } | undefined)?.title, file.text]) {
      if (typeof value === "string") assert.equal(lone(value), false, `no half of a character in ${JSON.stringify(value.slice(-4))}`);
    }
  }
  assert.equal((strip.files[0] as { text: string }).text, "字".repeat(ONE - 1) + PAIR);
  assert.equal((strip.files[0] as { title: string }).title, long);
});

// U-LIM: a card brings at most one Send's materials, each with words in it; past that the Host says so and places nothing.
test("U-LIM a card with more passages than one Send carries, or an empty one, is refused and placed nowhere", async t => {
  const place = await assistantHost(t);
  const [body] = await page(CONTEXT_ACTIONS_FACTORY_SCRIPT, "full").cards([FIRST]);
  const card = body!.card as { materials: Array<{ title: string; text: string }> };
  const most = DEFAULT_ASSISTANT_BUDGETS.materialsPerSend;
  const many = Array.from({ length: most + 1 }, (_, index) => ({ title: `第 ${index + 1} 段`, text: "一段话" }));
  await assert.rejects(place({ ...body, card: { ...card, materials: many } }), (error: unknown) => (error as { code?: string }).code === "assistant.invalid");
  const { card: placed } = await place({ ...body, card: { ...card, materials: many.slice(0, most) } }) as PlacedCard;
  assert.equal(placed.materials?.length, most, "exactly one Send's worth is placed");
  await assert.rejects(place({ ...body, card: { ...card, materials: [{ title: "空", text: " \n\t " }] } }), { code: "assistant.invalid", text_key: "workbench.assistant.error.card-selection" });
});

/** The composer's upload with a stub Host. */
function composerUpload(host: (path: string, body: Record<string, unknown>) => unknown) {
  const asked: Array<{ path: string; body: Record<string, unknown> }> = [];
  let ids = 0;
  class FileReader { result = ""; onload = () => {}; onerror = () => {}; error = null;
    readAsDataURL(file: Blob) { void file.arrayBuffer().then(bytes => { this.result = "data:;base64," + Buffer.from(bytes).toString("base64"); this.onload(); }); } }
  const { createAttachments } = assistantModule("attachments", { FileReader, TextDecoder, crypto: { randomUUID: () => `u${++ids}` }, t: { text: pageText("zh") } });
  const readText = (key: string, params?: Record<string, { number?: number }>) => key + (params?.count ? `:${params.count.number}` : "");
  const api = async (path: string, _method: string, body: Record<string, unknown>) => { asked.push({ path, body }); return host(path, body); };
  const client = createAttachments({ readText, api });
  return { asked, upload: { upload: (file: File) => client.upload(file, new AbortController().signal), material: client.material } };
}

test("the composer validates file types and image byte capacity", async () => {
  const limits = CONVERSATION_ATTACHMENT_LIMITS;
  const { upload } = composerUpload((_path, body) => ({ material: { material_id: `image-${String(body.name)}-${Math.random()}`, title: body.name, image: { attachment: {}, media_type: "image/png", byte_length: 4 } } }));
  // Seven pictures and more go with one Send: how many a round takes is the model runtime's to say.
  const pictures: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    const added = await upload.upload(new File([new Uint8Array(4)], `${index}.png`, { type: "image/png" }));
    assert.equal(added.state, "attached", `picture ${index + 1} goes`);
    pictures.push(added.ref!);
  }
  assert.equal(new Set(pictures).size, 8, "every attachment keeps its own reference");
  // Office files old and new and RTF go through the Host attachment reader; the ones no reader takes still guide the user to export.
  assert.equal((await upload.upload(new File([new Uint8Array(4)], "plan.xlsx", { type: "" }))).state, "attached");
  assert.equal((await upload.upload(new File([new Uint8Array(4)], "deck.pptx", { type: "" }))).state, "attached");
  for (const name of ["plan.xls", "deck.ppt", "notes.rtf"]) assert.equal((await upload.upload(new File([new Uint8Array(4)], name, { type: "" }))).state, "attached", name);
  assert.deepEqual(structuredClone(await upload.upload(new File([new Uint8Array(4)], "plan.xlsm", { type: "" }))), { state: "failed", reason: "workbench.assistant-attachments.sheet-save-as-csv-or-pdf" });
  assert.deepEqual(structuredClone(await upload.upload(new File([new Uint8Array(4)], "deck.key", { type: "" }))), { state: "failed", reason: "workbench.assistant-attachments.document-save-as-pdf-or-text" });
  assert.deepEqual(structuredClone(await upload.upload(new File([new Uint8Array(limits.image_bytes + 1)], "big.png", { type: "image/png" }))), { state: "failed", reason: "workbench.assistant-attachments.image-still-over-5-mb" });
  assert.deepEqual(structuredClone(await upload.upload(new File([new Uint8Array(4)], "photo.heic", { type: "" }))), { state: "failed", reason: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" });
  // A picture the system names no type for is known by its name and goes.
  assert.equal((await upload.upload(new File([new Uint8Array(4)], "shot.png", { type: "" }))).state, "attached");
});

test("a file on the composer retains the full filename, Unicode and final paragraph", async () => {
  const { upload } = composerUpload(() => { throw new Error("plain text is read by the composer"); });
  const text = "a".repeat(DEFAULT_ASSISTANT_BUDGETS.materialChars * 4) + "🟢\n\n尾段";
  const name = "题".repeat(202) + ".txt";
  const done = await upload.upload(new File([text], name, { type: "text/plain" }));
  assert.equal(done.state, "attached");
  assert.equal(upload.material(done.ref!)!.text, text);
  assert.equal(upload.material(done.ref!)!.title, name);
});

// 决定 91: a page's unsaved draft goes with a Send whole, however long (the frame no longer drops a long page context either).
test("决定 91 a 100,000-character unsaved draft goes with the Send whole", () => {
  const draft = "草稿正文".repeat(25_000);
  const ctx = { plugin_id: "p", unsaved: true, draft_text: draft, object: { kind: "doc", id: "d1", title: "计划" } };
  const gather: () => Array<{ material_id: string; text?: string }> = assistantMaterials("", ctx).sendMaterials;
  assert.equal(gather().find(item => item.material_id === "draft")?.text, draft);
});

// RAC-1869–1871 (决定 91): what a "put it in" control (data-context-intake) carries goes on whole, however long.
const INTAKE_WORDS: Array<[string, string]> = [
  ["a two-unit character across unit 200", "字".repeat(199) + PAIR + "尾"],
  ["a two-unit character across unit 4000", "字".repeat(3999) + PAIR + "尾"],
  ["only two-unit characters", PAIR.repeat(4000)],
  ["an over-long paste of 50000 characters", "长".repeat(50000)],
  ["half a character as a page could hand it over", "字".repeat(10) + HALF],
];
const INTAKE_FIELDS = ["title", "text"] as const;
const INTAKE_FRAME = buildSync({
  entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/pickers.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Intake", platform: "browser", target: "es2022",
}).outputFiles[0]!.text;
interface IntakeDetail { intake_id: string; id: string; title: string; text: string; receipt?: unknown }
function intakeFrameBridge(receipts?: unknown) {
  const asked: IntakeDetail[] = [], frame = {};
  class FakeEvent { constructor(readonly type: string, readonly init: { detail: IntakeDetail }) {} }
  const context = vm.createContext({ CustomEvent: FakeEvent, document: { activeElement: frame }, navigator: { userActivation: { isActive: true } } });
  vm.runInContext(INTAKE_FRAME, context);
  const pageIntake = vm.runInContext("Intake.pageIntake", context) as (scope: unknown, frame: unknown, root: unknown, consumeGesture?: () => boolean, receipts?: unknown) => (message: unknown) => void;
  const root = { dispatchEvent: (event: FakeEvent) => { asked.push(event.init.detail); return true; } };
  return { asked, post: pageIntake({ visible: true }, frame, root, () => true, receipts) };
}
interface IntakeFocus { object: { title?: string }; targets: Array<{ text: string }> }
interface IntakeRequest { path: string; body: { intake_id?: string; focus: IntakeFocus } }
function intakeContextPage() {
  const requests: IntakeRequest[] = [], timers: Array<() => void> = [], documentListeners: Record<string, Array<(event: unknown) => void>> = {};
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
  const top: Record<string, unknown> = { addEventListener() {}, dispatchEvent: () => true };
  top.parent = top;
  const document = {
    body: element({ append() {}, dataset: { projectId: "project-a" } }), documentElement: element(), activeElement: null, createElement: () => element(),
    querySelector: () => null, getElementById: () => null, dispatchEvent: () => true, querySelectorAll: () => [],
    addEventListener: (type: string, fn: (event: unknown) => void) => { (documentListeners[type] ||= []).push(fn); },
  };
  class PageElement {}
  const plan = { context_id: "ctx-1", primary: ["k"], more: [], candidates: [{ key: "k", title: "放进 Goal", available: true, source: { provider_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" } }] };
  const context = vm.createContext({
    window: top, document, location: { origin: ORIGIN, href: ORIGIN + "/projects/p/" }, innerWidth: 1440, innerHeight: 900,
    matchMedia: () => ({ matches: false }), getSelection: () => null, addEventListener() {}, MutationObserver: class { observe() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    CustomEvent: class { constructor(readonly type: string, readonly init: unknown) {} }, crypto: { randomUUID: () => "id" }, AbortController,
    HTMLIFrameElement: class {}, Element: PageElement, molisPlacement: { card() {} },
    molisWorkRequest: (path: string, options: { body?: unknown } = {}) => {
      requests.push({ path, body: JSON.parse(JSON.stringify(options.body ?? {})) as IntakeRequest["body"] });
      if (path.endsWith("/surfaces")) return Promise.resolve({ surfaces: { [LINGGUANG_PLUGIN_ID]: { plugin_id: LINGGUANG_PLUGIN_ID, kind: "lingguang_spark" } } });
      if (path.endsWith("/create")) return Promise.resolve({ created: true, draft: { summary: "", title: "" } });
      return Promise.resolve(path.endsWith("/candidates") || path.endsWith("/judge") ? { plan, receipt: {} } : {});
    },
  });
  const factory = vm.runInContext(`${pageTextScript("zh")}\n(${CONTEXT_ACTIONS_FACTORY_SCRIPT})`, context) as (host: unknown) => unknown;
  factory({ translate: pageText("zh"), route: (path: string) => path, showToast() {}, paneMessages: vm.runInContext(PANE_MESSAGES_SCRIPT, context) });
  const settle = async () => { for (let round = 0; round < 6; round += 1) { await new Promise(resolve => setImmediate(resolve)); timers.splice(0).forEach(fn => fn()); } };
  const surface = { getAttribute: (name: string) => name === "data-work-surface" ? LINGGUANG_PLUGIN_ID : null };
  const control = Object.setPrototypeOf(element({ closest: (selector: string) => selector === "[data-work-surface]" ? surface : null }), PageElement.prototype);
  return {
    settle, asked: (path: string) => requests.filter(request => request.path === path),
    intake: (detail: Record<string, unknown>) => (documentListeners["molis:context-intake"] ?? []).forEach(fn => fn({ target: control, detail })),
    starters: (object: Record<string, unknown>) => (documentListeners["molis:assistant-starters-request"] ?? []).forEach(fn => fn({ detail: { context: object, request_id: "r1" } })),
  };
}

test("RAC-1869 the frame bridge hands a control's title and text on whole, however long", async t => {
  for (const field of INTAKE_FIELDS) for (const [name, given] of INTAKE_WORDS) await t.test(`${field}: ${name}`, () => {
    const { asked, post } = intakeFrameBridge();
    post({ type: "context-intake", intake_id: "todo", id: "spark-1", title: field === "title" ? given : "标题", text: field === "text" ? given : "正文" });
    assert.equal(asked.length, 1, "one request reaches the surface");
    assert.equal(asked[0]![field], given, `${field}: nothing is lost`);
    assert.equal(asked[0]![field === "title" ? "text" : "title"], field === "title" ? "正文" : "标题", "the other field is untouched");
  });
});

test("RAC-1869 the frame bridge still cuts intake_id at 40 units (an identifier, ASCII only) and sends nothing for an empty title or text", () => {
  const { asked, post } = intakeFrameBridge();
  post({ type: "context-intake", intake_id: "a".repeat(45), id: "spark-1" });
  assert.deepEqual([asked[0]!.intake_id, asked[0]!.id, asked[0]!.title, asked[0]!.text], ["a".repeat(40), "spark-1", "", ""]);
});

test("RAC-1870 the intake handler asks the Host to make it with the title and text whole", async t => {
  for (const field of INTAKE_FIELDS) for (const [name, given] of INTAKE_WORDS) await t.test(`${field}: ${name}`, async () => {
    const ctxPage = intakeContextPage();
    ctxPage.intake({ intake_id: "todo", id: "spark-1", title: field === "title" ? given : "标题", text: field === "text" ? given : "正文" });
    await ctxPage.settle();
    const made = ctxPage.asked("/api/contextual/create");
    assert.equal(made.length, 1, "one request to make it");
    assert.equal(made[0]!.body.intake_id, "todo");
    assert.equal(field === "title" ? made[0]!.body.focus.object.title : made[0]!.body.focus.targets[0]!.text, given, `${field}: nothing is lost`);
  });
});

test("a confirmed intake opens the same target across a reload, without sharing the target or undo with the page", async () => {
  const values = new Map<string, string>(), frames: unknown[] = [], closed: (() => void)[] = [];
  const sessionStorage = { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) };
  const registry = browserModule("plugin-frame/intake-receipts", { sessionStorage });
  const groups = new Map<string, Set<unknown>>();
  const attach = (scope: string) => {
    const peers = groups.get(scope) ?? new Set();
    groups.set(scope, peers);
    const peer = { port: { postMessage: (message: unknown) => frames.push(JSON.parse(JSON.stringify(message))) } };
    peers.add(peer);
    closed.push(() => { peers.delete(peer); if (!peers.size) groups.delete(scope); });
    return registry.intakeReceipts(scope, peer, () => groups.get(scope));
  };
  const target = { kind: "task", id: "target-1" }, opens: string[] = [], errors: unknown[] = [];
  let made = 0, undo: (() => Promise<void>) | undefined, refused = false, state: "ok" | "unavailable" | "missing" = "ok";
  const place = {
    card(_title: string, _detail: unknown, actions: { run: () => Promise<void> }[]) {
      if (actions[1]) undo = actions[1].run;
      return {};
    },
    async describe(subject: { kind: string; id: string; project_id: string }, fresh: boolean) {
      assert.equal(subject.project_id, "p");
      assert.equal(fresh, true);
      if (state !== "ok") return { state, open: null };
      return { state, open: subject.id, title: "New task" };
    },
    openObject(id: string) { opens.push(id); },
  };
  const { createCards } = browserModule("contextual/choices", {
    t: { text: pageText("zh") }, document: { body: { dataset: { projectId: "p" } } }, molisPlacement: place,
  });
  const cards = createCards({
    async create() { made++; return { created: true, subject: target, draft: { title: "New task" }, undo_token: "once" }; },
    async undo(token: string) { assert.equal(token, "once"); if (refused) throw new Error("already edited"); },
  }, { forFocus: () => ({}) }, (error: unknown) => errors.push(error));
  let current = attach("p");
  const press = (id: string) => cards.create({ context_id: id }, { key: "task", intake_id: "task", title: "Create" }, id, current("task", id));
  await press("a");
  assert.deepEqual(errors, []);
  assert.equal(made, 1);
  const sent = { type: "context-receipts", rows: [{ intake: "task", source: "a" }] };
  assert.deepEqual(frames.at(-1), sent);
  closed.pop()!();
  assert.equal(attach("other")("task", "a").previous, undefined);
  current = attach("p");
  assert.deepEqual(frames.at(-1), sent);
  await press("a");
  assert.deepEqual(opens, ["target-1"]);
  state = "unavailable";
  await press("a");
  assert.equal(errors.length, 1);
  assert.equal(made, 1, "an unavailable object cannot turn a read into a create");
  assert.deepEqual(opens, ["target-1"]);
  state = "ok";
  assert.equal(current("task", "a").previous.id, target.id);
  assert.ok(undo);
  const bridge = intakeFrameBridge(current), message = { type: "context-intake", id: "a", intake_id: "task", receipt: "open" };
  bridge.post(message);
  await undo();
  assert.equal(current("task", "a").previous, undefined);
  bridge.post(message);
  assert.equal(bridge.asked.length, 2);
  for (const detail of bridge.asked) {
    await cards.create({ context_id: "a" }, { key: "task", intake_id: "task", title: "Create" }, "a", detail.receipt);
    assert.equal(made, 1, "a view click remains read-only whether the bridge handles it before or after undo");
  }
  await press("a");
  assert.equal(made, 2);
  refused = true;
  await undo();
  await press("a");
  assert.equal(made, 2);
  assert.deepEqual(opens, ["target-1", "target-1"]);

  state = "missing";
  await press("a");
  assert.equal(made, 2, "a missing target resets the next action, it does not create");
  assert.equal(current("task", "a").previous, undefined);
  state = "ok";
  await press("a");
  assert.equal(made, 3, "a fresh create click works after the owner confirms deletion");

  const sibling = attach("p");
  const remove = sibling("task", "b").remember({ kind: "task", id: "old" });
  assert.equal(current("task", "b").previous.id, "old");
  closed.pop()!();
  current("task", "b").remember({ kind: "task", id: "new" });
  remove();
  assert.equal(current("task", "b").previous.id, "new", "a late undo belongs only to the object it undid");
});

test("RAC-1871 the starters ask the Host for the candidates with the whole text of the object in hand", async t => {
  for (const [name, given] of INTAKE_WORDS) await t.test(name, async () => {
    const ctxPage = intakeContextPage();
    ctxPage.starters({ plugin_id: LINGGUANG_PLUGIN_ID, object: { kind: "lingguang_spark", id: "spark-1", title: "标题" }, draft_text: given });
    await ctxPage.settle();
    const asked = ctxPage.asked("/api/contextual/candidates");
    assert.equal(asked.length, 1, "one request for the candidates");
    assert.equal(asked[0]!.body.focus.targets[0]!.text, given, "nothing is lost");
  });
});
