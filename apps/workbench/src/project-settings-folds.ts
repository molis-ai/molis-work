import { t as uiText, escapeHtml, renderButton, renderField, renderInput, renderSettingRow, renderSettingsSection, icon, renderStatusMark, renderSwitch, format, icon as uiIcon, renderAlert, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAlertDialog, renderDialog, renderInteractionOptions } from "@molis-ai/molis-work-design-system";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { renderPersonalCrossSpaceSection } from "./settings-authorizations.js";
import type { ProjectSettingsPage as ProjectSettingsFoldId } from "./platform-settings-registry.js";

/**
 * The after-write checkers below the workspaces (specs/prologue-adoption §6.0p.13): the host writes every sentence of this part of
 * the page, in the page's language, so the page program (src/browser/write-checkers.ts) carries none. What it shows more than once
 * is a `<template>` with `{name}` slots: it clones one and fills the slots with `textContent`, and a part that only applies
 * sometimes has `data-if`. The two dialogs are the catalog's own (`renderDialog`, `renderAlertDialog`); deleting asks in the
 * alert dialog, never the browser's `confirm()`.
 */
export function renderWriteCheckersSection(_L: Say): string {
  // Short sentences the program says about the whole part: reading, saved, nothing to show, stale, and the dialog titles.
  const say = JSON.stringify({
    loading: uiText.text("workbench.write-checkers-section.loading-after-write-checkers"), saved: uiText.text("workbench.write-checkers-section.after-write-checkers-saved"), none: uiText.text("workbench.write-checkers-section.link-folder-above-then-add-after-write-checks"),
    stale: uiText.text("workbench.write-checkers-section.these-checkers-were-changed-elsewhere-have-been-reloaded"), failed: uiText.text("workbench.write-checkers-section.after-write-checker-operation-failed"), gone: uiText.text("workbench.write-checkers-section.folder-no-longer-authorized"),
    add: uiText.text("workbench.write-checkers-section.add-checker"), edit: uiText.text("workbench.write-checkers-section.edit-checker"),
  });
  // A button of a group or a row: the visible word, and the name it is read out with (its checker or folder, by the slot).
  const act = (name: string, label: string, named: string, kind = "secondary", only = "") =>
    `<button class="mw-btn mw-btn--${kind}" type="button" data-act="${name}"${only} aria-label="${escapeHtml(named)}">${label}</button>`;
  const field = (label: string, hint: string | undefined, options: Parameters<typeof renderInput>[0]) => renderField({ label, hint, control: renderInput(options) });
  const cancel = (more: Record<string, boolean> = {}) => renderButton({ variant: "secondary", size: "md", label: uiText.text("common.control.cancel"), attrs: { "data-dialog-close": true, ...more } });
  const text = { autocomplete: "off", spellcheck: "false" };

  const group = `<template data-wc="group"><div>
      ${renderSettingRow({ name: "{folder}", nameAttrs: { role: "heading", "aria-level": 3 }, detail: `<span data-if="saved">${uiText("workbench.write-checkers-section.version-version")}</span><span data-if="unsaved">${uiText("workbench.write-checkers-section.not-saved-yet")}</span>`,
        control: act("add", uiText.text("workbench.write-checkers-section.add-checker"), uiText.text("workbench.write-checkers-section.add-checker-folder")) })}
      <p class="mw-field__hint" data-if="empty">${uiText("workbench.write-checkers-section.folder-has-no-after-write-checkers-configured-yet")}</p>
    </div></template>`;
  const row = `<template data-wc="row">${renderSettingRow({ name: "{name}", detail: `<code>{command}</code><span>${uiText("workbench.write-checkers-section.extensions-folder")}</span><span data-if="timed">${uiText("workbench.write-checkers-section.seconds-limit")}</span>`,
      control: `${act("edit", uiText.text("workbench.write-checkers-section.change"), uiText.text("workbench.write-checkers-section.edit-name"))}${act("up", uiText.text("workbench.write-checkers-section.move-up"), uiText.text("workbench.write-checkers-section.move-name-up"), "secondary", ' data-if="movable"')}${act("remove", uiText.text("common.control.delete"), uiText.text("workbench.write-checkers-section.delete-name"), "danger-outline")}` })}</template>`;
  const remove = `<template data-wc="remove">${renderAlertDialog({
    labelledBy: "write-checkers-remove-title", title: uiText.text("workbench.write-checkers-section.delete-checker-name"), closeLabel: uiText.text("common.control.close"),
    body: `<p>${escapeHtml(uiText.text("workbench.write-checkers-section.after-written-files-no-longer-checked"))}</p>`,
    footer: `${cancel({ autofocus: true })}${renderButton({ variant: "danger", size: "md", type: "submit", label: uiText.text("common.control.delete"), attrs: { value: "remove" } })}`,
  })}</template>`;
  const editor = renderDialog({
    labelledBy: "write-checkers-title", title: uiText.text("workbench.write-checkers-section.add-checker"), closeLabel: uiText.text("common.control.close"), className: "mw-dialog--form", attrs: { "data-wc": "dialog" },
    body: [
      field(uiText.text("workbench.write-checkers-section.name"), undefined, { name: "display_name", required: true, attrs: { autocomplete: "off", autofocus: true } }),
      field(uiText.text("workbench.write-checkers-section.program"), uiText.text("workbench.write-checkers-section.program-name-only-without-path"), { name: "executable", required: true, placeholder: "node", attrs: text }),
      field(uiText.text("workbench.write-checkers-section.arguments"), uiText.text("workbench.write-checkers-section.separate-spaces-quote-arguments-containing-spaces-inside-quotes"), { name: "args", required: true, placeholder: "--check {file}", attrs: text }),
      field(uiText.text("workbench.write-checkers-section.file-extensions"), uiText.text("workbench.write-checkers-section.separate-spaces-commas"), { name: "applies_to", required: true, placeholder: ".js .mjs", attrs: text }),
      field(uiText.text("workbench.write-checkers-section.run-folder"), uiText.text("workbench.write-checkers-section.path-relative-workspace-root-leave-empty-root"), { name: "cwd", placeholder: ".", attrs: text }),
      field(uiText.text("workbench.write-checkers-section.time-limit-seconds"), uiText.text("workbench.write-checkers-section.runner-default-deadline"), { name: "timeout_seconds", type: "number", attrs: { min: 0.001, step: "0.001" } }),
    ].join(""),
    footer: `<p class="form-error" data-wc="error" role="alert" hidden></p>${cancel()}${renderButton({ variant: "primary", size: "md", type: "submit", label: uiText.text("common.control.save") })}`,
  });
  // The dialog and the templates come first, so the status line stays the card's last child and the card's edge closes it.
  return renderSettingsSection({
    title: uiText.text("workbench.write-checkers-section.after-write-checks"), className: "settings-section", attrs: { "data-say": say, "data-write-checkers": true },
    body: `${editor}${group}${row}${remove}<p class="mw-settings-section__note">${uiText("workbench.write-checkers-section.after-agent-writes-file-first-checker-here-that")}</p><div data-wc="list"></div><p data-wc="status" role="status" aria-live="polite"></p>`,
  });
}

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
    read_failed: uiText.text("common.workspaces.couldn-t-read-project-s-folders"),
    retry: uiText.text("common.control.retry"),
    failed: uiText.text("workbench.project-directories-section.couldn-t-change-folders"),
    stale: uiText.text("workbench.project-directories-section.folders-were-just-changed-elsewhere"),
    path_changed: uiText.text("workbench.project-directories-section.path-changed"),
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

/** Standalone hub / embed fold stack. */
export type { ProjectSettingsFoldId };

export function renderProjectSharing(id: string, sharing: ProjectSettingsFoldProject["sharing"]): string {
  if (!sharing) return "";
  const role = sharing.role === "manager" ? uiText("workbench.sharing.manager") :
    sharing.role === "editor" ? uiText("workbench.sharing.editor") : uiText("workbench.sharing.viewer");
  return `<details class="settings-data-disclosure" data-project-sharing="${escapeHtml(id)}" data-team="${escapeHtml(sharing.teamId)}" data-readonly="${sharing.readOnly}"><summary><span class="setting-copy"><strong>${uiText("workbench.sharing.title")} · ${role}</strong></span>${icon("chevron-down")}</summary></details>`;
}

export interface ProjectSettingsFoldProject {
  sharing?: { teamId: string; role: import("@molis-ai/molis-work-contracts/platform/storage").ProjectRole; readOnly: boolean };
  project_id: string;
  display_name: string;
  database_path?: string;
  can_delete?: boolean;
  recycle_only?: boolean;
  plugin_requirements?: readonly { plugin_id: string; installed: boolean }[];
}

interface ProjectSettingsFoldContent {
  html?: string;
  embedSrc?: string;
}

interface ProjectSettingsFoldsPrimitives {
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: Extract<PluginIconName, "settings" | "book" | "shield" | "workflow" | "chevron-right" | "chevron-down" | "tree" | "plus">, className?: string): string;
  projectDeletionLabels?(projectId: string): readonly string[];
}

function renderMissingPlugins(project: ProjectSettingsFoldProject): string {
  const missing = (project.plugin_requirements ?? []).filter(plugin => !plugin.installed);
  if (!missing.length) return "";
  // A plugin's id has no place to break, so the row lets it break anywhere (`project-missing-plugin`) and never runs past the card.
  return renderSettingsSection({
    title: uiText.text("workbench.project-settings-folds.missing-plugins"), className: "settings-section", attrs: { "data-project-missing-plugins": true },
    body: missing.map(plugin => renderSettingRow({ name: plugin.plugin_id, className: "project-missing-plugin", hint: uiText.text("workbench.project-settings-folds.install-plugin-device-synced-content-kept"),
      control: renderStatusMark({ label: uiText.text("workbench.project-settings-folds.not-installed"), plain: true }) })).join(""),
  });
}

/**
 * The one question the dialog asks when the project's default location still has files (design 05-materials-directories, A3,
 * user 2026-11-08): the two option cards are the confirmation, so the checkbox goes while it shows. Hidden until delete-scope says
 * `has_files`; empty or unreadable folders are not asked about and stay (SSC-23).
 */
function renderDeleteOutputQuestion(project: ProjectSettingsFoldProject, { escapeHtml }: Pick<ProjectSettingsFoldsPrimitives, "readText" | "escapeHtml">): string {
  const id = `project-delete-output-${project.project_id}`;
  const options = [
    { value: "keep", label: uiText.text("workbench.project-settings-folds.delete-project-keep-files"), description: uiText.text("workbench.project-settings-folds.default-output-folder-stays-mac-after-deleting-ll") },
    { value: "delete", label: uiText.text("workbench.project-settings-folds.delete-project-files"), description: uiText.text("workbench.project-settings-folds.default-output-folder-goes-its-files-including-code") },
  ];
  return `<div class="project-delete-output" data-project-delete-output hidden><p class="project-delete-output__ask" id="${escapeHtml(id)}-label">${uiText("workbench.project-settings-folds.default-output-folder-still-has-files-what-should")}</p>${
    renderInteractionOptions(options, { id, labelledBy: `${id}-label` })}<p class="project-delete-output__say">${uiText("workbench.project-settings-folds.both-delete-project-good-can-t-be-undone")}</p></div>`;
}

/** The delete dialog of a project's settings: its question, the busy refusal's way out, and where kept files stay. */
function renderProjectDeleteDialog(project: ProjectSettingsFoldProject, primitives: ProjectSettingsFoldsPrimitives): string {
  const { escapeHtml } = primitives;
  const labels = format.list.text(primitives.projectDeletionLabels?.(project.project_id) ?? []);
  return `<dialog class="runtime-plan-dialog project-delete-dialog" data-project-delete-dialog aria-labelledby="project-delete-dialog-title-${escapeHtml(project.project_id)}" aria-describedby="project-delete-description-${escapeHtml(project.project_id)}">
    <form class="runtime-plan-shell" data-project-delete="${escapeHtml(project.project_id)}" data-project-directory-href="/">
      <header><div><h2 id="project-delete-dialog-title-${escapeHtml(project.project_id)}">${uiText("workbench.project-settings-folds.delete-project")}</h2><p translate="no" data-project-name-for="${escapeHtml(project.project_id)}">${escapeHtml(project.display_name)}</p></div></header>
      <div class="runtime-plan-body"><p id="project-delete-description-${escapeHtml(project.project_id)}">${uiText("workbench.project-settings-folds.delete-project-data")}</p><p class="mw-field__hint" data-project-delete-scope>${uiText("workbench.project-settings-folds.data-that-plugins-keep-project-deleted")}<br><span id="project-delete-owners-${escapeHtml(project.project_id)}" translate="no">${escapeHtml(labels)}</span></p>${renderDeleteOutputQuestion(project, primitives)}<label class="runtime-plan-confirm" data-project-delete-confirm><input type="checkbox" name="delete_confirmed"><span>${uiText("workbench.project-settings-folds.i-confirm-that-i-want-delete-project-understand")}</span></label>${renderAlert({
        title: uiText.text("workbench.project-settings-folds.these-files-can-t-be-deleted-cleanly-right"), tone: "warning", state: "answer", role: "alert", className: "project-delete-busy", attrs: { "data-project-delete-busy": true, hidden: true },
        body: uiText.text("workbench.project-settings-folds.project-still-has-tasks-running-queued-they-may"),
        actions: [{ label: uiText.text("workbench.project-settings-folds.keep-files-instead"), variant: "secondary", attrs: { "data-project-delete-keep-instead": true } }] })}<p class="settings-form-error" data-project-delete-error role="alert" hidden></p></div>
      <div class="runtime-plan-body project-delete-kept" data-project-delete-kept hidden><div class="project-delete-kept__box"><div class="project-delete-kept__title">${uiIcon("folder")}<span>${uiText("workbench.project-settings-folds.default-output-folder-stays-mac")}</span></div>
        <div class="project-delete-kept__path"><code data-project-delete-kept-path></code>${renderButton({ label: uiText.text("workbench.project-settings-folds.copy-location"), icon: "copy", variant: "secondary", size: "sm", attrs: { "data-project-delete-copy": true } })}</div></div>
        <p>${uiText("workbench.project-settings-folds.folder-named-project-s-number-molis-work-won")}</p></div>
      <footer data-project-delete-actions><button class="mw-btn mw-btn--secondary" type="button" data-project-delete-cancel autofocus>${uiText("common.control.cancel")}</button><button class="mw-btn mw-btn--danger project-delete-button" type="submit" disabled>${uiText("workbench.project-settings-folds.confirm-project-deletion")}</button></footer>
      <footer data-project-delete-done hidden><a class="mw-btn mw-btn--primary" href="/" data-project-delete-home>${uiText("workbench.project-settings-folds.back-projects")}</a></footer>
    </form>
  </dialog>`;
}

export function createProjectSettingsFolds(primitives: ProjectSettingsFoldsPrimitives) {
  const { escapeHtml, icon } = primitives;

  function projectKindLong(): string {
    return uiText.text("workbench.project-settings-folds.user-data-created-molis-work");
  }

  function renderFold(
    id: Exclude<ProjectSettingsFoldId, "general">,
    title: string,
    content: ProjectSettingsFoldContent,
    open: boolean,
  ): string {
    const embed = content.embedSrc ? ` data-settings-embed="${escapeHtml(content.embedSrc)}"` : "";
    const body = content.html ?? "";
    return `<details class="project-settings-fold mw-collapsible" data-settings-fold="${id}"${embed}${open ? " open" : ""}>
      <summary><strong>${title}</strong><span class="project-settings-fold-chevron">${icon("chevron-right")}</span></summary>
      <div class="project-settings-fold-body" data-settings-embed-target>${body}</div>
    </details>`;
  }

  function renderGeneralBody(project: ProjectSettingsFoldProject): string {
    const safe = escapeHtml(project.project_id);
    const storage = project.database_path
      ? `<dl class="project-manager-storage"><div><dt>${uiText("workbench.project-settings-folds.project-id")}</dt><dd>${safe}</dd></div><div><dt>${uiText("workbench.project-settings-folds.data-file")}</dt><dd>${escapeHtml(project.database_path)}</dd></div></dl>`
      : "";
    return `<section class="project-settings-identity" data-settings-fold="general">
      <form class="inline-settings-form" data-project-rename="${safe}" data-project-observed-name="${escapeHtml(project.display_name)}">
        <label>${uiText("workbench.project-settings-folds.project-name")}<input name="display_name" type="text" value="${escapeHtml(project.display_name)}" required></label>
        <button class="mw-btn mw-btn--primary" type="submit">${uiText("workbench.project-settings-folds.save-name")}</button>
        <p class="settings-form-error" role="alert" hidden></p>
      </form>
      ${storage ? `<details class="form-disclosure"><summary>${uiText("workbench.project-settings-folds.local-data-location")}</summary>${storage}</details>` : ""}
    </section>`;
  }

  function renderGeneralPage(project: ProjectSettingsFoldProject, extra = ""): string {
    const canRename = !project.sharing || project.sharing.role === "manager" && !project.sharing.readOnly;
    const safe = escapeHtml(project.project_id);
    const personal = project.project_id === PERSONAL_SPACE_PROJECT_ID;
    return `<section class="project-settings-page" data-project-pane="${safe}" data-settings-panel="general">
      <header class="settings-page-heading"><h1>${uiText("workbench.project-settings-folds.general")}</h1><p>${personal ? uiText("workbench.settings-navigation.personal-space") : uiText("workbench.project-settings-folds.manage-project-name-data-stored-device")}</p></header>
      ${renderSettingsSection({ className: "settings-section", attrs: { "aria-label": uiText.text("workbench.project-settings-folds.project-information") }, body: `
        ${renderProjectSharing(project.project_id, project.sharing)}
        ${personal ? "" : canRename ? `<form class="project-name-form" data-project-rename="${safe}" data-project-observed-name="${escapeHtml(project.display_name)}">${renderSettingRow({
          name: uiText.text("workbench.project-settings-folds.project-name"), nameAttrs: { id: "project-display-name-label" }, hint: uiText.text("workbench.project-settings-folds.shown-project-lists-navigation-workspace"),
          detail: `<small class="settings-form-error" role="alert" hidden></small>`,
          control: `<input id="project-display-name" name="display_name" type="text" value="${escapeHtml(project.display_name)}" required aria-labelledby="project-display-name-label"><button class="mw-btn mw-btn--secondary" type="submit">${uiText("workbench.project-settings-folds.save-name")}</button>`,
        })}</form>` : renderSettingRow({ name: uiText.text("workbench.project-settings-folds.project-name"), control: escapeHtml(project.display_name) })}
        <details class="settings-data-disclosure"><summary><span class="setting-copy"><strong>${uiText("workbench.project-settings-folds.local-data")}</strong><span>${uiText("workbench.project-settings-folds.view-project-id-database-location")}</span></span>${icon("chevron-down")}</summary><dl class="settings-data-list"><div><dt>${uiText("workbench.project-settings-folds.project-id")}</dt><dd>${safe}</dd></div>${project.database_path ? `<div><dt>${uiText("workbench.project-settings-folds.data-file")}</dt><dd>${escapeHtml(project.database_path)}</dd></div>` : ""}</dl></details>
        <a class="project-scene-link" href="${escapeHtml("/projects/" + encodeURIComponent(project.project_id) + "/onboarding?scene")}">${renderSettingRow({
          name: uiText.text("workbench.scene.title"), control: icon("chevron-right"),
        })}</a>` })}
      ${renderMissingPlugins(project)}
      ${renderSettingsSection({ className: "settings-section", attrs: { "data-project-runtime": true, "data-runtime-prefix": `/projects/${encodeURIComponent(project.project_id)}`, hidden: true }, body: renderSettingRow({
        name: uiText.text("workbench.project-settings-folds.agent-runtime"), nameAttrs: { id: "project-runtime-label" }, hint: uiText.text("workbench.project-settings-folds.which-runtime-project-s-new-sessions-run-default"),
        detail: `<small class="settings-form-error" role="alert" hidden></small>`, control: `<select id="project-runtime" aria-labelledby="project-runtime-label"></select>`,
      }) })}
      ${personal ? "" : renderSettingsSection({ title: uiText.text("workbench.project-settings-folds.project-management"), className: "settings-section settings-project-maintenance", body: renderRemoval(project) })}
      ${extra}
    </section>`;
  }

  function renderRemoval(project: ProjectSettingsFoldProject, includeDialog = true): string {
    if (project.can_delete === false) return `<p class="mw-field__hint">${uiText("workbench.project-settings-folds.deletion-denied")}</p>`;
    if (project.recycle_only) return `<div class="project-manager-danger">
      <p class="mw-field__hint">${uiText("workbench.project.error.cloud-recycle")}</p>
      <a class="mw-btn mw-btn--secondary" href="/settings/sync">${uiText("workbench.project-settings-folds.open-sync")}</a>
    </div>`;
    return `<section class="project-manager-danger">
      <button class="mw-btn mw-btn--danger-outline" type="button" data-project-delete-open>${uiText("workbench.project-settings-folds.delete-project")}</button>
    </section>${includeDialog ? renderProjectDeleteDialog(project, primitives) : ""}`;
  }

  function renderProjectSettingsHero(
    project: ProjectSettingsFoldProject,
    options: { headingTag?: "h1" | "h2"; showOpenTree?: boolean; hint?: string } = {},
  ): string {
    const headingTag = options.headingTag ?? "h2";
    const safe = escapeHtml(project.project_id);
    const href = `/projects/${encodeURIComponent(project.project_id)}`;
    const open = options.showOpenTree === false
      ? ""
      : `<a class="mw-btn mw-btn--primary" href="${href}/">${icon("tree")}<span>${uiText("workbench.project-settings-folds.open-workbench")}</span></a>`;
    const title = `<${headingTag} id="project-pane-title-${safe}" data-project-name-for="${safe}">${escapeHtml(project.display_name)}</${headingTag}>`;
    return `<header class="project-manager-hero">
      <div>
        ${options.hint ? `<div class="settings-heading-title">${title}${options.hint}</div>` : title}
        <p>${projectKindLong()}</p>
      </div>
      ${open}
    </header>`;
  }

  function renderProjectSettingsStack(
    project: ProjectSettingsFoldProject,
    options: {
      open?: ProjectSettingsFoldId;
      general: ProjectSettingsFoldContent;
      guidance: ProjectSettingsFoldContent;
      rules: ProjectSettingsFoldContent;
      headingTag?: "h1" | "h2";
      showOpenTree?: boolean;
      includeDeleteDialog?: boolean;
    },
  ): string {
    const open = options.open ?? "general";
    const identity = options.general.html ?? renderGeneralBody(project);
    const stack = `<div class="project-settings-document">
      ${renderProjectSettingsHero(project, { headingTag: options.headingTag, showOpenTree: options.showOpenTree })}
      ${identity}
      <div class="project-settings-stack mw-accordion" data-slot="accordion" role="region" aria-label="${uiText("workbench.project-settings-folds.project-settings")}">
        ${renderFold("guidance", uiText.text("workbench.project-settings-folds.project-guidance"), options.guidance, open === "guidance")}
        ${renderFold("rules", uiText.text("workbench.project-settings-folds.work-rules"), options.rules, open === "rules")}
      </div>
      ${renderRemoval(project, options.includeDeleteDialog)}
    </div>`;
    return stack;
  }

  return {
    renderGeneralBody,
    renderGeneralPage,
    renderRemoval,
    renderProjectSettingsHero,
    renderProjectSettingsStack,
  };
}

/** Shared General page body for both standalone/embed project settings and the workbench shell preset. */
export function renderProjectGeneralSection(
  folds: { renderGeneralPage(project: ProjectSettingsFoldProject, extra?: string): string },
  project: ProjectSettingsFoldProject,
): string {
  return folds.renderGeneralPage(
    project,
    project.project_id === PERSONAL_SPACE_PROJECT_ID ? renderPersonalCrossSpaceSection() : "",
  );
}
