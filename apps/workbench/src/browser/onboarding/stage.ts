import { invoke, uploadsByPath } from "./files.js";
import { directory, included } from "./selection.js";
import type { Selection, Progress } from "./state.js";
import { names, type Render, type Source } from "./types.js";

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
