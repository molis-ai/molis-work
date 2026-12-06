import { redrawKeepingFocus } from "./editor.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Dataset, DatasetPage, Failure } from "./types.js";

export function installEvents(page: DatasetPage): void {
  const { s, scope } = page;
  const options = { signal: scope.signal };
  const reload = () => void page.loadList().catch((error: unknown) => page.showNote(messageOf(error), true));
  if (page.host.onRefresh) scope.own(page.host.onRefresh(async ({ target, signal }) => {
    const selected = s.selected, epoch = s.editorSeq, edits = s.editRev;
    await page.loadList(signal);
    const clean = () => !signal.aborted && epoch === s.editorSeq && s.selected === selected && edits === s.editRev
      && s.editRev === s.savedRev && !s.saveError && !s.saveRun && !s.busy;
    if (!selected || !clean() || target?.subjects?.length && !target.subjects.some(subject => subject.kind === "dataset" && subject.id === selected.id)) return;
    try {
      const { dataset } = await page.request<{ dataset: Dataset }>("GET", `${page.api}/${encodeURIComponent(selected.id)}`, undefined, signal);
      if (!clean()) return;
      if (s.read?.version !== dataset.version || s.read.artifact_version !== dataset.artifact_version) {
        s.read = dataset;
        page.remember(dataset, false);
        redrawKeepingFocus(page, dataset);
        page.el.titleInput.value = dataset.title;
        page.el.descInput.value = dataset.description;
      }
      await page.loadVersions(selected.id, signal);
    } catch (error) {
      if (clean() && (error as Failure).code === "dataset.not_found") page.closeEditor();
      else throw error;
    }
  }));
  window.addEventListener("molis:placement-changed", event => {
    const change = (event as CustomEvent<{ mode?: string; from?: { kind: string; id: string } }>).detail;
    if (change?.mode === "move" && change.from?.kind === "dataset" && change.from.id === s.selected?.id) page.closeEditor();
  }, options);
  document.addEventListener("molis-work:model-ready", reload, options);
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && (s.saveError || s.editRev > s.savedRev)) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, options);
}
