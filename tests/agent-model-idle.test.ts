import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ClientRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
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
  assert.equal(failure.stop_category, "network");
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
