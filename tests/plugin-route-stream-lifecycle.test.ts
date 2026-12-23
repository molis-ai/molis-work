import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
// RAC-24: finished, failed and cancelled dispatches release their instance watcher.
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { chunkedJsonRoute } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginRouteRouter, PluginRuntime, PluginSupervisor, type PluginActiveInstance } from "@molis-ai/molis-work-plugin-runtime";
import { deferred } from "./fixtures/home-runtime.js";
import { streamProbe } from "./fixtures/plugin-stream.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";

test("the Host shares the chunked JSON buffer across routes and projects for one actor", async () => {
  const probe = streamProbe(), runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }), supervisor = new PluginSupervisor(runtime);
  const received: unknown[] = [];
  const routes = ["first", "second"];
  const definition = { ...probe.definition, manifest: { ...probe.definition.manifest, actions: [],
    routes: routes.map(route_id => ({ route_id, method: "POST" as const, path: `/${route_id}` })) },
    start: async () => ({ routes: routes.map(route_id => chunkedJsonRoute({ route_id, handle(request) {
      received.push(request.body);
      return { status: 200, body: request.body };
    } })) }) };
  const started = await supervisor.start([{ definition }]);
  assert.deepEqual(started.running, [probe.id], JSON.stringify(started.failed));
  const router = new PluginRouteRouter(supervisor, [definition.manifest]);
  const send = (actor_id: string, pathname: string, project_id: string, id: string, offset: number, text: string, final = false) => router.dispatch({
    method: "POST", pathname: `/api/plugins/${probe.id}/${pathname}`, actor_id, execution: { project_id, beforeEffect: async () => {} }, body: { chunked_json: { id, offset, text, final } },
  });
  const first = crypto.randomUUID(), other = crypto.randomUUID();
  try {
    assert.equal((await send("person", "first", "p1", first, 0, '"'))?.status, 200);
    assert.equal((await send("person", "first", "p2", other, 0, '"'))?.status, 409);
    assert.equal((await send("person", "second", "p1", other, 0, '"'))?.status, 409);
    assert.deepEqual(await send("another-person", "second", "p2", other, 0, '"unrelated"', true), { status: 200, body: "unrelated" });
    const piece = "界".repeat(32_000);
    const limit = 32 * 1024 * 1024;
    let overflow;
    for (let offset = 1, count = 1; count <= limit + Buffer.byteLength(piece); offset += piece.length, count += Buffer.byteLength(piece)) {
      const sent = await send("person", "first", "p1", first, offset, piece);
      if (sent?.status !== 200) { overflow = sent; break; }
    }
    assert.equal(overflow?.status, 413);
    assert.equal((overflow?.body as { code?: string })?.code, "actions.input_too_large");
    assert.deepEqual(received, ["unrelated"], "the oversized request never dispatches");
    assert.deepEqual(await send("person", "second", "p2", other, 0, '"🟢 ready"', true), { status: 200, body: "🟢 ready" });
  } finally { await runtime.stop(supervisor.state(probe.id)!.install_id!); }
});

test("W5-01-STREAM-05 repeated success, throw, cancellation and stop release every instance watcher", async () => {
  const probe = streamProbe(), runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }), supervisor = new PluginSupervisor(runtime);
  // This test exercises the Runtime router alone; it needs no Host action registry or business storage binding.
  const definition = { ...probe.definition, manifest: { ...probe.definition.manifest, actions: [],
    routes: probe.definition.manifest.routes!.filter(route => route.route_id === "direct") },
    start: async () => ({ routes: [{ route_id: "direct", handle: (request: PluginRouteRequest) => probe.behavior.route(request) }] }) };
  const started = await supervisor.start([{ definition }]);
  assert.deepEqual(started.running, [probe.id], JSON.stringify(started.failed));
  const watching = openWatches(supervisor);
  const router = new PluginRouteRouter(supervisor, [definition.manifest]);
  for (let round = 0; round < 3; round++) for (const outcome of ["success", "throw", "cancel", "stop"] as const) {
    const entered = deferred(), release = deferred(), finished = deferred(), abort = new AbortController();
    let captured: PluginRouteRequest | undefined, stopped = 0, effects = 0;
    probe.behavior.route = async request => {
      captured = request; entered.resolve();
      try { await release.promise; if (outcome === "throw") throw new Error("handler failed"); await request.execution!.beforeEffect(); effects++; return { status: 200, body: "done" }; }
      finally { finished.resolve(); }
    };
    const result = router.dispatch({ method: "POST", pathname: `/api/plugins/${probe.id}/direct`, actor_id: "person",
      execution: { signal: abort.signal, beforeEffect: async () => { abort.signal.throwIfAborted(); } }, emit: () => {},
      stopped: () => { stopped++; abort.abort(new ActionError("actions.cancelled", "stopped", { text_key: "" })); } });
    const expected = outcome === "throw" ? assert.rejects(result, /handler failed/) : result;
    await entered.promise; assert.equal(watching.size, 1, "an active instance keeps its watch");
    if (outcome === "cancel") abort.abort(new ActionError("actions.cancelled", "cancelled", { text_key: "" }));
    else if (outcome === "stop") {
      await runtime.stop(supervisor.state(probe.id)!.install_id!);
      assert.equal(stopped, 1, "the stop itself tells the stream, with no timer to wait for");
    } else release.resolve();
    const answer = await expected;
    if (outcome === "success") assert.deepEqual(answer, { status: 200, body: "done" });
    if (outcome === "cancel" || outcome === "stop") {
      assert.deepEqual(answer, { status: 499, body: { error: outcome === "cancel" ? "cancelled" : "stopped", code: "actions.cancelled" } });
      await assert.rejects(captured!.execution!.beforeEffect(), { code: "actions.cancelled" });
      assert.throws(() => captured!.emit!({ stage: "late", progress: 1 }), { code: "actions.cancelled" });
    }
    assert.equal(watching.size, 0, `${outcome} released the watch before a late handler returns`);
    release.resolve(); await finished.promise;
    assert.equal(effects, outcome === "success" ? 1 : 0, `${outcome} cannot apply a late effect`);
    if (outcome === "stop") await supervisor.restart(probe.id);
  }
});

// BL-964: the router and the withdrawal of an activation's routes ask one test for a streamed route (the Manifest's POST "ndjson").
// When the activation's contribution is withdrawn, a plain request still waiting is answered 403 at once, while a stream in progress
// is not cut short by that 403: the router's instance watch cancels it, and its late tail applies no effect.
test("W5-01-STREAM-06 withdrawing a contribution answers a waiting plain request 403 at once and cancels a stream in progress", async () => {
  const probe = streamProbe(), runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }), supervisor = new PluginSupervisor(runtime);
  const plainEntered = deferred(), streamEntered = deferred(), release = deferred();
  let streamEffects = 0;
  const plain = async () => { plainEntered.resolve(); await release.promise; return { status: 200, body: "done" }; };
  const streamed = async (request: PluginRouteRequest) => {
    streamEntered.resolve(); await release.promise;
    await request.execution!.beforeEffect(); streamEffects++;
    return { status: 200, body: "done" };
  };
  const definition = { ...probe.definition, manifest: { ...probe.definition.manifest, actions: [],
    routes: probe.definition.manifest.routes!.filter(route => route.route_id === "json" || route.route_id === "direct") },
    start: async () => ({ routes: [{ route_id: "json", handle: plain }, { route_id: "direct", handle: streamed }] }) };
  assert.deepEqual(definition.manifest.routes.map(route => [route.route_id, route.method, route.stream ?? null]), [["json", "POST", null], ["direct", "POST", "ndjson"]]);
  const started = await supervisor.start([{ definition }]);
  assert.deepEqual(started.running, [probe.id], JSON.stringify(started.failed));
  const watching = openWatches(supervisor);
  const router = new PluginRouteRouter(supervisor, [definition.manifest]);
  const call = (route: string) => {
    const abort = new AbortController();
    let stopped = 0;
    const answer = router.dispatch({ method: "POST", pathname: `/api/plugins/${probe.id}/${route}`, actor_id: "person",
      execution: { signal: abort.signal, beforeEffect: async () => { abort.signal.throwIfAborted(); } }, emit: () => {},
      stopped: () => { stopped++; abort.abort(new ActionError("actions.cancelled", "stopped", { text_key: "" })); } });
    return { answer, stopped: () => stopped };
  };
  const plainCall = call("json"), streamCall = call("direct");
  await Promise.all([plainEntered.promise, streamEntered.promise]);
  assert.equal(watching.size, 1, "only the stream is watched");

  await runtime.stop(supervisor.state(probe.id)!.install_id!);
  const refused = await within(plainCall.answer);
  assert.ok(refused !== PENDING && "value" in (refused as object), "the plain request is answered while its handler still waits");
  const { body: { error, ...failure }, ...response } = (refused as { value: { status: number; body: Record<string, unknown> } }).value;
  assert.ok(typeof error === "string" && error.length > 0);
  assert.deepEqual({ ...response, body: failure }, { status: 403, body: { code: "actions.forbidden", text_key: "common.error.plugin-unavailable" } });
  assert.equal(streamCall.stopped(), 1, "the router's watch tells the stream its instance stopped, as the stop happens");
  assert.deepEqual(await streamCall.answer, { status: 499, body: { error: "stopped", code: "actions.cancelled" } });
  assert.equal(watching.size, 0, "the cancelled stream let go of its watch");
  release.resolve();
  await new Promise(resolve => { setImmediate(resolve); });
  assert.equal(streamEffects, 0, "the cancelled stream's late tail applies no effect");
  assert.equal(plainCall.stopped(), 0, "a plain request is not watched");
});

/** The watches the router holds open on the Supervisor's instances: each one's `end` taken back removes it. */
function openWatches(supervisor: PluginSupervisor): Set<object> {
  const open = new Set<object>(), activeInstance = supervisor.activeInstance.bind(supervisor);
  supervisor.activeInstance = (pluginId: string): PluginActiveInstance | undefined => {
    const instance = activeInstance(pluginId);
    return instance && { ...instance, watch(stopped) {
      const token = {}; open.add(token);
      const end = instance.watch(() => { open.delete(token); stopped(); });
      return () => { open.delete(token); end(); };
    } };
  };
  return open;
}
