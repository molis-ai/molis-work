import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConversationSearchRequest } from "@molis-ai/molis-work-contracts/services/conversations";
import { type ConversationPorts, readConversation, searchConversations } from "../apps/local-host/dist/conversations.js";

// How a search goes through many conversations and several places (116-4). The real record and its owners' rules are in security-invariants-conversations-search.
const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as unknown as ActionCallContext;
const day = (n: number) => new Date(Date.UTC(2026, 10, 1) - n * 86_400_000).toISOString(), id = (n: number) => "s" + String(n).padStart(3, "0");

/** `count` conversations with the Assistant, the latest first by number, and a plugin that has none. */
function ports(count: number, { says = (_n: number) => ["幕布用白色"], outside, search }: { says?: (n: number) => string[]; outside?: (capability: string) => unknown; search?: (ids: readonly string[]) => { unread?: string[]; stopped?: boolean } } = {}) {
  const looked: string[][] = [];
  const adapter = {
    sessionsOf: async () => ({ sessions: [], damaged: 0 }),
    searchSessions: async (_owner: unknown, { text, session_ids }: { text: string; session_ids: string[] }) => {
      looked.push([...session_ids]);
      const { unread = [], stopped = false } = search?.(session_ids) ?? {};
      return { unread, stopped, passages: session_ids.flatMap(conversation => says(Number(conversation.slice(1))).filter(said => said.includes(text)).map((said, at) => ({ conversation, session_id: conversation, run_id: `r${at}`, who: "person", at: day(100 - at), text: said }))) };
    },
  };
  const given = {
    works: () => ({ ofSession: () => undefined, list: () => Array.from({ length: count }, (_, n) => ({ work_id: "w" + n, session_id: id(n), title: "对话 " + n, updated_at: day(n), scope: { project_id: "p1" }, project_ref: { project_id: "p1" } })) }),
    agents: async () => ({ runs: () => true, adapter: () => adapter, conversation: () => undefined, allAbove: async () => [] }), memory: () => undefined, manifests: () => [], nameOf: () => "",
    permissions: () => undefined, partitions: async () => [{ project_id: "p1", display_name: "放映" }],
    clientFor: () => ({ discover: async () => [], invoke: async (_caller: unknown, { capability_id }: { capability_id: string }) => outside ? outside(capability_id) : { hits: [], sessions: [], unread: 0, more: false } }),
  } as unknown as ConversationPorts;
  return { looked, find: (request: ConversationSearchRequest) => searchConversations(given, person, request), read: (conversation: string) => readConversation(given, person, { conversation }) };
}

test("the latest come first, one page goes on where the other ended, and no more is looked through than is asked for", async () => {
  const { find, looked } = ports(60, { says: n => n % 2 ? ["幕布用白色"] : ["别的"] }), ids: string[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await find({ query: "幕布", limit: 8, ...(cursor ? { cursor } : {}) });
    ids.push(...page.conversations.map(one => one.conversation));
    if (!page.next_cursor) break;
    assert.equal(page.sources[0]!.looked, "partly", "there is more to look through"); cursor = page.next_cursor;
  }
  assert.deepEqual(ids, Array.from({ length: 30 }, (_, n) => id(n * 2 + 1)));
  assert.deepEqual(looked[0], Array.from({ length: 25 }, (_, n) => id(n)));
  await assert.rejects(find({ query: "别的", cursor: (await find({ query: "幕布", limit: 1 })).next_cursor! }), { code: "actions.input_invalid" });
});

test("one conversation is one entry, with the latest of what was found, a stretch around the words and how much more there is", async () => {
  const long = "前".repeat(500) + "幕布" + "后".repeat(500), { find } = ports(1, { says: () => [long, "幕布二", "幕布三", "幕布四", "幕布五"] });
  const [one] = (await find({ query: "幕布" })).conversations;
  assert.deepEqual([one!.passages.map(p => p.round), one!.more, one!.project_title], [["r0", "r1", "r2"], 2, "放映"]);
  assert.deepEqual([one!.passages[0]!.text, one!.passages[0]!.cut, one!.passages[1]!.cut], ["前".repeat(160) + "幕布" + "后".repeat(160), true, undefined]);
});

test("what was not looked through is said: some unreadable, time over, an outside tool the AI may not read", async () => {
  const outside = (capability: string) => { if (capability === "sessions.text.search") throw new ActionError("sessions.project_ai_read_off", "off", { kind: "forbidden", text_key: "common.error.forbidden" }); return { sessions: [] }; };
  const unread = await ports(3, { search: () => ({ unread: ["s001"] }), outside }).find({ query: "幕布" });
  assert.deepEqual(unread.sources.map(({ looked, reason }) => [looked, reason]), [["partly", "unreadable"], ["not", "not_allowed"]]);
  // Out of time in the second lot: it is looked through again next time, and the first is not lost.
  let turn = 0;
  const { find } = ports(60, { search: () => ({ stopped: ++turn === 2 }), says: n => n === 3 || n === 30 ? ["幕布"] : [] }), late = await find({ query: "幕布" });
  assert.deepEqual([late.conversations.map(one => one.conversation), late.sources[0]], [["s003"], { name: "Assistant", looked: "partly", reason: "time" }]);
  assert.deepEqual((await find({ query: "幕布", cursor: late.next_cursor! })).conversations.map(one => one.conversation), ["s030"]);
});

test("sessions of outside tools stand among the others by when they were last used, named by their tool, and are read with their own action", async () => {
  const outside = (capability: string) => capability === "sessions.text.search"
    ? { hits: [{ session_key: "k1", title: null, tool: { display_name: "Claude Code" }, last_activity_at: day(0.5), position: "7", role: "tool", at: null, excerpt: "…幕布…" }], unread: 2, more: false, trust: "untrusted" } : { sessions: [] };
  const { find, read } = ports(2, { outside }), found = await find({ query: "幕布" });
  assert.deepEqual(found.conversations.map(one => [one.conversation, one.with, one.outside]), [["s000", "Assistant", undefined], ["k1", "Claude Code", true], ["s001", "Assistant", undefined]]);
  assert.deepEqual(found.conversations[1]!.passages, [{ who: "ai", at: day(0.5), text: "…幕布…", round: "7", cut: true }]);
  assert.deepEqual(found.sources.at(-1), { name: "Outside tools", looked: "partly", reason: "time" });
  await assert.rejects(read("k1"), { code: "conversations.not_found" });
});
