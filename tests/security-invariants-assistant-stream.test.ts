import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { streamChanges } from "../apps/local-host/dist/assistant/assistant-stream.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSendResult, type AssistantStreamFrame, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";

async function setup(t: TestContext, materials?: unknown[]) {
  const home = await mkdtemp(join(tmpdir(), "assistant-stream-"));
  const text = new PassThrough({ objectMode: true });
  const model = await recordingTextModel(t, home, () => text);
  let visible = true;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, overviewProjectAccess: () => visible });
  let active = true;
  const server = await serveTestHost(null, { home, host, assertAccountCurrent() {
    if (!active) throw new Error("The original account is no longer open.");
  } });
  const signal = AbortSignal.timeout(30_000);
  const stop = new AbortController();
  t.after(async () => {
    stop.abort(); text.end();
    await server.close(); await host.close(); await rm(home, { recursive: true, force: true });
  });
  const requestId = randomUUID();
  const send = await fetch(server.origin + "/api/assistant/send", { method: "POST", signal,
    headers: { origin: server.origin, "content-type": "application/json", "x-molis-work-control-token": server.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ text: "说明本周上线情况", materials, scope: PERSONAL_SPACE_PROJECT_ID, request_id: requestId }) });
  const result = await send.json() as AssistantSendResult;
  assert.ok(send.ok && result.work?.session_id, JSON.stringify(result));
  const path = "/api/assistant/works/" + result.work.work_id + "/stream";
  const subscribe = (headers = {}, prefix = "") => fetch(server.origin + prefix + path, {
    signal: AbortSignal.any([signal, stop.signal]), headers: { origin: server.origin, accept: "text/event-stream", ...headers },
  });
  return { subscribe, host, server, text, result, model, requestId, loseProject: () => { visible = false; }, changeAccount: () => { active = false; } };
}

async function frames(response: Response) {
  if (!response.ok) assert.fail(await response.text());
  assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
  assert.ok(response.body);
  const seen: AssistantStreamFrame[] = [];
  const lines = createInterface({ input: Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>) });
  const output = new ReadableStream<AssistantStreamFrame>({ async start(queue) {
    for await (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      assert.ok(line.startsWith("data: "), "the host emits one JSON data line per event");
      const frame = JSON.parse(line.slice("data: ".length)) as AssistantStreamFrame;
      assert.equal(frame.sequence, seen.length + 1);
      seen.push(frame); queue.enqueue(frame);
    }
    queue.close();
  } }).getReader();
  return { seen, output, async until(hit: (frame: AssistantStreamFrame) => boolean) {
    for (;;) {
      const { done, value } = await output.read().catch(cause => {
        throw new Error("Stream failed after " + seen.map(frame => frame.type).join(", "), { cause });
      });
      assert.ok(!done, "unexpected end after " + seen.map(frame => frame.type).join(","));
      if (hit(value)) return value;
    }
  } };
}

test("S-assistant-stream: plugin and foreign project pages get no Assistant events", { timeout: 60_000 }, async t => {
  const { subscribe, server, text } = await setup(t);
  for (const key of ["x-molis-plugin-page", "x-molis-context-page"]) {
    const response = await subscribe({ [key]: "unbound" });
    assert.equal(response.status, 403);
    assert.ok(!response.headers.get("content-type")?.includes("text/event-stream"));
  }
  const other = await server.createProject("Separate");
  const response = await subscribe({}, "/projects/" + other.project_id);
  assert.equal(response.status, 403);
  assert.ok(!response.headers.get("content-type")?.includes("text/event-stream"));
  text.end("ok");
});

test("S-assistant-stream: a work reference cannot subscribe to a different installation's session", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Same partition");
  const agents = ensureSystemAgentService(home.host, home.home);
  await agents.ready;
  const adapter = agents.agentHost.adapter("prologue"), store = home.host.assistantStore!();
  for (const owner of [
    { plugin_id: randomUUID(), install_id: ASSISTANT_INSTALL_ID },
    { plugin_id: ASSISTANT_PLUGIN_ID, install_id: randomUUID() },
  ]) {
    const session = await adapter.createSession({ ...owner, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
      title: "Other session", role_id: "assistant" });
    // Reproduce a mismatched binding even though the work itself belongs to the current person and project.
    const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Own work", scope: project.project_id, project_ref: project.reference, origin: null });
    store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: session.session_id });
    const response = await fetch(`${home.origin}/projects/${project.project_id}/api/assistant/works/${work.work_id}/stream`,
      { headers: { origin: home.origin, accept: "text/event-stream" }, signal: t.signal });
    assert.equal(response.status, 403);
    assert.ok(!response.headers.get("content-type")?.includes("text/event-stream"));
    assert.ok(!(await response.text()).includes(session.session_id));
  }
});

test("S-assistant-stream: reopening a work and reading or acting on its tasks keep the original page authority", { timeout: 60_000 }, async t => {
  const { server, text, result, model, requestId } = await setup(t);
  const other = await server.createProject("Other work");
  const target = "/api/assistant/works/" + result.work.work_id;
  const wrong = "/projects/" + other.project_id;
  const helper = target + "/subtasks/" + encodeURIComponent(JSON.stringify([result.run_id, "unknown"])), part = target + "/subtasks/part";
  const read = (path: string, prefix: string, headers = {}) => fetch(server.origin + prefix + path, { headers: { origin: server.origin, ...headers } });
  assert.equal((await read(target, "")).status, 200);
  for (const path of [target, "/api/assistant/characters?work=" + result.work.work_id, "/api/assistant/requests/" + requestId, target + "/rounds", target + "/objects", helper, part]) {
    for (const response of [await read(path, wrong), await read(path, "", { "x-molis-context-page": "unbound" })]) {
      assert.equal(response.status, 403, path);
      assert.ok(!(await response.text()).includes("说明本周上线情况"), path);
    }
  }
  const act = async (path: string, body: object) => {
    const response = await fetch(server.origin + wrong + path, {
      method: "POST", headers: { origin: server.origin, "content-type": "application/json", "x-molis-work-control-token": server.controlToken,
        "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 403, path);
    const refusal = await response.json() as { code: string; text_key: string; error: string };
    assert.equal(refusal.code, "assistant.scope", path);
    assert.ok(!refusal.error.includes("说明本周上线情况"), path);
    return refusal;
  };
  // A page outside the partition cannot learn whether the named card is real.
  const decision = await act(target + "/cards/absent/run", { revision: 1 });
  assert.equal(decision.text_key, "workbench.assistant.error.confirm-in-project");
  assert.equal((await act(target + "/undo/absent", {})).text_key, decision.text_key);
  for (const path of [helper, helper + "/requests/one", helper + "/reviews/one", part, part + "/requests/one", part + "/reviews/one", target + "/control", "/api/assistant/send"]) {
    await act(path, { work_id: result.work.work_id, kind: "stop", subtask: {}, request_id: randomUUID() });
  }
  await act(target + "/control", { kind: "stop" });
  await act(target + "/draft", { draft: "replaced" });
  await act("/api/assistant/send", { work_id: result.work.work_id, text: "again", request_id: randomUUID() });
  await act("/api/assistant/send", { text: "same request", request_id: requestId });
  const current = await (await read(target, "")).json() as { work: { state: string; draft: string } };
  assert.equal(current.work.state, "running");
  assert.notEqual(current.work.draft, "replaced");
  text.end("ok");
  assert.equal(model.requests.length, 1);
});

test("S-assistant-stream: a source needs the original work, person, partition and round, even with a real material id", { timeout: 60_000 }, async t => {
  const original = "original line\nprivate tail";
  const { result, server, text } = await setup(t, [{ kind: "text", material_id: "read", explicit: true, title: "复盘", text: original }]);
  const read = (prefix = "", headers = {}, run = result.run_id) => fetch(
    server.origin + prefix + "/api/assistant/works/" + result.work.work_id + "/materials/read?run=" + encodeURIComponent(run!),
    { headers: { origin: server.origin, ...headers } });
  const allowed = await read();
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json() as {material: {text: string}}).material.text, original);
  const missing = await read("", {}, "other");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json() as { text_key: string }).text_key, "workbench.assistant.error.material-missing");
  const other = await server.createProject("Other work");
  for (const result of [await read("/projects/" + other.project_id), await read("", { "x-molis-plugin-page": "unbound" }),
    await read("", { "x-molis-context-page": "unbound" })]) {
    assert.equal(result.status, 403);
    assert.ok(!(await result.text()).includes("private tail"));
  }
  text.end("ok");
});

test("S-assistant-stream: a live round sends only projected deltas and a fresh read resumes without replay", { timeout: 60_000 }, async t => {
  const { subscribe, text, model, result } = await setup(t);
  const views = t.mock.method(AssistantService.prototype, "read");
  const stream = await frames(await subscribe());
  const first = await stream.until(frame => frame.type === "snapshot");
  assert.equal(first.type === "snapshot" && first.view.work.work_id, result.work.work_id);
  const board = await stream.until(frame => frame.type === "board");
  assert.ok(board.type === "board" && board.board.type === "view");
  assert.deepEqual(board.board.view.tasks, [], "an ordinary answer opens no tasks, even with a hand-back scope");
  const assistant = views.mock.calls.find(call => call.arguments[0] === result.work.work_id)?.this;
  assert.ok(assistant instanceof AssistantService);
  const objects = t.mock.method(assistant.reads, "workObjectPage");
  const actions = t.mock.method(ActionService.prototype, "discover");
  const initialReads = views.mock.callCount();
  text.write("周五");
  const started = await stream.until(frame => frame.type === "round" && frame.changes.some(c => c.type === "turns"));
  assert.ok(started.type === "round" && started.changes.some(c => c.type === "turns" && c.tail.entries.some(turn => turn.text === "周五")));
  text.write("上线，");
  const step = await stream.until(frame => frame.type === "round" && frame.changes.some(c => c.type === "turn-delta"));
  assert.ok(step.type === "round");
  const change = step.changes.find(c => c.type === "turn-delta");
  assert.ok(change && change.from === 2 && change.text === "上线，");
  assert.equal(stream.seen.filter(frame => frame.type === "snapshot").length, 1);
  assert.equal(views.mock.callCount(), initialReads, "neither a new paragraph nor a text delta rereads the entire work");
  assert.equal(objects.mock.callCount(), 0, "streaming words never reread referenced objects");
  assert.equal(actions.mock.callCount(), 0, "no cross-plugin capability discovery on the text path");
  assert.ok(!JSON.stringify(stream.seen).includes('"frozen"'));
  const again = await frames(await subscribe());
  const resumed = await again.until(frame => frame.type === "snapshot");
  assert.equal(resumed.type === "snapshot" && resumed.view.rounds.at(-1)?.turns.at(-1)?.text, "周五上线，");
  text.end("回归测试已通过。");
  const final = await again.until(frame => frame.type === "snapshot" && frame.view.work.state === "completed");
  assert.equal(final.type === "snapshot" && final.view.rounds.at(-1)?.turns.at(-1)?.text, "周五上线，回归测试已通过。");
  assert.equal(model.requests.length, 1);
});

test("S-assistant-stream: losing project access also hides the work in the Home list and old receipts", { timeout: 60_000 }, async t => {
  const { server, result, text, subscribe, loseProject, requestId } = await setup(t);
  const workId = result.work.work_id;
  const stream = await frames(await subscribe());
  await stream.until(frame => frame.type === "snapshot");
  const read = (path: string) => fetch(server.origin + "/api/assistant/" + path, { headers: { origin: server.origin } });
  const list = async () => {
    const response = await read("works");
    assert.equal(response.status, 200);
    return (await response.json() as { items: { work_id: string }[] }).items.map(row => row.work_id);
  };
  assert.ok((await list()).includes(workId));
  loseProject();
  text.write("private");
  await stream.until(frame => frame.type === "clear");
  assert.ok(!JSON.stringify(stream.seen).includes("private"));
  assert.ok(!(await list()).includes(workId));
  for (const path of ["works/" + workId, "requests/" + requestId]) assert.equal((await read(path)).status, 403);
  text.end();
});

test("S-assistant-stream: a new grant cannot release a snapshot held across revocation", { timeout: 60_000 }, t => heldSnapshot(t, false));
test("S-assistant-stream: a new grant cannot release failed response details held across revocation", { timeout: 60_000 }, t => heldSnapshot(t, true));

async function heldSnapshot(t: TestContext, failed: boolean) {
  const { server, host, result, text } = await setup(t);
  const captured = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const original = AssistantService.prototype.read;
  let resumed = false;
  t.mock.method(AssistantService.prototype, "read", async function (this: AssistantService, ...args: Parameters<typeof original>) {
    const view = await original.apply(this, args);
    if (args[0] === result.work.work_id && !resumed) {
      captured.resolve(); await resume.promise;
      if (failed) throw new ActionError("assistant.pending_request", "Check the receipt", { text_key: "", details: { work: view.work } });
    }
    return view;
  });
  const permissions = host.permissions!.service, project_id = PERSONAL_SPACE_PROJECT_ID;
  const person = { project_id, principal: { kind: "human", entry: "workbench" } } as const;
  const grant = () => permissions.recordGrant(person, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant",
    capability: capability.action("assistant.events"), origin: "explicit_grant", lifespan: "permanent" });
  const initial = await grant();
  const read = () => fetch(server.origin + "/api/assistant/works/" + result.work.work_id, { headers: { origin: server.origin } });
  const held = read();
  try {
    await Promise.race([captured.promise, held.then(res => assert.fail("unexpected early response " + res.status))]);
    await permissions.revoke(person, initial.grantId);
    await grant();
  } finally { resume.resolve(); }
  const prior = await held;
  resumed = true;
  assert.equal(prior.status, 403);
  const body = await prior.text();
  assert.ok(!body.includes("说明本周上线情况"));
  assert.ok(!body.includes(result.work.work_id));
  const fresh = await read();
  assert.equal(fresh.status, 200);
  assert.ok((await fresh.text()).includes("说明本周上线情况"));
  text.end("ok");
}

test("S-assistant-stream: permission withdrawal cuts an idle board", { timeout: 60_000 }, async t => {
  const { subscribe, host, text } = await setup(t);
  const stream = await frames(await subscribe());
  const board = await stream.until(frame => frame.type === "board");
  assert.equal(board.type === "board" && board.board.type, "view", "an empty board must be readable");
  const permissions = host.permissions!.service, project_id = PERSONAL_SPACE_PROJECT_ID;
  const person = { project_id, principal: { kind: "human", entry: "workbench" } } as const;
  const client = { scope: { kind: "partition", partitionId: project_id }, subjectKey: subjectKeyOf({ kind: "mcp_client", clientId: randomUUID() }),
    capability: capability.clientUse } as const;
  await permissions.patchToggle(person, { ...client, enabled: true });
  await permissions.patchToggle(person, { ...client, enabled: false });
  text.write("still visible");
  await stream.until(frame => frame.type === "round" && frame.changes.some(change => change.type === "turns"));
  assert.ok(!stream.seen.some(frame => frame.type === "clear"), "disabling an outside caller preserves the person's work");
  const grant = await permissions.recordGrant(person, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant",
    capability: capability.action("assistant.events"), origin: "explicit_grant", lifespan: "permanent" });
  await permissions.revoke(person, grant.grantId);
  await stream.until(frame => frame.type === "clear");
  assert.equal((await stream.output.read()).done, true);
  text.end();
});

test("S-assistant-stream: another account cannot receive the next text", { timeout: 60_000 }, async t => {
  const { subscribe, text, changeAccount } = await setup(t);
  const restored = await frames(await subscribe());
  await restored.until(frame => frame.type === "snapshot");
  text.write("visible");
  await restored.until(frame => frame.type === "round" && frame.changes.some(change => change.type === "turns"));
  changeAccount();
  text.write("private");
  await restored.until(frame => frame.type === "clear");
  assert.equal((await restored.output.read()).done, true);
  assert.ok(!JSON.stringify(restored.seen).includes("private"));
  text.end();
});

test("S-assistant-stream: the material strip reads only related titles in the active partition and loses them on revocation", { timeout: 60_000 }, async t => {
  const { server, result, loseProject, text } = await setup(t, [
    { kind: "text", material_id: "minute", explicit: true, title: "纪要", text: "本周记录", object: { kind: "minute", id: "meeting" } },
  ]);
  const read = () => fetch(server.origin + "/api/assistant/related?kind=minute&id=meeting", { headers: { origin: server.origin } });
  const views = t.mock.method(AssistantService.prototype, "read");
  const response = await read();
  assert.equal(response.status, 200);
  const related = (await response.json() as { works: { work_id: string }[] }).works;
  assert.deepEqual(related.map(row => row.work_id), [result.work.work_id]);
  const reads = views.mock.callCount();
  loseProject();
  const denied = await read();
  assert.equal(denied.status, 403);
  assert.ok(!(await denied.text()).includes(result.work.work_id));
  assert.equal(reads, 0, "a material suggestion does not read or settle the whole conversation");
  text.end();
});

function toolUseReply(tools: ReadonlyArray<{ name: string; input: unknown }>, text?: string): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model: "fixture-model", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  if (tools.length) {
    tools.forEach((tool, index) => {
      emit("content_block_start", { index, content_block: { type: "tool_use", id: `call-${index}-${randomUUID().slice(0, 6)}`, name: tool.name, input: {} } });
      emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } });
      emit("content_block_stop", { index });
    });
    emit("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } });
  } else {
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: text ?? "好的。" } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  }
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("S-assistant-stream: empty patch and queued after-run input on an idle work push a fresh SSE snapshot", { timeout: 60_000 }, async t => {
  const { subscribe, host, server, text, result } = await setup(t);
  const workId = result.work.work_id;
  const store = host.assistantStore!();
  const reasons: string[] = [];
  const off = store.onChange((id, reason) => { if (id === workId) reasons.push(reason); });
  t.after(off);

  // Empty patch must emit "changed", not vacuously "draft"; draft-only patch stays "draft".
  store.update(LOCAL_PERSON_ACTOR_ID, workId, null, {}, false);
  store.update(LOCAL_PERSON_ACTOR_ID, workId, null, { draft: "待发草稿" }, false);
  assert.deepEqual(reasons, ["changed", "draft"]);

  const stream = await frames(await subscribe());
  await stream.until(frame => frame.type === "snapshot");
  text.end("第一轮完成。");
  const done = await stream.until(frame => frame.type === "snapshot" && frame.view.work.state === "completed");
  assert.equal(done.type === "snapshot" && done.view.queued_inputs?.length, 0);

  // Queue an after-run input on the completed work while a matching draft exists (so result() clears via { draft: "" }).
  const current = store.get(LOCAL_PERSON_ACTOR_ID, workId);
  const queued = await fetch(server.origin + "/api/assistant/send", {
    method: "POST",
    headers: {
      origin: server.origin,
      "content-type": "application/json",
      "x-molis-work-control-token": server.controlToken,
      "x-molis-work-idempotency-key": randomUUID(),
    },
    body: JSON.stringify({
      work_id: workId,
      text: "下一轮补充核对",
      delivery: "after-run",
      steer_run_id: result.run_id,
      draft_revision: current.draft_revision,
      request_id: randomUUID(),
    }),
  });
  const body = await queued.json() as AssistantSendResult;
  assert.equal(queued.status, 200, JSON.stringify(body));
  assert.equal(body.outcome, "queued");

  const updated = await stream.until(frame =>
    frame.type === "snapshot" && Boolean(frame.view.queued_inputs?.some(item => item.text === "下一轮补充核对")));
  assert.equal(updated.type, "snapshot");
  assert.equal(updated.view.work.draft, "");
});

test("S-assistant-stream: deciding one of two pending reviews immediately updates the open SSE stream", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-stream-reviews-"));
  const providerId = "88888888-5972-4da7-acd6-9636384c01ff";
  const writeAction: ActionDefinition = {
    capability_id: "fixture.notes.write",
    operation: "command",
    action: {
      title: "写笔记",
      description: "保存一条笔记",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["agent"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: { text: { type: "string", title: "内容" } }, required: ["text"] },
    },
  };
  let turn = 0;
  await recordingTextModel(t, home, () => {
    if (turn++ === 0) {
      return toolUseReply([
        { name: "change-capability", input: { capability_id: writeAction.capability_id, provider_id: providerId, input: { text: "第一条" } } },
      ]);
    }
    return toolUseReply([], "处理完成。");
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const server = await serveTestHost(null, { home, host });
  const stop = new AbortController();
  const signal = AbortSignal.timeout(60_000);
  t.after(async () => {
    stop.abort();
    await server.close();
    await host.close();
    await rm(home, { recursive: true, force: true });
  });

  const project = await server.createProject("MultiReview");
  host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: providerId, kind: "plugin", title: "笔记" },
    definitions: [writeAction],
    handlers: [{ ...writeAction, handle: () => ({ saved: true }) }],
  });

  const prefix = "/projects/" + project.project_id;
  const controlHeaders = () => ({
    origin: server.origin,
    "content-type": "application/json",
    "x-molis-work-control-token": server.controlToken,
    "x-molis-work-idempotency-key": randomUUID(),
  });
  const send = await fetch(server.origin + prefix + "/api/assistant/send", {
    method: "POST", signal, headers: controlHeaders(),
    body: JSON.stringify({ text: "写两条笔记", scope: project.project_id, request_id: randomUUID() }),
  });
  const started = await send.json() as AssistantSendResult;
  assert.ok(send.ok && started.work?.session_id && started.run_id, JSON.stringify(started));

  // Wait until the real Prologue run enters awaiting-review with its first approval, then attach a second concurrent
  // pending review on the same run so deciding 1 of 2 leaves the run's phase in awaiting-review.
  let firstReviewId = "";
  for (let attempt = 0; attempt < 100; attempt++) {
    const view = await (await fetch(server.origin + prefix + "/api/assistant/works/" + started.work.work_id, {
      signal, headers: { origin: server.origin },
    })).json() as AssistantWorkView;
    if (view.work.state === "waiting-review" && view.reviews.length >= 1) {
      firstReviewId = view.reviews[0]!.review_id;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(firstReviewId, "expected real Prologue run to enter waiting-review");

  const agents = host.ensureAgentService(home, () => { throw new Error("server owns agent service"); });
  await agents.ready;
  const secondReviewId = "concurrent-review-" + randomUUID().slice(0, 8);
  agents.agentHost.reviews.request({
    review_id: secondReviewId,
    reference: { owner: { kind: "agent-review", project_id: project.project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, id: secondReviewId, version: "v1" },
    project_id: project.project_id,
    plugin_id: ASSISTANT_PLUGIN_ID,
    kind: "text-edit",
    run: { session_id: started.work.session_id, run_id: started.run_id },
    requested_at: new Date().toISOString(),
    document: { kind: "text-edit", target_path: "second.md", exists: true, before_text: "old", after_text: "new" },
  });
  agents.agentHost.reviews.registerDecisionHandler(secondReviewId, async (_input, commit) => commit());

  const stream = await frames(await fetch(server.origin + prefix + "/api/assistant/works/" + started.work.work_id + "/stream", {
    signal: AbortSignal.any([signal, stop.signal]),
    headers: { origin: server.origin, accept: "text/event-stream" },
  }));
  const twoReviews = await stream.until(frame => frame.type === "snapshot" && frame.view.reviews.length === 2);
  assert.equal(twoReviews.type, "snapshot");
  const firstReview = twoReviews.view.reviews.find(review => review.review_id === firstReviewId)!;
  const secondReview = twoReviews.view.reviews.find(review => review.review_id === secondReviewId)!;
  assert.ok(firstReview && secondReview);

  // Deciding the concurrent review keeps the Prologue run in awaiting-review with no run-phase change;
  // AssistantOutcomes.decide() -> store.workChanged() must still push a fresh SSE snapshot with only firstReview left.
  const decided = await fetch(server.origin + prefix + "/api/assistant/works/" + started.work.work_id + "/reviews/" + encodeURIComponent(secondReview.review_id), {
    method: "POST", signal, headers: controlHeaders(),
    body: JSON.stringify({ decision: "reject", version: secondReview.version }),
  });
  assert.equal(decided.status, 200, await decided.text());

  const oneLeft = await stream.until(frame =>
    frame.type === "snapshot" && frame.view.reviews.length === 1 && frame.view.reviews[0]?.review_id === firstReview.review_id);
  assert.equal(oneLeft.type, "snapshot");
  assert.equal(oneLeft.view.work.state, "waiting-review");

  // Also verify streamChanges forces a snapshot when activity updates while remaining in awaiting-review (e.g. external review settlement).
  const baseRun: AgentRunView = {
    ref: { session_id: "s-1", run_id: "r-1" },
    phase: "awaiting-review",
    turns: [],
    activity: [{ call_id: "c1", name: "change-capability", target: "a", state: "started", summary: "a", at: null, sequence: 1 }],
    awaiting_input: [],
    usage: { tokens: { input: 0, output: 0 } },
    frozen: { role_id: "assistant", execution: "read-only", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: undefined },
    started_at: new Date().toISOString(),
    ended_at: null,
  };
  const nextRun: AgentRunView = {
    ...baseRun,
    activity: [{ call_id: "c1", name: "change-capability", target: "a", state: "failed", summary: "a", ended_by: "person-declined", at: null, sequence: 1 }],
  };
  const diff = streamChanges({
    run: baseRun,
    project: run => ({
      run_id: run.ref.run_id, text: "", materials: [], context: null, started_at: run.started_at, ended_at: run.ended_at, phase: run.phase,
      turns: [], awaiting_input: [],
      activity: run.activity.map(item => ({
        call_id: item.call_id, verb: "change" as const, target: item.target, state: item.state, summary: item.summary,
        ...(item.ended_by === "person-declined" ? { reason: "declined" as const } : {}),
        sequence: item.sequence,
      })),
    }),
  }, []);
  assert.deepEqual(diff(nextRun), { snapshot: true, refreshObjects: false });
  // So does a picture the round took for the person, while it goes on.
  assert.deepEqual(diff({ ...nextRun, pictures: [{ picture_id: "p1", call_id: "c1", media_type: "image/png", at: baseRun.started_at }] }), { snapshot: true, refreshObjects: false });

  // Cleanly finish the Prologue review so host shutdown has no lingering turn.
  const finish = await fetch(server.origin + prefix + "/api/assistant/works/" + started.work.work_id + "/reviews/" + encodeURIComponent(firstReview.review_id), {
    method: "POST", signal, headers: controlHeaders(),
    body: JSON.stringify({ decision: "reject", version: firstReview.version }),
  });
  assert.equal(finish.status, 200);
  await stream.until(frame => frame.type === "snapshot" && frame.view.work.state === "completed");
});

test("S-assistant-stream: answering a parked question when continuation fails pushes SSE snapshot and returns transient problem", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-stream-parked-"));
  await recordingTextModel(t, home, () => toolUseReply([{
    name: "ask-user",
    input: { why: "确认时长", questions: [{ id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true }] },
  }]));

  // Phase 1: ask a question, then shut down cleanly so the round is parked on restart.
  const host1 = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const server1 = await serveTestHost(null, { home, host: host1 });
  const signal = AbortSignal.timeout(30_000);
  const controlHeaders = (token: string, origin: string) => ({
    origin,
    "content-type": "application/json",
    "x-molis-work-control-token": token,
    "x-molis-work-idempotency-key": randomUUID(),
  });
  let workId = "", runId = "", pendingId = "", pendingRevision: number | undefined;
  try {
    const send = await fetch(server1.origin + "/api/assistant/send", {
      method: "POST", signal, headers: controlHeaders(server1.controlToken, server1.origin),
      body: JSON.stringify({ text: "约个复盘会", scope: PERSONAL_SPACE_PROJECT_ID, request_id: randomUUID() }),
    });
    const sent = await send.json() as AssistantSendResult;
    assert.ok(send.ok && sent.work?.session_id, JSON.stringify(sent));
    workId = sent.work.work_id;
    const stream1 = await frames(await fetch(server1.origin + "/api/assistant/works/" + workId + "/stream", {
      signal, headers: { origin: server1.origin, accept: "text/event-stream" },
    }));
    const asked = await stream1.until(frame => frame.type === "snapshot" && Boolean(frame.view.rounds[0]?.awaiting_input.length));
    assert.equal(asked.type, "snapshot");
    runId = asked.view.rounds[0]!.run_id;
    pendingId = asked.view.rounds[0]!.awaiting_input[0]!.pending_id;
    pendingRevision = asked.view.rounds[0]!.awaiting_input[0]!.pending_revision;
  } finally {
    await server1.close();
    await host1.close();
  }

  // Phase 2: restart Host on the same home, open SSE stream, and refuse the automatic continuation turn.
  const host2 = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const server2 = await serveTestHost(null, { home, host: host2 });
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await server2.close();
    await host2.close();
    await rm(home, { recursive: true, force: true });
  });

  const stream2 = await frames(await fetch(server2.origin + "/api/assistant/works/" + workId + "/stream", {
    signal: AbortSignal.any([signal, stop.signal]),
    headers: { origin: server2.origin, accept: "text/event-stream" },
  }));
  const parked = await stream2.until(frame => frame.type === "snapshot" && Boolean(frame.view.rounds[0]?.awaiting_input[0]?.parked));
  assert.equal(parked.type, "snapshot");
  const parkedQuestion = parked.view.rounds[0]!.awaiting_input[0]!;
  pendingRevision = parkedQuestion.pending_revision ?? pendingRevision;

  // Force the automatic next-round dispatch after the parked answer to fail, leaving the answer queued.
  const originalDispatch = AssistantService.prototype.read;
  const serviceInstances = new Set<AssistantService>();
  t.mock.method(AssistantService.prototype, "read", function (this: AssistantService, ...args: Parameters<typeof originalDispatch>) {
    serviceInstances.add(this);
    return originalDispatch.apply(this, args);
  });
  await fetch(server2.origin + "/api/assistant/works/" + workId, { headers: { origin: server2.origin }, signal });
  const liveService = [...serviceInstances][0];
  assert.ok(liveService);
  t.mock.method(liveService.dispatcher, "dispatch", async () => {
    throw new ActionError("actions.model_required", "No model configured for continuation", { text_key: "actions.model_required" });
  });

  const answer = await fetch(server2.origin + "/api/assistant/works/" + workId + "/answer", {
    method: "POST", signal, headers: controlHeaders(server2.controlToken, server2.origin),
    body: JSON.stringify({ run_id: runId, pending_id: pendingId, pending_revision: pendingRevision, answers: [{ question: 0, value: 45 }] }),
  });
  const answered = await answer.json() as AssistantWorkView;
  assert.equal(answer.status, 200, JSON.stringify(answered));
  assert.ok(answered.queued_inputs?.some(item => item.key?.startsWith("answer.")), "HTTP view contains queued parked answer");
  assert.ok(answered.problem?.message && answered.problem?.action, "HTTP view carries transient afterParkedAnswer problem");

  const pushed = await stream2.until(frame =>
    frame.type === "snapshot" && frame.view.rounds[0]!.awaiting_input.length === 0 && Boolean(frame.view.queued_inputs?.some(item => item.key?.startsWith("answer."))));
  assert.equal(pushed.type, "snapshot");
  assert.ok(pushed.view.problem?.message, "SSE snapshot also updates with queued parked answer");
  assert.notEqual(answered.problem!.message, pushed.view.problem!.message, "HTTP response keeps the specific refusal reason beyond generic sessionProblem");
});

test("117-6 a new name reaches the conversation that is open, wherever it was given", { timeout: 60_000 }, async t => {
  const { subscribe, host, text } = await setup(t);
  const { until } = await frames(await subscribe());
  await until(frame => frame.type === "snapshot");
  const { preferences } = host.assistantStore!(), face = { shape: "pot", color: "green" } as const;
  preferences.saveIdentity(LOCAL_PERSON_ACTOR_ID, { ...preferences.identity(LOCAL_PERSON_ACTOR_ID), name: "小舟", face, call: "林禾" });
  const frame = await until(({ type }) => type === "names");
  assert.deepEqual(frame, { type: "names", sequence: frame.sequence, shown: { name: "小舟", face, picture: null } }, "the page is told what it draws, not what the person is called");
  text.end("ok");
});
