import { assistantBudgetFields, budgetMinimum } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MODEL_IDLE_MINUTES_SCHEMA } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { renderButton, renderSettingRow, renderSettingsSection, renderSwitch, t } from "@molis-ai/molis-work-plugin-sdk/ui";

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
        name: text("workbench.settings-assistant.budget-" + field.replace(/[A-Z]/gu, letter => "-" + letter.toLowerCase())), label: true,
        control: `<input class="mw-input" type="number" name="${field}" min="${budgetMinimum(field)}" step="1" required>`,
      })).join("")}
      <p class="mw-settings-section__note">${t("workbench.settings-assistant.budgets-effect")}</p>
      ${savePreference("budgets")}</form>`,
  });
  return lookback + report + idle + budgets;
}
