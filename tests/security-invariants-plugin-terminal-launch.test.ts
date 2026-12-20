import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { WebSocket } from "ws";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { localizeActionErrorResponse } from "../apps/local-host/dist/ui-error-words.js";
import { LocalHost, LocalProjectDatabase, PluginHostExecutor, captureHostLog, hostDependencyCheck, partitionMembersMoved, runningPluginPlatform, type HostLogEntry } from "@molis-ai/molis-work-app-local-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { MolisWorkPtyHost, buildPtyEnvironment } from "@molis-ai/molis-work-service-runtime-host";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { readWorkbenchText } from "../apps/local-host/dist/ui-error-words.js";
import { deferred, holdServicesAsGranted, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

// S-103 (specs/archive/repository-anti-corruption/slices/platform-terminal-launch.md, 用户 2026-10-30 裁定): the platform's `services.terminal.open`
// starts a local interactive terminal for a plugin the Host runs itself, in each partition it runs in (batch 109-3). Only the Manifest's
// terminal:run and the person's grant give the service; only the installation's own user command that declares terminal:run may call it;
// the installation, project and person come from the call; the folder is inside the project's linked workspace (with workspace:read) or
// the plugin's owner files. Every refusal here is proven twice: the program (a script that writes where it ran) never wrote its marker, and
// the panel the Host would have derived is not alive.

const TERMINAL = "terminal:run", WORKSPACE = "workspace:read";
type Where = "project";
type Use = (own: PluginHostServices, caller: ActionExecutionContext) => unknown;
type Outcome = { outcome: string; text_key?: string; text_args?: ActionError["text_args"]; message?: string; value?: unknown };
type Fixture = Awaited<ReturnType<typeof serveHomeRuntime>>;
type Project = Awaited<ReturnType<Fixture["project"]>>;

/**
 * One plugin, in each partition (its project half). The half offers: `run`, a user command that declares terminal:run; `undeclared`, a user command
 * that does not; `query`, a user query that declares it; `others`, a command for Agents, workflows, MCP and plugins that declares it. The test says
 * what the next call does (`use`), and the action answers with what came back or the refusal it received.
 */
function launchProbe(name: string, options: { terminal?: boolean; ownerFiles?: boolean } = {}) {
  const id = testPluginUuid(`com.example.${name}`), halves: readonly Where[] = ["project"];
  const files = { read: `${name}:files-read`, write: `${name}:files-write` };
  // An action that starts a terminal in the owner files also makes the folder it starts in.
  const declared = [...(options.terminal === false ? [] : [TERMINAL]), ...(options.ownerFiles ? [files.read, files.write] : [])];
  const define = (where: Where, suffix: string, operation: "command" | "query", audiences: ActionDefinition["action"]["audiences"], permissions: string[]): ActionDefinition =>
    ({ capability_id: `${name}.${where}-${suffix}`, operation, action: { title: `${where} ${suffix}`, description: "启动终端探针", kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write",
      scope: where, audiences, permissions, ...(operation === "command" ? { scheduling: "concurrent" as const } : {}), subject_kinds: [], input_schema: { type: "object" } } });
  const actionsOf = (where: Where) => ({ run: define(where, "run", "command", ["user"], declared), undeclared: define(where, "undeclared", "command", ["user"], []),
    query: define(where, "query", "query", ["user"], declared), others: define(where, "others", "command", ["agent", "workflow", "mcp", "plugin"], declared) });
  const actions = Object.fromEntries(halves.map(where => [where, actionsOf(where)])) as Record<Where, ReturnType<typeof actionsOf>>;
  const required = options.ownerFiles ? ["storage:private", files.read, files.write] : [];
  const manifest: PluginManifest = { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [...required.map(permission => ({ permission, reason: "启动终端探针" })),
      ...(options.terminal === false ? [] : [{ permission: TERMINAL, reason: "启动终端探针" }]), { permission: WORKSPACE, reason: "启动终端探针" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    actions: halves.flatMap(where => Object.values(actions[where])),
    // Owner files are a per-partition instance's (a library of its own in each partition, batch 108 §4.2③): such a probe declares one.
    ...(options.ownerFiles ? { owner_files: { entries: [{ name: "notes", kind: "directory" as const }], read_permission: files.read, write_permission: files.write },
      databases: { partition: { version: 1, schema: "CREATE TABLE probe_rows (row_id TEXT PRIMARY KEY);", read_permission: files.read, write_permission: files.write } } } : {}) };
  const services: Partial<Record<Where, PluginHostServices>> = {};
  let next: Use | undefined;
  // Each action uses the services of the instance it runs in (the same plugin runs in more than one project).
  const half = (where: Where): PluginDefinition => ({ manifest, async start(context) {
    services[where] = context.services;
    return { actions: Object.values(actions[where]).map(action => ({ ...action, handle: async (caller: ActionExecutionContext): Promise<Outcome> => {
      const use = next; next = undefined;
      try { return { outcome: "ok", value: await use!(context.services!, caller) ?? null }; }
      catch (error) {
        if (error instanceof ActionError && error.text_key) return { outcome: error.code, text_key: error.text_key, ...(error.text_args ? { text_args: error.text_args } : {}) };
        return error instanceof Error && "code" in error ? { outcome: String(error.code), message: error.message } : { outcome: "error", message: String(error) };
      }
    } })) };
  } });
  const definitions = Object.fromEntries(halves.map(where => [where, half(where)])) as Record<Where, PluginDefinition>;
  return { id, actions, services, required, definitions, use(run: Use) { next = run; },
    fixtures: { project: [definitions.project] } };
}
type Probe = ReturnType<typeof launchProbe>;

/** A served Home with the probes in every partition, a program that writes the folder it ran in to its first argument, and a folder for its markers. */
async function open(t: TestContext, probes: readonly Probe[]) {
  const sockets = new Set<WebSocket>();
  // Register before the served Home's cleanup: HTTP close does not drain upgraded sockets.
  t.after(async () => { await Promise.all([...sockets].map(closeSocket)); });
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: probes.flatMap(probe => probe.fixtures.project) } });
  const bin = join(f.home, "bin"), markers = join(f.home, "markers"); await mkdir(bin); await mkdir(markers);
  const program = join(bin, "term");
  await writeFile(program, "#!/bin/sh\npwd -P > \"$1\"\nexec /bin/cat\n", { mode: 0o700 });
  let count = 0;
  const access = f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog);
  return { ...f, withCatalog: f.host.configurePersonalPlanning(f.home, access.withCatalog), program, marker: () => join(markers, String(++count)),
    terminalSocket() {
      const socket = new WebSocket(f.origin.replace("http:", "ws:") + "/pty");
      sockets.add(socket); socket.once("close", () => sockets.delete(socket));
      return socket;
    } };
}
type Served = Awaited<ReturnType<typeof open>>;

async function closeSocket(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return;
  const closed = new Promise<void>(resolve => socket.once("close", resolve));
  socket.terminate(); await closed;
}

/**
 * A folder outside the Home linked to the project as its workspace, with a sub-folder, a file, a link that leaves it, and a folder named
 * `trail ` (ending in a space) beside a link `trail` that leaves it. (The catalog trims a linked folder's path, so the workspace's own name
 * never ends in a space.) It is made the project's default directory, as the person does on the settings page, unless `role` says the
 * person set it read-only (a terminal starts only in a read-write folder, SSC-15).
 */
async function linkWorkspace(t: TestContext, f: Served, project: Project, role: "default" | "read" = "default") {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "terminal-workspace-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "sub")); await writeFile(join(folder, "file.txt"), "not a folder");
  await symlink(tmpdir(), join(folder, "outside"));
  await mkdir(join(folder, "trail ")); await symlink(tmpdir(), join(folder, "trail"));
  const workspace = await f.withCatalog({ homeDirectory: f.home }, async catalog => {
    await catalog.commit(() => catalog.addWorkspaceProject({ canonical_path: folder, project_id: project.project_id, actor_id: "test-user" }));
    const linked = catalog.listWorkspaceDirectory(project.project_id).find(record => record.canonical_path === folder)!;
    if (role === "default") await catalog.commit(() => catalog.changeDirectories({ project_id: project.project_id, actor_id: "test-user",
      change: { kind: "set_default", target: { workspace_id: linked.workspace_id } }, expected_revision: catalog.projectDirectories(project.project_id).revision }));
    return linked;
  });
  assert.ok(workspace, "the folder is linked to the project");
  // Read-only is the person's switch, kept in the Home's permission service: set through the project setting's own action, as the page does.
  if (role === "read") {
    const person = await f.host.localPersonContext(project.reference), client = typedActionClient(f.host.actionClient(project.reference));
    const before = await client.invoke(person, projectDirectoryActions.get, {});
    const after = await client.invoke(person, projectDirectoryActions.setAccess, { workspace_id: workspace.workspace_id, access: "read", expected_revision: before.revision });
    assert.equal(after.directories.find(row => row.workspace_id === workspace.workspace_id)?.access, "read");
  }
  return { folder, workspace_id: workspace.workspace_id };
}

/** The project's platform, started by a first call, and the probe's installation in it. */
async function projectInstall(f: Served, project: Project, probe: Probe) {
  await f.host.actionClient(project.reference).discover(await f.host.localPersonContext(project.reference));
  const platform = await f.host.withProject(project.reference, runtime => runningPluginPlatform(runtime.store, project.project_id, probe.id));
  assert.ok(platform);
  const install = platform.runtime.list().find(record => record.plugin_id === probe.id);
  assert.ok(install);
  return { platform, install };
}

/**
 * Switches the probe's optional permissions in the project to `grants` and restarts it, as the person's switch does: the switch is the
 * person's answer in the permission service (perm-11b; batch 113 P3: running a command passes only on that stored allow).
 */
async function grantInProject(f: Served, project: Project, probe: Probe, grants: readonly string[] = [TERMINAL, WORKSPACE]) {
  const { platform, install } = await projectInstall(f, project, probe);
  await platform.runtime.stop(install.install_id);
  await holdServicesAsGranted(f.host, project.project_id, probe.id, [...probe.required, ...grants], install.grants);
  await platform.supervisor.restart(probe.id);
  return { platform, install: platform.runtime.get(install.install_id) };
}

/**
 * The person switches `permission` off for the probe in the project's permission service (perm-11b), the probe stopped around the change
 * when it was running and started again, so a refusal is the stopped instance's as it was when the installation's grant was narrowed.
 */
async function switchOffInProject(f: Served, project: Project, probe: Probe, platform: Awaited<ReturnType<typeof projectInstall>>["platform"], installId: string, permission: string) {
  const running = platform.runtime.get(installId).state === "running";
  if (running) await platform.runtime.stop(installId, { preserve_enabled: true });
  await setServiceSwitch(f.host.permissions!.service, probe.id, project.project_id, permission, false);
  if (running) await platform.runtime.start(installId);
}

/** Runs `use` inside the probe's action, as `caller` (the local person in the project by default); a refusal by the kernel is an outcome too. */
async function run(f: Served, probe: Probe, where: Where, action: keyof Probe["actions"][Where], use: Use, options: { project?: Project; caller?: ActionCallContext } = {}): Promise<Outcome> {
  const client = options.project ? f.host.actionClient(options.project.reference) : f.host.homeActionClient();
  const caller = options.caller ?? await f.host.localPersonContext(options.project?.reference);
  probe.use(use);
  try { return await client.invoke(caller, probe.actions[where][action], {}) as Outcome; }
  catch (error) {
    if (error instanceof ActionError && error.text_key) return { outcome: error.code, text_key: error.text_key, message: error.message };
    return error instanceof Error && "code" in error ? { outcome: String(error.code), message: error.message } : { outcome: "error", message: String(error) };
  }
}

/** The panel the Host derives for this installation, project, person and key (`pluginTerminalFor`). */
const panelOf = (installId: string, projectId: string | null, key: string, actorId = LOCAL_PERSON_ACTOR_ID) =>
  "plugin-" + createHash("sha256").update(JSON.stringify([installId, projectId, actorId, key])).digest("hex").slice(0, 32);

/** What the Host's own terminal connection finds for a panel: a running one is attached, none is reported not started. */
async function panelState(f: Served, panelId: string): Promise<{ started: unknown; attached: unknown }> {
  const socket = f.terminalSocket();
  try {
    const reply = new Promise<Record<string, unknown>>((resolve, reject) => socket.on("message", raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "ready") socket.send(JSON.stringify({ type: "spawn", panelId, attachOnly: true }));
      if (message.type === "spawned") resolve(message);
      if (message.type === "error") reject(new Error(String(message.message)));
    }));
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    socket.send(JSON.stringify({ type: "auth", token: f.token }));
    const spawned = await reply;
    return { started: spawned.started, attached: spawned.attached };
  } finally { await closeSocket(socket); }
}

/** The program ran: its marker names the folder it ran in. */
async function ranIn(marker: string): Promise<string> {
  const deadline = Date.now() + 5000;
  while (!existsSync(marker) || (await readFile(marker, "utf8")).trim() === "") {
    if (Date.now() > deadline) throw new Error("the terminal program did not run");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return (await readFile(marker, "utf8")).trim();
}

/** Refused with `code`, and nothing ran. */
async function refused(f: Served, answer: Outcome, code: string, marker: string, panelId: string, why: string) {
  assert.equal(answer.outcome, code, `${why}: ${answer.message ?? JSON.stringify(answer.value)}`);
  await nothingRan(f, marker, panelId, why);
}

/** No program ran: no marker, and the derived panel is not alive. */
async function nothingRan(f: Served, marker: string, panelId: string, why: string) {
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(existsSync(marker), false, `${why}: no program ran`);
  assert.deepEqual(await panelState(f, panelId), { started: false, attached: false }, `${why}: no panel is alive`);
}

async function until(check: () => Promise<boolean>, why: string) {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(why);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** A page of the plugin in a project, on the terminal channel (S-47). */
async function pageSocket(t: TestContext, f: Served, pluginId: string, project: Project) {
  const opened = await f.request(`/projects/${project.project_id}/api/host/plugin-pages`, { method: "POST", body: { plugin_id: pluginId } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json() as { page_id: string };
  const socket = f.terminalSocket(), messages: Array<Record<string, unknown>> = [];
  socket.on("message", raw => messages.push(JSON.parse(raw.toString())));
  t.after(() => closeSocket(socket));
  const wait = async (predicate: (message: Record<string, unknown>) => boolean) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const index = messages.findIndex(predicate);
      if (index >= 0) return messages.splice(index, 1)[0]!;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Terminal event not received: " + JSON.stringify(messages));
  };
  await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  const send = (message: unknown) => socket.send(JSON.stringify(message));
  send({ type: "page-auth", pageId: page_id }); await wait(message => message.type === "ready");
  return { send, wait, close: () => closeSocket(socket) };
}

const launch = (f: Served, key: string, marker: string, directory: unknown) => ({ key, title: "探针", program: { command: f.program, args: [marker] }, directory });
const opened = (own: PluginHostServices, input: unknown) => own.terminal!.open(input as Parameters<NonNullable<PluginHostServices["terminal"]>["open"]>[0]);

test("RAC-2550 S-103 a project plugin starts its terminal in a folder of the project's linked workspace; only its own page in this project attaches", { timeout: 60_000 }, async t => {
  const a = launchProbe("launcha"), b = launchProbe("launchb");
  const f = await open(t, [a, b]), project = await f.project("终端项目"), other = await f.project("另一个项目");
  const { folder, workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, a); await grantInProject(f, project, b);
  const marker = f.marker();
  const answer = await run(f, a, "project", "run", own => opened(own, launch(f, "main", marker, { root: "workspace", workspace_id, path: "sub" })), { project });
  assert.equal(answer.outcome, "ok", answer.message);
  const panelId = (answer.value as { panelId: string }).panelId;
  assert.equal(panelId, panelOf(install.install_id, project.project_id, "main"), "the panel is derived from the call's installation, project and person");
  assert.equal(await ranIn(marker), join(folder, "sub"));
  const own = await pageSocket(t, f, a.id, project);
  own.send({ type: "spawn", panelId, attachOnly: true });
  assert.equal((await own.wait(message => message.type === "spawned")).attached, true);
  own.send({ type: "write", panelId, data: "LAUNCHED_INPUT\n" });
  await own.wait(message => message.type === "data" && String(message.data).includes("LAUNCHED_INPUT"));
  for (const [page, why] of [[await pageSocket(t, f, b.id, project), "another plugin's page in the project"], [await pageSocket(t, f, a.id, other), "the same plugin's page in another project"]] as const) {
    page.send({ type: "spawn", panelId, attachOnly: true });
    // The terminal channel shows only the dictionary words of the refusal ("Terminal belongs to another plugin page": common.error.forbidden).
    assert.equal((await page.wait(message => message.type === "error")).message, readWorkbenchText("common.error.forbidden"), why);
    await page.close();
  }
  own.send({ type: "kill", panelId });
  await own.wait(message => message.type === "exit");
  await own.close();
});

test("RAC-2551 S-103 a plugin that does not declare terminal:run has no terminal service; an optional terminal:run the person did not approve starts nothing", { timeout: 60_000 }, async t => {
  const bare = launchProbe("launchbare", { terminal: false }), unapproved = launchProbe("launchunapproved");
  const f = await open(t, [bare, unapproved]), project = await f.project("没有终端");
  const { workspace_id } = await linkWorkspace(t, f, project);
  await projectInstall(f, project, bare);
  assert.ok(bare.services.project, "the project half started");
  assert.equal(bare.services.project.terminal, undefined, "project instance: no terminal service without terminal:run");
  // The person did not approve it: off in the permission service (perm-11b). A platform service is answered at the action's door, so the
  // person's call is refused there before the handler runs (`actions.plugin_permission`, 统筹 12-05 ruling A; S-103).
  const { platform, install: before } = await projectInstall(f, project, unapproved);
  await platform.runtime.stop(before.install_id);
  await holdServicesAsGranted(f.host, project.project_id, unapproved.id, [WORKSPACE], before.grants);
  await platform.supervisor.restart(unapproved.id);
  const install = platform.runtime.get(before.install_id);
  const marker = f.marker();
  // Refused at the action's door before the handler runs, as S-103 says for a plugin without the agreement (`actions.plugin_permission`);
  // a grant taken away while the call runs is the service's own check (RAC-2556).
  const answer = await run(f, unapproved, "project", "run", own => opened(own, launch(f, "main", marker, { root: "workspace", workspace_id })), { project });
  await refused(f, answer, "actions.plugin_permission", marker, panelOf(install.install_id, project.project_id, "main"), "terminal:run declared optional and not approved");
});

test("RAC-2552 S-103 revoking terminal:run, disabling, uninstalling and stopping the project end the terminal; a handle kept from that activation starts nothing", { timeout: 90_000 }, async t => {
  const probe = launchProbe("launchend");
  const f = await open(t, [probe]), project = await f.project("终端结束");
  const { workspace_id } = await linkWorkspace(t, f, project);
  const start = async (key: string) => {
    const { platform, install } = await grantInProject(f, project, probe);
    const answer = await run(f, probe, "project", "run", own => opened(own, launch(f, key, f.marker(), { root: "workspace", workspace_id })), { project });
    assert.equal(answer.outcome, "ok", answer.message);
    const panelId = (answer.value as { panelId: string }).panelId;
    assert.deepEqual(await panelState(f, panelId), { started: false, attached: true }, `${key}: running`);
    return { platform, install, panelId, handle: probe.services.project! };
  };
  const ended = (panelId: string, why: string) => until(async () => (await panelState(f, panelId)).attached === false, `${why}: the terminal kept running`);

  const revoked = await start("revoked");
  await switchOffInProject(f, project, probe, revoked.platform, revoked.install.install_id, TERMINAL);
  await ended(revoked.panelId, "revoking terminal:run");
  // Outside any action the stopped activation's handle does nothing: its promise never settles (BL-411, servicesUntilStopped).
  const outside = f.marker();
  const late = opened(revoked.handle, launch(f, "stale", outside, { root: "workspace", workspace_id })).then(() => "settled", () => "refused");
  assert.equal(await Promise.race([late, new Promise(resolve => setTimeout(() => resolve("pending"), 300))]), "pending");
  await nothingRan(f, outside, panelOf(revoked.install.install_id, project.project_id, "stale"), "the old handle outside an action");

  const disabled = await start("disabled");
  disabled.platform.supervisor.revoke(probe.id);
  await ended(disabled.panelId, "disabling");
  await disabled.platform.supervisor.enable(probe.id);

  const stopped = await start("stopped");
  await f.host.closeProject(project.reference);
  await ended(stopped.panelId, "stopping the project instance");
  // The next activation's own action, holding the old activation's handle: nothing starts.
  const { install } = await grantInProject(f, project, probe), stale = f.marker();
  const answer = await run(f, probe, "project", "run", () => opened(stopped.handle, launch(f, "stale-inside", stale, { root: "workspace", workspace_id })), { project });
  assert.equal(answer.outcome, "actions.forbidden", `the old handle inside the new activation's action: ${answer.message}`);
  await nothingRan(f, stale, panelOf(install.install_id, project.project_id, "stale-inside"), "the old handle inside the new activation's action");

  const uninstalled = await start("uninstalled");
  await uninstalled.platform.runtime.uninstall(uninstalled.install.install_id);
  await ended(uninstalled.panelId, "uninstalling");
});

test("X-3 S-103 S-84 C-09 C-11 the terminal is the person's stored service:terminal:run allow: turned off on the plugin's settings, the running terminal ends at once and the next open starts nothing, while another plugin's terminal and the same plugin's terminal in another project keep running; a plugin in the same project that never had the agreement starts nothing", { timeout: 120_000 }, async t => {
  const agreed = launchProbe("launchagreed"), sibling = launchProbe("launchsibling"), never = launchProbe("launchnever");
  const f = await open(t, [agreed, sibling, never]), project = await f.project("终端同意"), elsewhere = await f.project("终端同意另一处");
  const { workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, agreed);
  // What turning it off must not reach: another agreed plugin's terminal in the same project, and this plugin's terminal in another project.
  await grantInProject(f, project, sibling);
  const siblingRun = await run(f, sibling, "project", "run", own => opened(own, launch(f, "sibling", f.marker(), { root: "workspace", workspace_id })), { project });
  assert.equal(siblingRun.outcome, "ok", siblingRun.message);
  const siblingPanel = (siblingRun.value as { panelId: string }).panelId;
  const elsewhereFolder = await linkWorkspace(t, f, elsewhere);
  await grantInProject(f, elsewhere, agreed);
  const elsewhereRun = await run(f, agreed, "project", "run", own => opened(own, launch(f, "elsewhere", f.marker(), { root: "workspace", workspace_id: elsewhereFolder.workspace_id })), { project: elsewhere });
  assert.equal(elsewhereRun.outcome, "ok", elsewhereRun.message);
  const elsewherePanel = (elsewhereRun.value as { panelId: string }).panelId;
  const running = f.marker();
  const first = await run(f, agreed, "project", "run", own => opened(own, launch(f, "before", running, { root: "workspace", workspace_id })), { project });
  assert.equal(first.outcome, "ok", first.message);
  const runningPanel = (first.value as { panelId: string }).panelId;
  await ranIn(running);
  assert.deepEqual(await panelState(f, runningPanel), { started: false, attached: true }, "the terminal runs");
  const recordBefore = await f.withCatalog({ homeDirectory: f.home }, projects => projects.terminalPanels.get(runningPanel));
  assert.ok(recordBefore, "the terminal is recorded");

  // C-09: the person turns it off on the plugin's settings; the runtime grant is untouched. The terminal already running ends at once (its
  // process group is told to stop), nothing is written for it, and the very next open is refused.
  const person = await f.host.localPersonContext(project.reference);
  await f.host.permissions!.service.patchToggle(person, { scope: { kind: "partition", partitionId: project.project_id },
    subjectKey: `plugin:${agreed.id}`, capability: "service:terminal:run", enabled: false });
  await until(async () => (await panelState(f, runningPanel)).attached === false, "the running terminal kept running after its allow was turned off");
  assert.deepEqual(await f.withCatalog({ homeDirectory: f.home }, projects => projects.terminalPanels.get(runningPanel)), recordBefore,
    "ending it writes nothing: its record is as it was");
  const off = f.marker();
  // Refused at the action's door (batch 113 P3): the action names terminal:run, and the Host's one permission service answers it there
  // (`actions.plugin_permission`, 统筹 12-05 ruling A); nothing starts and nothing is recorded, as before.
  await refused(f, await run(f, agreed, "project", "run", own => opened(own, launch(f, "after", off, { root: "workspace", workspace_id })), { project }),
    "actions.plugin_permission", off, panelOf(install.install_id, project.project_id, "after"), "service:terminal:run turned off");
  // It reaches only that allow: the other plugin's terminal in this project and this plugin's terminal in the other project still run.
  assert.deepEqual(await panelState(f, siblingPanel), { started: false, attached: true }, "another plugin's terminal in the same project keeps running");
  assert.deepEqual(await panelState(f, elsewherePanel), { started: false, attached: true }, "the same plugin's terminal in another project keeps running");

  // C-11: the same project's other plugin holds terminal:run in its runtime but never had the install agreement: no stored allow, no terminal.
  const { install: other, platform } = await projectInstall(f, project, never);
  await platform.runtime.stop(other.install_id);
  await platform.supervisor.restart(never.id);
  const stranger = f.marker();
  await refused(f, await run(f, never, "project", "run", own => opened(own, launch(f, "never", stranger, { root: "workspace", workspace_id })), { project }),
    // Refused at the action's door as well (统筹 12-05 ruling A, as above).
    "actions.plugin_permission", stranger, panelOf(other.install_id, project.project_id, "never"), "a same-project plugin without the agreement");
});

test("X-3 S-103 C-09 turned off while an open is starting its terminal: nothing is left running, whether the revocation lands as the program starts or right after the open's transaction", { timeout: 90_000 }, async t => {
  const probe = launchProbe("launchrace");
  const f = await open(t, [probe]), project = await f.project("终端竞态");
  const { workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe);
  const person = await f.host.localPersonContext(project.reference);
  const toggle = (enabled: boolean) => f.host.permissions!.service.patchToggle(person, { scope: { kind: "partition", partitionId: project.project_id },
    subjectKey: `plugin:${probe.id}`, capability: "service:terminal:run", enabled });
  // The Host's one PTY host starts the program inside the open's transaction; the person's switch is turned off right there (`inside`: the
  // permission service commits the refusal and tells its listeners before patchToggle's promise is returned), or at the first moment after
  // that transaction (`after`: a microtask, where the hold was once registered only later, so a revocation there ended nothing).
  const spawn = MolisWorkPtyHost.prototype.spawn;
  t.after(() => { MolisWorkPtyHost.prototype.spawn = spawn; });
  for (const when of ["inside", "after"] as const) {
    const key = `race-${when}`, panelId = panelOf(install.install_id, project.project_id, key);
    let revoked: Promise<void> | undefined;
    MolisWorkPtyHost.prototype.spawn = function (this: MolisWorkPtyHost, request) {
      const result = spawn.call(this, request);
      if (request.panelId === panelId && !revoked) {
        if (when === "inside") revoked = toggle(false);
        else revoked = new Promise((resolve, reject) => queueMicrotask(() => { toggle(false).then(resolve, reject); }));
      }
      return result;
    };
    const answer = await run(f, probe, "project", "run", own => opened(own, launch(f, key, f.marker(), { root: "workspace", workspace_id })), { project });
    MolisWorkPtyHost.prototype.spawn = spawn;
    assert.ok(revoked, `${when}: the switch was turned off while the terminal was starting`);
    await revoked;
    // Inside the transaction, the open is refused and its record is never written (C-09: no write after the revocation).
    if (when === "inside") {
      assert.equal(answer.outcome, "plugin.grant_denied", `inside: ${answer.message ?? JSON.stringify(answer.value)}`);
      assert.equal(await f.withCatalog({ homeDirectory: f.home }, projects => projects.terminalPanels.get(panelId)), null, "inside: nothing is recorded");
    }
    await until(async () => (await panelState(f, panelId)).attached === false, `${when}: a terminal kept running after its allow was turned off`);
    await toggle(true);
  }
  // Turned back on, the same plugin opens its terminal as usual: each refusal held only for the open it raced.
  const again = f.marker();
  const reopened = await run(f, probe, "project", "run", own => opened(own, launch(f, "race-on-again", again, { root: "workspace", workspace_id })), { project });
  assert.equal(reopened.outcome, "ok", reopened.message);
  await ranIn(again);
});

test("RAC-2552b S-103 a plugin taken out of one project ends the terminals it opened there and only there: its instance keeps running, its terminal in another project keeps running", { timeout: 90_000 }, async t => {
  // A Home instance is not stopped when a project takes the plugin out, so the membership change itself ends its terminals in that project.
  // The hook is called directly: the project's supervisor, which would also stop a project instance, does not run, so only the hook can end it.
  const probe = launchProbe("launchmoved");
  const f = await open(t, [probe]), left = await f.project("移出的项目"), kept = await f.project("留下的项目");
  const startIn = async (project: Project) => {
    const { workspace_id } = await linkWorkspace(t, f, project);
    const { platform, install } = await grantInProject(f, project, probe);
    const answer = await run(f, probe, "project", "run", own => opened(own, launch(f, "moved", f.marker(), { root: "workspace", workspace_id })), { project });
    assert.equal(answer.outcome, "ok", answer.message);
    const panelId = (answer.value as { panelId: string }).panelId;
    assert.deepEqual(await panelState(f, panelId), { started: false, attached: true }, `${project.project_id}: running`);
    return { platform, install, panelId };
  };
  const there = await startIn(left), elsewhere = await startIn(kept);

  partitionMembersMoved(f.home, left.project_id, [probe.id], []);
  await until(async () => (await panelState(f, there.panelId)).attached === false, "the terminal in the project that took the plugin out kept running");
  assert.equal(there.platform.runtime.get(there.install.install_id).state, "running", "the instance itself was not stopped: the membership change ended the terminal");
  assert.deepEqual(await panelState(f, elsewhere.panelId), { started: false, attached: true }, "the terminal in the other project keeps running");
  await f.withCatalog({ homeDirectory: f.home }, catalog => {
    assert.equal(catalog.terminalPanels.get(there.panelId)?.project_id, left.project_id, "ending the terminal keeps its record: adding the plugin back can reopen it");
  });
});

test("RAC-2553 S-103 a query, a read-only call, another audience (the plugin's own included), an action that does not declare terminal:run, no action and another installation's action are refused", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchcalls"), other = launchProbe("launchcallsother");
  const f = await open(t, [probe, other]), project = await f.project("调用不对");
  const { workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe); await grantInProject(f, project, other);
  const person = await f.host.localPersonContext(project.reference);
  const cases: Array<[string, () => Promise<Outcome>]> = [
    ["query", () => run(f, probe, "project", "query", own => opened(own, launch(f, "query", markers.query!, { root: "workspace", workspace_id })), { project })],
    // A read-only caller cannot run a command at all: the kernel refuses it before the service is reached.
    ["query_only", () => run(f, probe, "project", "run",
      own => opened(own, launch(f, "query-only", markers.query_only!, { root: "workspace", workspace_id })), { project, caller: { ...person, query_only: true } })],
    ["allowed_effects", () => run(f, probe, "project", "run",
      own => opened(own, launch(f, "allowed-effects", markers.allowed_effects!, { root: "workspace", workspace_id })), { project, caller: { ...person, allowed_effects: ["read"] } })],
    ["plugin", async () => {
      // The installation's own call outside any action is the `plugin` audience (PG-028): the Host issues that caller, the test cannot.
      probe.use(own => opened(own, launch(f, "plugin", markers.plugin!, { root: "workspace", workspace_id })));
      try { return await probe.services.project!.actions!.invoke(probe.actions.project.others, {}) as Outcome; }
      catch (error) { return { outcome: String((error as { code?: string }).code), message: String(error) }; }
    }],
    ...(["agent", "workflow", "mcp"] as const).map((audience): [string, () => Promise<Outcome>] => [audience, () => run(f, probe, "project", "others",
      own => opened(own, launch(f, audience, markers[audience]!, { root: "workspace", workspace_id })), { project, caller: { ...person, audience, runtime_session_id: `launch-${audience}` } })]),
    ["undeclared", () => run(f, probe, "project", "undeclared", own => opened(own, launch(f, "undeclared", markers.undeclared!, { root: "workspace", workspace_id })), { project })],
    ["outside", async () => {
      try { return { outcome: "ok", value: await opened(probe.services.project!, launch(f, "outside", markers.outside!, { root: "workspace", workspace_id })) }; }
      catch (error) { return { outcome: String((error as { code?: string }).code), message: String(error) }; }
    }],
    ["another-installation", () => run(f, other, "project", "run", () => opened(probe.services.project!, launch(f, "another-installation", markers["another-installation"]!, { root: "workspace", workspace_id })), { project })],
  ];
  const markers: Record<string, string> = Object.fromEntries(cases.map(([key]) => [key, f.marker()]));
  for (const [key, call] of cases) {
    const answer = await call();
    await refused(f, answer, "actions.forbidden", markers[key]!, panelOf(install.install_id, project.project_id, key.replace(/_/gu, "-")), key);
  }
});

test("RAC-2554 S-103 the folder must be in the project's own linked workspace (with workspace:read) or the plugin's owner files", { timeout: 90_000 }, async t => {
  const probe = launchProbe("launchdirs"), reader = launchProbe("launchnoread");
  const f = await open(t, [probe, reader]), project = await f.project("目录不对"), other = await f.project("别的项目");
  const { workspace_id } = await linkWorkspace(t, f, project), foreign = await linkWorkspace(t, f, other);
  const { install } = await grantInProject(f, project, probe), noRead = await grantInProject(f, project, reader, [TERMINAL]);
  const cases: Array<[string, unknown, string, Probe?]> = [
    ["another project's workspace", { root: "workspace", workspace_id: foreign.workspace_id }, "actions.forbidden"],
    ["no such workspace", { root: "workspace", workspace_id: "ws-missing" }, "actions.forbidden"],
    ["dot-dot", { root: "workspace", workspace_id, path: ".." }, "actions.input_invalid"],
    ["climbing", { root: "workspace", workspace_id, path: "sub/../.." }, "actions.input_invalid"],
    ["absolute", { root: "workspace", workspace_id, path: "/etc" }, "actions.input_invalid"],
    ["nul", { root: "workspace", workspace_id, path: "sub\0" }, "actions.input_invalid"],
    ["empty segment", { root: "workspace", workspace_id, path: "sub//x" }, "actions.input_invalid"],
    ["dot", { root: "workspace", workspace_id, path: "./sub" }, "actions.input_invalid"],
    ["link out of the root", { root: "workspace", workspace_id, path: "outside" }, "actions.forbidden"],
    ["a file", { root: "workspace", workspace_id, path: "file.txt" }, "actions.input_invalid"],
    ["missing", { root: "workspace", workspace_id, path: "missing" }, "actions.input_invalid"],
    ["no owner files", { root: "owner_files" }, "actions.forbidden"],
    ["no workspace:read", { root: "workspace", workspace_id }, "plugin.grant_denied", reader],
    // The terminal host trims the folder it is given: `trail ` would run in `trail`, a link out of the root.
    ["trailing space", { root: "workspace", workspace_id, path: "trail " }, "actions.input_invalid"],
  ];
  for (const [key, directory, code, who = probe] of cases) {
    const marker = f.marker();
    const answer = await run(f, who, "project", "run", own => opened(own, launch(f, key.replace(/[^a-z]/gu, "-"), marker, directory)), { project });
    await refused(f, answer, code, marker, panelOf((who === reader ? noRead.install : install).install_id, project.project_id, key.replace(/[^a-z]/gu, "-")), key);
  }
});

test("S-directory-read-only SSC-15 a terminal does not start in a folder that is read-only: nothing runs; in a read-write folder it does", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchinput");
  const f = await open(t, [probe]), project = await f.project("只读目录");
  const input = await linkWorkspace(t, f, project, "read"), output = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe);
  const marker = f.marker();
  const answer = await run(f, probe, "project", "run", own => opened(own, launch(f, "input", marker, { root: "workspace", workspace_id: input.workspace_id })), { project });
  await refused(f, answer, "projects.directory_read_only", marker, panelOf(install.install_id, project.project_id, "input"), "a folder that is read-only");
  // The same start in a read-write folder runs there: the refusal is the folder's switch, not the fixture.
  const ran = f.marker();
  const started = await run(f, probe, "project", "run", own => opened(own, launch(f, "output", ran, { root: "workspace", workspace_id: output.workspace_id })), { project });
  assert.equal(started.outcome, "ok", started.message);
  assert.equal(await ranIn(ran), output.folder);
});

test("RAC-2555 S-103 the input is the five keys and nothing else, bounded, the program one of two shapes; the identity is the call's", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchinput");
  const f = await open(t, [probe]), project = await f.project("输入不对");
  const { folder, workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe);
  const directory = { root: "workspace", workspace_id };
  const base = (key: string, marker: string) => launch(f, key, marker, directory);
  type Input = ReturnType<typeof base>;
  const program = (input: Input, change: Record<string, unknown>) => ({ ...input, program: { ...input.program, ...change } });
  const cases: Array<[string, (input: Input) => unknown]> = [
    ...["cwd", "project_id", "actor_id", "install_id", "env", "command", "args"].map((extra): [string, (input: Input) => unknown] => [`extra-${extra.replace("_", "-")}`, input => ({ ...input, [extra]: extra === "env" ? { PATH: "/" } : "/" })]),
    ["relative-command", input => program(input, { command: "./term" })],
    ["nul-command", input => program(input, { command: f.program + "\0" })],
    // The terminal host trims the program it is given.
    ["spaced-command", input => program(input, { command: f.program + " " })],
    ["newline-command", input => program(input, { command: f.program + "\n" })],
    ["sparse-args", input => program(input, { args: new Array(3) })],
    // A Proxy passes Array.isArray; its length answers 0 once, then 40, each index a valid argument.
    ["proxy-length", input => {
      let reads = 0;
      return program(input, { args: new Proxy([input.program.args[0]], { get: (target, name) => name === "length" ? { valueOf: () => reads++ ? 40 : 0 }
        : typeof name === "string" && /^\d+$/u.test(name) ? input.program.args[0] : Reflect.get(target, name) }) });
    }],
    ["many-args", input => program(input, { args: Array.from({ length: 33 }, () => input.program.args[0]) })],
    ["nul-arg", input => program(input, { args: [input.program.args[0] + "\0"] })],
    ["number-arg", input => program(input, { args: [1] })],
    ["long-arg", input => program(input, { args: ["a".repeat(4097)] })],
    ["no-program", ({ program: _program, ...input }) => input],
    ["both-programs", input => program(input, { runtime: "codex" })],
    ["program-extra-key", input => program(input, { cwd: "/" })],
    ["unknown-runtime", input => ({ ...input, program: { runtime: "nope" } })],
    ["runtime-args", input => ({ ...input, program: { runtime: "codex", args: [] } })],
    ["long-subject", input => ({ ...input, subject: "s".repeat(201) })],
    ["empty-subject", input => ({ ...input, subject: "" })],
    ["Bad-Key", input => input],
    ["empty-title", input => ({ ...input, title: " " })],
    ["long-title", input => ({ ...input, title: "题".repeat(121) })],
    ["no-directory", ({ directory: _directory, ...input }) => input],
    ["other-root", input => ({ ...input, directory: { root: "home" } })],
    ["extra-directory-key", input => ({ ...input, directory: { ...directory, cwd: "/" } })],
  ];
  for (const [key, change] of cases) {
    const marker = f.marker();
    const answer = await run(f, probe, "project", "run", own => opened(own, change(base(key, marker))), { project });
    await refused(f, answer, "actions.input_invalid", marker, panelOf(install.install_id, project.project_id, key), key);
  }
  // The arguments are read once, by index, into the copy that is checked and started: an iterator or a getter that answers differently later
  // changes nothing (an iterator here yields 1000 arguments with NUL; a getter answers NUL on its second read).
  const iterated = (marker: string) => Object.assign([marker], { *[Symbol.iterator]() { for (let index = 0; index < 1000; index++) yield "\0bad"; } });
  const changing = (marker: string) => { let reads = 0; const args: string[] = []; Object.defineProperty(args, 0, { enumerable: true, get: () => reads++ ? "\0bad" : marker }); return args; };
  for (const [key, args] of [["iterated-args", iterated], ["changing-args", changing]] as const) {
    const marker = f.marker();
    const answer = await run(f, probe, "project", "run", own => opened(own, { ...base(key, marker), program: { command: f.program, args: args(marker) } }), { project });
    assert.equal(answer.outcome, "ok", `${key}: ${answer.message}`);
    assert.equal(await ranIn(marker), folder, `${key}: started with the checked arguments`);
  }
  // Two people, the same key: two panels. The person is the call's, never the input's.
  const person = await f.host.localPersonContext(project.reference), panels: string[] = [];
  for (const actor_id of [person.actor_id, "second-person"]) {
    const answer = await run(f, probe, "project", "run", own => opened(own, base("shared", f.marker())), { project, caller: { ...person, actor_id } });
    assert.equal(answer.outcome, "ok", `${actor_id}: ${answer.message}`);
    panels.push((answer.value as { panelId: string }).panelId);
  }
  assert.notEqual(panels[0], panels[1]);
  assert.equal(panels[1], panelOf(install.install_id, project.project_id, "shared", "second-person"));
});

test("RAC-2556 S-103 revoking terminal:run or workspace:read, or cancelling the call, while the folder is being looked up starts nothing", { timeout: 90_000 }, async t => {
  const probe = launchProbe("launchrace");
  const f = await open(t, [probe]), project = await f.project("解析中撤权");
  const { workspace_id } = await linkWorkspace(t, f, project);
  // The first await of the folder lookup is the catalog read: hold it there.
  let gate: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  f.host.configurePersonalPlanning(f.home, async (options, read) => {
    const held = gate; gate = undefined;
    if (held) { held.entered.resolve(); await held.release.promise; }
    return f.withCatalog(options, read);
  });
  for (const invalidation of ["terminal:run", "workspace:read", "cancel"] as const) {
    const { platform, install } = await grantInProject(f, project, probe);
    const marker = f.marker(), key = invalidation.replace(":", "-"), controller = new AbortController();
    const held = { entered: deferred(), release: deferred() };
    const caller = await f.host.localPersonContext(project.reference, controller.signal);
    // Armed inside the handler, so the catalog read it holds is the one `open` makes.
    const pending = run(f, probe, "project", "run", own => { gate = held; return opened(own, launch(f, key, marker, { root: "workspace", workspace_id })); }, { project, caller });
    assert.equal(await Promise.race([held.entered.promise.then(() => "entered"), pending.then(answer => JSON.stringify(answer))]), "entered", `${invalidation}: the lookup reached the catalog`);
    const invalidated = invalidation === "cancel" ? (controller.abort(), Promise.resolve()) : switchOffInProject(f, project, probe, platform, install.install_id, invalidation);
    held.release.resolve();
    const answer = await pending; await invalidated;
    // A revocation stops the instance after revoking its grant (regrant), so the check that answers is the instance's; a cancellation answers
    // with the call's own abort. The checks between the awaits are defence in depth: this proves one of them refuses before the spawn.
    // The cancellation's answer is the DOMException the abort raises: its raw `code` is ABORT_ERR (20).
    assert.deepEqual(answer, invalidation === "cancel" ? { outcome: String(DOMException.ABORT_ERR), message: "This operation was aborted" }
      : { outcome: "actions.forbidden", text_key: "common.error.plugin-unavailable" }, invalidation);
    await nothingRan(f, marker, panelOf(install.install_id, project.project_id, key), invalidation);
  }
});

test("RAC-2557 S-103 an installed code package that asks for terminal:run starts like the Host's own plugin, and where the Host reaches a Home is given the terminal service", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "terminal-sandbox-"));
  // The same rule as a plugin of the Host's build (总规范 §5.9 item 69): the Manifest declares it, installing grants it, and the service's own
  // checks (this installation's user command, its grant at the call) are the only ones; no list of runtimes that may not have it.
  const manifest = (id: string, home: boolean): PluginManifest => ({ plugin_uuid: id, name: "terminal probe",
    ...(home ? { runtime: { scope: "home" as const } } : {}),
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [{ permission: "storage:private", reason: "probe" }, { permission: TERMINAL, reason: "probe" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } });
  const given = new Map<string, boolean>();
  const sandboxed = (id: string, home: boolean): PluginDefinition => ({ manifest: manifest(id, home), execution: "sandbox",
    async start(context) { given.set(context.plugin_id, context.services?.terminal !== undefined); return {}; } });
  // Install means grant: a package that declares terminal:run holds it from install.
  const asks = [["162a796d-11b8-4ce9-a09c-be2b5a74cf2c", ["storage:private", TERMINAL]]] as const;

  const project = { project_id: "board", storage_key: join(home, "project.sqlite") };
  const store = new LocalProjectDatabase(project.storage_key);
  const artifacts = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const local = new LocalHost({ runtimeFactory: { open: () => ({ project_id: project.project_id, store, artifacts }), close: () => {} } });
  const actions = { registry: local.actionRegistry(project), client: { ...local.actionClient(project), ...local.syncActionClient(project) }, project_id: project.project_id };
  const executor = new PluginHostExecutor({ actions, project_id: project.project_id, actor_id: "web-user", artifacts, processItems, ui: new UiHost(), dependencyCheck: hostDependencyCheck(local.client(project)),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const runtime = new PluginRuntime(undefined, executor, { owners: ISOLATED_OWNERS });
  const executorWithHome = new PluginHostExecutor({ actions, project_id: project.project_id, actor_id: "web-user", artifacts, processItems, ui: new UiHost(), dependencyCheck: hostDependencyCheck(local.client(project)),
    home: testPluginPlatformHome(home), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const runtimeWithHome = new PluginRuntime(undefined, executorWithHome, { owners: ISOLATED_OWNERS });
  t.after(async () => { try { await local.close(); store.close(); } finally { await rm(home, { recursive: true, force: true }); } });
  for (const [where, target] of [["project", runtime], ["Home", runtimeWithHome]] as const) {
    for (const [id, grants] of asks) {
      const plugin = testPluginUuid(`${id}:${where}`);
      const { install } = target.install({ definition: sandboxed(plugin, false), deployment: "local", grants: [...grants] });
      await target.start(install.install_id);
      assert.equal(target.get(install.install_id).state, "running", `${where}: declared terminal:run`);
      // The first executor reaches no Home, so no plugin there has a terminal; the second reaches the Home and does.
      assert.equal(given.get(plugin), where === "Home", `${where}: the terminal service`);
    }
  }
});

test("RAC-2564 S-103 a command is an absolute path or a bare name on the platform's PATH, anything else is refused and a missing name is unavailable; the terminal gets the platform's variables and, without a named workspace, the output directory; a runtime resumes the session it names as one argument, and a session with a space or `;`, or with a command, is refused", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchprogram");
  const f = await open(t, [probe]), project = await f.project("程序");
  const { folder, workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe);
  const directory = { root: "workspace", workspace_id };
  for (const [key, command, code] of [["semicolon", "a;b", "actions.input_invalid"], ["climbing", "../x", "actions.input_invalid"], ["relative-path", "x/y", "actions.input_invalid"],
    ["dot", ".", "actions.input_invalid"], ["dot-dot", "..", "actions.input_invalid"], ["spaced-name", "a b", "actions.input_invalid"],
    ["missing-name", "molis-work-no-such-command", "actions.unavailable"]] as const) {
    const marker = f.marker();
    const answer = await run(f, probe, "project", "run", own => opened(own, { key, title: "探针", program: { command, args: [marker] }, directory }), { project });
    await refused(f, answer, code, marker, panelOf(install.install_id, project.project_id, key), key);
    if (key === "missing-name") {
      assert.equal(answer.text_key, "workbench.runtime-host.error.command-missing");
      assert.deepEqual(answer.text_args, { command });
    }
  }
  const marker = f.marker();
  const answer = await run(f, probe, "project", "run", own => opened(own, { key: "named", program: { command: "sh", args: ["-c", `pwd -P > '${marker}.cwd'; env > '${marker}'; exec /bin/cat`] },
    subject: "S-1", directory: { root: "workspace" } }), { project });
  assert.equal(answer.outcome, "ok", answer.message);
  const panelId = panelOf(install.install_id, project.project_id, "named");
  assert.deepEqual(answer.value, { panelId, started: true });
  const env = Object.fromEntries((await ranIn(marker)).split("\n").map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  assert.equal((await readFile(`${marker}.cwd`, "utf8")).trim(), folder, "the project's output directory");
  assert.deepEqual({ MOLIS_WORK_HOME: env.MOLIS_WORK_HOME, MOLIS_WORK_MCP_AUDIENCE: env.MOLIS_WORK_MCP_AUDIENCE, MOLIS_WORK_RUNTIME_ID: env.MOLIS_WORK_RUNTIME_ID,
    MOLIS_WORK_WORK_CONTEXT_ID: env.MOLIS_WORK_WORK_CONTEXT_ID, MOLIS_WORK_WORK_CONTEXT_STABLE: env.MOLIS_WORK_WORK_CONTEXT_STABLE, MOLIS_WORK_PANEL_ID: env.MOLIS_WORK_PANEL_ID,
    MOLIS_WORK_WEB_URL: env.MOLIS_WORK_WEB_URL, TERM: env.TERM, COLORTERM: env.COLORTERM }, {
    MOLIS_WORK_HOME: f.home, MOLIS_WORK_MCP_AUDIENCE: "runtime", MOLIS_WORK_RUNTIME_ID: "command", MOLIS_WORK_WORK_CONTEXT_ID: panelId,
    MOLIS_WORK_WORK_CONTEXT_STABLE: "true", MOLIS_WORK_PANEL_ID: panelId, MOLIS_WORK_WEB_URL: f.origin, TERM: "xterm-256color", COLORTERM: "truecolor" });
  assert.equal(env.MOLIS_WORK_GOAL_ID, undefined, "the retired name is not set");
  assert.equal(env.MOLIS_WORK_FOCUS_ID, undefined, "decision 77: the subject is the panel's key, not a focus handed to the program");
  assert.deepEqual(Object.keys(env).filter(name => name.startsWith("MOLIS_WORK_")).sort(), ["MOLIS_WORK_HOME", "MOLIS_WORK_MCP_AUDIENCE",
    "MOLIS_WORK_PANEL_ID", "MOLIS_WORK_RUNTIME_ID", "MOLIS_WORK_WEB_URL", "MOLIS_WORK_WORK_CONTEXT_ID", "MOLIS_WORK_WORK_CONTEXT_STABLE"],
  "the Molis Work variables are exactly the platform's set: none the login shell exports reach the terminal");
  // A runtime recipe is looked up on the platform's PATH, whose first entry is `~/.local/bin`: for these cases HOME is a folder with a `codex`
  // there that writes its arguments to its first marker. A session goes to the recipe's resume arguments as one argument, never to a shell.
  const runtimeHome = join(f.home, "runtime-home"), resumed = join(runtimeHome, "codex.args"), previousHome = process.env.HOME;
  await mkdir(join(runtimeHome, ".local", "bin"), { recursive: true });
  await writeFile(join(runtimeHome, ".local", "bin", "codex"), `#!/bin/sh\nprintf '%s\\n' "$*" > '${resumed}'\nexec /bin/cat\n`, { mode: 0o700 });
  process.env.HOME = runtimeHome;
  try {
    const commandMarker = f.marker();
    for (const [key, program, marker] of [["spaced-session", { runtime: "codex", session: "s-1 rm" }, resumed], ["semicolon-session", { runtime: "codex", session: "s-1;rm" }, resumed],
      ["long-session", { runtime: "codex", session: "s".repeat(129) }, resumed],
      ["option-session", { runtime: "codex", session: "--dangerously-bypass-approvals-and-sandbox" }, resumed], ["command-session", { command: f.program, args: [commandMarker], session: "s-1" }, commandMarker]] as const) {
      const answer = await run(f, probe, "project", "run", own => opened(own, { key, program, directory }), { project });
      await refused(f, answer, "actions.input_invalid", marker, panelOf(install.install_id, project.project_id, key), key);
    }
    const session = "019a.b_c:D-2";
    const started = await run(f, probe, "project", "run", own => opened(own, { key: "resumed", program: { runtime: "codex", session }, directory }), { project });
    assert.equal(started.outcome, "ok", started.message);
    assert.equal(await ranIn(resumed), `resume ${session}`, "the first start resumes the session it names");
    const recorded = await f.withCatalog({ homeDirectory: f.home }, async catalog =>
      catalog.terminalPanels.get(panelOf(install.install_id, project.project_id, "resumed"))?.host_session_id);
    assert.equal(recorded, session, "the session is the terminal's, so it resumes it when it starts again");
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
});

// The session a terminal resumes is checked where it comes in (what a runtime reports through MCP, `aliasTerminalSession`), where it is
// stored and where it goes out (the recipe's resume arguments). A `codex` on the platform's PATH (`~/.local/bin` of HOME) appends its
// arguments to a log and exits, so the same key starts again.
test("RAC-2565 S-103 a session a runtime reports or a record holds reaches the resume arguments only in the session format: an option or a value with a space never does", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchresume");
  const f = await open(t, [probe]), project = await f.project("续接");
  const { workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe);
  const directory = { root: "workspace", workspace_id };
  const runtimeHome = join(f.home, "runtime-home"), log = join(runtimeHome, "codex.log"), previousHome = process.env.HOME;
  await mkdir(join(runtimeHome, ".local", "bin"), { recursive: true });
  await writeFile(join(runtimeHome, ".local", "bin", "codex"), `#!/bin/sh\nprintf '[%s]\\n' "$*" >> '${log}'\n`, { mode: 0o700 });
  process.env.HOME = runtimeHome;
  t.after(() => { if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome; });
  const runs = async () => existsSync(log) ? (await readFile(log, "utf8")).split("\n").filter(Boolean) : [];
  const panelId = (key: string) => panelOf(install.install_id, project.project_id, key);
  // CCR-09: observe exits before starting the short-lived probe. An attach-only poll resizes the PTY and can race its close.
  const socket = f.terminalSocket(), exits = new Map<string, number>();
  try {
    let socketError: Error | undefined;
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => socket.send(JSON.stringify({ type: "auth", token: f.token })));
      socket.on("error", error => { socketError = error; reject(error); });
      socket.on("message", raw => {
        const message = JSON.parse(raw.toString());
        if (message.type === "ready") resolve();
        if (message.type === "exit") exits.set(message.panelId, (exits.get(message.panelId) ?? 0) + 1);
        if (message.type === "error") { socketError = new Error(String(message.message)); reject(socketError); }
      });
    });
    /** Opens the key with the runtime and waits until it ran and ended: what it was started with. */
    const start = async (key: string) => {
      const before = (await runs()).length, exited = exits.get(panelId(key)) ?? 0;
      const answer = await run(f, probe, "project", "run", own => opened(own, { key, program: { runtime: "codex" }, directory }), { project });
      assert.equal(answer.outcome, "ok", `${key}: ${answer.message}`);
      await until(async () => {
        if (socketError) throw socketError;
        return (await runs()).length > before && (exits.get(panelId(key)) ?? 0) > exited;
      }, `${key}: the runtime ran and ended`);
      return (await runs()).at(-1);
    };
    const reported = (key: string, session: string) => f.withCatalog({ homeDirectory: f.home }, catalog =>
      catalog.commit(() => { catalog.terminalPanels.aliasSession({ panel_id: panelId(key), runtime_id: "codex", host_session_id: session }); }));
    const recorded = (key: string) => f.withCatalog({ homeDirectory: f.home }, async catalog => catalog.terminalPanels.get(panelId(key))?.host_session_id);
    for (const [key, session] of [["reported-option", "--dangerously-bypass-approvals-and-sandbox"], ["reported-spaced", "s-1 --yolo"]] as const) {
      assert.equal(await start(key), "[]", `${key}: a new session`);
      await reported(key, session);
      assert.equal(await recorded(key), null, `${key}: what the runtime reported is not the terminal's session`);
      assert.equal(await start(key), "[]", `${key}: started again as a new session, without the reported value`);
    }
    // A record that holds one anyway (written past the service here) is checked again on the way out, and starts a new session.
    assert.equal(await start("recorded-option"), "[]");
    // The Host's own kind of connection: a second SQLite library in this process would drop the Host's file locks when it closes.
    const db = openTestSqlite(join(f.home, "projects", "catalog.db"), { timeout: 5000 });
    try {
      db.prepare("UPDATE plugin_terminal_panels SET host_session_id = ? WHERE panel_id = ?").run("--dangerously-bypass-approvals-and-sandbox", panelId("recorded-option"));
    } finally { db.close(); }
    assert.equal(await start("recorded-option"), "[]", "the recorded option never reaches the resume arguments");
    // A session in the format is the one it resumes.
    await reported("recorded-option", "019a-b2");
    assert.equal(await recorded("recorded-option"), "019a-b2");
    assert.equal(await start("recorded-option"), "[resume 019a-b2]");
  } finally { await closeSocket(socket); }
});

// The login shell environment is given here, so this runs the same on every machine (CI's runner may have no zsh, and no shell configuration
// that exports a Molis Work variable).
test("RAC-2564 S-103 a terminal's Molis Work variables come only from its caller: those the person's login shell configuration exports are not carried in", () => {
  const env = buildPtyEnvironment({ MOLIS_WORK_HOME: "/overlay-home" }, {
    PATH: "/usr/bin", KEEP_ME: "kept", MOLIS_WORK_ENCRYPTION_KEY: "sentinel-key", MOLIS_WORK_SECRET_BACKEND: "sentinel-backend", MOLIS_WORK_HOME: "/login-home",
  });
  assert.equal(env.MOLIS_WORK_ENCRYPTION_KEY, undefined, "the key the login shell exports is not carried in");
  assert.equal(env.MOLIS_WORK_SECRET_BACKEND, undefined, "the secret backend the login shell exports is not carried in");
  assert.equal(env.MOLIS_WORK_HOME, "/overlay-home", "the caller's variable is");
  assert.equal(env.KEEP_ME, "kept", "the rest of the login environment is carried in");
  assert.deepEqual(Object.keys(env).filter(key => key.startsWith("MOLIS_WORK_")), ["MOLIS_WORK_HOME"]);
});

// C-06's list (`@molis-ai/molis-work-contracts/platform/local-process`), both groups, one row per name: a terminal's caller (a plugin, the
// assistant) cannot hand it a variable that makes an interpreter or loader run named code as soon as it starts (`launch`) or points a
// toolchain at another configuration, home or wrapper (`redirect`). The person's own login environment is theirs and carries them as they
// set them (user decision 2026-12-03).
const TERMINAL_STARTUP_CODE = ["LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "LUA_INIT", "LUA_INIT_5_4", "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE", "BASH_ENV", "ENV", "ZDOTDIR", "GCONV_PATH", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "PERL5OPT", "RUBYOPT",
  "PYTHONSTARTUP", "DOTNET_STARTUP_HOOKS", "CORECLR_ENABLE_PROFILING", "COR_ENABLE_PROFILING", "PHPRC", "PHP_INI_SCAN_DIR", "NPM_CONFIG_SCRIPT_SHELL",
  "NPM_CONFIG_NODE_OPTIONS", "npm_config_node_options", "npm_config_script-shell", "NPM_CONFIG_USERCONFIG", "npm_config_globalconfig", "NPM_CONFIG_PREFIX",
  "NPM_CONFIG_GIT", "NPM_CONFIG_NODE_GYP", "SHELLOPTS", "PS4", "BASH_FUNC_ls%%", "JAVA_OPTS", "GRADLE_OPTS", "MAVEN_OPTS", "MAVEN_DEBUG_OPTS", "MAVEN_ARGS",
  "OPENSSL_CONF", "OPENSSL_MODULES", "OPENSSL_ENGINES", "PYTHONPATH", "PYTHONHOME", "PYTHONUSERBASE", "PYTHONWARNINGS", "PYTHONPYCACHEPREFIX", "RUBYLIB",
  "DOTNET_ROOT", "NODE_REPL_EXTERNAL_MODULE", "PNPM_CONFIG_SCRIPT_SHELL", "pnpm_config_script_shell", "PNPM_CONFIG_NODE_OPTIONS", "pnpm_config_node-options",
  "PNPM_CONFIG_PNPMFILE", "pnpm_config_global_pnpmfile", "PNPM_CONFIG_NPM_PATH", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_COUNT",
  "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS", "GIT_EXEC_PATH", "RUSTFLAGS", "RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER",
  "CARGO_BUILD_RUSTC_WRAPPER", "CARGO_HOME", "COREPACK_HOME", "COREPACK_NPM_REGISTRY", "YARN_YARN_PATH", "YARN_RC_FILENAME", "GOFLAGS", "GOENV",
  "GOTOOLCHAIN", "GRADLE_USER_HOME", "PROMPT_COMMAND", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME",
  "XDG_CONFIG_DIRS", "XDG_DATA_HOME", "XDG_DATA_DIRS", "XDG_STATE_HOME", "XDG_CACHE_HOME", "YARN_PLUGINS", "yarn_inject_environment_files",
  "YARN_GLOBAL_FOLDER", "YARN_CACHE_FOLDER", "YARN_PNP_UNPLUGGED_FOLDER", "BUN_OPTIONS", "BUN_BE_BUN", "BUN_RUNTIME_TRANSPILER_CACHE_PATH", "BUN_INSTALL",
  "BUN_INSTALL_CACHE_DIR", "BUN_INSTALL_GLOBAL_DIR", "BUN_INSTALL_BIN"];
// A terminal's clean table, which keeps what the Host application itself runs in out of terminals, from the login environment and the caller
// alike: one or more per key and prefix.
const TERMINAL_EXCLUDED = ["CI", "CONTINUOUS_INTEGRATION", "XPC_SERVICE_NAME", "__CFBundleIdentifier", "VSCODE_GIT_IPC_HANDLE", "VSCODE_INSPECTOR_OPTIONS",
  "CURSOR_TRACE_ID", "__CURSOR_SANDBOX", "__NEXT_PRIVATE_ORIGIN", "ELECTRON_NO_ASAR", "ELECTRON_RUN_AS_NODE", "NODE_PATH", "NODE_OPTIONS", "NPM_TOKEN",
  "NPM_CONFIG_REGISTRY", "npm_config_cache", "BUN_INSTALL", "DENO_DIR", "VITE_API_URL", "COMPOSER_HOME"];
// The person's development variables C-06's spec line names as ones a terminal must stop dropping (`CLAUDE*`, `CODEX_*`, `PNPM_*`,
// `NODE_EXTRA_CA_CERTS`; specs/slimming-and-unified-permissions/spec.md line 51): the person's login environment carries them, and they stay in
// the clean table a caller's overlay goes through (`CODEX_HOME`, `CLAUDE_CONFIG_DIR` and `PNPM_CONFIG_*` point programs at code they run).
const TERMINAL_PERSONS_DEVELOPMENT = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "PNPM_HOME", "pnpm_config_registry", "NODE_EXTRA_CA_CERTS"];
// Other development variables reach the terminal from either side (`RUST_LOG` is one the spec line names).
const TERMINAL_KEPT = ["RUST_LOG", "PIP_INDEX_URL", "JAVA_HOME", "GOPATH"];

test("C-06 S-103 a terminal's caller cannot hand it a name on C-06's list or in the clean table; the clean table keeps the Host application's environment out from the login shell; the login environment is otherwise carried as it is", async t => {
  for (const name of TERMINAL_STARTUP_CODE) await t.test(`caller ${name}`, () => {
    const env = buildPtyEnvironment({ [name]: "from-caller" }, { PATH: "/usr/bin" });
    // A terminal always has the person's home directory, from their login shell or the account.
    assert.equal(env[name], name === "HOME" ? homedir() : undefined, `${name} does not reach the terminal from its caller`);
  });
  for (const name of TERMINAL_EXCLUDED) await t.test(`clean table ${name}`, () => {
    const env = buildPtyEnvironment({ [name]: "from-caller" }, { PATH: "/usr/bin", [name]: "from-login" });
    assert.equal(env[name], undefined, `${name} reaches neither from the login shell nor from the caller`);
  });
  for (const name of TERMINAL_PERSONS_DEVELOPMENT) await t.test(`person's development variable ${name}`, () => {
    assert.equal(buildPtyEnvironment({ [name]: "from-caller" }, { PATH: "/usr/bin" })[name], undefined, `${name} does not reach the terminal from its caller`);
    assert.equal(buildPtyEnvironment({}, { PATH: "/usr/bin", [name]: "from-login" })[name], "from-login", `${name} the person's login shell sets is carried`);
  });
  // Those not also in the clean table's families (`NODE_`, `NPM_`, `BUN_`, `ELECTRON_`), which drops them from the login shell too.
  const loginStartup = Object.fromEntries(TERMINAL_STARTUP_CODE.filter(name => !/^(?:NODE_|NPM_|BUN_|ELECTRON_)/iu.test(name)).map(name => [name, `login-${name}`]));
  const login = { ...loginStartup, ...Object.fromEntries(TERMINAL_KEPT.map(name => [name, `login-${name}`])), PATH: "/usr/local/bin:./node_modules/.bin", PERSON_SECRET: "theirs" };
  const env = buildPtyEnvironment(Object.fromEntries(TERMINAL_KEPT.map(name => [name, `caller-${name}`])), login);
  for (const name of Object.keys(loginStartup)) assert.equal(env[name], `login-${name}`, `${name} the person's login shell sets is theirs`);
  for (const name of TERMINAL_KEPT) assert.equal(env[name], `caller-${name}`, name);
  assert.equal(env.PERSON_SECRET, "theirs", "a *_SECRET the person's login shell exports is theirs");
  assert.ok((env.PATH ?? "").split(":").includes("./node_modules/.bin"), "the login PATH is the person's, as they set it");
});

test("P1-05 C-06 win32 PTY PATH splits/joins with semicolon, omits Unix paths, and merges Path/PATH case-insensitively", () => {
  const env = buildPtyEnvironment(
    {},
    { Path: "C:\\Windows\\System32;C:\\Tools", PATH: "c:\\tools;C:\\Extra" },
    { platform: "win32" },
  );
  assert.equal(env.Path, undefined, "Path and PATH merge into a single canonical PATH key");
  const entries = (env.PATH ?? "").split(";");
  assert.ok(entries.includes("C:\\Windows\\System32"), "drive-letter colon is preserved on win32");
  assert.ok(entries.includes("C:\\Tools"));
  assert.ok(entries.includes("C:\\Extra"));
  assert.equal(entries.filter(item => item.toLowerCase() === "c:\\tools").length, 1, "duplicate directories deduplicate case-insensitively on win32");
  assert.ok(!entries.some(item => item.startsWith("/usr/") || item.startsWith("/bin") || item.startsWith("/opt/homebrew")), "Unix paths are omitted on win32");

  const overlaid = buildPtyEnvironment(
    { Path: "C:\\Bin;.;relative;C:\\More" },
    { PATH: "C:\\Windows\\System32" },
    { platform: "win32" },
  );
  assert.equal(overlaid.Path, undefined);
  assert.equal(overlaid.PATH, "C:\\Bin;C:\\More", "overlay keeps only absolute win32 entries (C-06)");
});

test("RAC-2569 S-103 a terminal's record is its installation's, project's and person's: nobody else lists or closes it; one in the owner files is the project's too", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchowners"), other = launchProbe("launchownersother"), files = launchProbe("launchownersfiles", { ownerFiles: true });
  const f = await open(t, [probe, other, files]), project = await f.project("记录归属");
  const { workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe); await grantInProject(f, project, other);
  const filesInstall = (await grantInProject(f, project, files)).install;
  const person = await f.host.localPersonContext(project.reference), stranger = { ...person, actor_id: "second-person" };
  const panelId = panelOf(install.install_id, project.project_id, "mine");
  const mine = f.marker();
  const opening = await run(f, probe, "project", "run", own => opened(own, { ...launch(f, "mine", mine, { root: "workspace", workspace_id }), subject: "s1" }), { project });
  assert.equal(opening.outcome, "ok", opening.message);
  const list = (who: Probe, input?: { subject?: string }, caller = person) => run(f, who, "project", "query", own => own.terminal!.list(input), { project, caller });
  const close = (who: Probe, caller = person) => run(f, who, "project", "run", own => own.terminal!.close({ key: "mine" }), { project, caller });
  const listed = await list(probe, { subject: "s1" });
  assert.equal(listed.outcome, "ok", listed.message);
  assert.deepEqual((listed.value as Array<Record<string, unknown>>).map(({ created_at: _created, ...row }) => row),
    [{ key: "mine", panelId, title: "探针", runtime: "command", program: { command: f.program, args: [mine] }, subject: "s1", running: true }]);
  assert.deepEqual((await list(probe, { subject: "s2" })).value, [], "another subject");
  assert.deepEqual((await list(probe, undefined, stranger)).value, [], "another person lists nothing");
  assert.deepEqual((await list(other)).value, [], "another installation lists nothing");
  for (const [answer, why] of [[await close(probe, stranger), "another person"], [await close(other), "another installation"]] as const) {
    assert.equal(answer.outcome, "actions.missing", `${why}: ${answer.message}`);
    assert.equal(answer.text_key, "workbench.plugin-terminal.error.not-found", why);
    assert.deepEqual(await panelState(f, panelId), { started: false, attached: true }, `${why}: the terminal still runs`);
  }
  assert.equal((await close(probe)).outcome, "ok");
  await until(async () => (await panelState(f, panelId)).attached === false, "closing ends the terminal");
  assert.deepEqual((await list(probe)).value, [], "closing forgets it");
  // The owner files exist once written: the probe makes its folder first, as Shelf opens its store before its terminal. An ordinary plugin's
  // owner files are its per-partition instance's (batch 109-3: a Home instance, and a Home call's record without a project, is only a platform surface's).
  const filesAnswer = await run(f, files, "project", "run", async own => {
    await own.ownerFiles!.write(writer => writer.mkdir("notes"));
    return opened(own, launch(f, "files", f.marker(), { root: "owner_files", path: "notes" }));
  }, { project });
  assert.equal(filesAnswer.outcome, "ok", filesAnswer.message);
  const filesPanel = panelOf(filesInstall.install_id, project.project_id, "files");
  await f.withCatalog({ homeDirectory: f.home }, catalog => {
    assert.equal(catalog.terminalPanels.get(filesPanel)?.project_id, project.project_id, "an owner-files terminal's record is the project's");
    assert.equal(catalog.terminalPanels.listIds(project.project_id).includes(filesPanel), true, "the project counts it");
  });
});

test("BTR-01 BTR-02 BTR-03 a terminal record whose arguments are damaged is refused by list and by reopening, which start nothing and change no record; repaired, the same key reopens the same panel", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchrecord");
  const f = await open(t, [probe]), project = await f.project("终端记录损坏");
  const { folder, workspace_id } = await linkWorkspace(t, f, project);
  await grantInProject(f, project, probe);
  // The program writes the argument after it to `<marker>.args`, then the folder it ran in to its marker (the marker is the last write, so seeing it means both exist): a reopen runs the stored arguments.
  const marker = f.marker(), stored = ["-c", "printf '%s' \"$1\" > \"$0.args\"; pwd -P > \"$0\"; exec /bin/cat", marker, "second argument"];
  const input = { key: "stored-record", title: "探针", program: { command: "sh", args: stored }, directory: { root: "workspace", workspace_id } };
  const list = () => run(f, probe, "project", "query", own => own.terminal!.list({}), { project });
  const reopen = () => run(f, probe, "project", "run", own => opened(own, input), { project });
  const first = await reopen();
  assert.equal(first.outcome, "ok", first.message);
  const panelId = (first.value as { panelId: string }).panelId;
  assert.equal(await ranIn(marker), folder);
  assert.equal(await readFile(`${marker}.args`, "utf8"), "second argument");
  const own = await pageSocket(t, f, probe.id, project);
  own.send({ type: "spawn", panelId, attachOnly: true }); await own.wait(message => message.type === "spawned");
  own.send({ type: "kill", panelId }); await own.wait(message => message.type === "exit");
  await own.close();
  await rm(marker); await rm(`${marker}.args`);

  // Fault injection only: the reads and the restart still go through services.terminal in the running Host.
  const catalogPath = await f.withCatalog({ homeDirectory: f.home }, catalog => catalog.databasePath);
  const db = openTestSqlite(catalogPath, { fileMustExist: true });
  t.after(() => db.close());
  const replaceArgs = db.prepare("UPDATE plugin_terminal_panels SET launch_args = ? WHERE panel_id = ?");
  const facts = () => ({
    panels: db.prepare("SELECT * FROM plugin_terminal_panels ORDER BY panel_id").all(),
    aliases: db.prepare("SELECT * FROM plugin_terminal_panel_aliases ORDER BY panel_id").all(),
    events: db.prepare("SELECT * FROM project_events WHERE project_id = ? AND type IN ('project.terminal_opened', 'project.terminal_closed') ORDER BY event_id").all(project.project_id),
  });
  const original = facts();
  assert.equal((original.panels[0] as { launch_args: string }).launch_args, JSON.stringify(stored));
  assert.equal(original.events.length, 1, "opening journals one terminal_opened");
  for (const damaged of ['["first",', '["first",42]']) {
    assert.equal(replaceArgs.run(damaged, panelId).changes, 1);
    const corrupted = facts();
    for (const [answer, why] of [[await list(), "list"], [await reopen(), "reopen"]] as const)
      assert.deepEqual({ outcome: answer.outcome, text_key: answer.text_key }, { outcome: "actions.execution_failed", text_key: "common.error.internal" }, `${why} refuses ${damaged}`);
    assert.deepEqual(facts(), corrupted, `refusing ${damaged} leaves the panel, its aliases and the project's terminal events as they are`);
    await nothingRan(f, marker, panelId, `refusing ${damaged}`);
  }

  assert.equal(replaceArgs.run(JSON.stringify(stored), panelId).changes, 1);
  const restored = await list();
  assert.equal(restored.outcome, "ok", restored.message);
  assert.deepEqual(restored.value, [{ key: "stored-record", panelId, title: "探针", runtime: "command", program: { command: "sh", args: stored }, subject: null,
    running: false, created_at: (original.panels[0] as { created_at: string }).created_at }]);
  const again = await reopen();
  assert.deepEqual({ outcome: again.outcome, value: again.value }, { outcome: "ok", value: { panelId, started: true } }, again.message);
  assert.equal(await ranIn(marker), folder, "the repaired record starts its program again");
  assert.equal(await readFile(`${marker}.args`, "utf8"), "second argument", "with the arguments it was stored with");
  assert.deepEqual(facts(), original, "the restart reuses the original record");
});

test("TERM-CATALOG-01 TERM-CATALOG-02 TERM-CATALOG-03 terminal list hides a real SQLite failure and recovers without changing its record or process", { timeout: 60_000 }, async t => {
  const probe = launchProbe("launchcatalog");
  const f = await open(t, [probe]), project = await f.project("终端目录恢复");
  const { folder, workspace_id } = await linkWorkspace(t, f, project);
  const { install } = await grantInProject(f, project, probe);
  const marker = f.marker(), panelId = panelOf(install.install_id, project.project_id, "kept");
  assert.equal((await run(f, probe, "project", "run", own => opened(own,
    { ...launch(f, "kept", marker, { root: "workspace", workspace_id }), subject: "kept-subject" }), { project })).outcome, "ok");
  assert.equal(await ranIn(marker), folder);
  const list = () => run(f, probe, "project", "query", own => own.terminal!.list({ subject: "kept-subject" }), { project });
  const before = await list();
  assert.equal(before.outcome, "ok", before.message);
  assert.deepEqual((before.value as Array<Record<string, unknown>>).map(({ created_at: _created, ...row }) => row),
    [{ key: "kept", panelId, title: "探针", runtime: "command", program: { command: f.program, args: [marker] }, subject: "kept-subject", running: true }]);
  const snapshot = () => f.withCatalog({ homeDirectory: f.home }, catalog =>
    ({ ids: catalog.terminalPanels.listIds(project.project_id), record: catalog.terminalPanels.get(panelId) }));
  const records = await snapshot(), logged: HostLogEntry[] = [];
  let damagedColumn: "actor_id" | "panel_id" | undefined;
  f.host.configurePersonalPlanning(f.home, (options, read) => f.withCatalog(options, async catalog => {
    if (!damagedColumn) return read(catalog);
    // The real cached owner performs its schema/lease checks first; unrelated directory reads remain usable.
    const column = damagedColumn, db = openTestSqlite(catalog.databasePath);
    try {
      db.exec(`ALTER TABLE plugin_terminal_panels RENAME COLUMN ${column} TO ${column}_hidden`);
      // commit may wait for its turn; keep the fault until the entire callback settles.
      try { return await read(catalog); }
      finally { db.exec(`ALTER TABLE plugin_terminal_panels RENAME COLUMN ${column}_hidden TO ${column}`); }
    } finally { db.close(); }
  }));
  let observed: unknown;
  const failed = await run(f, probe, "project", "query", async own => {
    damagedColumn = "actor_id";
    const stopCapturing = captureHostLog(logged);
    try { return await own.terminal!.list({ subject: "kept-subject" }); }
    catch (error) { observed = error; throw error; }
    finally {
      damagedColumn = undefined; stopCapturing();
    }
  }, { project });
  assert.equal(failed.outcome, "actions.unavailable", failed.message);
  assert.ok(observed instanceof ActionError, "the plugin sees the availability error, not SQLite");
  const catalogWords = "workbench.chooser.can-t-read-project-list-right-now";
  assert.equal(failed.text_key, catalogWords);
  assert.equal(observed.code, "actions.unavailable");
  assert.equal(observed.text_key, catalogWords);
  assert.equal(observed.text_args, undefined);
  assert.match(observed.message, /^[\x20-\x7E]+$/u);
  assert.equal(observed.details, undefined); assert.equal(observed.cause, undefined);
  assert.doesNotMatch(JSON.stringify(observed) + observed.message, /catalog\.db|actor_id|SQLITE|home-runtime-|\/(?:Users|private|var)\//u);
  assert.equal(logged.length, 1);
  const warning = logged[0]!;
  assert.equal(warning.level, "warn"); assert.equal(warning.area, "terminal"); assert.equal(warning.event, "catalog_unreadable");
  assert.deepEqual(warning.error, { name: "Error", code: "SQLITE_ERROR" });
  assert.equal(warning.fields, undefined);
  assert.doesNotMatch(JSON.stringify(warning), /catalog\.db|actor_id|home-runtime-|\/(?:Users|private|var)\//u);
  // D0256: the same catalog failure in command paths is projected identically, before a process/record effect.
  for (const method of ["open", "close"] as const) {
    let commandError: unknown;
    const denied = await run(f, probe, "project", "run", async own => {
      damagedColumn = "panel_id";
      const stopCapturing = captureHostLog(logged);
      try { return method === "open" ? await own.terminal!.open({ ...launch(f, "kept", marker, { root: "workspace", workspace_id }), directory: { root: "workspace", workspace_id }, subject: "kept-subject" })
        : await own.terminal!.close({ key: "kept" }); }
      catch (error) { commandError = error; throw error; }
      finally { damagedColumn = undefined; stopCapturing(); }
    }, { project });
    assert.equal(denied.outcome, "actions.unavailable", method + ": " + denied.message);
    assert.equal(denied.text_key, catalogWords);
    assert.ok(commandError instanceof ActionError);
    assert.equal(commandError.message, observed.message);
    assert.equal(commandError.text_args, undefined);
    assert.doesNotMatch(JSON.stringify(commandError) + commandError.message, /SQLITE|panel_id|catalog\.db|未装配|尚未配置/);
    assert.doesNotMatch(JSON.stringify(denied), /SQLITE|panel_id|catalog\.db|未装配|尚未配置/);
    assert.deepEqual(await snapshot(), records, method + " leaves the terminal record unchanged");
    assert.deepEqual(await panelState(f, panelId), { started: false, attached: true }, method + " leaves the existing process running");
  }
  assert.equal(logged.length, 3, "one safe diagnostic per list/open/close failure");
  assert.deepEqual(await list(), before, "the same plugin action reads its unchanged row after recovery");
  assert.deepEqual(await snapshot(), records, "no record was added, removed or rewritten");
  assert.deepEqual(await panelState(f, panelId), { started: false, attached: true }, "the existing process still runs");
  assert.equal(await ranIn(marker), folder);
  // D0256: a real catalog refusal rendered by the real workbench helper is readable to the person, without internal/old terms.
  const { status, body } = localizeActionErrorResponse(observed, "zh");
  assert.equal(status, 503);
  assert.equal(body.text_key, catalogWords);
  const chrome = locateTestChrome(); assert.ok(chrome, "TERM-CATALOG visible negative needs the dedicated browser");
  const browser = await ChromeHarness.start(join(f.home, "catalog-visible-browser"), { executable: chrome });
  try {
    const page = await browser.page();
    await page.command("Page.navigate", { url: f.origin + "/projects/" + project.project_id + "/" });
    await page.wait("Boolean(globalThis.molisWorkRequest?.show)");
    await page.evaluate(`(() => { const notice = document.createElement('p'); notice.id = 'terminal-catalog-error'; document.body.append(notice);
      molisWorkRequest.show(notice, Object.assign(new Error(${JSON.stringify(body.error)}), { code: ${JSON.stringify(body.code)} })); })()`);
    const visible = await page.evaluate<string>("document.getElementById('terminal-catalog-error').innerText");
    assert.equal(visible, workbenchPlatformText.pack("zh")!.messages[catalogWords]);
    assert.notEqual(visible, observed.message);
    assert.doesNotMatch(visible, /catalog|workspace|board|尚未配置|未装配|SQLITE|actor_id|\/(?:Users|private|var)\//iu);
  } finally { await browser.close(); }
});

test("TERM-CATALOG-04 terminal list preserves ActionError identity and refuses a read cancelled or revoked during its catalog await", { timeout: 90_000 }, async t => {
  const probe = launchProbe("launchcatalogguard");
  const f = await open(t, [probe]), project = await f.project("终端目录读取中撤权");
  await grantInProject(f, project, probe);
  let fault: ActionError | undefined;
  let gate: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred>; error?: Error } | undefined;
  f.host.configurePersonalPlanning(f.home, async (options, read) => {
    const error = fault; fault = undefined;
    if (error) throw error;
    const held = gate; gate = undefined;
    if (held) { held.entered.resolve(); await held.release.promise; if (held.error) throw held.error; }
    return f.withCatalog(options, read);
  });
  const sentinel = new ActionError("actions.conflict", "controlled catalog refusal", { text_key: "", kind: "conflict" });
  let observed: unknown;
  const rejected = await run(f, probe, "project", "query", async own => {
    fault = sentinel;
    try { return await own.terminal!.list(); } catch (error) { observed = error; throw error; }
  }, { project });
  assert.equal(rejected.outcome, "actions.conflict"); assert.strictEqual(observed, sentinel);
  assert.equal(sentinel.code, "actions.conflict"); assert.equal(sentinel.kind, "conflict");
  for (const [invalidation, failedRead] of [["cancel", false], ["cancel", true], ["terminal:run", false], ["terminal:run", true]] as const) {
    const { platform, install } = await grantInProject(f, project, probe);
    const held = { entered: deferred(), release: deferred(), error: failedRead ? new Error("catalog read failed while invalidated") : undefined };
    const finished = deferred(), controller = new AbortController();
    const caller = await f.host.localPersonContext(project.reference, controller.signal);
    let value: unknown; observed = undefined;
    const pending = run(f, probe, "project", "query", async own => {
      gate = held;
      try { value = await own.terminal!.list(); return value; }
      catch (error) { observed = error; throw error; }
      finally { finished.resolve(); }
    }, { project, caller });
    try {
      assert.equal(await Promise.race([held.entered.promise.then(() => "entered"), pending.then(answer => JSON.stringify(answer))]), "entered");
      const invalidated = invalidation === "cancel" ? (controller.abort(), Promise.resolve()) : switchOffInProject(f, project, probe, platform, install.install_id, TERMINAL);
      held.release.resolve();
      const answer = await pending; await invalidated; await finished.promise;
      const expected = invalidation === "cancel" ? { outcome: String(DOMException.ABORT_ERR), message: "This operation was aborted" }
        : { outcome: "actions.forbidden", text_key: "common.error.plugin-unavailable" };
      // A regrant re-registers the probe's own actions, and the kernel checks a query's registration before handing back its result:
      // the probe's answer (which carries the service's refusal) is itself refused. The service's own refusal is checked below.
      if (invalidation === "cancel") assert.deepEqual(answer, expected, invalidation);
      else {
        const { message, ...refusal } = answer;
        assert.ok(message);
        assert.deepEqual(refusal, { outcome: "actions.provider_changed", text_key: "workbench.kernel.error.action-reloaded" }, invalidation);
      }
      assert.ok(observed instanceof Error && "code" in observed);
      assert.equal(String(observed.code), expected.outcome, "the service itself refuses; the kernel did not merely hide a list result");
      assert.equal(value, undefined, "neither rows nor an empty list escaped");
      if (invalidation === "cancel") {
        assert.equal(observed.message, expected.message);
        assert.strictEqual(observed, controller.signal.reason, "the original cancellation wins even if the read fails");
      } else {
        assert.ok(observed instanceof ActionError);
        assert.equal(observed.text_key, expected.text_key);
      }
      await f.withCatalog({ homeDirectory: f.home }, catalog => assert.deepEqual(catalog.terminalPanels.listIds(project.project_id), []));
    } finally { held.release.resolve(); gate = undefined; }
  }
});

test("RAC-2560 S-103 the terminal channel only attaches: a control-token connection that asks to start a program, leaves out attachOnly, adds a key or sends a size out of bounds is refused and starts nothing", { timeout: 60_000 }, async t => {
  const f = await open(t, []);
  const socket = f.terminalSocket(), messages: Array<Record<string, unknown>> = [];
  socket.on("message", raw => messages.push(JSON.parse(raw.toString())));
  const reply = async (panelId: string) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const index = messages.findIndex(message => message.panelId === panelId && (message.type === "error" || message.type === "spawned"));
      if (index >= 0) return messages.splice(index, 1)[0]!;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("no answer for " + panelId + ": " + JSON.stringify(messages));
  };
  await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  // Closed here, before the fixture stops the server: an upgraded socket is not among the connections it closes.
  try {
    socket.send(JSON.stringify({ type: "auth", token: f.token }));
    await until(async () => messages.some(message => message.type === "ready"), "the control connection is ready");
    const cases: Array<[string, (panelId: string, marker: string) => Record<string, unknown>]> = [
      ["a program", (panelId, marker) => ({ type: "spawn", panelId, command: f.program, args: [marker], cwd: f.home })],
      ["attachOnly false", (panelId, marker) => ({ type: "spawn", panelId, attachOnly: false, command: f.program, args: [marker], cwd: f.home })],
      ["a sixth key", (panelId, marker) => ({ type: "spawn", panelId, attachOnly: true, command: f.program, args: [marker] })],
      ["a width of 0", panelId => ({ type: "spawn", panelId, attachOnly: true, cols: 0, rows: 24 })],
      ["a height of 1001", panelId => ({ type: "spawn", panelId, attachOnly: true, cols: 80, rows: 1001 })],
      ["a fractional width", panelId => ({ type: "spawn", panelId, attachOnly: true, cols: 80.5 })],
    ];
    for (const [why, message] of cases) {
      const panelId = `rac-2560-${why.replaceAll(" ", "-")}`, marker = f.marker();
      socket.send(JSON.stringify(message(panelId, marker)));
      assert.equal((await reply(panelId)).type, "error", `${why}: refused`);
      await nothingRan(f, marker, panelId, why);
    }
    // Attaching to a panel nobody started answers that nothing runs there, and starts nothing.
    socket.send(JSON.stringify({ type: "spawn", panelId: "rac-2560-none", attachOnly: true, cols: 80, rows: 24 }));
    assert.deepEqual(await reply("rac-2560-none"), { type: "spawned", panelId: "rac-2560-none", attached: false, started: false, replay: "" });
  } finally { await closeSocket(socket); }
});
