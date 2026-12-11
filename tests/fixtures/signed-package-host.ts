import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { ensureStorageSpace, readStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { PluginRuntime, PluginSupervisor, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { DEMO_PROJECT_ID, HomeConsentLedger, MolisWorkLocalHost, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, handlePluginTrustHttp, molisWorkHostProjectReference,
  pluginControlActions, pluginInstallActions, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { bindTeamCatalogAuthority } from "../../apps/local-host/dist/team-catalog-access.js";
import { PACKAGE_PLUGIN_ID } from "./code-package.js";

// A project of the demo Home with a Host that installs signed packages as the person does (preview, then confirm): shared by the tests of S-84 (install,
// upgrade, switch off and on, take off).

export const mac = { skip: process.platform !== "darwin", timeout: 90_000 };
export const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [], project_id: DEMO_PROJECT_ID };

export function projectInstallation({ install_id, installation_generation, version, manifest_digest }: Omit<SurfaceInstallationRef, "scope">): SurfaceInstallationRef & { scope: "project" } {
  return { scope: "project", install_id, installation_generation, version, manifest_digest };
}

/** The original project owners, observed through their public lifecycle while the real signed package starts. */
export function observeSignedPackageLifecycle(t: TestContext) {
  let runtime: PluginRuntime | undefined, supervisor: PluginSupervisor | undefined;
  const startRuntime = PluginRuntime.prototype.start, startSupervisor = PluginSupervisor.prototype.start;
  t.mock.method(PluginRuntime.prototype, "start", function(this: PluginRuntime, ...args: Parameters<PluginRuntime["start"]>) {
    if (this.list().some(record => record.plugin_id === PACKAGE_PLUGIN_ID && record.install_id === args[0])) runtime = this;
    return startRuntime.apply(this, args);
  });
  t.mock.method(PluginSupervisor.prototype, "start", function(this: PluginSupervisor, ...args: Parameters<PluginSupervisor["start"]>) {
    if (args[0].some(entry => entry.definition.manifest.plugin_uuid === PACKAGE_PLUGIN_ID)) supervisor = this;
    return startSupervisor.apply(this, args);
  });
  return () => { assert.ok(runtime && supervisor, "the signed project package started under its production owners"); return { runtime, supervisor }; };
}

/**
 * `catalog`: the demo project is one the Home's project catalog holds, as every project of a real Home is, and the Host reads the catalog,
 * so what a partition enables and what the person switched off there (`partition_plugins`) is kept across a restart (batch 109-3, user
 * decision 2026-11-28). Without it the Home has no catalog at all and the Host is built with `membersWithoutCatalog`: every installation is
 * there and no switch-off is remembered, which is enough for a case that never switches one off.
 */
export async function installedPackageHost(options: { catalog?: boolean; team?: boolean } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "signed-package-host-")));
  const teamId = "shared";
  const team = options.team ? ensureStorageSpace(home, teamStorageSpace("https://auth.test", "work", teamId)) : undefined;
  let databasePath = join(home, "project.sqlite");
  if (options.catalog) {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try { databasePath = (await catalog.ensureDemoProject({ actor_id: LOCAL_PERSON_ACTOR_ID, user_confirmed: true })).project.database_path; } finally { catalog.close(); }
  }
  const open = () => {
    const opened = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, ...options.catalog ? {} : { membersWithoutCatalog: "every shipped plugin" as const } });
    if (options.catalog) opened.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    return opened;
  };
  let host = open();
  if (!options.catalog) seedDemoBoard(databasePath);
  const teamLease = team ? new AbortController() : undefined;
  const releaseTeam = team && teamLease && bindTeamCatalogAuthority(home, {
    assertCurrent() {
      teamLease.signal.throwIfAborted();
      assert.equal(readStorageSpace(home)?.spaceId, team.spaceId);
    },
    async readStatus() {
      return { teamId, role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
        limitBytes: 1_000_000, usedBytes: 0, planCode: null, creditBalance: null,
        abilities: { deleteProject: false, restoreProject: false, purgeProject: false, manageProjectPlugins: true } };
    },
  });
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const person = { ...caller, permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: "management" as const, conversation_ref: "s86:install", message_ref: "s86:confirm" } };
  const install = async (bundle: PluginPackageBundle) => {
    const client = host.actionClient(reference);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle }) as { preview_id: string };
    return client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: preview.preview_id, consent: true });
  };
  const rows = async () => (await host.actionClient(reference).invoke(person, { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version }, {}) as
    { plugins: ProjectPluginInstalledView[] }).plugins;
  const plugins = async () => (await rows()).filter(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  // Taking a plugin off is the project settings door's alone (S-94, BL-915): the fixture sends it through that door's real route, as the 插件 page does.
  let door: Promise<{ server: Server; origin: string }> | undefined;
  const settingsDoor = () => door ??= new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      handlePluginTrustHttp(request, response, new URL(request.url ?? "/", "http://127.0.0.1"), { localHost: host, projectRef: reference })
        .then(handled => { if (!handled) { response.statusCode = 404; response.end(); } }, error => { response.statusCode = 500; response.end(String(error)); });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
  /** The row's own `uninstall_target`, as the 插件 page sends it; a row without one (not from a signed package, or none at all) names one that matches nothing. */
  const targetOf = async (pluginId: string): Promise<PluginUninstallTarget> => {
    const rows = (await host.actionClient(reference).invoke(person, { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version }, {}) as
      { plugins: Array<{ plugin_id: string; install_id: string; uninstall_target?: PluginUninstallTarget }> }).plugins.filter(item => item.plugin_id === pluginId);
    return rows[0]?.uninstall_target ?? { install_id: rows[0]?.install_id ?? "none", installation_generation: "none", version: "0.0.0", manifest_digest: "none" };
  };
  /** The person switches a signed-package plugin off or on, or takes it off (BL-623). */
  const control = async (action: "disable" | "enable" | "uninstall", input: { plugin_id: string; keep_data?: boolean; target?: PluginUninstallTarget }) => {
    if (action === "enable") {
      const row = (await rows()).find(item => item.plugin_id === input.plugin_id);
      assert.ok(row);
      return host.actionClient(reference).invoke(person, pluginControlActions.enable, { plugin_id: input.plugin_id, expected_installation: projectInstallation(row) });
    }
    if (action !== "uninstall") return host.actionClient(reference).invoke(person, pluginControlActions[action], { plugin_id: input.plugin_id });
    const { origin } = await settingsDoor(), payload = JSON.stringify({ ...input, target: input.target ?? await targetOf(input.plugin_id) });
    // `node:http`, not `fetch`: a test may stand in for the global `fetch` (a model's answers), and this request is not one of those.
    const text = await new Promise<string>((resolve, reject) => {
      const sent = httpRequest(`${origin}/api/plugin-trust/installed/uninstall`, { method: "POST", headers: { "content-type": "application/json" } }, response => {
        const chunks: Buffer[] = []; response.on("data", chunk => chunks.push(chunk)); response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); response.on("error", reject);
      });
      sent.on("error", reject); sent.end(payload);
    });
    const body = JSON.parse(text) as { plugin_id: string; state: string } | { error: string; code: string };
    if ("code" in body) throw new ActionError(body.code, body.error);
    return body;
  };
  const operation = async (name: string) => {
    await host.inspectActions(caller, reference);
    const view = (await host.actionClient(reference).discover(caller)).find(item => item.capability_id === `fixture.${name}`);
    return view && { capability_id: view.capability_id, version: view.version, provider_id: view.provider_id };
  };
  const data = (installId: string) => host.withProject(reference, runtime => new SqlitePluginPrivateStorage(runtime.store.db).snapshotInstallationData(installId));
  return { home, reference, install, control, plugins, operation, data, ledger: new HomeConsentLedger(home), person,
    get host() { return host; }, get client() { return host.actionClient(reference); },
    async reopen() { await host.close(); host = open(); },
    service: () => new PluginInstallService({ ledger: new HomeConsentLedger(home), packages: new PluginPackageStore(home), installInProject: async () => undefined, installed: async () => [], control: async () => ({ state: "disabled" }) }),
    async close() {
      teamLease?.abort();
      releaseTeam?.();
      try { if (door) { const { server } = await door; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } await host.close(); }
      finally { await rm(home, { recursive: true, force: true }); }
    } };
}
