import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantMemoryCandidate } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryBoard, MemoryItem, MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { changeMemoryPrefsByPage } from "./fixtures/memory-prefs.js";
import { pageText } from "./fixtures/page-text.js";
import { openTestHome } from "./fixtures/test-home.js";

const original = "周一开会", suggestion = "周二开会，\n通知  志愿者", later = "周三开会";
async function fixture(t: TestContext) {
  const { host, web, createProject } = await openTestHome(t), { project_id } = await createProject("河岸放映会");
  const first = (await web.post<MemoryWriteResult>("/api/memory/items", { text: original, kind: "convention", spaces: [project_id] })).memory!;
  const author = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "assistant" as const, current_scene: "assistant" as const, work: { work_id: "one", title: "写通知" } };
  const propose = (text: string, supersedes?: string, character_id?: string) => memoryHostFor(host)!.service.propose(author,
    { text, kind: "convention", basis: "inferred", why: "提过两次", from: "work", supersedes, character_id });
  const proposed = await propose(suggestion, first.memory_id), other = await propose("入口靠右");
  const board = () => web.get<MemoryBoard>("/api/memory/board");
  const edit = (text: string) => web.post("/api/memory/change", { action: "update", memory_id: first.memory_id, expected_version: first.version, text });
  return { web, project_id, board, first, edit, propose, proposed, other };
}

test("the memory page confirms only the original the person saw, including while the board is newer than the button", async t => {
  const f = await fixture(t), { candidate_id, version } = f.proposed, path = "/api/memory/candidates/" + candidate_id + "/accept";
  const sent: Array<{ expected_target_version: number; operation_id: string }> = [];
  const request = (url: string, init?: { body: typeof sent[number] }) => {
    if (!init) return f.web.get(url);
    assert.equal(url, path);
    sent.push(init.body);
    return f.web.post(url, init.body);
  };
  const realm = { crypto, CustomEvent, document: new EventTarget(), window: {}, t: { text: pageText("zh") }, molisWorkRequest: request };
  const { store, settle } = browserModule("memory/store", realm) as typeof import("../apps/workbench/src/browser/memory/store.js");
  const { askHtml } = browserModule("memory/asks", realm) as typeof import("../apps/workbench/src/browser/memory/asks.js");
  await store.load();
  for (const words of [later, "周四开会"]) {
    const row = store.board!.rows[0]!;
    const seen = { memoryVersion: String(version), memoryTargetVersion: String(row.version) };
    await f.edit(words);
    if (words === later) await store.load();
    await settle(candidate_id, true, seen);
    assert.equal((await f.board()).rows[0]!.text, words);
    const board = store.board!;
    assert.deepEqual(board.waiting!.map(one => one.candidate_id), [candidate_id, f.other.candidate_id]);
    assert.ok(askHtml(board, board.waiting!).includes(realm.t.text("workbench.memory-page.ask-replace", { old: words, text: suggestion })));
  }
  for (const missing of [{ expected_version: version }, { expected_target_version: 3 }])
    await assert.rejects(f.web.post(path, missing), { code: "memory.conflict", status: 409 });
  await settle(candidate_id, true, { memoryVersion: String(version), memoryTargetVersion: String(store.board!.rows[0]!.version) });
  assert.deepEqual(sent.map(item => item.expected_target_version), [1, 2, 3]);
  assert.equal(new Set(sent.map(item => item.operation_id)).size, 3);
  await f.web.post(path, sent[2]);
  await assert.rejects(f.web.post(path, { ...sent[2], expected_target_version: 4 }), { code: "memory.conflict" });
  assert.deepEqual((await f.board()).rows.map(row => [row.memory_id, row.text, row.version]), [[f.first.memory_id, suggestion, 4]]);
  assert.deepEqual(store.board!.waiting!.map(one => one.candidate_id), [f.other.candidate_id]);
});

test("only the changed suggestion asks again in the Assistant; a saved correction stays disabled and retries only refresh", async t => {
  const f = await fixture(t), readText = pageText("zh");
  const alternative = await f.propose("周四开会", f.first.memory_id);
  const pending = async () => (await f.web.get<{ candidates: AssistantMemoryCandidate[] }>("/api/assistant/memory-candidates")).candidates;
  const view = { memory_candidates: await pending() }, proposed = view.memory_candidates.find(one => one.candidate_id === f.proposed.candidate_id)!;
  assert.equal(proposed.supersedes, f.first.memory_id);
  assert.ok(!JSON.stringify(view).includes(original));

  const base = "/projects/" + f.project_id + "/api/", decisions: number[] = [];
  let reads = 0;
  const request = Object.assign(async (url: string) => {
    reads++;
    assert.equal(url, base + "memory/items/" + f.first.memory_id);
    return f.web.get(url);
  }, { text: (error: Error) => error.message });
  const { createSidePath } = browserModule("assistant/render", { t: { text: readText }, window: {}, molisWorkRequest: request });
  type Card = { title: string; actions?: { run(): Promise<void> }[] };
  let ready = Promise.withResolvers<void>();
  let missRefresh = false;
  let cards: Card[] = [];
  const kit = {
    sideAct: (_label: string, _name: string, run: () => Promise<void>) => ({ run }),
    card: (input: Card) => ({
      ...input, dataset: {}, querySelector: () => null, querySelectorAll: () => input.actions,
      get isConnected(): boolean { return cards.includes(this); },
      replaceWith(next: Card) { cards[cards.indexOf(this)] = next; if (cards.every(one => one.actions)) ready.resolve(); },
    }),
    keepFocus: (_node: unknown, paint: () => void) => paint(), stack: (items: Card[]) => items,
    paintBlock: (_node: unknown, _label: string, _icon: string, items: Card[]) => { cards = items; },
  };
  const session = { curId: "one", signal: new AbortController().signal, project: { id: "away" }, view };
  const work = { work_id: session.curId, scope: { project_id: f.project_id } };
  const panel = createSidePath({ readText, kit, session, host: {}, blocks: { attention: { dataset: {}, querySelectorAll: () => [] } },
    api: (_path: string, _method: string, body: { expected_target_version: number }, route: string) => {
      assert.equal(route, base + "assistant/memory-candidates/" + proposed.candidate_id + "/accept");
      decisions.push(body.expected_target_version);
      return f.web.post(route, body);
    },
    reload: async () => {
      if (missRefresh) { missRefresh = false; return; }
      view.memory_candidates = await pending();
      panel.renderAttention(work);
    },
  });
  panel.renderAttention(work);
  await ready.promise;
  assert.equal(reads, 1);
  const at = view.memory_candidates.indexOf(proposed), others = () => cards.filter((_, index) => index !== at);
  const unchanged = others();
  assert.ok(unchanged.some(card => card.title === readText("workbench.memory-page.ask-replace", { old: original, text: alternative.text })));
  const accept = (old: string) => {
    assert.equal(cards[at]!.title, readText("workbench.memory-page.ask-replace", { old, text: suggestion }));
    return cards[at]!.actions![0]!.run();
  };
  await f.edit(later);
  await f.web.post("/api/memory/change", { action: "disable", memory_id: f.first.memory_id });
  await assert.rejects(accept(original), { code: "memory.conflict" });
  assert.equal((await f.board()).rows[0]!.text, later);
  assert.equal(reads, 2);
  others().forEach((card, index) => assert.equal(card, unchanged[index]));
  missRefresh = true;
  await accept(later);
  const saved = (await f.board()).rows[0]!;
  assert.deepEqual([saved.text, saved.state], [suggestion, "disabled"]);
  assert.equal(cards[at]!.actions!.length, 1);
  ready = Promise.withResolvers<void>();
  await cards[at]!.actions![0]!.run();
  await ready.promise;
  assert.ok(cards.some(card => card.title === readText("workbench.memory-page.ask-replace", { old: suggestion, text: alternative.text })));
  assert.deepEqual(decisions, [1, 3]);
  assert.deepEqual(view.memory_candidates.map(one => one.candidate_id), [f.other.candidate_id, alternative.candidate_id]);
});

test("accepting just the words keeps the current limits, including a role and expiry the person removed", async t => {
  const f = await fixture(t), { memory_id, spaces } = f.first, writer = { id: "writer", title: "文案" };
  const expires = new Date(Date.now() + 7 * 86_400_000).toISOString(), applies = { task: "写通知", plugin_ids: ["pages"] };
  const saved = [];
  for (const expires_at of [expires, null]) {
    const proposal = expires_at ? f.proposed : await f.propose("周五开会", memory_id, writer.id);
    await f.web.post("/api/memory/change", { action: "spaces", memory_id, spaces, character: expires_at ? writer : null });
    await f.web.post("/api/memory/change", { action: "update", memory_id, text: later, expires_at, applies });
    const before = (await f.board()).rows[0]!;
    assert.deepEqual([before.expires_at, before.character], [expires_at, expires_at ? writer : null]);
    await f.web.post("/api/memory/candidates/" + proposal.candidate_id + "/accept",
      { expected_version: proposal.version, expected_target_version: before.version });
    const { item } = await f.web.get<{ item: MemoryItem }>("/api/memory/items/" + memory_id);
    saved.push([item.text, item.expires_at, item.character_id, item.applies, item.spaces]);
  }
  assert.deepEqual(saved, [[suggestion, expires, writer.id, applies, spaces], ["周五开会", null, null, applies, spaces]]);
});

test("turning off project memory blocks the confirmation and dismissing it later changes no original", async t => {
  const f = await fixture(t), decision = { expected_version: f.proposed.version, expected_target_version: f.first.version };
  const root = "/api/memory/candidates/" + f.proposed.candidate_id;
  const toggle = (enabled: boolean) => changeMemoryPrefsByPage((path, body) => body ? f.web.post(path, body) : f.web.get(path),
    "project", { enabled }, "/projects/" + f.project_id);
  await toggle(false);
  await assert.rejects(f.web.post(root + "/accept", decision), { code: "memory.off" });
  await toggle(true);
  assert.deepEqual((await f.board()).waiting?.map(one => one.candidate_id), [f.proposed.candidate_id, f.other.candidate_id]);
  await f.edit(later);
  await f.web.post(root + "/discard", { expected_version: f.proposed.version });
  await assert.rejects(f.web.post(root + "/accept", decision), { code: "memory.invalid" });
  const board = await f.board();
  assert.deepEqual(board.waiting?.map(one => one.candidate_id), [f.other.candidate_id]);
  assert.deepEqual(board.rows.map(row => row.text), [later]);
});

test("an automatic correction still shows both texts when its original changed but no longer offers an update", () => {
  const { correctionWords } = browserModule("memory/words") as typeof import("../apps/workbench/src/browser/memory/words.js");
  for (const language of ["zh", "en", "ja"] as const) {
    const text = pageText(language);
    const review = correctionWords(text, { text: suggestion, fixed_target_version: 1 }, { text: later, version: 2, expires_at: null, state: "active" });
    assert.ok(review.title.includes(later) && review.title.includes(suggestion));
    assert.deepEqual([review.canUpdate, review.note], [false, text("workbench.memory.error.correction-expired")]);
  }
});
