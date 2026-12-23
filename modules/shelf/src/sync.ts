import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { createSyncDocument, setOwnProperty, type SyncDocumentOwner, type SyncDocumentStorage } from "@molis-ai/molis-work-plugin-sdk";
import { emptyShelfCatalog, readCurrentCatalog, shelfDocumentStorage, type CatalogFile, type StoredItem } from "./catalog-shape.js";
import { SHELF_PLUGIN_ID } from "./contract.js";
import { sha256 } from "./copy-tree.js";
import { shelfErrors } from "./errors.js";
import { createShelfFileCollector, verifyShelfFileCommit } from "./file-gc.js";
import {
  SHELF_PORTABLE_CHILD_FIELDS,
  SHELF_PORTABLE_ITEM_FIELDS,
  SHELF_PORTABLE_JOB_FIELDS,
  SHELF_PORTABLE_RUN_FIELDS,
  readShelfPortableFiles,
  shelfExtras,
  shelfSyncKey,
  stageShelfPortableFiles,
  validateShelfPortable,
  withShelfExtras,
  type ShelfPortableJob,
  type ShelfPortableRecord,
} from "./sync-data.js";

/** Relative to Shelf's own folder (its declared `owner_files`). */
export { SHELF_DOCUMENT_PATH } from "./surface/owner-files.js";
export interface ShelfSyncOptions { spaceId: string; storage: SyncDocumentStorage; authorize(): void }

function pickFields(value: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, Reflect.get(value, key)]));
}

/** This version's own fields of a stored item, or of a received one. */
function portableItem(item: StoredItem | ShelfPortableRecord): ShelfPortableRecord {
  const source = item.artifact_source, children = item.children.map(child => pickFields(child, SHELF_PORTABLE_CHILD_FIELDS));
  return {
    ...pickFields({ ...item, children }, [...SHELF_PORTABLE_ITEM_FIELDS, ...SHELF_PORTABLE_RUN_FIELDS]),
    ...(source ? { artifact_source: { project_id: source.project_id, reference: { version_uuid: source.reference.version_uuid }, producer_plugin_id: source.producer_plugin_id, content_hash: source.content_hash } } : {}),
  } as ShelfPortableRecord;
}

// Only the status travels. Failure arguments and provider details stay on the originating device.
const syncedFailure = { code: "shelf.job_failed", text_key: "shelf.panes.the-job-failed" };
const portableJob = (job: CatalogFile["jobs"][number] | ShelfPortableJob): ShelfPortableJob => pickFields(job, SHELF_PORTABLE_JOB_FIELDS) as ShelfPortableJob;
const token = (value: unknown): string => sha256(JSON.stringify(value));

/** Each material/result and terminal job has its own conflict key; device settings and live jobs never enter this projection. */
function shelfCatalogOwner(context: ShelfSyncOptions, assertIdle?: (catalog: CatalogFile, key: string) => void): Pick<SyncDocumentOwner<CatalogFile>, "spaceId" | "authorize" | "authorizeKey" | "observe" | "read" | "apply" | "canUpload"> {
  return {
    spaceId: context.spaceId,
    authorize: context.authorize,
    authorizeKey(_data, key) { context.authorize(); shelfSyncKey(key); },
    observe(data) {
      return new Map([
        ...data.items.filter(item => !item.sensitive && !item.reference_only).map(item => [JSON.stringify(["item", item.item_id]), token(portableItem(item))] as const),
        ...data.jobs.filter(job => job.status !== "running").map(job => [JSON.stringify(["job", job.job_id]), token(portableJob(job))] as const),
      ]);
    },
    read(data, key) {
      const { kind, id } = shelfSyncKey(key);
      const item = kind === "item" ? data.items.find(entry => entry.item_id === id && !entry.sensitive && !entry.reference_only) : undefined;
      const job = kind === "job" ? data.jobs.find(entry => entry.job_id === id && entry.status !== "running") : undefined;
      if (!item && !job) return null;
      const record = item ? portableItem(item) : undefined;
      const extras = Object.hasOwn(data.synced_extras, key) ? data.synced_extras[key] : undefined;
      return validateShelfPortable(withShelfExtras({
        format: 1,
        spaceId: context.spaceId,
        items: item && record ? [{ record, files: readShelfPortableFiles(context.storage.files!, item.relative_path, record) }] : [],
        jobs: job ? [portableJob(job)] : [],
      }, extras), context.spaceId, key);
    },
    canUpload(data, key) {
      try { assertIdle?.(data, key); return true; }
      catch (error) {
        if (error && typeof error === "object" && "details" in error && error.details && typeof error.details === "object" && "sync_waiting" in error.details && error.details.sync_waiting === true) return false;
        throw error;
      }
    },
    apply(data, key, input) {
      const { kind, id } = shelfSyncKey(key), value = input === null ? null : validateShelfPortable(input, context.spaceId, key);
      context.authorize();
      assertIdle?.(data, key);
      if (kind === "item") {
        const incoming = value?.items[0], old = data.items.find(row => row.item_id === id);
        if (incoming) {
          const relative = stageShelfPortableFiles(context.storage.files!, incoming, context.authorize);
          const { artifact_source: source, ...record } = portableItem(incoming.record);
          const localSource = old?.artifact_source;
          const sensitive = isCredentialPath(record.name)
            || record.children.some(child => isCredentialPath(child.relative) || isCredentialPath(`${record.name}/${child.relative}`))
            || incoming.files.some(file => isCredentialPath(file.relative));
          const item: StoredItem = {
            ...record,
            ...(sensitive ? { sensitive: true, preview_text: null } : {}),
            relative_path: relative,
            failure_reason: record.status === "failed" ? syncedFailure : null,
            ...(old?.retained_paths ? { retained_paths: old.retained_paths } : {}),
            origin_realpath: old?.origin_hash === incoming.record.origin_hash ? old.origin_realpath : null,
            ...(source ? { artifact_source: { ...source, project_path: localSource?.project_id === source.project_id ? localSource.project_path : "" } } : {}),
          };
          data.items = data.items.filter(row => row.item_id !== id);
          data.items.unshift(item);
        } else {
          data.items = data.items.filter(row => row.item_id !== id);
        }
      } else {
        const incoming = value?.jobs[0];
        data.jobs = data.jobs.filter(row => row.job_id !== id);
        if (incoming) data.jobs.unshift({ ...portableJob(incoming), runtime: "", isolation: "", error: incoming.status === "failed" ? syncedFailure : null });
      }
      const extras = value ? shelfExtras(value) : undefined;
      if (extras) setOwnProperty(data.synced_extras, key, extras);
      else delete data.synced_extras[key];
      context.authorize();
      data.seeded_sample = true;
    },
  };
}

/** Independent Home copies retain provenance, never project ownership. Cursor access preserves the account/format fence. */
export function shelfHomeReplica(replica: SyncReplicaAdapter, collect?: () => number): SyncReplicaAdapter {
  return {
    ...replica,
    ...(collect ? { maintain() { replica.cursor(); collect(); replica.cursor(); } } : {}),
    hasProjectChanges(_projectId) { replica.cursor(); return false; },
    locate(key) { replica.cursor(); const { id } = shelfSyncKey(key); return objectLinkAt("", { surface: SHELF_PLUGIN_ID, id }); },
  };
}

/** Business data and replication metadata are committed by the same atomic document CAS. */
export function createShelfCatalog(sync: ShelfSyncOptions, root: string, assertIdle?: (catalog: CatalogFile, key: string) => void) {
  const files = sync.storage.files;
  if (!files) throw shelfErrors.sync_unavailable("Shelf sync file service unavailable", { key: "common.error.unavailable" });
  const document = createSyncDocument({
    ...shelfCatalogOwner(sync, assertIdle),
    storage: shelfDocumentStorage(sync.storage, readCurrentCatalog, (next, previous) => verifyShelfFileCommit(files, next, previous)),
    initial: emptyShelfCatalog,
    validate: readCurrentCatalog,
  });
  return { read: document.read, update: document.update, replica: document.replica, collect: createShelfFileCollector(files, sync.storage, document.read, sync.authorize, root) };
}
