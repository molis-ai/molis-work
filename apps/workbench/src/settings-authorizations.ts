import { escapeHtml, icon, renderButton, renderCheckbox, renderSettingRow, renderSettingsSection, renderSwitch, t as uiText, renderInput, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { AUTHORIZATION_OWNERS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { WebProjectNavigation } from "./settings-navigation.js";

/**
 * Personal Space › Space Settings › 跨空间使用 (Decision 70 · approved U-design `crossPage`, wired to `GET/POST /api/settings/personal/cross-space` from #30).
 * Replaces the old 22-field `overview_grants` matrix in Assistant settings.
 */
export function renderPersonalCrossSpaceSection(): string {
  const ways = `<div class="up-ways" data-cross-space-ways data-off>
    <div class="up-way"><span class="up-way-icon">${icon("eye")}</span><div><strong>${escapeHtml(uiText.text("workbench.cross-space.way-in"))}</strong><span>${escapeHtml(uiText.text("workbench.cross-space.way-in-body"))}</span></div></div>
    <div class="up-ways-mid" aria-hidden="true">${icon("switch")}</div>
    <div class="up-way"><span class="up-way-icon">${icon("sparkles")}</span><div><strong>${escapeHtml(uiText.text("workbench.cross-space.way-out"))}</strong><span>${escapeHtml(uiText.text("workbench.cross-space.way-out-body"))}</span></div></div>
  </div>
  <div class="up-ways-safe">${icon("shield")}<span>${escapeHtml(uiText.text("workbench.cross-space.way-safe"))}</span></div>`;

  const listBody = `<div data-cross-space-list-wrap>
    <div class="up-list-head" data-cross-space-toolbar>
      <input class="mw-input" type="search" data-cross-space-search placeholder="${escapeHtml(uiText.text("workbench.cross-space.search-spaces"))}" aria-label="${escapeHtml(uiText.text("workbench.cross-space.search-spaces"))}" disabled>
      ${renderButton({ label: uiText.text("workbench.cross-space.select-all"), variant: "ghost", size: "sm", attrs: { "data-cross-space-select-all": true, disabled: true } })}
      <span class="up-count" data-cross-space-count></span>
    </div>
    <div class="up-pick-list" data-cross-space-projects aria-live="polite"><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-assistant.loading")}</p></div>
    <div class="mw-empty up-empty-dashed" data-cross-space-empty hidden>
      <strong class="mw-empty__title">${escapeHtml(uiText.text("workbench.cross-space.empty-title"))}</strong>
      <p class="mw-empty__body">${escapeHtml(uiText.text("workbench.cross-space.empty-body"))}</p>
      ${renderButton({ label: uiText.text("workbench.cross-space.new-project"), variant: "secondary", size: "sm", icon: "plus", href: "/onboarding?mode=new-project" })}
    </div>
    <div data-cross-space-auto-wrap>
      ${renderSettingRow({
        name: uiText.text("workbench.cross-space.auto-new"),
        hint: uiText.text("workbench.cross-space.auto-new-hint"),
        label: true,
        control: renderSwitch({ disabled: true, attrs: { "data-cross-space-all-projects": true } }),
      })}
    </div>
  </div>`;

  return `<section class="settings-document up-cross-space" data-personal-cross-space aria-labelledby="personal-cross-space-title">
    <header class="settings-heading">
      <h2 id="personal-cross-space-title">${escapeHtml(uiText.text("workbench.cross-space.title"))}</h2>
      <p>${escapeHtml(uiText.text("workbench.cross-space.lead"))}</p>
    </header>
    <p class="settings-form-error" data-cross-space-error role="alert" hidden></p>
    ${renderSettingsSection({
      body: renderSettingRow({
        name: uiText.text("workbench.cross-space.switch"),
        hint: uiText.text("workbench.cross-space.off-hint"),
        hintAttrs: { "data-cross-space-switch-hint": true },
        label: true,
        control: renderSwitch({ disabled: true, attrs: { "data-cross-space-master": true } }),
      }),
    })}
    ${renderSettingsSection({ title: uiText.text("workbench.cross-space.ways-title"), body: ways })}
    ${renderSettingsSection({ title: uiText.text("workbench.cross-space.list-title"), body: listBody })}
    <p class="up-foot-note">${icon("link")}<span>${escapeHtml(uiText.text("workbench.cross-space.refs-note"))}</span></p>
  </section>`;
}

export const PERSONAL_CROSS_SPACE_STYLES = `
.up-cross-space{margin-top:20px}
.up-ways{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:12px;padding:12px 14px;border-radius:var(--r-control);background:var(--surface-soft);transition:opacity var(--dur-hover) var(--ease-out)}
.up-ways[data-off]{opacity:.55}
.up-way{display:flex;align-items:flex-start;gap:10px;min-width:0}
.up-way-icon{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r-control);background:var(--surface);border:1px solid var(--line);color:var(--ink)}
.up-way-icon svg,.up-ways-mid svg,.up-pick-tile svg{width:15px;height:15px;display:block}
.up-way strong{display:block;font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink)}
.up-way span{display:block;margin-top:2px;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted)}
.up-ways-mid{color:var(--muted);display:inline-flex;align-items:center;justify-content:center}
.up-ways-safe{display:flex;align-items:center;gap:6px;margin-top:10px;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted)}
.up-ways-safe svg{width:14px;height:14px;flex:none;color:var(--accent)}
.up-list-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px}
.up-list-head .mw-input{flex:1 1 180px;min-width:0}
.up-count{margin-inline-start:auto;font-size:var(--type-note-size,12px);color:var(--muted);font-variant-numeric:tabular-nums}
.up-pick-list{display:grid;gap:6px;margin-bottom:10px}
.up-pick{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--line);border-radius:var(--r-control);background:var(--paper);cursor:pointer;min-width:0;transition:opacity var(--dur-hover) var(--ease-out),border-color var(--dur-hover) var(--ease-out)}
.up-pick[data-off]{opacity:.55;cursor:default}
.up-pick-tile{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r-control);background:var(--surface-soft);color:var(--muted)}
.up-pick-copy{flex:1 1 0;min-width:0}
.up-pick-copy strong{display:block;font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.up-pick-state{flex:none;font-size:var(--type-note-size,12px);padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface-soft);color:var(--accent)}
.up-foot-note{display:flex;align-items:flex-start;gap:6px;margin:14px 0 0;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.55);color:var(--muted)}
.up-foot-note svg{width:14px;height:14px;flex:none;margin-top:2px}
.up-empty-dashed{border:1px dashed var(--line-strong,var(--line));border-radius:var(--r-card);padding:24px 18px;text-align:center;display:grid;justify-items:center;gap:6px}
.up-empty-dashed .mw-empty__title{font-size:var(--type-section-size,15px);color:var(--ink)}
.up-empty-dashed .mw-empty__body{margin:0;font-size:var(--type-note-size,12px);color:var(--muted);max-width:42ch}
@media(max-width:640px){.up-ways{grid-template-columns:minmax(0,1fr)}.up-ways-mid{transform:rotate(90deg)}}
`;

const OWNER_WORD = {
  "work-delegation": "workbench.authorization.work-delegation",
  "desktop-app": "workbench.authorization.desktop-app",
  command: "workbench.authorization.command",
  browser: "workbench.authorization.browser",
  "mcp-client": "workbench.authorization.mcp-client",
  "assistant-policy": "workbench.authorization.assistant-policy",
  "uninstalled-plugin": "workbench.authorization.uninstalled-plugin",
  "unsandboxed-commands": "workbench.authorization.unsandboxed-commands",
  "voice-transcription": "workbench.authorization.voice-transcription",
  "unattended-work": "workbench.authorization.unattended-work",
  "plugin-handover": "workbench.authorization.plugin-handover",
} as const;

/**
 * 「命令执行」 (batch 105, the person's decision of 2026-12-15 ②, specimen 甲 in docs/design/batch-review-105-1b): the selected space's
 * command tier, what each tier does, and whether this computer's system sandbox is there. Drawn once; the client fills in the state
 * the Host reads and switches it through the same protected entry the approval card's 「改回谨慎」 uses.
 */
function renderCommandTierSection(): string {
  const text = (key: string) => escapeHtml(uiText.text(key));
  const facts = (iconName: "check" | "question", keys: readonly string[]) => `<ul>${keys.map(key => `<li>${icon(iconName)}<span>${text(key)}</span></li>`).join("")}</ul>`;
  const choice = (tier: "cautious" | "workspace-auto", key: string) =>
    `<button class="mw-toggle" type="button" data-authorization-tier-choice="${tier}" aria-pressed="false">${text(key)}</button>`;
  return `<div class="up-tier-section" data-authorization-tier hidden>${renderSettingsSection({
    title: uiText.text("workbench.authorization.command-tier"),
    id: "command-tier-title",
    body: `${renderSettingRow({
      name: uiText.text("workbench.authorization.command-tier-row"), hint: "", hintAttrs: { "data-authorization-tier-hint": true }, className: "up-tier-row", attrs: { "data-authorization-tier-row": true },
      control: `<div class="mw-toggle-group settings-segmented" role="group" aria-label="${text("workbench.authorization.command-tier-row")}" data-authorization-tier-switch>${choice("cautious", "workbench.authorization.command-tier-cautious")}${choice("workspace-auto", "workbench.authorization.command-tier-workspace")}</div>`,
    })}
    <p class="up-tier-msg" data-authorization-tier-status role="status" hidden>${icon("check")}<span data-authorization-tier-status-text></span>${renderButton({ variant: "ghost", size: "sm", label: uiText.text("workbench.authorization.command-tier-undo"), attrs: { "data-authorization-tier-undo": true } })}</p>
    <p class="settings-form-error up-tier-error" data-authorization-tier-error role="alert" hidden></p>
    <div class="mw-settings-section__block up-tier-facts">
      <p class="up-tier-facts__lead" data-authorization-tier-preview>${text("workbench.authorization.command-tier-preview")}</p>
      <div class="up-tier-facts__cols">
        <div class="up-tier-facts__can"><h3>${text("workbench.authorization.command-tier-can")}</h3>${facts("check", ["workbench.authorization.command-tier-can-files", "workbench.authorization.command-tier-can-offline", "workbench.authorization.command-tier-can-download", "workbench.authorization.command-tier-can-no-secrets"])}</div>
        <div><h3>${text("workbench.authorization.command-tier-ask")}</h3>${facts("question", ["workbench.authorization.command-tier-ask-network", "workbench.authorization.command-tier-ask-outside", "workbench.authorization.command-tier-ask-unsandboxed", "workbench.authorization.command-tier-ask-outward"])}</div>
      </div>
    </div>
    ${renderSettingRow({
      name: uiText.text("workbench.authorization.command-tier-sandbox"), hint: "", hintAttrs: { "data-authorization-tier-sandbox-hint": true },
      control: `<span id="command-tier-sandbox"><span data-authorization-tier-sandbox="present" hidden>${renderStatusMark({ label: uiText.text("workbench.authorization.command-tier-sandbox-present"), state: "connected", tone: "done" })}</span><span data-authorization-tier-sandbox="missing" hidden>${renderStatusMark({ label: uiText.text("workbench.authorization.command-tier-sandbox-missing"), state: "unavailable", tone: "blocked" })}</span></span>`,
    })}
    ${renderUnsandboxedConsent()}
    <p class="mw-settings-section__note up-tier-foot"><span data-authorization-tier-set hidden></span><span>${text("workbench.authorization.command-tier-back")}</span><span>${text("workbench.authorization.command-tier-stricter")}</span></p>`,
  })}</div>`;
}

/**
 * 「仍允许运行命令」 (65-0, D-28; specimen docs/design/command-sandbox-consent, confirmed 2026-12-20): only while this computer has no
 * working system sandbox. Three facts the person reads, then their own tick; it is one decision for the whole computer, withdrawn by
 * unticking it here or revoking it under 「这台电脑」. The client fills in the state and the outcome line.
 */
function renderUnsandboxedConsent(): string {
  const text = (key: string) => escapeHtml(uiText.text(key));
  const fact = (iconName: "circle-alert" | "question" | "system", key: string, risk = false) => `<li${risk ? ' class="is-risk"' : ""}>${icon(iconName)}<span>${text(key)}</span></li>`;
  return `<div class="up-tier-consent" data-authorization-tier-consent role="group" aria-labelledby="command-tier-consent-title" hidden>
    <h3 class="up-tier-consent__title" id="command-tier-consent-title" data-authorization-tier-consent-title>${text("workbench.authorization.command-tier-consent-title")}</h3>
    <ul class="up-tier-consent__facts" id="command-tier-consent-facts">${fact("circle-alert", "workbench.authorization.command-tier-consent-risk", true)}${fact("question", "workbench.authorization.command-tier-consent-ask")}${fact("system", "workbench.authorization.command-tier-consent-device")}</ul>
    <div class="up-tier-consent__act">
      ${renderCheckbox({ label: uiText.text("workbench.authorization.command-tier-consent-check"), className: "up-tier-consent__check", attrs: { "data-authorization-tier-consent-check": true, "aria-describedby": "command-tier-consent-facts" } })}
      <p class="up-tier-msg up-tier-consent__status" data-authorization-tier-consent-status role="status" hidden><span class="up-tier-consent__mark" data-authorization-tier-consent-mark>${icon("check")}</span><span data-authorization-tier-consent-status-text></span>${renderButton({ variant: "ghost", size: "sm", label: uiText.text("workbench.authorization.command-tier-undo"), attrs: { "data-authorization-tier-consent-undo": true } })}</p>
      <p class="up-tier-consent__set" data-authorization-tier-consent-set hidden></p>
    </div>
  </div>`;
}

/**
 * 「插件能看到的工作内容」 (62-4B-2c, the person's decision of 2026-12-20): on for every plugin until the person turns it off, for all of them,
 * for one, or for one item. Under it, for each plugin that asks for it, whether its AI may use the side panel's browser and the computer
 * (`agent:side-panel`). Drawn once; the client (`browser/settings/authorizations/plugin-context.ts`) fills in the switches and the last reads.
 */
function renderPluginContextSection(): string {
  return `<div data-authorization-context hidden><div class="up-tier-section">${renderSettingsSection({ title: uiText.text("workbench.plugin-context-settings.title"), id: "plugin-context-title", body:
    renderSettingRow({ name: uiText.text("workbench.plugin-context-settings.all"), hint: "", hintAttrs: { "data-authorization-context-hint": true }, label: true,
      control: renderSwitch({ attrs: { "data-authorization-context-all": true } }) })
    + renderSettingRow({ name: uiText.text("workbench.plugin-context-settings.by-plugin"), attrs: { "data-authorization-context-plugins": true }, fold: { label: uiText.text("workbench.plugin-context-settings.show"),
      body: `<p class="mw-settings-section__note" data-authorization-context-records role="status" hidden></p><div data-authorization-context-list></div>` } }) })}</div>
    <div class="up-tier-section" data-authorization-side-panel hidden>${renderSettingsSection({ title: uiText.text("workbench.plugin-side-panel-settings.title"), id: "plugin-side-panel-title", body:
      `<p class="mw-settings-section__note">${escapeHtml(uiText.text("workbench.plugin-side-panel-settings.hint"))}</p><div data-authorization-side-panel-list></div>` })}</div>
    <p class="settings-form-error" data-authorization-context-error role="alert" hidden></p></div>`;
}

/**
 * Single "Permissions & Allowances" page (Decision 70 · approved U-design `permPage` + 4 approved drafts A–D):
 * - No top tab bar: 4-way scope segmented control (All / This device / All spaces / current space, collapsing to a compact dropdown <=520px — Draft C).
 * - Summary bar with live totals by origin (Set by you / Agreed at install / You chose Allow).
 * - Unified 6 object groups merging `/api/settings/authorizations` + `/api/host/directory-grants` (Folders, AI in projects, Plugins, External services & apps, Scheduled tasks & other spaces, Not allowed), hiding empty groups with a dashed empty box when none exist (Draft D).
 * - Draft A: "先问我的事" project approval rules section directly on the page when a project is selected (no mandatory reason box, instant switch + per-object rule withdrawal).
 * - Draft B: Quiet bottom expandable read-only "过去的审批" disclosure reading `/api/settings/authorizations/reviews`.
 * - C-07/C-02 floor footer note.
 */
export function renderAuthorizationSettings(
  projects: readonly WebProjectNavigation[],
  current: string | null,
  rules = false,
) {
  const activeProject = current || (rules ? projects[0]?.project_id ?? null : null);
  const initialScope = activeProject ? "space" : "all";
  const activeProjectName = projects.find(p => p.project_id === activeProject)?.display_name ?? projects[0]?.display_name ?? "";
  const option = (id: string, title: string, selected?: boolean) =>
    `<option value="${escapeHtml(id)}"${selected ? " selected" : ""}>${escapeHtml(title)}</option>`;

  return `<section class="settings-document up-perm-page" data-authorization-settings data-scope="${initialScope}" data-view="${rules ? "rules" : "grants"}" aria-labelledby="settings-title">
    <header class="settings-heading">
      <h1 id="settings-title">${uiText("workbench.settings-sections.permissions-and-allowances")}</h1>
      <p>${escapeHtml(uiText.text("workbench.authorization.perm-lead"))}</p>
    </header>
    <div class="up-scope-wrap">
      <div class="mw-toggle-group settings-segmented up-scope" role="group" aria-label="${escapeHtml(uiText.text("workbench.authorization.scope-label"))}" data-authorization-scope-bar>
        <button class="mw-toggle" type="button" data-authorization-scope="all" aria-pressed="${String(initialScope === "all")}">${escapeHtml(uiText.text("workbench.authorization.scope-all"))}</button>
        <button class="mw-toggle" type="button" data-authorization-scope="device" aria-pressed="false">${escapeHtml(uiText.text("workbench.authorization.scope-device"))}</button>
        <button class="mw-toggle" type="button" data-authorization-scope="home" aria-pressed="false">${escapeHtml(uiText.text("workbench.authorization.scope-home"))}</button>
        ${projects.length ? `<button class="mw-toggle" type="button" data-authorization-scope="space" aria-pressed="${String(initialScope === "space")}" data-authorization-space-pill>${escapeHtml(activeProjectName)}</button>` : ""}
      </div>
      <select class="mw-select up-scope-select" data-authorization-project aria-label="${escapeHtml(uiText.text("workbench.authorization.project"))}">
        ${option("", uiText.text("workbench.authorization.all-projects"), initialScope === "all")}
        ${option("device", uiText.text("workbench.authorization.scope-device"), false)}
        ${option("home", uiText.text("workbench.authorization.scope-home"))}
        ${projects.map(project => option(project.project_id, project.display_name, initialScope === "space" && project.project_id === activeProject)).join("")}
      </select>
    </div>
    ${renderCommandTierSection()}
    ${renderPluginContextSection()}
    <div class="up-sum" data-authorization-summary aria-live="polite"></div>
    <div class="authorization-tools up-tools">
      ${renderInput({ type: "search", placeholder: uiText.text("workbench.authorization.search-perm"), attrs: { "aria-label": uiText.text("workbench.authorization.search-perm"), "data-authorization-search": true } })}
      <select class="mw-select up-origin-filter" data-authorization-origin aria-label="${escapeHtml(uiText.text("workbench.authorization.filter-origin-label"))}">
        ${option("", uiText.text("workbench.authorization.filter-origin-all"), true)}
        ${option("hand", uiText.text("workbench.authorization.origin-hand"))}
        ${option("install", uiText.text("workbench.authorization.origin-install"))}
        ${option("approve", uiText.text("workbench.authorization.origin-approve"))}
        ${option("deny", uiText.text("workbench.authorization.origin-deny"))}
      </select>
      <select class="mw-select authorization-owner-select" data-authorization-owner aria-label="${escapeHtml(uiText.text("workbench.authorization.owner"))}">${option("", uiText.text("workbench.authorization.all-owners"))}${AUTHORIZATION_OWNERS.map(owner => option(owner, uiText.text(OWNER_WORD[owner]))).join("")}</select>
      <select class="mw-select authorization-client" data-authorization-client aria-label="${escapeHtml(uiText.text("workbench.authorization.client"))}">${option("", uiText.text("workbench.authorization.all-clients"))}</select>
      ${renderButton({ variant: "ghost", icon: "refresh", iconOnly: true, label: uiText.text("workbench.authorization.refresh"), attrs: { "data-authorization-reload": true } })}
    </div>
    <p data-authorization-error class="settings-form-error" role="alert" hidden></p>
    <div class="authorization-settings-body">
      <div class="up-perm-groups" data-authorization-list aria-live="polite">
        <p class="mw-settings-section__note mw-loading">${escapeHtml(uiText.text("workbench.authorization.loading"))}</p>
      </div>
      <div class="mw-empty up-empty-dashed" data-authorization-empty hidden>
        <strong class="mw-empty__title">${escapeHtml(uiText.text("workbench.authorization.empty-title"))}</strong>
        <p class="mw-empty__body">${escapeHtml(uiText.text("workbench.authorization.empty-body"))}</p>
      </div>
      <section class="authorization-detail up-detail-panel" data-authorization-detail tabindex="-1" aria-label="${escapeHtml(uiText.text("workbench.authorization.details"))}" hidden></section>
      <div class="up-rules-section" data-authorization-rules-section hidden>
        ${renderSettingsSection({
          title: uiText.text("workbench.authorization.ask-me-first"),
          id: "authorization-rules-title",
          body: `<form class="up-rule-default-form" data-authorization-rule-form>
            ${renderSettingRow({
              name: uiText.text("workbench.authorization.ask-before-external-or-delete"),
              hint: uiText.text("workbench.authorization.ask-before-external-or-delete-hint"),
              label: true,
              control: renderSwitch({ name: "requires_person", attrs: { "data-authorization-default-switch": true } }),
            })}
            <div class="up-rule-form-foot" data-authorization-rule-status-row>
              <p class="settings-form-error" data-authorization-rule-error role="alert" hidden></p>
              <p class="settings-muted" data-authorization-rule-status role="status" hidden></p>
            </div>
          </form>
          <div class="up-rule-list" data-authorization-rule-list></div>`,
        })}
      </div>
      <details class="up-reviews-disclosure" data-authorization-reviews-disclosure>
        <summary class="up-reviews-summary">${icon("chevron-right")}<span>${escapeHtml(uiText.text("workbench.authorization.past-approvals"))}</span></summary>
        <div class="up-reviews-body" data-authorization-reviews-body>
          <p class="mw-settings-section__note">${escapeHtml(uiText.text("workbench.authorization.loading"))}</p>
        </div>
      </details>
    </div>
    <template data-authorization-group-template>${renderSettingsSection({ title: " ", body: "", className: "up-perm-group" })}</template>
    <p class="up-foot-note">${icon("lock")}<span>${escapeHtml(uiText.text("workbench.authorization.floor-note"))}</span></p>
  </section>`;
}

export const AUTHORIZATION_SETTINGS_CLIENT = readFileSync(new URL("../dist/settings-authorizations-client.js", import.meta.url), "utf8").trim();


export const AUTHORIZATION_SETTINGS_STYLES = PERSONAL_CROSS_SPACE_STYLES + `
.up-perm-page{min-width:0;max-width:100%}
.authorization-settings-body{flex:1;min-height:0;min-width:0;max-width:100%;overflow:auto;padding-bottom:40px}
.up-scope-wrap{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px;min-width:0;max-width:100%}
.up-scope{flex:0 1 auto}
.up-scope-select{width:auto;max-width:min(240px,100%);min-width:0}
.up-tier-section{margin-bottom:16px;min-width:0}
.up-tier-section .mw-setting-row__control{flex:none;align-self:center}
.up-tier-row[data-paused] .mw-setting-row__copy>span{color:var(--ink)}
.up-tier-msg{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0;padding:8px 0;color:var(--ink-soft);font-size:var(--type-note-size,12px)}
.up-tier-msg[hidden]{display:none}
.up-tier-msg>svg{flex:none;width:14px;height:14px;color:var(--green)}
.up-tier-msg>span{flex:1 1 16em;min-width:0}
.up-tier-error{margin:8px 0 0}
.up-tier-facts{padding-block:12px}
.up-tier-facts__lead{margin:0 0 8px;color:var(--muted);font-size:var(--type-note-size,12px)}
.up-tier-facts__cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px 16px}
.up-tier-facts h3{margin:0 0 4px;color:var(--ink);font-size:var(--type-note-size,12px);font-weight:var(--weight-control);line-height:1.5}
.up-tier-facts ul{display:grid;gap:2px;margin:0;padding:0;list-style:none}
.up-tier-facts li{display:flex;align-items:baseline;gap:6px;color:var(--ink-soft);font-size:var(--type-note-size,12px);line-height:1.6}
.up-tier-facts li svg{flex:none;width:12px;height:12px;color:var(--muted);transform:translateY(2px)}
.up-tier-facts__can li svg{color:var(--green)}
.up-tier-foot{display:grid;gap:2px}
.up-tier-consent{display:grid;gap:8px;margin:0 0 12px;padding:12px 14px;border-radius:var(--r-row);background:var(--surface-soft)}
.up-tier-consent[hidden]{display:none}
.up-tier-consent__title{margin:0;color:var(--ink);font-size:var(--type-body-size,13px);font-weight:var(--weight-control);line-height:1.5}
.up-tier-consent__facts{display:grid;gap:2px;margin:0;padding:0;list-style:none}
.up-tier-consent__facts li{display:flex;align-items:baseline;gap:6px;color:var(--ink-soft);font-size:var(--type-note-size,12px);line-height:1.6}
.up-tier-consent__facts li svg{flex:none;width:12px;height:12px;color:var(--muted);transform:translateY(2px)}
.up-tier-consent__facts li.is-risk{color:var(--ink)}
.up-tier-consent__facts li.is-risk svg{color:var(--amber)}
.up-tier-consent__act{display:grid;gap:2px;padding-top:4px}
.up-tier-consent__check{justify-self:start;color:var(--ink);font-size:var(--type-body-size,13px);white-space:normal}
.up-tier-consent__status{align-items:flex-start;padding:2px 0 0 24px}
.up-tier-msg>.up-tier-consent__mark{display:inline-flex;flex:none;margin-top:3px}
.up-tier-msg>.up-tier-consent__mark[hidden]{display:none}
.up-tier-consent__mark svg{width:14px;height:14px;color:var(--green)}
.up-tier-consent__status>.mw-btn{margin-top:-4px}
.up-tier-consent__set{margin:0;padding-left:24px;color:var(--muted);font-size:var(--type-note-size,12px)}
.up-tier-consent__set[hidden]{display:none}
.up-sum{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-bottom:12px;font-size:var(--type-note-size,12px);color:var(--muted)}
.up-sum span{display:inline-flex;align-items:center;gap:4px}
.up-sum b{color:var(--ink);font-weight:var(--weight-control);font-variant-numeric:tabular-nums}
.up-ic svg{width:14px;height:14px;display:block}
.authorization-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:4px 0 14px;min-width:0;max-width:100%}
.authorization-tools>input{flex:1 1 180px;min-width:0}
.authorization-tools>:is(select,.mw-select-picker){flex:0 1 auto;width:auto;max-width:min(200px,100%);min-width:0}
.up-perm-groups{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0}
.up-perm-card{display:grid;grid-template-columns:minmax(0,1fr);gap:0;min-width:0}
.up-grant{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 14px;border-bottom:1px solid var(--line);min-width:0}
.up-grant:last-of-type{border-bottom:0}
.up-grant[data-revoked]{opacity:.6}
.up-grant-tile{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r-control);background:var(--surface-soft);color:var(--muted)}
.up-grant-copy{flex:1 1 200px;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
.up-grant-copy strong{font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink);overflow-wrap:anywhere}
.up-grant-hint{font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted);overflow-wrap:anywhere}
.local-directory-settings .local-directory-root{overflow-wrap:anywhere;white-space:break-spaces}
.local-directory-grant .up-grant-copy p{margin:0}
.local-directory-reads{margin-top:4px;font-size:var(--type-note-size,12px);color:var(--muted)}
.local-directory-reads summary{cursor:pointer}
.up-away-tag{margin-inline-start:6px;padding:1px 6px;border-radius:var(--r-tag,6px);background:var(--surface-soft);color:var(--muted);font-style:normal;font-size:var(--type-note-size,12px);font-weight:400}
.up-origin{flex:none;padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface-soft);color:var(--muted);font-size:var(--type-note-size,12px);white-space:nowrap}
.up-origin-inline{display:none}
.up-grant-actions{flex:none;display:inline-flex;align-items:center;gap:6px;margin-inline-start:auto}
.up-grant-note{margin:0;padding:8px 14px 10px;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted);border-top:1px solid var(--line);background:var(--surface-soft)}
.up-detail-panel{margin-top:12px;padding:14px;border:1px solid var(--line);border-radius:var(--r-card);background:var(--surface)}
.up-detail-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.up-detail-head h2{margin:0;font-size:var(--type-section-size,15px)}
.authorization-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.authorization-operation,.authorization-targets{min-width:0;border:0;padding:0;margin:4px 0}
.authorization-targets{padding-inline-start:12px}
.up-rules-section{margin-top:18px}
.up-rule-form-foot{padding:0 14px 8px}
.up-rule-form-foot p{margin:4px 0 0;font-size:var(--type-note-size,12px)}
.up-rule-list{border-top:1px solid var(--line)}
.up-rule-list:empty{display:none}
.up-reviews-disclosure{margin-top:16px;padding-top:10px;border-top:1px solid var(--line)}
.up-reviews-summary{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:var(--type-control-size,13px);color:var(--muted);list-style:none}
.up-reviews-summary::-webkit-details-marker{display:none}
.up-reviews-summary svg{width:14px;height:14px;transition:transform var(--dur-hover) var(--ease-out)}
.up-reviews-disclosure[open] .up-reviews-summary svg{transform:rotate(90deg)}
.up-reviews-body{margin-top:10px}
.up-reviews-list{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:var(--r-card);background:var(--paper)}
.up-review-row{padding:9px 14px;border-bottom:1px solid var(--line)}
.up-review-row:last-child{border-bottom:0}
.up-review-main{display:grid;gap:2px}
.up-review-main strong{font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink)}
@media(max-width:520px){
  .up-tier-facts__cols{grid-template-columns:minmax(0,1fr)}
  .mw-toggle-group.up-scope{display:none}
  .up-scope-wrap,.authorization-tools{min-width:0;max-width:100%}
  .up-scope-select{width:100%;max-width:100%;min-width:0}
  .authorization-tools>input{flex:1 1 100%;max-width:100%;min-width:0}
  .authorization-tools>:is(select,.mw-select-picker){flex:1 1 140px;max-width:100%;min-width:0}
  .up-grant{flex-wrap:wrap;gap:8px 10px;padding:10px 12px}
  .up-grant-actions{margin-inline-start:auto}
  .up-origin{display:none}
  .up-origin-inline{display:inline}
}
`;
