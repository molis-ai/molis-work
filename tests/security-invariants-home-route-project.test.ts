import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
// RAC-20: streaming preserves the Host-issued project identity.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ISSUES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-issues";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginExecutionControl, PluginManifest, PluginRouteBinding, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { streamLines } from "./fixtures/plugin-stream.js";
import { grantHomeProbe, grantPartitionFixture, homeProbe, partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";

// Security invariant S-31 (docs/system/SECURITY-INVARIANTS.md): a plugin's route runs in a partition only when the page's path names it
// (`/projects/<id>/api/plugins/<plugin>/…`), that partition exists and has the plugin. The partition comes from the path alone: never from
// the route's query or body, and never from a control the plugin made itself. Issues runs in each partition it is added to (batch 108), so
// without the prefix there is no Issues to answer. A Home plugin's own route without the prefix runs in no project (the relay probe below).

const issue = { title: "项目里的问题", type: "bug", description: "在项目页面里记下" };

test("S-31 W5-01-STREAM-01 a partition route keeps the Host-issued project's identity while forwarding real action progress", { timeout: 60_000 }, async t => {
  // Give the real Home action a streamed route for this test. Its owner, SQL and Host-issued project control stay unchanged. The route
  // is declared in the release's list before the Home opens (129-6 ②: the Home installs the listed package, Manifest and digest, and every
  // partition runs Issues from that installation): the platform runs on the frozen copy it takes then, so a route changed on the running
  // instance would never be read.
  const listed = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === ISSUES_PLUGIN_ID)! as { manifest: PluginManifest; manifest_digest: string };
  const issues = { manifest: listed.manifest, manifest_digest: listed.manifest_digest };
  const routes = issues.manifest.routes!.map(route => route.route_id === "issues.create" ? { ...route, stream: "ndjson" as const } : route);
  listed.manifest = { ...issues.manifest, routes };
  listed.manifest_digest = pluginManifestDigest(listed.manifest);
  t.after(() => { Object.assign(listed, issues); });
  const { home, host, request, project } = await serveHomeRuntime(t), current = await project("Stream into this project", [builtinPluginUuid("issues")]);
  // The partition's instance starts when its route is first asked for.
  assert.equal((await request(`/projects/${current.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/list`)).status, 200);
  const { platform, install } = await partitionInstallation(host, current, ISSUES_PLUGIN_ID);
  assert.equal(platform.supervisor.manifest(ISSUES_PLUGIN_ID)!.routes!.find(candidate => candidate.route_id === "issues.create")!.stream, "ndjson",
    "the running instance was handed the streamed route");
  const action = platform.runtime.contribution(install.install_id)!.actions!.find(candidate => candidate.capability_id === "issues.create")!;
  const originalHandle = action.handle;
  action.handle = (caller, input) => { caller.on_progress?.({ stage: "saving", progress: 0.5 }); return originalHandle(caller, input); };
  t.after(() => { action.handle = originalHandle; });
  const lines = await streamLines(await request(`/projects/${current.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/create`, { method: "POST", body: issue }));
  assert.deepEqual(lines.filter(line => line.type === "progress"), [{ type: "progress", stage: "saving", progress: 0.5 }]);
  assert.equal(lines.at(-1)?.type, "result");
  assert.equal(createRows(home).at(-1)?.project_id, current.project_id);
  assert.equal(createRows(home).at(-1)?.ok, true);
});

/** The rows the Host's call log kept for Issue's create, oldest first: who asked, from which project, how it ended. */
function createRows(home: string): Array<{ project_id: string | null; ok: boolean }> {
  const file = join(home, "logs/action-calls.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as { capability_id: string; project_id: string | null; ok: boolean })
    .filter(row => row.capability_id === "issues.create");
}

/** Issue's running create route in a project, the very binding the Host dispatches to, so a test can hold it or keep what it was handed. */
async function issueCreateRoute(host: MolisWorkLocalHost, request: (path: string) => Promise<Response>, space: { project_id: string; reference: LocalHostProjectReference }): Promise<PluginRouteBinding> {
  assert.equal((await request(`/projects/${space.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/list`)).status, 200);
  const { platform, install } = await partitionInstallation(host, space, ISSUES_PLUGIN_ID);
  const contribution = platform.runtime.contribution(install.install_id);
  const route = contribution?.routes?.find(candidate => candidate.route_id === "issues.create");
  assert.ok(route, "Issue's create route is running");
  return route;
}

test("S-31 a partition plugin's route runs in the project its path names; without the prefix there is none to run", { timeout: 60_000 }, async t => {
  const { home, request, project } = await serveHomeRuntime(t);
  const one = await project("一号项目", [builtinPluginUuid("issues")]), two = await project("二号项目", [builtinPluginUuid("issues")]);
  const create = (prefix: string, query = "") => request(`${prefix}/api/plugins/${ISSUES_PLUGIN_ID}/create${query}`, { method: "POST", body: issue });

  const inOne = await create(`/projects/${one.project_id}`);
  assert.equal(inOne.status, 200, await inOne.clone().text());
  assert.equal(createRows(home).at(-1)?.project_id, one.project_id, "the call ran in the project its path names");

  // A project named in the query is not the Host's word; the path's project stays.
  const forgedQuery = await create(`/projects/${one.project_id}`, `?project_id=${encodeURIComponent(two.project_id)}`);
  assert.equal(forgedQuery.status, 200, await forgedQuery.clone().text());
  assert.equal(createRows(home).at(-1)?.project_id, one.project_id);

  const unprefixed = createRows(home).length, personal = await create("", `?project_id=${encodeURIComponent(one.project_id)}`);
  assert.notEqual(personal.status, 200, "without the prefix no partition answers, whatever the query says");
  assert.equal(createRows(home).length, unprefixed, "and nothing ran");

  // A project named in the body is the action's input, and Issue's input has no such field: it is dropped (batch 113 W1-b) and the issue
  // lands in the project the path named.
  const forgedBody = await request(`/projects/${one.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/create`, { method: "POST", body: { ...issue, project_id: two.project_id } });
  assert.ok(forgedBody.ok, String(forgedBody.status));
  assert.equal(createRows(home).at(-1)?.project_id, one.project_id);
  const listed = await (await request(`/projects/${one.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/list`)).json() as { items: unknown[] };
  assert.equal(listed.items.length, 3, "every create is kept in the project the path named");
  const other = await (await request(`/projects/${two.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/list`)).json() as { items: unknown[] };
  assert.deepEqual(other.items, [], "the project only the query named has none");
});

test("S-31 a project that does not exist, or does not have the plugin, refuses the route before it runs", { timeout: 60_000 }, async t => {
  // The probe is a Host fixture, which runs in every partition without being added (batch 109-3: no Home runtime runs an ordinary plugin).
  const probe = homeProbe("routeprobe", undefined, "project");
  const { home, host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const shown = await project("显示 Issue", [builtinPluginUuid("issues")]), hidden = await project("没有 Issue");
  for (const space of [hidden, shown]) await grantHomeProbe(host, space, probe);
  const create = (projectId: string) => request(`/projects/${encodeURIComponent(projectId)}/api/plugins/${ISSUES_PLUGIN_ID}/create`, { method: "POST", body: issue });

  const missing = await create("no-such-project");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "catalog.project_not_found", "the project chain refuses a partition that does not exist");
  const disabled = await create(hidden.project_id);
  assert.equal(disabled.status, 403);
  assert.equal((await disabled.json()).code, "actions.plugin_disabled");
  assert.deepEqual(createRows(home), [], "neither refusal reached the action");

  // Each partition's instance answers its own project's path and reaches the route and the action handler there. (RAC-569's hiding of a Home
  // registration by plugin id, its page at `/plugins/<id>` and the check that a Home plugin's lifecycle has no door under a project's path
  // went with the Home runtime in batch 109-3: a partition plugin has its project's own lifecycle under that path.)
  const probeIn = (projectId: string) => request(`/projects/${encodeURIComponent(projectId)}/api/plugins/${probe.id}/state`);
  const probeShown = await probeIn(hidden.project_id);
  assert.equal(probeShown.status, 200, await probeShown.clone().text());
  assert.equal((await probeShown.json()).project_id, hidden.project_id);
  assert.deepEqual(probe.routed, [hidden.project_id], "the successful HTTP request reached the route handler");
  assert.deepEqual(probe.seen.map(call => call.project_id), [hidden.project_id], "the successful route reached the action handler");
  const probeElsewhere = await probeIn(shown.project_id);
  assert.equal(probeElsewhere.status, 200, await probeElsewhere.clone().text());
  assert.equal((await probeElsewhere.json()).project_id, shown.project_id);
  assert.deepEqual(probe.routed, [hidden.project_id, shown.project_id]);
  assert.deepEqual(probe.seen.map(call => call.project_id), [hidden.project_id, shown.project_id]);
  // Without the prefix no partition answers, whatever the query says, and neither handler runs.
  const probeAlone = await request(`/api/plugins/${probe.id}/state?project_id=${encodeURIComponent(shown.project_id)}`);
  assert.notEqual(probeAlone.status, 200, await probeAlone.clone().text());
  assert.deepEqual(probe.routed, [hidden.project_id, shown.project_id]);
  assert.deepEqual(probe.seen.map(call => call.project_id), [hidden.project_id, shown.project_id]);
  const allowed = await create(shown.project_id);
  assert.equal(allowed.status, 200, await allowed.clone().text());
  assert.equal(createRows(home).at(-1)?.project_id, shown.project_id);
});

test("S-31 a plugin cannot name the project itself: a project on a control the Host did not issue is not read", { timeout: 60_000 }, async t => {
  const id = "18c35c3e-c800-4a03-baa5-46219a36b183";
  const where: ActionDefinition<Record<string, never>, string | null> = { capability_id: "relay.where", operation: "query",
    action: { title: "在哪个项目", description: "说出这次调用所在的项目", scope: "home", permissions: ["relay:read"], kind: "query", effect: "read",
      audiences: ["user"], subject_kinds: [], input_schema: { type: "object" } } };
  const relay: PluginDefinition = { manifest: { plugin_uuid: id, name: "relay",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "探针" }, { permission: "relay:read", reason: "探针" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [where],
    routes: ["own", "plain", "spread"].map(name => ({ route_id: name, method: "GET" as const, path: `/${name}`, permission: "relay:read" })) },
    async start(context) {
      const actions = context.services!.actions!;
      // Each route asks its own action where it runs, passing the route's control as it came, a control it made, or a copy of the route's.
      const answer = (control: (request: PluginRouteRequest) => PluginExecutionControl) =>
        async (request: PluginRouteRequest) => ({ status: 200, body: { project_id: await actions.invoke(where, {}, control(request)) } });
      return { actions: [{ ...where, handle: caller => caller.project_id }], routes: [bindPluginActionRoute(context, where, () => ({}), "own"),
        { route_id: "plain", handle: answer(request => ({ signal: request.execution?.signal, beforeEffect: request.execution!.beforeEffect, project_id: "forged-project" })) },
        { route_id: "spread", handle: answer(request => ({ ...request.execution!, project_id: "forged-project" })) }] };
    } };
  // The relay runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), so its route is asked under that project's path.
  const { host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [relay] } });
  const space = await project("Relay");
  await grantPartitionFixture(host, space, id, ["storage:private", "relay:read"]);
  for (const name of ["own", "plain", "spread"]) {
    const response = await request(`/projects/${space.project_id}/api/plugins/${id}/${name}?project_id=forged-project`);
    assert.equal(response.status, 200, `${name}: ${await response.clone().text()}`);
    const body = await response.json() as { project_id: string | null } | string | null;
    // A partition instance's calls run in its own partition (batch 109-3), where the Home relay's ran in none: the project a plugin wrote on a
    // control it made, or on its copy of the route's, is still never read.
    assert.equal(name === "own" ? body : (body as { project_id: string | null }).project_id, space.project_id, `${name}: the call runs in the instance's project, not the forged one`);
  }
});

test("S-31 a project that takes the plugin away while its route waits gets no write", { timeout: 60_000 }, async t => {
  const { home, host, origin, request, project } = await serveHomeRuntime(t);
  const one = await project("等待中移除", [builtinPluginUuid("issues")]);
  const route = await issueCreateRoute(host, request, one), original = route.handle.bind(route);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  // The route waits, as one waiting for a model or a service would, after the Host's checks at the start and before its write.
  route.handle = async routed => { entered.resolve(); await release.promise; return original(routed); };
  const pending = request(`/projects/${one.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/create`, { method: "POST", body: issue });
  await entered.promise;
  const remove = await request(`/api/settings/projects/${one.project_id}/plugins`, { method: "DELETE", body: { plugin_id: builtinPluginUuid("issues"), expected_revision: await projectPluginRevisionAt(origin, one.project_id) } });
  assert.equal(remove.status, 200, await remove.clone().text());
  release.resolve();
  const response = await pending;
  assert.notEqual(response.status, 200, await response.clone().text());
  assert.ok(createRows(home).every(row => !row.ok), "the write found the plugin gone and did not run");
  const add = await request(`/api/settings/projects/${one.project_id}/plugins`, { method: "POST", body: { plugin_id: builtinPluginUuid("issues"), expected_revision: await projectPluginRevisionAt(origin, one.project_id) } });
  assert.equal(add.status, 200, await add.clone().text());
  const listed = await (await request(`/projects/${one.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/list`)).json() as { items: unknown[] };
  assert.deepEqual(listed.items, [], "added back, the project's Issues has no record of it");
});

test("S-31 a project's control ends with its request: kept and used later, it is refused, not run as the person's own", { timeout: 60_000 }, async t => {
  const { home, host, request, project } = await serveHomeRuntime(t);
  const one = await project("请求结束", [builtinPluginUuid("issues")]);
  const route = await issueCreateRoute(host, request, one), original = route.handle.bind(route);
  let kept: PluginExecutionControl | undefined;
  route.handle = async routed => { kept = routed.execution; return original(routed); };
  const first = await request(`/projects/${one.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/create`, { method: "POST", body: issue });
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(kept?.project_id, one.project_id);
  route.handle = original;
  const before = createRows(home).length;
  const late = await original({ method: "POST", pathname: "/create", actor_id: LOCAL_PERSON_ACTOR_ID, params: {}, query: {}, body: issue, execution: kept });
  assert.notEqual(late.status, 200);
  assert.equal((late.body as { code?: string }).code, "actions.cancelled");
  assert.ok(createRows(home).slice(before).every(row => !row.ok), "the late call left no record that ran");
  const listed = await (await request(`/projects/${one.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/list`)).json() as { items: unknown[] };
  assert.equal(listed.items.length, 1, "only the request's own create is kept");
});

// Security invariant S-03 (docs/system/SECURITY-INVARIANTS.md): a plugin's route reads at most the body its Manifest declares (`max_body_bytes`).
// Todo runs in the personal space it is added to since batch 108, and keeps its declared limit there.
test("S-03 a plugin route's own body limit refuses one byte more before the action runs; Todo declares the 1,000,000 it had", { timeout: 60_000 }, async t => {
  const { request, personal } = await serveHomeRuntime(t), space = await personal([builtinPluginUuid("todo")]);
  const items = `/projects/${space.project_id}/api/plugins/${todoManifest.plugin_uuid}/items`;
  const sized = (bytes: number) => JSON.stringify({ title: "x".repeat(bytes - 12) });
  assert.equal(Buffer.byteLength(sized(1_000_001)), 1_000_001);
  const over = await request(items, { method: "POST", raw: sized(1_000_001) });
  assert.equal(over.status, 413);
  assert.equal((await over.json()).code, "actions.input_too_large");
  assert.deepEqual((await (await request(`${items}?view=all`)).json() as { items: unknown[] }).items, [], "the over-limit request added no todo before the action ran");
  const atLimit = `{"title":""${" ".repeat(1_000_000 - 12)}}`;
  assert.equal(Buffer.byteLength(atLimit), 1_000_000);
  const at = await request(items, { method: "POST", raw: atLimit });
  assert.notEqual(at.status, 413, "a body at the limit is read; the action then judges the input");
  assert.deepEqual((await (await request(`${items}?view=all`)).json() as { items: unknown[] }).items, [], "neither request added a todo");
});
