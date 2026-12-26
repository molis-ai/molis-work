import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSocketServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/services/models";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const minute = 60_000;

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "model-idle-"));
  let request = Promise.withResolvers<ServerResponse>();
  const server = createServer((req, res) => { req.resume(); request.resolve(res); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  let headers = Promise.withResolvers<Socket>();
  const responses = channel("http.client.response.finish");
  const onResponse = (data: unknown) => {
    const { request, response } = data as { request: ClientRequest; response: IncomingMessage };
    if (request.getHeader("host") === host) headers.resolve(response.socket);
  };
  responses.subscribe(onResponse);
  let minutes: number | undefined;
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "185e0e91-4a73-48ba-8cff-af333d4446fe", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: `http://${host}/v1/messages`, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only", modelIdleMinutes: () => minutes });
  let adapter = await open();
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner",
    directory: { canonical_path: home, realpath_verified: true } };
  t.after(async () => {
    responses.unsubscribe(onResponse);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await adapter.close();
    await rm(home, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return {
    setMinutes(value: number) { minutes = value; },
    async reopen() { await adapter.close(); adapter = await open(); return adapter; },
    async start() {
      request = Promise.withResolvers<ServerResponse>();
      headers = Promise.withResolvers<Socket>();
      const session = await adapter.createSession({ ...owner, title: "Idle watchdog" });
      const handle = await adapter.start({ ...owner, session, role_id: "reader", task: "Read the note",
        role: { role_id: "reader", execution: "read-only", prompts: [], host_tools: [] } });
      const response = await request.promise;
      const ended = Promise.withResolvers<AgentRunView>();
      const unsubscribe = adapter.observe(handle.ref, view => {
        if (["completed", "failed", "stopped", "cancelled"].includes(view.phase) && view.ended_at) ended.resolve(view);
      });
      void ended.promise.then(unsubscribe);
      return {
        ref: handle.ref, response, ended: ended.promise,
        read: () => adapter.read(handle.ref),
        stop: () => adapter.control(handle.ref, { kind: "stop" }),
        async openStream() {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
          const socket = await headers.promise;
          return async (frame: string) => {
            // Let the real HTTP client receive the bytes and its stream parser run before advancing the fake clock.
            const received = once(socket, "data");
            response.write(frame);
            await received;
            await nextTurn();
          };
        },
      };
    },
  };
}

test("a slow first token and a heartbeat-only stream can outlive both the old deadline and an idle window", { timeout: 60_000 }, async t => {
  const model = await fixture(t);
  const run = await model.start();
  t.mock.timers.tick(180_001);
  const frame = await run.openStream();
  await frame(": keep-alive\n\n");
  const gap = (DEFAULT_MODEL_IDLE_MINUTES - 1) * minute;
  for (const heartbeat of [": still computing\n\n", "event: ping\ndata: {\"type\":\"ping\"}\n\n"]) {
    t.mock.timers.tick(gap);
    await frame(heartbeat);
  }
  t.mock.timers.tick(gap);
  run.response.end(await cogniaModelResponse("Ready").text());
  const end = await run.ended;
  assert.equal(end.phase, "completed");
  assert.ok(end.turns.some(turn => turn.kind === "assistant" && turn.text === "Ready"));

  const silent = await model.start();
  const dropped = once(silent.response, "close");
  t.mock.timers.tick(DEFAULT_MODEL_IDLE_MINUTES * minute + 1);
  const idle = await silent.ended;
  assert.equal(idle.phase, "stopped");
  assert.equal(idle.stop_category, "model-idle");
  assert.equal(idle.stop_reason_code, "host");
  await dropped;

  const disconnected = await model.start();
  const send = await disconnected.openStream();
  await send(": heartbeat\n\n");
  disconnected.response.destroy();
  const failure = await disconnected.ended;
  assert.equal(failure.phase, "failed");
  assert.deepEqual([failure.stop_category, failure.model_failure], ["model-failed", "unreachable"]);
});

test("a connection that is never made is as silent as an answer that never comes: the round stops once it has had that time twice, for the way there and for the answer, and nothing is sent again", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "model-connect-")), sockets: Socket[] = [], arrived = Promise.withResolvers<void>();
  // It takes the connection and never says a word, so the handshake hangs and the request never goes out.
  const server = createSocketServer(socket => { sockets.push(socket); socket.on("error", () => {}); arrived.resolve(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "185e0e91-4a73-48ba-8cff-af333d4446fe", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: `https://127.0.0.1:${(server.address() as AddressInfo).port}/v1/messages`, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only", modelIdleMinutes: () => 2 });
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: home, realpath_verified: true } };
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const handle = await adapter.start({ ...owner, session: await adapter.createSession({ ...owner, title: "Never connected" }), role_id: "reader", task: "Read the note",
    role: { role_id: "reader", execution: "read-only", prompts: [], host_tools: [] } });
  const ended = Promise.withResolvers<AgentRunView>(), off = adapter.observe(handle.ref, view => { if (["completed", "failed", "stopped", "cancelled"].includes(view.phase) && view.ended_at) ended.resolve(view); });
  await arrived.promise;
  t.mock.timers.tick(4 * minute - 1_000);
  await nextTurn();
  assert.equal((await adapter.read(handle.ref)).phase, "running");
  t.mock.timers.tick(1_001);
  const end = await ended.promise;
  off();
  assert.deepEqual([end.phase, end.stop_category, end.stop_reason_code, sockets.length], ["stopped", "model-idle", "host", 1]);
});

test("the next round takes the changed idle interval, and a person's stop cancels immediately", { timeout: 60_000 }, async t => {
  const model = await fixture(t);
  model.setMinutes(2);
  const silent = await model.start();
  const frame = await silent.openStream();
  t.mock.timers.tick(minute);
  await frame(": heartbeat\n\n");
  model.setMinutes(4);
  // Each part arrives within the original two-minute window. The tool call stays incomplete.
  const event = (type: string, fields: object) => frame(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  await event("message_start", { message: { id: "slow", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 1 } } });
  await event("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
  t.mock.timers.tick(minute + 1);
  await event("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "Considering" } });
  t.mock.timers.tick(minute + 1);
  await event("content_block_stop", { index: 0 });
  await event("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
  t.mock.timers.tick(minute + 1);
  await event("content_block_delta", { index: 1, delta: { type: "text_delta", text: "Checking" } });
  t.mock.timers.tick(minute + 1);
  await event("content_block_stop", { index: 1 });
  await event("content_block_start", { index: 2, content_block: { type: "tool_use", id: "call", name: "read", input: {} } });
  t.mock.timers.tick(minute + 1);
  await event("content_block_delta", { index: 2, delta: { type: "input_json_delta", partial_json: "{" } });
  t.mock.timers.tick(2 * minute - 1);
  assert.equal((await silent.read()).phase, "running");
  t.mock.timers.tick(2);
  assert.equal((await silent.ended).stop_category, "model-idle");
  const restored = await model.reopen();
  const reopened = await restored.read(silent.ref);
  assert.equal(reopened.phase, "stopped");
  assert.equal(reopened.stop_category, "model-idle");

  const stopped = await model.start();
  t.mock.timers.tick(2 * minute + 1);
  assert.equal((await stopped.read()).phase, "running");
  const dropped = once(stopped.response, "close");
  await stopped.stop();
  await dropped;
  const end = await stopped.ended;
  assert.equal(end.phase, "stopped");
  assert.equal(end.stop_reason_code, "person");
  assert.notEqual(end.stop_category, "model-idle");
});

test("P1-19: subagent initial run, subagent continuation, and on-demand material reading outlive 15 minutes with heartbeats, and continuation honors modelIdleMinutes", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "subagent-no-wallclock-"));
  const sockets = new Map<string, ReturnType<typeof Promise.withResolvers<Socket>>>();
  const socketFor = (id: string) => {
    let slot = sockets.get(id);
    if (!slot) { slot = Promise.withResolvers<Socket>(); sockets.set(id, slot); }
    return slot;
  };
  const pendingStreams = new Map<string, ReturnType<typeof Promise.withResolvers<ServerResponse>>>();
  const streamFor = (id: string) => {
    let slot = pendingStreams.get(id);
    if (!slot) { slot = Promise.withResolvers<ServerResponse>(); pendingStreams.set(id, slot); }
    return slot;
  };
  let parentTurn = 0;
  let childTurn = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw) as { system?: unknown; messages: Array<{ role: string; content: string | Array<{ text?: string }> }> };
    const text = body.messages
      .filter(m => m.role === "user")
      .map(m => typeof m.content === "string" ? m.content : m.content.map(part => part.text ?? "").join(""))
      .join("\n");
    if (text.includes("ON_DEMAND_LONG_READ")) {
      streamFor("material").resolve(res);
      return;
    }
    if (text.includes("LONG_CHILD_TASK")) {
      childTurn += 1;
      streamFor(`child-${childTurn}`).resolve(res);
      return;
    }
    parentTurn += 1;
    if (parentTurn === 1) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0];
      assert.ok(character);
      const reply = cogniaScriptedResponse({ name: "dispatch-subagent", input: { instruction: "LONG_CHILD_TASK", tools: ["read"], character, idempotencyKey: "long-child", maxTurns: 2 } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(await reply.text());
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(await cogniaModelResponse("Parent dispatched.").text());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const responses = channel("http.client.response.finish");
  const onResponse = (data: unknown) => {
    const { request, response } = data as { request: ClientRequest; response: IncomingMessage };
    const id = response.headers["x-stream-id"];
    if (request.getHeader("host") === host && typeof id === "string") socketFor(id).resolve(response.socket);
  };
  responses.subscribe(onResponse);
  let minutes = 5;
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "185e0e91-4a73-48ba-8cff-af333d4446ff", appVersion: "1.0.0" },
    storageRoot: join(home, "runtime"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: `http://${host}/v1/messages`, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
    modelIdleMinutes: () => minutes,
  });
  t.after(async () => {
    responses.unsubscribe(onResponse);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await adapter.close();
    await rm(home, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const openStream = async (id: string) => {
    const res = await streamFor(id).promise;
    res.writeHead(200, { "content-type": "text/event-stream", "x-stream-id": id });
    res.flushHeaders();
    const socket = await socketFor(id).promise;
    return {
      res,
      async heartbeat() {
        const received = once(socket, "data");
        res.write(": keep-alive\n\n");
        await received;
        await nextTurn();
      },
    };
  };
  const waitRun = (ref: AgentRunRef) => {
    const done = Promise.withResolvers<AgentRunView>();
    const unsub = adapter.observe(ref, view => {
      if (["completed", "failed", "stopped", "cancelled"].includes(view.phase) && view.ended_at) done.resolve(view);
    });
    void adapter.read(ref).then(view => {
      if (["completed", "failed", "stopped", "cancelled"].includes(view.phase) && view.ended_at) done.resolve(view);
    });
    return done.promise.finally(unsub);
  };

  const waitSubagent = async (parentRef: AgentRunRef, runId: string) => {
    for (;;) {
      const row = (await adapter.subagents!.list(parentRef)).find(item => item.child_run?.run_id === runId);
      if (row && row.state !== "running") return row;
      await nextTurn();
    }
  };

  // 1. Initial subagent survives past 15 minutes (20 minutes total with 4-minute heartbeats).
  const agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue }); agentHost.register(adapter);
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install", actor_id: "owner" };
  const directory = { canonical_path: home, realpath_verified: true };
  const manifest = structuredClone(codingAgentManifest);
  manifest.subagents!.roles = manifest.subagents!.roles.filter(role => role.role_id === "coding-reviewer");
  const session = await adapter.createSession({ ...owner, title: "Subagent longevity" });
  const parent = await agentHost.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Dispatch long child" },
    { manifest, prompts: codingPrompts, authorizedDirectories: [home] });
  const child1Stream = await openStream("child-1");
  const [child1Row] = await adapter.subagents!.list(parent.ref);
  assert.ok(child1Row?.child_run);
  for (let i = 0; i < 5; i += 1) {
    t.mock.timers.tick(4 * minute);
    await child1Stream.heartbeat();
  }
  child1Stream.res.end(await cogniaModelResponse("Child 1 survived 20m").text());
  const child1View = await waitSubagent(parent.ref, child1Row.child_run.run_id);
  assert.equal(child1View.state, "completed", "initial subagent must not be killed by 15m wall-clock timer");
  await waitRun(parent.ref);

  // 2. Subagent continuation also survives past 15 minutes with heartbeats.
  const cont1 = await adapter.subagents!.command!(parent.ref, child1Row.subagent_id,
    { kind: "continue", child_run: child1Row.child_run, text: "Continue slowly", request_id: "cont-1" },
    { actor_id: owner.actor_id, original_text: "Continue slowly", execution: {} });
  assert.equal(cont1.state, "applied", JSON.stringify(cont1));
  const child2Stream = await openStream("child-2");
  const [child2Row] = await adapter.subagents!.list(parent.ref);
  assert.ok(child2Row?.child_run && child2Row.child_run.run_id !== child1Row.child_run.run_id);
  for (let i = 0; i < 5; i += 1) {
    t.mock.timers.tick(4 * minute);
    await child2Stream.heartbeat();
  }
  child2Stream.res.end(await cogniaModelResponse("Continuation survived 20m").text());
  const child2View = await waitSubagent(parent.ref, child2Row.child_run.run_id);
  assert.equal(child2View.state, "completed", "continued subagent must not be killed by 15m wall-clock timer");

  // 3. Subagent continuation honors modelIdleMinutes when silent.
  minutes = 2;
  const extended = await adapter.subagents!.command!(parent.ref, child2Row.subagent_id,
    { kind: "extend-budget", child_run: child2Row.child_run, attempts: 1, request_id: "more-1" },
    { actor_id: owner.actor_id, execution: {} });
  assert.equal(extended.state, "applied", JSON.stringify(extended));
  const cont2 = await adapter.subagents!.command!(parent.ref, child2Row.subagent_id,
    { kind: "continue", child_run: child2Row.child_run, text: "Go silent", request_id: "cont-2" },
    { actor_id: owner.actor_id, original_text: "Go silent", execution: {} });
  assert.equal(cont2.state, "applied", JSON.stringify(cont2));
  const child3Res = await streamFor("child-3").promise;
  const [child3Row] = await adapter.subagents!.list(parent.ref);
  assert.ok(child3Row?.child_run && child3Row.child_run.run_id !== child2Row.child_run.run_id);
  const dropped = once(child3Res, "close");
  t.mock.timers.tick(2 * minute + 1);
  await dropped;
  const child3View = await waitSubagent(parent.ref, child3Row.child_run.run_id);
  assert.notEqual(child3View.state, "completed", "silent subagent continuation stops on idle watchdog");

  // 4. On-demand material reading survives past 15 minutes with heartbeats.
  minutes = 5;
  const materialPromise = adapter.inference.completeTextResult({
    protocol: "anthropic-compatible",
    endpoint: `http://${host}/v1/messages`,
    model: "fixture",
    credential_ref: "fixture",
    resolveCredential: () => "fixture-only",
    timeout_ms: 2_147_483_647,
    max_output_tokens: 1024,
    prompt: "ON_DEMAND_LONG_READ",
    text_materials: [{ material_id: "m1", title: "Long doc", delivery: "on-demand", text: "Material body" }],
  });
  const materialStream = await openStream("material");
  for (let i = 0; i < 5; i += 1) {
    t.mock.timers.tick(4 * minute);
    await materialStream.heartbeat();
  }
  materialStream.res.end(await cogniaModelResponse("Material answer after 20m").text());
  const materialResult = await materialPromise;
  assert.equal(materialResult.state, "completed");
  assert.equal(materialResult.value, "Material answer after 20m");
});
