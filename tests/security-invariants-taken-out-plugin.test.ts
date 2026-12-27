import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
// BCC-08: a plugin a project took out is refused by routes and actions there and works again the very next call after it is added back.
// Moved from security-invariants-hidden-personal-plugin.test.ts in batch 109-3: the cases of a Home plugin outside the build and of a Home
// Runtime provider bypassing the project list went with the Home runtime; these are the ones about a partition's own plugins.
import assert from "node:assert/strict";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { registerPluginOffHere } from "@molis-ai/molis-work-plugin-runtime";
import { LocalMcpServer } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { person } from "./fixtures/home-runtime.js";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";

/**
 * S-72 (PG-013): a plugin a partition does not have (never added, or taken out) is out of reach there, for the action directory, MCP, the
 * Agent and the workflow engine alike (they all ask `projectActionAvailability`) and for the plugin's routes under the project's path. The one list they
 * share is `projectPluginJudge`; every test here asserts a refusal, and that the owner's handler never ran. Since batch 108 no built-in
 * plugin is personal (Todo, Issues, Cognia, Images and Jelly run per partition), so "hiding" one is taking it out of the project.
 */

type CallRow = { capability_id: string; ok: boolean };
const clientId = "runtime:taken-out-plugin";
const entry = (packageName: string) => {
  const found = PAGE_REGISTRATIONS.find(candidate => candidate.manifest.plugin_uuid === builtinPluginUuid(packageName));
  assert.ok(found, packageName);
  return found;
};
const view = (packageName: string): Pick<ActionView, "provider"> => {
  const pluginId = entry(packageName).manifest.plugin_uuid;
  return { provider: { provider_id: pluginId, plugin_id: pluginId, title: packageName, kind: "plugin" } };
};
// Shelf is a platform part (44B): no catalog entry, the same id in every project.
const SHELF_VIEW: Pick<ActionView, "provider"> = { provider: { provider_id: "system.shelf", plugin_id: "system.shelf", title: "shelf", kind: "plugin" } };
const callerIn = (projectId: string | null): ActionCallContext => ({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });
const projectPlugins = (projectId: string) => `/api/settings/projects/${encodeURIComponent(projectId)}/plugins`;
const hide = async (home: TestHome, project: TestProject, plugin: string) => home.web.delete(projectPlugins(project.project_id), { plugin_id: plugin, expected_revision: await projectPluginRevision(home.web, project.project_id) });
const unhide = async (home: TestHome, project: TestProject, plugin: string) => home.web.post(projectPlugins(project.project_id), { plugin_id: plugin, expected_revision: await projectPluginRevision(home.web, project.project_id) });
const formList = (project: TestProject) => `/projects/${encodeURIComponent(project.project_id)}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`;
const todoItems = (project: TestProject) => `/projects/${encodeURIComponent(project.project_id)}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`;

function mcpFor(home: TestHome, project: TestProject) {
  return new LocalMcpServer(home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog), "runtime", { projectId: project.project_id, databasePath: project.database_path, webBaseUrl: home.origin },
    { homeDirectory: home.home, webBaseUrl: home.origin, runtimeContext: { runtime_id: "taken-out-plugin", stable_work_context_id: "taken-out-plugin-session", host_declares_stable: true } }, home.host, home.origin);
}
async function toolNames(mcp: LocalMcpServer): Promise<string[]> {
  const listed = (await mcp.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }))?.result as { tools: Array<{ name: string }> };
  return listed.tools.map(tool => tool.name);
}
const todoListTool = `molis_work_v1_action_${todoActions.list.capability_id}`;
// `TestHome.host` is untyped (its fixture's initializer refers to itself), so the rows are named here.
const callsOf = (home: TestHome, capabilityId: string) => home.host.callLog!.recent(200).filter((row: CallRow) => row.capability_id === capabilityId);

test("A5 C-10 a name that is no plugin's UUID cannot add a membership", async t => {
  const home = await openTestHome(t), project = await home.createProject("One identity", [builtinPluginUuid("todo")]);
  const judge = projectActionAvailability(home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog), home.home);
  const available = async () => (await judge(callerIn(project.project_id), view("todo"))).available;
  assert.equal(await available(), true);
  await hide(home, project, builtinPluginUuid("todo"));
  await assert.rejects(home.web.post(projectPlugins(project.project_id), {
    plugin_id: "todo", expected_revision: await projectPluginRevision(home.web, project.project_id),
  }), error => (error as { status: number }).status >= 400);
  assert.equal(await available(), false);
  await unhide(home, project, builtinPluginUuid("todo"));
  assert.equal(await available(), true);
});

test("RAC-580 S-72 Shelf, a platform part, stays in reach whatever the project took out; the reach list holds no name of it", async t => {
  const home = await openTestHome(t, { catalogPolicy: false });
  const project = await home.createProject("Platform part", ["goals", "todo"].map(builtinPluginUuid));
  await hide(home, project, builtinPluginUuid("todo"));
  const plugins = await home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog)({ homeDirectory: home.home }, (catalog: Parameters<Parameters<typeof withMolisWorkProjectCatalog>[1]>[0]) =>
    catalog.projectPluginMembership(project.project_id).plugins);
  assert.ok(!plugins.includes(builtinPluginUuid("todo")), "what the person took out is no longer the project's");
  assert.ok(!plugins.includes(SHELF_VIEW.provider.plugin_id!), "Shelf is no project plugin, so the list never names it");
  const availability = projectActionAvailability(home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog), home.home);
  assert.deepEqual(await availability(callerIn(project.project_id), SHELF_VIEW), { available: true });
  assert.equal((await availability(callerIn(project.project_id), view("todo"))).available, false);
});

// S-34: a platform part has no lifecycle. Whatever spelling reaches it — the platform path the pages use, or a project's — turning it off,
// on, restarting, retrying, upgrading, releasing or removing it is not there, and it keeps answering afterwards.
test("S-34 Shelf, a platform part, refuses every lifecycle operation and keeps answering", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Keeps Shelf");
  const settings = await home.web.get<unknown>("/api/platform/shelf/settings");
  for (const operation of ["disable", "enable", "restart", "retry", "upgrade", "release-quarantine", "uninstall"]) {
    await assert.rejects(home.web.post(`/api/platform/shelf/${operation}`, {}), { status: 404, code: "actions.missing" }, operation);
    await assert.rejects(home.web.post(`/projects/${encodeURIComponent(project.project_id)}/api/platform/shelf/${operation}`, {}), { status: 404 }, `${operation} under a project`);
  }
  assert.deepEqual(await home.web.get<unknown>("/api/platform/shelf/settings"), settings, "Shelf still answers, as before");
});

test("RAC-580 S-72 the availability both the action directory and discovery use refuses a plugin the project took out, only in that project", async t => {
  const home = await openTestHome(t, { catalogPolicy: false });
  const hiding = await home.createProject("Hides Todo", ["goals", "todo"].map(builtinPluginUuid)), showing = await home.createProject("Shows Todo", ["goals", "todo"].map(builtinPluginUuid));
  await hide(home, hiding, builtinPluginUuid("todo"));
  const availability = projectActionAvailability(home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog), home.home);
  const refused = { available: false, code: "actions.plugin_disabled", reason: "Plugin disabled in this project", text_key: "common.error.plugin-disabled" };
  const states = async (caller: ActionCallContext, plugin: string) => {
    const discovery = await availability.snapshotForDiscovery(caller);
    return { live: await availability(caller, view(plugin)), snapshot: discovery(caller, view(plugin)) };
  };
  assert.deepEqual(await states(callerIn(hiding.project_id), "todo"), { live: refused, snapshot: refused });
  assert.deepEqual(await states(callerIn(showing.project_id), "todo"), { live: { available: true }, snapshot: { available: true } });
  // Shelf is a platform part: there is no project plugin of that name to take out, and it is reached whatever was taken out.
  await assert.rejects(hide(home, hiding, SHELF_VIEW.provider.plugin_id!), { status: 400, code: "actions.input_invalid" });
  const shelfDiscovery = await availability.snapshotForDiscovery(callerIn(hiding.project_id));
  assert.deepEqual({ live: await availability(callerIn(hiding.project_id), SHELF_VIEW), snapshot: shelfDiscovery(callerIn(hiding.project_id), SHELF_VIEW) },
    { live: { available: true }, snapshot: { available: true } });
  // A plugin the catalog does not know (a runtime-installed one) is not this list's to decide.
  const unknown = { provider: { provider_id: "db1dd7ef-c3ea-4c11-9b30-d76f80aaadbf", plugin_id: "db1dd7ef-c3ea-4c11-9b30-d76f80aaadbf", title: "Unknown", kind: "plugin" as const } };
  assert.deepEqual(await availability(callerIn(hiding.project_id), unknown), { available: true });
  // No project, or a project that no longer exists: no built-in plugin is reached there, Todo no more than Goals (batch 108: none is personal).
  for (const caller of [callerIn(null), callerIn("deleted-project")]) {
    assert.deepEqual(await states(caller, "todo"), { live: refused, snapshot: refused });
    assert.deepEqual(await states(caller, "goals"), { live: refused, snapshot: refused });
  }
});

test("G3 S-72 a disabled provider cannot appear in discovery or redirect an unqualified call to its same-named peer", async () => {
  const service = new ActionService(), projectId = "two-providers";
  const manifest = entry("todo").manifest, action = todoActions.list;
  const caller = { ...callerIn(projectId), permissions: action.action.permissions };
  const off = { provider_id: manifest.plugin_uuid, plugin_install_id: manifest.plugin_uuid, project_id: projectId };
  const drop = registerPluginOffHere(service, manifest, off);
  const exact = { capability_id: action.capability_id, provider_id: off.provider_id };
  assert.deepEqual(service.discover(caller), []);
  assert.equal(await service.discoverOneAsync(caller, exact), undefined);
  await assert.rejects(service.invoke(caller, exact, {}), { code: "actions.plugin_disabled" });
  const second = { ...entry("goals").manifest, actions: [action] };
  const removeSecond = registerPluginOffHere(service, second, { ...off, provider_id: second.plugin_uuid, plugin_install_id: second.plugin_uuid });
  assert.deepEqual(await service.discoverAsync(caller), []);
  await assert.rejects(service.lookupOneAsync(caller, action, "call"), { code: "actions.plugin_disabled" });
  await assert.rejects(service.invoke(caller, action, {}), { code: "actions.plugin_disabled" });
  removeSecond();
  let calls = 0;
  const peer = { ...off, provider_id: "peer", plugin_id: "peer", kind: "plugin" as const, title: "Peer" };
  service.registerProvider({ provider: peer, definitions: [action], handlers: [{ ...action, handle: () => { calls++; return []; } }] });
  assert.deepEqual((await service.discoverAsync(caller)).map(row => row.provider.provider_id), ["peer"]);
  assert.equal(service.discoverOne(caller, action)?.provider.provider_id, "peer");
  await assert.rejects(service.invoke(caller, action, {}), { code: "actions.provider_ambiguous" });
  await assert.rejects(service.invoke(caller, exact, {}), { code: "actions.plugin_disabled" });
  assert.equal(calls, 0, "the other provider never received either call");
  drop();
  await assert.rejects(service.invoke(caller, exact, {}), { code: "actions.provider_changed" });
});

test("G3 S-72 search can report a disabled source without offering its actions or returning its data", async t => {
  const pages = entry("pages").manifest.plugin_uuid;
  const home = await openTestHome(t), project = await home.createProject("Disabled search source");
  const caller = person([...searchActions.query.action.permissions, ...pagesActions.searchEntries.action.permissions], project.project_id);
  const client = home.host.actionClient(project.reference);
  assert.equal(await client.discoverOne(caller, pagesActions.list), undefined);
  const search = async (who: ActionCallContext) => await client.invoke(who, searchActions.query,
    { query: "budget", scope: "project", plugins: [pages] }) as SearchQueryResponse;
  assert.deepEqual((await search(caller)).sources, [], "a package never added here discloses no search source");
  const read = () => client.invoke(caller, pagesActions.list, {});
  await assert.rejects(read(), { code: "actions.missing" });
  await unhide(home, project, pages);
  assert.ok(await client.discoverOne(caller, pagesActions.list));
  await hide(home, project, pages);
  assert.equal(await client.discoverOne(caller, pagesActions.list), undefined);
  await assert.rejects(read(), { code: "actions.plugin_disabled" });
  const result = await search(caller);
  assert.deepEqual(result.hits, []);
  assert.ok(result.sources.length > 0);
  assert.ok(result.sources.every(source => source.plugin_id === pages && source.state === "disabled" && source.entries === 0));
  const restricted = await search({ ...caller, allowed_actions: [{ capability_id: searchActions.query.capability_id }] });
  assert.deepEqual(restricted.sources, [], "a caller restricted to the search action cannot see the plugin's source");
  assert.equal(await home.host.closeProject(project.reference), true);
  await assert.rejects(home.host.actionClient(project.reference).invoke(caller, pagesActions.list, {}), { code: "actions.plugin_disabled" });
  await unhide(home, project, pages);
  assert.ok(await home.host.actionClient(project.reference).discoverOne(caller, pagesActions.list), "adding the member back retires its refusal");
});

test("RAC-581 S-72 the project's MCP lists no tool of a plugin the project took out, and calling it is refused before the owner's handler runs", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Hides Todo", [builtinPluginUuid("todo")]);
  await home.grant(clientId, project.project_id, [todoActions.list]);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  assert.ok((await toolNames(mcp)).includes(todoListTool), "the grant is real: the tool is listed while the project has Todo");
  await hide(home, project, builtinPluginUuid("todo"));
  assert.ok(!(await toolNames(mcp)).includes(todoListTool));
  const result = (await mcp.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: todoListTool, arguments: {} } }))?.result as { isError: boolean; content: Array<{ text: string }> };
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0]!.text).code, "actions.plugin_disabled");
  assert.equal(callsOf(home, todoActions.list.capability_id).filter((row: CallRow) => row.ok).length, 0, "the refused call never ran the owner's handler");
  // The typed port the Agent and the workflow engine use asks the same availability.
  await assert.rejects(home.host.actionClient(project.reference).invoke({ ...callerIn(project.project_id), permissions: todoActions.list.action.permissions }, todoActions.list, {}),
    { code: "actions.plugin_disabled" });
  assert.equal(callsOf(home, todoActions.list.capability_id).filter((row: CallRow) => row.ok).length, 0);
});

test("RAC-582 S-72 and RAC-583 the routes of a plugin the project took out refuse at once and work again as soon as it is added back; another project is not touched", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), hiding = await home.createProject("Hides Todo", [builtinPluginUuid("todo")]), showing = await home.createProject("Shows Todo", [builtinPluginUuid("todo")]);
  const created = await home.web.post<{ item: { id: string } }>(todoItems(hiding), { title: "项目里的待办" });
  assert.ok(created.item.id);
  await hide(home, hiding, builtinPluginUuid("todo"));
  await assert.rejects(home.web.get(todoItems(hiding)), { status: 403, code: "actions.plugin_disabled" });
  await assert.rejects(home.web.post(todoItems(hiding), { title: "隐藏后不得写入" }), { status: 403, code: "actions.plugin_disabled" });
  // A project that still has it is as before.
  await home.web.get(todoItems(showing));
  // Nothing is cached: added back, the very next call works; taken out again, the very next call is refused.
  await unhide(home, hiding, builtinPluginUuid("todo"));
  await home.web.get(todoItems(hiding));
  await hide(home, hiding, builtinPluginUuid("todo"));
  await assert.rejects(home.web.get(todoItems(hiding)), { status: 403, code: "actions.plugin_disabled" });
  await unhide(home, hiding, builtinPluginUuid("todo"));
  const listed = await home.web.get<{ counts: { all: number } }>(todoItems(hiding));
  assert.equal(listed.counts.all, 1, "the owner's facts were never touched while it was out");
});

// Since batch 107 Form runs per partition: a project adds it, and one that takes it out refuses its routes from the same list the actions read.
test("RAC-582 S-72 a per-partition plugin's routes (Form) are refused in the project that took it out, from the same list the actions read, and work in one that did not", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), hiding = await home.createProject("Hides Form", [builtinPluginUuid("form")]), showing = await home.createProject("Shows Form", [builtinPluginUuid("form")]);
  await home.web.get(formList(hiding));
  await hide(home, hiding, builtinPluginUuid("form"));
  await assert.rejects(home.web.get(formList(hiding)), { status: 403, code: "actions.plugin_disabled" });
  await assert.rejects(home.web.post(formList(hiding), { title: "隐藏后不得写入" }), { status: 403, code: "actions.plugin_disabled" });
  await home.web.get(formList(showing));
  await unhide(home, hiding, builtinPluginUuid("form"));
  await home.web.get(formList(hiding));
});
