import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPOSER_DRAFT_PREFIX, composerDeliveries, composerDraft, composerDraftKey, composerGenerations, parseComposerDraftKey,
  pickComposerDelivery, renderComposerDeliveryMenu, staleComposerDrafts, type ComposerStorage,
} from "@molis-ai/molis-work-design-system";
import { composerKey, composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ComposerReference } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { putReferences, takeOff, type EditorSnapshot, type Item, type Kept } from "../packages/design-system/dist/browser/composer-state.js";
import { COMPOSER_AI_LABELS } from "./fixtures/composer-labels.js";

// The unified input's rules (specs/unified-input-voice/implementation-plan.md §3.1–3.5, slice K2): the page program
// (`browser/composer.ts`) calls these, so each rule is checked once here and in the browser case only as it shows.

const key = (over: Partial<KeyboardEvent> = {}) => ({ key: "Enter", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 13, ...over });

test("UIC-05 UIV-01 POLISH-52: Enter sends, Shift+Enter writes a line (UIV §10.5); ⌘/Ctrl+Enter still sends, ⌘/Ctrl+Shift+Enter is for the next turn; interrupting has no key", () => {
  assert.equal(composerKey(key()), "send", "Enter sends (UIV §10.5, user 2026-11-16)");
  assert.equal(composerKey(key({ isComposing: true })), null, "an Enter that ends an input method's composition does not send");
  assert.equal(composerKey(key({ keyCode: 229 })), null, "nor WebKit's, which says so by keyCode 229");
  assert.equal(composerKey(key({ altKey: true })), null);
  assert.equal(composerKey(key({ metaKey: true })), "send");
  assert.equal(composerKey(key({ ctrlKey: true })), "send");
  assert.equal(composerKey(key({ metaKey: true, shiftKey: true })), "after-run");
  assert.equal(composerKey(key({ ctrlKey: true, shiftKey: true })), "after-run");
  assert.equal(composerKey(key({ metaKey: true, altKey: true })), null, "no key chord interrupts");
  assert.equal(composerKey(key({ key: "Escape" })), null, "Esc is only the open menu's");
  assert.equal(composerKey(key({ key: "Tab" })), null);
  assert.equal(composerKey(key({ shiftKey: true })), null, "Shift+Enter is the browser's own new line");
  // A decision's reason (`submitKeys: false`): the send keys only write.
  assert.equal(composerKey(key(), false), null);
  assert.equal(composerKey(key({ metaKey: true }), false), null);
  assert.equal(composerKey(key({ metaKey: true, shiftKey: true }), false), null);
});

test("UIC-05 UIV-02: nothing is sent while an input method composes, by isComposing or keyCode 229", () => {
  assert.equal(composing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(composing({ isComposing: false, keyCode: 229 }), true, "WebKit's Enter that ends a composition");
  assert.equal(composing({ isComposing: false, keyCode: 13 }), false);
  assert.equal(composerKey(key({ metaKey: true, isComposing: true })), null);
  assert.equal(composerKey(key({ metaKey: true, keyCode: 229 })), null);
});

test("UIC-08 RC-03: a delivery the target does not take is shown with its reason and never sent as another", () => {
  const unsupported = COMPOSER_AI_LABELS.unsupported;
  // Nothing runs: a send starts the turn, no supplement and never an interrupt; the target may still take 下一轮再做 (idle queue,
  // 2026-11-09 audit fix), and without its word there is nothing to queue behind.
  const idle = composerDeliveries(false, { "next-boundary": { available: true }, interrupt: { available: true }, "after-run": { available: true } }, unsupported);
  assert.deepEqual(idle.interrupt, { available: false, reason: unsupported });
  assert.equal(idle["after-run"].available, true, "a work that has run takes the queue while idle");
  assert.deepEqual(pickComposerDelivery("after-run", idle), { mode: "after-run" });
  const idleUnsaid = composerDeliveries(false, undefined, unsupported);
  assert.deepEqual([idleUnsaid["next-boundary"].available, idleUnsaid.interrupt.available, idleUnsaid["after-run"].available], [true, false, false], "no word, no queue");
  assert.deepEqual(pickComposerDelivery("interrupt", idleUnsaid), { refused: unsupported });
  // Running without the target's word: only the default supplement.
  const plain = composerDeliveries(true, undefined, unsupported);
  assert.deepEqual([plain["next-boundary"].available, plain.interrupt.available, plain["after-run"].available], [true, false, false]);
  // The target's own reasons stay its own.
  const offered = composerDeliveries(true, { "next-boundary": { available: true }, interrupt: { available: false, reason: "它一次只做完一整轮" }, "after-run": { available: true } }, unsupported);
  assert.deepEqual(pickComposerDelivery("interrupt", offered), { refused: "它一次只做完一整轮" }, "refused, not downgraded to a supplement");
  assert.deepEqual(pickComposerDelivery("after-run", offered), { mode: "after-run" });
  // The menu shows the refused item, not choosable, with the reason as its description line.
  const menu = renderComposerDeliveryMenu("c1", COMPOSER_AI_LABELS, offered, false);
  assert.match(menu, /aria-labelledby="c1-delivery-interrupt-label" aria-describedby="c1-delivery-interrupt-desc" disabled data-composer-delivery="interrupt">.*它一次只做完一整轮/s);
  assert.match(menu, /c1-delivery-next-boundary-label">补充<\/span>.*?mw-menu__shortcut">↵</s, "a supplement is the plain Enter (user 2026-12-03)");
  assert.match(menu, /c1-delivery-after-run-label">下一轮再做<\/span>.*?Ctrl\+Shift\+↵/s, "Ctrl off a Mac");
  assert.doesNotMatch(menu.slice(menu.indexOf("delivery-interrupt"), menu.indexOf("delivery-after-run")), /mw-menu__shortcut/, "interrupting has no key");
});

test("UIC-07: a result from a generation that is no longer the latest, or was let go, is dropped", async () => {
  const generations = composerGenerations(), applied: string[] = [];
  let release!: (value: string) => void;
  const slow = generations.latest((signal) => new Promise<string>((resolve) => { release = resolve; signal.addEventListener("abort", () => resolve("aborted")); }), (value) => applied.push(value));
  const first = release;
  await generations.latest(async () => "second", (value) => applied.push(value));
  first("first, late");
  await slow;
  assert.deepEqual(applied, ["second"], "the earlier query's late answer never reaches the box");
  const signal = generations.next();
  generations.end();
  assert.equal(signal.aborted, true, "letting go aborts what is under way");
  await generations.latest(async () => "after", (value) => applied.push(value));
  assert.deepEqual(applied, ["second", "after"]);
});

test("UIC-10: draft keys name project, installation, entry and conversation; a deleted project or removed plugin leaves none", () => {
  const place = { project: "p:1", install: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c", entry: "session", conversation: "a/b:c" };
  const key = composerDraftKey(place);
  assert.equal(key, COMPOSER_DRAFT_PREFIX + "p%3A1:3fa81c26-b3c3-4aa7-acca-772ed57b1d6c:session:a%2Fb%3Ac", "a `:` inside a part cannot shift the rest");
  assert.deepEqual(parseComposerDraftKey(key), place);
  assert.equal(composerDraftKey({ ...place, project: "" }).split(":")[1], "home", "outside a project the project part is home");
  assert.equal(parseComposerDraftKey("mw.composer.draft:a:b:c"), null);
  assert.equal(parseComposerDraftKey("other:a:b:c:d"), null);
  const keys = [key, composerDraftKey({ ...place, install: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }), composerDraftKey({ ...place, project: "p2" }), "mw.other:p:1", "unrelated"];
  assert.deepEqual(staleComposerDrafts(keys, { project: "p:1", install: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" }), [key], "a removed plugin: its drafts in that project only");
  assert.deepEqual(staleComposerDrafts(keys, { project: "p:1" }), keys.slice(0, 2), "a deleted project: every draft in it, nothing else");
});

test("UIC-11: a storage that refuses reads or writes says so and never throws; the text stays the page's", () => {
  const values = new Map<string, string>();
  const working: ComposerStorage = { getItem: (name) => values.get(name) ?? null, setItem: (name, value) => { values.set(name, value); }, removeItem: (name) => { values.delete(name); } };
  const draft = composerDraft(() => working, "k");
  assert.equal(draft.read(), null);
  assert.equal(draft.write("写到一半", "2026-11-08T03:00:00.000Z"), true);
  assert.deepEqual(draft.read(), { text: "写到一半", at: "2026-11-08T03:00:00.000Z" });
  assert.equal(draft.write("  "), true);
  assert.equal(values.has("k"), false, "an empty draft is removed, not kept");
  values.set("k", "not a draft");
  assert.equal(draft.read(), null, "a value not of the composer's shape is no draft");
  const full: ComposerStorage = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => { throw new Error("SecurityError"); } };
  const refused = composerDraft(() => full, "k");
  assert.equal(refused.read(), false);
  assert.equal(refused.write("字还在"), false);
  assert.equal(composerDraft(() => { throw new Error("localStorage disabled"); }, "k").write("x"), false, "even reaching storage may throw");
});

test("ARF-6 the Workbench sweeps past 500 live drafts, including framed drafts", async () => {
  const { runInNewContext } = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const bundle = readFileSync(new URL("../packages/design-system/dist/composer-sweep-client.js", import.meta.url), "utf8");
  const keys = Array.from({ length: 500 }, (_, i) => composerDraftKey({ project: "kept", install: "todo", entry: "main", conversation: String(i) }));
  const gone = `molis-plugin-page:h:${builtinPluginUuid("todo")}:gone:` + composerDraftKey({ project: "gone", install: "todo", entry: "main", conversation: "last" });
  keys.push(gone);
  const calls: number[] = [], removed: string[] = [], page = {};
  const swept = Promise.withResolvers<void>();
  runInNewContext(bundle, { self: page, top: page, document: { readyState: "complete", addEventListener() {} },
    localStorage: { length: keys.length + 1, key: (i: number) => keys[i] ?? null, removeItem(key: string) { removed.push(key); swept.resolve(); } },
    molisWorkRequest: async (_url: string, { body }: { body: { keys: string[] } }) => {
      calls.push(body.keys.length); return { remove: body.keys.slice(0, 500).filter(key => key === gone) };
    } });
  await swept.promise;
  assert.deepEqual(calls, [500, 1]);
  assert.deepEqual(removed, [gone]);
});

test("SLIM-17 A-12 framed srcdoc composers preserve offersSources parity and delegate to parentPicker", async () => {
  const { runInNewContext } = await import("node:vm");
  const { fileURLToPath } = await import("node:url");
  const { buildSync } = await import("esbuild");
  const script = buildSync({
    entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/composer-state.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "ComposerState",
  }).outputFiles[0]!.text;
  const pickerCalls: Array<{ mode: string; layer: string }> = [];
  const framedWindow: Record<string, unknown> = {
    top: {}, navigator: { platform: "MacIntel" },
    document: { documentElement: { lang: "en" }, body: { dataset: { routePrefix: "/projects/p1" } } },
    molisComposerSourcePicker: async (req: { mode: string; layer: string }) => { pickerCalls.push(req); return null; },
    Object, Array, String, Number, Boolean, Promise, Map, Set, URL,
  };
  framedWindow.self = framedWindow;
  framedWindow.globalThis = framedWindow;
  assert.notEqual(framedWindow.self, framedWindow.top, "simulated srcdoc iframe has self !== top");
  const state = runInNewContext(script + "; ComposerState", framedWindow) as {
    composerBasics(options: { kind: "ai" | "plain"; labels: unknown; sources?: boolean }): { offersSources: boolean };
    parentPicker(): ((req: { mode: "sources" | "mention"; layer: "ai" | "plain" }) => Promise<unknown>) | undefined;
    framed?: unknown;
  };
  assert.equal(state.framed, undefined, "dead self !== top framed flag is removed");
  assert.equal(state.composerBasics({ kind: "ai", labels: COMPOSER_AI_LABELS }).offersSources, true, "framed AI composer offers sources by default");
  assert.equal(state.composerBasics({ kind: "plain", labels: COMPOSER_AI_LABELS, sources: true }).offersSources, true, "framed plain composer with sources: true offers sources");
  assert.equal(state.composerBasics({ kind: "plain", labels: COMPOSER_AI_LABELS }).offersSources, false, "plain composer without sources opt-in still omits sources");
  assert.equal(state.composerBasics({ kind: "ai", labels: COMPOSER_AI_LABELS, sources: false }).offersSources, false, "explicit sources: false is respected");
  await state.parentPicker()?.({ mode: "sources", layer: "ai" });
  assert.deepEqual(pickerCalls, [{ mode: "sources", layer: "ai" }]);
});

// `ComposerHandle.put` (119-5): what comes onto the strip from elsewhere in the workbench, and the way back.
const putReference = (id: string, over: Partial<ComposerReference> = {}): ComposerReference => ({
  kind: "material", title: "资料 " + id,
  ref: { subject: { kind: "pages_document", id }, pin: { mode: "current", read_revision: "3" } },
  source: { capability_id: "knowledge.read", provider_id: "system.knowledge" }, ...over,
});
const putDraft = (items: Item[] = []) => {
  let painted = 0;
  const state = { delivery: "next-boundary", heldDrafts: [], items, phase: "", failure: "", check: null, requestId: "kept", revision: 0, current: { paint: () => { painted++; } } } as unknown as Kept;
  return { state, painted: () => painted, titles: () => state.items.map(item => item.title) };
};

test("a put adds what is not there yet, and its undo takes back that and nothing else", () => {
  const typed: Item = { key: "own", title: "合同.pdf", state: "attached", material: { kind: "attachment", ref: "up-1", title: "合同.pdf" } };
  const { state, painted, titles } = putDraft([typed]);
  putReferences(state, [putReference("a")]);
  const put = putReferences(state, [putReference("a"), putReference("b", { from: "选中的内容" }), putReference("b"),
    putReference("a", { ref: { ...putReference("a").ref, range: { line: 4, length: 2 } } })]);
  assert.equal(put.added, 2, "the one already there and the second of the same are not counted; other lines of it are another thing");
  assert.deepEqual(titles(), ["合同.pdf", "资料 a", "资料 b", "资料 a"]);
  assert.deepEqual([state.items[2]!.from, "from" in state.items[2]!.material!], ["选中的内容", false], "where it came from is shown, never sent");
  assert.equal(state.requestId, "", "the message is no longer the one that failed before");
  assert.equal(painted(), 2);
  state.items = [...state.items, { ...typed, key: "later", title: "后来加的" }];
  put.undo();
  assert.deepEqual(titles(), ["合同.pdf", "资料 a", "后来加的"]);
  const drawn = painted();
  put.undo();
  assert.equal(painted(), drawn, "there is nothing left to take back");
});

test("a page that cannot take it says why, and nothing changes", () => {
  const { state, painted } = putDraft();
  const put = putReferences(state, [putReference("a")], "正在读取会话");
  put.undo();
  assert.deepEqual([put.added, put.refused, state.items, state.requestId, painted()], [0, "正在读取会话", [], "kept", 0]);
});

test("a draft the box has turned away from takes it all the same", () => {
  const { state } = putDraft();
  state.current = undefined;
  assert.equal(putReferences(state, [putReference("a")]).added, 1);
  assert.equal(state.items.length, 1);
});

test("nothing is taken out of a message on its way; it can be again once that one comes back unsent", () => {
  const { state, titles } = putDraft(), put = putReferences(state, [putReference("a")]);
  state.submitted = { items: state.items.slice() } as Kept["submitted"];
  put.undo();
  assert.deepEqual(titles(), ["资料 a"]);
  state.submitted = undefined;
  put.undo();
  assert.deepEqual(titles(), []);

  const again = putReferences(state, [putReference("b")]), held = { text: "没送到的那条", items: state.items } as EditorSnapshot;
  state.items = []; state.heldDrafts = [held];
  again.undo();
  assert.deepEqual(held.items, []);
});

test("files are taken off the draft they were given to, also while the box is another's and after that message came back unsent", () => {
  const released: string[] = [], file = new File(["png"], "平面图.png", { type: "image/png", lastModified: 1 });
  const row = (key: string, given = file): Item => ({ key, title: given.name, state: "attached", file: given, release: () => { released.push(key); }, material: { kind: "attachment", ref: key, title: given.name } });
  const { state, painted, titles } = putDraft([row("a"), row("own", new File(["x"], "合同.pdf"))]);
  state.submitted = { items: state.items.slice() } as Kept["submitted"];
  takeOff(state, [file]);
  assert.deepEqual([titles(), released, painted()], [["平面图.png", "合同.pdf"], [], 0]);
  state.submitted = undefined; state.current = undefined;
  takeOff(state, [file]);
  assert.deepEqual([titles(), released, state.requestId], [["合同.pdf"], ["a"], ""]);

  const held = { text: "没送到的那条", items: [row("b"), row("again", new File(["png"], "平面图.png", { type: "image/png", lastModified: 1 }))] } as unknown as EditorSnapshot;
  state.heldDrafts = [held];
  takeOff(state, [file]);
  assert.deepEqual([held.items.map(item => item.key), released], [["again"], ["a", "b"]], "the one that was given, not another reading of it");
});
