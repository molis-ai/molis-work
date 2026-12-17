import { icon, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * 「记一句」 (111-3a; docs/design/whole-product `me`, `jot`): one sentence, ↵ keeps it, and beside it where it goes. The server draws the
 * field; the places are the plugins whose Manifest declares an entry that keeps a sentence (browser/jot.ts reads them when the field is used).
 */
const field = (options: { rows: number; placeholder: string; label: string }) =>
  `<textarea class="jot__text" rows="${options.rows}" data-jot-text data-fit data-mw-plain-input enterkeyhint="done" placeholder="${options.placeholder}" aria-label="${options.label}"></textarea>`;
const target = () => `<select class="jot__to" data-jot-to aria-label="${uiText("workbench.jot.to")}"></select>`;
const note = `<p class="jot__note" data-jot-note role="status"></p>`;

/** On the personal space's home: the line, where it goes, and files for the Shelf. */
export function renderJotLine(): string {
  const files = uiText.text("workbench.jot.files");
  return `<form class="jot jot--line" data-jot><div class="jot__row">${
    field({ rows: 1, placeholder: uiText("workbench.jot.placeholder"), label: uiText("workbench.jot.label") })}${target()}${
    renderButton({ label: files, variant: "ghost", size: "sm", icon: "folder", iconOnly: true, attrs: { title: files, "data-jot-files": true } })
  }<input type="file" multiple hidden data-jot-pick></div>${note}</form>`;
}

/** In a project, over the 项目 circle: the same sentence into the personal space, without going there. */
export function renderJotPanel(): string {
  const title = uiText("workbench.jot.panel-title");
  return `<form class="jot jot--panel" data-jot><div class="jot__head"><strong>${title}</strong>${target()}</div>${
    field({ rows: 3, placeholder: uiText("workbench.jot.panel-placeholder"), label: title })}${note}<small class="jot__hint">${uiText("workbench.jot.panel-hint")}</small></form>`;
}

/** The personal space's row in the 项目 panel, seen from a project: its other end opens the panel above. */
export const renderJotOpener = () => `<button class="project-panel-jot" type="button" data-bar-menu="jot">${icon("edit")}<span>${uiText("workbench.jot.label")}</span></button>`;
