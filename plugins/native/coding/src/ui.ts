import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEFAULT_SESSION_TITLE } from "./session-title.js";
import { CODING_SETTINGS_STYLES } from "./settings-styles.js";
import { codingUsageSummary } from "./usage.js";
import { CODING_SESSION_ASKS, CODING_SESSION_MARKS } from "./session-marks.js";
import type {
  SettingsPageModel,
  UiContribution,
  UiContributionDeclaration,
  UiNestedContentModel,
  UiRenderRequest,
} from "@molis-ai/molis-work-contracts/platform/ui";
import { icon, renderButton, renderComposer, renderDirectoryHeading, renderDirectoryPanel, renderMenu, renderMenuItem, renderSettingRow, renderSettingsSection, renderSidebar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingComposerLabels, codingIntentOptions } from "./composer-labels.js";
import type { AgentRunUsage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodingIdentityView } from "./identity.js";
import { CODING_ROLE_IDS, codingAgentManifest } from "./roles.js";
import {
  filterSessions,
  groupByGoal,
  type CodingDirectoryFilter,
  type CodingSessionEntry,
  type CodingToolAvailability,
} from "./projection.js";

export const CODING_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.ui.v1";
export const CODING_SETTINGS_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.settings.v1";

/**
 * The two places Coding's page opens for the plugins it embeds (`ui.embedded_plugins`): their browsers' lists go in the directory
 * column, their readers beside the conversation. An embedded plugin fills one by declaring a surface that targets its id.
 */
export const CODING_COMPANION_DIRECTORY_SLOT = "coding.companion-directory";
export const CODING_COMPANION_RESULT_SLOT = "coding.companion-result";

export type CodingUiSurface = "workbench";

/**
 * The five navigation faces the directory column switches between. Every face changes the directory column only:
 * the session list, the session's task outline, its Goal, the saved results, or the workspace files. The main area
 * keeps whatever it shows; the full-width TaskBoard is a view of the main area, switched from its own header.
 */
export const CODING_DIRECTORY_FACES = [
  { face: "sessions", label: "coding.face.sessions", icon: "message" },
  { face: "taskboard", label: "coding.face.taskboard", icon: "board" },
  { face: "goals", label: "coding.face.goals", icon: "target" },
  { face: "artifacts", label: "coding.face.artifacts", icon: "package" },
  { face: "files", label: "coding.face.files", icon: "folder" },
] as const;

export type CodingDirectoryFace = (typeof CODING_DIRECTORY_FACES)[number]["face"];

export interface CodingUiPrimitives {
  escape(value: unknown): string;
  icon(name: string): string;
  text(value: string, values?: Record<string, string | number>): string;
  formatDate(value: string): string;
}

export interface CodingUiModel extends UiNestedContentModel {
  readonly route_prefix: string;
  readonly face: CodingDirectoryFace;
  readonly filter: CodingDirectoryFilter;
  readonly sessions: readonly CodingSessionEntry[];
  readonly tools: readonly CodingToolAvailability[];
  /** Host-authorized workspace, or null when this project has none bound. */
  readonly workspace_path: string | null;
  readonly primitives: CodingUiPrimitives;
}

export const codingUiDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  navigation_id: "coding",
  label: "Coding",
  surfaces: [
    // The session list is the page's own left column (its five faces follow the session on show); the workbench draws no second
    // copy in its directory (one list, user 2026-11-10, specs/unified-input-voice §10.4).
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [
    { slot_id: CODING_COMPANION_DIRECTORY_SLOT, accepts: ["declarative-html"] },
    { slot_id: CODING_COMPANION_RESULT_SLOT, accepts: ["declarative-html"] },
  ],
};


export const codingUiContribution: UiContribution<CodingUiModel> = {
  descriptor: codingUiDescriptor,
  render(request: UiRenderRequest<CodingUiModel>): string {
    switch (request.surface as CodingUiSurface) {
      case "workbench":
        return renderCodingWorkbench(request.model);
      default:
        throw new Error(`Unknown Coding UI surface: ${(request as UiRenderRequest).surface}`);
    }
  },
};

/**
 * What the platform hands any plugin's stage when it renders: the route prefix, the shared primitives and what the plugins this one
 * embeds drew in its slots. The rest of Coding's page is Coding's own: its face, the session directory and the primitives it brings.
 */
export interface CodingUiHostModel extends UiNestedContentModel {
  readonly route_prefix: string;
  readonly primitives: Pick<CodingUiPrimitives, "escape" | "text"> & Partial<CodingUiPrimitives>;
}

const codingIcon = (name: string): string => icon(name as Parameters<typeof icon>[0]);
const codingDate = (value: string): string => format.date(value, "date");

/**
 * Coding's page as one started plugin gives it: the session directory is read from the plugin's own store (`directory`) each time
 * the page renders, so the Host never reads Coding's tables to draw it (PG-091, V-14). The page opens on the sessions face with every
 * session listed; the tool tabs and the workspace path are drawn by Coding's own client.
 */
export function codingUiView(directory: () => readonly CodingSessionEntry[]): UiContribution<CodingUiHostModel> {
  return {
    descriptor: codingUiDescriptor,
    render: request => codingUiContribution.render({ ...request, model: {
      route_prefix: request.model.route_prefix, face: "sessions", filter: "all", tools: [], workspace_path: null,
      ...(request.model.nested ? { nested: request.model.nested } : {}), sessions: directory(),
      primitives: { icon: codingIcon, formatDate: codingDate, ...request.model.primitives },
    } }),
  };
}

/**
 * The files face (design A, materials-ui-contract §5): where Coding works and the project's other folders, as a tree read through
 * the platform; a file opens with the platform's 「打开资料」 and shows in the side panel's reader (browser/main/files-face.ts).
 */
function renderCodingFilesFace(p: CodingUiPrimitives): string {
  return `<section class="coding-face-panel coding-files-face" data-coding-files-face hidden aria-label="${uiText("coding.files.label")}">
      <template data-coding-files-icons><span data-icon="folder">${p.icon("folder")}</span><span data-icon="file">${p.icon("file")}</span></template>
      <p class="coding-face-meta">${uiText("coding.files.where")}</p>
      <div class="coding-files-where"><select class="mw-select" data-coding-files-folder aria-label="${uiText("coding.files.folder")}"></select><span class="mw-badge" data-coding-files-role></span></div>
      <p class="coding-face-note" data-coding-files-note></p>
      ${renderButton({label:uiText.text("coding.files.back"),icon:"back",variant:"ghost",attrs:{"data-coding-files-back":"",hidden:true}})}
      <p class="coding-face-note" data-coding-files-status role="status"></p>
      <div class="mw-dir__list coding-files-tree" data-coding-files-tree></div>
      ${renderButton({label:uiText.text("coding.files.refresh"),icon:"refresh",variant:"ghost",attrs:{"data-coding-files-refresh":""}})}
    </section>`;
}

export function renderCodingDirectory(model: CodingUiModel): string {
  const { primitives: p } = model;
  const faces = CODING_DIRECTORY_FACES.map((face) => `<button type="button" class="mw-toggle coding-face" data-coding-face="${face.face}" aria-pressed="${face.face === model.face}" title="${p.escape(uiText.text(face.label))}" aria-label="${p.escape(uiText.text(face.label))}">${p.icon(face.icon)}<span class="coding-face-name">${p.escape(uiText.text(face.label))}</span></button>`).join("");
  const filters = (["all", "running", "needs-you"] as const).map((filter) => `<button type="button" class="mw-toggle coding-filter" data-coding-filter="${filter}" aria-pressed="${filter === model.filter}">${p.escape(filterLabel(filter, p))}</button>`).join("");
  const groups = groupByGoal(filterSessions(model.sessions, model.filter))
    .map((group) => renderCodingSessionGroup(group.goal_id, group.goal_id === null ? uiText.text("coding.directory.no-goal") : group.title, group.entries, p))
    .join("");
  return renderSidebar({className:"coding-directory",attrs:{"data-coding-directory":"","data-coding-current-face":model.face},
    body: renderDirectoryPanel({pluginId:"coding",embedded:true,label:faceLabel(model.face),listLabel:uiText.text("coding.directory.list"),listRole:"none",
      // The column's one way to start a session sits beside search; the stage's own button only shows while no session is open.
      tools: renderButton({label:uiText.text("coding.directory.search-toggle"),icon:"search",iconOnly:true,variant:"ghost",attrs:{"data-coding-search-toggle":"","aria-expanded":false}})
        + renderButton({label:uiText.text("coding.directory.new"),icon:"plus",iconOnly:true,variant:"ghost",attrs:{"data-coding-new":"",title:uiText.text("coding.directory.new")}}),
      body: `<nav class="coding-faces" aria-label="${p.escape(uiText.text("coding.directory.faces"))}">${faces}</nav>
      <div class="coding-query" data-coding-query hidden><label class="coding-search"><span class="mw-sr-only">${p.escape(uiText.text("coding.directory.search-title"))}</span><input class="mw-input" data-coding-search aria-label="${p.escape(uiText.text("coding.directory.search-sessions"))}" placeholder="${p.escape(uiText.text("coding.directory.search-sessions"))}"></label><div class="coding-filters mw-toggle-group" role="group" aria-label="${p.escape(uiText.text("coding.directory.filters"))}">${filters}</div></div>
      <div class="coding-session-list" data-coding-sessions>${groups || renderEmpty(p)}</div><button type="button" class="mw-btn mw-btn--ghost" data-coding-archived-more hidden>${p.escape(uiText.text("coding.directory.more"))}</button>
      <button type="button" class="coding-archived-row" data-coding-archived aria-pressed="false">${p.icon("archive")}<span>${p.escape(uiText.text("coding.directory.archived"))}</span>${p.icon("chevron-right")}</button>
    <section class="coding-face-panel" data-coding-board-outline hidden aria-label="${p.escape(uiText.text("coding.outline.label"))}">
      <p class="coding-face-meta" data-coding-outline-meta hidden></p>
      <div class="coding-outline" data-coding-outline-list></div>
      <p class="coding-face-note" data-coding-outline-status role="status"></p>
      ${renderButton({label:uiText.text("coding.outline.expand"),icon:"maximize",variant:"ghost",disabled:true,attrs:{"data-coding-board-expand":"",title:uiText.text("coding.outline.expand-title")}})}
    </section>
    <section class="coding-face-panel" data-coding-goal-face hidden aria-label="${p.escape(uiText.text("coding.goal-face.label"))}">
      <div class="coding-goal-face-current" data-coding-goal-face-current><span>${p.escape(uiText.text("coding.goal-face.open-session-first"))}</span></div>
      <div class="coding-goal-face-actions">${renderButton({label:uiText.text("coding.goal.link"),icon:"target",variant:"ghost",disabled:true,attrs:{"data-coding-goal-face-open":""}})}${renderButton({label:uiText.text("coding.goal-face.visit"),icon:"external",variant:"ghost",attrs:{"data-coding-goal-face-visit":"",hidden:true}})}</div>
      <p class="coding-face-note">${p.escape(uiText.text("coding.goal-face.note"))}</p>
    </section>
    <section class="coding-face-panel" data-coding-artifact-directory hidden aria-label="${p.escape(uiText.text("coding.artifacts.label"))}">
      <label class="coding-search"><span class="mw-sr-only">${p.escape(uiText.text("coding.artifacts.search"))}</span><input class="mw-input" data-coding-artifact-search aria-label="${p.escape(uiText.text("coding.artifacts.search-fixed"))}" placeholder="${p.escape(uiText.text("coding.artifacts.search-fixed"))}"></label>
      <p class="coding-face-note" data-coding-artifact-status role="status"></p><div class="coding-outline" data-coding-artifact-list></div>
      ${renderButton({label:uiText.text("coding.artifacts.refresh"),icon:"refresh",variant:"ghost",attrs:{"data-coding-artifact-refresh":""}})}
    </section>
    ${renderCodingFilesFace(p)}
    ${model.nested?.[CODING_COMPANION_DIRECTORY_SLOT] ?? ""}`,
    })});
}

/**
 * One session's row, the same row the page's live list draws over it (directory.ts `drawRow`): its title, its state ring and
 * its time, so the first paint already has the ring and nothing moves when the list takes over. The state's words are read
 * out, not shown; where the state asks something of the person the chip shows its short word (CODING_SESSION_ASKS).
 */
export function renderCodingSessionRow(entry: CodingSessionEntry, p: CodingUiPrimitives): string {
  const mark = CODING_SESSION_MARKS[entry.state], id = p.escape(entry.session_id), shown = entry.title === DEFAULT_SESSION_TITLE ? uiText.text("coding.session.new-title") : entry.title;
  const state = p.escape(uiText.text(mark.label)), short = CODING_SESSION_ASKS[entry.state];
  return `<a class="mw-dir-row mw-dir-row--meta coding-session-row" href="#session-${p.escape(encodeURIComponent(entry.session_id))}" data-coding-session="${id}" aria-current="false">`
    + `<span class="mw-dir-row__icon">${p.icon(CODING_DIRECTORY_FACES[0].icon)}</span><span class="mw-dir-row__copy"><span class="mw-dir-row__headline">`
    + `<strong class="coding-session-title" title="${p.escape(shown)}">${p.escape(shown)}</strong><time class="mw-dir-row__count coding-session-time" datetime="${p.escape(entry.updated_at)}">${p.escape(p.formatDate(entry.updated_at))}</time></span>`
    + `<small class="coding-session-state" data-state="${p.escape(entry.state)}" data-mw-state="${mark.ring}" title="${state}"${short ? ` data-word="${p.escape(uiText.text(short))}"` : ` data-quiet="true"`}><span class="mw-sr-only">${state}</span></small></span></a>`;
}

/** A Goal's sessions under its heading (or the real group of sessions with no Goal). */
export function renderCodingSessionGroup(goalId: string | null, title: string, entries: readonly CodingSessionEntry[], p: CodingUiPrimitives): string {
  return `<section class="coding-session-group"${goalId === null ? "" : ` data-coding-goal="${p.escape(goalId)}"`}>
    ${renderDirectoryHeading(title)}
    ${entries.map((entry) => renderCodingSessionRow(entry, p)).join("")}
  </section>`;
}

// Matches the client's directory empty state; the add row below and the stage own the create action.
function renderEmpty(p: CodingUiPrimitives): string {
  return `<div class="mw-empty" data-coding-empty><p>${p.escape(uiText.text("coding.directory.empty"))}</p></div>`;
}

/**
 * 「本轮设置」 (screen-polish §6.7): the model's rows, then 「规则 N」 (batch12-design §3.7), whose way out when the default directory is the default location is the project's 文件夹 settings.
 * The model's rows are the SDK's settings section (composer-model.ts fills its rows). The outer `coding-rules__body` is one item
 * of the form body's grid that keeps its own height: the rows clip what overflows them, so as a grid item of a body that is short
 * of room they would be squeezed to nothing instead of the body scrolling.
 */
function renderRulesDialog(p: CodingUiPrimitives, projectSettingsHref: string): string {
  return `<dialog class="mw-dialog mw-dialog--form coding-rules" data-coding-rules-dialog data-coding-rules-settings="${p.escape(projectSettingsHref)}" aria-labelledby="coding-rules-title"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2 id="coding-rules-title">${uiText("coding.round-settings.title")}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-rules-close":""}})}</header>
      <section class="mw-form__body"><div class="coding-rules__body">${renderSettingsSection({ body: "", attrs: { "data-coding-round-model": "" } })}
        <h3 class="mw-settings-subhead" data-coding-rules-label>${uiText("coding.rules.label")}</h3><div class="coding-rules__body" data-coding-rules-body></div></div></section>
      <footer class="mw-form__footer coding-rules__foot"><p>${p.escape(uiText.text("coding.rules.foot"))}</p></footer>
    </div></dialog>`;
}

/** The results panel's 「中断恢复」: what an interrupted round left to check, right after what changed (it waits on the person). */
function renderRecoverySection(p: CodingUiPrimitives): string {
  return `<section class="coding-result" data-coding-recovery hidden aria-label="${p.escape(uiText.text("coding.results.recovery"))}">
          <h3>${p.escape(uiText.text("coding.recovery.title"))}</h3>
          <p>${p.escape(uiText.text("coding.recovery.note"))}</p>
          <button class="mw-btn" type="button" data-coding-recovery-refresh>${p.escape(uiText.text("coding.recovery.refresh"))}</button>
          <p data-coding-recovery-status role="status"></p><div data-coding-recovery-list></div>
        </section>`;
}

export function renderCodingWorkbench(model: CodingUiModel): string {
  const { primitives: p } = model;
  // Relative global URL survives the host's project-local link prefixing.
  const up = "../".repeat(model.route_prefix.split("/").filter(Boolean).length), project = encodeURIComponent(model.route_prefix.split("/").filter(Boolean).at(-1) ?? "");
  const settingsHref = up + "settings/coding-settings?project=" + project;
  const accessHref = up + "settings/runtimes?client=agent%3Aprologue&project=" + project;
  const tools = model.tools.map((tool) => renderToolTab(tool, p)).join("");
  const panels = model.tools.map((tool) => renderToolPanel(tool, p)).join("");
  // The results panel is in reading order (screen-polish §6.5): what changed, what waits on a decision, the checks, the
  // outcomes, the checkpoints; then how the work was split, and the run's own details (paths, capability ids, usage) last.
  return `<section class="desktop-work-surface plugin-stage-shell mw-layout-primitives" data-work-surface="coding" data-work-surface-label="Coding" hidden data-coding-workbench data-character-run-target data-coding-prefix="${p.escape(model.route_prefix)}">
    <dialog class="mw-dialog mw-dialog--form" data-coding-step-dialog aria-label="${p.escape(uiText.text("coding.step.title"))}"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.step.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-step-close":""}})}</header>
      <section class="mw-form__body"><div data-coding-step-detail></div><p>${p.escape(uiText.text("coding.step.note"))}</p>
      <label class="mw-field"><span>${p.escape(uiText.text("coding.step.notes-label"))}</span><textarea class="mw-input" rows="4" maxlength="4000" data-coding-step-notes></textarea></label><p data-coding-step-status role="status"></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.step.refresh"),variant:"secondary",attrs:{"data-coding-step-refresh":""}})}${renderButton({label:uiText.text("coding.step.accept"),attrs:{"data-coding-step-accept":""}})}${renderButton({label:uiText.text("coding.step.reject"),variant:"secondary",attrs:{"data-coding-step-reject":""}})}${renderButton({label:uiText.text("coding.step.rework"),variant:"secondary",attrs:{"data-coding-step-rework":""}})}</footer>
    </div></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-integration-dialog aria-label="${p.escape(uiText.text("coding.integration.title"))}"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.integration.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-integration-close":""}})}</header>
      <section class="mw-form__body"><p data-coding-integration-source></p><p data-coding-integration-target></p>
      <p>${p.escape(uiText.text("coding.integration.note"))}</p>
      <div data-coding-integration-files></div><p data-coding-integration-status role="status"></p><div data-coding-integration-reviews></div></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.integration.refresh"),variant:"secondary",attrs:{"data-coding-integration-refresh":""}})}${renderButton({label:uiText.text("coding.integration.prepare"),attrs:{"data-coding-integration-prepare":"",disabled:true}})}</footer>
    </div></dialog>
    <dialog class="mw-dialog coding-palette" data-coding-palette aria-label="${p.escape(uiText.text("coding.palette.label"))}"><div class="coding-palette-shell">
      <input class="mw-input" data-coding-palette-input placeholder="${p.escape(uiText.text("coding.palette.placeholder"))}" role="combobox" aria-expanded="true" aria-controls="coding-palette-list" aria-autocomplete="list" aria-label="${p.escape(uiText.text("coding.palette.search"))}" autocomplete="off">
      <ul class="coding-palette-list" id="coding-palette-list" data-coding-palette-list role="listbox" aria-label="${p.escape(uiText.text("coding.palette.list"))}"></ul>
      <p class="coding-palette-foot">${p.escape(uiText.text("coding.palette.foot"))}</p>
    </div></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-delegate-dialog aria-label="${p.escape(uiText.text("coding.delegate.title"))}"><form class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.delegate.title"))}</h2></header>
      <section class="mw-form__body"><p>${p.escape(uiText.text("coding.delegate.note"))}</p>
      <label class="mw-field"><span>${p.escape(uiText.text("coding.delegate.title-label"))}</span><input class="mw-input" data-coding-delegate-title maxlength="80" placeholder="${p.escape(uiText.text("coding.delegate.title-placeholder"))}"></label>
      <label class="mw-field"><span>${p.escape(uiText.text("coding.delegate.task-label"))}</span><textarea class="mw-textarea" rows="5" maxlength="20000" data-fit data-coding-delegate-task required></textarea></label>
      <fieldset class="mw-field coding-delegate-outputs"><legend>${p.escape(uiText.text("coding.delegate.outputs-legend"))}</legend><div data-coding-delegate-outputs></div>${renderButton({label:uiText.text("coding.delegate.pick"),variant:"secondary",attrs:{"data-coding-delegate-pick":""}})}</fieldset>
      <p data-coding-delegate-status role="status"></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.common.cancel"),variant:"secondary",attrs:{"data-coding-delegate-cancel":""}})}<button class="mw-btn mw-btn--primary" type="submit" data-coding-delegate-create>${p.escape(uiText.text("coding.delegate.create"))}</button></footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-writer-directories-dialog aria-label="${p.escape(uiText.text("coding.worktrees.title"))}"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.worktrees.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-writer-directories-close":""}})}</header>
      <section class="mw-form__body"><div><p data-coding-writer-parent></p><p>${p.escape(uiText.text("coding.worktrees.note"))}</p>
      <p>${p.escape(uiText.text("coding.worktrees.note-parallel"))}</p></div>
      <div data-coding-writer-directories-list></div><p data-coding-writer-directories-status role="status"></p><div data-coding-writer-directory-reviews></div></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.worktrees.refresh"),variant:"secondary",attrs:{"data-coding-writer-directories-refresh":""}})}${renderButton({label:uiText.text("coding.worktrees.save"),variant:"secondary",attrs:{"data-coding-writer-assignments-save":""}})}${renderButton({label:uiText.text("coding.worktrees.create"),attrs:{"data-coding-writer-directories-create":""}})}</footer>
    </div></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-workspace-dialog aria-label="${p.escape(uiText.text("coding.workspace.title"))}"><form class="mw-form mw-dialog__shell" data-coding-workspace-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.workspace.title"))}</h2><button class="mw-btn" type="button" data-coding-workspace-close>${p.escape(uiText.text("coding.common.close"))}</button></header>
      <section class="mw-form__body"><label class="mw-field">${p.escape(uiText.text("coding.workspace.linked"))}<select class="mw-select" data-coding-workspace-choice></select></label>
      <label class="mw-field">${p.escape(uiText.text("coding.workspace.link-new"))}<input class="mw-input" data-coding-workspace-path placeholder="${p.escape(uiText.text("coding.workspace.path-placeholder"))}" autocomplete="off"></label>
      <label class="mw-field"><span><input type="checkbox" data-coding-workspace-confirm> ${p.escape(uiText.text("coding.workspace.confirm"))}</span></label>
      <p>${p.escape(uiText.text("coding.workspace.note"))}</p><p data-coding-workspace-error role="alert"></p></section>
      <footer class="mw-form__footer"><button class="mw-btn mw-btn--primary" type="submit">${p.escape(uiText.text("coding.workspace.use"))}</button></footer>
    </form></dialog>${renderRulesDialog(p, up + "projects/" + project + "/settings/workspaces")}
    <dialog class="mw-dialog mw-dialog--form" data-coding-actions-dialog aria-label="${p.escape(uiText.text("coding.actions.label"))}"><form class="mw-form mw-dialog__shell" data-coding-actions-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.actions.title"))}</h2>${renderButton({label:uiText.text("coding.common.cancel"),variant:"ghost",attrs:{"data-coding-actions-close":""}})}</header>
      <section class="mw-form__body"><p>${p.escape(uiText.text("coding.actions.note"))}</p>
      <p><a href="${p.escape(accessHref)}">${p.escape(uiText.text("coding.actions.manage-access"))}</a></p><div data-coding-actions-list></div><p role="alert" data-coding-actions-error></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.actions.save"),type:"submit",attrs:{"data-coding-actions-save":""}})}</footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-mcp-dialog aria-label="${p.escape(uiText.text("coding.mcp.title"))}"><form class="mw-form mw-dialog__shell" data-coding-mcp-form>
      <header class="mw-dialog__header"><h2>${p.escape(uiText.text("coding.mcp.title"))}</h2>${renderButton({label:uiText.text("coding.common.cancel"),variant:"ghost",attrs:{"data-coding-mcp-close":""}})}</header>
      <p>${p.escape(uiText.text("coding.mcp.note"))}</p>
      <p><a data-coding-mcp-settings-link href="${p.escape(settingsHref)}">${p.escape(uiText.text("coding.mcp.configure"))}</a></p>
      <div data-coding-mcp-list></div><p role="alert" data-coding-mcp-error></p>
      <footer class="mw-dialog__footer">${renderButton({label:uiText.text("coding.mcp.save"),type:"submit"})}</footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-goal-dialog aria-label="${p.escape(uiText.text("coding.goal.link"))}"><form class="mw-form mw-dialog__shell" data-coding-goal-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.goal.title"))}</h2>${renderButton({label:uiText.text("coding.common.cancel"),variant:"ghost",attrs:{"data-coding-goal-close":""}})}</header>
      <section class="mw-form__body"><p>${p.escape(uiText.text("coding.goal.note"))}</p>
        ${renderButton({label:uiText.text("coding.goal.none"),variant:"secondary",attrs:{"data-coding-goal-none":""}})}
        <label class="mw-form__field">${p.escape(uiText.text("coding.goal.search"))}<input class="mw-input" data-coding-goal-search type="search"></label>
        <div data-coding-goal-list></div>${renderButton({label:uiText.text("coding.goal.more"),variant:"ghost",attrs:{"data-coding-goal-more":"",hidden:""}})}
        <section class="coding-material" data-coding-goal-preview></section><p data-coding-goal-error role="alert"></p>
      </section><footer class="mw-form__footer">${renderButton({label:uiText.text("coding.goal.save"),type:"submit",attrs:{"data-coding-goal-save":""}})}</footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-progress-dialog aria-label="${p.escape(uiText.text("coding.progress.title"))}"><form class="mw-form mw-dialog__shell" data-coding-progress-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.progress.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-progress-close":""}})}</header>
      <section class="mw-form__body"><p>${p.escape(uiText.text("coding.progress.note"))}</p>
        <section class="coding-material" data-coding-progress-facts></section>
        <details class="mw-disclosure coding-material"><summary>${p.escape(uiText.text("coding.progress.source"))}</summary><pre data-coding-progress-source></pre></details>
        <label class="mw-form__field">${p.escape(uiText.text("coding.progress.summary"))}<textarea class="mw-textarea" data-coding-progress-summary maxlength="10000" rows="4" placeholder="${p.escape(uiText.text("coding.progress.summary-placeholder"))}"></textarea></label>
        <label class="mw-form__field">${p.escape(uiText.text("coding.progress.next"))}<textarea class="mw-textarea" data-coding-progress-next maxlength="10000" rows="2"></textarea></label>
        <p data-coding-progress-status role="status"></p>
      </section><footer class="mw-form__footer">
        ${renderButton({label:uiText.text("coding.progress.refresh"),variant:"secondary",attrs:{"data-coding-progress-refresh":""}})}
        ${renderButton({label:uiText.text("coding.progress.goal"),variant:"secondary",attrs:{"data-coding-progress-goal":"",hidden:""}})}
        ${renderButton({label:uiText.text("coding.progress.save"),type:"submit",attrs:{"data-coding-progress-save":""}})}
      </footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-character-dialog aria-label="${p.escape(uiText.text("coding.character.title"))}"><form class="mw-form mw-dialog__shell" data-coding-character-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.character.title"))}</h2>${renderButton({label:uiText.text("coding.common.cancel"),variant:"ghost",attrs:{"data-coding-character-close":""}})}</header>
      <section class="mw-form__body"><p>${p.escape(uiText.text("coding.character.note"))}</p><div data-coding-character-list></div><p data-coding-character-error role="alert"></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.character.save"),type:"submit",attrs:{"data-coding-character-save":""}})}</footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-method-dialog aria-label="${p.escape(uiText.text("coding.method.title"))}"><form class="mw-form mw-dialog__shell" data-coding-method-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.method.title"))}</h2>${renderButton({label:uiText.text("coding.common.cancel"),variant:"secondary",attrs:{"data-coding-method-close":""}})}</header>
      <section class="mw-form__body"><label class="mw-field">${p.escape(uiText.text("coding.method.search"))}<input class="mw-input" data-coding-method-search placeholder="${p.escape(uiText.text("coding.method.search-placeholder"))}"></label>
      <p>${p.escape(uiText.text("coding.method.note"))}</p>
      <div data-coding-method-list></div><article data-coding-method-document hidden></article><p data-coding-method-error role="alert"></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.method.save"),variant:"primary",type:"submit"})}</footer>
    </form></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-plan-dialog aria-label="${p.escape(uiText.text("coding.plan.title"))}"><form class="mw-form mw-dialog__shell" data-coding-plan-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.plan.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"secondary",attrs:{"data-coding-plan-close":""}})}</header>
      <section class="mw-form__body"><p data-coding-plan-help>${p.escape(uiText.text("coding.plan.help"))}</p><div data-coding-plan-fields></div><p role="alert" data-coding-plan-error></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.plan.save"),variant:"primary",type:"submit",attrs:{"data-coding-plan-save":""}})}</footer>
    </form></dialog>
    <div class="coding-layout">${renderCodingDirectory(model)}
    <div class="coding-stage" data-coding-stage>
      <section class="coding-start" aria-label="${p.escape(uiText.text("coding.start.title"))}"><div class="coding-start-hero"><span class="mw-empty__mark coding-start-mark">${p.icon("code")}</span><h2>${p.escape(uiText.text("coding.start.title"))}</h2><p>${p.escape(uiText.text("coding.start.lede"))}</p>${renderButton({label:uiText.text("coding.start.new"),variant:"primary",icon:"plus",attrs:{"data-coding-new":""}})}<small>${p.escape(uiText.text("coding.start.existing"))}</small></div></section>
      <div class="coding-dialogue mw-frame" data-slot="frame" data-coding-dialogue>
        <header class="coding-dialogue-head mw-frame__header" data-coding-dialogue-head>
          <div class="coding-identity"><button class="mw-btn mw-btn--ghost mw-btn--icon-only coding-directory-back" type="button" data-coding-directory-back aria-label="${p.escape(uiText.text("coding.dialogue.back-to-list"))}" title="${p.escape(uiText.text("coding.dialogue.session-list"))}">${p.icon("chevron-left")}</button><div class="coding-identity-copy mw-frame__heading"><h2 data-coding-title>${p.escape(uiText.text("coding.dialogue.empty-title"))}</h2><p class="coding-workspace-chip" data-coding-workspace-label>${renderWorkspaceLine(model.workspace_path, p)}</p></div></div>
          <div class="coding-head-actions"><div class="mw-toggle-group coding-view-switch" data-slot="toggle-group" role="group" aria-label="${p.escape(uiText.text("coding.view.label"))}"><button class="mw-toggle is-current" type="button" data-coding-view="dialogue" aria-pressed="true">${p.escape(uiText.text("coding.view.dialogue"))}</button><button class="mw-toggle" type="button" data-coding-view="board" aria-pressed="false" title="${p.escape(uiText.text("coding.view.board-title"))}">${p.escape(uiText.text("coding.view.board"))}<span class="coding-view-count" data-coding-view-board-count hidden></span></button></div><span class="coding-phase" data-coding-phase hidden></span><details class="coding-head-more" data-coding-head-more hidden><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-haspopup="menu" aria-label="${p.escape(uiText.text("coding.head.more"))}" title="${p.escape(uiText.text("coding.head.more"))}">${p.icon("more")}</summary>${renderMenu({ items: renderMenuItem({ label: uiText.text("coding.priority.mark"), checked: false, attrs: { "data-coding-priority": "", title: uiText.text("coding.priority.title") } }) })}</details><button class="mw-btn mw-btn--ghost coding-results-toggle" type="button" data-coding-results-open aria-label="${p.escape(uiText.text("coding.results.title"))}">${p.icon("panel")}<span data-coding-results-label>${p.escape(uiText.text("coding.results.title"))}</span><span class="coding-results-count" data-coding-results-count hidden></span></button></div>
        </header>
        <section class="coding-delegation-banner" data-coding-delegation-banner aria-label="${p.escape(uiText.text("coding.delegation.banner"))}" hidden></section>
        <template data-coding-welcome-template><div class="coding-welcome" data-coding-welcome><p class="coding-welcome-kicker">${p.icon("folder")}<span data-coding-welcome-workspace>${p.escape(model.workspace_path ? model.workspace_path.split("/").filter(Boolean).at(-1) ?? model.workspace_path : uiText.text("coding.welcome.workspace"))}</span></p><h2>${p.escape(uiText.text("coding.welcome.title"))}</h2><p>${p.escape(uiText.text("coding.welcome.lede"))}</p><div class="coding-starters">${[
          ["check",uiText.text("coding.starter.fix-tests"),"execute",uiText.text("coding.starter.fix-tests-prompt")],
          ["folder-tree",uiText.text("coding.starter.map-project"),"discuss",uiText.text("coding.starter.map-project-prompt")],
          ["search",uiText.text("coding.starter.review-changes"),"review",uiText.text("coding.starter.review-changes-prompt")],
          ["plus",uiText.text("coding.starter.add-tests"),"execute",uiText.text("coding.starter.add-tests-prompt")],
        ].map(([icon,title,intent,prompt])=>`<button class="coding-starter" type="button" data-coding-prompt="${p.escape(prompt)}" data-coding-prompt-intent="${intent}">${p.icon(icon as Parameters<typeof p.icon>[0])}<strong>${p.escape(title)}</strong><small>${p.escape({execute:uiText.text("coding.board.col.run"),discuss:uiText.text("coding.intent.discuss"),review:uiText.text("coding.intent.review")}[intent as "execute"])}</small></button>`).join("")}</div></div></template>
        <div class="coding-turns mw-scroll mw-frame__panel" data-coding-turns tabindex="0" aria-label="${p.escape(uiText.text("coding.dialogue.turns"))}"></div>
        <section class="coding-turns" data-coding-report-reader aria-label="${p.escape(uiText.text("coding.report.label"))}" tabindex="0" hidden>
          <header><button class="mw-btn mw-btn--ghost" type="button" data-coding-report-close>${p.icon("chevron-left")}<span>${p.escape(uiText.text("coding.report.back"))}</span></button><button class="mw-btn mw-btn--primary" type="button" data-coding-report-save>${p.escape(uiText.text("coding.report.save"))}</button><button class="mw-btn mw-btn--ghost" type="button" data-coding-report-progress hidden>${p.escape(uiText.text("coding.progress.title"))}</button><button class="mw-btn mw-btn--ghost" type="button" data-coding-report-output hidden>${p.escape(uiText.text("coding.report.set-output"))}</button></header>
          <p data-coding-report-status role="status"></p><p data-coding-report-output-status role="status" hidden></p><div data-coding-report-body></div>
        </section>
        <section class="coding-board mw-scroll" data-coding-board aria-label="${uiText("coding.face.taskboard")}" tabindex="0" hidden>
          <header class="coding-board-head"><div class="coding-board-heading"><h2 data-coding-board-title>${uiText("coding.face.taskboard")}</h2><p data-coding-board-meta></p></div></header>
          <div class="coding-board-columns" aria-hidden="true"><span>${p.escape(uiText.text("coding.board.col.task"))}</span><span>${p.escape(uiText.text("coding.board.col.status"))}</span><span>${p.escape(uiText.text("coding.board.col.progress"))}</span><span>${p.escape(uiText.text("coding.board.col.needs"))}</span><span>${p.escape(uiText.text("coding.board.col.run"))}</span></div>
          <div class="coding-board-list" data-coding-board-list></div>
          <p class="coding-board-note" data-coding-board-status role="status"></p>
        </section>
        <button class="mw-btn coding-jump" type="button" data-coding-latest hidden>${p.icon("chevron-down")}<span>${p.escape(uiText.text("coding.dialogue.latest"))}</span></button>
        <p class="coding-status" data-coding-status role="status" aria-live="polite"></p>
        <div class="coding-queued" data-coding-queued role="status" hidden></div>
        <div class="coding-composer mw-frame__footer" data-coding-composer><div data-coding-steps hidden></div>
          <div class="coding-context mw-toolbar" data-coding-context hidden aria-label="${p.escape(uiText.text("coding.context.label"))}">
          ${renderButton({label:uiText.text("coding.context.workspace"),icon:"folder",variant:"ghost",attrs:{"data-coding-workspace-open":""}})}
          ${renderButton({label:uiText.text("coding.goal.link"),icon:"target",variant:"ghost",disabled:true,attrs:{"data-coding-goal-open":""}})}
          ${renderButton({label:uiText.text("coding.worktrees.title"),icon:"git-branch",variant:"ghost",attrs:{"data-coding-writer-directories-open":""}})}${renderButton({label:uiText.text("coding.context.open-beside"),icon:"columns",iconOnly:true,variant:"ghost",attrs:{"data-coding-open-beside":"",title:uiText.text("coding.context.open-beside-title")}})}<a class="mw-btn mw-btn--ghost" data-coding-memory-open data-memory-base="/projects/${project}/settings/memory?memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8" hidden>${p.escape(uiText.text("coding.memory.session"))}</a>${renderButton({label:uiText.text("coding.context.rename"),icon:"edit",iconOnly:true,variant:"ghost",attrs:{"data-coding-rename":"",hidden:true,title:uiText.text("coding.context.rename-title")}})}${renderButton({label:uiText.text("coding.context.archive"),variant:"ghost",attrs:{"data-coding-archive":"",hidden:true}})}<small data-coding-goal-label></small></div>
          <div class="coding-next-round mw-toolbar" role="group" data-coding-next-round hidden aria-label="${uiText("coding.next-round.label")}"></div>
          <div class="coding-input" data-coding-input>${renderComposer({ kind: "ai", labels: codingComposerLabels(uiText.text, true), placeholder: uiText.text("coding.composer.placeholder"), add: true,
            disabled: { caption: uiText.text("coding.composer.notice"), reason: uiText.text("coding.composer.reading-session") },
            controls: [{ kind: "select", id: "intent", label: uiText.text("coding.intent.label"), value: "discuss", options: codingIntentOptions(uiText.text, (intent) => !["parallel", "edit", "execute"].includes(intent)) }] })}</div>
          <button type="button" class="mw-btn mw-btn--ghost coding-model-setup" data-coding-model-setup hidden>${p.escape(uiText.text("coding.model.open-settings"))}</button><div class="mw-field__hint" data-coding-input-status role="status" hidden></div>
          <div class="coding-composer-footnote"><div class="coding-meter" data-coding-meter hidden>
                  <button class="mw-btn mw-btn--ghost coding-meter-toggle" type="button" data-coding-meter-toggle aria-expanded="false" aria-controls="coding-meter-panel" title="${p.escape(uiText.text("coding.meter.title"))}"><svg class="coding-meter-ring" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><circle cx="10" cy="10" r="8" data-coding-meter-fill></circle></svg><span data-coding-meter-label>${p.escape(uiText.text("coding.meter.label"))}</span></button>
                  <div class="coding-meter-panel" id="coding-meter-panel" data-coding-meter-panel role="region" aria-label="${p.escape(uiText.text("coding.meter.title"))}" hidden></div>
                </div><small class="coding-model-note" data-coding-model-note hidden></small></div>
        </div>
      </div>
      <aside class="coding-tools" data-coding-tools>
        <nav class="coding-tool-tabs mw-toolbar" aria-label="${p.escape(uiText.text("coding.results.tools"))}"><h3 class="coding-tools-title">${p.escape(uiText.text("coding.results.title"))}</h3>${tools}<button class="mw-btn mw-btn--ghost coding-results-close" type="button" data-coding-results-close aria-label="${p.escape(uiText.text("coding.results.back"))}" title="${p.escape(uiText.text("coding.results.back"))}">${p.icon("x")}</button></nav>
        <nav class="coding-results-index mw-toggle-group" data-slot="toggle-group" data-coding-results-index aria-label="${p.escape(uiText.text("coding.results.index"))}" hidden></nav>
        ${model.nested?.[CODING_COMPANION_RESULT_SLOT] ?? ""}
        <section class="coding-result coding-changed" data-coding-changed hidden aria-labelledby="coding-changed-title"><header class="coding-changed-head"><h3 id="coding-changed-title">${p.escape(uiText.text("coding.results.changed"))}</h3><span data-coding-changed-round></span></header><div class="coding-changed-list" data-coding-changed-list></div></section>
        <section class="coding-change" data-coding-change-reader aria-labelledby="coding-change-title" hidden>
          <header class="coding-change-head">
            <div class="coding-change-heading"><h3 id="coding-change-title">${p.escape(uiText.text("coding.change.title"))}</h3><p data-coding-change-summary></p></div>
            <div class="coding-change-actions"><div class="mw-toggle-group coding-change-layout" data-slot="toggle-group" role="group" aria-label="${p.escape(uiText.text("coding.change.layout"))}"><button type="button" class="mw-toggle is-current" aria-pressed="true" data-coding-change-layout="unified">${p.escape(uiText.text("coding.change.layout.unified"))}</button><button type="button" class="mw-toggle" aria-pressed="false" data-coding-change-layout="split">${p.escape(uiText.text("coding.change.layout.split"))}</button></div><button class="mw-btn mw-btn--ghost" type="button" data-coding-change-patch disabled title="${p.escape(uiText.text("coding.change.copy-patch-title"))}">${p.escape(uiText.text("coding.change.copy-patch"))}</button>
              <span class="coding-change-fixed" data-coding-change-fixed hidden>${p.icon("lock")}<span></span></span>
              <button class="mw-btn mw-btn--primary" type="button" data-coding-change-save>${p.escape(uiText.text("coding.change.save"))}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-coding-change-output disabled>${p.escape(uiText.text("coding.change.set-output"))}</button>
              <button class="mw-btn mw-btn--ghost coding-change-close" type="button" data-coding-change-close aria-label="${p.escape(uiText.text("coding.change.close"))}" title="${p.escape(uiText.text("coding.change.close"))}">${p.icon("x")}</button>
            </div>
          </header>
          <p class="coding-change-status" data-coding-change-status role="status"></p>
          <nav class="coding-change-files" data-coding-change-files aria-label="${p.escape(uiText.text("coding.change.files"))}"></nav>
          <div class="coding-change-body" data-coding-change-body></div>
          <p class="coding-change-note">${p.escape(uiText.text("coding.change.note"))}</p>
          <section class="coding-change-feedback" aria-labelledby="coding-feedback-title">
            <header><h4 id="coding-feedback-title">${p.escape(uiText.text("coding.feedback.title"))}</h4><span data-coding-feedback-count></span></header>
            <p data-coding-feedback-hint>${p.escape(uiText.text("coding.feedback.hint"))}</p>
            <div data-coding-feedback-list></div>
            <div class="coding-change-feedback-foot"><button class="mw-btn mw-btn--primary" type="button" data-coding-feedback-return disabled>${p.escape(uiText.text("coding.feedback.return"))}</button></div>
          </section>
        </section>
        <div data-coding-host-reviews hidden aria-label="${p.escape(uiText.text("coding.results.reviews"))}"></div>
        ${renderRecoverySection(p)}
        <section class="coding-result coding-commands" data-coding-commands aria-labelledby="coding-commands-title" hidden><h3 id="coding-commands-title">${p.escape(uiText.text("coding.commands.title"))}</h3></section>
        <section class="coding-result coding-outcomes" data-coding-outcomes hidden aria-labelledby="coding-outcomes-title"><h3 id="coding-outcomes-title">${p.escape(uiText.text("coding.outcomes.title"))}</h3><div data-coding-outcome-list></div></section>
        <section class="coding-result" data-coding-checkpoints aria-label="${p.escape(uiText.text("coding.checkpoints.title"))}">
          <details class="mw-disclosure coding-checkpoints"><summary>${p.escape(uiText.text("coding.checkpoints.title"))}</summary><p>${p.escape(uiText.text("coding.checkpoints.note"))}</p>
          <button class="mw-btn" type="button" data-coding-checkpoints-refresh>${p.escape(uiText.text("coding.checkpoints.refresh"))}</button>
          <p data-coding-checkpoints-status role="status">${p.escape(uiText.text("coding.checkpoints.choose-session"))}</p><div data-coding-checkpoints-list></div></details>
        </section>
        <section class="coding-result" data-coding-plan aria-label="${p.escape(uiText.text("coding.results.plan"))}" hidden></section>
        <section class="coding-result" data-coding-subagents aria-label="${p.escape(uiText.text("coding.results.subagents"))}" hidden></section>
        <section class="coding-result coding-cooperation" data-coding-cooperation aria-label="${p.escape(uiText.text("coding.results.cooperation"))}" hidden></section>
        <section class="coding-result coding-background" data-coding-background aria-label="${p.escape(uiText.text("coding.results.background"))}" hidden></section>
        <div class="coding-result coding-facts" data-coding-result aria-label="${p.escape(uiText.text("coding.results.run-details"))}"><p>${p.escape(uiText.text("coding.result.empty"))}</p></div>${panels}
      </aside>
    </div></div>
  </section>`;
}

function renderWorkspaceLine(workspacePath: string | null, p: CodingUiPrimitives): string {
  // A project with no workspace bound says so; it never shows a guessed path.
  if (workspacePath === null) {
    return `<span class="mw-status" data-tone="attention" data-mw-state="unavailable">${p.escape(uiText.text("coding.workspace.unbound"))}</span>`;
  }
  // The header names the place by its folder; the whole path is one hover away (screen-polish §6.4).
  return `<span class="coding-workspace" data-coding-workspace title="${p.escape(workspacePath)}">${p.icon("folder")}${p.escape(workspacePath.split("/").filter(Boolean).at(-1) ?? workspacePath)}</span>`;
}

function renderToolTab(tool: CodingToolAvailability, p: CodingUiPrimitives): string {
  const label = toolLabel(tool.page, p);
  // An unusable page keeps its tab, disabled, carrying the reason: hiding it
  // would leave the user wondering where it went.
  return `<button type="button" class="coding-tool-tab" data-coding-tool="${tool.page}"${tool.available ? "" : " disabled"}${tool.reason === undefined ? "" : ` title="${p.escape(tool.reason)}"`}>${p.escape(label)}</button>`;
}

function renderToolPanel(tool: CodingToolAvailability, p: CodingUiPrimitives): string {
  if (!tool.available) {
    return `<div class="coding-tool-panel is-unavailable" data-coding-tool-panel="${tool.page}" hidden>
      <div class="mw-empty"><span class="mw-empty__mark">${p.icon("blocked")}</span><p>${p.escape(tool.reason ?? uiText.text("coding.tool.unavailable"))}</p></div>
    </div>`;
  }
  return `<div class="coding-tool-panel" data-coding-tool-panel="${tool.page}" hidden></div>`;
}

function faceLabel(face: CodingDirectoryFace): string {
  return uiText.text(CODING_DIRECTORY_FACES.find((entry) => entry.face === face)?.label ?? face);
}

function filterLabel(filter: CodingDirectoryFilter, _p: CodingUiPrimitives): string {
  if (filter === "all") return uiText.text("coding.filter.all");
  if (filter === "running") return uiText.text("coding.filter.running");
  return uiText.text("coding.filter.needs-you");
}

function toolLabel(page: CodingToolAvailability["page"], _p: CodingUiPrimitives): string {
  if (page === "result") return uiText.text("coding.tool.result");
  if (page === "browser") return uiText.text("coding.tool.browser");
  if (page === "terminal") return uiText.text("coding.tool.terminal");
  return uiText.text("coding.tool.canvas");
}

export interface CodingSettingsModel {
  /** Roles this build offers, from the Agent Manifest. */
  readonly roles: ReadonlyArray<{ role_id: string; name: string; execution: string }>;
  /** Runtimes the Host registered, with whether each can run a writing role. */
  readonly runtimes: ReadonlyArray<{ runtime_id: string; display_name: string; can_write: boolean; can_command?: boolean; methods?: string }>;
  readonly project_href?: string | null;
  readonly project_name?: string;
  readonly projects?: ReadonlyArray<{ project_id: string; name: string }>;
  readonly mcp_connections?: ReadonlyArray<{ connection_id: string; display_name: string; mcp_endpoint?: string }>;
  readonly primitives: Pick<CodingUiPrimitives, "escape" | "text">;
}

export const codingSettingsDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_SETTINGS_UI_CONTRIBUTION_ID,
  kind: "settings-page",
  navigation_id: "coding-settings",
  label: "Coding",
  surfaces: [
    { surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" },
  ],
  slots: [],
};

/**
 * Coding's own settings.
 *
 * It states what this build can actually do rather than offering switches that
 * do nothing: which roles exist, and which Runtimes can carry a role that
 * writes. Model and credential settings belong to the Host and are linked, not
 * duplicated here.
 */
export function renderCodingSettings(model: CodingSettingsModel): string {
  const { primitives: p } = model;
  // POLISH-29/30: the same layout as every settings page: a title outside, one card of rows under it, one thing per row.
  const roles = model.roles.map((role) => {
    const id = CODING_ROLE_IDS.find(id => id === role.role_id);
    return renderSettingRow({
      name: id ? uiText.text(`coding.role.${id}`) : role.name,
      hint: role.role_id === "writers" ? uiText.text("coding.settings.role.writers") : role.role_id === "coordinator" ? uiText.text("coding.settings.role.coordinator") : executionLabel(role.execution, p),
    });
  }).join("");
  const runtimes = model.runtimes.length === 0
    ? `<p class="mw-settings-section__note">${p.escape(uiText.text("coding.settings.no-runtimes"))}</p>`
    : model.runtimes.map((runtime) => renderSettingRow({
      name: runtime.display_name,
      // Two sentences, both too long for the control's place: what it may do, then how it reads skills.
      hint: `${runtime.can_write ? runtime.can_command ? uiText.text("coding.settings.runtime.write-command") : uiText.text("coding.settings.runtime.write") : uiText.text("coding.settings.runtime.read-only")} ${runtime.methods === "partial" ? uiText.text("coding.settings.runtime.methods-partial") : runtime.methods === "supported" ? uiText.text("coding.settings.runtime.methods-supported") : uiText.text("coding.settings.runtime.methods-none")}`,
    })).join("");
  return `<section class="settings-document coding-settings" data-coding-settings>
    <style>${CODING_SETTINGS_STYLES}</style>
    <header class="settings-heading"><div class="settings-heading-title"><h1>${p.escape("Coding")}</h1></div>
      <p>${p.escape(uiText.text("coding.settings.lede"))}</p>
    </header>
    ${renderSettingsSection({ title: uiText.text("coding.settings.roles"), body: roles, attrs: { "aria-label": uiText.text("coding.attach.character") } })}
    ${renderSettingsSection({ title: uiText.text("coding.settings.runtimes"), body: runtimes, attrs: { "aria-label": uiText.text("coding.settings.runtimes") } })}
    ${model.project_href ? `<div data-coding-mcp-settings data-prefix="${p.escape(model.project_href)}">
      ${renderSettingsSection({ title: uiText.text("coding.settings.mcp.title"), attrs: { "aria-label": uiText.text("coding.settings.mcp.title") }, body: `${renderSettingRow({
        name: uiText.text("coding.settings.project-line", { name: model.project_name ?? uiText.text("coding.settings.current-project") }), nameAttrs: { "data-coding-project-line": true },
        hint: uiText.text("coding.settings.mcp.note"),
        control: `<a class="mw-btn mw-btn--secondary" href="/settings/coding-settings">${p.escape(uiText.text("coding.settings.switch-project"))}</a>`,
      })}<div class="mw-settings-section__block" data-mcp-servers></div>` })}
      ${renderSettingsSection({ title: uiText.text("coding.settings.mcp.add"), titleAttrs: { "data-mcp-form-title": true }, body: `<form data-mcp-config class="mw-settings-section__block coding-mcp-fields">
          <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.name"))}<input class="mw-input" name="label" required maxlength="128" aria-label="${p.escape(uiText.text("coding.settings.mcp.name-label"))}"></label>
          <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.transport"))}<select class="mw-select" name="transport" aria-label="${p.escape(uiText.text("coding.settings.mcp.transport-label"))}"><option value="http">${p.escape(uiText.text("coding.settings.mcp.transport.http"))}</option><option value="stdio">${p.escape(uiText.text("coding.settings.mcp.transport.stdio"))}</option></select></label>
          <div data-mcp-stdio class="coding-mcp-fields">
            <label class="mw-field">${p.escape(uiText.text("coding.settings.granted-workspace"))}<select class="mw-select" name="workspace" aria-label="${p.escape(uiText.text("coding.settings.mcp.workspace-label"))}"></select></label>
            <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.executable"))}<input class="mw-input" name="executable" aria-label="${p.escape(uiText.text("coding.settings.mcp.executable-label"))}"></label>
            <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.argv"))}<textarea class="mw-textarea" name="argv" aria-label="${p.escape(uiText.text("coding.settings.mcp.argv-label"))}">[]</textarea></label>
            <p>${p.escape(uiText.text("coding.settings.mcp.stdio-note"))}</p>
          </div>
          <div data-mcp-http class="coding-mcp-fields" hidden>
            <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.endpoint"))}<input class="mw-input" name="endpoint" aria-label="${p.escape(uiText.text("coding.settings.mcp.endpoint-label"))}" placeholder="https://example.com/mcp"></label>
            <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.auth"))}<select class="mw-select" name="auth" aria-label="${p.escape(uiText.text("coding.settings.mcp.auth-label"))}"><option value="none">${p.escape(uiText.text("coding.settings.mcp.auth.none"))}</option><option value="connection">${p.escape(uiText.text("coding.settings.mcp.auth.connection"))}</option><option value="keep-existing">${p.escape(uiText.text("coding.settings.mcp.auth.keep"))}</option></select></label>
            <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.account"))}<select class="mw-select" name="auth_connection_id" aria-label="${p.escape(uiText.text("coding.settings.mcp.account-label"))}"><option value="">${p.escape(uiText.text("coding.settings.mcp.choose-connection"))}</option>${(model.mcp_connections ?? []).map(connection => `<option value="${p.escape(connection.connection_id)}"${connection.mcp_endpoint ? ` data-mcp-endpoint="${p.escape(connection.mcp_endpoint)}"` : ""}>${p.escape(connection.display_name)}</option>`).join("")}</select></label><p>${p.escape(uiText.text("coding.settings.mcp.http-note"))}</p><a href="/settings/connections">${p.escape(uiText.text("coding.settings.mcp.connections"))}</a>
          </div>
          <label class="mw-field">${p.escape(uiText.text("coding.settings.mcp.timeout"))}<input class="mw-input" type="number" name="timeout" value="30000" min="1000" max="600000" aria-label="${p.escape(uiText.text("coding.settings.mcp.timeout-label"))}"></label>
          <label class="mw-check-row"><input class="mw-check" type="checkbox" name="enabled" checked>${p.escape(uiText.text("coding.settings.mcp.enabled"))}</label>
          <div>${renderButton({label:uiText.text("coding.settings.mcp.save"),type:"submit"})} ${renderButton({label:uiText.text("coding.settings.mcp.reset"),variant:"ghost",attrs:{"data-mcp-reset":""}})}</div>
        </form><p class="mw-settings-section__note" role="status" data-mcp-status>${p.escape(uiText.text("coding.settings.mcp.loading"))}</p>` })}
    </div>` : renderSettingsSection({ title: uiText.text("coding.settings.mcp.title"), attrs: { "aria-label": uiText.text("coding.settings.mcp.title") }, body: `<p class="mw-settings-section__note">${p.escape(uiText.text("coding.settings.choose-project"))}</p>${(model.projects ?? []).map(project => renderSettingRow({
      name: project.name,
      control: `<a class="mw-btn mw-btn--ghost" href="/settings/coding-settings?project=${encodeURIComponent(project.project_id)}" aria-label="${p.escape(project.name)}">${icon("chevron-right")}</a>`,
    })).join("")}` })}
  </section>`;
}

function executionLabel(execution: string, _p: Pick<CodingUiPrimitives, "text">): string {
  if (execution === "read-only") return uiText.text("coding.settings.execution.read-only");
  if (execution === "text-edit") return uiText.text("coding.settings.execution.text-edit");
  return uiText.text("coding.settings.execution.command");
}


/**
 * The page is drawn from the platform's settings context alone (its view declares no `settings_data`): the roles are this plugin's own, from its Agent Manifest, and the runtimes, projects and the project the page was opened from are the Host's.
 */
export function codingSettingsModel({ context, data, primitives }: SettingsPageModel): CodingSettingsModel {
  const rawConnections = data && typeof data === "object" && "mcp_connections" in data && Array.isArray((data as { mcp_connections?: unknown }).mcp_connections)
    ? (data as { mcp_connections: Array<{ connection_id: string; display_name: string; mcp_endpoint?: string }> }).mcp_connections
    : undefined;
  return {
    roles: codingAgentManifest.roles.map(role => ({ ...role, execution: role.execution ?? "read-only" })),
    runtimes: context.runtimes.map(runtime => ({ ...runtime,
      can_write: runtime.capabilities["text-edit"] !== "unsupported",
      can_command: runtime.capabilities.command !== "unsupported",
      methods: runtime.capabilities.skills,
    })),
    projects: context.projects.map(project => ({ project_id: project.project_id, name: project.name })),
    project_name: context.project?.name,
    project_href: context.project?.href ?? null,
    ...(rawConnections ? { mcp_connections: rawConnections } : {}),
    primitives,
  };
}

export const codingSettingsContribution: UiContribution<SettingsPageModel> = {
  descriptor: codingSettingsDescriptor,
  render: (request) => renderCodingSettings(codingSettingsModel(request.model)),
};

export interface CodingPendingReview {
  review_id: string;
  /** What kind of effect is waiting. Shown as-is, never softened. */
  kind: "text-edit" | "command" | "tool-operation" | "mcp" | "rewind";
  /** One safe line describing the effect, prepared by the Host. */
  summary: string;
}

export interface CodingReviewCardModel {
  readonly pending: readonly CodingPendingReview[];
  /** Where the Host's review surface lives. Coding links there; it never decides. */
  readonly review_href: string;
  readonly primitives: CodingUiPrimitives;
}

const REVIEW_KIND_LABEL: Record<CodingPendingReview["kind"], string> = {
  "text-edit": "coding.review.text-edit",
  command: "coding.review.command",
  "tool-operation": "coding.review.tool-operation",
  mcp: "coding.review.mcp",
  rewind: "coding.review.rewind",
};

/**
 * The card that appears in a session when the Run is waiting on approval.
 *
 * It is a summary and a way out, and deliberately nothing else: no approve
 * button, no "allow all", no remembered decision. Approving is the user's
 * action in the Host's own surface, and putting a shortcut here would let
 * Coding release its own side effects — which is the one thing the design says
 * it must not do. An empty list renders nothing rather than a reassuring
 * "no pending approvals", which would be noise in the middle of a conversation.
 */
export function renderPendingReviewCard(model: CodingReviewCardModel): string {
  const { primitives: p } = model;
  if (model.pending.length === 0) return "";
  const items = model.pending.slice(0, 3).map((review) => `<li>
    <span class="coding-review-kind">${p.escape(uiText.text(REVIEW_KIND_LABEL[review.kind]))}</span>
    <span class="coding-review-summary">${p.escape(review.summary)}</span>
  </li>`).join("");
  const more = model.pending.length > 3
    ? `<li class="coding-review-more">${p.escape(uiText.text("coding.review.more", { count: model.pending.length - 3 }))}</li>`
    : "";
  return `<aside class="coding-review-card" data-coding-review-card>
    <div class="mw-status" data-tone="attention" data-mw-state="approval">${p.escape(uiText.text("coding.review.waiting", { count: model.pending.length }))}</div>
    <ul class="coding-review-list">${items}${more}</ul>
    <a class="mw-button mw-button--primary" href="${p.escape(model.review_href)}" data-coding-review-open>${p.escape(uiText.text("coding.review.open"))}</a>
    <p class="coding-review-note">${p.escape(uiText.text("coding.review.note"))}</p>
  </aside>`;
}

export interface CodingReportModel {
  readonly title: string;
  /** Already-rendered Markdown. Coding does not parse it itself. */
  readonly body_html: string;
  readonly run_id: string;
  readonly primitives: CodingUiPrimitives;
}

/**
 * A report produced by one run.
 *
 * The body arrives already rendered by the shared Markdown path, so this only
 * frames it and says where it came from. A report with no provenance is just
 * text someone has to take on faith.
 */
export function renderCodingReport(model: CodingReportModel): string {
  const { primitives: p } = model;
  return `<article class="coding-report" data-coding-report="${p.escape(model.run_id)}">
    <header class="coding-report-head">
      <h1>${p.escape(model.title)}</h1>
      <p class="coding-report-source">${p.escape(uiText.text("coding.report.source", { run: model.run_id }))}</p>
    </header>
    <div class="coding-report-body mw-prose">${model.body_html}</div>
  </article>`;
}

export interface CodingIdentityModel {
  readonly identity: CodingIdentityView;
  readonly primitives: CodingUiPrimitives;
}

/**
 * What this run was frozen with.
 *
 * Every layer is rendered, empty ones included, with the reason they are empty
 * — "this project has stated no conventions" is something the user can act on,
 * while a missing section reads as nothing to see.
 *
 * There is no control here. Editing a frozen run's instructions would edit the
 * thing the Host froze in order to decide what the run may do; changing them is
 * changing the role, for the next run.
 */
export function renderCodingIdentity(model: CodingIdentityModel): string {
  const { primitives: p, identity } = model;
  const layers = identity.layers.map((layer) => {
    const body = layer.absent_reason !== undefined
      ? `<p class="coding-identity-absent">${p.escape(layer.absent_reason)}</p>`
      : `<ul class="coding-identity-entries">${layer.entries.map((entry) =>
        `<li data-prompt="${p.escape(entry.prompt_id)}">`
        + `<span class="coding-identity-id">${p.escape(entry.prompt_id)} · v${p.escape(entry.version)}</span>`
        + (entry.body === undefined ? "" : `<pre class="coding-identity-body">${p.escape(entry.body)}</pre>`)
        + `</li>`).join("")}</ul>`;
    return `<section class="coding-identity-layer" data-layer="${p.escape(layer.layer)}">`
      + `<h3>${p.escape(layer.title)}<span class="coding-identity-owner">${p.escape(layer.owner)}</span></h3>`
      + `${body}</section>`;
  }).join("");
  const tools = identity.host_tools.length === 0
    ? `<span class="coding-identity-tools" data-empty="true">${p.escape(uiText.text("coding.identity.no-tools"))}</span>`
    : `<span class="coding-identity-tools">${identity.host_tools.map((tool) => p.escape(tool)).join(" · ")}</span>`;
  return `<article class="coding-identity" data-role="${p.escape(identity.role_id)}" data-editable="false">
    <header class="coding-identity-head">
      <h2>${p.escape(identity.role_name)}</h2>
      <span class="coding-identity-execution">${p.escape(identity.execution)}</span>
      ${tools}
    </header>
    ${layers}
  </article>`;
}

export interface CodingUsageModel {
  readonly usage: AgentRunUsage;
  readonly primitives: CodingUiPrimitives;
}

/**
 * What this run cost.
 *
 * When the Runtime did not report usage, this says so. Showing 0 would read as
 * "this run was free", which is a different claim from "we do not know".
 */
export function renderCodingUsage(model: CodingUsageModel): string {
  const { primitives: p, usage } = model;
  const hasKnown = usage.coverage
    ? Object.values(usage.coverage).some(value => value !== "unknown")
    : usage.unavailable_reason === undefined;
  const state = !hasKnown ? "unknown" : usage.unavailable_reason ? "partial" : "known";
  return `<div class="coding-usage" data-coding-usage="${state}">
    ${hasKnown ? "" : `<span class="mw-status" data-tone="idle">${p.icon("help-circle")}${p.escape(uiText.text("coding.usage.unknown"))}</span>`}
    <span class="coding-usage-why">${p.escape(codingUsageSummary(usage, uiText.text))}</span>
  </div>`;
}
