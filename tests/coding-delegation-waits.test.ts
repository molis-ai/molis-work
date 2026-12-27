import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { openWait, type AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { delegationStateOf, delegationViewOf, isDelegation, letterBody } from "../plugins/native/coding/dist/delegation-view.js";
import { withRound } from "../plugins/native/coding/dist/rounds.js";
import { holdReason, waitViewOf, waitingFor, type CodingWaitView } from "../plugins/native/coding/dist/waits.js";
import { chinesePagePacks, withPagePacks } from "./fixtures/page-text-packs.js";

const letter = (overrides: Partial<AgentSessionMessage>): AgentSessionMessage => ({
  message_id: "m1", audience: "people", kind: "request", from_session: "rt-a", to_session: "rt-b", body: JSON.stringify({ title: "写报告", task: "整理" }),
  state: "queued", sent_at_ms: Date.UTC(2026, 8, 28, 1), history: [], attachments: [], ...overrides,
} as AgentSessionMessage);

test("a delegation's state follows its letter: started means committing, and a cancel says how it ended", () => {
  assert.equal(delegationStateOf("queued", []), "received");
  assert.equal(delegationStateOf("accepted", [{ event: "accepted" } as never]), "accepted");
  assert.equal(delegationStateOf("accepted", [{ event: "accepted" } as never, { event: "started" } as never]), "committing");
  assert.equal(delegationStateOf("cancelled", [{ event: "rejected", state: "cancelled" } as never]), "rejected");
  assert.equal(delegationStateOf("cancelled", [{ event: "failed", state: "cancelled" } as never]), "failed");
  assert.equal(delegationStateOf("expired", []), "failed");
});

test("the delegation view names both ends as this project's sessions and counts every step as its revision", () => {
  const request = letter({ state: "accepted", attachments: [{ kind: "artifact", id: "f0f38a9e-64a9-5762-a537-4d3aab249d77" }] as never,
    history: [{ event: "sent", state: "queued", at_ms: 1, by: "u" }, { event: "accepted", state: "accepted", at_ms: 2, by: "u" }] as never });
  const reply = letter({ message_id: "r1", kind: "reply", in_reply_to: "m1", body: JSON.stringify({ kind: "changeset", run_id: "run-1", title: "改动" }),
    attachments: [{ kind: "artifact", id: "996e57fd-4971-5cde-8feb-944dc0ca0a14" }] as never, history: [{ event: "accepted", state: "accepted", at_ms: 3, by: "u" }] as never });
  assert.equal(isDelegation(request), true);
  assert.equal(isDelegation(reply), false);
  const sides = { codingOf: (runtime: string) => runtime === "rt-a" ? "coding-a" : null, sideOf: (id: string | null) => id && { session_id: id } };
  const view = withPagePacks("zh", chinesePagePacks("coding"), () => delegationViewOf(request, [request, reply], sides));
  assert.equal(view.from_session, "coding-a");
  assert.equal(view.to_session, null);
  assert.deepEqual(view.from, { session_id: "coding-a" });
  assert.deepEqual(view.materials, [{ version_uuid: "f0f38a9e-64a9-5762-a537-4d3aab249d77" }]);
  assert.equal(view.revision, 3);
  assert.equal(view.receipts[0]?.event, "submitted");
  assert.equal(view.deliveries[0]?.kind, "changeset");
  assert.equal(view.deliveries[0]?.state, "accepted");
  assert.deepEqual(letterBody(letter({ body: "not json" })), {});
});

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
