import { assistantBudgetFields, budgetMinimum } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MODEL_IDLE_MINUTES_SCHEMA } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { renderButton, renderSettingRow, renderSettingsSection, renderSwitch, t, t as uiText, renderListToolbar, renderObjectRow, renderPreActionFacts } from "@molis-ai/molis-work-plugin-sdk/ui";

const BUDGET_WORD = {
  materialsPerSend: "workbench.settings-assistant.budget-materials-per-send",
  materialChars: "workbench.settings-assistant.budget-material-chars",
  materialCharsPerSend: "workbench.settings-assistant.budget-material-chars-per-send",
  roundTurns: "workbench.settings-assistant.budget-round-turns",
  childTurns: "workbench.settings-assistant.budget-child-turns",
  planBaseTurns: "workbench.settings-assistant.budget-plan-base-turns",
  planTurnsPerStep: "workbench.settings-assistant.budget-plan-turns-per-step",
  activeDelegations: "workbench.settings-assistant.budget-active-delegations",
  followUps: "workbench.settings-assistant.budget-follow-ups",
  autoRounds: "workbench.settings-assistant.budget-auto-rounds",
  backgroundPerSession: "workbench.settings-assistant.budget-background-per-session",
  eagerToolSchemas: "workbench.settings-assistant.budget-eager-tool-schemas",
  observationLines: "workbench.settings-assistant.budget-observation-lines",
  observationBytes: "workbench.settings-assistant.budget-observation-bytes",
  imagesPerResponse: "workbench.settings-assistant.budget-images-per-response",
  peopleBodyChars: "workbench.settings-assistant.budget-people-body-chars",
  untrustedChars: "workbench.settings-assistant.budget-untrusted-chars",
  instructionChars: "workbench.settings-assistant.budget-instruction-chars",
} as const;

function savePreference(kind: "lookback" | "report" | "model-idle" | "budgets"): string {
  const reset = renderButton({ label: t.text("workbench.settings-assistant.use-default"), variant: "ghost", size: "sm", attrs: { "data-inherit": true, hidden: true } });
  const save = renderButton({ label: t.text("common.control.save"), variant: "secondary", size: "sm", type: "submit", disabled: true });
  return `${renderSettingRow({ name: "", nameAttrs: { [`data-${kind}-source`]: true }, control: `${reset}${save}` })}
    <p class="settings-form-error" data-${kind}-error role="alert" hidden></p>`;
}

export function renderAssistantPreferenceForms(): string {
  const text = t.text;
  const lookback = renderSettingsSection({
    title: text("workbench.settings-assistant.lookback"), id: "assistant-lookback-title",
    body: `<form data-assistant-lookback>
      ${renderSettingRow({ name: text("workbench.settings-assistant.lookback-window"), label: true, control: '<input class="mw-input" type="number" min="1" step="1" required data-lookback-count>' })}
      ${renderSettingRow({ name: text("workbench.settings-assistant.lookback-unit"), label: true,
        control: `<select class="mw-select" data-lookback-unit>
          <option value="hours">${t("workbench.settings-assistant.hours")}</option><option value="days">${t("workbench.settings-assistant.days")}</option><option value="weeks">${t("workbench.settings-assistant.weeks")}</option></select>` })}
      ${savePreference("lookback")}</form>`,
  });
  const report = renderSettingsSection({
    title: text("workbench.settings-assistant.report-schedule"), id: "assistant-report-title",
    body: `<form data-assistant-report>
      ${renderSettingRow({ name: text("workbench.settings-assistant.report-enabled"), hint: text("workbench.settings-assistant.report-effect"), label: true, control: renderSwitch({ name: "enabled" }) })}
      ${renderSettingRow({ name: text("workbench.settings-assistant.report-frequency"), label: true, control: `<select class="mw-select" name="frequency">
        <option value="daily">${t("workbench.settings-assistant.report-daily")}</option><option value="weekly">${t("workbench.settings-assistant.report-weekly")}</option><option value="monthly">${t("workbench.settings-assistant.report-monthly")}</option></select>` })}
      ${renderSettingRow({ name: text("workbench.settings-assistant.report-weekday"), label: true, attrs: { "data-report-week": true, hidden: true }, control: '<select class="mw-select" name="weekday"></select>' })}
      ${renderSettingRow({ name: text("workbench.settings-assistant.report-month-day"), label: true, attrs: { "data-report-month": true, hidden: true }, control: '<input class="mw-input" type="number" name="month_day" min="1" max="31" step="1" value="1">' })}
      ${renderSettingRow({ name: text("workbench.settings-assistant.report-time"), label: true, control: '<input class="mw-input" type="time" name="time" required>' })}
      ${renderSettingRow({ name: text("workbench.settings-assistant.report-timezone"), label: true, control: '<input class="mw-input" name="time_zone" list="assistant-report-zones" required><datalist id="assistant-report-zones"></datalist>' })}
      ${savePreference("report")}</form>`,
  });
  const idle = renderSettingsSection({
    title: text("workbench.settings-assistant.model-idle"), id: "assistant-model-idle-title",
    body: `<form data-assistant-model-idle>
      ${renderSettingRow({ name: text("workbench.settings-assistant.model-idle-minutes"), label: true,
        control: `<input class="mw-input" type="number" name="minutes" min="${MODEL_IDLE_MINUTES_SCHEMA.minimum}" max="${MODEL_IDLE_MINUTES_SCHEMA.maximum}" step="1" required>` })}
      ${savePreference("model-idle")}</form>`,
  });
  const budgets = renderSettingsSection({
    title: text("workbench.settings-assistant.budgets"), id: "assistant-budgets-title",
    body: `<form data-assistant-budgets>
      ${assistantBudgetFields.map(field => renderSettingRow({
        name: text(BUDGET_WORD[field]), label: true,
        control: `<input class="mw-input" type="number" name="${field}" min="${budgetMinimum(field)}" step="1" required>`,
      })).join("")}
      <p class="mw-settings-section__note">${t("workbench.settings-assistant.budgets-effect")}</p>
      ${savePreference("budgets")}</form>`,
  });
  return lookback + report + idle + budgets;
}

/** One "still tell me" exception of a rule being written: a switch whose label says which rule it belongs to (B27-AC01). */
const exceptRow = (kind: string, label: string, checked: boolean) => renderSettingRow({
  name: uiText.text(label), label: true, className: "mw-setting-row--sub",
  control: renderSwitch({ checked, attrs: { "data-assistant-rule-except": kind } }),
});

/**
 * “助理”: when the Assistant may draw attention, how much it may use, what it may use (its own grants, separate from Coding's and
 * external agents'), and what each plugin contributes for it — with the exact gaps a plugin's developer can close.
 *
 * Written like every settings page (specs/screen-polish/p5-settings.md): a title, then one card of rows, one control to a row.
 * A row that needs more than one choice opens in place under itself — the places a rule may name (POLISH-31), how long to pause,
 * the capabilities — and closes again; what is stored and how a rule is added are as they were.
 */
export function renderAssistantSettings({ projectId }: { readText(text: string): string; projectId: string | null }): string {
  const text = uiText.text;
  return `<section class="settings-document assistant-settings" aria-labelledby="settings-title" data-assistant-settings data-project="${projectId ? projectId.replace(/[^a-zA-Z0-9_.:-]/g, "") : ""}">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-assistant.assistant")}</h1>
      <p>${uiText("workbench.settings-assistant.what-assistant-may-use-what-each-plugin-provides")}</p></header>
    ${renderSettingsSection({
      title: text("workbench.settings-assistant.attention-rules"), id: "assistant-rules-title", attrs: { "data-assistant-rules": true },
      body: `<div data-assistant-rules-list><p class="mw-settings-section__note">${uiText("workbench.settings-assistant.loading")}</p></div>
      <form data-assistant-rule-quiet>
        ${renderSettingRow({ name: text("workbench.settings-assistant.quiet-places"), hint: text("workbench.settings-assistant.quiet-places-hint"),
          fold: { label: text("workbench.settings-assistant.choose-places"), labelAttrs: { "data-assistant-places-label": true }, body: `<div class="mw-choice-group" role="group" aria-label="${uiText("workbench.settings-assistant.quiet-places")}" data-assistant-rule-surfaces></div>
          ${exceptRow("failed", "workbench.settings-assistant.still-notify-failed-here", true)}
          ${exceptRow("needs-decision", "workbench.settings-assistant.still-tell-me-when-i-need-decide", false)}
          ${exceptRow("reminder", "workbench.settings-assistant.still-tell-me-when-reminder-i-set-comes", true)}
          ${exceptRow("connection", "workbench.settings-assistant.still-tell-me-when-service-connection-needs-me", true)}
          ${exceptRow("plugin", "workbench.settings-assistant.still-tell-me-when-plugin-no-longer-included", true)}
          <div class="mw-setting-open__actions">${renderButton({ label: text("workbench.settings-assistant.add-rule"), variant: "secondary", size: "sm", type: "submit" })}</div>` } })}
      </form>
      <form data-assistant-rule-pause>
        ${renderSettingRow({ name: text("workbench.settings-assistant.pause-notices"), hint: text("workbench.settings-assistant.pause-notices-hint"),
          fold: { label: text("workbench.settings-assistant.pause"), body: `${renderSettingRow({ name: text("workbench.settings-assistant.how-long"), className: "mw-setting-row--sub",
            control: `<select class="mw-select" data-assistant-rule-duration aria-label="${uiText("workbench.settings-assistant.how-long")}">
            <option value="30">${uiText("workbench.settings-assistant.value-30-minutes")}</option><option value="60" selected>${uiText("workbench.settings-assistant.value-1-hour")}</option><option value="day">${uiText("workbench.settings-assistant.until-end-today")}</option>
          </select>` })}
          ${exceptRow("failed", "workbench.settings-assistant.still-notify-failed-paused", true)}
          ${exceptRow("connection", "workbench.settings-assistant.still-tell-me-when-service-connection-needs-me", true)}
          ${exceptRow("plugin", "workbench.settings-assistant.still-tell-me-when-plugin-no-longer-included", true)}
          <div class="mw-setting-open__actions">${renderButton({ label: text("workbench.settings-assistant.start-pause"), variant: "secondary", size: "sm", type: "submit" })}</div>` } })}
      </form>
      <p class="settings-form-error" data-assistant-rules-error role="alert" hidden></p>`,
    })}
    ${renderAssistantPreferenceForms()}
    ${projectId ? renderSettingsSection({
      title: text("workbench.settings-assistant.project-suggestions"), id: "assistant-suggestions-title", attrs: { "data-assistant-suggestions": true },
      body: `${renderSettingRow({ name: text("workbench.settings-assistant.offer-project-suggestions"), hint: text("workbench.settings-assistant.project-suggestions-note"), label: true,
        control: renderSwitch({ disabled: true, attrs: { "data-assistant-offers": true } }) })}
      <p class="settings-form-error" data-assistant-offers-error role="alert" hidden></p>`,
    }) : ""}
    ${renderSettingsSection({
      title: text("workbench.assistant-side-context.usage"), id: "assistant-usage-title", attrs: { "data-assistant-usage": true },
      body: renderSettingRow({ name: text("workbench.settings-assistant.used-today"), hint: text("workbench.settings-assistant.loading"), hintAttrs: { "data-assistant-usage-today": true } }),
    })}
    ${renderSettingsSection({
      title: text("workbench.settings-assistant.capabilities"), id: "assistant-capabilities-title",
      body: renderSettingRow({ name: text("workbench.settings-assistant.capabilities-in-use"), hint: text("workbench.settings-assistant.reads-used-directly-each-change-asks-confirm-its"),
        attrs: { "data-assistant-capabilities-fold": true },
        fold: { label: text("workbench.settings-assistant.manage-capabilities"), body: `${renderListToolbar({ label: text("workbench.settings-assistant.search-capabilities"),
          search: `<input class="mw-input" type="search" data-assistant-capability-search placeholder="${uiText("workbench.settings-assistant.search-capabilities-plugins")}" aria-label="${uiText("workbench.settings-assistant.search-capabilities")}">`,
          end: `<div class="mw-toggle-group settings-segmented" role="group" aria-label="${uiText("workbench.settings-assistant.scope")}" data-assistant-scope-group>
            <button class="mw-toggle" type="button" data-assistant-scope="project" aria-pressed="true">${uiText("workbench.settings-assistant.current-project")}</button>
            <button class="mw-toggle" type="button" data-assistant-scope="personal" aria-pressed="false">${uiText("workbench.settings-assistant.personal")}</button>
          </div>` })}
        <p class="settings-form-error" data-assistant-capabilities-error role="alert" hidden></p>
        <div data-assistant-capabilities aria-live="polite"><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-assistant.loading")}</p></div>` } }),
    })}
    ${renderSettingsSection({
      title: text("workbench.settings-assistant.memory"), id: "assistant-memory-title", attrs: { "data-assistant-memory": true },
      body: `${renderSettingRow({ name: text("workbench.settings-assistant.memory-in-use"), hint: text("workbench.settings-assistant.loading"), hintAttrs: { "data-assistant-memory-summary": true },
        control: `${renderButton({ label: text("workbench.settings-assistant.open-personal-memories"), variant: "secondary", size: "sm", href: "/settings/memory" })}${
          projectId ? renderButton({ label: text("workbench.settings-assistant.open-project-memories"), variant: "secondary", size: "sm", href: `/projects/${encodeURIComponent(projectId)}/settings/memory` }) : ""}` })}`,
    })}
    ${renderSettingsSection({
      title: text("workbench.settings-assistant.using-computer"), id: "assistant-computer-title", attrs: { "data-assistant-computer": true },
      body: `${renderSettingRow({ name: text("workbench.settings-assistant.let-assistant-use-computer"), hint: text("workbench.settings-assistant.when-assistant-can-see-macs-screen-operate-other"), label: true,
        control: renderSwitch({ attrs: { "data-computer-enable": true } }) })}
      ${renderPreActionFacts({
        heading: text("workbench.settings-assistant.computer-facts-heading"),
        rows: [
          { icon: "shield", text: text("workbench.settings-assistant.computer-fact-scope"), detail: text("workbench.settings-assistant.computer-fact-scope-detail") },
          { tone: "ok", icon: "lock", text: text("workbench.settings-assistant.computer-fact-builtin"), detail: text("workbench.settings-assistant.computer-fact-builtin-detail") },
        ],
      })}
      <p class="mw-settings-section__note" data-computer-perms></p>
      <div data-computer-forbidden></div>
      ${renderSettingRow({
        name: text("workbench.settings-assistant.choose-local-apps"),
        hint: text("workbench.settings-assistant.choose-local-apps-hint"),
        fold: {
          label: text("workbench.settings-assistant.choose-local-apps"),
          body: `<input class="mw-input" type="search" data-computer-app-search placeholder="${uiText("workbench.settings-assistant.search-local-apps")}" aria-label="${uiText("workbench.settings-assistant.search-local-apps")}">
          <div data-computer-app-picker aria-live="polite"><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-assistant.loading")}</p></div>`,
        },
      })}
      <details class="mw-collapsible" data-slot="collapsible" data-computer-forbid-advanced>
        <summary>${uiText("workbench.settings-assistant.manual-bundle-summary")}</summary>
        <div class="mw-collapsible__body">
          <form data-computer-forbid-form>${renderSettingRow({ name: text("workbench.settings-assistant.off-limits-apps"), hint: text("workbench.settings-assistant.apps-assistant-never-even-looks-system-settings-keychain"),
            control: `<input class="mw-input" type="text" data-computer-forbid-id placeholder="${uiText("workbench.settings-assistant.app-identifier-e-g-com-example-app")}" aria-label="${uiText("workbench.settings-assistant.app-identifier")}">${renderButton({ label: text("workbench.settings-assistant.add-off-limits"), variant: "secondary", size: "sm", type: "submit" })}` })}</form>
        </div>
      </details>
      <p class="settings-form-error" data-computer-error role="alert" hidden></p>`,
    })}
    ${renderSettingsSection({ body: renderObjectRow({
      name: text("workbench.settings-assistant.plugin-integration-diagnostics"), hint: text("workbench.settings-assistant.what-each-plugin-provides-assistant-whether-its-objects"),
      attrs: { id: "contributions", "data-assistant-contributions": true },
      body: `<div data-assistant-contributions-body><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-assistant.loading")}</p></div>`,
    }) })}
    ${(["div", "label"] as const).map(tag => `<template data-assistant-row="${tag}">${renderSettingRow({ name: "—", hint: "—", control: "<i></i>", label: tag === "label" })}</template>`).join("")}
  </section>`;
}
