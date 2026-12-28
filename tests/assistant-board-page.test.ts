// 115-2A: what the Assistant's page says of a step's doer and of a part that failed, and what 「接着做」 on its board sends.
import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRound, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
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

test("a part that failed says why on its own record", async () => {
  const { assistantWorkSubtaskSource } = assistantModule("../assistant-subtasks", page()) as {
    assistantWorkSubtaskSource(api: () => Promise<unknown>, storage: object): { read(target: string, signal: AbortSignal): Promise<{ view: { status: { label: string } } }> } };
  const said = async (more: Partial<AssistantRound>) => {
    const view: AssistantWorkView = { ...assistantViewFixtures.failed, work: { ...assistantWorkFixture, state: "failed" }, rounds: [{ ...round!, phase: "failed", ...more }] };
    const storage = { load: async () => null, read: async () => null, get: async () => null, save: async () => {}, flush: async () => {} };
    return (await assistantWorkSubtaskSource(async () => ({ view, binding: { work_id: "current", run: { run_id: round!.run_id } } }), storage).read(JSON.stringify(["work", "current"]), new AbortController().signal)).view.status.label;
  };
  assert.equal(await said({ stop_reason: "模型服务没有回应" }), "本轮未完成：模型服务没有回应");
  assert.equal(await said({}), "失败", "no reason on record: only that it failed");
});

test("the way to where a part is done stands however it stands, and what was asked of it reads as that", async () => {
  const { assistantWorkSubtaskSource } = assistantModule("../assistant-subtasks", page()) as {
    assistantWorkSubtaskSource(api: () => Promise<unknown>, storage: object, details: undefined, page: object): { read(target: string, signal: AbortSignal): Promise<{ view: { summary: string; messages: { role: string }[]; actions: { id: string }[] } }> } };
  const read = async (phase: AssistantRound["phase"]) => {
    const executor = { kind: "plugin", plugin_id: "coding", title: "Coding", session_id: "c1" }, session = { relation: "session", subject: { kind: "coding_session", id: "c1" }, title: "通知", state: "current", open: { surface: "coding", id: "c1" } };
    const view = { ...assistantViewFixtures.failed, work: { ...assistantWorkFixture, executor, delegated_by: { work_id: "w0", title: "开会", acceptance: "通知发出去了" } }, objects: [session], rounds: [{ ...round!, phase, written_by: "host" }] };
    const storage = { load: async () => null, read: async () => null, get: async () => null, save: async () => {}, flush: async () => {} };
    return (await assistantWorkSubtaskSource(async () => ({ view, binding: { work_id: "current", run: { run_id: round!.run_id } } }), storage, undefined, { openSession() {}, activityLine: () => "" }).read(JSON.stringify(["work", "current"]), new AbortController().signal)).view;
  };
  const unknown = await read("reconcile-required");
  assert.deepEqual(Array.from(unknown.actions, one => one.id), ["open-session"], "nothing that changes it before it is known");
  assert.deepEqual(Array.from((await read("completed")).actions, one => one.id), ["open-session", "take-back"]);
  assert.equal(unknown.summary, "完成标准：通知发出去了");
  assert.equal(unknown.messages[0]!.role, "notice", "the brief is the AI's, never the person's own words");
});
