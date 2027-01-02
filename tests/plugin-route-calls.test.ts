import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { PluginDefinition, PluginRouteBinding, PluginRouteRequest, PluginRouteResponse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, chunkedJsonRoute, defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";
import { PluginRouteRouter, PluginRuntime, PluginSupervisor, inertAfterStop, type PluginActiveInstance, type PluginHostLifecycle, type StoppedServiceCall } from "@molis-ai/molis-work-plugin-runtime";
import { deferred } from "./fixtures/home-runtime.js";
import { streamProbe } from "./fixtures/plugin-stream.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";

// BL-403: a route an activation offers is a call of its own, as an action is; when the activation is withdrawn the Runtime answers
// the request with 403 and ends the call, so what the handler calls afterwards does nothing (BL-411). BL-404: a route's coded
// failure is answered by its kind there and then, so a hand-written route needs no catch of its own.

const PLUGIN_ID = "306e8b7f-531c-4503-9c63-8064e0cad48f";

interface Probe {
  ping(): string | undefined;
}

/** One activation of the plugin below: a service that refuses once `end` says the activation is over, wrapped as the Host wraps its services. */
interface Activation {
  readonly probe: Probe;
  end(): void;
}

async function routesPlugin(declared: readonly string[], routes: (activation: Activation) => PluginRouteBinding[]) {
  const activations: Activation[] = [], noted: StoppedServiceCall[] = [], ends = new WeakMap<object, () => void>();
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: PLUGIN_ID, name: "Route calls",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      routes: declared.map(route_id => ({ route_id, method: "POST" as const, path: `/${route_id}` })) },
    async start(context) {
      let over = false;
      const probe = inertAfterStop<Probe>({ ping() { if (over) throw new ActionError("actions.forbidden", "这个插件实例已停止", { text_key: "" }); return "pong"; } },
        () => over, call => { noted.push(call); });
      const activation: Activation = { probe, end: () => { over = true; } };
      activations.push(activation); ends.set(context, activation.end);
      return { routes: routes(activation) };
    },
    async stop(context) { ends.get(context)?.(); },
  };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }), { install } = runtime.install({ definition, deployment: "local", grants: [] });
  await runtime.start(install.install_id);
  const route = (route_id: string): PluginRouteBinding => {
    const offered = runtime.contribution(install.install_id);
    const binding = offered?.routes?.find(candidate => candidate.route_id === route_id);
    assert.ok(binding, `the running activation offers ${route_id}`);
    return binding;
  };
  return { runtime, installId: install.install_id, activations, noted, route };
}

const request = (route_id: string): PluginRouteRequest =>
  ({ method: "POST", pathname: `/api/plugins/${PLUGIN_ID}/${route_id}`, params: {}, query: {}, body: {}, actor_id: "owner" });

/** The answer a promise came to within a moment; fails when it is still waiting or failed. */
async function answered(promise: Promise<PluginRouteResponse>): Promise<PluginRouteResponse & { body: { code?: string } }> {
  const outcome = await within(promise);
  assert.notEqual(outcome, PENDING, "the request is answered, not left waiting");
  assert.ok(outcome && typeof outcome === "object" && "value" in outcome, "the request is answered, not failed");
  return outcome.value as PluginRouteResponse & { body: { code?: string } };
}

test("BL403-01 a hand-written route that waits is answered 403 once its activation stops, and what it calls afterwards does nothing", async () => {
  const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>(), later: unknown[] = [], failures: unknown[] = [];
  const heard = (error: unknown) => { failures.push(error); };
  process.on("unhandledRejection", heard); process.on("uncaughtException", heard);
  try {
    const plugin = await routesPlugin(["slow"], ({ probe }) => [{ route_id: "slow", async handle() {
      entered.resolve(); await gate.promise;
      later.push(probe.ping());
      return { status: 200, body: { done: true } };
    } }]);
    const pending = plugin.route("slow").handle(request("slow"));
    await entered.promise;
    await plugin.runtime.stop(plugin.installId);
    const answer = await answered(Promise.resolve(pending));
    assert.equal(answer.status, 403);
    assert.equal(answer.body.code, "actions.forbidden");
    gate.resolve();
    await new Promise(resolve => { setImmediate(resolve); });
    assert.deepEqual(later, [undefined], "the refused call made after the stop throws nothing");
    assert.deepEqual(plugin.noted, [{ service: "ping", method: "ping" }]);
    assert.deepEqual(failures, [], "nothing reaches the top of the process");
  } finally { process.off("unhandledRejection", heard); process.off("uncaughtException", heard); }
});

test("BL403-02 a route kept from a stopped, crashed or replaced activation is refused with 403 before its handler runs", async () => {
  let calls = 0;
  const plugin = await routesPlugin(["count"], () => [{ route_id: "count", handle() { calls += 1; return { status: 200, body: { calls } }; } }]);
  const first = plugin.route("count");
  assert.deepEqual(await first.handle(request("count")), { status: 200, body: { calls: 1 } });
  await plugin.runtime.stop(plugin.installId);
  const stopped = await answered(Promise.resolve(first.handle(request("count"))));
  assert.equal(stopped.status, 403);
  assert.equal(stopped.body.code, "actions.forbidden");
  await plugin.runtime.start(plugin.installId);
  const second = plugin.route("count");
  assert.notEqual(second, first);
  assert.equal((await first.handle(request("count"))).status, 403, "a new activation does not bring the old one's route back");
  assert.deepEqual(await second.handle(request("count")), { status: 200, body: { calls: 2 } });
  await plugin.runtime.reportCrash(plugin.installId);
  assert.equal((await second.handle(request("count"))).status, 403);
  assert.equal(calls, 2, "no refused request reached the handler");
});

test("BL403-03 inside an open route a refusal reaches the handler; after the route ended, outside every call, it does nothing", async () => {
  const fired = Promise.withResolvers<unknown>();
  const plugin = await routesPlugin(["ping", "later"], ({ probe }) => [
    { route_id: "ping", handle() { return { status: 200, body: { answer: probe.ping() } }; } },
    { route_id: "later", handle() { setTimeout(() => { fired.resolve(probe.ping()); }, 0); return { status: 200, body: {} }; } },
  ]);
  const activation = plugin.activations[0]!;
  assert.deepEqual(await plugin.route("ping").handle(request("ping")), { status: 200, body: { answer: "pong" } });
  // The activation's stop hook has returned while its routes are still offered: the moment a crash's stop leaves before the
  // Runtime withdraws them. A request then is a call still under way, and its caller hears the refusal.
  activation.end();
  const refused = await plugin.route("ping").handle(request("ping"));
  assert.equal(refused.status, 403);
  assert.equal((refused.body as { code: string }).code, "actions.forbidden");
  assert.deepEqual(plugin.noted, [], "a refusal the route's caller hears is not swallowed");
  assert.equal(activation.probe.ping(), undefined, "outside every call the refusal throws nothing");
  assert.equal((await plugin.route("later").handle(request("later"))).status, 200);
  assert.equal(await fired.promise, undefined, "a timer the route left runs after the route ended, outside every call");
  assert.equal(plugin.noted.length, 2);
});

const exampleErrors = defineErrorCodes("example", { gone: "not_found" });

test("BL404-01 a route's coded failure is answered by its kind, with its code and details, whichever class raised it", async () => {
  const plugin = await routesPlugin(["foreign", "declared"], () => [
    // A failure of a bundle that holds its own copy of the error class: read by its shape, as the Host's other exits read it.
    { route_id: "foreign", handle() { throw Object.assign(new Error("没有这一项"), { code: "example.thing_missing", kind: "not_found", details: { id: "a1" } }); } },
    { route_id: "declared", async handle() { await Promise.resolve(); throw exampleErrors.gone("已经删除", { key: "" }, { id: "b2" }); } },
  ]);
  assert.deepEqual(await plugin.route("foreign").handle(request("foreign")),
    { status: 404, body: { error: "没有这一项", code: "example.thing_missing", details: { id: "a1" } } });
  assert.deepEqual(await plugin.route("declared").handle(request("declared")),
    { status: 404, body: { error: "已经删除", code: "example.gone", details: { id: "b2" } } });
});

test("BL404-02 a failure with no code of ours goes on to the Host, which answers it with its generic sentence", async () => {
  const bug = new Error("/Users/example/private 读取失败"), system = Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
  const plugin = await routesPlugin(["bug", "system"], () => [
    { route_id: "bug", async handle() { throw bug; } },
    { route_id: "system", handle() { throw system; } },
  ]);
  await assert.rejects(Promise.resolve(plugin.route("bug").handle(request("bug"))), error => error === bug);
  await assert.rejects(Promise.resolve(plugin.route("system").handle(request("system"))), error => error === system);
});

test("P1-07 PluginRouteRouter enforces abort/authority/grants both before lazy ensureStarted and after worker start before handle", async () => {
  const manifest = {
    plugin_uuid: PLUGIN_ID,
    name: "Lazy Route Guard",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }],
    permissions: [{ permission: "notes:write", reason: "write notes" }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    routes: [{ route_id: "save", method: "POST" as const, path: "/save", permission: "notes:write" }],
  };
  let started = 0, handled = 0, held = true, currentOk = true, gen = 1;
  let onEnsureStarted: (() => void) | undefined;
  const instance = {
    install_id: PLUGIN_ID,
    active: () => true,
    watch: () => () => {},
    contribution: {
      routes: [{
        route_id: "save",
        handle: async () => { handled += 1; return { status: 200, body: { ok: true } }; },
      }],
    },
  };
  const lifecycle: PluginHostLifecycle = {
    manifest: () => manifest,
    contract: () => undefined,
    generation: () => gen,
    installation: () => ({ install_id: PLUGIN_ID, installation_generation: "g1", manifest_digest: "d1", running: true, holds: () => held }),
    enabledPluginIds: () => [PLUGIN_ID],
    activeInstance: () => undefined,
    ensureStarted: async () => {
      started += 1;
      onEnsureStarted?.();
      return instance;
    },
  };
  const router = new PluginRouteRouter(lifecycle, [manifest]);
  const dispatch = (signal?: AbortSignal) => router.dispatch({
    method: "POST",
    pathname: `/api/plugins/${PLUGIN_ID}/save`,
    query: {},
    body: {},
    actor_id: "owner",
    holds: () => held,
    execution: {
      ...(signal ? { signal } : {}),
      beforeEffect: async () => {},
      assert_authority_current: () => { if (!currentOk) throw new ActionError("actions.forbidden", "authority revoked", { text_key: "" }); },
    },
  });

  // 1. Aborted BEFORE ensureStarted -> never starts the plugin
  const preAborted = new AbortController();
  preAborted.abort(new ActionError("actions.cancelled", "cancelled", { text_key: "" }));
  const abortedAnswer = await dispatch(preAborted.signal);
  assert.equal((abortedAnswer?.body as { code?: string })?.code, "actions.cancelled");
  assert.equal(started, 0, "aborted request never triggers lazy ensureStarted");

  // 2. Authority revoked BEFORE ensureStarted -> never starts the plugin
  currentOk = false;
  const authBeforeAnswer = await dispatch();
  assert.equal(authBeforeAnswer?.status, 403);
  assert.equal((authBeforeAnswer?.body as { code?: string })?.code, "actions.forbidden");
  assert.equal(started, 0, "unauthorized request never triggers lazy ensureStarted");
  currentOk = true;

  // 3. Permission revoked DURING ensureStarted -> handle never executes
  onEnsureStarted = () => { held = false; };
  const grantAfterAnswer = await dispatch();
  assert.equal(grantAfterAnswer?.status, 403);
  assert.equal((grantAfterAnswer?.body as { code?: string })?.code, "actions.forbidden");
  assert.equal(started, 1);
  assert.equal(handled, 0, "handler does not run when grant is revoked during lazy start");
  held = true;

  // 4. Authority revoked DURING ensureStarted -> handle never executes
  onEnsureStarted = () => { currentOk = false; };
  const authAfterAnswer = await dispatch();
  assert.equal(authAfterAnswer?.status, 403);
  assert.equal((authAfterAnswer?.body as { code?: string })?.code, "actions.forbidden");
  assert.equal(handled, 0, "handler does not run when authority expires during lazy start");
  currentOk = true;

  // 5. Generation changed DURING ensureStarted -> rejected cleanly without running handler
  onEnsureStarted = () => { gen += 1; };
  const genChangedAnswer = await dispatch();
  assert.equal((genChangedAnswer?.body as { code?: string })?.code, "actions.plugin_unavailable");
  assert.equal(handled, 0, "handler does not run when plugin generation changed during lazy start");

  // 6. Happy path succeeds
  onEnsureStarted = undefined;
  const ok = await dispatch();
  assert.deepEqual(ok, { status: 200, body: { ok: true } });
  assert.equal(handled, 1);
});

// RAC-24: finished, failed and cancelled dispatches release their instance watcher.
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
