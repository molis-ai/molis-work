import { readFileSync } from "node:fs";
import { icon, renderNote, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CHARACTER_IMPORT_RUNTIMES } from "@molis-ai/molis-work-contracts/modules/characters";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { AgentDisplayModel } from "../settings-view.js";
import { creationDetail, creationOptions, scopeChoice } from "./creation.js";
import { ROLE_CREATION_STYLES } from "./creation-styles.js";
import { scriptJson } from "../plugin-directory.js";

/**
 * The browser program of 角色: TypeScript in `src/browser/characters/` (tsconfig.browser.json), bundled by esbuild into
 * `dist/characters-client.js` when the package builds. The Host serves it at `CHARACTERS_CLIENT_PATH`, and the
 * settings loader below fetches it when Settings › 角色 or 项目设置 › 角色 shows (it is no longer a stage surface).
 */
let client: string | null = null;
export function renderMolisWorkCharactersClientScript(): string {
  return client ??= readFileSync(new URL("../characters-client.js", import.meta.url), "utf8").trim();
}

/** What every settings page carries for Settings › 角色 (`src/browser/characters/loader.ts`): it adds the program when a page shows it. */
export const CHARACTERS_SETTINGS_LOADER_SCRIPT = readFileSync(new URL("../../dist/characters-loader.js", import.meta.url), "utf8").trim();

/**
 * Role settings (docs/design/role-scope, plan C): a roster, an in-place editor, insets that open under
 * what opened them, and the import and run dialogs. Every control is the board's; the source ladder and the note are its parts
 * (SOURCE_LADDER_STYLES). Tokens only.
 */
export const CHARACTERS_STYLES = `
  ${ROLE_CREATION_STYLES}
  .settings-content > .roles-page, .desktop-work-surface.roles-page { display: block; width: 100%; max-width: 760px; margin-inline: auto; }
  .desktop-work-surface.roles-page[hidden] { display: none; }
  .roles-page { container: plugin-stage / inline-size; }
  .roles-page .settings-heading p, .roles-hint { text-wrap: pretty; }
  .roles-hint { margin: 4px 0 12px; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .roles-page .mw-settings-section__head { flex-wrap: wrap; gap: 8px 12px; }
  .roles-page .mw-settings-section__head > h2 { margin: 0 auto 0 0; }
  .roles-page .mw-settings-section__head > :not(h2) { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .roles-page .mw-settings-section__rows > .mw-alert { margin: 12px 0; }
  /* POLISH-30: what a section's card starts or ends with keeps clear of the card's edge. */
  .roles-page .mw-settings-section__rows > .roles-hint { margin: 0; padding: 12px 0 8px; }
  .roles-page .mw-settings-section__rows > :is(.roles-builtin-list, .roles-inset):last-child { margin-bottom: 0; padding-bottom: 8px; }
  .roles-page .mw-alert .mw-alert__actions { margin-top: 8px; }
  .roles-ladder { padding: 4px 0 12px; }
  /* The name and its facts keep a readable width; when the row's actions do not fit beside them, they wrap under it, right-aligned. */
  /* A role is this page's own row (an avatar, a name with its mark, a state, several actions), on a setting row's height, padding and line. */
  .roles-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; min-width: 0; min-height: 60px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); box-sizing: border-box; }
  .roles-row .settings-record-title { display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1 1 14rem; }
  .roles-row .settings-record-title h3 { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; font-size: 14px; overflow-wrap: anywhere; }
  .roles-row .settings-record-title p { margin: 2px 0 0; color: var(--muted); font-size: 12px; }
  .roles-row .mw-avatar { flex: none; width: 32px; height: 32px; font-size: 13px; }
  .roles-row__acts { display: flex; flex: none; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; max-width: 100%; margin-left: auto; }
  .roles-row:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: var(--r-row, 10px); }
  .roles-row:focus:not(:focus-visible) { outline: none; }
  .roles-row.is-flash { animation: roles-flash var(--dur-reveal) var(--ease-standard); }
  @keyframes roles-flash { from { background: var(--accent-soft); } }
  .roles-inset { margin: 8px 0 12px; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--surface-soft); animation: craft-drop var(--dur-move) var(--ease-standard); }
  .mw-alert .roles-inset { margin-bottom: 0; background: var(--paper); }
  .roles-inset__title { margin: 0 0 8px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .roles-inset__title:focus { outline: none; }
  .roles-inset .roles-row { min-height: 0; padding: 8px 0; }
  .roles-inset__end { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 8px; }
  .roles-fact { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 6px 0; font-size: 13px; }
  .roles-fact + .roles-fact { border-top: 1px solid var(--line); }
  .roles-fact > :last-child { color: var(--muted); font-size: 12px; text-align: end; }
  .roles-diff { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
  .roles-diff section { min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--surface-soft); }
  .roles-diff h4 { margin: 0 0 6px; color: var(--muted); font-size: 12px; font-weight: var(--weight-control); }
  .roles-diff p { margin: 0; font-size: 13px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
  .roles-more { position: relative; display: inline-flex; }
  .roles-more .mw-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 20; min-width: 12rem; animation: craft-drop var(--dur-move) var(--ease-standard); }
  .roles-notice { position: sticky; bottom: 12px; z-index: 3; width: fit-content; max-width: 100%; margin: 12px auto 0; padding: 8px 14px; border-radius: 10px; background: var(--action); color: var(--action-ink); font-size: 12px; box-shadow: var(--shadow-soft, var(--shadow)); }
  .roles-notice:empty { display: none; }
  .roles-notice .mw-btn { color: inherit; }
  .roles-builtin-list { display: grid; gap: 2px; }
  .characters-row { display: grid; grid-template-columns: minmax(0, 1fr) auto 14px; align-items: center; gap: 12px; min-height: 48px; padding: 8px 10px; border-radius: 10px; color: var(--ink); text-decoration: none; transition: background-color var(--dur-hover) var(--ease-quint); }
  .characters-row:hover, .characters-row:focus-visible { background: var(--nav-hover); }
  .characters-row:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .characters-row-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .characters-row-copy strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .characters-row-copy small { font-size: 12px; color: var(--muted); }
  .characters-row-meta { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; }
  .characters-row-chevron { width: 14px; height: 14px; color: var(--faint); }
  .characters-tag { max-width: 100%; padding: 1px 8px; border-radius: 6px; box-shadow: 0 0 0 1px var(--line); color: var(--ink-soft); font-size: 11px; line-height: 18px; white-space: normal; overflow-wrap: anywhere; }
  .characters-tag--quiet { color: var(--muted); }

  .characters-group-label { margin: 12px 10px 4px; font-size: 12px; font-weight: 500; color: var(--muted); }
  @container plugin-stage (max-width: 760px) { .characters-row { grid-template-columns: minmax(0, 1fr) 14px; } .characters-row-meta { grid-column: 1; justify-content: flex-start; } .characters-row-chevron { grid-row: 1; grid-column: 2; } }
  .roles-link { color: var(--accent-strong); font-size: 12px; text-underline-offset: 3px; }
  .roles-inline { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .roles-drawer .mw-drawer__shell { display: flex; flex-direction: column; }
  .roles-drawer__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .roles-drawer__body { display: flex; flex-direction: column; gap: 20px; }
  .roles-dsec { display: grid; gap: 8px; min-width: 0; }
  .roles-dsec[hidden] { display: none; }
  .roles-dsec__head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 28px; }
  .roles-dsec__head h3, .roles-dsec > h3 { margin: 0 auto 0 0; font-size: 13px; font-weight: var(--weight-title); }
  .roles-field { display: block; }
  .roles-field[hidden] { display: none; }
  .roles-field__k { display: block; margin-bottom: 4px; color: var(--muted); font-size: 12px; }
  .roles-field :is(input, textarea) { width: 100%; }
  .roles-drawer__notice { margin: 0; padding: 8px 20px; border-top: 1px solid var(--line); color: var(--red, var(--ink)); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
  .roles-drawer__notice[data-tone="info"] { color: var(--ink-soft); }
  .roles-drawer__notice:empty { display: none; }
  .roles-drawer__foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; border-top: 1px solid var(--line); padding-top: 12px; }
  .roles-drawer__foot.is-asking { background: color-mix(in srgb, var(--amber) 8%, var(--paper)); }
  .roles-impact { display: flex; align-items: flex-start; gap: 6px; flex: 1 1 100%; margin: 0; color: var(--ink-soft); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
  .roles-impact svg { flex: none; width: 13px; height: 13px; margin-top: 2px; color: var(--muted); }
  .roles-where { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .roles-where__k { color: var(--muted); font-size: 12px; }
  .roles-btns { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
  .roles-ask { display: grid; gap: 4px; width: 100%; animation: craft-rise var(--dur-move) var(--ease-standard); }
  .roles-ask__title { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--ink); font-size: 13px; font-weight: var(--weight-title); }
  .roles-ask__title:focus { outline: none; }
  .roles-ask__title:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; border-radius: 4px; }
  .roles-ask__title svg { flex: none; width: 16px; height: 16px; color: var(--amber); }
  .roles-ask__body { margin: 0 0 8px 24px; color: var(--ink-soft); font-size: 12px; line-height: 1.6; }
  @media (pointer: coarse) {
    .roles-drawer .roles-link { display: inline-flex; align-items: center; min-height: 44px; }
  }
  @media (prefers-reduced-motion: reduce) { .roles-inset, .roles-more .mw-menu, .roles-ask, .roles-row.is-flash { animation: none; } }
  @container plugin-stage (max-width: 759px) { .roles-diff { grid-template-columns: minmax(0, 1fr); } }
  @container plugin-stage (max-width: 599px) { .roles-btns { width: 100%; justify-content: flex-end; } }
  dialog.characters-import-dialog { width: min(62rem, calc(100% - 32px)); }
  .characters-dialog { width: min(42rem, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; }
  .characters-dialog .mw-form__body { display: flex; flex-direction: column; gap: 16px; }
  .characters-dialog label { display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
  .characters-dialog textarea { width: 100%; min-height: 110px; }
  .characters-dialog p { font-size: 12px; color: var(--muted); }
  .characters-dialog pre { white-space: pre-wrap; overflow-wrap: anywhere; font-family: inherit; line-height: 1.65; max-height: 45vh; overflow: auto; }
  .characters-sources:not([hidden]) { display: flex; flex-wrap: wrap; gap: 8px; }
  .characters-sources button { white-space: normal; text-align: left; }
  .characters-sources button[aria-pressed="true"] { border-color: var(--accent); background: var(--nav-active); }
  .characters-import-item { padding: 12px 0; border-top: 1px solid var(--line); }
  .characters-import-item > label { flex-direction: row; align-items: center; color: var(--ink); }
  .characters-import-item small { display: block; overflow-wrap: anywhere; color: var(--muted); margin: 4px 0; }
  .characters-import-item pre { background: var(--paper); padding: 12px; font: 12px/1.65 ui-monospace, monospace; }
  .characters-location { font-size: 12px; }
  .characters-location label { margin-top: 12px; }
  .characters-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .characters-run-modes { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 24px; }
  .characters-run-modes > section { min-width: 0; border-top: 1px solid var(--line); padding-top: 12px; }
  .characters-run-modes select { max-width: 100%; }
  .characters-run-modes h3 { font-size: 15px; margin: 8px 0; }
  [data-character-source-files] details { font-size: 12px; margin: 8px 0; }
  [data-character-source-files] pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 22rem; overflow: auto; font-size: 12px; line-height: 1.65; }
  .characters-terminal { height: 420px; min-width: 0; overflow: hidden; position: relative; background: var(--paper); }
  .characters-terminal .tui-xterm { position: absolute; inset: 0; }
  .characters-terminal-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; min-width: 0; font-size: 12px; }
  .characters-terminal-toolbar > span { min-width: 0; overflow-wrap: anywhere; }
  [data-character-native-runs] { display: flex; gap: 8px; flex-wrap: wrap; }
  @container plugin-stage (max-width: 640px) { .characters-run-modes { grid-template-columns: 1fr; } .characters-terminal { height: 350px; } }
`;

const RUNTIME_OPTIONS = CHARACTER_IMPORT_RUNTIMES.map(id => `<option value="${id}">${externalTool(id).display_name}</option>`).join("");

export const renderCharacterImport = () => `
  <dialog class="mw-dialog mw-dialog--form characters-dialog characters-import-dialog" data-character-import-dialog aria-labelledby="character-import-heading">
    <div class="mw-form mw-dialog__shell"><header class="mw-form__header"><h2 id="character-import-heading">${uiText("workbench.characters.import-title")}</h2><p>${uiText("workbench.characters.import-about")}</p></header>
    <section class="mw-form__body">
      <details class="characters-location mw-disclosure"><summary>${uiText("workbench.characters.import-location")}</summary><label>${uiText("workbench.characters.agent-label")}<select class="mw-input" data-character-import-runtime><option value="">${uiText("workbench.characters.auto-discover")}</option>${RUNTIME_OPTIONS}</select></label><label>${uiText("workbench.characters.config-dir")}<input class="mw-input" data-character-import-config placeholder="${uiText("workbench.characters.config-example")}"></label><label>${uiText("workbench.characters.project-dir")}<input class="mw-input" data-character-import-project placeholder="${uiText("workbench.characters.project-rules-only")}"></label></details>
      <button class="mw-btn mw-btn--secondary" type="button" data-character-scan>${uiText("workbench.characters.rescan")}</button>
      <div class="characters-sources" data-character-sources aria-label="${uiText("workbench.characters.found-local-agents")}"></div>
      <div data-character-import-preview></div><p class="characters-hint" role="status" data-character-import-notice></p>
      <p class="characters-hint" role="status" data-character-import-changed hidden>${uiText("workbench.characters.import-location-changed")}</p>
    </section><footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-character-import-close>${uiText("common.control.cancel")}</button><button class="mw-btn mw-btn--primary" type="button" data-character-import-confirm disabled>${uiText("workbench.characters.import")}</button></footer></div>
  </dialog>
  <dialog class="mw-dialog mw-dialog--form characters-dialog" data-character-run-dialog aria-labelledby="character-run-heading">
    <div class="mw-form mw-dialog__shell"><header class="mw-form__header"><h2 id="character-run-heading">${uiText("workbench.characters.use")}</h2><p data-character-run-title></p></header><section class="mw-form__body">
      <label>${uiText("workbench.characters.task")}<textarea class="mw-input" data-character-run-task rows="4" placeholder="${uiText("workbench.characters.task-example")}"></textarea></label>
      <div class="characters-run-modes"><section><h3>${uiText("workbench.characters.internal")}</h3><p>${uiText("workbench.characters.internal-hint")}</p><p data-character-internal-status></p><button class="mw-btn mw-btn--primary" type="button" data-character-run-internal>${uiText("workbench.characters.continue-run")}</button></section>
      <section><h3 data-character-native-name>${uiText("workbench.characters.local-agent")}</h3><p data-character-native-notice></p><label>${uiText("workbench.characters.working-directory")}<select class="mw-input" data-character-run-workspace></select></label><button class="mw-btn mw-btn--secondary" type="button" data-character-run-native>${uiText("workbench.characters.start-native")}</button></section></div>
      <p role="status" class="characters-hint" data-character-run-notice></p></section><footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-character-run-close>${uiText("common.control.close")}</button></footer></div>
  </dialog>`;

/** What the drawer shows of an imported original: its source files, trying it now, and the native runs with their terminal. */
export const renderCharacterSource = () => `<section class="roles-dsec" data-character-source-detail hidden><div class="roles-dsec__head"><h3>${uiText("workbench.characters.imported-content")}</h3><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-character-rescan>${uiText("workbench.characters.check-source-updates")}</button></div><p class="roles-hint" data-character-source-summary></p><div data-character-source-files></div></section>
  <section class="roles-dsec" data-character-use-section hidden><div class="roles-dsec__head"><h3>${uiText("workbench.characters.use-now")}</h3><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-character-use>${uiText("workbench.characters.use")}</button></div><p class="roles-hint">${uiText("workbench.characters.use-hint")}</p></section>
  <section class="roles-dsec" data-character-native-section hidden><h3>${uiText("workbench.characters.native-history")}</h3><p class="roles-hint">${uiText("workbench.characters.native-history-hint")}</p><div data-character-native-runs></div><div class="characters-terminal-toolbar"><span data-character-terminal-status></span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-character-terminal-stop>${uiText("workbench.characters.stop-process")}</button></div><div class="characters-terminal" data-character-terminal></div></section>`;

// 角色 is the Host's own page (CHR-1, decision #26) in two places (docs/design/role-scope, plan C): inside a project the settings
// cover shows it as a stage surface (project settings › 角色: this project's default and members); Settings › 角色 draws it over the
// personal space (the person's default and originals). The same browser program (src/browser/characters) fills both from one
// catalog read. New and existing roles share an editor in the list's place.
export interface CharactersUiModel {
  route_prefix: string;
  /** `project`: this project's roles; `personal`: the person's own, read in the personal space. */
  scope?: "project" | "personal";
  primitives: { escape(value: unknown): string };
  agent_display_model?: AgentDisplayModel;
}

/** What the page calls each import source: a saved snapshot holds only `runtime_id`, and the register stays out of the browser. */
const RUNTIME_NAMES = JSON.stringify(Object.fromEntries(CHARACTER_IMPORT_RUNTIMES.map(id => [id, externalTool(id).display_name])));

/** The editor refreshes its header and footer while the fields stay in place. */
function renderDrawer(scope: "personal" | "project"): string {
  const title = `roles-${scope}-editor-title`;
  return `<section class="roles-drawer" data-character-drawer aria-labelledby="${title}" hidden>
    <form class="mw-form mw-drawer__shell" data-character-editor novalidate>
      <header class="mw-form__header roles-drawer__head" data-character-drawer-head>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--icon" data-roles-drawer="back" data-character-back aria-label="${uiText("common.control.back")}">${icon("chevron-left")}</button>
        <div class="roles-opening"><h2 id="${title}" data-character-heading></h2><span data-character-caption></span></div>
      </header>
      <div class="mw-form__body mw-scroll roles-drawer__body" data-character-drawer-body>
        <div data-character-portrait aria-hidden="true"></div>
        <div class="roles-script">
          ${creationDetail()}
          <section class="roles-dsec roles-compose" aria-labelledby="roles-way-title" data-character-compose>
            <div class="roles-dsec__head"><h3 id="roles-way-title">${uiText("workbench.roles.way")}</h3></div>
            <label class="roles-field" data-character-title-field><span class="roles-field__k">${uiText("workbench.characters.name")}</span><textarea class="mw-textarea roles-title-field" data-fit rows="1" data-character-title autocomplete="off" required placeholder="${uiText("workbench.roles.give-name")}"></textarea><span class="roles-pen">${icon("edit")}</span></label>
            <div class="roles-follow" data-character-way-state></div>
            <label class="roles-field roles-brief"><span class="mw-sr-only">${uiText("workbench.roles.way")}</span><textarea class="mw-textarea" data-fit data-character-instructions rows="1" placeholder="${uiText("workbench.roles.brief")}"></textarea></label>
            <div class="roles-follow" data-character-tools-state></div>
            ${creationOptions()}
          </section>
          <section class="roles-dsec" aria-labelledby="roles-tools-title" data-character-tools-section>
            <div class="roles-dsec__head"><h3 id="roles-tools-title">${uiText("workbench.roles.tools")}</h3></div>
            <div class="roles-ceiling">${renderNote({ text: uiText.text("workbench.roles.narrow-only"), icon: "shield" })}</div>
            ${scopeChoice("tools")}
            <label class="mw-check-row"><input class="mw-check" type="checkbox" data-character-inherit checked><span>${uiText("workbench.characters.inherit-tools")}</span></label>
            <label class="roles-field" data-character-tools-field hidden><span class="roles-field__k">${uiText("workbench.characters.limit-tools")}</span><input class="mw-input" data-character-tools placeholder="read-file, search" autocomplete="off" spellcheck="false"><small class="mw-field__hint">${uiText("workbench.characters.limit-tools-hint")}</small></label>
            ${scopeChoice("actions")}
            <label class="mw-check-row"><input class="mw-check" type="checkbox" data-character-actions-inherit checked><span>${uiText("workbench.characters.inherit-actions")}</span></label>
            <div data-character-actions-field hidden><p class="mw-field__hint">${uiText("workbench.characters.limit-actions-hint")}</p><div data-character-actions-list></div></div>
            <p class="mw-field__hint" data-character-actions-status role="status"></p>
            <div class="roles-inline"><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-character-actions-refresh>${icon("refresh")}<span>${uiText("workbench.characters.refresh-directory")}</span></button><a class="roles-link" href="/settings/runtimes?client=agent%3Aprologue">${uiText("workbench.characters.manage-grants")}</a></div>
          </section>
          <section class="roles-dsec" aria-labelledby="roles-skills-title" data-character-skills-section>
            <div class="roles-dsec__head"><h3 id="roles-skills-title">${uiText("workbench.roles.skills")}</h3></div>
            <p class="mw-field__hint">${uiText("workbench.characters.skills-hint")}</p>
            <div class="skill-strip" data-character-skill-chips></div>
            <input type="search" class="mw-input" data-character-skill-search aria-label="${uiText("workbench.roles.find-skill")}" placeholder="${uiText("workbench.roles.find-skill")}">
            <div class="mw-scroll skill-grid" data-character-skills-list></div>
            <p class="mw-field__hint" data-character-skills-status role="status"></p>
          </section>
          <div class="roles-source">${renderCharacterSource()}</div>
        </div>
      </div>
      <p class="roles-drawer__notice" data-character-drawer-notice role="alert" aria-live="polite"></p>
      <footer class="mw-form__footer roles-drawer__foot" data-character-drawer-foot></footer>
    </form>
  </section>`;
}

/** The role page. Its sections are read once and drawn by the program; system and plugin roles are listed only in Settings. */
export function renderCharacters(model: CharactersUiModel): string {
  const p = model.primitives, personal = model.scope === "personal";
  const prefix = p.escape(model.route_prefix);
  const data = `data-characters data-character-scope="${personal ? "personal" : "project"}" data-character-api="${prefix}/api/platform/characters" data-character-skills-api="${prefix}/api/skills/list" data-character-runtime-names="${p.escape(RUNTIME_NAMES)}"`;
  const heading = `<header class="settings-heading"><div class="settings-heading-title"><h1 id="${personal ? "settings-title" : "roles-title"}">${uiText("workbench.characters.title")}</h1></div>
      <p>${uiText(personal ? "workbench.roles.about-personal" : "workbench.roles.about-project")}</p></header>`;
  const builtin = personal ? `<details class="roles-library" data-character-builtin data-character-builtin-api="/api/agent-definitions/roles" data-character-builtin-settings="/settings/prompts">
    <summary>${uiText("workbench.characters.builtin")}${icon("chevron-down")}</summary>
    <script type="application/json" data-agent-display-model="roles">${scriptJson(model.agent_display_model ?? {})}</script>
    <p class="roles-hint">${uiText("workbench.characters.builtin-hint")}</p>
    <div class="roles-builtin-list" data-character-builtin-list role="list"><p class="roles-hint mw-loading">${uiText("workbench.characters.loading")}</p></div>
  </details>` : "";
  const body = `<style>${CHARACTERS_STYLES}</style>
    <div class="roles-list">
      ${heading}
      <div class="roles-body" data-character-body aria-busy="true"><p class="roles-hint mw-loading">${uiText("workbench.characters.loading")}</p></div>
      ${builtin}
      <p class="roles-notice" data-character-notice role="status" aria-live="polite"></p>
    </div>
    ${renderDrawer(personal ? "personal" : "project")}
    ${renderCharacterImport()}`;
  return `<section class="settings-document roles-page" aria-labelledby="${personal ? "settings-title" : "roles-title"}" data-settings-panel="characters" ${data}>${body}</section>`;
}
