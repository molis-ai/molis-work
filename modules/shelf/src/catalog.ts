import { createHash } from "node:crypto";
import type { PluginOwnerFilesClient, PluginOwnerFilesReader, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  ShelfItemRecord,
} from "./contract.js";
import { jobFailureText, shelfErrors } from "./errors.js";

export { CATALOG_VERSION } from "./catalog-shape.js";
export const CATALOG_FILE = "catalog.json";

export type { StoredItem, CatalogFile } from './catalog-shape.js';
import { emptyShelfCatalog as emptyCatalog, readCurrentCatalog, type StoredItem, type CatalogFile } from './catalog-shape.js';
export { emptyCatalog, readCurrentCatalog };
import { createShelfFilesCatalog } from './files-catalog.js';
import { createLocalShelfCollector, type ShelfGarbageCollectionResult } from './file-gc.js';
import type { ShelfSyncOptions } from './sync-catalog.js';
const catalogWriters = new WeakMap<CatalogFile, (writer: PluginOwnerFilesWriter, catalog: CatalogFile) => void>();
const localCollectors = new WeakMap<
  PluginOwnerFilesClient,
  { readonly synced: boolean; readonly collect: (writer: PluginOwnerFilesWriter, read: (writer: PluginOwnerFilesWriter) => CatalogFile) => ShelfGarbageCollectionResult }
>();

export function saveCatalog(writer: PluginOwnerFilesWriter, catalog: CatalogFile): void {
  const save = catalogWriters.get(catalog);
  if (save) { save(writer, catalog); return; }
  writer.replaceFileAtomic(CATALOG_FILE, Buffer.from(`${JSON.stringify({...catalog, replication:null}, null, 2)}\n`));
}

export function publicItem(item: StoredItem): ShelfItemRecord {
  const { origin_realpath: _origin, copy_hash: _hash, retained_paths: _retained, ...visible } = item;
  return { ...visible, failure_reason: item.failure_reason && jobFailureText(item.failure_reason) };
}

export function requireItem(catalog: CatalogFile, itemId: string): StoredItem {
  const item = catalog.items.find((entry) => entry.item_id === itemId);
  if (!item) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
  return item;
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function now(): string {
  return new Date().toISOString();
}


/**
 * The one reader and writer of the shelf's catalog. Shelf's own data is read and written only through `files`; `root` is the real
 * folder behind it, named in the snapshot and nowhere else. The folders are created by the first write that needs them.
 */
export class ShelfCatalogAccess {
  private readonly document: ReturnType<typeof createShelfFilesCatalog>;
  readonly isSynced: boolean;
  constructor(readonly root: string, readonly files: PluginOwnerFilesClient, sync?: ShelfSyncOptions, idle?: (catalog: CatalogFile, key: string) => void) {
    this.isSynced = Boolean(sync);
    this.document = createShelfFilesCatalog(files, sync, idle, root);
  }
  replica() { return this.document.replica; }
  collect() { return this.document.collect; }

  /** Runs one bounded local-mode GC pass inside an already-open write lock (`files/` + `jobs/` in local mode; `jobs/` only in sync mode so 24h sync staging stays intact). */
  collectLocal(writer: PluginOwnerFilesWriter): ShelfGarbageCollectionResult {
    let entry = localCollectors.get(this.files);
    if (!entry || entry.synced !== this.isSynced) {
      entry = {
        synced: this.isSynced,
        collect: createLocalShelfCollector(this.root, {
          directories: this.isSynced ? ["jobs"] : ["files", "jobs"],
        }),
      };
      localCollectors.set(this.files, entry);
    }
    return entry.collect(writer, (activeWriter) => this.from(activeWriter));
  }

  /** The catalog as the reader sees it now; a missing file is an empty shelf. */
  from(reader: PluginOwnerFilesReader): CatalogFile {
    const value = this.document.read(reader);
    catalogWriters.set(value, this.document.save);
    return value;
  }

  read(): CatalogFile {
    return this.from(this.files);
  }

  /** Reads the catalog inside the write, changes it, and saves it: the change is made on what is there now. */
  async update(mutate: (catalog: CatalogFile) => void): Promise<void> {
    await this.files.write((writer) => {
      const catalog = this.from(writer);
      mutate(catalog);
      saveCatalog(writer, catalog);
    });
  }
}
