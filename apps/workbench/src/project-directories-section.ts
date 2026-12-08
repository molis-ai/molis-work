import { t as uiText, escapeHtml, icon, renderButton, renderSettingRow, renderSettingsSection, renderStatusMark, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderWriteCheckersSection } from "./write-checkers-section.js";

type Say = (text: string, values?: Record<string, string | number>) => string;

/**
 * A project's 「目录」 in its settings (batch 113 D-10, the two-layer directory model): the folders linked to the project, as many as the
 * person likes, each one read-only or read-write by one switch, removable, or made the default working directory; the one default working
 * directory, where a task, a terminal or a write that names no folder goes (the default location until another is chosen, and made only
 * when it is first used); and under a folder, which folder of another device it is read for, to change or unlink. The host writes every
 * sentence here, in the page's language, as `data-say` and as `<template>`s whose `[data-text]` parts the page program
 * (src/browser/project-directories.ts) fills with `textContent`, so a folder's name is never read as markup. The same section draws on
 * its own settings page and in the workbench's settings, which loads it from that page.
 */
export function renderProjectDirectoriesSection(readText: Say, prefix: string): string {
  const say = escapeHtml(JSON.stringify({
    loading: uiText.text("workbench.project-directories-section.reading-folders"),
    failed: uiText.text("workbench.project-directories-section.couldn-t-change-folders"),
    stale: uiText.text("workbench.project-directories-section.folders-were-just-changed-elsewhere"),
    added: uiText.text("workbench.project-directories-section.name-added"),
    removed: uiText.text("workbench.project-directories-section.name-removed-nothing-disk-changes"),
    read_write: uiText.text("workbench.project-directories-section.name-now-read-write"),
    read_only: uiText.text("workbench.project-directories-section.name-now-read-only"),
    default_now: uiText.text("workbench.project-directories-section.default-now-name"),
    repaired: uiText.text("workbench.project-directories-section.found-name-again"),
    mapped: uiText.text("workbench.project-directories-section.now-read-name-references-read-there-their-paths"),
    unmapped: uiText.text("workbench.project-directories-section.unlinked-these-references-back-folder-not-chosen-name"),
    remove_named: uiText.text("workbench.project-directories-section.remove-name"),
    access_named: uiText.text("workbench.project-directories-section.read-write-name"),
    default_named: uiText.text("workbench.project-directories-section.set-default-name"),
    change_named: uiText.text("workbench.project-directories-section.choose-another-folder-name"),
    unmap_named: uiText.text("workbench.project-directories-section.unlink-name"),
    default_name: uiText.text("workbench.project-directories-section.default-location"),
    source_folder: uiText.text("workbench.project-directories-section.folder-another-device"),
    source_former_default: uiText.text("workbench.project-directories-section.project-s-earlier-default-location"),
    stands: uiText.text("workbench.project-directories-section.stands-source"),
    instructions_on: uiText.text("workbench.project-directories-section.instructions-on"),
    instructions_off: uiText.text("workbench.project-directories-section.instructions-off"),
    instructions_default: uiText.text("workbench.project-directories-section.instructions-default"),
    instructions_unconfirmed: uiText.text("workbench.project-directories-section.instructions-unconfirmed"),
    confirmed: uiText.text("workbench.project-directories-section.confirmed-name-now-person-linked"),
    confirm_named: uiText.text("workbench.project-directories-section.confirm-link-name"),
    undo: uiText.text("workbench.project-directories-section.undo"),
  }));
  const button = (label: string, act: string, variant: "secondary" | "ghost" = "secondary", extra: Record<string, string | boolean> = {}) =>
    renderButton({ label, variant, size: "sm", attrs: { "data-act": act, ...extra } });
  // One folder: its glyph, name, marks, full path (cut, never wrapped; the whole path is its title), what is true of it now, its read-write
  // switch and its buttons. Not a setting row (a name, a sentence, one control): it is this page's own part (styles/project-directories.ts).
  const row = `<template data-pd="row"><div class="project-directory" data-directory-row>
      <span class="project-directory__glyph">${icon("folder")}</span>
      <span class="project-directory__copy">
        <strong class="project-directory__head"><span class="project-directory__name" data-text="name"></span><span class="project-directory__roles"><span class="mw-badge mw-badge--info" data-slot="badge" data-if="default">${uiText("workbench.project-directories-section.default-folder")}</span><span class="mw-badge mw-badge--neutral" data-slot="badge" data-if="read-only">${uiText("workbench.project-directories-section.read-only")}</span><span data-if="tool-brought">${renderStatusMark({ label: uiText.text("workbench.project-directories-section.tool-brought-pending"), tone: "attention" })}</span></span></strong>
        <span class="project-directory__path" data-text="path"></span>
        <span class="project-directory__note" data-if="tool-brought-note">${icon("circle-alert")}<span>${uiText("workbench.project-directories-section.tool-brought-consequence")}</span></span>
        <span class="project-directory__note is-warning" data-if="missing">${icon("circle-alert")}<span>${uiText("workbench.project-directories-section.can-t-find-folder-earlier-references-kept-read")}</span></span>
        <span class="project-directory__note" data-if="unmade">${icon("clock")}<span>${uiText("workbench.project-directories-section.not-made-yet-made-first-time-used-reads")}</span></span>
      </span>
      <div class="project-directory__acts">${button(uiText.text("workbench.project-directories-section.confirm-link"), "confirm-input", "secondary", { "data-if": "confirm-input" })}${button(uiText.text("workbench.project-directories-section.find-again"), "repair", "secondary", { "data-if": "repair" })}${button(uiText.text("workbench.project-directories-section.set-default"), "set-default", "secondary", { "data-if": "set-default" })}${renderSwitch({ label: uiText.text("workbench.project-directories-section.read-write"), className: "project-directory__access", attrs: { "data-act": "access" } })}${renderButton({ label: uiText.text("workbench.project-directories-section.remove"), variant: "ghost", size: "sm", icon: "trash", iconOnly: true, attrs: { "data-act": "remove", "data-if": "remove" } })}</div>
    </div></template>`;
  // Which folder of another device this one is read for (B1 ④): another folder picked in the system window, or unlink it.
  const link = `<template data-pd="link"><div class="project-directory-link" data-directory-link>
      ${icon("link")}<span class="project-directory-link__copy"><span data-text="stands"></span><small>${uiText("workbench.project-directories-section.every-reference-that-folder-read-here-its-path")}</small></span>
      <span class="project-directory-link__acts">${button(uiText.text("workbench.project-directories-section.use-another"), "map")}${button(uiText.text("workbench.project-directories-section.unlink"), "unmap", "ghost")}</span>
    </div></template>`;
  return `<section class="project-settings-page project-directories" data-project-directories data-directories-prefix="${escapeHtml(prefix)}" data-say="${say}">
      <header class="settings-page-heading"><h1>${uiText("workbench.project-directories-section.folders")}</h1><p>${uiText("workbench.project-directories-section.folders-intro")}</p></header>
      ${renderSettingsSection({ title: uiText.text("workbench.project-directories-section.linked-folders"), id: "project-directories-list", className: "settings-section", body: `
        <div data-directories-list></div>
        <form class="project-directories-add" data-directories-add>${renderSettingRow({
          name: uiText.text("workbench.project-directories-section.add-folder"), nameAttrs: { id: "project-directories-path-label" }, hint: uiText.text("workbench.project-directories-section.pick-folder-computer-enter-its-full-path"),
          control: `<input id="project-directories-path" name="path" required autocomplete="off" spellcheck="false" placeholder="/path/to/folder" aria-labelledby="project-directories-path-label">${button(uiText.text("workbench.project-directories-section.choose"), "pick")}${renderButton({ label: uiText.text("workbench.project-directories-section.add"), variant: "primary", size: "sm", type: "submit" })}`,
        })}</form>` })}
      ${renderSettingsSection({ title: uiText.text("workbench.project-directories-section.default-folder"), id: "project-directories-default", className: "settings-section", body: `
        ${renderSettingRow({
          name: uiText.text("workbench.project-directories-section.default-folder"), hint: uiText.text("workbench.project-directories-section.default-hint"), attrs: { "data-directories-default": true },
          detail: `<span class="project-directory__path" data-text="default"></span>`,
          control: button(uiText.text("workbench.project-directories-section.use-default-location"), "use-default-location", "secondary", { hidden: true }),
        })}
        ${renderSettingRow({
          name: uiText.text("workbench.project-directories-section.instructions"), hint: uiText.text("workbench.project-directories-section.instructions-help"), label: true, attrs: { "data-directories-instructions": true },
          detail: `<span class="project-directory__note" data-instructions-note hidden>${icon("circle-alert")}<span data-text="note"></span></span>`,
          control: renderSwitch({ attrs: { id: "project-directories-instructions", "data-directories-read-instructions": "" } }),
        })}` })}
      <p class="project-directories__status" data-directories-status role="status" aria-live="polite"></p>
      ${row}${link}
      ${renderWriteCheckersSection(readText)}
    </section>`;
}
