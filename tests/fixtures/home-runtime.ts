import { instructionPrompt, declarationsOf, bodiesOf, promptCall } from "./agent-prompts.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer } from "./local-web-core.js";
import { MolisWorkLocalHost, type WebServerOptions } from "@molis-ai/molis-work-app-local-host";
import { pluginPagesFor, molisWorkHostProjectReference, recordInstallConsent, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { type WebSessions } from "@molis-ai/molis-work-host-base";
import { capability, permissionScopeKey, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";

import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { addProjectPlugin, createProject, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { closeInOrder, type CleanupStep } from "./ordered-cleanup.js";
import { testPluginUuid } from "./plugin-uuids.js";
import { agreeToTheirOwn, setServiceSwitch } from "./runtime-grants.js";

/** Count self invalidations published by the actual activation, after the current publication turn. */
export function watchSelfRefresh(t: TestContext, home: string, partition: string | null) {
  const counts = new Map<string, number>();
  const events = pluginPagesFor(home).events;
  t.after(events.subscribe(events.cursor, frame => {
    if (frame.kind === "invalidate" && frame.partition_id === partition && frame.topics.includes("self"))
      counts.set(frame.plugin_uuid, (counts.get(frame.plugin_uuid) ?? 0) + 1);
  }));
  return async (id: string) => { await new Promise<void>(resolve => setImmediate(resolve)); return counts.get(id) ?? 0; };
}

export const deferred = () => { let resolve!: () => void; return { promise: new Promise<void>(done => { resolve = done; }), resolve }; };
export const person = (permissions: readonly string[], projectId: string | null = null): ActionCallContext =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions });

/** A fresh browser navigation or a request authenticated with the test Host's control credential. */
export function pageIssuer(sessions: WebSessions, kind: "browser" | "native", control = "workbench"): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.headers.host = "127.0.0.1";
  if (kind === "browser") {
    request.method = "GET"; request.url = "/";
    sessions.bind(request, control, new ServerResponse(request));
  } else {
    request.method = "POST"; request.url = "/api/host/plugin-pages";
    request.headers["x-molis-work-control-token"] = control;
    sessions.bind(request, control);
  }
  return request;
}

/** The Host gives each of its own closing steps ten seconds, so a busy machine may need more than one of them. */
async function within(name: string, operation: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Home fixture cleanup timed out: ${name}`)), 20_000); })]); }
  finally { clearTimeout(timer); }
}

type HomeRuntime = { home: string; clients: CleanupStep[]; host?: MolisWorkLocalHost; server?: ReturnType<typeof createSingleHomeTestWebServer> };
const runtimesOf = new WeakMap<TestContext, HomeRuntime[]>();

/**
 * Everything one test serves closes in one hook, the latest first, and only then are the Homes removed. A test may open the same Home again
 * after a stop: with a hook for each, the first one's would remove the Home under the Host still serving it, and since Node runs no later
 * hook once one has failed, that Host would then never close and would keep the test file from ending.
 */
function closesWithTest(t: TestContext, runtime: HomeRuntime) {
  const held = runtimesOf.get(t);
  if (held) { held.push(runtime); return; }
  const runtimes = [runtime];
  runtimesOf.set(t, runtimes);
  t.after(async () => {
    runtimesOf.delete(t); // one served from here on, by a test that ran out of time, gets a hook of its own
    const steps: CleanupStep[] = [];
    const step = (name: string, release: () => unknown) => steps.push([name, () => within(name, Promise.resolve(release()))]);
    for (const one of runtimes.toReversed()) {
      for (const client of one.clients) step(...client);
      step("HTTP server", () => {
        const { server } = one;
        if (!server?.listening) return;
        const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server.closeAllConnections(); return closed;
      });
      step("Local Host", () => one.host?.close());
    }
    for (const home of new Set(runtimes.map(one => one.home))) step("temporary Home", () => rm(home, { recursive: true, force: true }));
    await closeInOrder("Home runtime fixture cleanup", steps);
  });
}

/** An isolated Host behind the actual desktop HTTP composition, with the Catalog's directory list. No store writes or grant shortcuts. */
export async function serveHomeRuntime(t: TestContext, options: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]> = {}, webOptions: Pick<WebServerOptions, "chooseDirectory" | "webSessions" | "cloudImLease" | "voiceHelper"> = {}) {
  const home = options.homeDirectory ?? await mkdtemp(join(tmpdir(), "home-runtime-")), runtime: HomeRuntime = { home, clients: [] };
  closesWithTest(t, runtime);
  const workspaceFor = options.workspaceFor;
  const host = runtime.host = new MolisWorkLocalHost({
    homeDirectory: home, completeText: null,
    // A supplied single-folder port remains the authority; explicit list options below still win, including an intentional undefined.
    workspacesFor: workspaceFor
      ? async projectId => { const workspace = await workspaceFor(projectId); return workspace === null ? [] : [workspace]; }
      : projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    ...options,
  });
  const withCatalog: typeof withMolisWorkProjectCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const token = randomUUID();
  const server = runtime.server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken: token, ...webOptions });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`, web = new LocalHostHttpClient({ origin, controlToken: token });
  return { home, host, server, origin, token, web,
    closeBeforeServer(...client: CleanupStep) { runtime.clients.push(client); },
    request:(path: string, input: { method?: string; body?: unknown; raw?: string; authorized?: boolean; headers?: Record<string, string>; signal?: AbortSignal } = {}) => fetch(origin + path, {
      signal: input.signal,
      method: input.method ?? "GET", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        ...(input.authorized === false ? {} : { "x-molis-work-control-token": token }), ...input.headers },
      ...(input.raw !== undefined ? { body: input.raw } : input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    }),
    async project(title: string, plugins: readonly string[] = []) {
      const project = await createProject(web, title);
      await agreeToTheirOwn(host.permissions?.service, options.pluginFixtures?.project, project.project_id);
      for (const pluginId of plugins) await addProjectPlugin(web, project.project_id, pluginId);
      return { ...project, reference: molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }) };
    },
    /** The personal space, with these plugins added the way its settings add them (only those declared on by default are there at first). */
    async personal(plugins: readonly string[] = []) {
      await agreeToTheirOwn(host.permissions?.service, options.pluginFixtures?.project, PERSONAL_SPACE_PROJECT_ID);
      for (const pluginId of plugins) await addProjectPlugin(web, PERSONAL_SPACE_PROJECT_ID, pluginId);
      // The Host's own catalog handle (it holds the Home's storage lock); typed here because `withCatalog` is inferred through the Host.
      const project = await withCatalog({ homeDirectory: home }, (catalog: Parameters<Parameters<typeof withMolisWorkProjectCatalog>[1]>[0]) => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
      return { project_id: project.project_id, database_path: project.database_path,
        reference: molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }) };
    },
  };
}

/**
 * The running instance of a plugin in one partition (batch 107/108: one instance per plugin and partition), its installation, and a way to
 * have the person switch its permissions to `grants` and restart it. The partition must be open with the plugin started (a route or action
 * reached it first). The switch is the person's, in the Host's one permission service (`holdServicesAsGranted`, perm-11b): every answer
 * about what the plugin holds reads it, its services, its routes, the action directory and host events alike.
 */
export async function partitionInstallation(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, pluginId: string) {
  const platform = await host.withProject(space.reference, runtime => runningPluginPlatform(runtime.store, space.project_id, pluginId));
  assert.ok(platform, `${pluginId} runs in ${space.project_id}`);
  const install = platform.runtime.get(platform.supervisor.state(pluginId)!.install_id!);
  const regrant = async (grants: readonly string[]) => {
    await platform.runtime.stop(install.install_id);
    await holdServicesAsGranted(host, space.project_id, pluginId, grants, install.grants);
    assert.equal((await platform.supervisor.restart(pluginId)).status, "running");
  };
  return { platform, install, regrant };
}

/**
 * A probe definition with read, write, model and configuration permissions. `scope` "project" makes every action a project's, for a
 * fixture that runs in each partition (batch 109-3: fixtures are partition plugins); "home" keeps the Home actions some suites still read.
 */
export function homeProbe(name = "homeprobe", version = "1.0.0", scope: "home" | "project" = "home") {
  const id = testPluginUuid(`com.example.${name}`), read = `${name}:read`, write = `${name}:write`, configure = `${name}:configure`;
  const permissions = ["storage:private", read, write, configure, "model:invoke"];
  const contexts: PluginStartContext[] = [], stopped: unknown[] = [];
  const routed: Array<string | null> = [];
  const instruction = instructionPrompt("summarize", "用一句话概括材料。");
  const action = <Input, Output>(suffix: string, declared: "home" | "project", required: string[], operation: "query" | "command", input: ActionSchema): ActionDefinition<Input, Output> =>
    ({ capability_id: `${name}.${suffix}`, operation, action: { title: suffix, description: "Home 实例的真实动作", scope: scope === "project" ? "project" : declared, permissions: required,
      kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", audiences: ["user", "mcp"], subject_kinds: [], input_schema: input } });
  const empty = { type: "object" };
  const state = action<Record<string, never>, { value: string | null; project_id: string | null }>("state", "home", [read], "query", empty);
  const save = action<{ text: string }, string>("save", "home", [write], "command", { type: "object", required: ["text"], properties: { text: { type: "string" } } });
  const project = action<Record<string, never>, string>("project", "project", [read], "query", empty);
  const serial = action<Record<string, never>, string>("serial", "home", ["model:invoke"], "command", empty);
  const ask = { ...serial, capability_id: `${name}.ask`, action: { ...serial.action, scheduling: "concurrent" as const } };
  const uses = [{ use_id: `${name}.review`, title: "审核", description: "提供方的判断用途", trigger: "读取材料", subject_kinds: [], options: [{ key: "keep", title: "留下" }, { key: "drop", title: "忽略" }] }];
  const seen: Array<Pick<ActionExecutionContext, "project_id" | "audience" | "principal">> = [];
  const behavior = { ask: async (context: PluginStartContext) => (await context.services!.model!.complete(promptCall(instruction, "  原始材料\n"))).text,
    stop: async (_context: PluginStartContext) => {} };
  const definition: PluginDefinition = { manifest: { prompts: declarationsOf([instruction]), plugin_uuid: id, name, summary: "Revision " + version,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: permissions.map(permission => ({ permission, reason: "Home 探针的声明授权" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    actions: [state, save, project, ask, serial], judgment_uses: uses,
    routes: [{ route_id: "state", method: "GET", path: "/state", permission: read }, { route_id: "save", method: "POST", path: "/save", permission: write },
      { route_id: "project", method: "GET", path: "/project", permission: read }, { route_id: "ask", method: "POST", path: "/ask", permission: "model:invoke" }],
}, prompt_bodies: bodiesOf([instruction]),
    async start(context) {
      contexts.push(context);
      const stateRoute = bindPluginActionRoute(context, state, () => ({}), "state");
      return { actions: [
        { ...state, handle(caller) { seen.push({ project_id: caller.project_id, audience: caller.audience, principal: caller.principal }); return { value: context.services!.storage!.get("note"), project_id: caller.project_id }; } },
        { ...save, async handle(caller, input) { await caller.beforeEffect(); context.services!.storage!.set("note", (input as { text: string }).text); return "stored"; } },
        { ...project, handle: caller => caller.project_id },
        ...[ask, serial].map(action => ({ ...action, handle: () => behavior.ask(context) })),
      ], routes: [{ ...stateRoute, handle(request) { routed.push(request.execution?.project_id ?? null); return stateRoute.handle(request); } },
        bindPluginActionRoute(context, save, request => request.body as { text: string }, "save"),
        bindPluginActionRoute(context, project, () => ({}), "project"), bindPluginActionRoute(context, ask, () => ({}), "ask")] };
    },
    async stop(context) {
      let refusal: unknown;
      try { context.services!.storage!.set("after-stop", "refused"); } catch (error) { refusal = error; }
      assert.ok(refusal instanceof Error && "code" in refusal, "the real stop hook must lose its storage authority");
      // A partition instance's executor refuses with the grant it no longer holds; the Home executor with the call's (tests/fixtures/partition-stop.ts).
      assert.equal(refusal.code, scope === "project" ? "plugin.grant_denied" : "actions.forbidden");
      stopped.push(refusal); await behavior.stop(context);
    },
  };
  return { id, definition, state, save, project, ask, serial, uses, permissions, contexts, stopped, instruction, behavior, seen, routed };
}

/**
 * A Host fixture plugin's instance in one partition (batch 109-3: a Host's `pluginFixtures.project` run in every partition, in its main-library
 * group instance, installed once in the Home's one install table). Opens the partition's plugins if they are not running yet. With `grants`,
 * the person switches the plugin's permissions to exactly those in the permission service and it starts again (stopped, switched, started:
 * what it is handed at start follows the switch). Without, what it declares is held as the person agreed. Either way the switch is the
 * Host's one permission service (`holdServicesAsGranted`, perm-11b); the installation record keeps what it was installed with.
 */
export async function grantPartitionFixture(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, pluginId: string,
  grants?: readonly string[]) {
  const platform = await host.withProject(space.reference, runtime => runningPluginPlatform(runtime.store, space.project_id, pluginId), { activatePlugins: true });
  assert.ok(platform, `${pluginId} runs in ${space.project_id}`);
  const installId = platform.supervisor.state(pluginId)?.install_id;
  assert.ok(installId, `${pluginId} is installed in ${space.project_id}`);
  const declared = platform.runtime.get(installId).grants;
  if (grants) {
    await platform.runtime.stop(installId);
    await holdServicesAsGranted(host, space.project_id, pluginId, grants, declared);
    assert.equal((await platform.supervisor.restart(pluginId)).status, "running");
  } else await holdServicesAsGranted(host, space.project_id, pluginId, declared);
  return { platform, install: platform.runtime.get(installId) };
}

/**
 * The person's answer, in the Host's permission service, for the platform services a plugin uses only on a stored allow (batch 113 P3:
 * running a command or a local tool, sending out): what `grants` lists is on, as the install sheet records it, and what it leaves out is
 * turned off, as the person's toggle does. Read and local-write services follow the space's default and are not touched, except that every
 * permission of `declared` that `grants` leaves out is switched off for the plugin in the space (`setServiceSwitch`, perm-11b).
 */
export async function holdServicesAsGranted(host: MolisWorkLocalHost, projectId: string, pluginId: string, grants: readonly string[], declared: readonly string[] = []) {
  // The person switches only what the plugin declares (C-11): nothing it does not declare is ever held.
  if (declared.length) assert.deepEqual(grants.filter(permission => !declared.includes(permission)), [], `${pluginId} declares every permission switched on`);
  const service = host.permissions?.service;
  if (!service) return;
  for (const permission of declared) if (!grants.includes(permission)) await setServiceSwitch(service, pluginId, projectId, permission, false);
  const caller = { principal: { kind: "human", entry: "workbench" }, project_id: projectId } as const;
  await recordInstallConsent(service, { plugin_uuid: pluginId, permissions: grants.map(permission => ({ permission, reason: "test grant" })) }, projectId, caller);
  const subjectKey = pluginSubjectKey(pluginId), prefix = capability.service("");
  for (const scope of [{ kind: "home" }, { kind: "partition", partitionId: projectId }] satisfies PermissionScope[]) {
    const rows = await service.listGrants({ ...caller, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", permissions: [] }, { scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: prefix }, { page_size: 100 });
    for (const row of rows.items) {
      const enabled = grants.includes(row.capability.slice(prefix.length));
      if ((row.effect === "allow") !== enabled) await service.patchToggle(caller, { scope, subjectKey, capability: row.capability, enabled });
    }
  }
}

/**
 * What the install sheet's agreement records for the services `grants` names that a plugin uses only on a stored allow (`terminal:run`,
 * `local-tools:read`, …): the Host's one `recordInstallConsent`, as the person's agreement on the sheet.
 */
export async function agreeStoredServices(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, pluginId: string,
  grants: readonly string[]) {
  if (!host.permissions) return;
  const caller = await host.localPersonContext(space.reference);
  await recordInstallConsent(host.permissions.service, { plugin_uuid: pluginId, permissions: grants.map(permission => ({ permission, reason: "test grant" })) }, space.project_id, caller);
}

/**
 * A `homeProbe` granted `grants` in one project's partition, where it runs since batch 109-3 (no Home runtime runs an ordinary plugin): the
 * probe is built with `scope` "project" and served as `pluginFixtures.project`.
 */
export function grantHomeProbe(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, probe: ReturnType<typeof homeProbe>,
  grants: readonly string[] = probe.permissions) {
  return grantPartitionFixture(host, space, probe.id, grants);
}
