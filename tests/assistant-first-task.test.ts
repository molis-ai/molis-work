import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { pageText, pluginIdOf } from "./fixtures/page-text.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

const oldWords = "A  previous draft\n原文", task = "Start  here\n首条消息";
const noop = () => {};

function mounted(existing = "", team = false, readText: (key: string) => string = String) {
  const lifetime = new AbortController(), gate = Promise.withResolvers<void>();
  const session = { signal: lifetime.signal, curId: null as string | null, works: [], project: { id: "p" } };
  const input = Object.assign(new EventTarget(), { value: "", setAttribute: noop, getAttribute: () => null, focus: () => { focused++; } });
  const compose = Object.assign(new EventTarget(), { dataset: {}, toggleAttribute: noop, removeAttribute: noop });
  const saved = new Map<string, string | null>();
  if (existing) saved.set("project", JSON.stringify([{ id: "prev", tab: "tab", from: "own", text: existing, draft: true }]));
  const restored: string[] = [], notices: string[] = [], sent: string[] = [];
  let focused = 0, loading = 0, changed = false, recovered = false;
  const globals = {
    crypto, Event, CustomEvent, queueMicrotask, clearTimeout, document: Object.assign(new EventTarget(), { documentElement: { dataset: {} }, querySelectorAll: () => [] }), navigator: { platform: "Mac" },
    window: { setTimeout, molisComposer: () => ({ setRunning: noop, refresh: noop, files: () => [], materials: () => [], destroy: () => { input.value = ""; } }) },
  };
  const host = { teamComposerDrafts: team, route: String, showToast: (text: string) => notices.push(text) };
  const newDraftKey = () => "project";
  const drafts = assistantModule("drafts", globals).createDrafts({
    session, host, input, newDraftKey, workAddress: String, getDraft: () => composer.getDraft(),
    windows: { id: "own", tab: "tab", others: async () => { loading++; if (!recovered) await gate.promise; return new Set(); } },
    store: { get: (key: string) => saved.get(key) ?? null, set: (key: string, value: string | null) => saved.set(key, value) },
    api: async (_path: string, _method: string, body: { key: string; value?: string | null; expected?: string | null }) => {
      const before = saved.get(body.key) ?? null;
      if (!("expected" in body)) return { value: before };
      if (body.expected !== before) return { swapped: false, value: before };
      saved.set(body.key, body.value ?? null);
      return { swapped: true, value: body.value ?? null };
    },
  });
  const { createStarters, createCatalog } = assistantModule("catalog", globals);
  const tray = { removed: new Set() }, materials = { pageCtx: () => ({ plugin_id: pluginIdOf("pages") }) };
  const starters = createStarters({ signal: lifetime.signal, input, readText, tray, materials, heading: { paintEmpty: noop },
    addQuestion: (words: string) => void composer.offer(words, "append") });
  const composer = assistantModule("composer", globals).createComposer({
    session, input, host, newDraftKey, drafts, compose, island: compose, starters,
    editorState: {}, readText: String, getWork: () => null,
    closeSendTo: noop, paintAim: noop, paintItemPill: noop, heading: { drawHead: noop, eventOf: () => null },
    targeting: { nextScope: "project" }, choices: { selectedPartition: () => "p" }, permissions: { needsPermission: () => false },
    materials: { bindDraft: noop, pageToAdd: () => null }, sender: { previousReceipt: noop, post: (text: string) => sent.push(text) },
  });
  composer.syncComposer();
  const pending: Promise<unknown>[] = [];
  input.addEventListener("input", () => { changed = true; if (!session.curId) pending.push(composer.getDraft().write(input.value)); });
  const load = async () => {
    const draft = composer.getDraft(), text = await draft.read();
    if (draft !== composer.getDraft() || lifetime.signal.aborted || changed || input.value || !text) return;
    input.value = text; restored.push(text);
  };
  return {
    input, notices, restored, saved, sent, load, gate,
    question() {
      const doc = globals.document;
      doc.addEventListener("molis:assistant-starters-request", event => {
        const { request_id } = (event as CustomEvent).detail;
        doc.dispatchEvent(new CustomEvent("molis:assistant-starters", { detail: { request_id, items: [] } }));
      }, { once: true });
      doc.addEventListener("molis:assistant-starter-choose", () => sent.push("ran"));
      createCatalog({ choices: { selectedPartition: () => "p" }, compose, session, input, tray, materials, starters, readText }).commands()[0].run();
    },
    move() { session.project = { id: "other" }; }, recover() { recovered = true; },
    offer: () => composer.offer(task, "if-empty") as Promise<boolean>, edit: (words: string) => starters.setWords(words),
    reset(returnToFirst = false) { session.curId = "other"; composer.syncComposer(); if (returnToFirst) { session.curId = null; composer.syncComposer(); } },
    stop: () => lifetime.abort(), focused: () => focused, loading: () => loading,
    async settle() { await setImmediate(); await Promise.all(pending); },
  };
}

for (const team of [false, true]) for (const first of ["mount", "offer"]) {
  test("first task: keep the previous draft when " + first + " reads first in " + (team ? "a team" : "a local space"), async () => {
    const p = mounted(oldWords, team);
    const firstRead = first === "mount" ? p.load() : p.offer();
    await setImmediate();
    const other = first === "mount" ? p.offer() : p.load();
    await setImmediate();
    p.gate.resolve();
    const replies = await Promise.all([firstRead, other]);
    assert.ok(replies.includes(true));
    await p.settle();
    assert.deepEqual(p.restored, [oldWords]);
    assert.equal(p.input.value, oldWords);
    assert.equal(p.loading(), 1);
    assert.deepEqual(JSON.parse(p.saved.get("project")!).map((row: { text: string }) => row.text), [oldWords]);
    assert.deepEqual(p.sent, []);
  });
}

test("first task: an empty box receives the exact words once and leaves sending to the person", async () => {
  const p = mounted();
  const pending = p.offer();
  p.gate.resolve();
  assert.equal(await pending, true);
  await p.settle();
  assert.equal(p.input.value, task);
  assert.equal(JSON.parse(p.saved.get("project")!)[0].text, task);
  assert.deepEqual(p.sent, []);
});

for (const action of ["write", "clear", "switch", "return", "move", "close", "failed"]) {
  test("first task: " + action + " while waiting for the original box", async () => {
    const p = mounted();
    const pending = p.offer();
    assert.equal(p.focused(), 1, "focus goes to the original box immediately");
    await setImmediate();
    if (action === "write" || action === "clear") p.edit(oldWords);
    if (action === "clear") p.edit("");
    if (action === "switch" || action === "return") p.reset(action === "return");
    if (action === "move") p.move();
    if (action === "close") p.stop();
    if (action === "failed") p.gate.reject(new Error("offline")); else p.gate.resolve();
    assert.equal(await pending, action === "write" || action === "clear");
    await p.settle();
    assert.equal(p.input.value, action === "write" ? oldWords : "");
    assert.equal(p.focused(), 1, "the late read must not move focus again");
    if (action === "failed") assert.deepEqual(p.notices, ["workbench.assistant-send.draft-unread"]);
    assert.deepEqual(p.sent, []);
  });
}

test("first task: a failed read remains retryable and cannot replace an older draft", async () => {
  const p = mounted(oldWords);
  const first = p.offer();
  p.gate.reject(new Error("offline"));
  assert.equal(await first, false);
  assert.equal(p.input.value, "");
  p.recover();
  const [, accepted] = await Promise.all([p.load(), p.offer()]);
  assert.equal(accepted, true); assert.equal(p.input.value, oldWords);
  assert.deepEqual(p.sent, []);
});

test("choosing a question appends it once to the current draft and never sends it", async () => {
  const words = "A  👋\n B";
  for (const language of ["zh", "en", "ja"] as const) {
    const read = pageText(language), prompt = read("workbench.assistant-composer.summarize-key-points-page");
    for (const when of ["present", "restoring", "switched", "failed", "typed", "empty"]) {
      const p = mounted(when === "empty" ? "" : words, false, read), edits: string[] = [];
      p.input.addEventListener("input", () => edits.push(p.input.value));
      if (when === "present") p.input.value = words;
      p.question();
      if (when === "present") assert.equal(p.input.value, words + "\n" + prompt);
      else assert.equal(p.input.value, "");
      if (when === "switched") p.reset();
      if (when === "typed") p.input.value = words + "!";
      if (when === "failed") p.gate.reject(new Error("offline")); else p.gate.resolve();
      await p.settle();
      const expected = when === "empty" ? prompt : when === "switched" || when === "failed" ? "" : words + (when === "typed" ? "!" : "") + "\n" + prompt;
      assert.equal(p.input.value, expected, when);
      assert.deepEqual(edits, expected ? [expected] : []);
      assert.deepEqual(p.notices, when === "failed" ? ["workbench.assistant-send.draft-unread"] : []);
      assert.deepEqual(p.sent, []);
      p.stop();
    }
  }
});
