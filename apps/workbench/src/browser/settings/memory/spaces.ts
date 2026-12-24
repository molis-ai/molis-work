import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MemorySpaces } from "@molis-ai/molis-work-contracts/services/memory";
import { button, el, readText } from "./model.js";

/** A project the person can choose. */
export interface SpaceProject { project_id: string; display_name: string }
type Mode = "everywhere" | "personal" | "projects";
const MODES = {
  everywhere: "workbench.settings-memory.where-everywhere",
  personal: "workbench.settings-memory.where-personal",
  projects: "workbench.settings-memory.where-projects",
} as const;
const HINTS = {
  everywhere: "workbench.settings-memory.where-everywhere-hint",
  personal: "workbench.settings-memory.where-personal-hint",
  projects: "workbench.settings-memory.where-projects-hint",
} as const;
const modeOf = (spaces: readonly string[]): Mode =>
  spaces.includes(MEMORY_EVERYWHERE) ? "everywhere" : spaces.includes(PERSONAL_SPACE_PROJECT_ID) ? "personal" : "projects";

/** Where a memory is used, in the person's words. A project that is not in the list any more is said to be unavailable, never left out. */
export function spacesText(spaces: readonly string[], projects: readonly SpaceProject[]): string {
  const mode = modeOf(spaces);
  if (mode !== "projects") return readText(MODES[mode]);
  const names = spaces.map((id) => projects.find((project) => project.project_id === id)?.display_name ?? readText("common.text.unavailable"));
  return readText("workbench.settings-memory.where-in-projects", { projects: globalThis.listArg(names) });
}

export interface SpacesControl {
  readonly node: HTMLElement;
  /** `null`: 指定几个项目 is chosen and no project is ticked yet. */
  read(): MemorySpaces | null;
}
/** 哪里能用: everywhere, only in the personal space, or in the projects ticked. The one control for it; ticking another project adds a place, never a copy. */
export function spacesControl(value: readonly string[], projects: readonly SpaceProject[], changed?: () => void): SpacesControl {
  const node = el("fieldset", "mw-radio-group memory-spaces"), name = "memory-spaces-" + crypto.randomUUID();
  node.setAttribute("role", "radiogroup");
  node.append(el("legend", "skill-sr", readText("workbench.settings-memory.where-title")));
  const hint = el("p", "settings-muted memory-spaces-hint");
  const list = el("div", "memory-spaces-projects");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", readText(MODES.projects));
  let mode = modeOf(value);
  const ticked = new Set(mode === "projects" ? value : []);
  const paint = () => {
    list.hidden = mode !== "projects";
    hint.textContent = readText(mode === "projects" && !projects.length ? "workbench.settings-memory.where-no-project" : HINTS[mode]);
  };
  for (const one of ["everywhere", "personal", "projects"] as const) {
    const label = el("label", "mw-check-row");
    const radio = el("input", "mw-radio", null, { type: "radio", name, value: one, checked: one === mode });
    radio.addEventListener("change", () => { mode = one; paint(); changed?.(); });
    label.append(radio, el("span", "", readText(MODES[one])));
    node.append(label);
  }
  const missing = [...ticked].filter((id) => !projects.some((project) => project.project_id === id)).map((project_id) => ({ project_id, display_name: readText("common.text.unavailable") }));
  for (const project of [...projects, ...missing]) {
    const label = el("label", "mw-check-row");
    const box = el("input", "mw-check", null, { type: "checkbox", value: project.project_id, checked: ticked.has(project.project_id) });
    box.addEventListener("change", () => { if (box.checked) ticked.add(project.project_id); else ticked.delete(project.project_id); changed?.(); });
    label.append(box, el("span", "", project.display_name));
    list.append(label);
  }
  node.append(list, hint);
  paint();
  return {
    node,
    read: () => mode === "everywhere" ? [MEMORY_EVERYWHERE] : mode === "personal" ? [PERSONAL_SPACE_PROJECT_ID] : ticked.size ? [...ticked] : null,
  };
}

/** Asks where something is used. Resolves with the choice, or with nothing when the person leaves it. */
export function askSpaces(root: HTMLElement, options: { about: string; value: readonly string[]; projects: readonly SpaceProject[]; confirm: string }): Promise<MemorySpaces | undefined> {
  return new Promise((resolve) => {
    const dialog = el("dialog", "mw-dialog memory-spaces-dialog"), titleId = "memory-spaces-title-" + crypto.randomUUID();
    dialog.dataset.slot = "dialog";
    dialog.setAttribute("aria-labelledby", titleId);
    const form = el("form", "mw-form mw-dialog__shell", null, { method: "dialog" }), header = el("header", "mw-form__header"), heading = el("div"), body = el("div", "mw-form__body");
    heading.append(el("h2", "", readText("workbench.settings-memory.where-title"), { id: titleId }), el("p", "", options.about));
    header.append(heading);
    let chosen: MemorySpaces | undefined;
    const footer = el("footer", "mw-form__footer"), cancel = button(readText("workbench.settings-memory.cancel")), save = button(options.confirm, "mw-btn--primary");
    const control = spacesControl(options.value, options.projects, () => { save.disabled = !control.read(); });
    cancel.addEventListener("click", () => dialog.close());
    save.type = "submit";
    save.disabled = !control.read();
    form.addEventListener("submit", () => { chosen = control.read() ?? undefined; });
    footer.append(cancel, save);
    body.append(control.node);
    form.append(header, body, footer);
    dialog.append(form);
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("close", () => { dialog.remove(); resolve(chosen); });
    root.append(dialog);
    dialog.showModal();
    form.querySelector<HTMLInputElement>("input:checked")?.focus();
  });
}
