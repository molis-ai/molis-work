import { pageText } from "./fixtures/page-text.js";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { draftText, LocalHost, LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { HISTORY_DIGEST_MARKER } from "@molis-ai/molis-work-plugin-coding";
import { agentHostCapabilities as agent, type AgentDraftTextRequest, type AgentDraftTextResult, type AgentRunView, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";

import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";
import { hostPluginPermits } from "./fixtures/plugin-permits.js";

const run = (index: number, task: string, over: Record<string, unknown> = {}) => ({
  ref: { session_id: "sdk", run_id: `r${index}` }, phase: "completed", started_at: "2026-09-26T00:00:00.000Z", ended_at: "2026-09-26T00:01:00.000Z",
  frozen: { role_id: "builder", model_id: "m", text_materials: [], model_context: { window_tokens: 100_000, prompt_includes_cache: false } },
  original_input: { written_by: "person", text: task },
  turns: [{ turn_id: "u", kind: "user", text: task, at: null }, { turn_id: "a", kind: "assistant", text: `第 ${index} 轮的结论`, at: null }],
  activity: [{ call_id: `edit-${index}`, name: "edit", activity_kind: "file-change", target: `src/f${index}.ts`, state: "completed", summary: "", at: null, output: "工具原文不带入" }],
  command_outputs: [], usage: { tokens: { input: 1000, output: 100 }, context: { tokens: 85_000, coverage: "reported" } }, awaiting_input: [],
  ...over,
}) as unknown as AgentRunView;

test("整理前面的对话由模型写摘要：接着上次的摘要写，宿主事实附在后面，用量计入会话；模型写不成时改用宿主记录并说明", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-history-summary-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "long", title: "长会话", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "long", "sdk", new Date().toISOString());
  const earlier: AgentRunView[] = [run(1, "给习惯加归档"), run(2, "周报跳过已归档的习惯")];
  const starts: AgentStartRequest[] = [], drafts: AgentDraftTextRequest[] = [];
  let draftFails = false;
  const summary = "\n```md\n给习惯加归档，让周报跳过已归档的习惯。\n```\n";
  // The draft is an action like every other the plugin calls (PG-035): served here by a provider on the project's action service.
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "agent-fixture", title: "Agent", kind: "system" }, definitions: [agent.draftText],
    handlers: [{ ...agent.draftText, handle: (_caller, input) => {
      drafts.push(structuredClone(input as AgentDraftTextRequest));
      if (draftFails) throw new ActionError("actions.timeout", "Summary draft timed out", { text_key: "common.error.timeout" });
      return { text: summary, truncated: drafts.length === 1, usage: { input: 5000, output: 400 } };
    } }] });
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: actions as unknown as ReturnType<typeof pluginActions>, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: earlier.map(item => item.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return earlier.find(item => item.ref.run_id === (args as any[])[1].run_id) as Output;
      if (definition.capability_id === agent.startRun.capability_id) {
        const request = structuredClone((args as any[])[1]) as AgentStartRequest; starts.push(request);
        return { ref: { session_id: "sdk", run_id: `r${earlier.length + 1}` }, frozen: { history: request.history } } as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  // The web server answers a request in the person's language (`runWithLocale`); the refusal the digest reports is read in it.
  const server = createServer((request, response) => { void runWithLocale("zh", () => handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host(), [agent.draftText]))).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const send = async (task: string, extra: Record<string, unknown> = {}) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long/runs`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ task, intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m", ...extra }) });
    return { status: result.status, body: await result.json() };
  };
  try {
    // The latest round ended with 85% of its window used: this round carries a digest, written by the round's own model.
    const refused = await send("plain", { material_notice_offsets: [0] });
    assert.equal(refused.status, 400);
    assert.deepEqual([drafts.length, starts.length], [0, 0], "the invalid start must not pay for the pending summary");
    const first = await send("把 unarchiveHabit 也补上");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.history, "digest");
    assert.deepEqual(first.body.digest, { source: "model", truncated: true, usage: { input: 5000, output: 400 } });
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]!.prompt, "coding.history-summary");
    assert.equal((drafts[0]! as { instructions?: unknown }).instructions, undefined, "fixed instructions are resolved by the Host's register");
    assert.deepEqual(drafts[0]!.model_selection, { provider_id: "p", model_id: "m" }, "the summary is written by the model the person chose for this round");
    assert.match(drafts[0]!.material, /Round 1 \(completed\)\n- Request: 给习惯加归档/);
    assert.ok(!drafts[0]!.material.includes("工具原文不带入"), "tool output is never material for the summary");
    const task = starts[0]!.task;
    assert.equal(starts[0]!.history, "digest");
    assert.ok(task.startsWith(HISTORY_DIGEST_MARKER + "Model-written summary of the first 2 rounds"), task.slice(0, 80));
    assert.ok(task.includes("\n\n" + summary + "\n\n"), "the model summary is carried verbatim");
    assert.match(task, /Files changed in rounds 1–2: src\/f1\.ts, src\/f2\.ts/);
    assert.ok(task.endsWith("把 unarchiveHabit 也补上"), "the round's own request comes last");

    // The next digest round builds on the summary that round carried instead of rereading every round.
    earlier.push(run(3, task, { frozen: { role_id: "builder", model_id: "m", text_materials: [], history: "digest", model_context: { window_tokens: 100_000, prompt_includes_cache: false } } }));
    const second = await send("再跑一遍测试");
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.digest.truncated, false);
    assert.match(drafts[1]!.material, /^Previous summary \(covering rounds 1–2\):\nModel-written summary of the first 2 rounds/);
    assert.match(drafts[1]!.material, /Round 3 \(completed\)\n- Request: 把 unarchiveHabit 也补上/);
    assert.ok(!/Round 1 \(completed\)/.test(drafts[1]!.material), "rounds the earlier summary covers are not reread");

    // When the model cannot write it, the Host's own record-based digest carries the round and the page is told why.
    draftFails = true;
    const third = await send("收尾");
    assert.equal(third.status, 200, JSON.stringify(third.body));
    assert.deepEqual(third.body.digest, { source: "records", truncated: false, problem: pageText("zh", "coding")("common.error.timeout") });
    assert.ok(starts[2]!.task.startsWith(HISTORY_DIGEST_MARKER + "Host record-based account of the first 3 rounds"));

    // What the summaries cost is the session's: two calls, counted in its usage beside the rounds.
    const read = await (await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long?window=20`)).json();
    // ARCV-24: both model-written digests contribute to this session, independently of its round count.
    assert.equal(read.runs.find((item: AgentRunView) => item.ref.run_id === "r3").round.digest.truncated, true);
    assert.deepEqual(read.usage_total.digests, { calls: 2, tokens: { input: 10_000, output: 800 } });
    assert.deepEqual(read.usage_total.tokens, { input: 3 * 1000 + 10_000, output: 3 * 100 + 800 }, "the budget counts the summaries too");
    assert.equal(read.usage_total.rounds, 3, "a summary is not a round");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("a round whose digest the model is still writing runs beside the project's queue, and a call withdrawn meanwhile starts nothing", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-digest-queue-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "long", title: "长会话", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "long", "sdk", new Date().toISOString());
  const earlier: AgentRunView[] = [run(1, "给习惯加归档"), run(2, "周报跳过已归档的习惯")];
  const starts: AgentStartRequest[] = [];
  let gate = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>(), modelFails = false;
  // The project's own line, as the Host has it: the plugin's actions run through it like every other action.
  // A Home-less Host's own permission chain (113 P 0a): Coding is enabled in its space, so its draft call reaches the Host (PW-6).
  const permits = hostPluginPermits("4195638c-0ef3-4d89-9f95-e97baad5e8c8");
  const localHost = new LocalHost<object>({ runtimeFactory: { open: () => ({}), close: () => {} }, pluginPermits: permits.pluginPermits });
  const reference = { project_id: DEMO_PROJECT_ID, storage_key: `memory:${DEMO_PROJECT_ID}` };
  const ping = { capability_id: "fixture.queue.ping", operation: "command" as const, action: { title: "ping", description: "a serial command of the same project", kind: "operation" as const, effect: "local_write" as const,
    scope: "project" as const, audiences: ["user" as const], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
  localHost.actionRegistry(reference).registerProvider({ provider: { provider_id: "fixture", title: "Fixture", kind: "system" }, definitions: [ping], handlers: [{ ...ping, handle: () => ({}) }] });
  // The draft is the Host's action (PG-035), registered on its action seam like the composition root registers it.
  localHost.registerAction(agent.draftText, async () => {
    asked.resolve(); await gate.promise;
    if (modelFails) throw new ActionError("actions.timeout", "Summary draft timed out", { text_key: "common.error.timeout" });
    return { text: "1. 目标与要求：给习惯加归档。", truncated: false, usage: { input: 5000, output: 400 } };
  });
  // The page's own request can be cancelled: the signal reaches the action's call context.
  let cancel = new AbortController();
  const actions = { registry: localHost.actionRegistry(reference), project_id: DEMO_PROJECT_ID, client: { ...localHost.actionClient(reference),
    invoke: (caller: ActionCallContext, capability: ActionReference, input: unknown) => localHost.actionClient(reference).invoke({ ...caller, signal: cancel.signal }, capability, input) } };
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: actions as unknown as ReturnType<typeof pluginActions>, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: earlier.map(item => item.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return earlier.find(item => item.ref.run_id === (args as any[])[1].run_id) as Output;
      if (definition.capability_id === agent.startRun.capability_id) {
        const request = structuredClone((args as any[])[1]) as AgentStartRequest; starts.push(request);
        return { ref: { session_id: "sdk", run_id: `r${earlier.length + 1}` }, frozen: { history: request.history } } as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host(), [agent.draftText])).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const send = async (task: string) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long/runs`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ task, intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" }) });
    return { status: result.status, body: await result.json() };
  };
  const caller = { actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  const pinged = () => Promise.race([localHost.actionClient(reference).invoke(caller, ping, {}).then(() => "answered"), new Promise<string>(resolve => setTimeout(resolve, 1_000, "stuck behind the digest"))]);
  try {
    // The latest round ended with 85% of its window used, so this round first has the model write the digest.
    const sending = send("把 unarchiveHabit 也补上");
    await asked.promise;
    assert.equal(await pinged(), "answered", "another command of the project is not kept waiting for the model");
    gate.resolve();
    const done = await sending;
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.history, "digest"); assert.equal(starts.length, 1);

    // The call is cancelled while the model is still writing: nothing is recorded and no round starts.
    gate = Promise.withResolvers<void>(); asked = Promise.withResolvers<void>(); cancel = new AbortController();
    const usageBefore = JSON.stringify((await (await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long?window=20`)).json()).usage_total.digests);
    const withdrawn = send("再跑一遍测试");
    await asked.promise;
    cancel.abort();
    gate.resolve();
    const refused = await withdrawn;
    assert.notEqual(refused.status, 200, JSON.stringify(refused.body));
    assert.equal(starts.length, 1, "a call that no longer stands starts no round");
    cancel = new AbortController();
    const usageAfter = JSON.stringify((await (await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long?window=20`)).json()).usage_total.digests);
    assert.equal(usageAfter, usageBefore, "the model's cost is not recorded for a call that was withdrawn");

    // The model cannot write the digest and the call is withdrawn meanwhile: the Host's record-based digest does not carry a
    // round for a call that no longer stands. Without the recheck the failed model call fell straight through to starting it.
    gate = Promise.withResolvers<void>(); asked = Promise.withResolvers<void>(); cancel = new AbortController(); modelFails = true;
    const failing = send("收尾");
    await asked.promise;
    cancel.abort();
    gate.resolve();
    const refusedAfterFailure = await failing;
    assert.notEqual(refusedAfterFailure.status, 200, JSON.stringify(refusedAfterFailure.body));
    assert.equal(starts.length, 1, "a withdrawn call starts no round when the model fails either");

    // The same failure for a call that still stands is not an error: the record-based digest carries the round.
    gate = Promise.withResolvers<void>(); asked = Promise.withResolvers<void>(); cancel = new AbortController();
    const standing = send("收尾");
    await asked.promise;
    gate.resolve();
    const carried = await standing;
    assert.equal(carried.status, 200, JSON.stringify(carried.body));
    assert.equal(carried.body.digest.source, "records"); assert.equal(starts.length, 2);
  } finally { gate.resolve(); await new Promise<void>(resolve => server.close(() => resolve())); await localHost.close(); permits.close(); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});

// Batch 109 (install means grant, user decision 2026-11-28): Coding's install holds model:invoke from the one consent at install, and a
// start of the Host's build holds every permission it declares again (install means grant), so there is no product path that switches it
// off. The case that switched it off in the install record and expected the two drafts refused has no such path any more; what stays is
// that Coding, as installed, drafts both: the commit message and the digest of earlier rounds.
test("PG035-07 Coding holds model:invoke as installed, so its commit and history drafts run and the rest of Coding works", { timeout: 30_000 }, async t => {
  const runtime = await modelRuntimeFixture(t);
  const value = { title: "补上归档", bullets: ["保留原记录", "周报跳过归档项"] };
  const json = JSON.stringify(value);
  let modelText = json;
  let hostReply: AgentDraftTextResult | undefined;
  runtime.answer(async () => ({ text: modelText }));
  const root = mkdtempSync(join(tmpdir(), "coding-draft-grant-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "long", title: "长会话", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "long", "sdk", new Date().toISOString());
  const inDirectory = (index: number, task: string, path: string): AgentRunView => {
    const view = run(index, task);
    return { ...view, frozen: { ...view.frozen, directory: { canonical_path: path, realpath_verified: true } } };
  };
  const earlier = [inDirectory(1, "给习惯加归档", root), inDirectory(2, "周报跳过已归档的习惯", root)];
  const starts: AgentStartRequest[] = [], drafts: AgentDraftTextRequest[] = [];
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "agent-fixture", title: "Agent", kind: "system" }, definitions: [agent.draftText],
    handlers: [{ ...agent.draftText, handle: async (_caller, input) => {
      const request = input as AgentDraftTextRequest;
      drafts.push(structuredClone(request));
      // The probe owns its instruction and provider. Coding supplies the output schema to the real Host draft action.
      hostReply = await draftText({ homeDirectory: runtime.home }, { ...request, prompt: runtime.probe.instruction.prompt_id, model_selection: runtime.selection }, { plugin: { plugin_id: runtime.probe.id, declaration: runtime.probe.definition } });
      return hostReply;
    } }] });
  // Each round wrote one file and the write was applied: what a commit message is drafted from.
  const applied = (view: AgentRunView) => [{ request: { reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install" }, id: `review-${view.ref.run_id}`, version: "proposal-1" }, review_id: `review-${view.ref.run_id}`, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", run: view.ref, kind: "text-edit",
    document: { kind: "text-edit", target_path: `src/f-${view.ref.run_id}.ts`, exists: true, before_text: "a\n", after_text: "b\n" }, requested_at: "2026-09-26T00:00:00.000Z" },
    receipt: { review_id: `review-${view.ref.run_id}`, status: "approved", decided_by: "web-user", decided_at: "2026-09-26T00:00:30.000Z", note: null, effect_settled: true, effect_error: null } }];
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: actions as unknown as ReturnType<typeof pluginActions>, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: earlier.map(item => item.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return earlier.find(item => item.ref.run_id === (args as [unknown, { run_id: string }])[1].run_id) as Output;
      if (definition.capability_id === agent.readRunReviews.capability_id) return applied(earlier.find(item => item.ref.run_id === (args as [unknown, { run_id: string }])[1].run_id)!) as Output;
      if (definition.capability_id === agent.startRun.capability_id) {
        const request = structuredClone((args as [unknown, AgentStartRequest])[1]); starts.push(request);
        return { ref: { session_id: "sdk", run_id: `r${earlier.length + 1}` }, frozen: { history: request.history } } as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host(), [agent.draftText])).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long`;
  const post = async (path: string, body: unknown) => {
    const result = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: result.status, body: await result.json() };
  };
  const commitDraft = () => post("/runs/r2/commit-draft", {});
  const round = (task: string) => post("/runs", { task, intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" });
  try {
    // Granted (a fresh bundled install holds every permission it declares): the commit message is drafted.
    const granted = await commitDraft();
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(drafts.length, 1);

    assert.equal(granted.body.message, "补上归档\n\n- 保留原记录\n- 周报跳过归档项");
    assert.ok(typeof drafts[0]?.output === "object" && drafts[0].output.name);
    assert.deepEqual(granted.body.rounds, [1, 2]);
    assert.ok(drafts[0].material.includes("f-r1.ts"));
    earlier[0] = inDirectory(1, "另一个仓库的修改", join(root, "other"));
    modelText = "提交建议：\n" + json + "\n请审阅。";

    // Restarted, the Host's build still holds model:invoke: no start leaves it off.
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    const again = await commitDraft();
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(drafts.length, 2);
    assert.deepEqual(again.body.rounds, [2]);
    assert.ok(drafts[1]!.material.includes("f-r2.ts"));
    assert.ok(!drafts[1]!.material.includes("另一个仓库") && !drafts[1]!.material.includes("f-r1.ts"));
    assert.equal(hostReply?.json_invalid, true);
    assert.equal(again.body.message, modelText);
    assert.equal(again.body.json_invalid, true);
    assert.equal(again.body.truncated, false);
    modelText = JSON.stringify({ title: "草稿", bullets: "要点" });
    const sibling = inDirectory(1, "独立工作树的修改", root);
    earlier[0] = { ...sibling, frozen: { ...sibling.frozen, directories: { directories_revision: "one", default: "work",
      read_write: ["work"], read: [], execution: { kind: "worktree", worktree_id: "sibling" } } } };
    const worktree = await commitDraft();
    assert.equal(worktree.body.message, modelText, "a wrong field type also keeps the paid reply");
    assert.deepEqual(worktree.body.rounds, [2]);
    modelText = JSON.stringify({ title: "只有标题", bullets: [] });
    earlier[0] = inDirectory(1, "给习惯加归档", root);
    const original = earlier[1]!;
    earlier[1] = inDirectory(2, "详细说明".repeat(14_525), root);
    const large = await commitDraft();
    assert.equal(large.body.message, "只有标题");
    assert.ok(drafts.at(-1)!.material.includes("f-r1.ts"));
    assert.deepEqual(large.body.rounds, [1, 2], "report only the rounds that reached the model");
    earlier[1] = original;
    modelText = "接着上次的归档工作。";
    const coding = pluginInstallRecords(store.db).list().find(record => record.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8" && record.state !== "uninstalled");
    assert.ok(coding?.grants.includes("model:invoke"), "a start of the Host's build holds every permission it declares");
    // The digest of earlier rounds is drafted too; the round starts.
    const drafted = await round("把 unarchiveHabit 也补上");
    assert.equal(drafted.status, 200, JSON.stringify(drafted.body));
    assert.equal(drafted.body.digest.problem, undefined, JSON.stringify(drafted.body.digest));
    assert.equal(starts.length, 1);
    // The rest of Coding works as before.
    const read = await fetch(`${base}?window=20`);
    assert.equal(read.status, 200);
    assert.equal((await read.json()).usage_total.rounds, 2);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});
