import { t as uiText, renderButton, renderComposer, renderMenu, renderMenuItem, renderPageHead, renderSettingRow, renderSettingsSection, renderWell } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_PLUGIN_ID } from "../contract.js";
import { codingComposerLabels } from "../words.js";
import { homeListHtml, type HomeSession } from "./home-list.js";

/** The page's markup helpers, the caller's own. */
export interface CodingUiPrimitives {
  escape(value: unknown): string;
  icon(name: string): string;
}

/** Inputs to the inner content. The frame owns the surrounding root and its lifetime. */
export interface CodingUiModel {
  readonly project_id: string;
  readonly workspace_settings_href: string;
  readonly sessions: readonly HomeSession[];
  /** Host-authorized workspace, or null when this project has none bound. */
  readonly workspace_path: string | null;
  readonly primitives: CodingUiPrimitives;
}

/**
 * The front page: the project's conversations, what waits on the person first. The box in the bar writes to a conversation nobody has begun,
 * so there is nothing to make before writing (browser/main/home.ts). What is looked for now and then is one press away under the list.
 */
export function renderCodingHome(model: CodingUiModel): string {
  const settings = `<a class="mw-menu__item" role="menuitem" href="${model.primitives.escape("/settings/" + CODING_PLUGIN_ID + "?project=" + encodeURIComponent(model.project_id))}">${model.primitives.icon("settings")}<span data-slot="menu-item-label">${uiText("coding.home.settings")}</span></a>`;
  return `<section class="coding-home mw-scroll" data-coding-home aria-label="${uiText("coding.directory.list")}"><div class="coding-home__column">
      ${renderPageHead({ title: uiText.text("coding.directory.name"), countAttrs: { "data-coding-home-count": "" }, search: { label: uiText.text("coding.home.search"), attrs: { "data-coding-search": "" } },
        more: { id: "coding-home-more", help: true, items: renderMenuItem({ label: uiText.text("coding.home.folder"), iconName: "folder", attrs: { "data-coding-workspace-open": "" } }) + settings } })}
      <p class="coding-home__status" data-coding-home-status role="status"></p>
      <div class="coding-home__list" data-coding-sessions>${model.sessions.length ? homeListHtml(model.sessions) : ""}</div>
      ${renderWell({ label: uiText.text("coding.home.kept"), attrs: { "data-coding-home-kept": "" }, rows: [
        { name: uiText.text("coding.directory.archived"), value: "", attrs: { "data-coding-home-fold": "archived", "aria-expanded": false, "aria-controls": "coding-home-fold" } },
        { name: uiText.text("coding.artifacts.label"), value: "", attrs: { "data-coding-home-fold": "saved", "aria-expanded": false, "aria-controls": "coding-home-fold" } },
      ] })}
      <div class="coding-home__list" id="coding-home-fold" data-coding-home-fold-body hidden></div>
      ${renderButton({ label: uiText.text("coding.directory.more"), variant: "ghost", attrs: { "data-coding-archived-more": "", hidden: true } })}
      <div data-coding-home-next></div>
    </div></section>`;
}

/**
 * 「本轮设置」 (screen-polish §6.7): the model's rows, where to turn on or off what the turn may use, then 「规则 N」 (batch12-design §3.7), whose way out when the default directory is the default location is the project's 文件夹 settings.
 * The model's rows are the SDK's settings section (composer-model.ts fills its rows). The outer `coding-rules__body` is one item
 * of the form body's grid that keeps its own height: the rows clip what overflows them, so as a grid item of a body that is short
 * of room they would be squeezed to nothing instead of the body scrolling.
 */
function renderRulesDialog(p: CodingUiPrimitives, projectSettingsHref: string, accessHref: string): string {
  return `<dialog class="mw-dialog mw-dialog--form coding-rules" data-coding-rules-dialog data-coding-rules-settings="${p.escape(projectSettingsHref)}" aria-labelledby="coding-rules-title"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2 id="coding-rules-title">${uiText("coding.round-settings.title")}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-rules-close":""}})}</header>
      <section class="mw-form__body"><div class="coding-rules__body">${renderSettingsSection({ body: "", attrs: { "data-coding-round-model": "" } })}
        ${renderSettingsSection({ body: renderSettingRow({ name: uiText.text("coding.facts.actions"), hint: uiText.text("coding.round-settings.actions-hint"),
          control: renderButton({ label: uiText.text("coding.round-settings.actions-open"), variant: "secondary", size: "sm", href: accessHref, attrs: { "data-coding-rules-settings-link": "" } }) }) })}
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

/** The formats a conversation is saved in, in the place of the menu that led here (browser/main/export-talk.ts). */
function renderExportMenu(p: CodingUiPrimitives): string {
  return renderMenu({ labelledBy: "coding-export-title", className: "mw-anchored-menu coding-export", attrs: { id: "coding-export", popover: "auto", "data-menu-end": "" }, items: `<strong id="coding-export-title">${p.escape(uiText.text("coding.export.title"))}</strong>`
    + renderMenuItem({ label: uiText.text("coding.export.html"), description: uiText.text("coding.export.html-hint"), iconName: "globe", attrs: { "data-coding-export-as": "html" } })
    + renderMenuItem({ label: "Markdown", description: uiText.text("coding.export.markdown-hint"), iconName: "file", attrs: { "data-coding-export-as": "markdown" } })
    + `<p>${p.escape(uiText.text("coding.export.note"))}</p>` });
}

/** What is asked beside a conversation, on a page of its own (browser/main/aside.ts). */
function renderAside(p: CodingUiPrimitives): string {
  return `<section class="coding-aside" data-coding-aside aria-label="${p.escape(uiText.text("coding.aside.title"))}" hidden>
      <header class="coding-aside__head"><div><h2>${p.escape(uiText.text("coding.aside.title"))}</h2><p><button type="button" class="mw-btn mw-btn--link" data-coding-aside-about></button><span>${p.escape(uiText.text("coding.aside.unkept"))}</span></p></div>
        ${renderButton({ label: uiText.text("coding.aside.bring"), variant: "secondary", size: "sm", attrs: { "data-coding-aside-bring": "", hidden: true } })}${renderButton({ label: uiText.text("coding.aside.drop"), variant: "ghost", icon: "x", iconOnly: true, attrs: { title: uiText.text("coding.aside.drop"), "data-coding-aside-drop": "" } })}</header>
      <div class="coding-aside__list mw-scroll" data-coding-aside-list tabindex="0"><div class="coding-aside__empty" data-coding-aside-empty><strong>${p.escape(uiText.text("coding.aside.empty"))}</strong><span>${p.escape(uiText.text("coding.aside.empty-hint"))}</span></div><div class="coding-aside__asked-list" data-coding-aside-asked aria-live="polite"></div></div>
    </section>`;
}

export function renderCodingContent(model: CodingUiModel): string {
  const { primitives: p } = model;
  const project = encodeURIComponent(model.project_id);
  const settingsHref = "/settings/" + CODING_PLUGIN_ID + "?project=" + project;
  // The results panel is in reading order (screen-polish §6.5): what changed, what waits on a decision, the checks, the
  // outcomes, the checkpoints; then how the work was split, and the run's own details (paths, capability ids, usage) last.
  return `    <dialog class="mw-dialog mw-dialog--form" data-coding-step-dialog aria-label="${p.escape(uiText.text("coding.step.title"))}"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.step.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-step-close":""}})}</header>
      <section class="mw-form__body"><div data-coding-step-detail></div><p>${p.escape(uiText.text("coding.step.note"))}</p>
      <label class="mw-field"><span>${p.escape(uiText.text("coding.step.notes-label"))}</span><textarea class="mw-input" rows="4" data-coding-step-notes></textarea></label><p data-coding-step-status role="status"></p></section>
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
    <dialog class="mw-dialog mw-dialog--form" data-coding-worktrees-dialog aria-label="${p.escape(uiText.text("coding.worktrees.title"))}"><div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.worktrees.title"))}</h2>${renderButton({label:uiText.text("coding.common.close"),variant:"ghost",attrs:{"data-coding-worktrees-close":""}})}</header>
      <section class="mw-form__body"><div><p data-coding-worktrees-parent></p><p>${p.escape(uiText.text("coding.worktrees.note"))}</p>
      <p>${p.escape(uiText.text("coding.worktrees.note-use"))}</p></div>
      <div data-coding-worktrees-list></div><p data-coding-worktrees-status role="status"></p></section>
      <footer class="mw-form__footer">${renderButton({label:uiText.text("coding.worktrees.refresh"),variant:"secondary",attrs:{"data-coding-worktrees-refresh":""}})}${renderButton({label:uiText.text("coding.worktrees.create"),attrs:{"data-coding-worktrees-create":""}})}</footer>
    </div></dialog>
    <dialog class="mw-dialog mw-dialog--form" data-coding-workspace-dialog aria-label="${p.escape(uiText.text("coding.workspace.title"))}"><form class="mw-form mw-dialog__shell" data-coding-workspace-form>
      <header class="mw-form__header"><h2>${p.escape(uiText.text("coding.workspace.title"))}</h2><button class="mw-btn" type="button" data-coding-workspace-close>${p.escape(uiText.text("coding.common.close"))}</button></header>
      <section class="mw-form__body"><label class="mw-field">${p.escape(uiText.text("coding.workspace.linked"))}<select class="mw-select" data-coding-workspace-choice></select></label>
      <div><button class="mw-btn mw-btn--secondary" type="button" data-coding-workspace-add>${p.icon("folder")}${p.escape(uiText.text("coding.workspace.link-new"))}</button></div>
      <p>${p.escape(uiText.text("coding.workspace.note"))}</p><p data-coding-workspace-error role="alert"></p></section>
      <footer class="mw-form__footer"><button class="mw-btn mw-btn--primary" type="submit">${p.escape(uiText.text("coding.workspace.use"))}</button></footer>
    </form></dialog>${renderRulesDialog(p, model.workspace_settings_href, "/settings/runtimes?client=agent%3Aprologue&project=" + project)}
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
        <label class="mw-form__field">${p.escape(uiText.text("coding.progress.summary"))}<textarea class="mw-textarea" data-coding-progress-summary rows="4" placeholder="${p.escape(uiText.text("coding.progress.summary-placeholder"))}"></textarea></label>
        <label class="mw-form__field">${p.escape(uiText.text("coding.progress.next"))}<textarea class="mw-textarea" data-coding-progress-next rows="2"></textarea></label>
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
    <div class="coding-layout">${renderCodingHome(model)}${renderAside(p)}
    <div class="coding-stage" data-coding-stage>
      <div class="coding-dialogue mw-frame" data-slot="frame" data-coding-dialogue>
        <header class="coding-dialogue-head mw-frame__header" data-coding-dialogue-head>
          <div class="coding-identity"><button class="mw-btn mw-btn--ghost mw-btn--icon-only coding-home-back" type="button" data-coding-home-open aria-label="${p.escape(uiText.text("coding.dialogue.back-to-list"))}" title="${p.escape(uiText.text("coding.dialogue.session-list"))}">${p.icon("chevron-left")}${p.icon("list")}</button><div class="coding-identity-copy mw-frame__heading"><h2 data-coding-title-place><button type="button" class="coding-title" data-coding-rename title="${p.escape(uiText.text("coding.context.rename-title"))}">${p.icon("edit")}<span data-coding-title>${p.escape(uiText.text("coding.dialogue.empty-title"))}</span></button></h2><p class="coding-workspace-chip"><span data-coding-workspace-label>${renderWorkspaceLine(model.workspace_path, p)}</span><button type="button" class="mw-btn mw-btn--link" data-coding-goal-visit hidden></button></p></div></div>
          <div class="coding-records" data-coding-records hidden></div>
          <div class="coding-head-actions"><span data-coding-network></span>${renderButton({ label: uiText.text("coding.aside.open"), variant: "ghost", icon: "message", iconOnly: true, disabled: true, attrs: { title: uiText.text("coding.aside.open") + " /btw", "data-coding-aside-open": "" } })}${renderButton({ label: uiText.text("coding.fork.command"), variant: "ghost", icon: "git-branch", iconOnly: true, disabled: true, attrs: { title: uiText.text("coding.fork.command") + " /fork", "data-coding-fork": "" } })}<button class="mw-btn mw-btn--ghost coding-results-toggle" type="button" data-coding-results-open title="${p.escape(uiText.text("coding.results.title"))}" aria-label="${p.escape(uiText.text("coding.results.title"))}">${p.icon("panel")}<span class="mw-sr-only" data-coding-results-label>${p.escape(uiText.text("coding.results.title"))}</span><span class="coding-results-count" data-coding-results-count hidden></span></button>${renderButton({ label: uiText.text("coding.head.more"), variant: "ghost", icon: "more", iconOnly: true, attrs: { id: "coding-head-more-button", title: uiText.text("coding.head.more"), "data-anchored-menu": true, popovertarget: "coding-head-more", "aria-controls": "coding-head-more", "aria-haspopup": "menu", "aria-expanded": "false" } })}${renderMenu({ labelledBy: "coding-head-more-button", className: "mw-anchored-menu", attrs: { id: "coding-head-more", popover: "auto" }, items: [
            renderMenuItem({ label: uiText.text("coding.export.title"), iconName: "download", attrs: { "data-coding-export": "", disabled: true } }),
            renderMenuItem({ label: uiText.text("coding.context.workspace"), iconName: "folder", attrs: { "data-coding-workspace-open": "" } }),
            renderMenuItem({ label: uiText.text("coding.worktrees.title"), iconName: "git-branch", attrs: { "data-coding-worktrees-open": "" } }),
            renderMenuItem({ label: uiText.text("coding.goal.link"), iconName: "target", attrs: { "data-coding-goal-open": "" } }),
            renderMenuItem({ label: uiText.text("coding.context.open-beside"), iconName: "columns", attrs: { "data-coding-open-beside": "" } }),
            renderMenuItem({ label: uiText.text("coding.memory.session"), iconName: "sparkles", attrs: { "data-coding-memory-open": "", hidden: true } }),
            renderMenuItem({ label: uiText.text("coding.priority.mark"), checked: false, attrs: { "data-coding-priority": "", title: uiText.text("coding.priority.title") } }),
            renderMenuItem({ label: uiText.text("coding.context.archive"), iconName: "archive", attrs: { "data-coding-archive": "" } }),
          ].join("") })}${renderExportMenu(p)}</div>
        </header>
        <div class="coding-record-path" data-coding-record-path hidden></div>
        <div class="coding-record-path" data-coding-record-work hidden></div>
        <div class="coding-turns mw-scroll mw-frame__panel" data-coding-turns tabindex="0" aria-label="${p.escape(uiText.text("coding.dialogue.turns"))}"></div>
        <section class="coding-turns" data-coding-report-reader aria-label="${p.escape(uiText.text("coding.report.label"))}" tabindex="0" hidden>
          <header><button class="mw-btn mw-btn--ghost" type="button" data-coding-report-close>${p.icon("chevron-left")}<span>${p.escape(uiText.text("coding.report.back"))}</span></button><button class="mw-btn mw-btn--primary" type="button" data-coding-report-save>${p.escape(uiText.text("coding.report.save"))}</button><button class="mw-btn mw-btn--ghost" type="button" data-coding-report-progress hidden>${p.escape(uiText.text("coding.progress.title"))}</button><button class="mw-btn mw-btn--ghost" type="button" data-coding-report-output hidden>${p.escape(uiText.text("coding.report.set-output"))}</button></header>
          <p data-coding-report-status role="status"></p><p data-coding-report-output-status role="status" hidden></p><div data-coding-report-body></div>
        </section>
        <section class="coding-record mw-scroll" data-coding-record tabindex="-1" aria-label="${uiText("coding.records.label")}"></section>
        <section class="coding-record coding-record-tasks mw-scroll" data-coding-record-tasks tabindex="-1" aria-label="${uiText("coding.tasks.label")}"></section>
        <section class="coding-record-child" data-coding-record-child hidden></section>
        <button class="mw-btn coding-jump" type="button" data-coding-latest hidden>${p.icon("chevron-down")}<span>${p.escape(uiText.text("coding.dialogue.latest"))}</span></button>
        <p class="coding-status" data-coding-status role="status" aria-live="polite"></p>
        <section class="coding-overlap" data-coding-overlap role="group" hidden></section>
        <div class="coding-queued" data-coding-queued role="status" hidden></div>
        <div class="coding-composer mw-frame__footer" data-coding-composer><div class="coding-tasks-line" data-coding-tasks-line hidden></div><div data-coding-steps hidden></div>
          <div class="coding-next-round mw-toolbar" role="group" data-coding-next-round hidden aria-label="${uiText("coding.next-round.label")}"></div>
          <div class="coding-input" data-coding-input>${renderComposer({ kind: "ai", labels: codingComposerLabels(uiText.text, true), placeholder: uiText.text("coding.composer.placeholder"), add: true,
            disabled: { caption: uiText.text("coding.composer.notice"), reason: uiText.text("coding.composer.reading-session") } })}</div>
          <div class="mw-field__hint" data-coding-input-status role="status" hidden></div>
          <div class="coding-composer-footnote"><div class="coding-meter" data-coding-meter hidden>
                  <button class="mw-btn mw-btn--ghost coding-meter-toggle" type="button" data-coding-meter-toggle aria-expanded="false" aria-controls="coding-meter-panel" title="${p.escape(uiText.text("coding.meter.title"))}"><svg class="coding-meter-ring" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><circle cx="10" cy="10" r="8" data-coding-meter-fill></circle></svg><span data-coding-meter-label>${p.escape(uiText.text("coding.meter.label"))}</span></button>
                  <div class="coding-meter-panel" id="coding-meter-panel" data-coding-meter-panel role="region" aria-label="${p.escape(uiText.text("coding.meter.title"))}" hidden></div>
                </div><small class="coding-model-note" data-coding-model-note hidden></small></div>
        </div>
      </div>
      <aside class="coding-tools" data-coding-tools>
        <nav class="coding-tool-tabs mw-toolbar" aria-label="${p.escape(uiText.text("coding.results.tools"))}"><h3 class="coding-tools-title">${p.escape(uiText.text("coding.results.title"))}</h3><button class="mw-btn mw-btn--ghost coding-results-close" type="button" data-coding-results-close aria-label="${p.escape(uiText.text("coding.results.back"))}" title="${p.escape(uiText.text("coding.results.back"))}">${p.icon("x")}</button></nav>
        <nav class="coding-results-index mw-toggle-group" data-slot="toggle-group" data-view-switch data-coding-results-index aria-label="${p.escape(uiText.text("coding.results.index"))}" hidden></nav>
        <section class="coding-result coding-changed" data-coding-changed hidden aria-labelledby="coding-changed-title"><header class="coding-changed-head"><h3 id="coding-changed-title">${p.escape(uiText.text("coding.results.changed"))}</h3><span data-coding-changed-round></span></header><div class="coding-changed-list" data-coding-changed-list></div></section>
        <section class="coding-change" data-coding-change-reader aria-labelledby="coding-change-title" hidden>
          <header class="coding-change-head">
            <div class="coding-change-heading"><h3 id="coding-change-title">${p.escape(uiText.text("coding.change.title"))}</h3><p data-coding-change-summary></p></div>
            <div class="coding-change-actions"><div class="mw-toggle-group coding-change-layout" data-slot="toggle-group" data-view-switch role="group" aria-label="${p.escape(uiText.text("coding.change.layout"))}"><button type="button" class="mw-toggle is-current" aria-pressed="true" data-coding-change-layout="unified">${p.escape(uiText.text("coding.change.layout.unified"))}</button><button type="button" class="mw-toggle" aria-pressed="false" data-coding-change-layout="split">${p.escape(uiText.text("coding.change.layout.split"))}</button></div><button class="mw-btn mw-btn--ghost" type="button" data-coding-change-patch disabled title="${p.escape(uiText.text("coding.change.copy-patch-title"))}">${p.escape(uiText.text("coding.change.copy-patch"))}</button>
              <span class="coding-change-fixed" data-coding-change-fixed hidden>${p.icon("lock")}<span></span></span>
              <button class="mw-btn mw-btn--ghost" type="button" data-coding-change-save>${p.escape(uiText.text("coding.change.save"))}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-coding-change-output disabled>${p.escape(uiText.text("coding.change.set-output"))}</button>
              <button class="mw-btn mw-btn--ghost coding-change-close" type="button" data-coding-change-close aria-label="${p.escape(uiText.text("coding.change.close"))}" title="${p.escape(uiText.text("coding.change.close"))}">${p.icon("x")}</button>
            </div>
          </header>
          <p class="coding-change-status" data-coding-change-status role="status"></p>
          <nav class="coding-change-files" data-coding-change-files aria-label="${p.escape(uiText.text("coding.change.files"))}"></nav>
          <div class="coding-change-body" data-coding-change-body></div>
          <p class="coding-change-note">${p.escape(uiText.text("coding.change.note"))}</p>
          <footer class="coding-verdict" data-coding-verdict hidden></footer>
        </section>
        <div data-coding-worktree-reviews></div><div data-coding-host-reviews hidden aria-label="${p.escape(uiText.text("coding.results.reviews"))}"></div>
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
        <section class="coding-result coding-mail" data-coding-mail aria-label="${p.escape(uiText.text("coding.mail.title"))}" hidden></section>
        <section class="coding-result coding-background" data-coding-background aria-label="${p.escape(uiText.text("coding.results.background"))}" hidden></section>
        <div class="coding-result coding-facts" data-coding-result aria-label="${p.escape(uiText.text("coding.results.run-details"))}"><p>${p.escape(uiText.text("coding.result.empty"))}</p></div>
      </aside>
    </div></div>`;
}

function renderWorkspaceLine(workspacePath: string | null, p: CodingUiPrimitives): string {
  // A project with no workspace bound says so; it never shows a guessed path.
  if (workspacePath === null) {
    return `<span class="mw-status" data-tone="attention" data-mw-state="unavailable">${p.escape(uiText.text("coding.workspace.unbound"))}</span>`;
  }
  // The header names the place by its folder; the whole path is one hover away (screen-polish §6.4).
  return `<span class="coding-workspace" data-coding-workspace title="${p.escape(workspacePath)}">${p.icon("folder")}${p.escape(workspacePath.split("/").filter(Boolean).at(-1) ?? workspacePath)}</span>`;
}
