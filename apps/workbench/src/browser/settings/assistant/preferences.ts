import {
  ASSISTANT_BUDGET_SETTING,
  assistantBudgetFields,
} from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MODEL_IDLE_SETTING } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { AssistantUsage } from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  EffectiveSetting as Preference,
  SettingLayerChange,
} from "@molis-ai/molis-work-contracts/platform/settings";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { marked, subtotal } from "../../assistant/usage-format.js";

type Consumers = { assistant?: boolean };
interface MemorySummary {
  counts?: { project?: number; personal?: number };
  candidates?: unknown[];
  prefs?: { consumers?: Consumers; prefs?: { consumers?: Consumers } };
}

export function readMemorySummary(root: HTMLElement, project: string) {
  // Memory is managed on its own pages (个人 → 记忆, 项目记忆): here only how much there is and whether the Assistant may use it.
  const memorySummary = root.querySelector<HTMLElement>("[data-assistant-memory-summary]")!;
  void (async () => {
    try {
      const personal = await molisWorkRequest<MemorySummary>("/api/memory/overview?scope=personal");
      const parts = [
        globalThis.t.text("workbench.settings-memory.personal-count", { count: personal.counts?.personal || 0 }),
      ];
      if (project) {
        const own = await molisWorkRequest<MemorySummary>(
          "/projects/" + encodeURIComponent(project) + "/api/memory/overview?scope=project",
        );
        parts.push(globalThis.t.text("workbench.settings-memory.project-count", { count: own.counts?.project || 0 }));
      }
      const waiting = (personal.candidates || []).length;
      if (waiting) parts.push(globalThis.t.text("workbench.settings-assistant.waiting-count", { count: waiting }));
      const prefs =
        personal.prefs && personal.prefs.consumers ? personal.prefs : personal.prefs && personal.prefs.prefs;
      if (prefs && prefs.consumers && prefs.consumers.assistant === false)
        parts.push(globalThis.t.text("workbench.settings-assistant.turned-off-assistant-s-use-personal-memories"));
      memorySummary.removeAttribute("role");
      memorySummary.textContent = parts.join(" · ");
    } catch (failure) {
      memorySummary.setAttribute("role", "alert");
      molisWorkRequest.show(
        memorySummary,
        failure,
        globalThis.t.text("workbench.settings-assistant.memory-not-ready-yet-look-again-shortly"),
      );
    }
  })();
}

export async function refreshUsage(root: HTMLElement) {
  const line = root.querySelector<HTMLElement>("[data-assistant-usage-today]")!;
  try {
    const { today } = await molisWorkRequest<AssistantUsage>("/api/assistant/usage", { body: undefined });

    line.textContent = [
      subtotal(today),
      globalThis.t.text("workbench.settings-assistant.token-breakdown", {
        input: marked(today.input, today.coverage.input),
        output: marked(today.output, today.coverage.output),
      }),
      globalThis.t.text("workbench.settings-assistant.cached-count", {
        count: marked(today.cached_input, today.coverage.cached_input),
      }),
      globalThis.t.text("workbench.assistant-usage.rounds", { count: today.rounds }),
      today.unreported_rounds &&
        globalThis.t.text("workbench.assistant-usage.unreported-rounds", { count: today.unreported_rounds }),
    ]
      .filter(Boolean)
      .join(" · ");
  } catch (failure) {
    molisWorkRequest.show(line, failure);
  }
}

function preferences(body?: object) {
  return molisWorkRequest<{ values: Preference[] }>("/api/assistant/preferences", { body });
}
export function bindPreferences(root: HTMLElement) {
  const rangeForm = root.querySelector<HTMLFormElement>("[data-assistant-lookback]")!,
    count = rangeForm.querySelector<HTMLInputElement>("[data-lookback-count]")!,
    unit = rangeForm.querySelector<HTMLSelectElement>("[data-lookback-unit]")!;
  const rangeError = root.querySelector<HTMLElement>("[data-lookback-error]")!;
  const fields = new Map<string, (item: Preference, options?: { preserveDraft?: boolean }) => void>();
  function preference<T>(
    key: string,
    form: HTMLFormElement,
    reset: HTMLButtonElement,
    source: HTMLElement,
    error: HTMLElement,
    value: () => T,
    paint: (value: T) => void,
  ) {
    const save = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    let latest: Preference | undefined,
      pending: { change: SettingLayerChange<T>; expected_revision: string; request_id: string } | undefined;
    save.disabled = true;
    const markClean = () => {
      for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
        field.defaultValue = field.value;
        if ("checked" in field) field.defaultChecked = field.checked;
      }
      for (const select of form.querySelectorAll<HTMLSelectElement>("select")) {
        for (const option of select.options) option.defaultSelected = option.selected;
      }
    };
    const isDirty = () => {
      for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
        if ("checked" in field && (field.type === "checkbox" || field.type === "radio")) {
          if (field.checked !== field.defaultChecked) return true;
        } else if (field.value !== field.defaultValue) return true;
      }
      for (const select of form.querySelectorAll<HTMLSelectElement>("select")) {
        for (const option of select.options) {
          if (option.selected !== option.defaultSelected) return true;
        }
      }
      return false;
    };
    const render = (item: Preference, options?: { preserveDraft?: boolean }) => {
      latest = item;
      if (item.state !== "ok") {
        save.disabled = true;
        reset.hidden = true;
        error.setAttribute("role", "alert");
        error.hidden = false;
        error.textContent = item.reason;
        return;
      }
      const keepDraft = Boolean(options?.preserveDraft && isDirty());
      if (!keepDraft) {
        paint(item.value as T);
        // What is saved is what the fields start from: a language switch in another window then does not take it for unsaved typing.
        markClean();
      }
      save.disabled = false;
      reset.hidden = item.source === "provider_default";
      source.textContent = globalThis.t.text(
        item.source === "provider_default"
          ? "workbench.settings-assistant.provider-default"
          : "workbench.settings-assistant.my-preference",
      );
    };
    fields.set(key, render);
    const write = async (change: SettingLayerChange<T>) => {
      if (!latest || latest.state !== "ok" || save.disabled) return;
      const request = { key, layer: "personal", expected_revision: latest.revision, change };
      if (
        !pending ||
        JSON.stringify(pending.change) !== JSON.stringify(change) ||
        pending.expected_revision !== latest.revision
      )
        pending = { ...request, request_id: crypto.randomUUID() };
      save.disabled = true;
      reset.disabled = true;
      error.hidden = true;
      try {
        const result = await preferences(pending);
        pending = undefined;
        render(result.values[0]);
      } catch (failure) {
        error.setAttribute("role", "alert");
        molisWorkRequest.show(error, failure, undefined, {
          retry_save: () => void write(change),
          retry: () => void write(change),
        });
        error.hidden = false;
        if ((failure as UiRequestFailure).code === "assistant.setting_conflict") {
          pending = undefined;
          await loadPreferences({ preserveDraft: true });
        }
      } finally {
        save.disabled = latest?.state !== "ok";
        reset.disabled = false;
      }
    };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void write({ set: value() });
    });
    reset.addEventListener("click", () => void write({ inherit: true }));
  }
  preference(
    "assistant.lookback",
    rangeForm,
    rangeForm.querySelector<HTMLButtonElement>("[data-inherit]")!,
    root.querySelector<HTMLElement>("[data-lookback-source]")!,
    rangeError,
    () => ({ count: Number(count.value), unit: unit.value }),
    (value) => {
      count.value = String(value.count);
      unit.value = value.unit;
    },
  );
  const idleForm = root.querySelector<HTMLFormElement>("[data-assistant-model-idle]")!,
    idleError = idleForm.querySelector<HTMLElement>("[data-model-idle-error]")!;
  preference(
    MODEL_IDLE_SETTING,
    idleForm,
    idleForm.querySelector<HTMLButtonElement>("[data-inherit]")!,
    idleForm.querySelector<HTMLElement>("[data-model-idle-source]")!,
    idleError,
    () => (idleForm.elements.namedItem("minutes") as HTMLInputElement).valueAsNumber,
    (value) => {
      (idleForm.elements.namedItem("minutes") as HTMLInputElement).value = String(value);
    },
  );
  const budgetForm = root.querySelector<HTMLFormElement>("[data-assistant-budgets]")!,
    budgetError = budgetForm.querySelector<HTMLElement>("[data-budgets-error]")!;
  const budgetFields = assistantBudgetFields;
  preference(
    ASSISTANT_BUDGET_SETTING,
    budgetForm,
    budgetForm.querySelector<HTMLButtonElement>("[data-inherit]")!,
    budgetForm.querySelector<HTMLElement>("[data-budgets-source]")!,
    budgetError,
    () =>
      Object.fromEntries(
        budgetFields.map((field) => [field, (budgetForm.elements.namedItem(field) as HTMLInputElement).valueAsNumber]),
      ),
    (value) => {
      for (const field of budgetFields)
        (budgetForm.elements.namedItem(field) as HTMLInputElement).value = String(value[field]);
    },
  );
  const report = root.querySelector<HTMLFormElement>("[data-assistant-report]")!,
    reportError = root.querySelector<HTMLElement>("[data-report-error]")!;
  const r = report.elements as HTMLFormControlsCollection & {
    weekday: HTMLSelectElement;
    frequency: HTMLSelectElement;
    enabled: HTMLInputElement;
    time: HTMLInputElement;
    time_zone: HTMLInputElement;
    month_day: HTMLInputElement;
  };
  const dayNames = new Intl.DateTimeFormat(document.documentElement.lang, { weekday: "long", timeZone: "UTC" });
  for (let day = 1; day <= 7; day++) r.weekday.add(new Option(dayNames.format(Date.UTC(2024, 0, day)), String(day)));
  const zoneList = report.querySelector("datalist")!;
  for (const zone of new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])) zoneList.append(new Option(zone, zone));
  function reportFields() {
    r.weekday.disabled = report.querySelector<HTMLElement>("[data-report-week]")!.hidden =
      r.frequency.value !== "weekly";
    r.month_day.disabled = report.querySelector<HTMLElement>("[data-report-month]")!.hidden =
      r.frequency.value !== "monthly";
    r.month_day.required = !r.month_day.disabled;
  }
  r.frequency.addEventListener("change", reportFields);
  preference(
    "assistant.report_schedule",
    report,
    report.querySelector<HTMLButtonElement>("[data-inherit]")!,
    root.querySelector<HTMLElement>("[data-report-source]")!,
    reportError,
    () => ({
      enabled: r.enabled.checked,
      frequency: r.frequency.value,
      time: r.time.value,
      time_zone: r.time_zone.value.trim(),
      ...(r.frequency.value === "weekly" && { weekday: Number(r.weekday.value) }),
      ...(r.frequency.value === "monthly" && { month_day: Number(r.month_day.value) }),
    }),
    (value) => {
      r.enabled.checked = value.enabled;
      r.frequency.value = value.frequency;
      r.time.value = value.time;
      r.time_zone.value = value.time_zone;
      r.weekday.value = String(value.weekday ?? 1);
      r.month_day.value = String(value.month_day ?? 1);
      reportFields();
    },
  );
  async function loadPreferences(options?: { preserveDraft?: boolean }) {
    try {
      for (const item of (await preferences()).values) fields.get(item.key)?.(item, options);
    } catch (failure) {
      for (const error of [rangeError, reportError, idleError, budgetError]) {
        error.setAttribute("role", "alert");
        molisWorkRequest.show(error, failure);
        error.hidden = false;
      }
    }
  }
  void loadPreferences();
}
