// 115-2A: what the Assistant's page says of a step's doer and of a part that failed, and what 「接着做」 on its board sends.
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRound, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import "./fixtures/host-provisions.js";
import { AssistantSubtasks } from "../horizontal/assistant/dist/assistant-subtasks.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { assistantViewFixtures, assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

type Part = NonNullable<AssistantWorkView["delegated"]>[number];
const page = () => {
  const context = createContext({ crypto, navigator: { platform: "" }, document: { documentElement: { lang: "zh" } }, AbortController, AbortSignal, DOMException, TextEncoder, TextDecoder, structuredClone });
  runInContext(pageTextScript("zh"), context);
  return context;
};
const [round] = assistantViewFixtures.running.rounds as AssistantRound[];

test("「接着做」 on the board goes on with the round before it, as the person's own press", () => {
  const { goOnRequest } = assistantModule("work-objects", page()) as { goOnRequest(at: object): Record<string, unknown> };
  const { request_id, ...sent } = goOnRequest({ curId: "w1", view: { rounds: [{ ...round, run_id: "run-1" }, { ...round, run_id: "run-2" }] } });
  assert.ok(request_id);
  assert.deepEqual(sent, { work_id: "w1", written_by: "page", board_go_on: true, goes_on_run: "run-2", text: pageText("zh")("common.board.go-on-words") });
});

test("once the person has said what became of a write, 「接着做」 is offered while nothing runs and nothing else is open", () => {
  const { answeredSince, goOnAfterAnswer } = assistantModule("work-objects", page()) as { answeredSince(at: object): { run_id: string } | undefined; goOnAfterAnswer(at: object): Record<string, unknown> };
  const letter = { call_id: "a", verb: "change", target: "邮局 · 寄信", state: "unknown" as const, settled: "completed" as const, said_at: "2026-11-08T00:01:00Z" }, asked = { ...round, run_id: "run-1", awaiting_input: [], activity: [letter] };
  const view = (more: object = {}, work: object = {}) => ({ view: { ...assistantViewFixtures.running, rounds: [asked], reviews: [], delegated: [], ...more, work: { ...assistantWorkFixture, state: "failed", ...work } } });
  const later = { ...asked, run_id: "run-2", activity: [], started_at: "2026-11-08T00:00:30Z" };
  assert.equal(answeredSince(view())?.run_id, "run-1");
  assert.equal(answeredSince(view({ rounds: [asked, later] }, { state: "completed" }))?.run_id, "run-1", "said of an earlier round's too");
  const part = { work_id: "p", title: "画按钮", state: "running", follow_ups: 0, created_at: "", steps: [] };
  for (const [what, at] of Object.entries({
    "a round has begun since": view({ rounds: [asked, { ...later, started_at: "2026-11-08T00:02:00Z" }] }), "nobody said": view({ rounds: [{ ...asked, activity: [{ ...letter, said_at: undefined }] }] }),
    "one is still at its owner": view({ unsettled: [{ change_id: "c2", state: "pending" }] }), "its card still stands": view({ unsettled_writes: [{}] }),
    "a review waits": view({ reviews: [{}] }), "a question waits": view({ rounds: [{ ...asked, awaiting_input: [{ pending_id: "q" }] }] }), "a helper asks them": view({ delegated_questions: [{ pending_id: "q" }] }), "a part is under way": view({ delegated: [part] }),
    "running": view({}, { state: "running" }), "stopped by the person": view({}, { state: "stopped" }), "archived": view({}, { archived: true }),
  })) assert.equal(answeredSince(at), undefined, what);
  const text = (tasks: AgentBoardTask[]) => goOnAfterAnswer({ curId: "w1", ...view(), board: { kind: "board", view: { session_id: "s", version: 1, tasks }, at: 0 } });
  const { request_id: _id, ...bare } = text([]);
  assert.deepEqual(bare, { work_id: "w1", written_by: "page", board_go_on: true, goes_on_run: "run-1", text: "已反馈执行结果，请继续。" });
  assert.equal(text([{ id: "1", generation: 1, title: "回信", title_from: "ai", state: "queued" }]).text, pageText("zh")("common.board.go-on-words"), "the board's own words while it has a step for the AI");
});

// Save on the Host before holding the reply. A live stream can still show the previous revision when the reply comes in.
function criteria(step = "done") {
  const field = Object.assign(new EventTarget(), { value: "" }), box = { querySelector: () => field, ownerDocument: { createElement: () => ({ setAttribute() {} }) }, append() {} };
  const first = Promise.withResolvers<void>(), saves: string[][] = [], checks: object[] = [];
  const original = assistantViewFixtures.failed;
  let saved = { ...original, done_when: "" };
  const session = { curId: "current", view: saved, board: { kind: "board", view: { tasks: [{ state: step }] } } };
  const ui = assistantModule("done-when", Object.assign(page(), { window: {} })).createDoneWhen({
    island: { querySelector: () => box }, session, signal: new AbortController().signal, host: {}, readText: pageText("zh"),
    adoptView: (id: string) => session.curId === id,
    async api(path: string, method: string, { request_id, ...body }: Record<string, unknown>) {
      if (path === "/send") { checks.push({ method, request: !!request_id, ...body }); return; }
      assert.ok(typeof body.done_when === "string");
      saves.push([method, path, body.done_when]);
      const reply = saved = { ...saved, work: { ...saved.work, revision: saved.work.revision + 1 }, done_when: body.done_when };
      if (saves.length === 1) await first.promise;
      return reply;
    },
  });
  ui.paint();
  return { field, first, saves, checks, saved: () => saved.done_when, handoff: (words: string) => ui.write("current", words),
    async edit(words: string, leave = true) {
      field.value = words; field.dispatchEvent(new Event("input"));
      if (leave) field.dispatchEvent(new Event("change"));
      await setImmediate();
    },
    nextRound() { session.view = { ...session.view, rounds: session.view.rounds.map(turn => ({ ...turn, run_id: "later" })) }; ui.paint(); },
    open(id: string) {
      session.curId = id;
      session.view = id === "current" ? saved : { ...original, work: { ...original.work, work_id: id }, done_when: "" };
      ui.paint();
    },
  };
}

const newer = "核对  两页\n只看标题";
test("完成条件: losing an earlier reply cannot restore or resave it over a later edit on return", async () => {
  const c = criteria("running");
  await c.edit("初稿"); await c.edit("中稿"); await c.edit(newer); c.open("other");
  c.first.reject(new Error("offline")); await setImmediate();
  c.open("current"); await setImmediate();
  assert.deepEqual([c.field.value, c.saved(), c.checks], [newer, newer, []]);
  assert.deepEqual(c.saves, [["POST", "/works/current/done-when", "初稿"], ["POST", "/works/current/done-when", newer]]);
});

for (const words of [newer, ""]) test("完成条件: only the last edit may start a check after " + (words ? "rewriting" : "clearing"), async () => {
  const c = criteria();
  await c.edit("初稿"); await c.edit(words, false);
  c.first.resolve(); await setImmediate();
  assert.deepEqual([c.field.value, c.checks], [words, []]);
  c.field.dispatchEvent(new Event("change")); await setImmediate();
  assert.deepEqual([c.field.value, c.saved()], [words, words]);
  assert.deepEqual(c.checks, words ? [{ method: "POST", request: true, work_id: "current", written_by: "page",
    goes_on_run: "run-current", only_if_last: true, text: pageText("zh")("workbench.assistant-done-when.look") }] : []);
});

for (const move of ["return", "next round"]) test("完成条件: a save cannot start a check after " + move, async () => {
  const c = criteria();
  await c.edit(newer);
  if (move === "return") { c.open("other"); c.open("current"); } else c.nextRound();
  c.first.resolve(); await setImmediate();
  assert.deepEqual([c.saves.length, c.saved(), c.field.value, c.checks], [1, newer, newer, []]);
});

test("完成条件: a delayed first-message handoff cannot replace words already kept in that conversation", async () => {
  const c = criteria("running");
  await c.edit(newer); c.first.resolve(); await setImmediate();
  c.open("current"); await c.handoff("首条消息发出后补写的条件");
  assert.deepEqual([c.saves.length, c.saved(), c.field.value], [1, newer, newer]);
});

test("whoever does a step is named by role or plugin, never by the step's own words again", () => {
  const { childWho, presentBoard } = assistantModule("work-stream", page()) as { childWho(child: string[], view: unknown): string | undefined; presentBoard(...input: unknown[]): { lines?: unknown } };
  const part = (work_id: string, by?: Part["by"]): Part => ({ work_id, title: "画按钮", state: "running", follow_ups: 0, created_at: "", steps: [{ task_id: work_id, session_id: `s-${work_id}` }], ...(by ? { by } : {}) });
  const view = { ...assistantViewFixtures.running, delegated: [part("a", { title: "画图", plugin: true }), part("b", { title: "资料员" }), part("c")] };
  assert.deepEqual(["a", "b", "c"].map(id => childWho([id], view)), ["画图", "资料员", undefined]);
  const tasks = ["a", "b", "c"].map((id): AgentBoardTask => ({ id, generation: 1, title: "画按钮", title_from: "ai", state: "running", holder: { kind: "session", relation: "subtask", session_id: `s-${id}`, subagent_id: `a-${id}`, title: "画按钮" } }));
  const drawn = JSON.stringify(presentBoard({ kind: "board", view: { session_id: "s", version: 1, tasks }, at: 0 }, view, pageText("zh"), {}, new Map()));
  for (const who of ["画图", "资料员", "助理"]) assert.ok(drawn.includes(pageText("zh")("workbench.assistant-board.owner", { task: "画按钮", who })), who);
  assert.ok(!drawn.includes(pageText("zh")("workbench.assistant-board.owner", { task: "画按钮", who: "画按钮" })));
});

/** A part as the person opens it, by what its conversation holds. */
const partOf = (view: AssistantWorkView, more: object = {}) => new AssistantSubtasks({ get: () => view.work } as never, "me", {
  parts: { conversation: async () => ({ view, parent_subtask: false, binding: { work_id: "current", run: { session_id: "s", run_id: round!.run_id } }, ...more }) } } as never).read({ work_id: "current" });

test("a part that failed says why on its own record", async () => {
  const said = async (more: Partial<AssistantRound>) => (await partOf({ ...assistantViewFixtures.failed, work: { ...assistantWorkFixture, state: "failed" }, rounds: [{ ...round!, phase: "failed", ...more }] })).note;
  assert.equal(await said({ stop_reason: "模型服务没有回应" }), "本轮未完成：模型服务没有回应");
  assert.equal(await said({}), undefined, "no reason on record: only that it failed, in the platform's word");
});

test("the way to where a part is done stands however it stands, and what was asked of it reads as that", async () => {
  const read = (phase: AssistantRound["phase"]) => {
    const executor = { kind: "plugin", plugin_id: "coding", title: "Coding", session_id: "c1" } as const, session = { relation: "session", subject: { kind: "coding_session", id: "c1" }, title: "通知", state: "current", open: { surface: "coding", id: "c1" } };
    return partOf({ ...assistantViewFixtures.failed, work: { ...assistantWorkFixture, executor, delegated_by: { work_id: "w0", title: "开会", acceptance: "通知发出去了" } }, objects: [session], rounds: [{ ...round!, phase, written_by: "host" }] } as unknown as AssistantWorkView);
  };
  const unknown = await read("reconcile-required"), over = await read("completed");
  assert.deepEqual([unknown.part?.opens?.open.id, unknown.part?.returnable, unknown.part?.stoppable], ["c1", undefined, undefined], "nothing that changes it before it is known");
  assert.deepEqual([over.part?.opens?.plugin, over.part?.returnable], ["Coding", true]);
  assert.equal(unknown.conversation.child.task, "完成标准：通知发出去了");
  assert.equal(unknown.conversation.messages[0]!.kind, "notice", "the brief is the AI's, never the person's own words");
});

test("a helper a round sent off reads as a part does: named by what it is to do, told that first, and why it waits or did not finish", async () => {
  const child = { subagent_id: "c", role_id: "reader", role_name: "核查员", task: "核对三个报价\n只看华东", execution: "read-only", parent_run: { session_id: "s", run_id: "r" }, child_run: { session_id: "cs", run_id: "cr" }, state: "failed", result: null, workspace_path: null,
    activity: [{ call_id: "1", name: "read-file", target: "a.csv", state: "completed" }] };
  const read = (more: object, conversation: object = {}) => new AssistantSubtasks({} as never, "me", { reviews: async () => [{ review_id: "mine", run_id: "cr", permission_available: true }, { review_id: "before", run_id: "old" }],
    helpers: { read: async () => ({ work: { title: "比价", work_id: "w", scope: { project_id: "p" } }, conversation: { child: { ...child, ...more }, phase: "failed", questions: [], approvals: [], messages: [{ turn_id: "t", kind: "assistant", text: "读不到", at: "2026-12-29T00:00:00Z", run: child.child_run }], ...conversation } }) } } as never)
    .read({ work_id: "w", helper: { parent_run_id: "r", child_id: "c" } });
  const failed = await read({ stop_category: "turn-limit" });
  assert.deepEqual([failed.conversation.child.role_name, failed.conversation.messages.map(({ kind, text }) => [kind, text]), failed.parent], ["核对三个报价", [["notice", "核对三个报价\n只看华东"], ["assistant", "读不到"]], { title: "比价" }]);
  assert.match(failed.note!, /^本轮未完成：/u);
  assert.equal(failed.process.length, 1);
  assert.deepEqual(failed.reviews.map(({ review_id }) => review_id), ["mine"], "what this round of it asks, under the permissions of the conversation");
  assert.equal((await read({ state: "running", queued: true }, { phase: "starting" })).note, "排队中，轮到此子任务后将自动开始");
  assert.equal((await read({ task: "" })).conversation.child.role_name, "核查员", "what it was told cannot be vouched for: it is named by its role");
});
