import { normalizeArtifactMetadata, projectVersionStores } from "@molis-ai/molis-work-module-artifacts";
import type { ArtifactVersionResult, ArtifactsApplicationApi, ProcessItemsApplicationApi, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectTypeDeclared } from "./declared-types.js";
import { refreshMissedKeptVersion } from "./kept-version-index.js";
import type { LocalProjectDatabase } from "./project-database.js";

/** A project library's two version stores. */
export interface ProjectVersionStores {
  readonly artifacts: ArtifactsApplicationApi;
  /** Exchange data plugins record for each other, kept out of the 成果库 (specs/artifact-positioning A2). */
  readonly processItems: ProcessItemsApplicationApi;
}

/** One version a work-assets bundle brings, as the bundle recorded it. */
export type RestoredArtifactVersion = Omit<RegisterArtifactVersionInput, "project_id" | "actor_id" | "team_share_authorized"> & {
  owner_actor_id: string; availability: "available" | "unavailable"; lifecycle_state: "active" | "archived";
};

/** A local restore's identity belongs to the Host, never to the incoming bundle. */
export const WORK_ASSET_RESTORE_ACTOR_ID = "continuity:local-restore";

/** A bundle carries history, not permission to publish into a team. Check before creating its destination as well as before writing. */
export function assertRestorableArtifactVersions(assets: readonly RestoredArtifactVersion[]): void {
  if (assets.some(asset => asset.scope === "team_project")) throw new ActionError("actions.forbidden", "Restore cannot grant team sharing", { text_key: "workbench.project.error.restore-sharing" });
}

/**
 * Puts the versions of a work-assets bundle into the project rebuilt from it (S-81's one exception): each is registered as the bundle
 * recorded it (producer, type, content, none rewritten), and a producer the project has not installed is taken, the restore warns
 * that its plugin is missing. Only `apps/local-host/src/work-assets.ts` calls it, and only a project that holds nothing but what the bundle
 * brings accepts it: a project with any other version refuses, so the entry is no way to write into a live library. The versions stay
 * out of every write path of the producer until it is installed here (the ordinary stores refuse it). Never a store handed out, never
 * an action, nothing in the SDK or contracts.
 */
export function restoreArtifactVersions(store: LocalProjectDatabase, projectId: string, assets: readonly RestoredArtifactVersion[]): ArtifactVersionResult[] {
  assertRestorableArtifactVersions(assets);
  const journal = { now: () => new Date().toISOString(), appendEvent: store.appendEvent.bind(store), eventCursor: store.eventCursor.bind(store), declared: projectTypeDeclared(store.db, true) };
  const { artifacts } = projectVersionStores({ db: store.db, homeOwner: LOCAL_PERSON_ACTOR_ID, ...journal });
  const brought = new Set(assets.map(asset => `${asset.artifact_id}@${asset.version}`));
  return store.immediate(() => {
    for (const held of artifacts.query.listArtifacts(projectId)) for (const version of artifacts.query.listArtifactVersions(projectId, held.artifact_id)) {
      if (!brought.has(`${version.artifact_id}@${version.version}`)) throw new ActionError("actions.input_invalid", "Project has versions outside the restore package", { text_key: "workbench.project.error.restore-versions" });
    }
    return assets.map(asset => {
      const { owner_actor_id, availability, lifecycle_state, ...record } = asset;
      const result = artifacts.commands.registerVersion({ ...record, project_id: projectId, actor_id: WORK_ASSET_RESTORE_ACTOR_ID, team_share_authorized: false,
        metadata: { ...normalizeArtifactMetadata(record.metadata), restore_source_owner_actor_id: owner_actor_id } });
      const version = { version_uuid: result.artifact.version_uuid };
      if (availability === "unavailable") artifacts.commands.markUnavailable({ project_id: projectId, actor_id: WORK_ASSET_RESTORE_ACTOR_ID, ...version, reason: "原成果不可用，需要重新连接来源" });
      if (lifecycle_state === "archived") artifacts.commands.archiveVersion({ project_id: projectId, actor_id: WORK_ASSET_RESTORE_ACTOR_ID, ...version });
      return result;
    });
  });
}

/**
 * The 成果库 and the process items of one open project library. The project's runtime opens them once, and the Host's actions, the
 * plugin platform and the installed plugins all write through that pair, taken from the runtime (D3); a caller that opens a library
 * of its own for a read opens a pair with it. Each refuses an undeclared type of a producer the Host holds a Manifest for, and any write by a plugin that is no longer in effect (A7, S-69.1, S-70.4).
 * `home`: where the owners that keep their own versions are asked when one is not found by its UUID.
 */
export function openProjectVersionStores(store: LocalProjectDatabase, clock: () => Date = () => new Date(), artifactChanged?: (projectId: string) => void, home?: string): ProjectVersionStores {
  const appendEvent: typeof store.appendEvent = event => {
    const cursor = store.appendEvent(event);
    // Publication, archive and availability share this journal. Refresh after the synchronous transaction unwinds.
    if (artifactChanged && event.objectType === "artifact") queueMicrotask(() => artifactChanged(event.projectId));
    return cursor;
  };
  const journal = { now: () => clock().toISOString(), appendEvent, eventCursor: store.eventCursor.bind(store), declared: projectTypeDeclared(store.db) };
  const { artifacts, processItems } = projectVersionStores({ db: store.db, homeOwner: LOCAL_PERSON_ACTOR_ID, ...journal,
    ...(home ? { versionMissed: (projectId: string, miss: { listed: boolean; inTransaction: boolean }): boolean => refreshMissedKeptVersion(home, projectId, artifacts.commands, miss) } : {}) });
  return { artifacts: { query: artifacts.query, commands: artifacts.commands }, processItems: { query: processItems.query, commands: processItems.commands } };
}
