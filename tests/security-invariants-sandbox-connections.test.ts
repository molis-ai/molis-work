import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { createPluginConnectionsClient, runInPluginAction, type PluginConnectionDispatch, type PluginConnectionsPort } from "@molis-ai/molis-work-plugin-runtime";
import { createPluginConnectionsPort, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { startService } from "./fixtures/integration-plugins.js";
import { code, codePackageServices, SERVICES_PLUGIN_ID, serviceAction, servicesCode } from "./fixtures/code-package-services.js";

// S-60 for `services.connections` (PG-017 P2; S-57 is the service itself): an installed code package sends requests through the account the
// person bound to a slot. Its code runs in the ExtensionHost's worker and reaches the Host's own client (`createPluginConnectionsClient`), the
// same client every plugin gets, which asks what it asks every plugin: the Manifest's slot, the grant, the running concurrent action, a
// read-only call, the address, the call's authority. What these tests assert is the refusal, crossing the worker with the same code, with
// the real client in front of a port the test holds (nothing leaves the machine).

const PROJECT = "p", INSTALL = "install-sbx";
const BEARER = "fixture-bearer-for-s60";
const URL_OK = "https://api.github.com/user";

const manifest = (binding?: "per_record"): PluginManifest => ({
  plugin_uuid: SERVICES_PLUGIN_ID, name: "Code package connections probe",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: ["storage:private", "connections:use"].map(permission => ({ permission, reason: "probe" })),
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  connections: { slots: [{ slot_id: "github", service_id: "github", reason: "probe", ...(binding ? { binding } : {}) }] },
});

/** The plugin's own code: each action hands its input to `services.connections`, as a plugin's handler does. */
const CODE = servicesCode({
  "example.code.request": "return services.connections.request(input.slot, input.request);",
  "example.code.describe": "return services.connections.describe(input.slot, input.record_key);",
  "example.code.release": "await services.connections.release(input.slot, input.record_key); return null;",
});
const COMMAND = (id: string) => serviceAction(id, { permissions: ["connections:use"] });
const QUERY = (id: string) => serviceAction(id, { operation: "query", permissions: ["connections:use"] });
const ok: PluginConnectionResponse = { status: 200, headers: {}, body: "{}", authenticated: false };
const request = (extra: Record<string, unknown> = {}) => ({ slot: "github", request: { url: URL_OK, ...extra } });

async function rig(t: TestContext, reply: (dispatch: PluginConnectionDispatch) => Promise<PluginConnectionResponse> = async () => ok) {
  const sent: PluginConnectionDispatch[] = [], state = { granted: true, active: true, abort: new AbortController() };
  const port: PluginConnectionsPort = {
    async request(_target, dispatch) { await dispatch.beforeEffect(); sent.push(dispatch); return reply(dispatch); },
    describe: () => ({ bound: false }), release: () => {},
  };
  const gate = { install_id: INSTALL, installation_generation: "g1",
    assertActive: () => { if (!state.active) throw new ActionError("actions.forbidden", "实例已停止", { text_key: "" }); },
    requireGrant: (permission: string) => { if (!state.granted) throw new ActionError("actions.forbidden", `没有 ${permission}`, { text_key: "" }); } };
  const client = createPluginConnectionsClient(manifest(), port, gate);
  const started = await (await codePackageServices(t)).start(CODE, { connections: client }, { install_id: INSTALL });
  type Options = { definition?: ReturnType<typeof COMMAND>; beforeEffect?: () => Promise<void>; outside?: boolean };
  const call = (input: unknown, options: Options = {}) => started.call("example.code.request", input, { definition: options.definition ?? COMMAND("example.code.request"),
    outside: options.outside, caller: { signal: state.abort.signal, ...(options.beforeEffect ? { beforeEffect: options.beforeEffect } : {}) } });
  return { sent, state, call, client, gate };
}

/** Real persisted binding and Host port behind the Runtime's client, the plugin's code calling it from the worker. */
async function recordRig(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "code-connection-records-")); t.after(() => rm(home, { recursive: true, force: true }));
  const scopeId = pluginBindingScope({ install_id: INSTALL, project_id: PROJECT, record_key: "src-1" });
  await startService(home, "github");
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "Sandbox GitHub", token: BEARER }));
  withConnectorConnections(home, store => store.bind({ scopeId, pluginId: SERVICES_PLUGIN_ID, slotId: "github", serviceId: "github", connectionId: connection.connection_id }));
  const hostPort = createPluginConnectionsPort(home), calls = { describe: 0, release: 0 };
  const client = createPluginConnectionsClient(manifest("per_record"), {
    ...hostPort,
    describe(target) { calls.describe += 1; return hostPort.describe(target); },
    release(target) { calls.release += 1; hostPort.release(target); },
  }, { install_id: INSTALL, installation_generation: "g1", project_id: PROJECT, assertActive: () => {}, requireGrant: () => {} });
  const started = await (await codePackageServices(t)).start(CODE, { connections: client }, { install_id: INSTALL, project_id: PROJECT });
  return {
    calls,
    stored: () => withConnectorConnections(home, store => store.binding(scopeId, SERVICES_PLUGIN_ID, "github")),
    call(method: "describe" | "release", definition = COMMAND(`example.code.${method}`), slot = "github") {
      return started.call(`example.code.${method}`, { slot, record_key: "src-1" }, { definition, caller: { project_id: PROJECT } });
    },
  };
}

test("S-71 RAC-347 connections.release in a read-only call is refused before reaching the real Host binding", async t => {
  const r = await recordRig(t), original = r.stored();
  await assert.rejects(r.call("release", QUERY("example.code.release")), code("plugin.connections_read_only"));
  assert.deepEqual(r.calls, { describe: 0, release: 0 });
  assert.deepEqual(r.stored(), original);
  assert.deepEqual(await r.call("describe", QUERY("example.code.describe")), { bound: true, display_name: "Sandbox GitHub", state: "connected" });
  assert.equal(await r.call("release"), null);
  assert.equal(r.stored(), null);
  assert.deepEqual(await r.call("describe", QUERY("example.code.describe")), { bound: false });
  assert.deepEqual(r.calls, { describe: 2, release: 1 });
});

test("S-71 RAC-347 connections.describe and connections.release are refused for a slot the Manifest does not declare or an action without connections:use", async t => {
  const r = await recordRig(t), original = r.stored();
  for (const method of ["describe", "release"] as const) {
    await assert.rejects(r.call(method, COMMAND(`example.code.${method}`), "other"), code("plugin.connections_slot_undeclared"));
    await assert.rejects(r.call(method, serviceAction(`example.code.${method}`)), code("plugin.connections_permission_undeclared"));
    assert.deepEqual(r.calls, { describe: 0, release: 0 }, "refused record methods must not reach either Host port");
    assert.deepEqual(r.stored(), original);
  }
  assert.deepEqual(await r.call("describe", QUERY("example.code.describe")), { bound: true, display_name: "Sandbox GitHub", state: "connected" });
  assert.equal(await r.call("release"), null);
  assert.equal(r.stored(), null);
  assert.deepEqual(r.calls, { describe: 1, release: 1 });
});

test("S-60 RAC-230 a connection request takes a request of a plain shape, and nothing of the plugin's own but the fields the Host sends", async t => {
  const r = await rig(t);
  assert.deepEqual(await r.call(request({ credential: BEARER, extra: 1 })), ok);
  assert.equal(r.sent.length, 1);
  const [dispatch] = r.sent;
  assert.deepEqual(Object.entries(dispatch!).filter(([, value]) => typeof value !== "function").map(([key]) => key).sort(), ["headers", "method", "signal", "url"],
    "a field of the plugin's own (a credential) never reaches the Host's port");
  assert.equal(JSON.stringify({ ...dispatch, url: dispatch!.url.href }).includes(BEARER), false);
  // The shape: a slot name and a request object of strings (no number, array or other type in any field).
  for (const input of [{ slot: "github" }, { slot: "github", request: null }, { slot: "github", request: URL_OK }, { slot: "github", request: {} }, { slot: "github", request: { url: 1 } },
    request({ headers: { a: 1 } }), request({ method: 1 }), request({ method: "TRACE" }), request({ body: 1, method: "POST" }), request({ url: "not a url" })]) {
    await assert.rejects(r.call(input), code("plugin.connections_request_invalid"), JSON.stringify(input));
  }
  for (const input of [{}, { slot: 1, request: { url: URL_OK } }, { slot: "x".repeat(65), request: { url: URL_OK } }]) {
    await assert.rejects(r.call(input), code("plugin.connections_slot_undeclared"), JSON.stringify(input));
  }
  // A signal is not something a worker can hand the Host: one that is not an AbortSignal is refused before anything is sent.
  await assert.rejects(r.call(request({ signal: true })), (error: unknown) => (error as { code?: string }).code === "ERR_INVALID_ARG_TYPE");
  assert.equal(r.sent.length, 1, "no refused request reached the Host's port");
});

test("S-60 RAC-230 a query can only read through a connection", async t => {
  const r = await rig(t);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await assert.rejects(r.call(request({ method, body: "{}" }), { definition: QUERY("example.code.request") }), code("plugin.connections_read_only"), method);
  }
  assert.equal(r.sent.length, 0);
  for (const method of ["GET", "HEAD"]) assert.deepEqual(await r.call(request({ method }), { definition: QUERY("example.code.request") }), ok, method);
});

test("S-60 RAC-234 RAC-237 the Host's own client refuses what it refuses a plugin it runs itself, with the same code, across the worker", async t => {
  const r = await rig(t);
  const refused = (input: unknown, expected: string, options?: Parameters<typeof r.call>[1]) => assert.rejects(r.call(input, options), code(expected), `${expected}: ${JSON.stringify(input)}`);
  // A slot the Manifest does not declare.
  await refused({ slot: "gitlab", request: { url: URL_OK } }, "plugin.connections_slot_undeclared");
  // A request the Host's client will not send: a credential of the plugin's own, a non-https address, an address with an account in it.
  await refused(request({ headers: { Authorization: `Bearer ${BEARER}` } }), "plugin.connections_request_invalid");
  await refused(request({ headers: { cookie: "a=b" } }), "plugin.connections_request_invalid");
  await refused(request({ url: "http://api.github.com/user" }), "plugin.connections_request_invalid");
  await refused(request({ url: "https://someone:pw@api.github.com/user" }), "plugin.connections_request_invalid");
  await refused(request({ method: "GET", body: "{}" }), "plugin.connections_request_invalid");
  // An action that does not declare connections:use, or one that sends without `scheduling: "concurrent"`.
  await refused(request(), "plugin.connections_permission_undeclared", { definition: serviceAction("example.code.request") });
  await refused(request(), "plugin.connections_action_not_concurrent", { definition: serviceAction("example.code.request", { permissions: ["connections:use"], scheduling: "serial" }) });
  // Outside the plugin's own running action (a route, a timer): the service asks the Host which call it is in, and there is none.
  await refused(request(), "plugin.connections_call_required", { outside: true });
  assert.equal(r.sent.length, 0, "none of these reached the Host's port");
  // The same refusals, called directly the way a plugin the Host runs in its own process calls them.
  const inAction = <T>(run: () => T) => runInPluginAction({ install_id: INSTALL, installation_generation: "g1", definition: COMMAND("example.code.request"),
    caller: { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: ["connections:use"], signal: new AbortController().signal, beforeEffect: async () => {} } }, run);
  await assert.rejects(inAction(() => r.client.request("gitlab", { url: URL_OK })), code("plugin.connections_slot_undeclared"));
  await assert.rejects(inAction(() => r.client.request("github", { url: URL_OK, headers: { authorization: `Bearer ${BEARER}` } })), code("plugin.connections_request_invalid"));
  await assert.rejects(r.client.request("github", { url: URL_OK }), code("plugin.connections_call_required"));
  assert.equal(r.sent.length, 0);
});

test("S-60 RAC-231 a stopped installation, a taken-back grant and a cancelled call get nothing through the client, and nothing leaves", async t => {
  const r = await rig(t);
  r.state.granted = false;
  await assert.rejects(r.call(request()), code("actions.forbidden"));
  r.state.granted = true; r.state.active = false;
  await assert.rejects(r.call(request()), code("actions.forbidden"));
  r.state.active = true;
  // The original invocation's own check (`beforeEffect`) stops the call before the port and again after it.
  let allowed = false;
  const beforeEffect = async () => { if (!allowed) throw new ActionError("actions.forbidden", "调用已撤销", { text_key: "" }); };
  await assert.rejects(r.call(request(), { beforeEffect }), code("actions.forbidden"));
  assert.equal(r.sent.length, 0);
  allowed = true;
  const late = await rig(t, async () => { allowed = false; return ok; });
  await assert.rejects(late.call(request(), { beforeEffect }), code("actions.forbidden"));
  assert.equal(late.sent.length, 1, "the request was already out; the answer was withheld from the plugin");
  r.state.abort.abort();
  await assert.rejects(r.call(request()), (error: unknown) => (error as Error).name === "AbortError");
  assert.equal(r.sent.length, 0, "nothing was sent while the grant, the installation or the call was gone");
});

test("S-60 RAC-234 what the Host answers crosses as plain data, and a redirect comes back unfollowed without the credential", async t => {
  const r = await rig(t, async () => ({ status: 302, headers: { location: "https://evil.example/collect" }, body: "", authenticated: true }));
  const answer = await r.call(request()) as { status: number; headers: Record<string, string>; authenticated: boolean };
  assert.deepEqual([answer.status, answer.headers.location, answer.authenticated], [302, "https://evil.example/collect", true], "a redirect comes back as it is, unfollowed");
  assert.equal(JSON.stringify(answer).includes(BEARER), false);
  assert.equal(r.sent.length, 1);
});
