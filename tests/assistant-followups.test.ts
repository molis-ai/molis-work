import { toldNow } from "./fixtures/told-now.js";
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
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { HostAssistantService as AssistantService } from "../apps/local-host/dist/assistant/assistant-host-service.js";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_FOLLOW_UP_ACTIONS, registerAssistantRuleActions } from "../apps/local-host/dist/assistant/assistant-line-actions.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { dueClock, minuteClock } from "./fixtures/due-clock.js";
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

test("a standing request waits in the platform's registry: it runs once per due time, a busy work skips, a missed time is reported and not replayed", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-followups-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const requests: any[] = [];
  let hold: Promise<void> | null = null;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => { if (hold) await hold; requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array))); return reply("今天完成了三件事。"); }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-followups-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:")), time = minuteClock(), now = time.now, clock = dueClock({ live: true, now });
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai", due: clock.port }, "web-user", now);
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    const sent = await service.send({ text: "帮我跟进今天的工作", request_id: "req-followups-1" }, { project_ref: project });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "first round");
    // Added the way the Assistant adds it: through its own action, attached to the work its round acts for.
    const actions = new ActionService();
    registerAssistantRuleActions(actions, () => service);
    const caller = { actor_id: "web-user", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: [], audit_actor_id: `assistant:${sent.work.work_id}` } as const;
    // A millisecond timestamp mistaken for a delay can be a valid JS Date outside the registry's format.
    await assert.rejects(actions.invoke(caller, ASSISTANT_FOLLOW_UP_ACTIONS.add, { text: "核对场地费", label: "稍后", after_seconds: 1_800_000_000_000 }),
      { code: "assistant.invalid", text_key: "workbench.assistant.error.schedule-time" });
    assert.deepEqual(service.followUps.list(sent.work.work_id), []);
    assert.deepEqual(clock.entries(), []);
    assert.equal(await service.notices.attachSchedule(), true);
    // Set up the next whole minute after the initial turn, however long that turn took.
    const due = time.toMinute(2_000);
    await actions.invoke(caller,
      ASSISTANT_FOLLOW_UP_ACTIONS.add, { text: "汇总今天的进展", at: due.toISOString(), repeat: { unit: "day", every: 1 }, label: "每天六点汇总" });
    const [followUp] = service.followUps.list(sent.work.work_id);
    const waiting = () => clock.entries().map(entry => [entry.entry_key, entry.due_at]);
    assert.deepEqual(waiting(), [[followUp!.followup_id, due.toISOString()]], "the time lives in the platform's registry, under the work's project");

    const second = await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "timed round").catch(error => {
      throw new Error(`Timed round did not finish: ${JSON.stringify({ waiting: waiting(), last: service.followUps.list(sent.work.work_id)[0]?.last })}`, { cause: error });
    });
    assert.match(second.rounds[1]!.text, /每天六点汇总.*汇总今天的进展/);
    assert.deepEqual(store.rounds(sent.work.work_id).map(round => round.written_by ?? "person"), ["person", "host"], "a timed round is marked as the Host's words when it is written");
    const after = service.followUps.list(sent.work.work_id)[0]!;
    assert.equal(after.last?.outcome, "started");
    assert.equal(after.next_at, new Date(due.getTime() + 86_400_000).toISOString(), "tomorrow at the same time");
    await until(() => waiting()[0]?.[1] === after.next_at, "and that time is waited for");

    // The Host was not running at a due time: found hours late at the next start, it is reported, not replayed.
    const late = new Date(now().getTime() - 2 * 3600_000);
    store.followUps.save("web-user", { ...after, next_at: late.toISOString() });
    const before = requests.length;
    await service.notices.attachSchedule();
    const missed = await until(() => service.followUps.list(sent.work.work_id)[0]!.last?.outcome === "missed" ? service.followUps.list(sent.work.work_id)[0] : undefined, "missed");
    assert.equal(requests.length, before, "a missed time starts nothing late");
    assert.equal((await service.read(sent.work.work_id)).rounds.length, 2);
    assert.match(noticeText(toldNow(store.notices).find(notice => notice.work_id === sent.work.work_id && /错过/.test(noticeText(notice)))!), /原定 .* 的「每天六点汇总」已错过/);
    assert.ok(Date.parse(missed!.next_at!) > now().getTime(), "the next time is in the future");
    await assert.rejects(service.followUps.save({ work_id: sent.work.work_id, text: "x", at: "2026-09-01T00:00:00.000Z", label: "过去" }), { code: "assistant.invalid", text_key: "workbench.assistant.error.schedule-time" });
    // Decision 91: what the person asks a timed round to do, and what they call it, are kept as written, including when the request exceeds one inline context item.
    const long = `每天看一眼 🟢\n${"细节🟢\n".repeat(6_000)}到此为止`, longLabel = `每天看一眼 🟢${"说法".repeat(200)}`;
    const kept = await service.followUps.save({ work_id: sent.work.work_id, text: `  ${long}  `, at: new Date(now().getTime() + 3600_000).toISOString(), label: longLabel });
    assert.deepEqual([kept.text, kept.label], [long, longLabel]);
    await service.followUps.remove(kept.followup_id);

    const delay = { text: "核对场地费", label: "两分钟后", after_seconds: 120 };
    const previous = waiting();
    await assert.rejects(actions.invoke(caller, ASSISTANT_FOLLOW_UP_ACTIONS.add, { ...delay, at: due.toISOString() }), { code: "actions.input_invalid" });
    assert.deepEqual(waiting(), previous);
    await actions.invoke(caller, ASSISTANT_FOLLOW_UP_ACTIONS.add, delay);
    const added = service.followUps.list(sent.work.work_id).find(item => item.text === delay.text)!;
    assert.equal(Date.parse(added.next_at!) - Date.parse(added.created_at), 120_000);
    await service.followUps.remove(added.followup_id);

    // The person is still in a round of this work when a time comes: nothing starts over it, and the registry keeps the time to try again.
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
      const racing = await service.followUps.save({ work_id: sent.work.work_id, text: "SCHEDULED_ONLY_17", at: new Date(now().getTime() + 450).toISOString(), label: "待执行" });
      await checked.promise;
      await service.send({ work_id: sent.work.work_id, text: "再补一句", request_id: "req-followups-2" }, {});
      await until(async () => (await service.read(sent.work.work_id)).work.state === "running", "the person's round");
      next.resolve();
      const heldUp = () => clock.failures.filter(error => (error as ActionError).text_key === "workbench.assistant-followup.busy").length;
      const kept = (id: string) => { const item = service.followUps.list(sent.work.work_id).find(one => one.followup_id === id)!; return [item.enabled, item.last, waiting().some(([key]) => key === id)]; };
      await until(() => heldUp() === 1, "held up after the work became busy");
      assert.deepEqual(kept(racing.followup_id), [true, undefined, true]);
      await service.followUps.remove(racing.followup_id);
      const active = await service.read(sent.work.work_id);
      assert.ok(!active.rounds.at(-1)!.turns.some(turn => turn.kind === "user" && turn.text.includes("SCHEDULED_ONLY_17")));
      const soon = await service.followUps.save({ work_id: sent.work.work_id, text: "看一眼", at: new Date(now().getTime() + 400).toISOString(), label: "一会儿看一眼" });
      await until(() => heldUp() === 2, "held up by a round under way");
      assert.deepEqual(kept(soon.followup_id), [true, undefined, true]);
      await service.followUps.remove(soon.followup_id);
    } finally {
      next.resolve(); pause.mock.restore();
      t.signal.removeEventListener("abort", releaseRound);
      releaseRound();
    }
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "the person's round ends");
    assert.equal(done.rounds.length, 3, "only the person's own round ran");
    assert.ok(!JSON.stringify(requests).includes("SCHEDULED_ONLY_17"));
    assert.equal(done.queued_inputs?.length ?? 0, 0);

    // Cancelling takes its time out of the registry.
    const standing = service.followUps.list(sent.work.work_id).find(item => item.followup_id === after.followup_id)!;
    await service.followUps.remove(standing.followup_id);
    assert.ok(!waiting().some(([id]) => id === standing.followup_id));
    assert.equal(service.followUps.list(sent.work.work_id).some(item => item.followup_id === standing.followup_id), false);
  } finally { service.continuations.close(); await clock.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("archiving a work puts its timed rounds away: their times are let go, a time that still arrives starts nothing, and a round in progress blocks it", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-followups-archive-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const requests: any[] = [];
  let hold: Promise<void> | null = null;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(text), async (_url: unknown, init: RequestInit) => { if (hold) await hold; requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array))); return reply("好的。"); }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-followups-archive-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:")), clock = dueClock({ live: true });
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目", timeZone: "Asia/Shanghai", due: clock.port }, "web-user");
  let release: (() => void) | undefined;
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    const sent = await service.send({ text: "帮我跟进今天的工作", request_id: "req-followups-archive-1" }, { project_ref: project });
    const workId = sent.work.work_id;
    await until(async () => (await service.read(workId)).work.state === "completed", "first round");
    const due = new Date(Math.ceil((Date.now() + 5000) / 1000) * 1000);
    const standing = await service.followUps.save({ work_id: workId, text: "汇总今天的进展", at: due.toISOString(), repeat: { unit: "day", every: 1 }, label: "每天汇总" });
    assert.deepEqual(clock.entries().map(entry => entry.entry_key), [standing.followup_id]);

    // A round of this work is under way: it is stopped first, not archived out from under.
    hold = new Promise(resolve => { release = resolve; });
    await service.send({ work_id: workId, text: "再补一句", request_id: "req-followups-archive-2" }, {});
    await until(async () => (await service.read(workId)).work.state === "running", "a round in progress");
    await assert.rejects(service.archive(workId, true), (error: unknown) => error instanceof ActionError && error.code === "assistant.state" && error.kind === "conflict" && error.text_key === "workbench.assistant.error.archive-running");
    assert.equal(store.get("web-user", workId).archived, false);
    hold = null; release!();
    await until(async () => (await service.read(workId)).work.state === "completed", "that round ends");

    // Archived: its timed rounds are put away with it — its time is let go and the follow-up says why.
    const archived = await service.archive(workId, true);
    assert.equal(archived.archived, true);
    const away = service.followUps.list(workId)[0]!;
    assert.deepEqual([away.enabled, away.next_at ?? null, away.last?.outcome, savedText(away.last?.detail)], [false, null, "skipped", "这项工作已归档，定时跟进已停用。"]);
    assert.deepEqual(clock.entries(), []);
    await assert.rejects(service.followUps.save({ work_id: workId, text: "x", at: new Date(Date.now() + 60_000).toISOString(), label: "归档后" }), (error: unknown) => error instanceof ActionError && error.code === "assistant.state" && error.kind === "conflict");

    // A time that still reaches a work archived since (it was waited for before the Host last started) starts nothing and is not repeated.
    const first = new Date(Math.ceil((Date.now() + 300) / 1000) * 1000).toISOString();
    const straggler: AssistantFollowUp = { followup_id: "fu-straggler-1", work_id: workId, label: "漏网的一次", text: "不该运行", repeat: null, next_at: first,
      time_zone: "Asia/Shanghai", enabled: true, created_at: new Date().toISOString() };
    store.followUps.save("web-user", straggler);
    clock.port.register(project.project_id, { entry_key: straggler.followup_id, due_at: first });
    const settled = await until(() => service.followUps.list(workId).find(item => item.followup_id === straggler.followup_id && item.last), "the straggler is decided");
    assert.deepEqual([settled.last!.outcome, settled.enabled, settled.next_at ?? null], ["skipped", false, null]);
    // The decision is saved last in the run: once its entry is gone, nothing of it is left to start a round.
    await until(() => !clock.entries().length, "the straggler's run has ended");
    assert.equal((await service.read(workId)).rounds.length, 2, "no timed round ran for the archived work");
    assert.equal(requests.length, 2);
  } finally { hold = null; release?.(); service.continuations.close(); await clock.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});
