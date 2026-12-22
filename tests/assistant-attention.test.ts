import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantFollowUp, AssistantRule } from "@molis-ai/molis-work-contracts/services/assistant";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { installHostUiText, LocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, holdingRule } from "../apps/local-host/dist/assistant/assistant-service.js";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ASSISTANT_FOLLOW_UP_ACTIONS, ASSISTANT_RULE_ACTIONS, registerAssistantRuleActions } from "../apps/local-host/dist/assistant/assistant-line-actions.js";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

const rule = (partial: Partial<AssistantRule>): AssistantRule => ({ rule_id: "r", kind: "quiet", surfaces: [], except: [], label: "规则", enabled: true, created_at: "2026-09-28T00:00:00.000Z", ...partial });

test("rules hold notices exactly as written: where, which kinds still come through, and a pause everywhere", () => {
  const writing = rule({ rule_id: "writing", surfaces: [PAGES_PLUGIN_ID], except: ["failed"], label: "写文档时不提醒，失败除外" });
  assert.equal(holdingRule([writing], "completed", PAGES_PLUGIN_ID)?.rule_id, "writing");
  assert.equal(holdingRule([writing], "failed", PAGES_PLUGIN_ID), undefined, "a failure still comes through");
  assert.equal(holdingRule([writing], "completed", CODING_PLUGIN_ID), undefined, "elsewhere the rule does not apply");
  assert.equal(holdingRule([writing], "completed", null), undefined);
  const pause = rule({ rule_id: "pause", kind: "pause", until: "2999-01-01T00:00:00.000Z", except: ["failed"] });
  assert.equal(holdingRule([pause], "needs-decision", CODING_PLUGIN_ID)?.rule_id, "pause");
  assert.equal(holdingRule([rule({ surfaces: [] })], "result", GOALS_PLUGIN_ID)?.rule_id, "r", "a quiet rule with no surfaces is quiet everywhere");
});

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

test("a round that finishes while the person is elsewhere raises one notice; their rule holds it where it applies; nothing repeats", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-attention-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const modelEndpoint = await loopbackModel(t, async () => { await gate; return reply(); });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-attention-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  try {
    service.followUps.saveRule({ kind: "quiet", surfaces: [PAGES_PLUGIN_ID], except: ["failed"], label: "写文档时不提醒，失败除外" });
    const sent = await service.send({ text: "整理一下", request_id: "req-attention-1" }, { project_ref: project });
    await service.list();
    assert.deepEqual(service.notices.notices(PAGES_PLUGIN_ID), [], "a running round raises nothing");
    release();
    await until(async () => (await service.list()).find(work => work.work_id === sent.work.work_id)?.state === "completed", "completion");
    const onPages = service.notices.notices(PAGES_PLUGIN_ID);
    assert.equal(onPages.length, 1);
    assert.equal(onPages[0]!.kind, "completed");
    assert.deepEqual(onPages[0]!.held, { rule_id: service.followUps.rules()[0]!.rule_id, kind: "quiet", label: "写文档时不提醒，失败除外" }, "on Pages the person's rule holds it");
    assert.equal(service.notices.notices(CODING_PLUGIN_ID)[0]!.held, undefined, "elsewhere it comes through");
    await service.list(); await service.list();
    assert.equal(service.notices.notices(CODING_PLUGIN_ID).length, 1, "seeing the same state again raises nothing more");
    // A temporary pause holds it everywhere; removing the pause leaves the long-term rule as it was.
    const [, pause] = service.followUps.saveRule({ kind: "pause", surfaces: [], except: ["failed"], until: new Date(Date.now() + 3600_000).toISOString(), label: "这次先别提醒" });
    assert.equal(service.notices.notices(CODING_PLUGIN_ID)[0]!.held?.label, "这次先别提醒");
    service.followUps.removeRule(pause!.rule_id);
    assert.equal(service.notices.notices(CODING_PLUGIN_ID)[0]!.held, undefined);
    assert.equal(service.notices.notices(PAGES_PLUGIN_ID)[0]!.held?.label, "写文档时不提醒，失败除外");
    assert.equal(service.notices.settleNotices({ work_id: sent.work.work_id }, "seen"), 1);
    assert.deepEqual(service.notices.notices(CODING_PLUGIN_ID), [], "seen is settled");
    assert.throws(() => service.followUps.saveRule({ kind: "pause", surfaces: [], except: [], label: "没有结束时间" }), { code: "assistant.invalid", text_key: "workbench.assistant.error.pause-until" });
    // The words are display only (CQ §8 R4): a rule without them is kept, told apart by its kind, and named from it.
    const unnamed = service.followUps.saveRule({ kind: "quiet", surfaces: [PAGES_PLUGIN_ID], except: [], label: "  " }).at(-1)!;
    assert.deepEqual([unnamed.kind, unnamed.label], ["quiet", undefined]);
    service.followUps.removeRule(unnamed.rule_id);
    // Decision 91: the person's words for a rule are kept as written, however long.
    const said = `写文档时不提醒 🟢\n${"除非很急".repeat(200)}`;
    const rule = service.followUps.saveRule({ kind: "quiet", surfaces: [PAGES_PLUGIN_ID], except: [], label: ` ${said} ` }).at(-1)!;
    assert.equal(rule.label, said);
    service.followUps.removeRule(rule.rule_id);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("a new work whose round fails at once, before anything looked, still raises its failure; a quiet rule with the failure exception lets it through", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-attention-fail-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  // The model cannot be reached: the round fails straight away (seen with an unreachable model address).
  const modelEndpoint = await loopbackModel(t, async () => { throw new TypeError("fetch failed"); });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-attention-fail-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  try {
    service.followUps.saveRule({ kind: "quiet", surfaces: [PAGES_PLUGIN_ID], except: ["failed"], label: "写文档时不提醒，失败除外" });
    const sent = await service.send({ text: "整理一下", request_id: "req-attention-fail" }, { project_ref: project });
    // Nothing reads the list while it runs; the first look finds it already failed.
    // The first look after it started finds it already failed (without a baseline at start, that look would raise nothing).
    await inAssistantPage("zh", async () => {
      await until(async () => (await service.read(sent.work.work_id)).work.state === "failed", "failure");
      await service.list();
    });
    const onPages = service.notices.notices(PAGES_PLUGIN_ID);
    assert.deepEqual(onPages.map(notice => [notice.kind, notice.held ?? null]), [["failed", null]], "the failure comes through, the rule's exception applies");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("the person's rules are the Assistant's own actions: found by agents, adding one is a change, the Host keeps it as written", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-rules-"));
  try {
    const actions = new ActionService();
    const service = new AssistantService(new AssistantStore(new DatabaseSync(":memory:")), { personalSpace, pages: async () => ["home", PAGES_PLUGIN_ID], host: async () => { throw new Error("not used"); }, authority: async () => { throw new Error("not used"); } }, "web-user");
    registerAssistantRuleActions(actions, () => service, home);
    const caller = { actor_id: "web-user", project_id: null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
    const found = actions.discover(caller).filter(view => view.provider.provider_id === "system.assistant.rules" && view.capability_id.startsWith("assistant.rules."));
    assert.deepEqual(found.map(view => [view.capability_id, view.operation]).sort(), [["assistant.rules.add", "command"], ["assistant.rules.list", "query"], ["assistant.rules.remove", "command"]]);
    const added = await actions.invoke(caller, ASSISTANT_RULE_ACTIONS.add, { kind: "quiet", surfaces: [PAGES_PLUGIN_ID], except: ["failed"], label: "写文档时不要提醒，失败除外" }) as { rules: AssistantRule[] };
    assert.deepEqual(added.rules.map(item => [item.kind, item.surfaces, item.except, item.label]), [["quiet", [PAGES_PLUGIN_ID], ["failed"], "写文档时不要提醒，失败除外"]]);
    await assert.rejects(actions.invoke(caller, ASSISTANT_RULE_ACTIONS.add, { kind: "sometimes", label: "x" }), /kind|规则/);
    const removed = await actions.invoke(caller, ASSISTANT_RULE_ACTIONS.remove, { rule_id: added.rules[0]!.rule_id }) as { rules: AssistantRule[] };
    assert.deepEqual(removed.rules, []);
  } finally { await rm(home, { recursive: true, force: true }); }
});

for (const change of ["cancelled", "withdrawn", "withdrawn and granted again", "loaded again by its provider"] as const) {
  test(`C-09 an attention rule whose call is ${change} while the pages are read is not saved; the next request is`, async t => {
    const home = await mkdtemp(join(tmpdir(), "molis-assistant-rule-held-")), db = new DatabaseSync(":memory:");
    t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
    const reading = Promise.withResolvers<void>(), read = Promise.withResolvers<void>(), cancel = new AbortController();
    const service = new AssistantService(new AssistantStore(db), { personalSpace, pages: async () => { reading.resolve(); await read.promise; return ["home", PAGES_PLUGIN_ID]; },
      host: async () => { throw new Error("not used"); }, authority: async () => { throw new Error("not used"); } }, "web-user");
    const actions = new ActionService(), permissions = testPermissionService();
    const register = () => registerAssistantRuleActions(actions, () => service, home), unregister = register();
    const key = { scopeKey: "home" as const, subjectKey: "assistant", capability: capability.action("assistant.rules.add") };
    const turn = (enabled: boolean) => permissions.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null },
      { scope: { kind: "home" }, subjectKey: key.subjectKey, capability: key.capability, enabled });
    // One request of the Assistant: it lives on the person's permission as it was when the request came in.
    const add = (signal?: AbortSignal) => {
      const withdrawn = permissions.revocationSignal(key);
      return actions.invoke({ actor_id: "web-user", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: [], ...(signal ? { signal } : {}),
        assert_authority_current: () => { if (withdrawn.aborted) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); } }, ASSISTANT_RULE_ACTIONS.add, { kind: "quiet", surfaces: [PAGES_PLUGIN_ID], label: "写文档时不要提醒" });
    };
    const written = () => Number(db.prepare("SELECT total_changes() AS n").get()!.n);
    const before = written(), adding = assert.rejects(add(cancel.signal), change === "cancelled" ? { name: "AbortError" }
      : { code: change === "loaded again by its provider" ? "actions.provider_changed" : "actions.forbidden" });
    await reading.promise;
    if (change === "cancelled") cancel.abort();
    else if (change === "loaded again by its provider") { unregister(); register(); }
    else { await turn(false); if (change === "withdrawn and granted again") await turn(true); }
    read.resolve();
    await adding;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(written(), before, "nothing was written after the call stopped counting");
    assert.deepEqual(service.followUps.rules(), []);
    const { rules } = await add() as { rules: AssistantRule[] };
    assert.deepEqual(rules.map(item => item.surfaces), [[PAGES_PLUGIN_ID]]);
  });
}

test("PG-036: the add action's page field names no plugin and fixes no list: the pages come from the installed plugins when a rule is written", () => {
  const field = (ASSISTANT_RULE_ACTIONS.add.action.input_schema.properties as Record<string, Record<string, unknown>>).surfaces!;
  assert.equal((field.items as Record<string, unknown>).enum, undefined, "the pages are not a fixed list in the contract");
  assert.doesNotMatch(JSON.stringify(field), /jelly|cognia|coding|dataset|lingguang|workflows/i, "no plugin is named in the field or its description");
});

test("RAC-1602 RAC-1603: adding a timed round outside a work and removing another work's timed round are the Assistant's own refusals, not internal failures", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-followup-refusals-"));
  try {
    const actions = new ActionService();
    const store = new AssistantStore(new DatabaseSync(":memory:"));
    const service = new AssistantService(store, { personalSpace, pages: async () => ["home", PAGES_PLUGIN_ID], host: async () => { throw new Error("not used"); }, authority: async () => { throw new Error("not used"); } }, "web-user");
    registerAssistantRuleActions(actions, () => service, home);
    const person = { actor_id: "web-user", project_id: null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
    // RAC-1602: a person, or an MCP client, calls "add a timed round" outside a work; the handler refuses before touching the service.
    const addError = await actions.invoke(person, ASSISTANT_FOLLOW_UP_ACTIONS.add, { text: "提醒我看一眼", at: new Date(Date.now() + 3_600_000).toISOString(), label: "一小时后" })
      .then(() => null, (error: unknown) => error);
    const added = actionErrorResponse(addError);
    assert.equal(added.status, 400, JSON.stringify(added.body));
    assert.equal(added.body.code, "assistant.invalid");
    assert.equal(added.body.text_key, "workbench.assistant.error.schedule-work");
    // RAC-1603: one work's round cannot cancel another work's timed round; both records stay.
    const followUp = (followupId: string, workId: string): AssistantFollowUp => ({ followup_id: followupId, work_id: workId, label: "定时", text: "做点事", repeat: "none", first_at: "2026-10-29T00:00:00.000Z",
      time_zone: "Asia/Tokyo", enabled: true, created_at: "2026-10-28T00:00:00.000Z" });
    store.followUps.save("web-user", followUp("fu-a", "work-a"));
    store.followUps.save("web-user", followUp("fu-b", "work-b"));
    const worker = { ...person, audit_actor_id: "assistant:work-a" };
    const removeError = await actions.invoke(worker, ASSISTANT_FOLLOW_UP_ACTIONS.remove, { followup_id: "fu-b" }).then(() => null, (error: unknown) => error);
    const removed = actionErrorResponse(removeError);
    assert.equal(removed.status, 404, JSON.stringify(removed.body));
    assert.equal(removed.body.code, "assistant.not_found");
    assert.equal(removed.body.text_key, "workbench.assistant.error.schedule-gone");
    assert.deepEqual(store.followUps.list("web-user").map(item => item.followup_id).sort(), ["fu-a", "fu-b"], "the refused removal keeps both timed rounds");
    // The same round still cancels its own work's timed round.
    const own = await actions.invoke(worker, ASSISTANT_FOLLOW_UP_ACTIONS.remove, { followup_id: "fu-a" }) as { followups: AssistantFollowUp[] };
    assert.deepEqual(own.followups, []);
    assert.deepEqual(store.followUps.list("web-user").map(item => item.followup_id), ["fu-b"]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("P1-10 / localhost-05 assistant attention rules persist past 50 without silently dropping rule #1", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, {
    personalSpace,
    pages: async () => ["home", PAGES_PLUGIN_ID],
    host: async () => new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }) }),
    authority: async () => { throw new Error("unused"); },
    projectTitle: async () => "项目",
  }, "web-user");
  let rules: ReturnType<typeof service.followUps.saveRule> = [];
  for (let i = 1; i <= 55; i += 1) {
    rules = service.followUps.saveRule({ kind: "quiet", surfaces: [PAGES_PLUGIN_ID], except: [], label: `规则 ${i}` });
  }
  assert.equal(rules.length, 55, "51st-55th attention rules must not silently evict older rules");
  assert.equal(rules[0]?.label, "规则 1");
  assert.equal(rules[54]?.label, "规则 55");
});
