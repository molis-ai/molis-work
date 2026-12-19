import type { Dataset, DatasetPage, Failure } from "./types.js";

export function installEvents(page: DatasetPage): void {
  const { s, scope } = page;
  const options = { signal: scope.signal };
  const reload = () => void page.loadList().catch((error: unknown) => page.showFailure(error));
  if (page.host.onRefresh) scope.own(page.host.onRefresh(async ({ target, signal }) => {
    const selected = s.selected, epoch = s.editorSeq, edits = s.editRev;
    await page.loadList(signal);
    const clean = () => !signal.aborted && epoch === s.editorSeq && s.selected === selected && edits === s.editRev && !page.unsaved() && !s.saveRun;
    if (!selected || !clean() || target?.subjects?.length && !target.subjects.some(subject => subject.kind === "dataset" && subject.id === selected.id)) return;
    try {
      const { dataset } = await page.request<{ dataset: Dataset }>("GET", `${page.api}/${encodeURIComponent(selected.id)}`, undefined, signal);
      if (!clean()) return;
      if (s.read?.version !== dataset.version) page.bringIn(dataset);
      await page.loadVersions(selected.id, signal);
    } catch (error) {
      if (clean() && (error as Failure).code === "dataset.not_found") page.closeEditor();
      else throw error;
    }
  }));
  // Before the bar moves this table, store what has been typed. A failed save cancels the move.
  window.addEventListener("molis:placement-flush", event => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail?.mode === "move" && detail.object?.kind === "dataset" && s.selected?.id === detail.object.id) detail.settle?.push(page.save());
  }, options);
  window.addEventListener("molis:placement-changed", event => {
    const change = (event as CustomEvent<{ mode?: string; from?: { kind: string; id: string } }>).detail;
    if (change?.mode === "move" && change.from?.kind === "dataset" && change.from.id === s.selected?.id) page.closeEditor();
  }, options);
  document.addEventListener("molis-work:model-ready", reload, options);
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && page.unsaved()) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, options);
}
