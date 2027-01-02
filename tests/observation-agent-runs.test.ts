import { codingWithChild } from "./fixtures/coding-child.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { declaredPrompts, agentPrompt, resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { PrologueAgentAdapter, type PrologueEvent, type PrologueRuntimePort } from "@molis-ai/molis-work-service-agent-host/testing";
import { actionSource, type AgentRunHandle, type AgentRunView, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationFactInput, type ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import { ObservationLayer, observationKeys, readRecords, snapshotText, withToolAttempt } from "@molis-ai/molis-work-service-observation";
import { assistantGateway, count, until, write } from "./fixtures/assistant-gateway.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse as scriptedReply } from "./fixtures/cognia-model-response.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { observationBlock } from "./fixtures/observation-block.js";
import { observationHome, person, pluginCaller } from "./fixtures/observation-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

installHostUiText();

// OCL-01, OCL-03, OCL-05, OCL-06 (specs/observation-collection/spec.md; contract-design §4): an Agent round is recorded by agent-host through the
// recorder the Host binds when the round starts, from the runtime's own events, joined to the call that started it. Real Node, HTTP and
// SQLite; the model's reply is scripted, so this is engineering evidence of what is recorded, not of model quality.

const project = "agent-records", plugin = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const owner = { project_id: project, plugin_id: plugin, install_id: "coding-install", actor_id: LOCAL_PERSON_ACTOR_ID };

async function finished(adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, handle: AgentRunHandle): Promise<AgentRunView> {
  const until = Date.now() + 15_000;
  for (;;) {
    const view = await adapter.read(handle.ref);
    if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason); return view; }
    if (Date.now() > until) assert.fail(`Run did not finish: ${view.phase}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const quoted = (id: string, read_revision: string) => ({ subject: { kind: "note", id }, pin: { mode: "current" as const, read_revision } });

async function round(t: test.TestContext, observeRun: (start: { owner: typeof owner; call_id?: string }) => ObservationRecorder | undefined) {
  const home = await mkdtemp(join(tmpdir(), "observation-agent-runs-")), received: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    received.push(Buffer.concat(chunks).toString("utf8"));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"model":"scripted","choices":[{"index":0,"delta":{"content":"Ready to "},"finish_reason":null}]}\n\n'
      + 'data: {"model":"scripted","choices":[{"index":0,"delta":{"content":"help."},"finish_reason":null}]}\n\n'
      + 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), observeRun,
    modelConfiguration: async () => ({ protocol: "openai-compatible", endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`, model: "scripted", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  t.after(async () => {
    await adapter.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  const session = await adapter.createSession({ ...owner, role_id: "reader", title: "Work records" });
  const skill = { source: { kind: "plugin" as const, plugin_id: plugin }, skill_id: "release-notes",
    install_id: owner.install_id };
  const handle = await adapter.start({ ...owner, session, role_id: "reader", task: "Summarise the release notes", skills: [skill],
    text_materials: [{ material_id: "m1", title: "Release notes", text: "v2: faster sync; fixed login", source_version_uuid: "e560a65c-956d-4321-b7e7-3b31fb123a47" },
      { material_id: "m2", title: "The plan", text: "Two sessions.", quotes: [quoted("plan", "3")], told_once: true }, { material_id: "m2-2", title: "The plan", text: "On Saturday.", quotes: [quoted("plan", "3")], told_once: true },
      { material_id: "m3", title: "A file by its size", text: "Gate: east.", quotes: [quoted("gate", "size:11")] },
      { material_id: "m4", title: "What there is", text: "plan, page", quotes: [quoted("plan", "3"), quoted("page", "1")] },
      { material_id: "m6", title: "What was worked on", text: "draft", quotes: [quoted("draft", "2")], lists: true }, { material_id: "m5", title: "What can be read", text: "notes.list", quotes: [actionSource({ capability_id: "notes.list", provider_id: plugin })] }],
    role: { role_id: "reader", execution: "read-only", host_tools: ["context-remaining"],
      prompts: [resolvedPrompt("reader.base", "Read carefully; answer in one line.")],
      skills: [{ ref: skill, name: "Release notes", tools: [], named: true, body: "Group the notes by area." }] } }, { call_id: "call-start-1" });
  return { home, handle, received, view: await finished(adapter, handle) };
}

test("OCL-01 OCL-03 OCL-05 OCL-06: an Agent round records its start, the prompt and Skill bodies it was sent, the full request the model received, the reply, usage with its model and its end, joined to the starting call", async t => {
  const secrets = new Map<string, string>(), layerHome = await mkdtemp(join(tmpdir(), "observation-agent-layer-"));
  const keys = observationKeys({ get: key => secrets.get(key) ?? null, createIfAbsent: (key, value) => { if (secrets.has(key)) return false; secrets.set(key, value); return true; } }, () => false);
  const layer = new ObservationLayer({ home: layerHome, env: { platformVersion: "0.test", now: () => new Date(), projectClass: () => "user" }, keys: () => keys, flushDelayMs: 5 });
  t.after(async () => { layer.close(); await rm(layerHome, { recursive: true, force: true }); });
  const starts: unknown[] = [];
  const { handle, received } = await round(t, start => {
    starts.push(start);
    return layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: start.owner.actor_id, project_id: start.owner.project_id,
      install_id: start.owner.install_id, ...(start.call_id ? { call_id: start.call_id } : {}) });
  });
  assert.deepEqual(starts, [{ owner, call_id: "call-start-1" }], "bound once, when the round started, to its session's owner and the starting call");
  layer.flush();
  const db = observationBlock(t, layerHome, () => layer)(), records = readRecords(db, { run_id: handle.ref.run_id });
  const facts = records.map(record => `${record.fact}:${record.stage ?? ""}:${record.outcome}`);
  assert.equal(facts[0], "agent.run:started:succeeded");
  assert.equal(facts.at(-1), "agent.run:ended:succeeded");
  assert.ok(facts.includes("agent.instructions::succeeded") && facts.includes("agent.skill:effective:succeeded"), facts.join(" "));
  assert.ok(facts.includes("agent.reply::succeeded"), facts.join(" "));
  assert.ok(facts.includes("agent.usage:model:succeeded"), facts.join(" "));
  for (const record of records) {
    assert.deepEqual([record.owner, record.entry, record.actor.actor_id, record.project_id, record.install_id, record.work.call_id, record.work.run_id, record.source_class],
      [{ kind: "service", id: "agent" }, "agent", LOCAL_PERSON_ACTOR_ID, project, "coding-install", "call-start-1", handle.ref.run_id, "real"], record.fact);
    assert.deepEqual(record.subjects[0], { kind: "agent_session", id: handle.ref.session_id });
  }
  const find = (fact: string) => records.find(record => record.fact === fact)!;
  const started = records[0]!, text = (role: string, record = started) => {
    const ref = record.evidence.find(item => item.role === role)?.ref;
    assert.equal(ref?.kind, "snapshot", `${record.fact} ${role}`);
    return snapshotText(db, keys, ref.kind === "snapshot" ? ref.digest : "");
  };
  assert.equal(text("task"), "Summarise the release notes");
  assert.deepEqual(started.conditions.model, { provider: "openai-compatible", model_id: "scripted" });
  assert.deepEqual(started.conditions.tools, ["context-remaining"], "the start says which tools the role ran with");
  assert.deepEqual(started.conditions.prompts, [{ key: "reader.base", hash: resolvedPrompt("reader.base", "Read carefully; answer in one line.").hash }]);
  assert.deepEqual(started.conditions.skills, [{ id: `${plugin}/release-notes` }]);
  // OCL-06: the bodies in force when the round started, not their names alone.
  assert.equal(text("prompt:reader.base", find("agent.instructions")), "Read carefully; answer in one line.");
  const effective = records.find(record => record.fact === "agent.skill" && record.stage === "effective")!;
  assert.equal(text("body", effective), "Group the notes by area.");
  assert.deepEqual(find("agent.skill").subjects[1], { kind: "skill", id: `${plugin}/release-notes` });
  assert.equal(text("material:m1", find("agent.materials")), "v2: faster sync; fixed login", "the text the model could read, as it was");
  assert.deepEqual(find("agent.materials").subjects.slice(1), [{ kind: "artifact", id: "e560a65c-956d-4321-b7e7-3b31fb123a47" }, { kind: "note", id: "plan", version: "3" }, { kind: "note", id: "gate" }],
    "122-3 each thing a text is of, once, at the version read; a list is of none of them, however few");
  assert.equal(text("reply", find("agent.reply")), "Ready to help.", "one reply per model call, its deltas joined");
  // The request the model received, byte for byte as the runtime sent it, one per model call and joined to that call's usage.
  const requests = records.filter(record => record.fact === "agent.model_request"), usage = find("agent.usage");
  assert.equal(requests.length, received.length, "one record per request the model server received");
  assert.deepEqual([requests[0]!.stage, requests[0]!.outcome, requests[0]!.conditions.model], ["response-observed", "succeeded", { provider: "openai-compatible", model_id: "scripted" }]);
  const sent = text("request", requests[0]!);
  assert.equal(sent, received[0], "what was kept is what the model received");
  assert.match(sent, /Summarise the release notes/u);
  assert.match(sent, /Group the notes by area\./u);
  assert.equal(requests[0]!.detail.bytes, Buffer.byteLength(received[0]!));
  assert.ok(!sent.includes("test-only"), "the credential is not in the request body");
  assert.equal(requests[0]!.detail.model_call_id, usage.detail.model_call_id, "the request and its usage are the same model call");
  const { input_tokens, output_tokens, cache_read_tokens, cache_read_tokens_source, attempt, attempt_kind, prompt_includes_cache } = usage.detail;
  assert.deepEqual([input_tokens, output_tokens, cache_read_tokens, cache_read_tokens_source], [20, 2, undefined, "unknown"], "what the provider left out is unknown, not zero");
  assert.deepEqual([attempt, attempt_kind, prompt_includes_cache, usage.conditions.model], [1, "first", true, { provider: "openai-compatible", model_id: "scripted" }]);
  // 63-1: how long the request took is on the request's own record.
  assert.equal(requests[0]!.detail.http_status, 200);
  assert.ok(Number(requests[0]!.detail.duration_ms) >= 0 && typeof requests[0]!.detail.prompt_prefix_hash === "string", JSON.stringify(requests[0]!.detail));
});

test("OCL-15: a recorder that fails never stops or changes the round it records, and a round with no recorder runs as before", async t => {
  const broken = await round(t, () => ({ record: () => { throw new Error("recorder fault"); } }));
  assert.equal(broken.view.turns.at(-1)?.text, "Ready to help.");
  const unbound = await round(t, () => undefined);
  assert.equal(unbound.view.turns.at(-1)?.text, "Ready to help.");
});

// A subagent's round (review B1 on #2059): its start and end are recorded in the round that dispatched it, and every request it sent is
// recorded as its own run's work, naming the dispatching run, byte for byte. Its own stream is not followed (coverage says so).
test("OCL-01 OCL-05 OCL-09: a subagent's start, end and every request it sent are recorded, joined to the round that dispatched it", { timeout: 60_000 }, async t => {
  const secrets = new Map<string, string>(), home = await mkdtemp(join(tmpdir(), "observation-subagent-"));
  const keys = observationKeys({ get: key => secrets.get(key) ?? null, createIfAbsent: (key, value) => { if (secrets.has(key)) return false; secrets.set(key, value); return true; } }, () => false);
  // The layer's Home exists, as every Home does: a block is never made in a Home that is not there.
  await mkdir(join(home, "layer"));
  const layer = new ObservationLayer({ home: join(home, "layer"), env: { platformVersion: "0.test", now: () => new Date(), projectClass: () => "user" }, keys: () => keys, flushDelayMs: 5 });
  const childBodies: string[] = [];
  let parentCalls = 0;
  const reply = (text: string, tool?: { name: string; input: unknown }) => {
    const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${parentCalls}`, name: tool.name, input: tool.input } : { type: "text", text: "" } });
    if (!tool) emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array), body = JSON.parse(raw);
    // The child's opening message is its instruction; the parent's later requests carry that text only inside the dispatch call.
    const opening = (message: { content: unknown }) => typeof message.content === "string" ? message.content : ((message.content ?? []) as { text?: string }[]).map(block => block.text ?? "").join("");
    if ((body.messages as { role: string; content: unknown }[]).some(message => message.role === "user" && opening(message).startsWith("CHILD_TASK_7Q"))) { childBodies.push(raw); return reply("Child read it."); }
    parentCalls++;
    if (parentCalls === 1) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0]; assert.ok(character);
      return reply("", { name: "dispatch-subagent", input: { instruction: "CHILD_TASK_7Q: read sample.txt once.", tools: ["read"], character, idempotencyKey: "records-child" } });
    }
    const ref = JSON.stringify(body.messages).match(/sub-[a-z0-9-]+/u)?.[0];
    if (parentCalls === 2 && ref) return reply("", { name: "await-subagents", input: { refs: [ref], mode: "all" } });
    return reply("Delegated and done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), root = join(home, "work");
  await mkdir(root); await writeFile(join(root, "sample.txt"), "CHILD FILE");
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "f7e68f29-be72-4729-9737-7e4751bf746c", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
    observeRun: start => layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: start.owner.actor_id, project_id: start.owner.project_id, install_id: start.owner.install_id }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); layer.close(); await rm(home, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  const directory = { canonical_path: root, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "Parent" });
  const handle = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Delegate one read." },
    { manifest: codingWithChild(), prompts: codingPrompts, authorizedDirectories: [root] });
  const decided = new Set<string>();
  for (const deadline = Date.now() + 40_000; ;) {
    const view = await adapter.read(handle.ref);
    if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason); break; }
    if (Date.now() > deadline) assert.fail(`Run did not finish: ${view.phase}`);
    for (const review of queue.list(project, "pending")) if (!decided.has(review.review_id)) { decided.add(review.review_id); await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: LOCAL_PERSON_ACTOR_ID }); }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const [child] = await adapter.subagents!.list(handle.ref); assert.ok(child);
  assert.ok(child.child_run);
  layer.flush();
  const db = observationBlock(t, join(home, "layer"), () => layer)(), parent = readRecords(db, { run_id: handle.ref.run_id }), own = readRecords(db, { run_id: child.child_run.run_id });
  const dispatched = parent.filter(record => record.fact === "agent.subagent").map(record => [record.stage, record.outcome, record.detail.child_run_id, record.subjects[1]]);
  assert.deepEqual(dispatched, [["started", "succeeded", child.child_run.run_id, { kind: "agent_session", id: child.child_run.session_id }],
    ["ended", "succeeded", child.child_run.run_id, { kind: "agent_session", id: child.child_run.session_id }]]);
  // OCL-01: the runtime's own tools (dispatch/await) are the round's tool records; the action tools' content is the exit's.
  const tools = parent.filter(record => record.fact === "agent.tool");
  assert.ok(tools.some(record => record.stage === "dispatch-subagent" && record.outcome === "succeeded"), tools.map(record => record.stage).join(" "));
  assert.ok(tools.some(record => record.stage === "await-subagents"), tools.map(record => record.stage).join(" "));
  const requests = own.filter(record => record.fact === "agent.model_request");
  assert.equal(requests.length, childBodies.length, "one record per request the child sent");
  assert.ok(childBodies.length > 0);
  for (const [index, record] of requests.entries()) {
    assert.deepEqual([record.detail.parent_run_id, record.subjects, record.project_id], [handle.ref.run_id, [{ kind: "agent_session", id: child.child_run.session_id }], project]);
    const ref = record.evidence.find(item => item.role === "request")?.ref;
    assert.equal(ref?.kind === "snapshot" ? snapshotText(db, keys, ref.digest) : undefined, childBodies[index], "what was kept is what the model received");
  }
  const parentRequests = parent.filter(record => record.fact === "agent.model_request");
  assert.ok(parentCalls >= 2, "the round dispatched the child and resumed");
  assert.equal(parentRequests.length, parentCalls, "one record per request the parent sent");
  for (const record of parentRequests) {
    assert.equal(record.work.run_id, handle.ref.run_id);
    assert.equal(record.detail.parent_run_id, undefined, "the round's own requests name no parent");
  }
});

test("OCL-01 OCL-05: a nested grandchild subagent's model request routes along its lineage to the nearest followed ancestor round", async t => {
  const secrets = new Map<string, string>(), home = await mkdtemp(join(tmpdir(), "observation-grandchild-"));
  const keys = observationKeys({ get: key => secrets.get(key) ?? null, createIfAbsent: (key, value) => { if (secrets.has(key)) return false; secrets.set(key, value); return true; } }, () => false);
  const layer = new ObservationLayer({ home, env: { platformVersion: "0.test", now: () => new Date(), projectClass: () => "user" }, keys: () => keys, flushDelayMs: 5 });
  t.after(async () => { layer.close(); await rm(home, { recursive: true, force: true }); });

  type RequestListener = NonNullable<Parameters<NonNullable<PrologueRuntimePort["listenModelRequests"]>>[0]>;
  let onModelRequest: RequestListener | undefined;
  const runListeners = new Set<(event: PrologueEvent) => void>();
  const runtime: PrologueRuntimePort = {
    sessions: { create: async () => ({ ref: { id: "session-parent" } }) },
    listenModelRequests(listen) { onModelRequest = listen; return () => { onModelRequest = undefined; }; },
    async startAgentRun() {
      return {
        run: { ref: { id: "run-parent" }, subscribe(listener) { runListeners.add(listener); return () => runListeners.delete(listener); }, async cancel() {} },
        control: { state: "running", stop() {}, pause() {}, resume() {}, async steer() { return { steerId: "s1", replayed: false }; }, subscribe() { return () => {}; } },
      };
    },
    async shutdown() { return {}; },
  };
  const modelEndpoint = await loopbackModel(t, () => { throw new Error("the fake runtime sends no model request"); });
  const adapter = new PrologueAgentAdapter({
    runtime,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    observeRun: start => layer.sink("agent").bind({
      kind: "background", entry: "agent", actor_id: start.owner.actor_id,
      project_id: start.owner.project_id, install_id: start.owner.install_id,
      ...(start.call_id ? { call_id: start.call_id } : {}),
    }),
  });
  await adapter.createSession({ ...owner, title: "Nested lineage" });
  await adapter.start({
    ...owner, session: { session_id: "session-parent", runtime_id: "prologue" },
    directory: { canonical_path: "/tmp/ws", realpath_verified: true },
    role_id: "reader", task: "Coordinate two levels",
    role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [agentPrompt("p", "Read.")] },
  } as unknown as AgentStartRequest, { call_id: "call-nested-1" });
  assert.ok(onModelRequest);

  const grandchildBody = JSON.stringify({ model: "fixture", messages: [{ role: "user", content: "GRANDCHILD_TASK_BODY" }] });
  onModelRequest({
    sessionId: "session-grandchild",
    runId: "run-grandchild",
    callId: "mc-grandchild-1",
    protocol: "anthropic-compatible",
    model: "fixture",
    status: "response-observed",
    body: new TextEncoder().encode(grandchildBody),
    attachments: 0,
  } as never, () => ["run-child", "run-parent"]);

  // An unrelated run with no followed ancestor in the store leaves nothing.
  onModelRequest({
    sessionId: "session-stranger",
    runId: "run-stranger",
    callId: "mc-stranger-1",
    protocol: "anthropic-compatible",
    model: "fixture",
    status: "response-observed",
    body: new TextEncoder().encode('{"stranger":true}'),
    attachments: 0,
  } as never, () => ["run-unfollowed"]);

  layer.flush();
  const db = observationBlock(t, home, () => layer)();
  const grandchildRecords = readRecords(db, { run_id: "run-grandchild" });
  assert.equal(grandchildRecords.length, 1, "recorded under the grandchild's own run_id via the nearest followed ancestor");
  const [req] = grandchildRecords;
  assert.deepEqual(
    [req!.fact, req!.project_id, req!.install_id, req!.work.call_id, req!.work.run_id, req!.detail.parent_run_id, req!.subjects],
    ["agent.model_request", project, owner.install_id, "call-nested-1", "run-grandchild", "run-child", [{ kind: "agent_session", id: "session-grandchild" }]],
  );
  const snap = req!.evidence.find(item => item.role === "request")?.ref;
  assert.equal(snap?.kind === "snapshot" ? snapshotText(db, keys, snap.digest) : undefined, grandchildBody);
  assert.deepEqual(readRecords(db, { run_id: "run-stranger" }), [], "unfollowed lineage records nothing");
});

// 63-1 (specs/post-anticorruption-roadmap/reference/batches/63.md): one piece of work, followed from the tool attempt through the action it called to
// the receipt its owner gave.
const attributionProject = "project";

test("63-1: two tool attempts and one delivery read as two attempts and one delivery, each attempt joined to its own action", { timeout: 60_000 }, async t => {
  const observed = observationHome(t, [attributionProject]);
  const a = randomUUID(), b = randomUUID(), ownerId = randomUUID();
  const read: ActionDefinition = { ...count, capability_id: "notes.read", action: { ...count.action, scheduling: "concurrent" } };
  const publish: ActionDefinition = { ...write, capability_id: "report.publish" };
  const readBoth = () => scriptedReply([a, b, a].map(provider_id => ({ name: "read-capability", input: { provider_id, capability_id: "notes.read", input: {} } })));
  const publishOnce = () => scriptedReply({ name: "change-capability", input: { provider_id: ownerId, capability_id: "report.publish", input: { text: "Weekly report" } } });
  const f = await assistantGateway(t, [readBoth, publishOnce, publishOnce, () => scriptedReply()], {
    observeRun: ({ owner: session, call_id }) => observed.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: session.actor_id, project_id: session.project_id,
      install_id: session.install_id, ...(call_id ? { call_id } : {}) }),
    toolAttempt: withToolAttempt, actionObserved: (caller, action, value) => observed.layer.observed(caller, action, value),
  });
  t.after(() => f.close());
  for (const provider_id of [a, b]) f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id, title: "Notes" }, definitions: [read],
    handlers: [{ ...read, handle: () => ({ answer: "same words" }) }] });
  let published = 0;
  const late: Promise<unknown>[] = [];
  f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id: ownerId, title: "Reports" }, definitions: [publish], handlers: [{ ...publish, async handle() {
    if (++published === 1) throw new ActionError("actions.conflict", "The draft changed: private words", { text_key: "" });
    const delivered = { fact: `${ownerId}.delivery`, stage: "completed", outcome: "succeeded", work: { work_ref: "weekly-report" }, subjects: [{ kind: "report", id: "r1", version: 3 }] } as const;
    await observed.report(pluginCaller(ownerId, attributionProject), delivered);
    // The same receipt arrives again once the call is long over: it is the same delivery, and no longer part of that attempt.
    late.push(new Promise(resolve => setTimeout(resolve, 400)).then(() => observed.report(pluginCaller(ownerId, attributionProject), delivered)));
    return { saved: true };
  } }] });

  const sent = await f.service.send({ text: "Read both notebooks and publish the report.", request_id: randomUUID() }, { project_ref: f.project });
  assert.equal(sent.outcome, "started");
  const run_id = sent.run_id!, session_id = f.store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id).session_id!;
  const approved = new Set<string>();
  await until(async () => {
    for (const review of f.queue.list(attributionProject, "pending")) if (!approved.has(review.review_id)) {
      approved.add(review.review_id);
      await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    }
    const view = await f.adapter.read({ run_id, session_id });
    if (["failed", "cancelled", "stopped"].includes(view.phase)) assert.fail(view.stop_reason ?? view.phase);
    return view.phase === "completed";
  }, "the round to end");
  await Promise.all(late);

  const records = await observed.records({ run_id });
  const attempts = records.filter(record => record.fact === "agent.tool"), calls = records.filter(record => record.fact === "action.call");
  assert.deepEqual(attempts.map(record => [record.stage, record.outcome]), [["read-capability", "succeeded"], ["read-capability", "succeeded"], ["read-capability", "succeeded"],
    ["change-capability", "failed"], ["change-capability", "succeeded"]]);
  assert.equal(new Set(attempts.map(record => record.detail.tool_call_id)).size, 5);
  const callOf = (attempt: (typeof attempts)[number]) => calls.filter(call => call.detail.tool_call_id === attempt.detail.tool_call_id);
  // Three reads of one capability at the same moment: each attempt finds its own, though two of them asked the same provider the same thing.
  assert.deepEqual(attempts.slice(0, 3).map(attempt => callOf(attempt).map(call => call.provider_id)), [[a], [b], [a]]);
  assert.ok(calls.every(call => call.work.invocation_id && !call.coalesced), "an attempt's read keeps a row of its own to be checked by");
  const digests = calls.filter(call => call.detail.action === "notes.read").map(call => JSON.stringify(call.evidence));
  assert.equal(new Set(digests).size, 1, "and the same content behind the rows is stored once");
  assert.deepEqual(attempts.slice(3).map(attempt => callOf(attempt).map(call => [call.outcome, call.detail.failure_class])), [[["failed", "conflict"]], [["succeeded", undefined]]]);
  // A call that failed keeps its code and sort on both sides of the link, and neither what it was asked nor what it said (S-18); one that succeeded is
  // kept by the action's record.
  const kept = async (record: { readonly record_id: string }) => (await observed.service.invoke(person({ project_id: attributionProject }), observationActions.evidenceGet, { record_id: record.record_id })).items
    .map(item => [item.role, item.status === "available" ? item.text : item.status === "missing" ? item.reason : item.status]);
  for (const record of [attempts[3]!, ...callOf(attempts[3]!), attempts[4]!]) assert.deepEqual(await kept(record), [["input", "by_rule"], ["result", "by_rule"]]);
  assert.deepEqual((await kept(callOf(attempts[4]!)[0]!))[0], ["input", JSON.stringify({ text: "Weekly report" })]);
  // The owner's receipt names the attempt it was given in; the one that came later names none, and is not guessed into one.
  const receipts = await observed.records({ work_ref: "weekly-report" });
  assert.deepEqual(receipts.map(record => [record.work.run_id, record.detail.tool_call_id]), [[run_id, attempts[4]!.detail.tool_call_id], [undefined, undefined]]);
  // One attempt, whole: what was tried, what it called and what came of it.
  assert.deepEqual((await observed.records({ run_id, tool_call_id: String(attempts[4]!.detail.tool_call_id) })).map(record => record.fact).sort(), ["action.call", "agent.tool", `${ownerId}.delivery`].sort());

  const { totals, gaps } = await observed.summary({ project_id: attributionProject });
  assert.deepEqual(totals.tools, { attempts: 5, outcomes: { succeeded: 4, failed: 1 }, linked: 5, no_action: 0, runtime: 0, unlinked: 0, ambiguous: 0 });
  assert.deepEqual([totals.actions.commands, totals.actions.commands_succeeded, totals.actions.from_tools], [2, 1, 5]);
  assert.deepEqual([totals.work.completed, totals.work.executed], [1, 1], "a receipt that arrives twice is one delivery");
  assert.deepEqual([totals.model.requests, totals.model.outcomes, totals.model.kinds.first, totals.model.model_unknown], [4, { succeeded: 4 }, 4, 0]);
  assert.deepEqual([totals.model.tokens.output, totals.model.tokens.cache_read], [{ known: 40, reported: 4, estimated: 0, unknown: 0 }, { known: 0, reported: 0, estimated: 0, unknown: 4 }], "cache the model never reported is unknown, not zero");
  assert.deepEqual(gaps, []);
  // The count is of the same rows a query returns.
  assert.equal(totals.records.rows, (await observed.records({ project_id: attributionProject })).length);
});

test("63-1 C-08: a write that was sent stays the attempt's when the tool returns first; one that was never sent is no action, not a tool of the runtime's", { timeout: 120_000 }, async t => {
  // Rejected at its review; out of time while its owner still works; cancelled by the person while its owner still works.
  for (const way of ["rejected", "slow", "cancelled"] as const) {
    const observed = observationHome(t, [attributionProject]), ownerId = randomUUID();
    const publish: ActionDefinition = { ...write, capability_id: "report.publish", action: { ...write.action, ...(way === "slow" ? { execution: { timeout_ms: 100 } } : {}) } };
    const f = await assistantGateway(t, [() => scriptedReply({ name: "change-capability", input: { provider_id: ownerId, capability_id: "report.publish", input: { text: "Weekly report" } } }), () => scriptedReply()], {
      observeRun: ({ owner: session }) => observed.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: session.actor_id, project_id: session.project_id }),
      toolAttempt: withToolAttempt, actionObserved: (caller, action, value) => observed.layer.observed(caller, action, value),
    });
    try {
      let entered = false, finish = () => {};
      const working = new Promise<void>(resolve => { finish = resolve; });
      f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id: ownerId, title: "Reports" }, definitions: [publish],
        handlers: [{ ...publish, async handle() { entered = true; await working; return { saved: true }; } }] });
      const sent = await f.service.send({ text: "Publish the report.", request_id: randomUUID() }, { project_ref: f.project });
      const run_id = sent.run_id!, session_id = f.store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id).session_id!;
      const review = await until(() => f.queue.list(attributionProject, "pending")[0], "the write's review");
      await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: way === "rejected" ? "reject" : "approve" });
      if (way !== "rejected") await until(() => entered, "the owner at work");
      const stopped = way === "cancelled" ? f.adapter.control({ run_id, session_id }, { kind: "cancel" }) : undefined;
      // The tool has answered; the owner, where it was asked, is still at work.
      await until(async () => (await observed.records({ fact: "agent.tool" })).length, `the ${way} tool's return`);
      if (way === "cancelled") {
        // Until the owner's answer arrives the attempt is a gap to be checked, not a call that was never made.
        const { tools: open } = (await observed.summary()).totals;
        assert.deepEqual([open.unlinked, open.no_action], [1, 0]);
      }
      finish();
      await stopped;
      const calls = () => observed.records({ fact: "action.call" });
      if (way !== "rejected") await until(async () => (await calls()).length, "the action's record");
      const [attempt] = await observed.records({ fact: "agent.tool" }), { tools, actions } = (await observed.summary()).totals;
      assert.deepEqual((await calls()).map(call => [call.work.run_id, call.detail.tool_call_id]), way === "rejected" ? [] : [[run_id, attempt!.detail.tool_call_id]], way);
      assert.deepEqual([tools.attempts, tools.linked, tools.no_action, tools.runtime, actions.from_tools], way === "rejected" ? [1, 0, 1, 0, 0] : [1, 1, 0, 0, 1], way);
      assert.deepEqual([attempt!.detail.provider_id, attempt!.detail.capability_id], [ownerId, "report.publish"], "what was asked for, whether or not it was allowed");
    } finally { await f.close(); }
  }
});

test("63-1 OCL-15: with recording paused, or a recorder that fails, the round runs, the write lands and nothing is counted", { timeout: 60_000 }, async t => {
  for (const broken of [false, true]) {
    const observed = observationHome(t, [attributionProject]);
    if (!broken) await observed.service.invoke(person({ project_id: attributionProject }), observationActions.settingsSet, { paused: true });
    const fail = () => { throw new Error("recorder fault"); };
    const f = await assistantGateway(t, [() => scriptedReply({ name: "change-capability", input: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", capability_id: write.capability_id, input: { text: "Kept" } } }), () => scriptedReply()], {
      observeRun: ({ owner: sessionOwner }) => broken ? { record: fail } : observed.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: sessionOwner.actor_id, project_id: sessionOwner.project_id }),
      toolAttempt: withToolAttempt, actionObserved: broken ? fail : (caller, action, value) => observed.layer.observed(caller, action, value),
    });
    try {
      const sent = await f.service.send({ text: "Keep one note.", request_id: randomUUID() }, { project_ref: f.project });
      const run_id = sent.run_id!, session_id = f.store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id).session_id!;
      const review = await until(() => f.queue.list(attributionProject, "pending")[0], "the write's review");
      await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
      await until(async () => (await f.adapter.read({ run_id, session_id })).phase === "completed", "the round to end");
      assert.deepEqual(f.seen, [{ text: "Kept" }], "done once");
    } finally { await f.close(); }
    assert.equal((await observed.summary()).totals.records.rows, 0);
  }
});

test("63-1: a round cut short is closed in the records too, once the person closed it", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-cut-round-")), facts: ObservationFactInput[] = [];
  const modelEndpoint = await loopbackModel(t, async () => scriptedReply({ name: "ask-user", input: { why: "Which day?", questions: [{ id: "day", type: "text", prompt: "Day" }] } }));
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.cut-round-test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    questionTypes: QUESTION_CARD_TYPES, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }), observeRun: () => ({ record: fact => { facts.push(fact); } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const runOwner = { project_id: attributionProject, plugin_id: randomUUID(), install_id: "test", actor_id: LOCAL_PERSON_ACTOR_ID };
  const session = await adapter.createSession({ ...runOwner, role_id: "helper", title: "Cut" });
  const asked = await adapter.start({ ...runOwner, session, role_id: "helper", role: { role_id: "helper", execution: "operate", prompts: [], host_tools: ["ask-user"] }, task: "Book a day" });
  await until(async () => (await adapter.read(asked.ref)).awaiting_input.some(item => item.answerable), "the question");
  await adapter.close(); adapter = await make();
  const ends = () => facts.filter(fact => fact.fact === "agent.run" && fact.work?.run_id === asked.ref.run_id).map(fact => [fact.stage, fact.outcome, fact.detail?.code]);
  assert.deepEqual(ends(), [["started", "succeeded", undefined]], "nobody saw it end");
  const { runs } = await adapter.recovery!.inspect(session);
  await adapter.recovery!.close(session, asked.ref.run_id, runs.find(run => run.run_id === asked.ref.run_id)!.version);
  assert.deepEqual(ends(), [["started", "succeeded", undefined], ["recovered", "succeeded", undefined], ["ended", "failed", "RUN_INTERRUPTED"]]);
});
