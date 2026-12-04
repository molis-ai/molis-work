import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginOwnerFilesClient, PluginOwnerFilesDeclaration, PluginOwnerFilesWriter, PluginStartContext, PluginUpgradeContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { homeStoreRegistry } from "@molis-ai/molis-work-storage";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { createPluginPlatform, DEMO_PROJECT_ID, homeStores, LocalProjectDatabase, seedDemoBoard, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginActions } from "./plugin-actions.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { grantPartitionFixture, person } from "./home-runtime.js";
import { testPluginUuid } from "./plugin-uuids.js";

/** Business callbacks run only behind the real Runtime action registration and original gateway caller. */
export function ownerFilesProbe(name = "ownerprobe", scope: "home" | "project" = "home", version = "1.0.0") {
  const id = testPluginUuid(`com.example.${name}`), read = `${name}:read`, write = `${name}:write`;
  const permissions = ["storage:private", read, write], contexts: PluginStartContext[] = [], preflight: PluginUpgradeContext[] = [];
  const owner_files: PluginOwnerFilesDeclaration = { store_name: name, entries: [{ name: "catalog.json", kind: "file" }, { name: "documents", kind: "directory" }], read_permission: read, write_permission: write };
  const action = (suffix: string, operation: "query" | "command", required: string[]): ActionDefinition<Record<string, never>, unknown> => ({
    capability_id: `${name}.${suffix}`, version: 1, operation,
    action: { title: suffix, description: "Exercise the owner's files through the real action scope", kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope,
      audiences: ["user"], permissions: required, subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" } },
  });
  const readAction = action("read", "query", [read]), writeAction = action("write", "command", [write]);
  const queryWrite = action("query_write", "query", [write]), undeclared = action("undeclared", "command", [read]);
  const behavior: {
    read(client: PluginOwnerFilesClient, caller: ActionExecutionContext): unknown;
    write(client: PluginOwnerFilesClient, caller: ActionExecutionContext): unknown;
    start(context: PluginStartContext): void | Promise<void>;
    stop(context: PluginStartContext): void | Promise<void>;
  } = { read: client => client.list("documents"), write: client => client.write(writer => writer.mkdir("documents")), start: () => {}, stop: () => {} };
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, version, name, kind: "app",
    publisher: { publisher_id: "example", signature: `owner-files-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: permissions.map(permission => ({ permission, reason: "Own files" })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [readAction, writeAction, queryWrite, undeclared], owner_files,
    upgrade_compatibility: { compatible_from_versions: ["1.0.0"], migratable_from_versions: [] } },
    async start(context) {
      contexts.push(context); await behavior.start(context);
      const client = () => context.services?.ownerFiles ?? assert.fail("no owner files service");
      return { kind: "app", views: [], actions: [
        { ...readAction, handle: caller => behavior.read(client(), caller) },
        ...[writeAction, queryWrite, undeclared].map(entry => ({ ...entry, handle: (caller: ActionExecutionContext) => behavior.write(client(), caller) })),
      ] };
    }, stop: context => behavior.stop(context), validateUpgrade: ({ context }) => { preflight.push(context); },
  };
  return { id, definition, owner_files, permissions, read, write, contexts, preflight, behavior, readAction, writeAction, queryWrite, undeclared,
    entry: () => ({ definition }),
    /** Runs the probe as a sandboxed package; one installed in the Home declares the Home scope, as every sandboxed Home package must. */
    sandboxed() {
      definition.execution = "sandbox";
      if (scope === "home") definition.manifest = { ...definition.manifest, runtime: { scope: "home" } };
    },
    /** The same definition with no files in its Manifest: what a plugin that asks for none is. */
    withoutFiles: (): PluginDefinition => ({ ...definition, manifest: (({ owner_files: _, ...rest }) => rest)(definition.manifest) }),
    client: (): PluginOwnerFilesClient => contexts.at(-1)?.services?.ownerFiles ?? assert.fail("no owner files service"),
    caller: (projectId: string | null = null): ActionCallContext => person(permissions, projectId) };
}

/**
 * The probe granted everything it declares in one project's partition, where a fixture plugin runs since batch 109-3. Its files need a
 * per-partition plugin (`partitionOwnerFilesProbe` in partition-plugin-fixture-b.ts).
 */
export function grantOwnerFiles(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, probe: ReturnType<typeof ownerFilesProbe>) {
  return grantPartitionFixture(host, space, probe.id, probe.permissions);
}

/** The probe's read and write actions, called as the person in `space`. */
export function ownerFileActions(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, probe: ReturnType<typeof ownerFilesProbe>) {
  const action = host.actionClient(space.reference);
  return {
    read(run: (client: PluginOwnerFilesClient) => unknown) {
      probe.behavior.read = run;
      return action.invoke(probe.caller(space.project_id), probe.readAction, {});
    },
    write(run: (writer: PluginOwnerFilesWriter) => unknown) {
      probe.behavior.write = client => client.write(run);
      return action.invoke(probe.caller(space.project_id), probe.writeAction, {});
    },
  };
}

/**
 * The actual project platform, with an explicit Home owner registry; no Host fixture registration shortcut. `file` and `projectId` open an
 * existing project (a catalog project of the Home) instead of seeding a demo board.
 */
export function ownerFilesProject(home: string, probe: ReturnType<typeof ownerFilesProbe>, options: { withoutHome?: boolean; file?: string; projectId?: string; withoutPrivateCleanup?: boolean } = {}) {
  const projectId = options.projectId ?? DEMO_PROJECT_ID;
  const file = options.file ?? join(mkdtempSync(join(home, "project-")), "project.db");
  if (!options.file) seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, projectId);
  const privateStorage = new SqlitePluginPrivateStorage(store.db);
  const stores = homeStoreRegistry([...homeStores().stores, { path: probe.owner_files.store_name, owner: probe.id }]);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
  const platform = createPluginPlatform({ actions, project_id: projectId, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports),
    ui: new UiHost(), privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest),
    ...(options.withoutPrivateCleanup ? {} : { deleteInstallationData: (installId: string) => privateStorage.deleteInstallationData(installId) }),
    home: options.withoutHome ? null : { directory: home, completeText: () => null, stores } });
  return { platform, store, privateStorage, file, client: actions.client, projectId,
    async close() {
      try { await platform.closeCoordination(); for (const instance of platform.runtime.list()) if (instance.state === "running") await platform.runtime.stop(instance.install_id); }
      finally { store.close(); }
    } };
}
