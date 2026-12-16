import { declaredSyncBinding, servesSyncCollection } from './declared-plugin-sync.js';
import type { PartitionLibrary } from '@molis-ai/molis-work-storage';
import { syncOwnerConnection } from './sync-owner-connections.js';
import { passiveSyncLibraryRevision } from './plugin-sync-library.js';
import { passiveSyncRevisions } from './sync-status-revision.js';
import { pluginSyncAuthority } from './plugin-sync-authority.js';
import { createSyncConflictIndex } from '@molis-ai/molis-work-plugin-sdk';
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginSyncBinding, PluginSyncCollection } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { type RuntimeSyncCollection } from "@molis-ai/molis-work-module-sync-replication";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import type { PartitionPluginHost } from "./partition-plugin-host.js";
import { openPartitionPluginDatabase } from "./plugin-home-database-client.js";
import { pluginDueFor } from "./plugin-partition-services.js";
import { pluginOwnerFilesFor } from "./plugin-sandbox-owner-files.js";
import { fixedVersionsCollection, keepsFixedVersions } from "./plugin-sync-database.js";
import { fixedVersionsBinding } from "./plugin-sync-fixed-versions.js";

type PassiveOwner = NonNullable<ReturnType<PartitionPluginHost["syncOwner"]>>;
type VersionOwner = Pick<PassiveOwner, "installId" | "record"> & { manifest: PassiveOwner["definition"]["manifest"] };

/** The same collection handler as a live partition, opened only around one authorized operation. Discovery opens no business library. */
export function passivePartitionSync(
  home: string,
  spaceId: string,
  projectId: string,
  owner: PassiveOwner | VersionOwner,
  collection: PluginSyncCollection,
  authorize: () => void,
  isMember: () => boolean,
  switchedOff: (permission: string) => boolean,
): RuntimeSyncCollection | null {
  const { installId } = owner;
  const manifest = "definition" in owner ? owner.definition.manifest : owner.manifest;
  const installed = owner.record();
  if (!installed || !manifest.databases?.partition) return null;
  if ("definition" in owner) {
    if (!servesSyncCollection(collection, "passive")) return null;
  } else if (collection !== fixedVersionsCollection || !keepsFixedVersions(manifest)) return null;
  const digest = pluginManifestDigest(manifest);
  const allowed = (permission: string) => {
    authorize();
    const current = owner.record();
    if (
      !isMember() ||
      !current ||
      !["installed", "running", "stopped"].includes(current.state) ||
      current.installation_generation !== installed.installation_generation ||
      current.manifest_digest !== digest || current.package_digest !== installed.package_digest ||
      current.plugin_id !== manifest.plugin_uuid || current.install_id !== installId ||
      // What it declares, unless the person turned it off for it (the permission service; its membership above is its enablement).
      !current.grants.includes(permission) || !manifest.permissions.some(declared => declared.permission === permission) ||
      switchedOff(permission)
    )
      throw new ActionError("actions.forbidden", "Sync installation or grant changed", { text_key: "workbench.sync-error.registration-changed" });
  };
  const check = () => allowed("storage:private");
  const available = () => {
    try {
      check();
      return true;
    } catch {
      return false;
    }
  };
  if (!available()) return null;
  const scope = partitionPluginScope(home, projectId, manifest.plugin_uuid, installId);
  const instance = { install_id: installId, installation_generation: installed.installation_generation, requireGrant: allowed };
  const borrow = syncOwnerConnection<PartitionLibrary>();
  let observe: ReturnType<typeof passiveSyncRevisions.get>;
  function bind(library: ReturnType<typeof openPartitionPluginDatabase>) {
    if (!("definition" in owner)) {
      if (!library.fixedVersions) throw new ActionError("actions.forbidden", "Store cannot sync fixed versions", { text_key: "common.error.forbidden" });
      return fixedVersionsBinding(home, scope, manifest, library.fixedVersions.writer, allowed);
    }
    const { definition } = owner;
    const ownerFiles = pluginOwnerFilesFor(
      { partitionScope: scope, home: { directory: home }, project_id: projectId },
      definition,
      instance,
      check,
    );
    return declaredSyncBinding(manifest, collection, {
      project_id: projectId, sync: { spaceId, assertActive: check },
      services: { ownerFiles: ownerFiles?.client, database: library.client, due: pluginDueFor(home, scope, manifest, instance, check) },
    }, library.sync, "passive", definition.syncProjection);
  }
  function use<T>(run: (binding: PluginSyncBinding) => T): T {
    check();
    const library = openPartitionPluginDatabase(scope, home, manifest, allowed, instance, (path, open) => borrow(path, open, path));
    let pending = false;
    try {
      const binding = bind(library);
      if (!binding) throw new ActionError("actions.plugin_unavailable", "Plugin does not provide this sync collection", { text_key: "common.error.unavailable" });
      observe = passiveSyncRevisions.get(binding.replica) ?? passiveSyncLibraryRevision(library.sync, collection.id);
      const result = run(binding);
      if (result instanceof Promise) {
        pending = true;
        return result
          .then((value) => {
            check();
            return value;
          })
          .finally(() => library.close()) as T;
      }
      check();
      return result;
    } finally {
      if (!pending) library.close();
    }
  }
  const statusRevision = () => {
    check();
    scope.assertOwnPath(scope.libraryPath());
    return observe?.(allowed) ?? null;
  };
  const visible = () => use(binding => binding.replica.conflicts());
  const identity = { plugin_uuid: manifest.plugin_uuid, collection_id: collection.id };
  const window = createSyncConflictIndex(() => {
    const permission = pluginSyncAuthority(home, identity).permissionRevision?.();
    const token = statusRevision();
    return permission == null || token === null ? null : JSON.stringify([permission, token]);
  });
  return {
    plugin_uuid: manifest.plugin_uuid,
    collection: collection === fixedVersionsCollection ? { ...collection, title: `${manifest.name} · ${collection.title}` } : collection,
    dependencies: (manifest.sync?.collections ?? []).filter((row) => collection.requires.includes(row.id)),
    available,
    replica: {
      statusRevision,
      conflictWindow(query) {
        if (!observe) return use(({ replica }) => replica.conflictWindow?.(query) ?? createSyncConflictIndex(() => null)(query, () => replica.conflicts()));
        return window(query, visible);
      },
      authorizeKey: (key, value) =>
        use(({ replica }) => {
          if (!replica.authorizeKey) throw new ActionError("actions.forbidden", "Sync collection lacks identity grant", { text_key: "common.error.forbidden" });
          replica.authorizeKey(key, value);
        }),
      next: (options) => use(({ replica }) => replica.next(options)),
      acknowledge: (key, id, revision) => use(({ replica }) => replica.acknowledge(key, id, revision)),
      receive: (event, options) => use(({ replica }) => replica.receive(event, options)),
      cursor: () => use(({ replica }) => replica.cursor()),
      counts: () => use(({ replica }) => replica.counts()),
      conflicts: visible,
      resolve: (key, choice, revision, state) => use(({ replica }) => replica.resolve(key, choice, revision, state)),
      locate: (key) => use((binding) => binding.locate?.(key) ?? null),
      hasProjectChanges: (id) => use(({ replica }) => {
        if (!replica.hasProjectChanges) throw new ActionError("actions.plugin_unavailable", "Missing project change check", { text_key: "workbench.sync-error.project-check-unsupported" });
        return replica.hasProjectChanges(id);
      }),
      retryWaiting: () => use(({ replica }) => replica.retryWaiting?.()),
      inspectConflict: (key) => use(({ replica }) => replica.inspectConflict?.(key) ?? null),
      recoveries: () => use(({ replica }) => replica.recoveries?.() ?? []),
      inspectRecovery: (id) => use(({ replica }) => replica.inspectRecovery?.(id) ?? null),
      restoreRecovery: (id, choice, revision) => use(({ replica }) => {
        if (!replica.restoreRecovery) throw new ActionError("actions.plugin_unavailable", "Sync collection cannot restore records", { text_key: "common.error.unavailable" });
        return replica.restoreRecovery(id, choice, revision);
      }),
    },
    content: {
      prepare: (key, value) =>
        use(async (binding) => {
          await binding.content?.prepare?.(key, value);
        }),
      encode: (key, value) => use((binding) => binding.content?.encode(key, value) ?? { value, blobs: [] }),
      encodeAsync: (key, value) => use(async ({content}) =>
        content?.encodeAsync?.(key, value) ?? content?.encode(key, value) ?? {value, blobs: []}),
      decode: (key, value, read) =>
        use(async (binding) =>
          binding.content
            ? binding.content.decode(key, value, async (ref) => {
                check();
                const bytes = await read(ref);
                check();
                return bytes;
              })
            : value,
        ),
    },
  };
}
