import type { ShelfClipboardOptions } from "./action-schema.js";
import { createShelfCatalog, type ShelfSyncOptions } from './sync-catalog.js';
import { shelfHomeReplica } from './sync-owner.js';
import { shelfSyncKey } from './sync-shape.js';
import { isShelfFailure, shelfErrors } from './errors.js';
import type { CatalogFile } from './catalog.js';
import type { PluginOwnerFilesClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  ShelfWebsiteReceipt,
  ShelfAdmitFolderInput,
  ShelfAdmitInput,
  ShelfClipboardRecord,
  ShelfDeviceSettings,
  ShelfExecutionControl,
  ShelfAiPorts,
  ShelfAiStatus,
  ShelfItemRecord,
  ShelfJobOutcome,
  ShelfJobRecord,
  ShelfMaterialPorts,
  ShelfRecipeAvailability,
  ShelfRunJobInput,
  ShelfSnapshot,
} from "./contract.js";
import { ShelfAdmissions } from "./admissions.js";
import { ShelfCatalogAccess, sha256, publicItem, type StoredItem } from "./catalog.js";
import type { ShelfGarbageCollectionResult } from "./file-gc.js";
import { CLIPBOARD_LIMIT, ShelfClipboard } from "./clipboard-store.js";
import { ShelfCopies } from "./copies.js";
import { isStaleJob } from "./job-registry.js";
import { noAi } from "./job-steps.js";
import { ShelfJobs } from "./jobs.js";
import { SHELF_BUTTONS } from "./buttons.js";
import { ShelfDevicePreferences, shelfPreferenceSnapshot } from "./device-preferences.js";
import { defaultShelfDeviceSettings, normalizeShelfSettings } from "./settings.js";

export { SHELF_FOLDER_MAX_BYTES } from "./admissions.js";
export { CLIPBOARD_LIMIT } from "./clipboard-store.js";
export { isEditableShelfItem } from "./item-names.js";
import { initializeShelfFiles } from "./shelve.js";
export { initializeShelfFiles };

function recipeTable(ai: ShelfAiStatus): readonly ShelfRecipeAvailability[] {
  return SHELF_BUTTONS.map(({ skill: _skill, instructions: _instructions, ...button }) => ({
    ...button,
    available: !button.requires_agent || ai.available,
    reason: button.requires_agent && !ai.available ? ai.reason : null,
  }));
}

/**
 * The shelf as the Host and the pages see it. Each kind of work lives in its own collaborator over the same catalog: what comes in
 * (`ShelfAdmissions`), what happens to a copy (`ShelfCopies`), runs (`ShelfJobs`) and the clipboard history (`ShelfClipboard`).
 * This class keeps the settings and the snapshot, and forwards the rest.
 */
export class ShelfService {
  private readonly access: ShelfCatalogAccess;
  readonly preferences: ShelfDevicePreferences;
  private readonly admissions: ShelfAdmissions;
  private readonly copies: ShelfCopies;
  private readonly jobs: ShelfJobs;
  private readonly clipboard: ShelfClipboard;

  /**
   * Shelf's own data is read and written only through `files`; `root` is the real folder behind it, named in the snapshot and nowhere
   * else (a job's model reads its frozen copies through `files` too). The folders are created by the first write that needs them.
   */
  constructor(readonly root: string, files: PluginOwnerFilesClient, private readonly materials: ShelfMaterialPorts = {}, private readonly ai?: ShelfAiPorts, sync?: ShelfSyncOptions) {
    this.access = new ShelfCatalogAccess(root, files, sync, (catalog, key) => assertSyncIdle(catalog, key, root));
    this.preferences = new ShelfDevicePreferences(this.access, ai);
    this.admissions = new ShelfAdmissions(this.access, materials);
    this.copies = new ShelfCopies(this.access, materials);
    this.jobs = new ShelfJobs(this.access, materials, ai);
    this.clipboard = new ShelfClipboard(this.access, this.admissions);
  }

  replica() {
    const replica = this.access.replica();
    if (!replica) throw shelfErrors.invalid('No Shelf replica for this Home', { key: 'common.error.invalid' });
    return shelfHomeReplica(replica, this.access.collect());
  }

  settings(): ShelfDeviceSettings {
    try {
      return normalizeShelfSettings(this.access.read().settings);
    } catch (error) {
      if (isShelfFailure(error) && error.code === "shelf.invalid_file") return defaultShelfDeviceSettings();
      throw error;
    }
  }

  /** The catalog as it stands, read in one pass: nothing here probes the machine or asks another service. */
  snapshot(): ShelfSnapshot {
    const catalog = this.access.read();
    const visible = (group: StoredItem["group"]) =>
      catalog.items.filter((item) => item.group === group && !item.hidden).map(publicItem);
    const settings = normalizeShelfSettings(catalog.settings);
    const state = this.ai?.status(settings.model_selection) ?? noAi;
    const ai = state.available ? state : { ...state, reason: tryUiText(state.text_key ?? "common.error.unavailable", state.text_args) ?? "" };
    return {
      ai,
      materials: visible("material"),
      results: visible("result"),
      clipboard: catalog.clipboard.slice(0, CLIPBOARD_LIMIT),
      recipes: recipeTable(ai),
      current_clip_id: catalog.current_clip_id,
      image_text: this.materials.imageTextAvailable?.() ?? false,
      running_jobs: catalog.jobs.filter((job) => job.status === "running" && !isStaleJob(job, this.root)),
      settings,
      action_bar_revision: shelfPreferenceSnapshot(catalog, "shelf.action_bar").revision,
      root: this.root,
    };
  }

  admitFile(input: ShelfAdmitInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return this.admissions.admitFile(input, control); }
  admit(input: ShelfAdmitInput, preparedPreview?: string | null): Promise<ShelfItemRecord> { return this.admissions.admit(input, preparedPreview); }
  /** A retry after a crash finds the same verified material before its source is erased. */
  async recoverDraft(input: { text: string; source: { teamId: string; spaceId: string; userId: string; owner: string; projectId: string | null; key: string; revision: number } }): Promise<ShelfItemRecord> {
    const bytes = Buffer.from(JSON.stringify(input.source) + "\n\n" + input.text, "utf8");
    const hash = sha256(bytes);
    const existing = this.access.read().items.find(item => item.origin_hash === hash && item.copy_hash === hash);
    if (existing) {
      const saved = this.readFile(existing.item_id);
      if (!bytes.equals(saved.bytes)) throw shelfErrors.source_conflict("Recovered draft differs from the pending source", { key: "common.error.invalid" });
      return publicItem(existing);
    }
    return this.admit({ filename: "team-draft.txt", bytes, mime: "text/plain" });
  }
  admitFolder(input: ShelfAdmitFolderInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return this.admissions.admitFolder(input, control); }
  admitText(body: string, title?: string, capture = true, control?: ShelfExecutionControl, options?: { sensitive?: boolean }): Promise<ShelfItemRecord> { return this.admissions.admitText(body, title, capture, control, undefined, options); }
  async admitUrl(url: string, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return (await this.captureUrl(url, control)).item; }
  captureUrl(url: string, control?: ShelfExecutionControl): Promise<ShelfWebsiteReceipt> { return this.admissions.captureUrl(url, control); }
  async initialize(): Promise<void> {
    await this.access.files.write((writer) => {
      initializeShelfFiles(writer, this.access.from(writer));
      this.access.collectLocal(writer);
    });
  }
  async collectGarbage(): Promise<ShelfGarbageCollectionResult> {
    const local = await this.access.files.write((writer) => this.access.collectLocal(writer));
    const syncCollector = this.access.collect();
    if (!syncCollector) return local;
    const syncRemoved = syncCollector();
    return { removed: local.removed + syncRemoved, visited: local.visited, done: local.done };
  }
  seedSample(): Promise<ShelfItemRecord> { return this.admissions.seedSample(); }
  useAsMaterial(itemId: string): Promise<ShelfItemRecord> { return this.admissions.useAsMaterial(itemId); }

  findItem(itemId: string): ShelfItemRecord | undefined {
    const found = this.access.read().items.find((entry) => entry.item_id === itemId);
    return found ? publicItem(found) : undefined;
  }

  readChild(itemId: string, relative: string): { name: string; mime: string; bytes: Buffer } { return this.copies.readChild(itemId, relative); }
  readFile(itemId: string): { item: ShelfItemRecord; bytes: Buffer } { return this.copies.readFile(itemId); }
  hide(itemId: string): Promise<void> { return this.copies.hide(itemId); }
  claimOriginal(itemId: string): Promise<void> { return this.copies.claimOriginal(itemId); }
  deleteCopy(itemId: string): Promise<void> { return this.copies.deleteCopy(itemId); }
  writeCopy(itemId: string, text: string, expectedContentHash?: string): Promise<ShelfItemRecord> { return this.copies.writeCopy(itemId, text, expectedContentHash); }

  runJob(input: ShelfRunJobInput, control?: ShelfExecutionControl): Promise<ShelfJobOutcome> { return this.jobs.runJob(input, control); }
  cancelJob(jobId: string, control?: ShelfExecutionControl): Promise<ShelfJobRecord> { return this.jobs.cancelJob(jobId, control); }

  addClipboard(body: string, options: ShelfClipboardOptions = {}): Promise<ShelfClipboardRecord | null> { return this.clipboard.add(body, options); }
  deleteClipboard(clipId: string): Promise<void> { return this.clipboard.remove(clipId); }
  clipboardToMaterial(clipId: string, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return this.clipboard.toMaterial(clipId, control); }
}

/** `root` is the real folder behind `files`; the Host that supplies both keeps them the same place. */
export function openShelfService(root: string, files: PluginOwnerFilesClient, materials: ShelfMaterialPorts = {}, ai?: ShelfAiPorts, sync?: ShelfSyncOptions): ShelfService {
  return new ShelfService(root, files, materials, ai, sync);
}

export function hashBytes(bytes: Uint8Array): string {
  return sha256(Buffer.from(bytes));
}

function assertSyncIdle(catalog: CatalogFile, key: string, root: string): void {
  const identity = shelfSyncKey(key);
  if (catalog.jobs.some(job => job.status === 'running' && !isStaleJob(job, root) && (identity.kind === 'job' ? job.job_id === identity.id : job.item_ids.includes(identity.id) || job.item_id === identity.id || job.result_item_id === identity.id))) throw shelfErrors.conflict('Running job blocks Shelf sync', { key: 'workbench.shelf.error.sync-busy' }, {sync_waiting:true});
}
export function openShelfReplica(root: string, sync: ShelfSyncOptions) {
  const catalog = createShelfCatalog(sync, (value, key) => assertSyncIdle(value, key, root), root);
  if (!catalog.replica) throw shelfErrors.invalid('No Shelf replica for this Home', { key: 'common.error.invalid' });
  return shelfHomeReplica(catalog.replica, catalog.collect);
}
