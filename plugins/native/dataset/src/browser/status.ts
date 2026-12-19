import type { Dataset, DatasetPage } from "./types.js";

/** What the person sees of the open table's state, and what the Assistant is told about it. */
export function installStatus(page: DatasetPage): void {
  const { el, s, scope } = page;

  /** The table on screen, for the placement bar and the Assistant. */
  page.publishContext = () => {
    const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; version: number; title: string }; unsaved?: boolean } = {
      plugin_id: page.host.pluginId, surface_title: "Dataset",
    };
    if (s.selected) {
      context.object = { kind: "dataset", id: s.selected.id, version: s.selected.version, title: el.titleInput.value || s.selected.title };
      if (page.unsaved()) context.unsaved = true;
    }
    el.bench.setAttribute("data-assistant-context", JSON.stringify(context));
  };

  /** What a reload and the Assistant are told about the open table. The save line beside the title paints itself (editor.ts). */
  page.paintStatus = (record: Dataset) => {
    if (!scope.alive) return;
    if (s.selected && s.selected.id === record.id) page.publishContext();
    // The title, description and table save themselves, so a reload (a language switch) loses nothing there, unless a save failed.
    for (const box of el.workspace.querySelectorAll("[data-dataset-kept]")) box.toggleAttribute("data-draft-kept", !s.saveError);
  };
}
