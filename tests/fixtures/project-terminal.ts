import assert from "node:assert/strict";
import type { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkHostProjectReference, runningPluginPlatform, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agreeStoredServices } from "./home-runtime.js";
import { testPluginUuid } from "./plugin-uuids.js";
import { holdServicesAsGranted } from "./home-runtime.js";

// A live project terminal has one door left (decision 77 removed the object work terminals): a plugin's own user command calling the
// platform's `services.terminal.open` (S-103) in the project's output folder. The `/pty` channel only attaches to what it started.

const TERMINAL = "terminal:run", WORKSPACE = "workspace:read";
type Project = { project_id: string; database_path: string };
type Catalog = Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>;

/** A project plugin whose one user command opens the terminal its input names: the input is the service's own. Give `fixtures` to the Host. */
export function projectTerminalProbe(name = "projectterminal") {
  const id = testPluginUuid(`com.example.${name}`);
  const start: ActionDefinition = { capability_id: `${name}.start`, version: 1, operation: "command", action: { title: "启动终端", description: "启动项目终端",
    kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [TERMINAL], scheduling: "concurrent", subject_kinds: [],
    input_schema: { type: "object" } } };
  const manifest: PluginManifest = { plugin_uuid: id, version: "1.0.0", name, kind: "app",
    publisher: { publisher_id: "example", signature: `terminal-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: TERMINAL, reason: "启动项目终端" }, { permission: WORKSPACE, reason: "启动项目终端" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [start] };
  const definition: PluginDefinition = { manifest, start: async context => ({ kind: "app", actions: [{ ...start,
    handle: (_caller: unknown, input: unknown) => context.services!.terminal!.open(input as Parameters<NonNullable<PluginHostServices["terminal"]>["open"]>[0]) }] }) };
  return { id, start, fixtures: { project: [definition] } };
}
export type ProjectTerminalProbe = ReturnType<typeof projectTerminalProbe>;

/** Links `folder` (a real path) to the project and makes it the project's output, as the person does on the settings page: the folder a terminal runs in. */
export async function linkOutputFolder(catalog: Catalog, projectId: string, folder: string): Promise<void> {
  await catalog.commit(() => catalog.addWorkspaceProject({ canonical_path: folder, project_id: projectId, actor_id: "test-user", user_confirmed: true }));
  const linked = catalog.listWorkspaceDirectory(projectId).find(record => record.canonical_path === folder);
  assert.ok(linked, "the folder is linked to the project");
  await catalog.commit(() => catalog.changeDirectories({ project_id: projectId, actor_id: "test-user",
    change: { kind: "set_output", target: { workspace_id: linked.workspace_id } }, expected_revision: catalog.projectDirectories(projectId).revision }));
}

/**
 * Grants the probe terminal:run and workspace:read in the project and restarts it, as the person's switch does, with the install sheet's
 * agreement to run programs recorded as the person's stored `service:terminal:run` allow (S-103 ②: no terminal opens without it).
 */
export async function grantProjectTerminal(host: MolisWorkLocalHost, project: Project, probe: ProjectTerminalProbe): Promise<void> {
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  await agreeStoredServices(host, { project_id: project.project_id, reference }, probe.id, [TERMINAL]);
  await host.actionClient(reference).discover(await host.localPersonContext(reference));
  const platform = await host.withProject(reference, runtime => runningPluginPlatform(runtime.store, project.project_id, probe.id));
  assert.ok(platform, "the project's plugins run");
  const install = platform.runtime.list().find(record => record.plugin_id === probe.id);
  assert.ok(install, "the probe is installed in the project");
  await platform.runtime.stop(install.install_id);
  platform.runtime.grant(install.install_id, [TERMINAL, WORKSPACE]);
  // Running a command is a held service: the person's grant is their stored allow in the permission service, as their enable records it (batch 113 P3).
  await holdServicesAsGranted(host, project.project_id, probe.id, [TERMINAL, WORKSPACE]);
  await platform.supervisor.restart(probe.id);
}

/** The person's call of the probe: starts `command` under `key` in the project's output folder. Answers the panel; a refusal is thrown as the Host's. */
export async function startProjectTerminal(host: MolisWorkLocalHost, project: Project, probe: ProjectTerminalProbe,
  input: { key: string; command: string; args?: readonly string[] }): Promise<string> {
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const opened = await host.actionClient(reference).invoke(await host.localPersonContext(reference), probe.start,
    { key: input.key, title: input.key, program: { command: input.command, args: [...(input.args ?? [])] }, directory: { root: "workspace" } }) as { panelId: string };
  return opened.panelId;
}
