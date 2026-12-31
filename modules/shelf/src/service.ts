import type { PluginOwnerFilesClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShelfClipboardOptions } from "./action-schema.js";
import {
  addClipboardEntry, admitCopy, admitFileCopy, admitFolderCopy, admitTextCopy, captureUrlCopy,
  CLIPBOARD_LIMIT, clipboardEntryToMaterial, deleteClipboardEntry, initializeShelfFiles,
  reuseResultAsMaterial, seedSampleCopy,
} from "./admissions.js";
import { defaultChoice, SHELF_BUTTONS } from "./buttons.js";
import {
  claimCopyOriginal, createCatalogAccess, createDevicePreferences, deleteShelfCopy,
  hideCopy, openCopyFile, publicItem, readChildCopy, readCopyFile, restoreCopy, shelfPreferenceSnapshot, writeShelfCopy,
  type CatalogAccess,
} from "./catalog.js";
import { isStaleJob, itemInUse, noAi, type CatalogFile, type StoredItem } from "./catalog-shape.js";
import type {
  ShelfAdmitFolderInput, ShelfAdmitInput, ShelfAiPorts, ShelfAiStatus, ShelfClipboardRecord,
  ShelfDeviceSettings, ShelfExecutionControl, ShelfItemRecord, ShelfJobOutcome, ShelfJobRecord,
  ShelfMaterialPorts, ShelfRecipeAvailability, ShelfRecipeTrial, ShelfRunJobInput, ShelfSnapshot, ShelfTryRecipeInput, ShelfWebsiteReceipt,
} from "./contract.js";
import { sha256 } from "./copy-tree.js";
import { shelfErrors } from "./errors.js";
import { clearFormerJobFolders, type ShelfGarbageCollectionResult } from "./file-gc.js";
import { cancelShelfJob, runShelfJob, tryShelfRecipe } from "./jobs.js";
import { itemReadable, itemWords } from "./readable.js";
import { normalizeShelfSettings } from "./settings.js";
import { createShelfCatalog, shelfHomeReplica, type ShelfSyncOptions } from "./sync.js";
import { shelfSyncKey } from "./sync-data.js";

export { CLIPBOARD_LIMIT, initializeShelfFiles } from "./admissions.js";
export { isEditableShelfItem } from "./item-names.js";

function recipeTable(ai: ShelfAiStatus): readonly ShelfRecipeAvailability[] {
  return SHELF_BUTTONS.map(button => {
    // What the model is told is not the page's business.
    const { skill: _skill, instructions: _instructions, method: _method, choice_meanings: _meanings, ...shown } = { method: null, choice_meanings: null, ...button };
    return { ...shown, default_choice: defaultChoice(button), available: !shown.requires_agent || ai.available, reason: shown.requires_agent && !ai.available ? ai.reason : null };
  });
}

/** The shelf as the Host and the pages see it, backed by a single catalog access and module functions. */
export class ShelfService {
  private readonly access: CatalogAccess;
  readonly preferences: ReturnType<typeof createDevicePreferences>;

  /** Shelf's own data is read and written only through `files`; `root` is the real folder behind it. */
  constructor(readonly root: string, files: PluginOwnerFilesClient, private readonly materials: ShelfMaterialPorts = {}, private readonly ai?: ShelfAiPorts, sync?: ShelfSyncOptions) {
    this.access = createCatalogAccess(root, files, sync, (catalog, key) => assertSyncIdle(catalog, key, root));
    this.preferences = createDevicePreferences(this.access, ai);
  }

  replica() {
    const replica = this.access.replica();
    if (!replica) throw shelfErrors.invalid("No Shelf replica for this Home", { key: "common.error.invalid" });
    return shelfHomeReplica(replica, this.access.collect());
  }

  settings(): ShelfDeviceSettings {
    return normalizeShelfSettings(this.access.read().settings);
  }

  /** The catalog as it stands, read in one pass: nothing here probes the machine or asks another service. */
  snapshot(): ShelfSnapshot {
    const catalog = this.access.read();
    const visible = (group: StoredItem["group"]) => catalog.items.filter((item) => item.group === group && !item.hidden)
      .map((item) => ({ ...publicItem(item), readable: itemReadable(item, this.materials), words: itemWords(item),
        ...(!item.sensitive && item.copy_hash !== item.origin_hash ? { edited_hash: item.copy_hash } : {}),
      }));
    const settings = normalizeShelfSettings(catalog.settings);
    const state = this.ai?.status(settings.model_selection) ?? noAi;
    const ai = state.available ? state : { ...state, reason: tryUiText(state.text_key ?? "common.error.unavailable", state.text_args) ?? "" };
    return {
      ai, materials: visible("material"), results: visible("result"), clipboard: catalog.clipboard.slice(0, CLIPBOARD_LIMIT),
      recipes: recipeTable(ai), current_clip_id: catalog.current_clip_id, image_text: this.materials.imageTextAvailable?.() ?? false,
      running_jobs: catalog.jobs.filter((job) => job.status === "running" && !isStaleJob(job, this.root)),
      settings, action_bar_revision: shelfPreferenceSnapshot(catalog, "shelf.action_bar").revision, root: this.root,
    };
  }

  admitFile(input: ShelfAdmitInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return admitFileCopy(this.access, this.materials, input, control); }
  admit(input: ShelfAdmitInput, preparedPreview?: string | null, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return admitCopy(this.access, input, { preparedPreview, control }); }
  /** A retry after a crash finds the same verified material before its source is erased. */
  async recoverDraft(input: { text: string; source: { teamId: string; spaceId: string; userId: string; owner: string; projectId: string | null; key: string; revision: number } }): Promise<ShelfItemRecord> {
    const bytes = Buffer.from(JSON.stringify(input.source) + "\n\n" + input.text, "utf8");
    const hash = sha256(bytes);
    const existing = this.access.read().items.find(item => item.group === "material" && !item.hidden && !item.sensitive
      && item.origin_hash === hash && item.copy_hash === hash);
    if (existing) {
      if (!bytes.equals(this.readFile(existing.item_id).bytes)) throw shelfErrors.source_conflict("Recovered draft differs from the pending source", { key: "common.error.invalid" });
      return publicItem(existing);
    }
    return this.admit({ filename: "team-draft.txt", bytes, mime: "text/plain" });
  }
  admitFolder(input: ShelfAdmitFolderInput, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return admitFolderCopy(this.access, input, control); }
  admitText(body: string, title?: string, capture = true, control?: ShelfExecutionControl, options?: { sensitive?: boolean }): Promise<ShelfItemRecord> { return admitTextCopy(this.access, this.materials, body, title, capture, control, undefined, options); }
  async admitUrl(url: string, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return (await this.captureUrl(url, control)).item; }
  captureUrl(url: string, control?: ShelfExecutionControl): Promise<ShelfWebsiteReceipt> { return captureUrlCopy(this.access, this.materials, url, control); }
  async initialize(): Promise<void> {
    await this.access.files.write((writer) => { initializeShelfFiles(writer, this.access.from(writer)); clearFormerJobFolders(writer); this.access.collectLocal(writer); });
  }
  async collectGarbage(): Promise<ShelfGarbageCollectionResult> {
    const local = await this.access.files.write((writer) => this.access.collectLocal(writer));
    const syncCollector = this.access.collect();
    if (!syncCollector) return local;
    return { removed: local.removed + syncCollector(), visited: local.visited, done: local.done };
  }
  seedSample(): Promise<ShelfItemRecord> { return seedSampleCopy(this.access); }
  useAsMaterial(itemId: string): Promise<ShelfItemRecord> { return reuseResultAsMaterial(this.access, itemId); }

  findItem(itemId: string): ShelfItemRecord | undefined {
    const found = this.access.read().items.find((entry) => entry.item_id === itemId);
    return found ? publicItem(found) : undefined;
  }

  readChild(itemId: string, relative: string): { name: string; mime: string; bytes: Buffer } { return readChildCopy(this.access, itemId, relative); }
  openFile(itemId: string) { return openCopyFile(this.access, itemId); }
  readFile(itemId: string): { item: ShelfItemRecord; bytes: Buffer } { return readCopyFile(this.access, itemId); }
  hide(itemId: string): Promise<void> { return hideCopy(this.access, itemId); }
  claimOriginal(itemId: string): Promise<void> { return claimCopyOriginal(this.access, this.materials, itemId); }
  restore(itemId: string, editedTo?: string): Promise<void> { return restoreCopy(this.access, itemId, editedTo); }
  deleteCopy(itemId: string, asMade?: string): Promise<void> { return deleteShelfCopy(this.access, this.materials, itemId, asMade); }
  writeCopy(itemId: string, text: string, expectedContentHash?: string, undoable?: boolean): Promise<ShelfItemRecord> { return writeShelfCopy(this.access, itemId, text, expectedContentHash, undoable); }

  runJob(input: ShelfRunJobInput, control?: ShelfExecutionControl): Promise<ShelfJobOutcome> { return runShelfJob(this.access, this.materials, this.ai, input, control); }
  tryRecipe(input: ShelfTryRecipeInput, control?: ShelfExecutionControl): Promise<ShelfRecipeTrial> { return tryShelfRecipe(this.access, this.materials, this.ai, input, control); }
  cancelJob(jobId: string, control?: ShelfExecutionControl): Promise<ShelfJobRecord> { return cancelShelfJob(this.access, jobId, control); }

  addClipboard(body: string, options: ShelfClipboardOptions = {}): Promise<ShelfClipboardRecord | null> { return addClipboardEntry(this.access, body, options); }
  deleteClipboard(clipId: string): Promise<void> { return deleteClipboardEntry(this.access, clipId); }
  clipboardToMaterial(clipId: string, control?: ShelfExecutionControl): Promise<ShelfItemRecord> { return clipboardEntryToMaterial(this.access, this.materials, clipId, control); }
}

/** `root` is the real folder behind `files`; the Host that supplies both keeps them the same place. */
export function openShelfService(root: string, files: PluginOwnerFilesClient, materials: ShelfMaterialPorts = {}, ai?: ShelfAiPorts, sync?: ShelfSyncOptions): ShelfService {
  return new ShelfService(root, files, materials, ai, sync);
}

export function hashBytes(bytes: Uint8Array): string {
  return sha256(bytes);
}

function assertSyncIdle(catalog: CatalogFile, key: string, root: string): void {
  const identity = shelfSyncKey(key);
  if ((identity.kind !== "job" && itemInUse(identity.id, root)) || catalog.jobs.some(job => job.status === "running" && !isStaleJob(job, root) && (identity.kind === "job" ? job.job_id === identity.id : job.item_ids.includes(identity.id) || job.item_id === identity.id || job.result_item_id === identity.id))) {
    throw shelfErrors.conflict("Running job blocks Shelf sync", { key: "shelf.error.sync-busy" }, { sync_waiting: true });
  }
}

export function openShelfReplica(root: string, sync: ShelfSyncOptions) {
  const catalog = createShelfCatalog(sync, root, (value, key) => assertSyncIdle(value, key, root));
  if (!catalog.replica) throw shelfErrors.invalid("No Shelf replica for this Home", { key: "common.error.invalid" });
  return shelfHomeReplica(catalog.replica, catalog.collect);
}
