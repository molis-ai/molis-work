import { renderBadge } from "@molis-ai/molis-work-plugin-sdk/ui";
import { countOf } from "./authoring.js";
import { applyReplacements, placeholdersOf, syncPlaceholderField, triedNow, workshopOf, type Workshop } from "./editor.js";
import type { FieldName, WritingContext } from "./writing-context.js";
import { readText } from "./common.js";
import { sideMarkup, statusOf } from "./workshop.js";

export type EditorTyping = ReturnType<typeof editorTyping>;

/** Opening the form and what typing in it does: the fields change on the page alone until the person saves. */
export function editorTyping(c: WritingContext) {
  const { root, view } = c;

  function opened(open: Parameters<typeof workshopOf>[0], side?: "compare"): void {
    const workshop = workshopOf(open, open.scope === c.pageScope);
    if (side) { workshop.side = side; workshop.tab = side; }
    // Opened for one of the person's own Skills: closing it comes back to that Skill.
    const entry = open.skill_id ? c.ownSkills(open.scope).find(item => item.skill.ref.skill_id === open.skill_id) : undefined;
    if (entry && view.item !== entry.key) c.show(entry);
    view.asking = undefined; view.workshop = workshop; view.detail = true;
    c.draw("sk-title");
  }

  function redrawSide(w: Workshop): void {
    const side = root.querySelector<HTMLElement>("[data-sk-side]");
    if (!side || view.workshop !== w || side.contains(document.activeElement)) return;
    side.innerHTML = sideMarkup(w);
  }
  /** The bar's sentence follows the typing in place; the bar itself is not drawn again. */
  function noteTyped(w: Workshop): void {
    const status = root.querySelector<HTMLElement>("[data-sk-bar] [data-save-status]");
    if (status) status.textContent = statusOf(w).text;
    // The try's note that the form changed since is drawn once it is true, not on every key.
    if (w.trial && !triedNow(w) !== Boolean(root.querySelector("[data-sk-replay] > .sk-note"))) redrawSide(w);
  }

  function updateBodyCount(w: Workshop): void {
    const count = countOf(w.fields.body, c.limits);
    const shown = root.querySelector<HTMLElement>("[data-au-count] .mw-text-count__n");
    if (shown) {
      shown.textContent = count.text;
      shown.toggleAttribute("data-over", count.over);
    }
  }

  function typedField(w: Workshop, target: HTMLInputElement | HTMLTextAreaElement): void {
    const name = target.dataset.auField as FieldName;
    if (name === "description" || name === "when_not_to_use" || name === "body") {
      syncPlaceholderField(w, name, target.value);
    }
    w.fields[name] = target.value;
    if (w.errors[name]) {
      delete w.errors[name];
      target.removeAttribute("aria-invalid");
      root.querySelector(`[data-au-error="${name}"]`)?.remove();
    }
    if (name === "body") updateBodyCount(w);
    if (name === "name" && w.kind === "new") {
      const title = root.querySelector("#sk-title");
      if (title) title.textContent = w.fields.name.trim() || readText("workbench.skill-improve.title-new");
    }
    noteTyped(w);
  }
  /** A placeholder's own word: written into the fields in place, and how many are left. */
  function typedPlaceholder(w: Workshop, target: HTMLInputElement): void {
    applyReplacements(w, target.dataset.skPlaceholder!, target.value);
    for (const key of ["description", "when_not_to_use", "body"] as const) {
      const shown = root.querySelector<HTMLTextAreaElement>(`[data-au-field="${key}"]`);
      if (shown && shown.value !== w.fields[key]) shown.value = w.fields[key];
    }
    updateBodyCount(w);
    const left = placeholdersOf(w).filter(placeholder => !w.replacements[placeholder]).length;
    const title = root.querySelector<HTMLElement>(".mw-placeholders__title");
    const badge = title?.querySelector(".mw-badge");
    if (left && badge) badge.textContent = readText("workbench.skill-improve.placeholders-left", { n: left });
    else if (left && title) title.insertAdjacentHTML("beforeend", renderBadge({ label: readText("workbench.skill-improve.placeholders-left", { n: left }), tone: "neutral" }));
    else badge?.remove();
    noteTyped(w);
  }

  return { opened, typedField, typedPlaceholder };
}
