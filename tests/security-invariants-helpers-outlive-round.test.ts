/**
 * A helper the AI sent off in the background works on after the reply that sent it is over, for as long as the work it belongs to is allowed, and its end
 * has the conversation go on: in the Assistant and in Coding, as the app is put together (specs/work-line/contract-design.md §9).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isAskedEachUse, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { finishSteps } from "./fixtures/board-report.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { OPENS_UNFILED } from "./fixtures/memory-card-opening.js";
import { asked, changeMemoryPrefsByPage } from "./fixtures/memory-prefs.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { freely } from "./fixtures/work-lifetimes.js";

for (const who of ["the Assistant", "Coding"] as const) test(`S-agent-handout a helper goes on through all its steps after the reply that sent it is over, and the conversation goes on with what it found: ${who}`, { timeout: 180_000 }, async t => {
  const over = Promise.withResolvers<void>(), refused: string[] = [];
  t.after(() => over.resolve());
  let helper = 0, stepped = false, sent = false;
  const back: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_THE_FIGURES") && !said.includes("WRITE_THE_REPORT")) {
      if (++helper === 1) await over.promise;
      return helper < 4 ? cogniaScriptedResponse({ name: "find-capabilities", input: {} }) : cogniaScriptedResponse(undefined, "March is right.");
    }
    if (!said.includes("WRITE_THE_REPORT")) return cogniaScriptedResponse(undefined, "Nothing to do.");
    if (said.includes("March is right")) { back.push(request); const next = who === "Coding" ? finishSteps(request.messages) : undefined; return next ? cogniaScriptedResponse(next) : cogniaScriptedResponse(undefined, "Written."); }
    const why = /Take up a step for this with board-open first[^"\\]*/u.exec(said)?.[0];
    if (why && !stepped) { stepped = true; refused.push(why); return cogniaScriptedResponse({ name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } }); }
    if (!sent || why && !said.includes("sub-")) { sent = true; return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of March.", idempotencyKey: "figures", background: true } } }); }
    return cogniaScriptedResponse(undefined, "The helper is on it.");
  }, { memoryExtractAside: true });
  const project = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const coding = async (task: string) => {
    const { session } = (await f.call<{ session: { session_id: string } }>(project, sessions, {})).body;
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${sessions}/${session.session_id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return started.body.run.ref.session_id;
  };
  const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue"), runs = async (session_id: string) => {
    const view = await adapter().readSession({ runtime_id: "prologue", session_id });
    return Promise.all(view.runs.map(run => adapter().read(run)));
  };
  let session: string;
  if (who === "Coding") session = await coding("WRITE_THE_REPORT");
  else {
    // The project knows of something: what a reply is shown of it is held as long as anything is still sent for that reply.
    await coding("SAY_HELLO");
    await until(async () => (await f.call<{ states: Array<{ state: string }> }>(project, "/api/knowledge/states")).body.states.some(one => one.state === "ready"));
    const { body } = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text: "WRITE_THE_REPORT", request_id: randomUUID(), workspace_id: f.workspaceId });
    session = await until(async () => (await f.call<{ work: { session_id?: string } }>(project, `/api/assistant/works/${body.work.work_id}`, undefined, "zh")).body.work.session_id);
  }
  await until(async () => (await runs(session))[0]?.ended_at && helper === 1);
  over.resolve();
  const next = await until(async () => { const all = await runs(session); return all[1]?.ended_at ? all : undefined; });
  assert.deepEqual([next.map(run => run.phase), helper], [["completed", "completed"], 4]);
  assert.ok(back.length, "the conversation is told what it found");
  // The Assistant's rounds always stand on a step of their work. Coding's holds one only once it takes one up, which is what would wait for the helper.
  assert.equal(refused.length, who === "Coding" ? 1 : 0);
});

test("P1-5: revoking a plugin grant after the parent round ends stops an outliving background helper", { timeout: 180_000 }, async t => {
  const over = Promise.withResolvers<void>();
  t.after(() => over.resolve());
  let helper = 0, stepped = false, sent = false;
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_THE_FIGURES") && !said.includes("WRITE_THE_REPORT")) {
      if (++helper === 1) await over.promise;
      return cogniaScriptedResponse(undefined, "Should not complete after revocation.");
    }
    if (!said.includes("WRITE_THE_REPORT")) return cogniaScriptedResponse(undefined, "Nothing to do.");
    const why = /Take up a step for this with board-open first[^"\\]*/u.exec(said)?.[0];
    if (why && !stepped) { stepped = true; return cogniaScriptedResponse({ name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } }); }
    if (!sent || why && !said.includes("sub-")) { sent = true; return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of March.", idempotencyKey: "figures-revoke", background: true } } }); }
    return cogniaScriptedResponse(undefined, "The helper is on it.");
  }, { memoryExtractAside: true });
  const project = f.project.project_id, codingId = builtinPluginUuid("coding"), sessions = `/api/plugins/${codingId}/sessions`;
  const { session } = (await f.call<{ session: { session_id: string } }>(project, sessions, {})).body;
  const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${sessions}/${session.session_id}/runs`, { task: "WRITE_THE_REPORT", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const runSessionId = started.body.run.ref.session_id;
  const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const runs = async () => {
    const view = await adapter().readSession({ runtime_id: "prologue", session_id: runSessionId });
    return Promise.all(view.runs.map(run => adapter().read(run)));
  };
  const parent = await until(async () => { const all = await runs(); return all[0]?.ended_at && helper === 1 ? all[0] : undefined; });
  assert.equal(parent.phase, "completed");

  // Revoke a non-delegation grant for Coding AFTER the parent round has ended.
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, permissions: [] as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project };
  const codingSubject = subjectKeyOf({ kind: "plugin", pluginUuid: codingId });
  const grants = await f.host.permissions!.service.listGrants(person, { subjectKey: codingSubject });
  const target = grants.items.find(grant => grant.subjectKey === codingSubject && !grant.capability.startsWith("delegation:") && !isAskedEachUse(grant.capability));
  assert.ok(target, "Coding has an active non-delegation grant to revoke");
  await f.host.permissions!.service.revoke(person, target.grantId);

  let lastSubs: unknown;
  try {
    const stopped = await until(async () => {
      const subs = await adapter().subagents!.list(parent.ref);
      lastSubs = { target: { cap: target.capability, scope: target.scope, subject: target.subjectKey }, subs: subs.map(s => ({ id: s.subagent_id, state: s.state, error: s.error_code })) };
      const sub = subs[0];
      return sub && !["queued", "running", "awaiting_approval", "awaiting_input"].includes(sub.state) ? sub : undefined;
    }).catch(error => { throw new Error(`${error instanceof Error ? error.message : String(error)}: ${JSON.stringify(lastSubs)}`); });
    assert.notEqual(stopped.state, "completed", "revocation must stop the outliving helper instead of letting it complete");
  } finally {
    over.resolve();
  }
  assert.equal(helper, 1, "revoked helper must not execute further model turns");
  assert.equal((await runs()).length, 1, "revoked helper must not trigger a continuation round");
});

test("P1-5 & P2-1: a queued clone helper starting after the parent round ends keeps its tail instructions and memory authority", { timeout: 180_000 }, async t => {
  const holdFirst = Promise.withResolvers<void>();
  t.after(() => holdFirst.resolve());
  const firstRequests: CodingProviderRequest[] = [], secondRequests: CodingProviderRequest[] = [];
  let delegated = 0;
  const f = await codingProductHost(t, async request => {
    const toolNames = request.tools?.map(tool => tool.name) ?? [];
    if (!toolNames.length || (toolNames.length === 1 && toolNames[0] === "submit_answer")) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("FIRST_MARCH_HELPER") && !said.includes("WRITE_MARCH_REPORT")) {
      firstRequests.push(request);
      await holdFirst.promise;
      return cogniaScriptedResponse(undefined, "First helper done.");
    }
    if (said.includes("SECOND_MARCH_HELPER") && !said.includes("WRITE_MARCH_REPORT")) {
      return secondRequests.push(request) === 1 ? cogniaScriptedResponse(OPENS_UNFILED) : cogniaScriptedResponse(undefined, "Second helper saw the March rule.");
    }
    if (!said.includes("WRITE_MARCH_REPORT")) return cogniaScriptedResponse(undefined, "Nothing to do.");
    if (said.includes("Second helper saw the March rule")) return cogniaScriptedResponse(undefined, "All reported.");
    if (delegated === 0) {
      delegated = 1;
      return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "FIRST_MARCH_HELPER check March figures rule.", idempotencyKey: "first-helper", background: true } } });
    }
    if (delegated === 1) {
      delegated = 2;
      return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "SECOND_MARCH_HELPER check March figures rule.", idempotencyKey: "second-helper", background: true } } });
    }
    return cogniaScriptedResponse(undefined, "Both helpers are on it.");
  }, { memoryExtractAside: true });
  const project = f.project.project_id;
  await changeMemoryPrefsByPage(asked(f, project), "project", "reviewed");
  assert.equal((await f.call(project, "/api/memory/items", { spaces: [project], text: "March figures rule: VERIFY_TAX_LEDGER_2026" })).status, 200);
  const prefs = f.host.assistantStore!().preferences;
  prefs.set(LOCAL_PERSON_ACTOR_ID, "budgets", JSON.stringify({ ...prefs.budgets(LOCAL_PERSON_ACTOR_ID), activeDelegations: 1 }));

  const { body } = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text: "WRITE_MARCH_REPORT: check March figures rule", request_id: randomUUID(), workspace_id: f.workspaceId }, "zh");
  const session = await until(async () => (await f.call<{ work: { session_id?: string } }>(project, `/api/assistant/works/${body.work.work_id}`, undefined, "zh")).body.work.session_id);
  const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const runs = async () => {
    const view = await adapter().readSession({ runtime_id: "prologue", session_id: session });
    return Promise.all(view.runs.map(run => adapter().read(run)));
  };
  let lastState: unknown;
  const parent = await until(async () => {
    const all = await runs();
    lastState = { phases: all.map(r => [r.phase, r.ended_at, r.stop_reason, r.error_code]), delegated, first: firstRequests.length, second: secondRequests.length };
    return all[0]?.ended_at && firstRequests.length === 1 ? all[0] : undefined;
  }).catch(error => { throw new Error(`${error instanceof Error ? error.message : String(error)}: ${JSON.stringify(lastState)}`); });
  assert.equal(parent.phase, "completed");
  assert.equal(secondRequests.length, 0, "second helper must still be queued when the parent round finishes");

  // Release the first helper so the queued second helper begins AFTER the parent round has ended.
  holdFirst.resolve();
  const next = await until(async () => { const all = await runs(); return all[1]?.ended_at ? all : undefined; });
  assert.deepEqual(next.map(run => run.phase), ["completed", "completed"]);
  assert.equal(secondRequests.length, 2);
  const systemBlocks = (req: CodingProviderRequest | undefined) => Array.isArray(req?.system) ? req.system.map(part => part.text ?? "") : [req?.system ?? ""];
  const firstBlocks = systemBlocks(firstRequests[0]), secondBlocks = systemBlocks(secondRequests[0]);
  assert.ok((firstBlocks[0] ?? "").length > 0, "first helper received its frozen instructions from attachChildTail");
  assert.equal(secondBlocks[0], firstBlocks[0], "queued helper starting after parent round ends keeps identical attachChildTail static instructions");
  assert.match(secondBlocks.join("\n"), /## Task board/, "queued helper keeps task-board instructions from attachChildTail");
  assert.match(JSON.stringify(secondRequests[1]), /VERIFY_TAX_LEDGER_2026/, "outliving clone helper looks project memory up after parent round ends without memory_read_changed");
});

test("P1-5: narrowing a work delegation after the parent round ends stops an actively running outliving Assistant helper", { timeout: 180_000 }, async t => {
  const over = Promise.withResolvers<void>();
  t.after(() => over.resolve());
  let helper = 0, sent = false;
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_DELEGATION_REVOKE") && !said.includes("START_DELEGATION_REVOKE")) {
      if (++helper === 1) await over.promise;
      return cogniaScriptedResponse(undefined, "Should not complete after delegation narrowed.");
    }
    if (!said.includes("START_DELEGATION_REVOKE")) return cogniaScriptedResponse(undefined, "Nothing to do.");
    if (!sent) {
      sent = true;
      return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "CHECK_DELEGATION_REVOKE of March.", idempotencyKey: "figures-work-revoke", background: true } } });
    }
    return cogniaScriptedResponse(undefined, "The helper is on it.");
  }, { memoryExtractAside: true });
  const project = f.project.project_id;
  const { body } = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text: "START_DELEGATION_REVOKE", request_id: randomUUID(), workspace_id: f.workspaceId }, "zh");
  const session = await until(async () => (await f.call<{ work: { session_id?: string } }>(project, `/api/assistant/works/${body.work.work_id}`, undefined, "zh")).body.work.session_id);
  const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const runs = async () => {
    const view = await adapter().readSession({ runtime_id: "prologue", session_id: session });
    return Promise.all(view.runs.map(run => adapter().read(run)));
  };
  const parent = await until(async () => { const all = await runs(); return all[0]?.ended_at && helper === 1 ? all[0] : undefined; });
  assert.equal(parent.phase, "completed");

  // The work ends after the parent's round is over, while the helper is still at it.
  const { agentHost } = ensureSystemAgentService(f.host, f.home), lifetimes = agentHost.workLifetimes("prologue")!;
  const { owner } = await adapter().readSession({ runtime_id: "prologue", session_id: session });
  const subject = { actor_id: owner.actor_id, project_id: owner.project_id, work: { owner_id: owner.plugin_id, id: body.work.work_id },
    executor: { plugin_id: owner.plugin_id, install_id: owner.install_id, installation_generation: owner.install_id, role_id: parent.frozen.role_id } };
  const open = await lifetimes.read(subject);
  assert.equal(open?.lifecycle, "open");
  await lifetimes.beginEnd(subject, open.epoch, "stopped", freely);

  try {
    const stopped = await until(async () => {
      const subs = await adapter().subagents!.list(parent.ref);
      const sub = subs[0];
      return sub && !["queued", "running", "awaiting_approval", "awaiting_input"].includes(sub.state) ? sub : undefined;
    });
    assert.notEqual(stopped.state, "completed", "the end of the work must stop a helper that outlived the round");
  } finally {
    over.resolve();
  }
  assert.equal(helper, 1, "stopped helper must not execute further model turns");
  assert.equal((await runs()).length, 1, "stopped helper must not trigger a continuation round");
});
