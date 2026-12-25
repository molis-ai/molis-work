import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { requestData } from "./coding-request-data.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { openWait, type AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { delegationStateOf, delegationViewOf, isDelegation, letterBody } from "../plugins/native/coding/dist/delegation-view.js";
import { holdReason, waitViewOf, wakeBodyOf, waitingFor, type CodingWaitView } from "../plugins/native/coding/dist/waits.js";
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

test("a wait that is over goes on to the next round with how things stand and the original task", () => {
  const woke = wakeBodyOf(view({}, {}), { actor_id: "web-user", origin_run_id: "registered", origin_task: "修复登录", model: "m" });
  assert.equal((woke as Record<string, unknown>).model, "m");
  assert.equal((woke as Record<string, unknown>).resumes, "wait");
  assert.equal((woke as Record<string, unknown>).actor_id, undefined);
  const task = String((woke as Record<string, unknown>).task);
  assert.ok(task.startsWith("修复登录\n\n"));
  assert.deepEqual(requestData(task, "resume_event").conditions, [{ kind: "command", ref: "task-1", status: "satisfied" }]);
  const early = String((wakeBodyOf(view({ state: "waiting" }), { origin_run_id: "registered" }, true) as Record<string, unknown>).task);
  assert.equal(requestData(early, "resume_event").continued_by_person, true);
  // The wait's registering run is distinct from a continuation's later run.
  const packs = chinesePagePacks("coding");
  const missing = { code: "coding.invalid", text_key: "coding.server.start-unknown" };
  withPagePacks("zh", packs, () => {
    assert.throws(() => wakeBodyOf(view({}, { run_id: "other" }), { origin_run_id: "other" }), missing);
    assert.throws(() => wakeBodyOf(view({ run_id: undefined }), {}), missing);
  });
  // An app wait uses its own queued start, irrespective of the last agent round.
  const app = wakeBodyOf(view({ by: "app", run_id: undefined }, {}), { origin_run_id: "other" }, false, { body: { task: "下一件" } });
  assert.deepEqual(app, { task: "下一件", queued_wait_id: "w1" });
});

test("a wait that did not succeed, or needs checking after a restart, is held for the person; the page shows what it waits for", () => {
  assert.match(holdReason(view({ state: "failed", by: "app" }, { state: "blocked" })) ?? "", /没有完成/);
  assert.match(holdReason(view({ state: "expired", conditions: [{ ...command, kind: "envelope", label: "会话「A」的答复" }] }, { state: "blocked" })) ?? "", /会话「A」的答复等到期限也没有结果/);
  assert.match(holdReason(view({ state: "needs-reconciliation" }, { state: "needs-reconciliation" })) ?? "", /重启后结果需要核对/);
  assert.match(holdReason(view({}, { auto: false })) ?? "", /等你决定/);
  // It may go on by itself, but its start was refused: the person decides, and is told when it stopped for having gone on alone too long.
  assert.match(holdReason(view({}, { reason: { code: "agent.session_unknown" } })) ?? "", /自动开始没有成功/);
  assert.match(holdReason(view({}, { reason: { code: "agent.auto_round_cap" } })) ?? "", /连着自动做了 50 轮/);
  assert.equal(holdReason(view({}, {})), undefined);
  assert.equal(waitingFor(view({ conditions: [{ ...command, kind: "envelope" }] }).wait), "reply");
  assert.equal(waitingFor(view({ by: "app" }).wait), "work");
  // Over and taken up (or given up), it no longer holds the session.
  assert.equal(openWait(view({}, { state: "started" })), undefined);
  assert.equal(openWait(view({ state: "cancelled" }, { state: "cancelled" })), undefined);
  assert.ok(openWait(view({ state: "waiting" }, { state: "armed" })));
  assert.deepEqual(waitViewOf(view({ state: "waiting" }), "等你决定"), { wait_id: "w1", after_title: "后台命令 构建结束", waiting_for: "command", reason: "等构建结束", at: "2026-09-28T02:00:00.000Z", note: "等你决定" });
});

test("a wait keeps the original's material receipts and adds only the new event, whereas an app queue forwards its request", () => {
  const words = "📮 要求\n\n";
  const original = joinMaterialText(words, fencedMaterialText({ source: "supplement", selection: "资料" }));
  const last = { origin_run_id: "registered", origin_task: original.text, origin_material_notice_offsets: original.material_notice_offsets };
  const next = wakeBodyOf(view({}, {}), last);
  assert.ok("task" in next);
  const offset = original.text.length + 2;
  assert.deepEqual(next.material_notice_offsets, [words.length, offset]);
  assert.equal(next.task.slice(offset).split("\n")[0], MATERIALS_NOTICE.body);
  assert.equal(requestData(next.task, "resume_event").event, "wait");
  const queued = { task: original.text, material_notice_offsets: original.material_notice_offsets };
  assert.deepEqual(wakeBodyOf(view({ by: "app" }), last, false, { body: queued }), { ...queued, queued_wait_id: "w1" });
});

test("a resumed external check keeps its state and reason without recycling a local caption as evidence", () => {
  const requests = ["文件已经写入", "The file was written", "書き込み済み"].map(note => {
    const waiting = view({ reason: "Watch my file", conditions: [{
      kind: "external", ref: "molis.file-present@1", label: note, last: { ...command.last, note },
    }] }, {});
    const next = wakeBodyOf(waiting, { origin_run_id: "registered", origin_task: "Use the final value." });
    assert.ok("task" in next);
    assert.ok(!next.task.includes(note));
    return requestData(next.task, "resume_event");
  });
  for (const data of requests) {
    assert.equal(data.reason, "Watch my file");
    assert.deepEqual(data.conditions, [{ kind: "external", ref: "molis.file-present@1", status: "satisfied" }]);
    assert.deepEqual(data, requests[0]);
  }
});
