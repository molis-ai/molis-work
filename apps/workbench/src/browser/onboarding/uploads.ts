import { contextFileSkip, contextSkipRuleName } from "@molis-ai/molis-work-contracts/services/materials";
import { uploadPaths, type UploadInput, type Scan } from "./files.js";
import { invalidateSource } from "./selection.js";
import type { Page, Selection, Progress } from "./state.js";
import type { Render } from "./types.js";
import type { UploadStore } from "./upload-store.js";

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

export function createUploads(
  selection: Selection,
  progress: Progress,
  page: Page,
  render: Render,
  save: () => Promise<unknown>,
  store: UploadStore,
) {
  const { source, uploads } = selection;
  const { saveUploadFiles } = store;
  let stopCounting = false;
  async function runUploadCount(el: UploadInput | null, resumeFrom: Scan | null) {
    const s = source(resumeFrom ? resumeFrom.kind : el!.dataset.upload!)!;
    const kind = s.kind;
    const list = resumeFrom ? resumeFrom.list : [...el!.files!],
      total = list.length;
    const prevMeta = !resumeFrom && s.kind !== "directory" && uploads.has(s.kind) ? s.metadata : null;
    const prevFiles = prevMeta ? uploads.get(s.kind) || [] : [];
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
    let dupEntries = resumeFrom ? resumeFrom.dupEntries || 0 : 0;
    let bytes = resumeFrom ? resumeFrom.bytes : prevFiles.reduce((n, f) => n + (f.size || 0), 0),
      index = resumeFrom ? resumeFrom.index : 0,
      drawn = 0;
    stopCounting = false;
    progress.pausedScan = null;
    const allowSecret = kind === "files";
    const applyUploadMeta = (partial: boolean) => {
      const skippedCount = (reasons.ignored || 0) + (reasons.secret || 0) + (reasons.unreadable || 0);
      invalidateSource(s);
      uploads.set(s.kind, [...chosen]);
      const paths = uploadPaths(chosen);
      s.metadata = {
        files: chosen.map((f, i) => ({ path: paths[i], size: f.size, modified_ms: f.lastModified, identity: "upload" })),
        skipped: skippedCount,
        truncated: Boolean(partial),
        ...(partial ? { cancelled: true } : {}),
        total_entries: baseEntries + index - dupEntries,
        ...(skippedCount ? { skipped_reasons: { ...reasons } } : {}),
        ...(ruleSet.size ? { ignored_rules: [...ruleSet] } : {}),
      };
      s.excluded = [];
      s.selected = chosen.length > 0 || total === 0;
    };
    const seenByPath = new Map<string, File[]>();
    const noteFile = (file: File) => {
      const name = file.webkitRelativePath || file.name;
      if (!seenByPath.has(name)) seenByPath.set(name, []);
      seenByPath.get(name)!.push(file);
    };
    chosen.forEach(noteFile);
    const take = async (file: File) => {
      const path = file.webkitRelativePath || file.name;
      for (const prior of seenByPath.get(path) || []) {
        if (await sameUpload(prior, file)) {
          dupEntries++;
          return;
        }
      }
      const skipped = contextFileSkip(path);
      if (skipped && !(allowSecret && skipped === "secret")) {
        reasons[skipped] = (reasons[skipped] || 0) + 1;
        if (skipped === "ignored") {
          const rule = contextSkipRuleName(path);
          if (rule && ruleSet.size < 24) ruleSet.add(rule);
        }
        return;
      }
      noteFile(file);
      chosen.push(file);
      bytes += file.size || 0;
    };
    if (total > 2500) {
      page.busy = true;
      while (index < total) {
        const end = Math.min(index + 2500, total);
        for (; index < end; index++) await take(list[index]);
        progress.counting = { done: index, total, kept: chosen.length, bytes };
        if (index < total && index % 5000 === 0) {
          applyUploadMeta(true);
          await saveUploadFiles(s.kind, list, [...chosen], true, {
            index,
            total,
            bytes,
            reasons: { ...reasons },
            rules: [...ruleSet],
            baseEntries,
            dupEntries,
          });
          save().catch(() => {});
        }
        if (Date.now() - drawn >= 250 || index === total) {
          drawn = Date.now();
          render();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (stopCounting && index < total) {
          progress.pausedScan = {
            kind,
            list,
            index,
            chosen: [...chosen],
            bytes,
            reasons: { ...reasons },
            rules: [...ruleSet],
            baseEntries,
            dupEntries,
          };
          break;
        }
      }
    } else for (; index < total; index++) await take(list[index]);
    const stoppedEarly = index < total;
    if (!chosen.length && total > 0 && !stoppedEarly)
      throw new Error(globalThis.t.text("workbench.context-onboarding.no-supported-files-found"));
    applyUploadMeta(stoppedEarly);
    page.error = "";
    if (total > 2500) {
      progress.counting = { done: index, total, kept: chosen.length, bytes, saving: true };
      render();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await saveUploadFiles(s.kind, list, chosen, stoppedEarly, {
      index,
      total,
      bytes,
      reasons: { ...reasons },
      rules: [...ruleSet],
      baseEntries,
      dupEntries,
    });
  }
  function acceptUpload(el: UploadInput) {
    return runUploadCount(el, null);
  }

  return {
    acceptUpload,
    resume: (scan: Scan) => runUploadCount(null, scan),
    stop: () => {
      stopCounting = true;
    },
  };
}
export type Uploads = ReturnType<typeof createUploads>;
