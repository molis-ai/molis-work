import type { Ppt, PptPage } from "./types.js";

const uiText = globalThis.t;

/** What the person sees of the open deck's state, and what the Assistant is told about it. */
export function installStatus(page: PptPage): void {
  const { el, s } = page;

  /** The deck on screen, for the placement bar and the Assistant: identity, version, unsaved edits. */
  page.publishContext = () => {
    const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; version: number; title: string }; unsaved?: boolean } = {
      plugin_id: page.host.pluginId, surface_title: "PPT",
    };
    if (s.selected) {
      context.object = { kind: "presentation", id: s.selected.id, version: s.selected.version, title: el.titleInput.value || s.selected.title };
      if (page.unsaved()) context.unsaved = true;
    }
    el.bench.setAttribute("data-assistant-context", JSON.stringify(context));
  };

  /** How many slides there are, and what a reload and the Assistant are told. The save line beside the title paints itself (editor.ts). */
  page.paintStatus = (record: Ppt) => {
    // The deck's fields save themselves, so a reload (a language switch) loses nothing there, unless a save failed.
    el.workspace.querySelector("[data-ppt-kept]")?.toggleAttribute("data-draft-kept", !s.saveError);
    const count = (record.slides || []).length;
    if (el.slideCount) { el.slideCount.textContent = String(count); el.slideCount.title = uiText.text("ppt.slides.count", { count }); }
    if (s.selected && s.selected.id === record.id) page.publishContext();
  };
}
