import { ActionError, readsWithout, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { capability, type CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_ATTENTION_WRITE_PERMISSION, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readInstalledManifest, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import {
  attentionChanged, reportAttentionOnce, type AttentionOwnerLibrary, type AttentionOwnerSource, type AttentionPartition,
} from "@molis-ai/molis-work-service-attention";
import { onEventAppended } from "@molis-ai/molis-work-storage";
import { homePermissionServiceNow, partitionPluginReachNow } from "./home-side.js";
import { assertOwnPartitionFile, partitionPluginScope } from "./partition-plugin-scope.js";
import { pluginInstallRecords, withInstallArchive } from "./plugin-install-records.js";

/**
 * Who keeps entries in a partition's Attention now, for `@molis-ai/molis-work-service-attention`: which plugins are installed and on, whether
 * the permission service lets them, and which file is theirs. The reading, the person's handling and its sync are that package's.
 */

/** An event any owner appends may change what waits on the person. */
onEventAppended(projectId => attentionChanged(projectId));

/** What finding the owners needs of the partition's main database: the installations beside the person's handling. */
export type AttentionMainDatabase = AttentionPartition["db"] & PluginRuntimeDatabase;

/** The partition as the Attention reader takes it, with its owners as they stand at this call. */
export function attentionIn(main: AttentionMainDatabase, home: string | undefined, projectId: string, caller?: Pick<ActionCallContext, "reads_without">): AttentionPartition {
  return { db: main, home, project_id: projectId, owners: attentionOwnersOf(main, home, projectId, caller) };
}

/** A stopped plugin's entries are still its own (they are read without starting it); one switched off, held or removed shows none. */
const HIDDEN_STATES: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["disabled", "quarantined", "uninstalled"]);

/**
 * The owners of a partition's Attention, in `owner_plugin_uuid` order. `home` is the Home the partition is in; a library that is no
 * Home's has none, since each owner keeps its entries in a library of that Home. A plugin the Home's catalog has switched off in this partition is
 * left out; one the catalog does not list (an installed package) counts where it is installed.
 */
function attentionOwnersOf(connection: PluginRuntimeDatabase, home: string | undefined, projectId: string, caller?: Pick<ActionCallContext, "reads_without">): AttentionOwnerSource[] {
  const reach = home === undefined ? undefined : partitionPluginReachNow(home, projectId);
  const permitted = home === undefined ? undefined : attentionPermitNow(home, projectId);
  const candidates = pluginInstallRecords(connection).list().filter(record => !HIDDEN_STATES.has(record.state) && reach?.(record.plugin_id) !== false);
  if (!candidates.length) return [];
  const owners = new Map<string, AttentionOwnerSource>();
  let archive: PluginRuntimeDatabase | null;
  try {
    archive = withInstallArchive(connection, db => {
      for (const record of candidates) {
        const manifest = trustedManifestOf(db, record);
        const declaration = manifest?.attention;
        if (!manifest || !declaration?.subjects.length || owners.has(manifest.plugin_uuid) || permitted?.(manifest.plugin_uuid) === false) continue;
        if (caller?.reads_without?.length && readsWithout(caller, { permissions: [], tells_of: declaration.tells_of })) continue;
        const library = libraryOf(home, projectId, manifest.plugin_uuid, record.install_id, manifest.databases);
        if (library) owners.set(manifest.plugin_uuid, { owner_plugin_uuid: manifest.plugin_uuid, declaration, library });
      }
      return db;
    });
  } catch {
    for (const record of candidates) reportAttentionOnce("owner_unreadable", record.plugin_id, undefined);
    return [];
  }
  if (!archive) return [];
  return [...owners.values()].sort((left, right) => compareCodeUnits(left.owner_plugin_uuid, right.owner_plugin_uuid));
}

function attentionPermitNow(home: string, projectId: string): ((owner: string) => boolean) | undefined {
  const service = homePermissionServiceNow(home);
  if (!service) return undefined;
  return owner => {
    const principal: CallPrincipal = { kind: "plugin", plugin_uuid: owner };
    try {
      const decision = service.check({
        scope: { kind: "partition", partitionId: projectId }, subject: { kind: "plugin", pluginUuid: owner },
        caller: { principal, project_id: projectId }, capability: capability.service(PLUGIN_ATTENTION_WRITE_PERMISSION), effect: "local_write",
      });
      return decision.verdict !== "deny" || decision.floorId !== "explicit_deny";
    } catch {
      reportAttentionOnce("owner_permission_unanswered", owner, undefined);
      return false;
    }
  };
}

function trustedManifestOf(archive: PluginRuntimeDatabase, record: PluginInstanceRecord) {
  try {
    return readInstalledManifest(archive, record);
  } catch {
    reportAttentionOnce("owner_unreadable", record.plugin_id, undefined);
    return null;
  }
}

function libraryOf(home: string | undefined, projectId: string, owner: string, installId: string,
  databases: { readonly partition?: unknown } | undefined): AttentionOwnerLibrary | null {
  if (databases?.partition === undefined || home === undefined) return null;
  try {
    const scope = partitionPluginScope(home, projectId, owner, installId);
    return { kind: "partition", path: assertOwnPartitionFile(home, projectId, scope.assertOwnPath(scope.libraryPath())) };
  } catch (error) {
    if (error instanceof ActionError) return { kind: "unavailable" };
    throw error;
  }
}
