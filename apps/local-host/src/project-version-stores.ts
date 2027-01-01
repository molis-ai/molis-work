import { isLibraryKeptVersion, normalizeArtifactMetadata, projectVersionStores } from "@molis-ai/molis-work-module-artifacts";
import type { ArtifactVersionResult, ArtifactsApplicationApi, ProcessItemsApplicationApi, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, actionDotPathValue, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectTypeDeclared } from "./version-bodies.js";
import { refreshMissedKeptVersion } from "./publishing-record.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";

/** A project library's two version stores. */
export interface ProjectVersionStores {
  readonly artifacts: ArtifactsApplicationApi;
  /** Exchange data plugins record for each other, kept out of the 成果库 (specs/artifact-positioning A2). */
  readonly processItems: ProcessItemsApplicationApi;
}

/**
 * One version a work-assets bundle brings, as the bundle recorded it, with its body kept by the 成果库 in the project it is restored into: a
 * reference to that body (`libraryBodyUuid`), or the `unavailable://` placeholder for a body the bundle did not bring.
 */
export type RestoredArtifactVersion = Omit<RegisterArtifactVersionInput, "project_id" | "actor_id"> & {
  version_uuid: string; owner_actor_id: string; availability: "available" | "unavailable"; lifecycle_state: "active" | "archived";
  unavailable_reason?: string;
};

/** A local restore's identity belongs to the Host, never to the incoming bundle. */
export const WORK_ASSET_RESTORE_ACTOR_ID = "continuity:local-restore";

/**
 * A bundle carries history, not permission to share: a version that names any scope but its owner's own is refused. Check before creating
 * the bundle's destination as well as before writing.
 */
export function assertRestorableArtifactVersions(assets: readonly Pick<RestoredArtifactVersion, "scope">[]): void {
  if (assets.some(asset => (asset.scope ?? "personal") !== "personal")) throw new ActionError("actions.forbidden", "Restore cannot grant team sharing", { text_key: "workbench.project.error.restore-sharing" });
}

/**
 * Asked before a restore puts any body into the Home's asset store, and again as it writes: the bundle grants no team sharing, every version's body
 * is the 成果库's own in this project (never a producer's), and the project holds nothing the bundle does not bring.
 */
export function assertRestorableInto(store: LocalProjectDatabase, projectId: string, assets: readonly RestoredArtifactVersion[]): void {
  assertRestorableArtifactVersions(assets);
  assertKeptByLibrary(projectId, assets);
  assertOnlyBrought(restoreStores(store), projectId, assets);
}

/**
 * Puts the versions of a work-assets bundle into the project rebuilt from it (S-81's one exception): each is registered with the producer, type
 * and digest the bundle recorded (none rewritten), its body kept by the 成果库 in this project, never in the producer's own store; a producer the
 * project has not installed is taken, the restore warns that its plugin is missing. Only `apps/local-host/src/work-assets.ts` calls it, and only
 * a project that holds nothing but what the bundle brings accepts it: a project with any other version refuses, so the entry is no way to write
 * into a live library. The versions stay out of every write path of the producer until it is installed here (the ordinary stores refuse it).
 * Never a store handed out, never an action, nothing in the SDK or contracts.
 */
export function restoreArtifactVersions(store: LocalProjectDatabase, projectId: string, assets: readonly RestoredArtifactVersion[]): ArtifactVersionResult[] {
  assertRestorableArtifactVersions(assets);
  assertKeptByLibrary(projectId, assets);
  const artifacts = restoreStores(store);
  return store.immediate(() => {
    assertOnlyBrought(artifacts, projectId, assets);
    return assets.map(asset => {
      const { owner_actor_id, availability, lifecycle_state, unavailable_reason, ...record } = asset;
      const result = artifacts.commands.registerVersion({ ...record, project_id: projectId, actor_id: WORK_ASSET_RESTORE_ACTOR_ID,
        metadata: { ...normalizeArtifactMetadata(record.metadata), restore_source_owner_actor_id: owner_actor_id } });
      const version = { version_uuid: result.artifact.version_uuid };
      let current = result.artifact;
      if (availability === "unavailable" || record.content.available === false) {
        current = artifacts.commands.markUnavailable({
          project_id: projectId, actor_id: WORK_ASSET_RESTORE_ACTOR_ID, ...version,
          reason: unavailable_reason?.trim() || "unavailable",
        }).artifact;
      }
      if (lifecycle_state === "archived") {
        current = artifacts.commands.archiveVersion({ project_id: projectId, actor_id: WORK_ASSET_RESTORE_ACTOR_ID, ...version }).artifact;
      }
      return { ...result, artifact: current };
    });
  });
}

/** The restore's own pair of version stores on this library: its `declared` check is the one that takes an uninstalled producer. */
function restoreStores(store: LocalProjectDatabase): ArtifactsApplicationApi {
  const journal = { now: () => new Date().toISOString(), appendEvent: store.appendEvent.bind(store), eventCursor: store.eventCursor.bind(store), declared: projectTypeDeclared(store.db, true) };
  return projectVersionStores({ db: store.db, homeOwner: LOCAL_PERSON_ACTOR_ID, ...journal }).artifacts;
}

/** A restored version's body is the 成果库's own in this project, or the placeholder of one the bundle did not bring; never a producer's or inline. */
function assertKeptByLibrary(projectId: string, assets: readonly RestoredArtifactVersion[]): void {
  for (const { content, version_uuid } of assets) {
    const kept = content.kind === "reference" && (content.available === false ? content.content_ref.startsWith("unavailable://")
      : isLibraryKeptVersion({ project_id: projectId, version_uuid, content_kind: content.kind, content_ref: content.content_ref }));
    if (!kept) throw new ActionError("actions.input_invalid", "A restored version's body is kept by the artifact library", { text_key: "workbench.work-assets.error.invalid" });
  }
}

/** A project rebuilt from a bundle holds nothing but what the bundle brings. */
function assertOnlyBrought(artifacts: ArtifactsApplicationApi, projectId: string, assets: readonly RestoredArtifactVersion[]): void {
  const brought = new Set(assets.map(asset => `${asset.artifact_id}@${asset.version}`));
  for (const held of artifacts.query.listArtifacts(projectId)) for (const version of artifacts.query.listArtifactVersions(projectId, held.artifact_id)) {
    if (!brought.has(`${version.artifact_id}@${version.version}`)) throw new ActionError("actions.input_invalid", "Project has versions outside the restore package", { text_key: "workbench.project.error.restore-versions" });
  }
}

/**
 * Which version of the 成果库 was added or archived here, as its journal says it. One that cannot be read while the plugin that keeps it is off, and one
 * synced or restored, is not told.
 */
export interface ArtifactVersionChange { readonly version_uuid: string; readonly made: boolean; readonly state: "available" | "archived" }
const VERSION_STATES: Readonly<Record<string, ArtifactVersionChange["state"]>> = { "artifact.published": "available", "artifact.version_registered": "available", "artifact.archived": "archived" };

/**
 * The 成果库 and the process items of one open project library. The project's runtime opens them once, and the Host's actions, the
 * plugin platform and the installed plugins all write through that pair, taken from the runtime (D3); a caller that opens a library
 * of its own for a read opens a pair with it. Each refuses an undeclared type of a producer the Host holds a Manifest for, and any write by a plugin that is no longer in effect (A7, S-69.1, S-70.4).
 * `home`: where the owners that keep their own versions are asked when one is not found by its UUID.
 */
export function openProjectVersionStores(store: LocalProjectDatabase, clock: () => Date = () => new Date(), artifactChanged?: (projectId: string, change?: ArtifactVersionChange) => void, home?: string): ProjectVersionStores {
  const appendEvent: typeof store.appendEvent = event => {
    const cursor = store.appendEvent(event);
    // Publication, archive and availability share this journal. Refresh after the synchronous transaction unwinds.
    if (artifactChanged && event.objectType === "artifact") queueMicrotask(() => {
      const state = VERSION_STATES[event.type], version_uuid = String(actionDotPathValue(event.payload, "version_uuid"));
      // A write that was taken back at its commit added nothing, and a library closed meanwhile tells nothing more.
      const stands = () => { try { const version = artifacts.query.peekArtifactVersion?.(event.projectId, { version_uuid }); return version !== undefined && version !== null && (version.lifecycle_state === "archived") === (state === "archived"); } catch { return false; } };
      artifactChanged(event.projectId, ...(state && stands() ? [{ version_uuid, made: state === "available", state }] : []));
    });
    return cursor;
  };
  const journal = { now: () => clock().toISOString(), appendEvent, eventCursor: store.eventCursor.bind(store), declared: projectTypeDeclared(store.db) };
  const { artifacts, processItems } = projectVersionStores({ db: store.db, homeOwner: LOCAL_PERSON_ACTOR_ID, ...journal,
    ...(home ? { versionMissed: (projectId: string, miss: { listed: boolean; inTransaction: boolean }): boolean => refreshMissedKeptVersion(home, projectId, artifacts.commands, miss) } : {}) });
  return { artifacts: { query: artifacts.query, commands: artifacts.commands }, processItems: { query: processItems.query, commands: processItems.commands } };
}
