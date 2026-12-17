import { desktop, invoke, native } from "./files.js";
import { directory, invalidateSource } from "./selection.js";
import type { Progress, Selection } from "./state.js";
import type { FileMetadata, Source, SourceKind, Render } from "./types.js";

export function createDirectories(selection: Selection, progress: Progress, render: Render, save: () => Promise<unknown>) {
  const { picked, grants, source } = selection;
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
  function mergeDirMetadata(prev: FileMetadata, next: FileMetadata): FileMetadata {
    const seen = new Set(),
      files = [];
    for (const f of [...(prev?.files || []), ...(next?.files || [])])
      if (f?.path && !seen.has(f.path)) {
        seen.add(f.path);
        files.push(f);
      }
    files.sort((a, b) => (b.modified_ms || 0) - (a.modified_ms || 0) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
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
    } catch (e) {
      if (!prev) delete s.metadata;
      s.error = molisWorkRequest.text(e, globalThis.t.text("workbench.context-onboarding.request-failed-try-again"));
      await refreshGrants();
    } finally {
      scanningDirId = "";
      scanResumeBase = { kept: 0, bytes: 0 };
      progress.counting = null;
    }
  }
  async function refreshGrants() {
    if (native) for (const grant of await invoke("context_directory_status")) grants[grant.id] = grant;
  }
  async function authorize(kind: SourceKind) {
    const s = source(kind)!,
      old = grants[kind]?.path;
    grants[kind] = await invoke("context_directory_authorize", { id: kind });
    if (grants[kind]!.state === "ready") {
      if (old !== grants[kind]!.path) {
        invalidateSource(s);
        delete s.metadata;
        s.excluded = [];
      }
      s.path = grants[kind]!.path;
    }
    await save();
  }

  function stopDirectoryScan() {
    if (scanningDirId && native) void invoke("context_directory_preview", { id: scanningDirId, days: 0, cancel: true }).catch(() => {});
  }
  return { metadata, authorize, refreshGrants, pausedNativeDir, stopDirectoryScan };
}
export type Directories = ReturnType<typeof createDirectories>;
