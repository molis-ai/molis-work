import assert from "node:assert/strict";
import test from "node:test";
import { openWait, type AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { withRound } from "../plugins/native/coding/dist/rounds.js";
import { holdReason, waitViewOf, waitingFor, type CodingWaitView } from "../plugins/native/coding/dist/waits.js";
import { chinesePagePacks, withPagePacks } from "./fixtures/page-text-packs.js";

const command = { kind: "command" as const, ref: "task-1", label: "后台命令 构建结束", last: { status: "satisfied" as const, at: "2026-09-28T03:00:00.000Z" } };
const view = (wait: Partial<AgentCollaborationWait>, continuation?: Partial<NonNullable<CodingWaitView["continuation"]>>): CodingWaitView => ({
  session_id: "rt-a",
  wait: { wait_id: "w1", session_id: "rt-a", run_id: "registered", for_rounds: ["registered"], taskboard_id: "b1", node_id: "session", by: "agent", reason: "等构建结束", mode: "all", until: "success", on_failure: "block",
    deadline_at: "2026-10-05T02:00:00.000Z", conditions: [command], state: "satisfied", created_at: "2026-09-28T02:00:00.000Z", ...wait },
  ...(continuation ? { continuation: { taskboard_id: "b1", node_id: "session", session_id: "rt-a", request_key: "b1.w1", state: "eligible", auto: true, ...continuation } } : {}),
});

test("a wait that did not succeed, or needs checking after a restart, is held for the person; the page shows what it waits for", () => {
  withPagePacks("zh", chinesePagePacks("coding"), () => {
    assert.match(holdReason(view({ state: "failed", by: "app" }, { state: "blocked" })) ?? "", /未完成/);
    assert.match(holdReason(view({ state: "expired", conditions: [{ ...command, kind: "envelope", label: "会话「A」的答复" }] }, { state: "blocked" })) ?? "", /会话「A」的答复已超时且未返回结果/);
    assert.match(holdReason(view({ state: "needs-reconciliation" }, { state: "needs-reconciliation" })) ?? "", /重启后结果需要核对/);
    assert.match(holdReason(view({}, { auto: false })) ?? "", /等待你决定/);
    // It may go on by itself, but its start was refused: the person decides, and is told when it stopped for having gone on alone too long.
    assert.match(holdReason(view({}, { reason: { code: "agent.session_unknown" } })) ?? "", /未能自动开始/);
    assert.equal(holdReason(view({}, { reason: { code: "agent.model_missing", note: "没有可用的模型" } })), "未能自动开始：没有可用的模型");
    assert.match(holdReason(view({}, { reason: { code: "agent.auto_round_cap" } })) ?? "", /连续自动执行 50 轮/);
    assert.equal(holdReason(view({}, {})), undefined);
    assert.equal(waitingFor(view({ conditions: [{ ...command, kind: "envelope" }] }).wait), "reply");
    assert.equal(waitingFor(view({ by: "app" }).wait), "work");
    // Over and taken up (or given up), it no longer holds the session.
    assert.equal(openWait(view({}, { state: "started" })), undefined);
    assert.equal(openWait(view({ state: "cancelled" }, { state: "cancelled" })), undefined);
    assert.ok(openWait(view({ state: "waiting" }, { state: "armed" })));
    assert.deepEqual(waitViewOf(view({ state: "waiting" })), { wait_id: "w1", after_title: "后台命令 构建结束", waiting_for: "command", reason: "等构建结束", at: "2026-09-28T02:00:00.000Z" });
    // A session of another tool (115-12): the page says which, when it was last looked at, and has where it opens.
    const session = { surface: "sessions", id: "xs_1" }, outside = { ...command, ref: "xs_1", label: "Claude Code「复现导出乱码」", session, last: { ...command.last, at: "2026-12-30T06:32:00.000Z" } };
    const waited = waitViewOf(view({ state: "waiting", conditions: [outside] }));
    assert.deepEqual([waited.waiting_for, waited.after_title, waited.session, waited.looked_at], ["tool", "Claude Code「复现导出乱码」", session, "2026-12-30T06:32:00.000Z"]);
    const multiAny = waitViewOf(view({ state: "waiting", mode: "any", conditions: [command, { ...command, ref: "task-2", label: "会话「B」" }] }));
    assert.equal(multiAny.after_title, "后台命令 构建结束、会话「B」 中的任一项");
  });
});

test("a round the platform started reads as what it is before Coding has written it down: it serves the task of the round before, and none where that only asked a question again", () => {
  const kept = new Map<string, object>([["round:s:first", { request: "修复登录", origin_task: "修复登录" }], ["round:s:again", { request: "请 AI 重新问", origin_task: "请 AI 重新问", replay: { reask: {} } }]]);
  const context = { services: { storage: { get: (key: string) => kept.has(key) ? JSON.stringify(kept.get(key)) : null } } } as never;
  const read = (goes_on: string | undefined, run_id: string) => withRound(context, { ref: { session_id: "s", run_id: "next" }, turns: [{ kind: "user", text: "FACTS" }],
    frozen: { ...(goes_on ? { goes_on } : {}), continued_from: { session_id: "s", run_id }, directories: { default: "w", execution: { kind: "worktree", worktree_id: "t" } } } } as never).round;
  withPagePacks("zh", chinesePagePacks("coding"), () => {
    assert.deepEqual(read("wait", "first"), { request: "修复登录", origin_task: "修复登录", resumes: "wait", in_worktree: true, replay: { opening: { text: "FACTS" } } });
    const answered = read("answer", "again")!;
    assert.deepEqual([answered.resumes, answered.replay, answered.request === "请 AI 重新问", answered.request.length > 0], ["parked_question_answered", { unavailable: true }, false, true]);
    assert.equal(read(undefined, "first"), undefined, "one the person started has the record its start wrote, or none");
    kept.set("round:s:next", { request: "写下的", origin_task: "写下的" });
    assert.equal(read("wait", "first")!.request, "写下的", "what was written down stands");
  });
});
