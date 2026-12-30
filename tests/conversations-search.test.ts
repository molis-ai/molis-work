import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ConversationSearchRequest } from "@molis-ai/molis-work-contracts/services/conversations";
import { type ConversationPorts, readConversation, searchConversations } from "../apps/local-host/dist/conversations.js";

// How a search goes through many conversations and several places (116-4). The real record and its owners' rules are in security-invariants-conversations-search.
const actor_id = LOCAL_PERSON_ACTOR_ID, person = { actor_id, project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as unknown as ActionCallContext;
const assistant = { actor_id, project_id: "p1", audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:asking", runtime_session_id: "asking", permissions: [] } as unknown as ActionCallContext;
const day = (n: number) => new Date(Date.UTC(2026, 10, 1) - n * 86_400_000).toISOString(), id = (n: number) => "s" + String(n).padStart(3, "0"), nth = (session: string) => Number(session.slice(1));

interface Given {
  says?: (n: number) => string[];
  outside?: (capability: string) => unknown;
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
}
/** `count` conversations with the Assistant, the latest first by number; the last words of each are its latest. */
function ports(count: number, { says = () => ["幕布用白色"], outside, looking, listing, remembering = new Map(), forgotten = [], quiet = [], handed = new Map(), damaged = [] }: Given = {}, caller = person) {
  const looked: string[] = [], owner = { project_id: "p1", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id };
  const work = (n: number) => ({ work_id: "w" + n, session_id: id(n), title: "对话 " + n, updated_at: day(n), scope: { project_id: "p1" }, project_ref: { project_id: "p1" }, executor: { kind: "assistant" }, ...(handed.has(n) ? { handoff: { source: "w" + handed.get(n) } } : {}), ...(remembering.has(n) ? { remembering: remembering.get(n) } : {}) });
  const adapter = {
    sessionsOf: async () => { listing?.(); return { sessions: [], damaged: 0 }; },
    sessionOf: async (session_id: string) => session_id.startsWith("s") ? { owner, session_id, title: "", sessions: [session_id, "before-" + session_id] } : undefined,
    readSession: async ({ session_id }: { session_id: string }) => {
      if (session_id.startsWith("before-")) throw new Error("damaged");
      return { runs: [{ runtime_id: "prologue", session_id, run_id: "r0" }], ...(damaged.includes("before-" + session_id) ? { continues: { runtime_id: "prologue", session_id: "before-" + session_id } } : {}) };
    },
    read: async (ref: { session_id: string; run_id: string }) => ({ ref, started_at: day(50), frozen: {}, original_input: { ref: { session_id: ref.session_id, input_id: "in-0", version: 1 }, text: "幕布多大", written_by: "person", occurred_at: day(50) },
      turns: [{ kind: "assistant", text: "三米宽。" }, { kind: "user", text: "音箱放哪", steer: { id: "in-1", state: "read", source: "person", accepted_at_ms: Date.parse(day(49)) } }, { kind: "assistant", text: "音箱放门口。" }] }),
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
    manifests: () => [], nameOf: () => "", permissions: () => undefined, partitions: async () => [{ project_id: "p1", display_name: "放映" }],
    clientFor: () => ({ discover: async () => [], invoke: async (_caller: unknown, { capability_id }: { capability_id: string }) => outside ? outside(capability_id) : { hits: [], sessions: [], sources: [], next_cursor: null, unread: 0, more: false } }),
  } as unknown as ConversationPorts;
  const find = (request: ConversationSearchRequest) => searchConversations(given, caller, request);
  return { looked, find, read: (conversation: string) => readConversation(given, caller, { conversation }),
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
    ? { hits: [{ session_key: "k1", title: null, tool: { display_name: "Claude Code" }, last_activity_at: day(0.5), position: "7", role: "tool", at: null, excerpt: "…幕布…" }], unread: 2, more: false, sources: [{ state: "complete", session_count: 3, entry_id: "claude-code", display_name: "Claude Code", unread: 2 }], trust: "untrusted" } : { sessions: [], sources: [], next_cursor: null };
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
