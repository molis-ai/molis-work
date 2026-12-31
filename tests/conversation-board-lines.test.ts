// 91-2T step B: the shared board draws what the Host's board says, by the spec's rules for progress (specs/conversation-execution-ui
// §91-2T「进度怎么算」), and following it keeps loading, an unreadable board, an empty one and a dropped connection apart.
import assert from "node:assert/strict";
import test from "node:test";
import type { UiBoardFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { conversationTaskLines, conversationTaskProgress, foldTaskLines, followConversationBoard, type ConversationBoardState } from "@molis-ai/molis-work-plugin-sdk/ui";

const words = {
  states: { queued: "没轮到", running: "在办", waiting: "等你", held: "停着", checking: "在核对", failed: "没成", skipped: "跳过", done: "办完", unknown: "无法确认是否正在运行" },
  elapsed: (ms: number) => `${Math.round(ms / 60_000)} 分`,
  fresh: (count: number) => `新增 ${count} 条`,
} as const;
const NOW = 1_800_000_000_000;
const self = { kind: "session", relation: "self", session_id: "talk" } as const;

// Every task as the AI left it: a title and nothing else it wrote. Who holds each, where it stands and since when are the Host's.
const view: AgentConversationBoardView = { session_id: "talk", version: 9, tasks: [
  { id: "plan", generation: 1, title: "写志愿者提醒", title_from: "ai", state: "running", holder: self },
  { id: "draft", generation: 1, title: "起草提醒", title_from: "ai", state: "done", parent: "plan", holder: self, attempt: { session_id: "talk", run_id: "r1" }, started_at_ms: NOW - 600_000, ended_at_ms: NOW - 300_000 },
  { id: "translate", generation: 1, title: "翻成英文", title_from: "ai", state: "skipped", parent: "plan" },
  { id: "send", generation: 2, title: "发给全部志愿者", title_from: "ai", state: "running", parent: "plan", after: ["draft"],
    holder: { kind: "session", relation: "subtask", session_id: "child", subagent_id: "sub-1", title: "发送" }, attempt: { session_id: "child", run_id: "r2" }, started_at_ms: NOW - 120_000 },
  { id: "phones", generation: 1, title: "核对电话", title_from: "ai", state: "waiting", holder: { kind: "person", actor_id: "me" } },
  { id: "later", generation: 1, title: "活动后回访", title_from: "ai", state: "queued" },
  { id: "orphan", generation: 1, title: "上级已不在板上", title_from: "host", state: "failed", parent: "gone", attempt: { session_id: "talk" } },
] };
const worker = (holder: NonNullable<AgentConversationBoardView["tasks"][number]["holder"]>) => holder.kind === "session" ? { icon: holder.relation === "subtask" ? "user" as const : "sparkles" as const } : undefined;

test("the circle and the list count each retained leaf once across attempts, stages and partial results", () => {
  const { counts, total, leaves } = conversationTaskProgress(view.tasks);
  assert.deepEqual(counts, { done: 1, skipped: 1, running: 1, waiting: 1, queued: 1, failed: 1, checking: 0, held: 0, unknown: 0 });
  assert.deepEqual(leaves.map(one => one.id), ["draft", "translate", "send", "phones", "later", "orphan"]);
  assert.equal(total, 5);
  assert.equal(conversationTaskProgress([]).total, 0);
});

test("a board the AI wrote nothing on still says who holds each task, where it stands, since when, and how far its stage has got", () => {
  const lines = conversationTaskLines(view, { words, worker, now: NOW, current: "send" });
  const [plan, phones, later, orphan] = lines;
  // A stage this conversation holds counts its tasks still to be done: one of two (the skipped one is neither).
  assert.deepEqual([plan!.id, plan!.phase, plan!.note, plan!.opens], ["plan", true, "1/2", false]);
  const [draft, translate, send] = plan!.children!;
  assert.deepEqual([draft!.state, draft!.note, draft!.opens], ["done", undefined, true]);
  assert.deepEqual([translate!.state, translate!.note, translate!.opens], ["skipped", "跳过", false]);
  assert.deepEqual([send!.state, send!.note, send!.worker, send!.current, send!.opens], ["running", "2 分", { icon: "user" }, true, true]);
  // The person's task leads to the question itself even with no attempt; one not yet started opens nothing and says nothing.
  assert.deepEqual([phones!.state, phones!.note, phones!.opens, phones!.worker], ["waiting", "等你", true, undefined]);
  assert.deepEqual([later!.state, later!.note, later!.opens], ["queued", undefined, false]);
  // A task whose parent is no longer on the board is shown, not lost.
  assert.deepEqual([orphan!.id, orphan!.note], ["orphan", "没成"]);
});

test("a session of another tool has no attempt here, yet its line leads to it, and says when nobody can tell whether it runs", () => {
  const holder = { kind: "external", entry_id: "codex", session_key: "xs_1", open: { surface: "sessions", id: "xs_1" } } as const, task = { id: "ext", generation: 1, title: "核对手机布局", title_from: "host", holder } as const;
  const line = (state: "held" | "unknown") => conversationTaskLines({ session_id: "talk", version: 1, tasks: [{ ...task, state }] }, { words, worker, now: NOW })[0]!;
  assert.deepEqual([line("held").note, line("held").opens], ["停着", true]);
  assert.deepEqual([line("unknown").note, line("unknown").opens], ["无法确认是否正在运行", true]);
  // Once the project's sessions are followed, the line names the tool and says how much came that the person has not seen; what it said is not on the board.
  const followed = (new_count: number) => conversationTaskLines({ session_id: "talk", version: 1, tasks: [{ ...task, state: "held", holder: { ...holder, tool: "Codex", new_count } }] }, { words, worker, now: NOW })[0]!;
  assert.deepEqual([followed(2).by, followed(2).note], ["Codex", "新增 2 条"]);
  assert.deepEqual([followed(0).by, followed(0).note], ["Codex", "停着"]);
});

test("a stage with more than two tasks done ahead of the one under way folds them into one line; a finished stage is one line", () => {
  const tasks: AgentConversationBoardView["tasks"] = [
    { id: "build", generation: 1, title: "搭页面", title_from: "ai", state: "running", holder: self },
    ...["a", "b", "c"].map(id => ({ id, generation: 1, title: id, title_from: "ai" as const, state: "done" as const, parent: "build", attempt: { session_id: "talk" } })),
    { id: "d", generation: 1, title: "d", title_from: "ai", state: "running", parent: "build", holder: self, attempt: { session_id: "talk" }, started_at_ms: NOW },
    { id: "ship", generation: 1, title: "上线", title_from: "ai", state: "done", holder: self },
    { id: "ship-1", generation: 1, title: "s1", title_from: "ai", state: "done", parent: "ship" },
  ];
  const lines = foldTaskLines(conversationTaskLines({ session_id: "talk", version: 1, tasks }, { words, worker, now: NOW }),
    { finished: n => `办完 ${n} 件`, finishedLabel: "办完" });
  assert.deepEqual(lines[0]!.children!.map(line => line.name), ["办完 3 件", "d"]);
  assert.equal(lines[0]!.note, "3/4");
  assert.deepEqual([lines[1]!.name, lines[1]!.children, lines[1]!.note], ["上线", undefined, undefined]);
});

test("following a board keeps loading, unreadable and offline apart, reconnects by itself and paints nothing after stop", async () => {
  type Follow = { receive: (view: AgentConversationBoardView) => void; unreadable?: () => void; done?: () => void; stopped: boolean };
  const follows: Follow[] = [];
  const boards: UiBoardFollower = { follow(_session, receive, unreadable, done) { const one: Follow = { receive, unreadable, done, stopped: false }; follows.push(one); return () => { one.stopped = true; }; } };
  const painted: ConversationBoardState[] = [];
  let clock = 1_000;
  const following = followConversationBoard(boards, { runtime_id: "prologue", session_id: "talk" }, state => painted.push(state), { now: () => clock, retryMs: () => 0 });
  assert.deepEqual(painted.at(-1), { kind: "loading" });

  // Before anything was read the board cannot be read: no board is drawn, not even an empty one.
  follows[0]!.unreadable!();
  assert.deepEqual(painted.at(-1), { kind: "unreadable" });
  follows[0]!.receive(view);
  assert.deepEqual(painted.at(-1), { kind: "board", view, at: 1_000 });
  // Unreadable later keeps what was read and when.
  clock = 2_000; follows[0]!.unreadable!();
  assert.deepEqual(painted.at(-1), { kind: "unreadable", view, at: 1_000 });

  // The connection drops: the last board stays, marked offline, and the board is followed again.
  follows[0]!.done!();
  assert.deepEqual(painted.at(-1), { kind: "board", view, at: 1_000, offline: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(follows.length, 2);
  const next = { ...view, version: 10 };
  clock = 3_000; follows[1]!.receive(next);
  assert.deepEqual(painted.at(-1), { kind: "board", view: next, at: 3_000 });

  // Reading again replaces the stream; a late end of the old one changes nothing.
  following.readAgain();
  assert.equal(follows[1]!.stopped, true);
  const count = painted.length;
  follows[1]!.receive(view); follows[1]!.unreadable!(); follows[1]!.done!();
  assert.equal(painted.length, count);

  following.stop();
  assert.equal(follows[2]!.stopped, true);
  follows[2]!.receive(next); follows[2]!.done!();
  assert.equal(painted.length, count);
});
