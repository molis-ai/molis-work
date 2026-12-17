import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import { noticeText, savedText } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { AssistantFollowUp } from "@molis-ai/molis-work-contracts/services/assistant";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText, LocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, sameLocalTimeLater } from "../apps/local-host/dist/assistant/assistant-service.js";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_FOLLOW_UP_ACTIONS, registerAssistantRuleActions } from "../apps/local-host/dist/assistant/assistant-rule-actions.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}
function reply(text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("a standing request is kept by Prologue's durable queue: it runs once per due time, a busy work skips, a missed time is reported and not replayed", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-followups-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const requests: any[] = [];
  let hold: Promise<void> | null = null;
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(text), async (_url: unknown, init: RequestInit) => { if (hold) await hold; requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array))); return reply("今天完成了三件事。"); }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-followups-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai" }, "web-user");
  const schedule = adapter.schedule!;
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    const sent = await service.send({ text: "帮我跟进今天的工作", request_id: "req-followups-1" }, { project_ref: project });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "first round");
    // Added the way the Assistant adds it: through its own action, attached to the work its round acts for.
    const actions = new ActionService();
    registerAssistantRuleActions(actions, () => service, home);
    const due = new Date(Date.now() + 700);
    await actions.invoke({ actor_id: "web-user", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: [], audit_actor_id: `assistant:${sent.work.work_id}` },
      ASSISTANT_FOLLOW_UP_ACTIONS.add, { text: "汇总今天的进展", at: due.toISOString(), repeat: "daily", label: "每天六点汇总" });
    const [followUp] = service.followUps.list(sent.work.work_id);
    const key = `fu-${followUp!.followup_id}-${due.getTime()}`;
    assert.deepEqual([schedule.find(key)?.kind, schedule.find(key)?.state], ["assistant.follow-up", "queued"], "the time lives in the runtime's queue");

    const second = await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "timed round").catch(error => {
      throw new Error(`Timed round did not finish: ${JSON.stringify({ task: schedule.find(key), last: service.followUps.list(sent.work.work_id)[0]?.last })}`, { cause: error });
    });
    assert.match(second.rounds[1]!.text, /每天六点汇总.*汇总今天的进展/);
    assert.deepEqual(store.rounds(sent.work.work_id).map(round => round.written_by ?? "person"), ["person", "host"], "a timed round is marked as the Host's words when it is written");
    const after = service.followUps.list(sent.work.work_id)[0]!;
    assert.equal(after.last?.outcome, "started");
    assert.equal(after.first_at, due.toISOString());
    assert.equal(after.next_at, new Date(due.getTime() + 86_400_000).toISOString(), "tomorrow at the same time");
    assert.equal(schedule.find(`fu-${after.followup_id}-${due.getTime() + 86_400_000}`)?.state, "queued", "and that time is queued");
    assert.equal(schedule.find(key)?.state, "done");
    // The same due time scheduled again is the same task: it does not run twice.
    await schedule.enqueue({ key, session_id: sent.work.session_id!, kind: "assistant.follow-up", payload: { followup_id: after.followup_id }, due_at: due.toISOString() });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await service.read(sent.work.work_id)).rounds.length, 2);

    // The Host was not running at a due time: when the queue hands it over hours late, it is reported, not replayed.
    const late = new Date(Date.now() - 2 * 3600_000);
    store.followUps.save("web-user", { ...after, next_at: late.toISOString() });
    const before = requests.length;
    await service.notices.attachSchedule();
    const missed = await until(() => service.followUps.list(sent.work.work_id)[0]!.last?.outcome === "missed" ? service.followUps.list(sent.work.work_id)[0] : undefined, "missed");
    assert.equal(requests.length, before, "a missed time starts nothing late");
    assert.equal((await service.read(sent.work.work_id)).rounds.length, 2);
    assert.match(noticeText(service.notices.notices(null).find(notice => notice.work_id === sent.work.work_id && /错过/.test(noticeText(notice)))!), /错过了「每天六点汇总」/);
    assert.ok(Date.parse(missed!.next_at!) > Date.now(), "the next time is in the future");
    await assert.rejects(service.followUps.save({ work_id: sent.work.work_id, text: "x", at: "2026-09-01T00:00:00.000Z", label: "过去" }), { code: "assistant.invalid", text_key: "workbench.assistant.error.schedule-time" });
    // Decision 91: what the person asks a timed round to do, and what they call it, are kept as written, including when the request exceeds one inline context item.
    const long = `每天看一眼 🟢\n${"细节🟢\n".repeat(6_000)}到此为止`, longLabel = `每天看一眼 🟢${"说法".repeat(200)}`;
    const kept = await service.followUps.save({ work_id: sent.work.work_id, text: `  ${long}  `, at: new Date(Date.now() + 3600_000).toISOString(), label: longLabel });
    assert.deepEqual([kept.text, kept.label], [long, longLabel]);
    await service.followUps.remove(kept.followup_id);

    // The person is still in a round of this work when a time comes: this time is skipped, not queued behind it.
    t.signal.throwIfAborted();
    let release!: () => void;
    hold = new Promise(resolve => { release = resolve; });
    const releaseRound = () => { hold = null; release(); };
    t.signal.addEventListener("abort", releaseRound, { once: true });
    const checked = Promise.withResolvers<void>(), next = Promise.withResolvers<void>();
    const send = service.send.bind(service);
    const pause = t.mock.method(service, "send", async (...args: Parameters<typeof send>) => {
      if (args[1].schedule_label) { checked.resolve(); await next.promise; }
      return send(...args);
    });
    try {
      // The clock saw an idle work. A human message wins the race before the due request reaches dispatch.
      const racing = await service.followUps.save({ work_id: sent.work.work_id, text: "SCHEDULED_ONLY_17", at: new Date(Date.now() + 450).toISOString(), label: "待执行" });
      await checked.promise;
      await service.send({ work_id: sent.work.work_id, text: "再补一句", request_id: "req-followups-2" }, {});
      await until(async () => (await service.read(sent.work.work_id)).work.state === "running", "the person's round");
      next.resolve();
      const late = await until(() => service.followUps.list(sent.work.work_id).find(item => item.followup_id === racing.followup_id && item.last), "skipped after the work became busy");
      assert.deepEqual([late.last!.outcome, late.last!.detail], ["skipped", { owner: "workbench", key: "workbench.assistant-followup.busy" }]);
      const active = await service.read(sent.work.work_id);
      assert.ok(!active.rounds.at(-1)!.turns.some(turn => turn.kind === "user" && turn.text.includes("SCHEDULED_ONLY_17")));
      const soon = await service.followUps.save({ work_id: sent.work.work_id, text: "看一眼", at: new Date(Date.now() + 400).toISOString(), label: "一会儿看一眼" });
      const skipped = await until(() => service.followUps.list(sent.work.work_id).find(item => item.followup_id === soon.followup_id && item.last), "skipped");
      const last = skipped.last!;
      assert.deepEqual([last.outcome, last.detail, skipped.enabled], ["skipped", { owner: "workbench", key: "workbench.assistant-followup.busy" }, false]);
      assert.equal(savedText(last.detail, "zh"), "上一轮还没结束，这一轮未启动");
      assert.equal(savedText(last.detail, "en"), "The previous turn was still running, so this turn did not start.");
    } finally {
      next.resolve(); pause.mock.restore();
      t.signal.removeEventListener("abort", releaseRound);
      releaseRound();
    }
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "the person's round ends");
    assert.equal(done.rounds.length, 3, "only the person's own round ran");
    assert.ok(!JSON.stringify(requests).includes("SCHEDULED_ONLY_17"));
    assert.equal(done.queued_inputs?.length ?? 0, 0);

    // A time that came while no runner was attached (the Host still starting) is decided when it attaches: on time
    // enough it runs, otherwise it is reported as missed — never left silently undone.
    const orphan = await service.followUps.save({ work_id: sent.work.work_id, text: "迟到的一次", at: new Date(Date.now() + 60_000).toISOString(), label: "没接上的一次" });
    const orphanKey = `fu-${orphan.followup_id}-${Date.parse(orphan.next_at!)}`;
    await schedule.cancel(orphanKey);
    store.followUps.save("web-user", { ...orphan, next_at: new Date(Date.now() - 3 * 3600_000).toISOString() });
    const staleKey = `fu-${orphan.followup_id}-${Date.parse(service.followUps.list(sent.work.work_id).find(item => item.followup_id === orphan.followup_id)!.next_at!)}`;
    // Simulate the queue having given up on it: a task under that key that already failed.
    const unhandled = schedule.handle("assistant.follow-up", async () => { throw new Error("没有处理者"); });
    await schedule.enqueue({ key: staleKey, session_id: sent.work.session_id!, kind: "assistant.follow-up", payload: { followup_id: orphan.followup_id }, due_at: new Date(Date.now() - 3 * 3600_000).toISOString(), max_attempts: 1 });
    await until(() => schedule.find(staleKey)?.state === "failed", "the queue gave up");
    unhandled();
    const service2 = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai" }, "web-user");
    try {
      await service2.notices.attachSchedule();
      assert.equal(service2.followUps.list(sent.work.work_id).find(item => item.followup_id === orphan.followup_id)!.last?.outcome, "missed");
    } finally { service2.continuations.close(); }

    // Cancelling takes it out of the queue.
    const standing = service.followUps.list(sent.work.work_id).find(item => item.followup_id === after.followup_id)!;
    await service.followUps.remove(standing.followup_id);
    assert.equal(schedule.find(`fu-${standing.followup_id}-${Date.parse(standing.next_at!)}`)?.state, "cancelled");
    assert.equal(service.followUps.list(sent.work.work_id).some(item => item.followup_id === standing.followup_id), false);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("BSH-09 a daily time keeps the person's wall-clock time across a daylight-saving change", () => {
  // The next Sunday skips 02:30, but Monday must return to the requested hour.
  const first = Date.parse("2027-03-13T10:30:00.000Z"), zone = "America/Los_Angeles";
  const sunday = sameLocalTimeLater(first, 1, zone);
  assert.equal(new Date(sameLocalTimeLater(sunday, 1, zone, first)).toISOString(), "2027-03-15T09:30:00.000Z");
  // 2026-10-31 18:00 PDT; clocks go back on 2026-11-01, so the next six o'clock is 18:00 PST (02:00Z).
  assert.equal(new Date(sameLocalTimeLater(Date.parse("2026-11-01T01:00:00.000Z"), 1, "America/Los_Angeles")).toISOString(), "2026-11-02T02:00:00.000Z");
  assert.equal(new Date(sameLocalTimeLater(Date.parse("2026-11-01T01:23:45.678Z"), 1, "America/Los_Angeles")).toISOString(), "2026-11-02T02:23:45.678Z");
  assert.equal(new Date(sameLocalTimeLater(Date.parse("2026-09-29T10:00:00.000Z"), 7, "Asia/Shanghai")).toISOString(), "2026-10-06T10:00:00.000Z");
  assert.equal(new Date(sameLocalTimeLater(Date.parse("2026-09-29T10:00:00.000Z"), 1, "Not/AZone")).toISOString(), "2026-09-30T10:00:00.000Z", "an unknown zone falls back to 24 hours");
});

test("archiving a work puts its timed rounds away: queued times are cancelled, a time that still arrives starts nothing, and a round in progress blocks it", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-followups-archive-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const requests: any[] = [];
  let hold: Promise<void> | null = null;
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(text), async (_url: unknown, init: RequestInit) => { if (hold) await hold; requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array))); return reply("好的。"); }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-followups-archive-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai" }, "web-user");
  const schedule = adapter.schedule!;
  let release: (() => void) | undefined;
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    const sent = await service.send({ text: "帮我跟进今天的工作", request_id: "req-followups-archive-1" }, { project_ref: project });
    const workId = sent.work.work_id;
    await until(async () => (await service.read(workId)).work.state === "completed", "first round");
    const due = new Date(Date.now() + 1500);
    const standing = await service.followUps.save({ work_id: workId, text: "汇总今天的进展", at: due.toISOString(), repeat: "daily", label: "每天汇总" });
    const key = `fu-${standing.followup_id}-${due.getTime()}`;
    assert.equal(schedule.find(key)?.state, "queued");

    // A round of this work is under way: it is stopped first, not archived out from under.
    hold = new Promise(resolve => { release = resolve; });
    await service.send({ work_id: workId, text: "再补一句", request_id: "req-followups-archive-2" }, {});
    await until(async () => (await service.read(workId)).work.state === "running", "a round in progress");
    await assert.rejects(service.archive(workId, true), (error: unknown) => error instanceof ActionError && error.code === "assistant.state" && error.kind === "conflict" && error.text_key === "workbench.assistant.error.archive-running");
    assert.equal(store.get("web-user", workId).archived, false);
    hold = null; release!();
    await until(async () => (await service.read(workId)).work.state === "completed", "that round ends");

    // Archived: its timed rounds are put away with it — the queued time is cancelled and the follow-up says why.
    const archived = await service.archive(workId, true);
    assert.equal(archived.archived, true);
    const away = service.followUps.list(workId)[0]!;
    assert.deepEqual([away.enabled, away.next_at ?? null, away.last?.outcome, savedText(away.last?.detail)], [false, null, "skipped", "这项工作已归档，定时已停用"]);
    assert.equal(schedule.find(key)?.state, "cancelled");
    await assert.rejects(service.followUps.save({ work_id: workId, text: "x", at: new Date(Date.now() + 60_000).toISOString(), label: "归档后" }), (error: unknown) => error instanceof ActionError && error.code === "assistant.state" && error.kind === "conflict");

    // A time that still reaches a work archived since (it was queued before the Host last started) starts nothing and is not repeated.
    const first = new Date(Date.now() + 300).toISOString();
    const straggler: AssistantFollowUp = { followup_id: "fu-straggler-1", work_id: workId, label: "漏网的一次", text: "不该运行", repeat: "daily", first_at: first, next_at: first,
      time_zone: "Asia/Shanghai", enabled: true, created_at: new Date().toISOString() };
    store.followUps.save("web-user", straggler);
    const stragglerKey = `fu-${straggler.followup_id}-${Date.parse(straggler.next_at!)}`;
    await schedule.enqueue({ key: stragglerKey, session_id: sent.work.session_id ?? store.get("web-user", workId).session_id!, kind: "assistant.follow-up",
      payload: { followup_id: straggler.followup_id }, due_at: straggler.next_at!, max_attempts: 1 });
    const settled = await until(() => service.followUps.list(workId).find(item => item.followup_id === straggler.followup_id && item.last), "the straggler is decided");
    assert.deepEqual([settled.last!.outcome, settled.enabled, settled.next_at ?? null], ["skipped", false, null]);
    // The decision is saved last in the run: once the queue holds the task as finished, nothing of it is left to start a round.
    await until(() => !["queued", "running"].includes(schedule.find(stragglerKey)?.state ?? "queued") || undefined, "the straggler's run has ended");
    assert.equal((await service.read(workId)).rounds.length, 2, "no timed round ran for the archived work");
    assert.equal(requests.length, 2);
  } finally { hold = null; release?.(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});
