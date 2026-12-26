import { renderDialog } from "@molis-ai/molis-work-design-system";
import { escapeHtml, renderButton, renderComposer, renderMenu, renderMenuItem, renderRadioGroup, renderSelect, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels } from "./assistant-composer-labels.js";
import { renderContextCard, renderInfoLists, renderInfoTabs } from "./work-line-parts.js";
import { renderDiscussionBottomStream, renderDiscussionCarried, renderDiscussionSidePane } from "./discussion-unified.js";

const MODE_WORD = {
  "read-only": "workbench.authorization.read-only",
  confirm: "workbench.authorization.confirm",
  automatic: "workbench.authorization.automatic",
} as const;

function renderPermissionDialog(labelledBy: string, dialogAttr: string, defaultMode: "confirm" | "automatic"): string {
  return renderDialog({
    labelledBy, title: uiText.text("workbench.authorization.choose"), closeLabel: uiText.text("common.control.close"),
    className: "assistant-permission-dialog", attrs: { [dialogAttr]: true },
    body: `<p class="settings-muted" data-permission-work></p><div class="authorization-layout">
      <div>
        ${renderRadioGroup({ legend: uiText.text("workbench.authorization.mode"), name: "mode", items: (["read-only", "confirm", "automatic"] as const).map(value =>
          ({ value, label: uiText.text(MODE_WORD[value]), checked: value === defaultMode })) })}
        <p data-permission-mode-note></p>
      </div>
      <div class="authorization-detail">
        <h3>${uiText.text("workbench.authorization.allowed")}</h3><div data-permission-scope></div>
        ${renderRadioGroup({ legend: uiText.text("workbench.authorization.lifetime"), name: "lifetime", items: [
          { value: "work", label: uiText.text("workbench.authorization.work"), checked: true }, { value: "ongoing", label: uiText.text("workbench.authorization.ongoing") },
        ] })}
        <p data-permission-lifetime-note></p>
      </div>
    </div><p role="status" data-permission-status></p><p class="settings-form-error" role="alert" data-permission-error hidden></p>`,
    footer: renderButton({ variant: "ghost", label: uiText.text("common.control.cancel"), attrs: { "data-dialog-close": true } })
      + renderButton({ variant: "primary", label: uiText.text("workbench.authorization.save"), type: "submit", attrs: { "data-permission-save": true, disabled: true } }),
  });
}

export function renderAssistantPermissions() {
  return renderPermissionDialog("assistant-permission-title", "data-assistant-permission-dialog", "confirm");
}

/** Uses the same permission layout for an exact command or tool proposal in the Host's review surface. */
export function renderReviewPermission() {
  return renderPermissionDialog("review-permission-title", "data-review-permission-dialog", "automatic");
}

export const AUTHORIZATION_LAYOUT_STYLES = [
  ".assistant-permission-dialog{width:min(690px,calc(100% - 24px))}",
  ".assistant-permission-dialog .mw-form__body{overflow:auto}",
  ".authorization-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:16px;align-items:start}",
  ".authorization-detail{border:1px solid var(--line);border-radius:var(--radius-control);padding:16px;min-width:0;overflow-wrap:anywhere}",
  ".authorization-detail :is(h3,h4){margin:0 0 8px}",
  ".authorization-detail pre{max-height:12em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}",
  ".authorization-detail fieldset{margin-top:12px}",
  ".authorization-detail p,.assistant-permission-dialog [data-permission-mode-note]{color:var(--muted)}",
  ".authorization-detail label:has(input[type=checkbox]){display:flex;align-items:center;min-height:44px;gap:8px}",
  "@media(max-width:600px){.authorization-layout{grid-template-columns:1fr}}",
].join("");

export function renderAutomationRecommendations() {
  return renderDialog({
    labelledBy: "automation-title", title: uiText.text("workbench.automation.title"), closeLabel: uiText.text("common.control.close"),
    className: "automation-dialog", attrs: { "data-automation-dialog": true },
    body: '<p data-automation-progress role="status"></p><p data-automation-error role="alert" hidden></p><div data-automation-result></div>',
    footer: renderButton({ label: uiText.text("common.control.retry"), variant: "ghost", attrs: { "data-automation-retry": true, hidden: true } })
      + '<div data-automation-destination hidden>' + renderSelect({ attrs: { "aria-label": uiText.text("workbench.automation.choose-plugin") } }) + '</div>'
      + renderButton({ label: uiText.text("workbench.automation.save"), variant: "primary", attrs: { "data-automation-save": true, hidden: true } }),
  });
}

export const AUTOMATION_STYLES = `
.automation-dialog { width: min(680px, calc(100% - 24px)); }
.automation-dialog .mw-form__body { overflow: auto; }
.automation-dialog section { padding-block: 12px; border-bottom: 1px solid var(--line); }
.automation-dialog :is(section h3,details summary) { color: var(--ink); }
.automation-dialog h3 { font-size: 13px; margin: 0 0 8px; }
.automation-dialog details { padding-block: 6px; }
.automation-dialog summary { cursor: pointer; line-height: 1.5; }
.automation-dialog [data-automation-error] { color: var(--danger, var(--ink)); }
.automation-dialog :is(p, li) { overflow-wrap: anywhere; }
.automation-dialog .automation-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.automation-dialog p:empty { display: none; }
`;

/** The glyphs the side pane draws for kinds of things and states, rendered once from the shared icon set. */
const ASSISTANT_GLYPHS: readonly PluginIconName[] = ["file", "note", "image", "zap", "check", "circle", "clock", "flag", "undo", "edit", "alert", "circle-alert", "sparkles", "package",
  "code", "idea", "inbox", "target", "database", "workflow", "upload", "bell", "paperclip", "text", "status-waiting", "x",
  "question", "shield", "terminal", "external", "eye", "search", "list", "refresh", "folder", "git-branch", "link", "user", "message",
  "sidebar", "back", "arrow", "panel", "pin", "pin-off", "more", "archive", "chevron-down"];

/**
 * The resident Assistant: its conversation (the conversation column, as wide as the input, under one line that names what is
 * talked about; the information column to its right, over the card stack: specs/screen-polish §4「底栏第十三版」) and the platform's composer (unified-input K3), drawn here as its first screen so
 * nothing moves when the island mounts it: who the next message goes to, the text, ＋ and send. Where to go lives at the bar's
 * left and search in the project menu (and ⌘K); the project list uses the same Dock. The panel header names the conversation.
 */
export function renderAssistantDock(primitives: { readText(value: string): string; icon(name: PluginIconName): string }): string {
  const { icon } = primitives;
  // The conversation column's keys: 28px, a glyph each, named for a reader and on hover.
  const key = (attr: string, glyph: PluginIconName, label: string, more = "", inside = "") => `<button class="dock-window-action" type="button" ${attr} aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${more}>${icon(glyph)}${inside}</button>`;
  const add = uiText.text("common.conversation.input.next-boundary");
  return `<div class="bar-center mw-capsule" data-assistant-island>
      <span class="work-line-paper" aria-hidden="true"></span>
      <section class="assistant-panel" id="assistant-panel" data-assistant-panel aria-label="${uiText("workbench.assistant-dock.assistant")}" hidden>
        <template data-assistant-glyphs>${ASSISTANT_GLYPHS.map((name) => `<span data-glyph="${name}">${icon(name)}</span>`).join("")}</template>
        <div class="assistant-body">
          <div class="assistant-main">
            <header class="assistant-head" data-assistant-head>
              <span class="assistant-head-mark" data-assistant-head-mark aria-hidden="true"></span>
              <h2 class="assistant-head-title" data-assistant-head-title></h2>
              <span class="assistant-head-note" data-assistant-head-note></span>
              <span class="assistant-head-actions">
                ${key("data-assistant-terminal-split", "columns", uiText.text("workbench.assistant-terminal.split"), " hidden")}
                ${key("data-assistant-terminal", "terminal", uiText.text("workbench.assistant-terminal.title"), ` aria-pressed="false" hidden`)}
                <button class="dock-window-action assistant-library-key" type="button" data-assistant-library-key aria-haspopup="dialog" aria-expanded="false" hidden>${icon("paperclip")}<span>${uiText("workbench.assistant-reading.library-short")}</span> <span class="mw-num" data-assistant-library-count></span></button>
                ${key("data-assistant-side-toggle", "list", uiText.text("workbench.assistant-dock.information"), ` aria-expanded="false" aria-controls="assistant-side"`, `<span class="assistant-side-dot" data-assistant-side-dot hidden></span>`)}
                ${key("data-assistant-pair", "columns", uiText.text("workbench.assistant-dock.pair"), ' aria-pressed="false" hidden')}
                ${key("data-assistant-expand", "maximize", uiText.text("workbench.assistant-dock.maximize"))}
                ${key("data-assistant-retract", "minus", uiText.text("workbench.assistant-dock.restore"), " hidden")}
                ${key("data-assistant-more", "more", uiText.text("workbench.assistant-dock.more"), ` aria-haspopup="menu" aria-expanded="false" aria-controls="assistant-more"`)}
                ${key("data-assistant-panel-close", "chevron-down", uiText.text("workbench.assistant-dock.minimize"))}
              </span>
              ${renderMenu({ className: "assistant-more", attrs: { id: "assistant-more", "data-assistant-more-menu": "", hidden: "", "aria-label": uiText.text("workbench.assistant-dock.more") },
                items: renderMenuItem({ label: uiText.text("workbench.assistant-dock.start-new-piece-work"), iconName: "plus", attrs: { "data-assistant-new": "" } })
                  + renderMenuItem({ label: uiText.text("workbench.assistant-dock.all-work"), iconName: "list", attrs: { "data-assistant-works-toggle": "", "aria-controls": "assistant-works" } })
                  + renderMenuItem({ label: uiText.text("workbench.assistant-dock.maximize"), iconName: "maximize", attrs: { "data-assistant-expand-menu": "", hidden: "" } })
                  + renderMenuItem({ label: uiText.text("workbench.assistant-reading.library-short"), iconName: "paperclip", attrs: { "data-assistant-library-item": "", hidden: "" } })
                  + renderMenuItem({ label: uiText.text("workbench.handoff.open"), iconName: "arrow", attrs: { "data-assistant-handoff": "", hidden: "" } })
                  + renderMenuItem({ label: uiText.text("workbench.assistant-dock.pause"), iconName: "pause", attrs: { "data-assistant-control": "pause", hidden: "" } })
                  + renderMenuItem({ label: uiText.text("workbench.assistant-dock.details"), iconName: "info", attrs: { "data-info-details-open": "", "aria-controls": "info-details" } })
                  + renderMenuItem({ label: uiText.text("workbench.discussion.dock-right"), iconName: "panel", attrs: { "data-discussion-dock-right": "", hidden: "" } }) })}
            </header>
            <nav class="assistant-works" id="assistant-works" data-assistant-works aria-label="${uiText("workbench.assistant-dock.all-work")}" hidden></nav>
            <div class="assistant-page-takes" data-assistant-page-takes hidden>${icon("message")}<p><b>${uiText("workbench.assistant-dock.page-takes-title")}</b>${uiText("workbench.assistant-dock.page-takes-words")}</p>${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.assistant-dock.ask-assistant-instead"), attrs: { "data-assistant-ask-assistant": "" } })}</div>
            <div class="assistant-strip" data-assistant-strip hidden>
              <span class="assistant-state" data-assistant-strip-state></span>
              <span class="assistant-strip-now" data-assistant-strip-now></span>
              <span class="assistant-strip-actions">
                <button class="assistant-control" type="button" data-assistant-control="resume" hidden>${uiText("workbench.assistant-dock.continue")}</button>
                <button class="assistant-control assistant-control--stop" type="button" data-assistant-control="stop" hidden>${uiText("workbench.assistant-dock.stop")}</button><button class="assistant-control" type="button" data-assistant-control="stop" data-keep-connections hidden>${uiText("workbench.assistant-dock.stop-task-keep-connecting")}</button>
              </span>
            </div>
            <div class="assistant-thread" data-assistant-thread role="log" aria-live="polite" aria-relevant="additions">
              <p class="assistant-empty" data-assistant-empty></p>
              <p class="assistant-event-hint" data-assistant-event-hint hidden></p>
            </div>
            ${renderDiscussionBottomStream()}
            <button class="assistant-jump" type="button" data-assistant-jump hidden></button>
          </div>
          <aside class="assistant-side" id="assistant-side" data-assistant-side data-info="info" aria-label="${uiText("workbench.assistant-dock.information")}">
            ${renderInfoTabs()}
            <div class="info-pane" id="info-pane" data-info-pane role="tabpanel" aria-labelledby="info-tab-info">
            <div class="assistant-event-card" data-assistant-event-card hidden></div>
            <div class="work-card work-place-card" data-info-place></div>
            <section class="assistant-library-card" data-info-library aria-labelledby="info-library-title" hidden><h4 id="info-library-title">${uiText("workbench.assistant-reading.library")}</h4><div class="assistant-library" data-info-library-list></div></section>
            ${renderContextCard()}
            </div>
            <section class="info-details" id="info-details" data-info-details aria-label="${uiText("workbench.assistant-dock.details")}" hidden>
            <header class="info-details-head">${renderButton({ variant: "ghost", size: "sm", icon: "back", iconOnly: true, label: uiText.text("workbench.work-line.back"), attrs: { "data-info-details-close": "" } })}<strong>${uiText("workbench.assistant-dock.details")}</strong></header>
            <div class="info-details-body">
            <div class="assistant-empty-list" data-assistant-empty-list></div>
            <section class="assistant-summary" aria-label="${uiText("workbench.assistant-dock.overview")}">
              <div class="assistant-summary-top">
                <p class="assistant-summary-state"><span class="assistant-state" data-assistant-work-state></span></p>
                <span class="assistant-summary-controls">
                  <button class="assistant-control" type="button" data-assistant-memory hidden>${uiText("workbench.assistant-dock.session-memory")}</button>
                  <button class="assistant-control" type="button" data-assistant-control="pause" hidden>${uiText("workbench.assistant-dock.pause")}</button>
                  <button class="assistant-control" type="button" data-assistant-control="resume" hidden>${uiText("workbench.assistant-dock.continue")}</button>
                  <button class="assistant-control assistant-control--stop" type="button" data-assistant-control="stop" hidden>${uiText("workbench.assistant-dock.stop")}</button><button class="assistant-control" type="button" data-assistant-control="stop" data-keep-connections hidden>${uiText("workbench.assistant-dock.stop-task-keep-connecting")}</button>
                </span>
              </div>
              <p class="assistant-summary-title" data-assistant-work-title>${uiText("workbench.assistant-dock.new-work")}</p>
              ${renderButton({ variant: "ghost", size: "sm", icon: "shield", label: uiText.text("workbench.authorization.choose"), attrs: { "data-assistant-permission-open": "", "data-assistant-permission-summary": true, hidden: true } })}
              ${renderButton({ variant: "ghost", size: "sm", icon: "sparkles", label: uiText.text("workbench.automation.title"), attrs: { "data-automation-open": "", "data-assistant-automation": true, hidden: true } })}
              <p class="assistant-summary-now" data-assistant-now hidden></p>
              <dl class="assistant-summary-meta" data-assistant-meta></dl>
            </section>
            <section class="assistant-block assistant-block--attention" data-assistant-block="attention" aria-label="${uiText("workbench.assistant-dock.still-waiting")}" hidden></section>
            <section class="assistant-block" data-assistant-block="path" aria-label="${uiText("workbench.assistant-dock.path")}" hidden></section>
            <section class="assistant-block" data-assistant-block="environment" aria-label="${uiText("workbench.assistant-dock.where-runs")}" hidden></section>
            <section class="assistant-block" data-assistant-block="materials" aria-label="${uiText("workbench.assistant-dock.context")}" hidden></section>
            <section class="assistant-block" data-assistant-block="tools" aria-label="${uiText("workbench.assistant-dock.connections-tools")}" hidden></section>
            <section class="assistant-block" data-assistant-block="results" aria-label="${uiText("workbench.assistant-dock.output")}" hidden></section>
            <section class="assistant-block" data-assistant-block="changes" aria-label="${uiText("workbench.assistant-dock.changes")}" hidden></section>
            <section class="assistant-block" data-assistant-block="background" aria-label="${uiText("workbench.assistant-dock.background-job")}" hidden></section>
            <section class="assistant-block assistant-block--usage" data-assistant-usage hidden></section>
            </div>
            </section>
            ${renderInfoLists()}
            ${renderDiscussionSidePane()}
          </aside>
        </div>
      </section>${renderAssistantPermissions()}${renderReviewPermission()}${renderAutomationRecommendations()}
      <p class="settings-form-error" data-automation-load-error role="alert" hidden></p>
      <div class="assistant-context-strip" data-assistant-context-strip role="group" hidden></div>
      ${renderDiscussionCarried()}
      <div class="assistant-next-row" data-assistant-next-row hidden></div>
      <div class="assistant-popover assistant-notices" data-assistant-look role="group" aria-label="${uiText("workbench.assistant-notice.to-look-at")}" hidden></div>
      <div class="assistant-composer" data-assistant-composer data-composer-tools-in-add data-composer-next="${escapeHtml(add)}">
        ${renderComposer({ kind: "ai", labels: assistantComposerLabels(uiText.text, true, "conversations"), placeholder: uiText.text("workbench.assistant-island.say") })}
      </div>
    </div>`;
}
