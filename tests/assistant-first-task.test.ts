import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

const oldWords = "A  previous draft\n原文", task = "Start  here\n首条消息";
const noop = () => {};

function mounted(existing = "", team = false) {
  const lifetime = new AbortController(), gate = Promise.withResolvers<void>();
  const session = { signal: lifetime.signal, curId: null as string | null, works: [], project: { id: "p" } };
  const input = Object.assign(new EventTarget(), { value: "", setAttribute: noop, getAttribute: () => null, focus: () => { focused++; } });
  const compose = Object.assign(new EventTarget(), { dataset: {}, toggleAttribute: noop, removeAttribute: noop });
  const saved = new Map<string, string | null>();
  if (existing) saved.set("project", JSON.stringify([{ id: "prev", tab: "tab", from: "own", text: existing, draft: true }]));
  const restored: string[] = [], notices: string[] = [], sent: string[] = [];
  let focused = 0, loading = 0, changed = false, recovered = false;
  const globals = {
    crypto, Event, clearTimeout, document: new EventTarget(), navigator: { platform: "Mac" },
    window: { molisComposer: () => ({ setRunning: noop, refresh: noop, files: () => [], materials: () => [], destroy: () => { input.value = ""; } }) },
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
  const starters = assistantModule("catalog", globals).createStarters({ signal: lifetime.signal, input });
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
    move() { session.project = { id: "other" }; }, recover() { recovered = true; },
    offer: () => composer.offer(task) as Promise<boolean>, edit: (words: string) => starters.setWords(words),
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
    if (action === "close" || action === "switch" || action === "return" || action === "move") assert.equal(p.focused(), 0);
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
