import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, WORK_EXECUTOR_PROTOCOL, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { type ConversationReadRequest, type ConversationSearchRequest, wordsAt } from "@molis-ai/molis-work-contracts/services/conversations";
import type { DiscussionSearchResult } from "@molis-ai/molis-work-contracts/services/im";
import { createImDomain } from "@molis-ai/molis-work-module-local-collab";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { conversationNames, toldConversationNames } from "../apps/local-host/dist/conversation-names.js";
import { withImCache } from "../apps/local-host/dist/cloud-im-client.js";
import { type ConversationPorts, readConversation, searchConversations } from "../apps/local-host/dist/conversations.js";

// How a search goes through many conversations and several places (116-4). The real record and its owners' rules are in security-invariants-conversations-search.
const actor_id = LOCAL_PERSON_ACTOR_ID, person = { actor_id, project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as unknown as ActionCallContext;
const assistant = { actor_id, project_id: "p1", audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:asking", runtime_session_id: "asking", permissions: [] } as unknown as ActionCallContext;
const day = (n: number) => new Date(Date.UTC(2026, 10, 1) - n * 86_400_000).toISOString(), id = (n: number) => "s" + String(n).padStart(3, "0"), nth = (session: string) => Number(session.slice(1));

interface Given {
  says?: (n: number) => string[];
  outside?: (capability: string, input: { cursor?: string | null }) => unknown;
  /** What the discussions answer; none are kept here without it. */
  talks?: DiscussionSearchResult;
  /** Asked as each conversation is looked through; `true`: it could not be read whole. */
  looking?: (n: number, stop: () => boolean) => boolean | "stopped" | void;
  listing?: () => void;
  /** What stands of each as it is asked: 无痕 kept on the work, sessions a forgotten memory rests on, sessions whose record is damaged. */
  remembering?: Map<number, { incognito: boolean; no_earlier: boolean; ended_at?: string }>;
  forgotten?: string[];
  /** Sessions that were in 无痕 once. */
  quiet?: string[];
  /** Which conversation each was handed on from, by number. */
  handed?: Map<number, number>;
  damaged?: string[];
  /** Conversations with a plugin's AI whose record cannot be read. */
  unreadable?: string[];
}
/** `count` conversations with the Assistant, the latest first by number; the last words of each are its latest. */
function ports(count: number, { says = () => ["幕布用白色"], outside, talks, looking, listing, remembering = new Map(), forgotten = [], quiet = [], handed = new Map(), damaged = [], unreadable = [] }: Given = {}, caller = person) {
  const looked: string[] = [], owner = { project_id: "p1", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id };
  const work = (n: number) => ({ work_id: "w" + n, session_id: id(n), title: "对话 " + n, updated_at: day(n), scope: { project_id: "p1" }, project_ref: { project_id: "p1" }, executor: { kind: "assistant" }, ...(handed.has(n) ? { handoff: { source: "w" + handed.get(n) } } : {}), ...(remembering.has(n) ? { remembering: remembering.get(n) } : {}) });
  const adapter = {
    sessionsOf: async () => { listing?.(); return { sessions: unreadable.map(session_id => ({ session_id, owner: { ...owner, plugin_id: "coding", install_id: "coding" }, unreadable: true })), damaged: 0 }; },
    sessionOf: async (session_id: string) => session_id.startsWith("s") ? { owner, session_id, title: "", sessions: [session_id, "before-" + session_id] } : undefined,
    readSession: async ({ session_id }: { session_id: string }) => {
      if (session_id.startsWith("before-")) throw new Error("damaged");
      return { runs: [{ runtime_id: "prologue", session_id, run_id: "r0" }], ...(damaged.includes("before-" + session_id) ? { continues: { runtime_id: "prologue", session_id: "before-" + session_id } } : {}) };
    },
    read: async (ref: { session_id: string; run_id: string }) => ({ ref, started_at: day(50), frozen: {}, original_input: { ref: { session_id: ref.session_id, input_id: "in-0", version: 1 }, text: "幕布多大", written_by: "person", occurred_at: day(50) },
      turns: [{ kind: "assistant", text: "三米宽。" }, { kind: "user", text: "音箱放哪", steer: { id: "in-1", state: "read", source: "person", accepted_at_ms: Date.parse(day(49)) } }, { kind: "assistant", text: "音箱放门口。" }], activity: [] }),
    searchSession: async (_owner: unknown, { text, session_id, stop }: { text: string; session_id: string; stop: () => boolean }) => {
      looked.push(session_id);
      const answer = looking?.(nth(session_id), stop), said = says(nth(session_id));
      return { unread: answer === true, stopped: answer === "stopped", passages: said.filter(one => one.toLowerCase().includes(text)).map((one, at) => ({ session_id, run_id: `r${at}`, who: "person", at: day(100 - at), inputs: [], text: one })) };
    },
  };
  const given = {
    works: () => ({ ofSession: (_actor: string, session: string) => session.startsWith("s") ? work(nth(session)) : undefined, carriedIn: () => undefined, get: (_actor: string, one: string) => work(nth(one)), list: () => Array.from({ length: count }, (_, n) => work(n)) }),
    agents: async () => ({ runs: () => true, adapter: () => adapter, conversation: () => undefined, allAbove: async () => ["above"], loadAbove: async (session: string) => { if (damaged.includes(session)) throw new Error("damaged"); } }),
    memory: () => ({ conversation: () => ({ incognito: false, no_earlier: false }), conversationState: (_actor: string, session: string) => ({ incognito: false, no_earlier: false, ...(quiet.includes(session) ? { ended_at: day(200) } : {}) }), mayBeShownLater: ({ inputs }: { inputs: { input_id: string }[] }) => !inputs.some(one => forgotten.includes(one.input_id)), forgottenFrom: (_actor: string, sessions: string[]) => sessions.some(one => forgotten.includes(one)) }),
    manifests: () => unreadable.length ? [{ plugin_uuid: "coding" }] : [], nameOf: () => "Coding", permissions: () => undefined, partitions: async () => [{ project_id: "p1", display_name: "放映" }],
    clientFor: () => ({ discoverOne: () => talks && {}, invoke: async (_caller: unknown, { capability_id }: { capability_id: string }, input: { cursor?: string | null }) => capability_id === "discussion.talks.search" ? talks : outside ? outside(capability_id, input) : { hits: [], sessions: [], sources: [], next_cursor: null, unread: 0 } }),
  } as unknown as ConversationPorts;
  const find = (request: ConversationSearchRequest) => searchConversations(given, caller, request);
  return { given, looked, find, read: (conversation: string) => readConversation(given, caller, { conversation }), readRequest: (request: ConversationReadRequest) => readConversation(given, caller, request),
    /** Every page of it, one after the other. */
    async pages(request: ConversationSearchRequest) {
      const pages: string[][] = [];
      for (let cursor: string | undefined; ; ) {
        const page = await find({ ...request, ...(cursor ? { cursor } : {}) });
        pages.push(page.conversations.map(one => one.conversation));
        if (!page.next_cursor) return pages;
        assert.equal(page.sources[0]!.looked, "partly", "there is more to look through"); cursor = page.next_cursor;
      }
    } };
}
const clock = (t: TestContext) => { t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1) }); return (ms: number) => t.mock.timers.setTime(Date.now() + ms); };

test("the latest come first, one page goes on where the other ended, and no more is looked through than is asked for", async () => {
  const { find, pages, looked } = ports(60, { says: n => n % 2 ? ["幕布用白色"] : ["别的"] });
  assert.deepEqual((await pages({ query: "幕布", limit: 8 })).flat(), Array.from({ length: 30 }, (_, n) => id(n * 2 + 1)));
  assert.deepEqual(looked, Array.from({ length: 60 }, (_, n) => id(n)), "each once");
  await assert.rejects(find({ query: "别的", cursor: (await find({ query: "幕布", limit: 1 })).next_cursor! }), { code: "actions.input_invalid" });
});

test("one conversation is one entry, with the latest of what was found, a stretch around the words and how much more there is", async () => {
  const long = "前".repeat(500) + "幕布" + "后".repeat(500), { find } = ports(1, { says: () => ["幕布二", "幕布三", "幕布四", "幕布五", long] });
  const [one] = (await find({ query: "幕布" })).conversations;
  assert.deepEqual([one!.passages.map(p => p.round), one!.more, one!.project_title], [["r4", "r3", "r2"], 2, "放映"]);
  assert.deepEqual([one!.passages[0]!.text, one!.passages[0]!.cut, one!.passages[1]!.cut], ["前".repeat(160) + "幕布" + "后".repeat(160), true, undefined]);
  // A letter that is longer in lower case does not move the stretch.
  const wide = (await ports(1, { says: () => ["İ".repeat(400) + "Film"] }).find({ query: "film" })).conversations[0]!.passages[0]!;
  assert.equal(wide.text, "İ".repeat(160) + "Film");
});

test("what was not looked through is said: some unreadable, an outside tool the AI may not read or that has more", async () => {
  const outside = (capability: string) => { if (capability === "sessions.text.search") throw new ActionError("sessions.project_ai_read_off", "off", { kind: "forbidden", text_key: "common.error.forbidden" }); return { sessions: [], sources: states.map(([state, session_count = 1]) => ({ state, session_count, entry_id: "codex", display_name: "Codex" })), next_cursor: more }; };
  let states: [string, number?][] = [["complete"], ["not_allowed"], ["complete", 0]], more: string | null = "more";
  const { find } = ports(3, { looking: n => n === 1, outside }), sources = async (request: ConversationSearchRequest) => (await find(request)).sources.map(({ looked, reason, empty }) => [looked, ...(empty ? ["none"] : reason ? [reason] : [])]);
  assert.deepEqual(await sources({ query: "幕布" }), [["partly", "unreadable"], ["not", "not_allowed"]]);
  assert.deepEqual(await sources({}), [["all"], ["partly"], ["not", "not_allowed"], ["partly", "none"]]);
  more = null; states = [["complete"], ["failed"], ["needs_login", 0]];
  assert.deepEqual(await sources({}), [["all"], ["all"], ["partly", "unreadable"], ["not", "unreadable"]], "each tool by itself");
  // One Molis cannot read sessions of at all has not been found to have none; it is left out, as there is nothing to be done about it.
  states = [["unsupported", 0], ["complete", 0]];
  assert.deepEqual(await sources({}), [["all"], ["all", "none"]]);
  states = [];
  assert.deepEqual(await sources({}), [["all"], ["all"]]);
});

test("time runs from when it is known what there is; what it was not enough for is looked through next time, and nothing is passed over", async t => {
  const pass = clock(t), all = Array.from({ length: 5 }, (_, n) => id(n));
  // Slow to list, quick to look through: nothing is left out.
  const slow = await ports(5, { listing: () => pass(60_000) }).find({ query: "幕布" });
  assert.deepEqual([slow.conversations.map(one => one.conversation), slow.next_cursor, slow.sources[0]!.looked], [all, null, "all"]);
  // Three seconds each: two are done before the four are over.
  const each = ports(5, { looking: () => pass(3_000) });
  assert.deepEqual((await each.find({ query: "幕布" })).sources[0], { name: "Assistant", looked: "partly", reason: "time" });
  assert.deepEqual(await each.pages({ query: "幕布" }), [[id(0), id(1)], [id(2), id(3)], [id(4)]]);
  // One that takes longer than there is, is done all the same; one that was broken off is begun again.
  const long = ports(5, { looking: (_n, stop) => { pass(9_000); return stop() ? "stopped" : undefined; } });
  assert.deepEqual(await long.pages({ query: "幕布" }), all.map(one => [one]));
});

test("one whose record is damaged is left out and said, and the others are found", async () => {
  const { find } = ports(3, { damaged: [id(1)] }, assistant), found = await find({ query: "幕布" });
  assert.deepEqual([found.conversations.map(one => one.conversation), found.sources[0]], [[id(0), id(2)], { name: "Assistant", looked: "partly", reason: "unreadable" }]);
  assert.deepEqual((await ports(3, { damaged: ["before-" + id(1)] }, assistant).find({ query: "幕布" })).conversations.map(one => one.title), ["对话 0", "", "对话 2"], "what it went on from cannot be told, so its title is not");
});

test("无痕 that is still on the work, chosen before there was a conversation to keep it on, holds as well, and turned on while it is searched", async () => {
  const remembering: NonNullable<Given["remembering"]> = new Map([[1, { incognito: true, no_earlier: false }], [2, { incognito: false, no_earlier: false, ended_at: day(99) }]]);
  const given: Given = { remembering, says: () => ["幕布一", "幕布二", "幕布三"] }, { find, read } = ports(4, given, assistant);
  const found = (await find({ query: "幕布" })).conversations;
  assert.deepEqual(found.map(one => [one.conversation, one.title, one.passages.length]), [[id(0), "对话 0", 3], [id(2), "", 2], [id(3), "对话 3", 3]]);
  assert.deepEqual((await ports(4, given).find({ query: "幕布" })).conversations.map(one => one.title), ["对话 0", "对话 1", "对话 2", "对话 3"], "the person is shown all of it");
  await assert.rejects(read("k1"), { code: "conversations.not_found" });
  const late = ports(4, { ...given, looking: n => { if (n === 3) remembering.set(0, { incognito: true, no_earlier: false }); } }, assistant);
  assert.deepEqual((await late.find({ query: "幕布" })).conversations.map(one => one.conversation), [id(2), id(3)]);
});

test("the title of a conversation a forgotten memory rests on says nothing, also where that was said before it went on or was handed on", async () => {
  const titles = async (forgotten: string[], caller = assistant, more: Given = {}) => (await ports(2, { forgotten, ...more }, caller).find({ query: "幕布" })).conversations.map(one => one.title);
  // The title came along with the work: from the first of three, by way of the second.
  const handed = new Map([[0, 1], [1, 2]]);
  assert.deepEqual([await titles([id(2)], assistant, { handed }), await titles([id(1)], assistant, { handed }), await titles([id(0)], assistant, { handed }), await titles([], assistant, { handed, quiet: [id(2)] })], [["", ""], ["", ""], ["", "对话 1"], ["", ""]]);
  assert.deepEqual([await titles([]), await titles([id(0)]), await titles(["before-" + id(1)]), await titles([id(0)], person)], [["对话 0", "对话 1"], ["", "对话 1"], ["对话 0", ""], ["对话 0", "对话 1"]]);
});

test("sessions of outside tools stand among the others by when they were last used, named by their tool, and are read with their own action", async () => {
  const outside = (capability: string) => capability === "sessions.text.search"
    ? { hits: [{ session_key: "k1", title: null, tool: { display_name: "Claude Code" }, last_activity_at: day(0.5), position: "7", role: "tool", at: null, excerpt: "…幕布…" }], unread: 2, next_cursor: null, sources: [{ state: "complete", session_count: 3, entry_id: "claude-code", display_name: "Claude Code", unread: 2 }], trust: "untrusted" } : { sessions: [], sources: [], next_cursor: null };
  const { find, read } = ports(2, { outside }), found = await find({ query: "幕布" });
  assert.deepEqual(found.conversations.map(one => [one.conversation, one.with, one.outside]), [["s000", "Assistant", undefined], ["k1", "Claude Code", true], ["s001", "Assistant", undefined]]);
  assert.deepEqual(found.conversations[1]!.passages, [{ who: "ai", at: day(0.5), text: "…幕布…", round: "7", cut: true }]);
  assert.deepEqual(found.sources.at(-1), { name: "Claude Code", outside: "claude-code", looked: "partly", reason: "time", left: 2 });
  await assert.rejects(read("k1"), { code: "conversations.not_found" });
});

test("read, what was added to a round is the person's, and a message that is kept back takes the answers of its round along", async () => {
  const said = async (forgotten: string[], caller = assistant) => { const { said, title } = await ports(2, { forgotten }, caller).read(id(0)); return [title, said.map(one => [one.who, one.text])]; };
  const whole = [["person", "幕布多大"], ["ai", "三米宽。"], ["person", "音箱放哪"], ["ai", "音箱放门口。"]];
  assert.deepEqual([await said([]), await said(["in-1"], person)], [["对话 0", whole], ["对话 0", whole]]);
  assert.deepEqual([(await said(["in-1"]))[1], (await said(["in-0"]))[1], (await said(["in-0", "in-1"]))[1]], [[whole[0]], [whole[2]], []]);
  await assert.rejects(ports(2, { damaged: [id(0)] }, assistant).read(id(0)), { code: "actions.service_unavailable" });
  const rest = await ports(2, { damaged: ["before-" + id(0)] }).read(id(0));
  assert.deepEqual([rest.said.length, rest.beginning_unread], [4, true], "what went before it is damaged, and is said to be missing");
  await assert.rejects(ports(2, { remembering: new Map([[0, { incognito: true, no_earlier: false }]]) }, assistant).read(id(0)), { code: "conversations.not_found" });
});

test("outside tools are gone through page by page, by their own cursor, and what they had no time for at all is said", async () => {
  const hit = (n: number) => ({ session_key: "k" + n, title: null, tool: { entry_id: "claude-code", display_name: "Claude Code" }, last_activity_at: day(n), position: String(n), role: "tool", at: null, excerpt: "幕布" });
  const source = (entry_id: string, more: object = {}) => ({ state: "complete", session_count: 4, entry_id, display_name: entry_id, unread: 0, unreadable: 0, ...more }), asked: unknown[] = [];
  const outside = (_capability: string, { cursor }: { cursor?: string | null }) => { asked.push(cursor ?? null); const at = Number(cursor ?? 0); return { hits: [hit(at), hit(at + 1)], unread: 0, next_cursor: at < 4 ? String(at + 2) : null, sources: [source("claude-code"), source("codex", { unreadable: 1 })] }; };
  const { find, pages } = ports(1, { outside });
  assert.deepEqual(await pages({ query: "幕布", from: "outside", limit: 2 }), [["k0", "k1"], ["k2", "k3"], ["k4", "k5"]]);
  assert.deepEqual((await find({ query: "幕布", from: "outside" })).sources.map(one => [one.name, one.looked, one.reason]), [["Claude Code", "partly", undefined], ["Codex", "partly", "unreadable"]], "each by the name the person knows it by");
  // Only among some: as many pages as it takes, and no further than all of them are found.
  asked.length = 0;
  const among = await find({ query: "幕布", of: ["s000", "k3"] });
  assert.deepEqual([among.conversations.map(one => one.conversation), among.next_cursor, asked], [["s000", "k3"], null, [null, "2"]]);
  const cut = ports(1, { outside: () => { throw new DOMException("over", "TimeoutError"); } }), late = AbortSignal.timeout;
  AbortSignal.timeout = () => AbortSignal.abort();
  try { assert.deepEqual((await cut.find({ query: "幕布", from: "outside" })).sources, [{ name: "External tools", looked: "not", reason: "time" }]); } finally { AbortSignal.timeout = late; }
});

test("a discussion with a server of its own is looked through as far as it is here, and that is said", async () => {
  const line = { message_id: "m1", author: "林", mine: false, at: day(2), text: "幕布挂高一点" }, talk = { project_id: "p1", thread_id: null, topic: null, last_at: day(0.5), lines: [line], more: 3 };
  const found = await ports(1, { talks: { talks: [talk], unread: [], kept_here: ["p1"] } }).find({ query: "幕布" }), of = found.conversations.find(one => one.discussion)!;
  assert.deepEqual([of.passages.map(one => [one.who, one.by, one.text]), of.more], [[["other", "林", "幕布挂高一点"]], 3]);
  assert.deepEqual(found.sources[1], { name: "Discussion", looked: "partly", reason: "kept_here" });
  assert.deepEqual((await ports(1, { talks: { talks: [talk], unread: [], kept_here: [] } }, assistant).find({ query: "幕布" })).conversations.length, 1, "the Assistant is not told of it");
});

test("what was looked for is marked where it stands, whatever its letters grow to in lower case", () => {
  const text = "İİ 😀 East Gate";
  const { at, end } = wordsAt(text, "east gate")!;
  assert.equal(text.slice(at, end), "East Gate");
  assert.deepEqual([wordsAt("东门", "门"), wordsAt("东门", "西"), wordsAt("东门", "")], [{ at: 1, end: 2 }, undefined, undefined]);
});

test("of a cloud discussion, what is kept here is found by topic, read in order without what was taken back, and not said to be all of it", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cloud-discussion-"));
  try {
    withImCache(home, cache => {
      cache.bind("p1", { id: "r", projectId: "remote", tenantId: "team", title: "放映", lastSequence: 9 });
      const said = (sequence: number, body: string, threadId: string | null = null, more = {}) => ({ id: "m" + sequence, roomId: "r", sequence, body, clientId: "c" + sequence, threadId, authorUserId: sequence % 2 ? "me" : "lin", authorDisplayName: sequence % 2 ? "我" : "林", createdAt: Date.UTC(2026, 10, sequence) / 1000, quoteId: null, sharedMessageId: null, ...more });
      const thread = (id: string, createdAt: number) => ({ id, title: "入场", sourceMessageId: null, createdAt });
      cache.save("r", [said(1, "幕布用白色"), said(2, "Projector 放哪"), said(3, "幕布不对", "t2", { retractedAt: 1 }), said(4, "幕布先挂上", "t2"), said(5, "好", "t2"), said(6, "projector 借到了")], [thread("t1", 1), thread("t2", 2)], 6);
      const found = cache.find("r", "me", "幕布", 3);
      assert.deepEqual(found.talks.map(one => [one.thread_id, one.topic, one.lines.map(line => [line.message_id, line.mine]), one.last_at.slice(0, 10)]), [["t2", { title: "入场", number: 2 }, [["m4", false]], "2026-11-05"], [null, null, [["m1", true]], "2026-11-06"]].sort((a, b) => a[3]! < b[3]! ? 1 : -1));
      assert.equal(found.kept_here, true, "whether that is all of the room cannot be told");
      assert.deepEqual(cache.find("r", "me", "projector", 1).talks.map(one => [one.lines.map(line => line.message_id), one.more]), [[["m6"], 1]]);
      assert.deepEqual(cache.find("r", "me", undefined, 1).talks.map(one => [one.lines[0]!.message_id, one.more]), [["m6", 0], ["m5", 0]], "the latest of each topic");
      assert.deepEqual([cache.near("r", "me", "", "m2", 1)!.said.map(one => one.message_id), cache.near("r", "me", "t2", undefined, 4)!.said.map(one => one.message_id)], [["m1", "m2", "m6"], ["m4", "m5"]]);
      assert.deepEqual([cache.near("r", "me", "t2", "m3", 2), cache.near("r", "me", "", "m4", 2)], [undefined, undefined], "taken back, or of another topic");
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("P1-15 compound cursor paginates outside hits past page 1 when Molis has 0 hits and when both sides have more hits", async () => {
  const hit = (n: number) => ({ session_key: "k" + n, title: null, tool: { entry_id: "claude-code", display_name: "Claude Code" }, last_activity_at: day(n), position: String(n), role: "tool", at: null, excerpt: "幕布" });
  const source = { state: "complete", session_count: 5, entry_id: "claude-code", display_name: "Claude Code", unread: 0, unreadable: 0 };
  const asked: Array<string | null> = [];
  const outside = (_capability: string, { cursor }: { cursor?: string | null }) => {
    asked.push(cursor ?? null);
    const at = Number(cursor ?? 0);
    const slice = [0, 1, 2, 3, 4].slice(at, at + 2).map(hit);
    return { hits: slice, unread: 0, next_cursor: at + 2 < 5 ? String(at + 2) : null, sources: [source] };
  };

  // 1) Molis has 0 hits, outside has 5 hits (> limit = 2).
  const onlyOutside = ports(2, { says: () => ["别的"], outside });
  const first = await onlyOutside.find({ query: "幕布", limit: 2 });
  assert.deepEqual(first.conversations.map(one => one.conversation), ["k0", "k1"]);
  assert.ok(first.next_cursor, "page 1 returns a compound next_cursor when outside has more");
  const second = await onlyOutside.find({ query: "幕布", limit: 2, cursor: first.next_cursor });
  assert.deepEqual(second.conversations.map(one => one.conversation), ["k2", "k3"]);
  assert.ok(second.next_cursor, "page 2 continues outside pagination");
  const third = await onlyOutside.find({ query: "幕布", limit: 2, cursor: second.next_cursor });
  assert.deepEqual(third.conversations.map(one => one.conversation), ["k4"]);
  assert.equal(third.next_cursor, null);
  assert.deepEqual(asked, [null, "2", "4"]);

  // 2) Both Molis (3 hits) and outside (5 hits) exceed limit = 2.
  asked.length = 0;
  const both = ports(3, { says: () => ["幕布"], outside });
  const allFound: string[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await both.find({ query: "幕布", limit: 2, ...(cursor ? { cursor } : {}) });
    allFound.push(...page.conversations.map(one => one.conversation));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  assert.deepEqual(allFound.sort(), ["k0", "k1", "k2", "k3", "k4", "s000", "s001", "s002"]);
  assert.deepEqual(asked, [null, "2", "4"]);
});

test("P2-3(1) readConversation refuses all:true for non-person callers before routing outside:true", async () => {
  let outsideCalled = false;
  const { readRequest } = ports(0, { outside: () => { outsideCalled = true; return {}; } }, assistant);
  await assert.rejects(
    readRequest({ conversation: "k1", outside: true, all: true }),
    { code: "actions.forbidden" },
  );
  assert.equal(outsideCalled, false, "outside session read must never be invoked when all:true is forbidden");
});

test("P2-3(3) cloud and local discussion search match non-ASCII European letters case-insensitively", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-im-unicode-"));
  try {
    withImCache(home, cache => {
      cache.bind("p1", { id: "r", projectId: "remote", tenantId: "team", title: "Europe", lastSequence: 3 });
      const said = (sequence: number, body: string) => ({ id: "m" + sequence, roomId: "r", sequence, body, clientId: "c" + sequence, threadId: null, authorUserId: "me", authorDisplayName: "Me", createdAt: Date.UTC(2026, 10, sequence) / 1000, quoteId: null, sharedMessageId: null });
      cache.save("r", [said(1, "Über den Wolken"), said(2, "CAFÉ ouverte"), said(3, "МОСКВА встреча")], [], 3);
      assert.deepEqual(cache.find("r", "me", "über", 3).talks[0]?.lines.map(one => one.message_id), ["m1"]);
      assert.deepEqual(cache.find("r", "me", "café", 3).talks[0]?.lines.map(one => one.message_id), ["m2"]);
      assert.deepEqual(cache.find("r", "me", "москва", 3).talks[0]?.lines.map(one => one.message_id), ["m3"]);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }

  const db = openTestSqlite(":memory:");
  try {
    db.exec(`CREATE TABLE mw_members(id TEXT PRIMARY KEY, display_name TEXT NOT NULL);
      CREATE TABLE mw_projects(id TEXT PRIMARY KEY, title TEXT, owner_id TEXT, scope_json TEXT);
      CREATE TABLE mw_access(project_id TEXT, member_id TEXT, role TEXT, PRIMARY KEY(project_id, member_id));
      CREATE TABLE mw_sessions(id TEXT PRIMARY KEY, member_id TEXT, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE mw_events(cursor INTEGER PRIMARY KEY AUTOINCREMENT, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, kind TEXT NOT NULL, entity_id TEXT NOT NULL, thread_id TEXT);`);
    const domain = createImDomain({
      db,
      identity: { member: () => null, name: () => { throw new Error("unused"); }, requireMember: () => { throw new Error("unused"); } },
      events: { append: () => 0, notify: () => {} },
    });
    const now = "2026-11-01T00:00:00.000Z";
    db.prepare("INSERT INTO mw_members(id, display_name) VALUES ('u1', 'Ada')").run();
    db.prepare("INSERT INTO mw_projects(id, title, owner_id, scope_json) VALUES ('p1', 'Europe', 'u1', '{}')").run();
    db.prepare("INSERT INTO im_rooms(id, title, owner_id, created_at, updated_at, project_id) VALUES ('r1', 'Europe', 'u1', ?, ?, 'p1')").run(now, now);
    db.prepare("INSERT INTO im_messages(id, room_id, thread_id, author_id, body, created_at, subjects_json) VALUES ('m1', 'r1', NULL, 'u1', 'Über CAFÉ МОСКВА', ?, '[]')").run(now);
    for (const q of ["über", "café", "москва"]) {
      assert.deepEqual(domain.find("p1", q, 3)?.talks[0]?.lines.map(one => one.message_id), ["m1"], `local discussion find matches ${q}`);
    }
  } finally { db.close(); }
});

test("122-4 the names of what the person goes on with are told by the rules of a search, all of them, and when some could not be looked at that is said", async () => {
  const ids = Array.from({ length: 60 }, (_, n) => id(n)), requests: ConversationSearchRequest[] = [];
  const client = (rig: ReturnType<typeof ports>) => ({ invoke: async (caller: ActionCallContext, _action: unknown, request: ConversationSearchRequest) => { requests.push(request); return await searchConversations(rig.given, caller, request); } }) as never;
  const told = async (rig: ReturnType<typeof ports>, caller = assistant) => { const { names, unread } = await toldConversationNames(client(rig), caller, ids); return [names.size, names.has(id(3)), unread]; };
  assert.deepEqual([await told(ports(60, {}, assistant)), requests.map(one => one.of?.length)], [[60, true, false], [50, 10]], "more than one answer holds are asked for again");
  assert.deepEqual(await told(ports(60, { remembering: new Map([[3, { incognito: true, no_earlier: false }]]) }, assistant)), [59, false, false], "one it may not be told of is left out, and nothing is said of it");
  assert.deepEqual(await told(ports(60, { damaged: [id(3)] }, assistant)), [59, false, true], "one whose record cannot be read may be one of them");
  assert.deepEqual(await told(ports(60, { damaged: ["before-" + id(3)] }, assistant)), [59, false, true], "nor can one be named whose earlier part cannot be read");
  assert.deepEqual(await told(ports(60, { unreadable: ["another"] }, assistant)), [60, true, false], "of another one, which was not asked about, nothing is said");
  const off = ports(60, {}, assistant);
  Object.assign(off.given, { agents: async () => undefined });
  assert.deepEqual(await told(off), [0, false, true], "no answer is not the answer that there are none");
  const quiet = ports(60, {}, assistant), memory = quiet.given.memory()!;
  Object.assign(quiet.given, { memory: () => ({ ...memory, conversation: () => ({ incognito: true, no_earlier: true }) }) });
  assert.deepEqual(await told(quiet), [0, false, false], "nothing from before is what the person chose");

  // As another project's line has them, by the work: a part goes with the conversation it is done for, and one that rests needs a name of its own.
  const rig = ports(3, { remembering: new Map([[1, { incognito: true, no_earlier: false }]]) }, assistant), talk = (n: number, more: object = {}) => ({ work_id: "w" + n, session_id: id(n), taskboard_id: "board" + n, title: "对话 " + n, executor: { kind: "assistant" }, ...more });
  const part = (n: number) => ({ work_id: "part" + n, session_id: "p" + n, title: "分出去的 " + n, executor: { kind: "assistant" }, delegated_by: { taskboard_id: "board" + n } });
  const all = [talk(0), talk(1), talk(2, { title_is_words: true }), part(0), part(1)] as { work_id: string; remembering?: object }[], turnedOn = new Set<string>();
  // Coding knows its conversations by an id of its own; the runtime keeps each in a session.
  const CODING = "coding", items: Record<string, string | undefined> = { "s-login": "login", "s-quiet": "quiet", "s-new": "new", "s-part": undefined }; let runs = true, sent = 0;
  const agents = async () => runs ? { runs: () => true, conversation: (session: string) => ({ item_id: items[session] }), adapter: () => ({ sessionsOf: async (...owners: { project_id: string; plugin_id: string }[]) => ({ damaged: 0, sessions: owners.flatMap(owner => Object.keys(items).map(session_id => ({ owner, session_id }))) }) }) } : undefined;
  // Told as a search tells it: one is incognito, another has no name yet.
  const search = { invoke: async (caller: ActionCallContext, _action: never, request: ConversationSearchRequest) => { sent++; const mine = request.of!.filter(one => /^s\d/u.test(one)), found = mine.length ? await searchConversations(rig.given, caller, { ...request, of: mine }) : { conversations: [], sources: [], next_cursor: null };
    return { ...found, conversations: [...found.conversations, ...request.of!.flatMap(one => one === "s-login" ? [{ conversation: one, title: "旧名" }] : one === "s-new" ? [{ conversation: one, title: "", unnamed: true }] : [])] }; } };
  const named = conversationNames({ works: () => ({ list: () => all, get: (_actor: string, one: string) => all.find(({ work_id }) => work_id === one) }) as never, clientFor: () => search as never, agents: agents as never,
    memory: () => ({ conversationState: (_actor: string, session: string) => ({ incognito: turnedOn.has(session), no_earlier: false }) }) as never,
    manifests: () => [{ plugin_uuid: CODING, agent: {}, actions: [{ capability_id: "coding.open", action: { ...WORK_EXECUTOR_PROTOCOL["session.open"], subject_kinds: ["coding_session"] } }] }] as never });
  const at = (kind: string, one: string, resting = false) => ({ project_id: "p1", kind, id: one, title: `${one} 原名`, resting }), opens = (surface: string, one: string) => ({ project_id: "p1", surface, id: one, title: `${one} 原名`, resting: false });
  const ours = ["w0", "w1", "w2", "part0", "part1", "gone"], ask = async (resting: boolean) => { const { name } = await named(assistant, ours.map(one => at("assistant_work", one, resting))); return ours.map(one => name(at("assistant_work", one, resting))); };
  assert.deepEqual(await ask(false), ["对话 0", null, "对话 2", "分出去的 0", null, null]);
  assert.deepEqual(await ask(true), ["对话 0", null, null, "分出去的 0", null, null]);

  // One with a plugin's AI goes by what its plugin calls it now, once a search would tell of it; what else the plugin opens is no conversation.
  const theirs = [at("coding_session", "login"), at("coding_session", "quiet"), at("coding_session", "new"), at("coding_session", "never"), opens(CODING, "login"), opens(CODING, "quiet"), opens("assistant", "w1"), at("todo_item", "t1"), opens("todo", "t1")];
  const of = async () => { const { name, unread } = await named(assistant, theirs); return [theirs.map(name), theirs.map(unread)]; };
  assert.deepEqual((await of())[0], ["login 原名", null, "new 原名", null, "login 原名", null, null, undefined, undefined]);
  assert.deepEqual((await of())[1], [false, false, false, true, false, false, false, false, false], "one that was seen is kept back and not said to be missing; one that none of them says it is may be");
  delete items["s-part"];
  const report = opens(CODING, "a-report"), whole = await named(assistant, [report]);
  assert.deepEqual([whole.name(report), whole.unread(report)], [undefined, false]);
  // Kept from when a plugin was here that nobody knows any more: it may have been a conversation, and nobody can say.
  const strange = { ...at("their_talk", "x1"), surface: "0f8fad5b-d9cb-469f-a165-70867728950e" }, lost = await named(assistant, [strange]);
  assert.deepEqual([lost.name(strange), lost.name(opens(strange.surface, "x1")), lost.name(at("todo_item", "t1"))], [null, null, undefined]);
  sent = 0;
  await named(assistant, [at("todo_item", "t1"), opens("todo", "t1")]);
  assert.equal(sent, 0, "with no conversation there, none is looked for");
  runs = false;
  assert.deepEqual((await of())[0]!.slice(0, 2), [null, null]);
  assert.equal((await of())[1]![0], true, "with no runtime to say so, what is not told may be there");
  runs = true;

  // Made incognito after the search answered: neither it nor what it handed out may be told any more.
  const both = [at("assistant_work", "w0"), at("assistant_work", "part0"), at("assistant_work", "w2"), at("coding_session", "login")], { name } = await named(assistant, both);
  assert.ok(both.every(one => name(one)));
  all[0]!.remembering = { incognito: true, no_earlier: false }; turnedOn.add("s-login");
  assert.deepEqual(both.map(name), [null, null, "对话 2", null]);
});

test("asked about some conversations alone, one that is gone and one that cannot be read are told apart", async () => {
  const looked = async (given: Given) => (await ports(1, given).find({ query: "幕布", of: [id(0), "coding-1"], from: "molis" })).sources.map(one => [one.name, one.looked, one.reason]);
  assert.deepEqual(await looked({ unreadable: ["coding-1"] }), [["Assistant", "all", undefined], ["Coding", "partly", "unreadable"]]);
  assert.deepEqual(await looked({}), [["Assistant", "all", undefined]]);
});
