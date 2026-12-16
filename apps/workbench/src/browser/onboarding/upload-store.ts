import { accountCachePrefix, pageSessionScope } from "../../account-cache-key.js";
import type { Scan, UploadFile } from "./files.js";
import type { Selection, Progress } from "./state.js";
import type { SourceKind } from "./types.js";

const uploadList = (value: unknown): value is UploadFile[] =>
  Array.isArray(value) && value.every((entry) => typeof entry?.path === "string" && entry.file instanceof File);

function onboardingUploadsDbName() {
  const scope = pageSessionScope(document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content);
  return scope ? accountCachePrefix(scope) + "molis-onboarding-uploads" : null;
}
async function withUploads(mode: IDBTransactionMode, run: (store: IDBObjectStore) => void) {
  if (typeof indexedDB === "undefined") return;
  const dbName = onboardingUploadsDbName();
  if (!dbName) return;
  const db = await new Promise<IDBDatabase | null>((res) => {
    try {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("uploads")) req.result.createObjectStore("uploads", { keyPath: "key" });
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(null);
    } catch {
      res(null);
    }
  });
  if (!db) return;
  await new Promise<void>((res) => {
    const done = () => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      res();
    };
    try {
      const tx = db.transaction("uploads", mode);
      run(tx.objectStore("uploads"));
      tx.oncomplete = tx.onerror = tx.onabort = done;
    } catch {
      done();
    }
  });
}

export function createUploadStore(selection: Selection, progress: Progress) {
  const { uploads } = selection;
  const { partialRestoredKinds, pausedUploads } = progress;
  async function saveUploadFiles(
    kind: SourceKind,
    list: UploadFile[],
    chosen: UploadFile[],
    partial: boolean,
    state: Omit<Scan, "kind" | "list" | "chosen"> & { total: number },
  ) {
    if (partial) partialRestoredKinds.add(kind);
    else partialRestoredKinds.delete(kind);
    if (!partial) pausedUploads.delete(kind);
    if (selection.journey)
      await withUploads("readwrite", (st) =>
        st.put({
          key: selection.journey!.id + ":" + kind,
          files: chosen,
          partial: Boolean(partial),
          ...(partial
            ? {
                all: list,
                index: state.index,
                total: state.total,
                bytes: state.bytes,
                reasons: state.reasons,
                rules: state.rules,
                baseEntries: state.baseEntries,
                dupEntries: state.dupEntries,
              }
            : {}),
        }),
      );
  }
  async function dropUploadFiles(kind: SourceKind) {
    partialRestoredKinds.delete(kind);
    pausedUploads.delete(kind);
    if (selection.journey) await withUploads("readwrite", (st) => st.delete(selection.journey!.id + ":" + kind));
  }
  async function clearJourneyUploads(id: string) {
    partialRestoredKinds.clear();
    pausedUploads.clear();
    if (id)
      await withUploads("readwrite", (st) => {
        const r = st.openCursor();
        r.onsuccess = () => {
          const c = r.result;
          if (!c) return;
          if (String(c.key).startsWith(id + ":")) c.delete();
          c.continue();
        };
      });
  }
  async function restoreUploadFiles() {
    partialRestoredKinds.clear();
    pausedUploads.clear();
    if (selection.journey)
      await withUploads("readwrite", (st) => {
        const p = selection.journey!.id + ":",
          resumePrefix = selection.config.resume?.id ? selection.config.resume.id + ":" : null,
          r = st.openCursor();
        r.onsuccess = () => {
          const c = r.result;
          if (!c) return;
          const k = String(c.key);
          if (k.startsWith(p)) {
            const sk = k.slice(p.length) as SourceKind;
            const { files, partial, all } = c.value;
            if (uploadList(files) && (!partial || uploadList(all))) {
              if (files.length) uploads.set(sk, files);
              if (partial) {
                partialRestoredKinds.add(sk);
                pausedUploads.set(sk, {
                  kind: sk,
                  list: all,
                  index: c.value.index || 0,
                  chosen: files,
                  bytes: c.value.bytes || 0,
                  reasons: c.value.reasons || { ignored: 0, secret: 0, unreadable: 0 },
                  rules: c.value.rules || [],
                  baseEntries: c.value.baseEntries || 0,
                  dupEntries: c.value.dupEntries || 0,
                });
              }
            }
          } else if (!resumePrefix || !k.startsWith(resumePrefix)) {
            c.delete();
          }
          c.continue();
        };
      });
  }

  return { saveUploadFiles, dropUploadFiles, clearJourneyUploads, restoreUploadFiles };
}
export type UploadStore = ReturnType<typeof createUploadStore>;
