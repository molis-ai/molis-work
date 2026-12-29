import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { contextFileSkip, contextSkipRuleName } from "@molis-ai/molis-work-contracts/services/materials";
import { accountCachePrefix, pageSessionScope } from "../../account-cache-key.js";
import type { Render } from "./parts.js";
import { directory, included, invalidateSource } from "./selection.js";
import {
  desktop,
  invoke,
  names,
  native,
  uploadsByPath,
  type FileMetadata,
  type Page,
  type Progress,
  type Scan,
  type Selection,
  type Source,
  type SourceKind,
  type UploadFile,
} from "./state.js";

function mergeDirMetadata(prev: FileMetadata, next: FileMetadata): FileMetadata {
  const seen = new Set(),
    files = [];
  for (const f of [...(prev?.files || []), ...(next?.files || [])])
    if (f?.path && !seen.has(f.path)) {
      seen.add(f.path);
      files.push(f);
    }
  files.sort((a, b) => (b.modified_ms || 0) - (a.modified_ms || 0) || compareCodeUnits(a.path, b.path));
  const pr: Partial<FileMetadata["skipped_reasons"]> = prev?.skipped_reasons || {},
    nr: Partial<FileMetadata["skipped_reasons"]> = next?.skipped_reasons || {},
    skipped = (prev?.skipped || 0) + (next?.skipped || 0);
  const reasons = {
    ignored: (pr.ignored || 0) + (nr.ignored || 0),
    secret: (pr.secret || 0) + (nr.secret || 0),
    unreadable: (pr.unreadable || 0) + (nr.unreadable || 0),
    time: (pr.time || 0) + (nr.time || 0),
  };
  const rules = [...new Set([...(prev?.ignored_rules || []), ...(next?.ignored_rules || [])])].slice(0, 24);
  return {
    files,
    skipped,
    truncated: Boolean(next?.truncated),
    cancelled: Boolean(next?.cancelled),
    total_entries: Math.max(prev?.total_entries || 0, next?.total_entries || 0),
    ...(skipped > 0 ? { skipped_reasons: reasons } : {}),
    ...(rules.length ? { ignored_rules: rules } : {}),
  };
}

export function createDirectories(selection: Selection, progress: Progress, render: Render) {
  const { picked, grants } = selection;
  let scanningDirId = "",
    scanResumeBase = { kept: 0, bytes: 0 };
  if (native && desktop?.event?.listen) {
    desktop.event
      .listen("molis:directory-scan-progress", (ev) => {
        const p = ev?.payload;
        if (!p || !scanningDirId || p.id !== scanningDirId) return;
        progress.counting = {
          done: p.visited || 0,
          total: p.visited || 0,
          kept: (scanResumeBase.kept || 0) + (p.kept || 0),
          bytes: (scanResumeBase.bytes || 0) + (p.bytes || 0),
          nativeDir: true,
        };
        render();
      })
      .catch(() => {});
  }
  function pausedNativeDir() {
    return native && selection.journey ? picked().find((s) => directory(s) && s.metadata?.cancelled && !s.references?.length) || null : null;
  }
  async function metadata(s: Source, resumeOffset = 0) {
    if (s.references?.length) return;
    const prev = resumeOffset > 0 ? s.metadata : null;
    const prevFiles = prev?.files || [];
    scanResumeBase = prev ? { kept: prevFiles.length, bytes: prevFiles.reduce((n, f) => n + (f.size || 0), 0) } : { kept: 0, bytes: 0 };
    scanningDirId = s.kind;
    try {
      const next = await invoke("context_directory_preview", {
        id: s.kind,
        days: s.days ?? 30,
        ...(resumeOffset > 0 ? { resume_offset: resumeOffset } : {}),
      });
      s.metadata = prev ? mergeDirMetadata(prev, next) : next;
      delete s.error;
    } catch {
      if (!prev) delete s.metadata;
      s.error = globalThis.t.text("workbench.arrange.folder.read-failed", { name: globalThis.t.text(names[s.kind]) });
      delete grants[s.kind];
      try { await refreshGrants(); } catch { /* Re-ask the system on retry if its permission status is unavailable. */ }
    } finally {
      scanningDirId = "";
      scanResumeBase = { kept: 0, bytes: 0 };
      progress.counting = null;
    }
  }
  async function refreshGrants() {
    if (native) for (const grant of await invoke("context_directory_status")) grants[grant.id] = grant;
  }
  /** Asks the system for the folder: always for one of the person's own choosing, once for the others. False leaves everything as it was. */
  async function authorize(kind: SourceKind, replace: boolean): Promise<boolean> {
    if (!replace && grants[kind]?.state === "ready" && kind !== "custom") return true;
    const answer = await invoke("context_directory_authorize", { id: kind });
    if (!answer) return false;
    grants[kind] = answer;
    if (answer.state !== "ready") throw new Error("Folder access not granted");
    return true;
  }
  /** The source reads the folder that was allowed. Another one than before is read anew. */
  function point(s: Source) {
    const path = grants[s.kind]!.path;
    if (s.path !== path) {
      invalidateSource(s);
      delete s.metadata;
      s.excluded = [];
    }
    s.path = path;
  }
  function stopDirectoryScan() {
    if (scanningDirId && native) void invoke("context_directory_preview", { id: scanningDirId, days: 0, cancel: true }).catch(() => {});
  }
  return { metadata, authorize, point, refreshGrants, pausedNativeDir, stopDirectoryScan };
}
export type Directories = ReturnType<typeof createDirectories>;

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

// Compare only colliding names and sizes. Read in chunks so even large files can be picked twice.
const sameUpload = async (a: File, b: File) => {
  if (a.size !== b.size) return false;
  const chunk = 1024 * 1024;
  for (let i = 0; i < a.size; i += chunk) {
    const [x, y] = await Promise.all([a, b].map(async (file) => new Uint8Array(await file.slice(i, i + chunk).arrayBuffer())));
    if (x.length !== y.length || !x.every((value, index) => value === y[index])) return false;
  }
  return true;
};

interface UploadScanState {
  s: Source;
  list: UploadFile[];
  total: number;
  chosen: UploadFile[];
  excluded: string[];
  reasons: NonNullable<FileMetadata["skipped_reasons"]>;
  ruleSet: Set<string>;
  baseEntries: number;
  dupEntries: number;
  bytes: number;
  index: number;
  seenByPath: Map<string, File[]>;
}

function initUploadScan(selection: Selection, sourceKind: string, list: UploadFile[], resumeFrom?: Scan): UploadScanState {
  const s = selection.source(sourceKind)!;
  const prevMeta = !resumeFrom && s.kind !== "directory" && selection.uploads.has(s.kind) ? s.metadata : null;
  const prevFiles = prevMeta ? selection.uploads.get(s.kind) || [] : [];
  const chosen = resumeFrom ? resumeFrom.chosen : [...prevFiles];
  const reasons = resumeFrom
    ? resumeFrom.reasons
    : {
        ignored: prevMeta?.skipped_reasons?.ignored || 0,
        secret: prevMeta?.skipped_reasons?.secret || 0,
        unreadable: prevMeta?.skipped_reasons?.unreadable || 0,
      };
  const ruleSet = new Set(resumeFrom ? resumeFrom.rules : prevMeta?.ignored_rules || []);
  const baseEntries = resumeFrom
    ? resumeFrom.baseEntries || 0
    : prevMeta
      ? prevMeta.total_entries || prevFiles.length + (prevMeta.skipped || 0)
      : 0;
  const seenByPath = new Map<string, File[]>();
  for (const { path, file } of chosen) {
    if (!seenByPath.has(path)) seenByPath.set(path, []);
    seenByPath.get(path)!.push(file);
  }
  return {
    s,
    list,
    total: list.length,
    chosen,
    // Appending and resuming keep the existing paths. A newly chosen folder replaces the whole collection.
    excluded: prevMeta || resumeFrom ? s.excluded ?? [] : [],
    reasons,
    ruleSet,
    baseEntries,
    dupEntries: resumeFrom ? resumeFrom.dupEntries || 0 : 0,
    bytes: resumeFrom ? resumeFrom.bytes : prevFiles.reduce((n, entry) => n + entry.file.size, 0),
    index: resumeFrom ? resumeFrom.index : 0,
    seenByPath,
  };
}

function applyUploadMeta(selection: Selection, st: UploadScanState, partial: boolean) {
  const { s, chosen, reasons, ruleSet, baseEntries, index, dupEntries, total } = st;
  const skippedCount = (reasons.ignored || 0) + (reasons.secret || 0) + (reasons.unreadable || 0);
  invalidateSource(s);
  selection.uploads.set(s.kind, [...chosen]);
  s.metadata = {
    files: Array.from(uploadsByPath(chosen), ([path, file]) => ({
      path,
      size: file.size,
      modified_ms: file.lastModified,
      identity: "upload",
    })),
    skipped: skippedCount,
    truncated: Boolean(partial),
    ...(partial ? { cancelled: true } : {}),
    total_entries: baseEntries + index - dupEntries,
    ...(skippedCount ? { skipped_reasons: { ...reasons } } : {}),
    ...(ruleSet.size ? { ignored_rules: [...ruleSet] } : {}),
  };
  s.excluded = st.excluded;
  s.selected = chosen.length > 0 || total === 0;
}

async function takeUploadEntry(st: UploadScanState, entry: UploadFile, allowSecret: boolean) {
  const { path, file } = entry;
  for (const prior of st.seenByPath.get(path) || []) {
    if (await sameUpload(prior, file)) {
      st.dupEntries++;
      return;
    }
  }
  const skipped = contextFileSkip(path);
  if (skipped && !(allowSecret && skipped === "secret")) {
    st.reasons[skipped] = (st.reasons[skipped] || 0) + 1;
    if (skipped === "ignored") {
      const rule = contextSkipRuleName(path);
      if (rule && st.ruleSet.size < 24) st.ruleSet.add(rule);
    }
    return;
  }
  if (!st.seenByPath.has(path)) st.seenByPath.set(path, []);
  st.seenByPath.get(path)!.push(file);
  st.chosen.push(entry);
  st.bytes += file.size;
}

const scanSnapshot = (st: UploadScanState) => ({
  index: st.index,
  total: st.total,
  bytes: st.bytes,
  reasons: { ...st.reasons },
  rules: [...st.ruleSet],
  baseEntries: st.baseEntries,
  dupEntries: st.dupEntries,
});

export function createUploads(
  selection: Selection,
  progress: Progress,
  page: Page,
  render: Render,
  save: () => Promise<unknown>,
  store: UploadStore,
) {
  let stopCounting = false;
  async function runUploadCount(sourceKind: string, list: UploadFile[], resumeFrom?: Scan) {
    const st = initUploadScan(selection, sourceKind, list, resumeFrom);
    const kind = st.s.kind;
    let drawn = 0;
    stopCounting = false;
    progress.pausedScan = null;
    const allowSecret = kind === "files";
    if (st.total > 2500) {
      page.busy = true;
      while (st.index < st.total) {
        const end = Math.min(st.index + 2500, st.total);
        for (; st.index < end; st.index++) await takeUploadEntry(st, list[st.index], allowSecret);
        progress.counting = { done: st.index, total: st.total, kept: st.chosen.length, bytes: st.bytes };
        if (st.index < st.total && st.index % 5000 === 0) {
          applyUploadMeta(selection, st, true);
          await store.saveUploadFiles(kind, list, [...st.chosen], true, scanSnapshot(st));
          save().catch(() => {});
        }
        if (Date.now() - drawn >= 250 || st.index === st.total) {
          drawn = Date.now();
          render();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (stopCounting && st.index < st.total) {
          progress.pausedScan = { kind, list, chosen: [...st.chosen], ...scanSnapshot(st) };
          break;
        }
      }
    } else for (; st.index < st.total; st.index++) await takeUploadEntry(st, list[st.index], allowSecret);
    const stoppedEarly = st.index < st.total;
    if (!st.chosen.length && st.total > 0 && !stoppedEarly)
      throw new Error(globalThis.t.text("workbench.context-onboarding.no-supported-files-found"));
    applyUploadMeta(selection, st, stoppedEarly);
    page.error = "";
    if (st.total > 2500) {
      progress.counting = { done: st.index, total: st.total, kept: st.chosen.length, bytes: st.bytes, saving: true };
      render();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await store.saveUploadFiles(kind, list, st.chosen, stoppedEarly, scanSnapshot(st));
  }
  return {
    acceptUpload: (kind: string, files: UploadFile[]) => runUploadCount(kind, files),
    resume: (scan: Scan) => runUploadCount(scan.kind, scan.list, scan),
    stop: () => {
      stopCounting = true;
    },
  };
}
export type Uploads = ReturnType<typeof createUploads>;

type Item = { path: string; size: number; file?: File; alreadyStaged?: string };
export async function stageFiles(selection: Selection, progress: Progress, render: Render, endpoint: (suffix: string) => string) {
  const { picked, uploads } = selection;
  // No limits (2026-10-22): each chosen file goes up on its own into the round's staging, and the selection names it by digest.
  const lists: [Source, Item[]][] = [];
  for (const s of picked()) {
    if (s.references?.length) continue;
    if (directory(s)) {
      const chosen = included(s);
      if (chosen.length) lists.push([s, chosen]);
    } else {
      const byPath = uploadsByPath(uploads.get(s.kind) ?? []);
      const chosen = included(s).map(({ path, size }) => {
        const alreadyStaged = s.staged_digests?.[path] || s.files?.find((f) => f.path === path)?.staged;
        if (alreadyStaged) return { path, size: 0, alreadyStaged };
        const file = byPath.get(path);
        if (!file || file.size !== size)
          throw new Error(globalThis.t.text("workbench.context-onboarding.last-time-s-materials-can-t-be-reused"));
        return { path, size, file };
      });
      if (chosen.length) lists.push([s, chosen]);
    }
  }
  // Bytes say how far the upload has come, across every source; the page is drawn again at most four times a second.
  const files = lists.reduce((n, [s, chosen]) => n + chosen.filter((f) => !f.alreadyStaged && !s.staged_digests?.[f.path]).length, 0),
    total = lists.reduce(
      (n, [s, chosen]) => n + chosen.reduce((m, f) => m + (f.alreadyStaged || s.staged_digests?.[f.path] ? 0 : f.size || 0), 0),
      0,
    );
  let k = 0,
    sent = 0,
    drawn = 0;
  try {
    for (const [s, chosen] of lists) {
      progress.readingLocal = globalThis.t.text(names[s.kind]);
      s.files = [];
      for (const item of chosen) {
        const hadDigest = item.alreadyStaged || s.staged_digests?.[item.path];
        if (hadDigest) {
          s.files.push({ path: item.path, staged: hadDigest });
          continue;
        }
        progress.uploading = { k: ++k, n: files, done: sent, total };
        if (Date.now() - drawn >= 250) {
          drawn = Date.now();
          render();
        }
        // A folder's file goes from the desktop shell straight to the Host, in pieces; the page only gets its digest back.
        if (directory(s)) {
          const file = await invoke("context_directory_stage", { id: s.kind, journey: selection.journey!.id, file: item });
          if (file.staged) (s.staged_digests ||= {})[file.path] = file.staged;
          s.files.push(
            file.staged
              ? { path: file.path, staged: file.staged }
              : { path: file.path, reason: file.reason || globalThis.t.text("workbench.context-onboarding.couldn-t-read-file") },
          );
        } else {
          const staged = await molisWorkRequest<{ path: string; staged: string }>(endpoint("files") + "?path=" + encodeURIComponent(item.path), {
            file: item.file,
            fallback: globalThis.t.text("workbench.context-onboarding.upload-failed-try-again"),
          });
          (s.staged_digests ||= {})[staged.path] = staged.staged;
          s.files.push({ path: staged.path, staged: staged.staged });
        }
        sent += item.size || 0;
      }
    }
  } finally {
    progress.uploading = null;
    progress.readingLocal = "";
  }
}
