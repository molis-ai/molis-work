import { ASSISTANT_BUDGET_SETTING, assistantBudgetFields } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MODEL_IDLE_SETTING } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type {
  AssistantNoticeKind,
  AssistantRule,
  AssistantRuleInput,
  AssistantUsage,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryListResponse } from "@molis-ai/molis-work-contracts/services/memory";
import type { EffectiveSetting as Preference, SettingLayerChange } from "@molis-ai/molis-work-contracts/platform/settings";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { marked, subtotal } from "../../assistant/usage-format.js";
import { actionButton, element as el } from "../elements.js";

export function assistantRows(root: HTMLElement) {
  const problem = (failure: unknown) => {
    const note = el("p", "settings-form-error");
    molisWorkRequest.show(note, failure);
    return note;
  };
  const note = (text: string) => el("p", "mw-settings-section__note", text);
  const settingRow = (name: string, hint: string, controls: HTMLElement[], tag = "div", className = "") => {
    const row = root
      .querySelector<HTMLTemplateElement>('template[data-assistant-row="' + tag + '"]')!
      .content.firstElementChild!.cloneNode(true) as HTMLElement;
    if (className) row.classList.add(className);
    const [title, sentence] = row.firstElementChild!.children;
    title.textContent = name;
    if (hint) sentence.textContent = hint;
    else sentence.remove();
    row.lastElementChild!.replaceChildren(...controls);
    return row;
  };
  const switchOf = (checked: boolean, label?: string) => {
    const control = el("span", "mw-switch");
    const toggle = el("input", "", null, { type: "checkbox", checked });
    toggle.setAttribute("role", "switch");
    if (label) toggle.setAttribute("aria-label", label);
    const track = el("span", "mw-switch__track");
    track.setAttribute("aria-hidden", "true");
    control.append(toggle, track);
    return { control, toggle };
  };
  return { problem, note, settingRow, switchOf };
}

interface App {
  name: string;
  bundle_id: string;
  built_in?: boolean;
}
interface ComputerReplies {
  "/settings": { enabled: boolean; forbidden: App[] };
  "/apps": { apps: App[] };
  "/forbidden": { forbidden: App[] };
  "/permissions": { permissions?: Record<string, boolean>; problem?: string };
}

const PERM_LABELS: Record<string, string> = {
  accessibility: "workbench.settings-assistant.accessibility",
  screen_recording: "workbench.settings-assistant.screen-recording",
  input_monitoring: "workbench.settings-assistant.input-monitoring",
};

const computerApi = <K extends keyof ComputerReplies>(path: K, payload?: object) =>
  molisWorkRequest<ComputerReplies[K]>("/api/computer" + path, {
    body: payload,
    fallback: globalThis.t.text("workbench.settings-assistant.not-done-please-try-again"),
  });

function paintComputerApps(
  picker: HTMLElement,
  search: HTMLInputElement,
  discovered: App[],
  currentForbidden: App[],
  appsError: unknown,
  rows: ReturnType<typeof assistantRows>,
  onToggle: (app: App, remove: boolean) => void,
) {
  if (!picker) return;
  picker.replaceChildren();
  if (appsError) return void picker.append(rows.problem(appsError));
  if (!discovered.length) return void picker.append(rows.note(globalThis.t.text("workbench.settings-assistant.no-local-apps-found")));
  const query = String(search?.value || "").trim().toLowerCase();
  const filtered = discovered.filter(
    (app) => !query || app.name.toLowerCase().includes(query) || app.bundle_id.toLowerCase().includes(query),
  );
  if (!filtered.length) return void picker.append(rows.note(globalThis.t.text("workbench.settings-assistant.no-local-apps-match")));
  const userSet = new Set(currentForbidden.map((app) => app.bundle_id));
  const list = el("ul", "mw-setting-list");
  filtered.forEach((app) => {
    const item = el("li");
    item.dataset.computerAppId = app.bundle_id;
    let control: HTMLElement;
    if (app.built_in) {
      control = el("span", "mw-status mw-status--quiet", globalThis.t.text("workbench.settings-assistant.builtin-forbidden-tag"));
    } else if (userSet.has(app.bundle_id)) {
      const btn = actionButton(globalThis.t.text("workbench.settings-assistant.remove"), "ghost");
      btn.dataset.computerAppToggle = "remove";
      btn.addEventListener("click", () => onToggle(app, true));
      control = btn;
    } else {
      const btn = actionButton(globalThis.t.text("workbench.settings-assistant.add-off-limits"), "secondary");
      btn.dataset.computerAppToggle = "add";
      btn.addEventListener("click", () => onToggle(app, false));
      control = btn;
    }
    item.append(rows.settingRow(app.name, app.bundle_id, [control]));
    list.append(item);
  });
  picker.append(list);
}

export function bindComputer(root: HTMLElement) {
  const rows = assistantRows(root);
  const computer = root.querySelector<HTMLElement>("[data-assistant-computer]")!;
  if (!computer) return;
  const enable = computer.querySelector<HTMLInputElement>("[data-computer-enable]")!;
  const permsEl = computer.querySelector<HTMLElement>("[data-computer-perms]")!;
  const forbiddenEl = computer.querySelector<HTMLElement>("[data-computer-forbidden]")!;
  const forbidForm = computer.querySelector<HTMLFormElement>("[data-computer-forbid-form]")!;
  const forbidId = computer.querySelector<HTMLInputElement>("[data-computer-forbid-id]")!;
  const computerError = computer.querySelector<HTMLElement>("[data-computer-error]")!;
  const appSearch = computer.querySelector<HTMLInputElement>("[data-computer-app-search]")!;
  const appPicker = computer.querySelector<HTMLElement>("[data-computer-app-picker]")!;
  let currentForbidden: App[] = [];
  let discoveredApps: App[] = [];
  let appsError: unknown = null;

  const runComputer = async (work: () => Promise<void>) => {
    computerError.hidden = true;
    try {
      await work();
    } catch (failure) {
      molisWorkRequest.show(computerError, failure);
      computerError.hidden = false;
    }
  };
  const toggleApp = (app: App, remove: boolean) =>
    void runComputer(() =>
      computerApi("/forbidden", remove ? { remove: app.bundle_id } : { bundle_id: app.bundle_id, name: app.name }).then((data) =>
        paintForbidden(data.forbidden),
      ),
    );
  const repaintPicker = () =>
    paintComputerApps(appPicker, appSearch, discoveredApps, currentForbidden, appsError, rows, toggleApp);
  const paintForbidden = (forbidden: App[]) => {
    currentForbidden = forbidden || [];
    forbiddenEl.replaceChildren();
    if (currentForbidden.length) {
      const list = el("ul", "mw-setting-list");
      currentForbidden.forEach((app) => {
        const item = el("li");
        const remove = actionButton(globalThis.t.text("workbench.settings-assistant.remove"), "ghost");
        remove.addEventListener("click", () => toggleApp(app, true));
        item.append(rows.settingRow(app.name || app.bundle_id, app.name && app.name !== app.bundle_id ? app.bundle_id : "", [remove]));
        list.append(item);
      });
      forbiddenEl.append(list);
    }
    repaintPicker();
  };
  appSearch?.addEventListener("input", repaintPicker);
  const paintPerms = async () => {
    if (!enable.checked) {
      permsEl.textContent = "";
      return;
    }
    try {
      const data = await computerApi("/permissions");
      if (!data.permissions) {
        permsEl.textContent = data.problem
          ? globalThis.t.text("workbench.settings-assistant.computer-helper", { reason: data.problem })
          : globalThis.t.text("workbench.settings-assistant.computer-helper-not-ready-yet");
        return;
      }
      const missing = Object.keys(data.permissions)
        .filter((key) => !data.permissions![key])
        .map((key) => (PERM_LABELS[key] ? globalThis.t.text(PERM_LABELS[key]) : key));
      permsEl.textContent = missing.length
        ? globalThis.t.text("workbench.settings-assistant.still-missing-system-permissions", {
            permissions: globalThis.listArg(missing),
          })
        : globalThis.t.text("workbench.settings-assistant.all-system-permissions-granted");
    } catch (failure) {
      molisWorkRequest.show(permsEl, failure);
    }
  };
  enable.addEventListener("change", () => {
    const wanted = enable.checked;
    enable.disabled = true;
    void runComputer(async () => {
      try {
        const data = await computerApi("/settings", { enabled: wanted });
        enable.checked = data.enabled;
        await paintPerms();
      } catch (failure) {
        enable.checked = !wanted;
        throw failure;
      } finally {
        enable.disabled = false;
      }
    });
  });
  forbidForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = String(forbidId.value || "").trim();
    if (!id) return;
    void runComputer(async () => {
      const data = await computerApi("/forbidden", { bundle_id: id, name: id });
      forbidId.value = "";
      paintForbidden(data.forbidden);
    });
  });
  void runComputer(async () => {
    const [settingsRes, appsRes] = await Promise.allSettled([computerApi("/settings"), computerApi("/apps")]);
    appsError = appsRes.status === "rejected" ? appsRes.reason : null;
    discoveredApps = appsRes.status === "fulfilled" && Array.isArray(appsRes.value?.apps) ? appsRes.value.apps : [];
    if (settingsRes.status === "rejected") {
      repaintPicker();
      throw settingsRes.reason;
    }
    enable.checked = settingsRes.value.enabled;
    paintForbidden(settingsRes.value.forbidden);
    await paintPerms();
  });
}

interface RulesReply {
  rules: AssistantRule[];
  pages?: { page_id: string; label: string }[];
}

const RULE_KIND_LABELS: Record<string, string> = {
  failed: "workbench.settings-assistant.failed",
  "needs-decision": "workbench.settings-assistant.decision-needed",
  completed: "workbench.settings-assistant.done",
  result: "workbench.settings-assistant.result-returned",
  material: "workbench.settings-assistant.related-new-material",
  reminder: "workbench.settings-assistant.reminders",
  connection: "workbench.settings-assistant.service-connections-that-need",
  plugin: "workbench.settings-assistant.plugins-no-longer-included",
};

function describeRule(rule: AssistantRule, pageNames: Record<string, string>) {
  const surfaceName = (id: string) => pageNames[id] || globalThis.t.text("workbench.immersive-shell.plugin");
  const quiet = () =>
    rule.surfaces.length
      ? globalThis.t.text("workbench.settings-assistant.stay-quiet", { surfaces: globalThis.listArg(rule.surfaces.map(surfaceName)) })
      : globalThis.t.text("workbench.settings-assistant.stay-quiet-everywhere");
  const exceptions = () =>
    globalThis.listArg(rule.except.map((kind) => globalThis.t.text(RULE_KIND_LABELS[kind] ? RULE_KIND_LABELS[kind] : "common.text.unavailable")));
  const base = rule.kind === "pause" ? globalThis.t.text("workbench.settings-assistant.pause-notices") : quiet();
  const summary = rule.except.length ? globalThis.t.text("workbench.settings-assistant.still-notify", { rule: base, kinds: exceptions() }) : base;
  const description = rule.until
    ? globalThis.t.text("workbench.settings-assistant.until", { rule: summary, until: { kind: "date", at: rule.until, style: "datetime-with-seconds" } })
    : summary;
  const title =
    rule.label ||
    (rule.kind === "pause"
      ? rule.until
        ? globalThis.t.text("workbench.settings-assistant.paused-until", { until: globalThis.format.date(rule.until, "time") })
        : globalThis.t.text("workbench.settings-assistant.pause-notices")
      : rule.except.length
        ? globalThis.t.text("workbench.settings-assistant.excepted", { rule: quiet(), kinds: exceptions() })
        : quiet());
  return { title, description };
}

export function bindRules(root: HTMLElement) {
  const { note, settingRow, switchOf } = assistantRows(root);
  const rulesApi = (path: string, payload?: object) => molisWorkRequest<RulesReply>("/api/assistant" + path, { body: payload });
  const pageNames: Record<string, string> = {};
  const rulesList = root.querySelector<HTMLElement>("[data-assistant-rules-list]")!;
  const rulesError = root.querySelector<HTMLElement>("[data-assistant-rules-error]")!;
  const surfacesBox = root.querySelector<HTMLElement>("[data-assistant-rule-surfaces]")!;
  const quietForm = root.querySelector<HTMLFormElement>("[data-assistant-rule-quiet]")!;
  const quietLabel = quietForm.querySelector<HTMLElement>("[data-assistant-places-label]")!;
  const chosen = () =>
    [...surfacesBox.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map((chip) => chip.dataset.assistantRuleSurface!);
  const paintChosen = () => {
    const count = chosen().length;
    quietLabel.textContent = count
      ? globalThis.t.text("workbench.settings-assistant.places-count", { count })
      : globalThis.t.text("workbench.settings-assistant.choose-places");
  };
  const paintPages = (pages: NonNullable<RulesReply["pages"]>) => {
    const kept = new Set(chosen());
    surfacesBox.replaceChildren();
    pages.forEach(({ page_id: id, label: name }) => {
      pageNames[id] = name;
      const chip = el("button", "mw-choice", null, { type: "button" });
      chip.dataset.assistantRuleSurface = id;
      chip.setAttribute("aria-pressed", String(kept.has(id)));
      const check = el("span", "mw-choice__check");
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-check"></use></svg>';
      chip.append(el("span", "mw-choice__label", name), check);
      chip.addEventListener("click", () => {
        chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
        paintChosen();
      });
      surfacesBox.append(chip);
    });
    paintChosen();
  };
  const paintRules = (rules: AssistantRule[]) => {
    rulesList.replaceChildren();
    if (!rules.length) {
      rulesList.append(note(globalThis.t.text("workbench.settings-assistant.no-rules-yet-when-something-needs-assistant-shows")));
      return;
    }
    const list = el("ul", "mw-setting-list");
    rules.forEach((rule) => {
      const item = el("li");
      item.dataset.ruleId = rule.rule_id;
      const expired = rule.until && new Date(rule.until) <= new Date();
      const { title, description } = describeRule(rule, pageNames);
      const { control, toggle } = switchOf(rule.enabled, globalThis.t.text("workbench.settings-assistant.enable-rule", { label: title }));
      toggle.addEventListener("change", () => void run(() => rulesApi("/rules", { rule_id: rule.rule_id, rule: { ...rule, enabled: toggle.checked } })));
      const remove = actionButton(globalThis.t.text("common.control.delete"), "ghost");
      remove.addEventListener("click", () => void run(() => rulesApi("/rules/remove", { rule_id: rule.rule_id })));
      item.append(settingRow(title, description + (expired ? " · " + globalThis.t.text("workbench.settings-assistant.expired") : ""), [control, remove]));
      list.append(item);
    });
    rulesList.append(list);
  };
  const run = async (work: () => Promise<RulesReply>) => {
    rulesError.hidden = true;
    try {
      const data = await work();
      if (data.pages) paintPages(data.pages);
      paintRules(data.rules);
      return true;
    } catch (failure) {
      molisWorkRequest.show(rulesError, failure);
      rulesError.hidden = false;
      return false;
    }
  };
  const add = async (form: HTMLFormElement, rule: AssistantRuleInput, added?: () => void) => {
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    const before = new Set([...rulesList.querySelectorAll<HTMLElement>("[data-rule-id]")].map((item) => item.dataset.ruleId));
    submit.disabled = true;
    const done = await run(() => rulesApi("/rules", { rule }));
    submit.disabled = false;
    if (!done) return;
    added?.();
    form.querySelector("details")!.open = false;
    [...rulesList.querySelectorAll<HTMLElement>("[data-rule-id]")]
      .find((item) => !before.has(item.dataset.ruleId))
      ?.querySelector("input")
      ?.focus();
  };
  const exceptOf = (form: HTMLFormElement) =>
    [...form.querySelectorAll<HTMLInputElement>("[data-assistant-rule-except]")]
      .filter((box) => box.checked)
      .map((box) => box.dataset.assistantRuleExcept as AssistantNoticeKind);
  quietForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void add(event.currentTarget as HTMLFormElement, { kind: "quiet", surfaces: chosen(), except: exceptOf(event.currentTarget as HTMLFormElement) }, () => {
      surfacesBox.querySelectorAll<HTMLElement>('[aria-pressed="true"]').forEach((chip) => chip.setAttribute("aria-pressed", "false"));
      paintChosen();
    });
  });
  root.querySelector<HTMLFormElement>("[data-assistant-rule-pause]")!.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const choice = form.querySelector<HTMLSelectElement>("[data-assistant-rule-duration]")!.value;
    const until =
      choice === "day"
        ? (() => {
            const end = new Date();
            end.setHours(23, 59, 0, 0);
            return end;
          })()
        : new Date(Date.now() + Number(choice) * 60000);
    void add(form, { kind: "pause", surfaces: [], except: exceptOf(form), until: until.toISOString() });
  });
  void run(() => rulesApi("/rules"));
}

type Consumers = { assistant?: boolean };
interface MemorySummary {
  counts: MemoryListResponse["counts"];
  candidates?: unknown[];
  prefs?: { consumers?: Consumers; prefs?: { consumers?: Consumers } };
}

export function readMemorySummary(root: HTMLElement, project: string) {
  const memorySummary = root.querySelector<HTMLElement>("[data-assistant-memory-summary]")!;
  void (async () => {
    try {
      const personal = await molisWorkRequest<MemorySummary>("/api/memory/overview?scope=personal&counts=1");
      const parts = [globalThis.t.text("workbench.settings-memory.personal-count", { count: personal.counts.personal })];
      if (project) {
        const own = await molisWorkRequest<MemorySummary>("/projects/" + encodeURIComponent(project) + "/api/memory/overview?scope=project&counts=1");
        parts.push(globalThis.t.text("workbench.settings-memory.project-count", { count: own.counts.project }));
      }
      const waiting = (personal.candidates || []).length;
      if (waiting) parts.push(globalThis.t.text("workbench.settings-assistant.waiting-count", { count: waiting }));
      const prefs = personal.prefs && personal.prefs.consumers ? personal.prefs : personal.prefs && personal.prefs.prefs;
      if (prefs?.consumers?.assistant === false)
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
      today.unreported_rounds && globalThis.t.text("workbench.assistant-usage.unreported-rounds", { count: today.unreported_rounds }),
    ]
      .filter(Boolean)
      .join(" · ");
  } catch (failure) {
    molisWorkRequest.show(line, failure);
  }
}

const ASSISTANT_PREFERENCES = "/api/assistant/preferences";
/** How long a silent model is waited for is shown here and holds for every AI, so it is saved with the models. */
const MODEL_PREFERENCES = "/api/settings/model-preferences";
const fetchPreferences = (path: string, body?: object) => molisWorkRequest<{ values: Preference[] }>(path, { body });

function bindPreferenceForm<T>(
  fields: Map<string, (item: Preference, options?: { preserveDraft?: boolean }) => void>,
  reload: (options?: { preserveDraft?: boolean }) => Promise<void>,
  key: string,
  form: HTMLFormElement,
  reset: HTMLButtonElement,
  source: HTMLElement,
  error: HTMLElement,
  value: () => T,
  paint: (value: T) => void,
) {
  const save = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  let latest: Preference | undefined;
  let pending: { change: SettingLayerChange<T>; expected_revision: string; request_id: string } | undefined;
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
      for (const option of select.options) if (option.selected !== option.defaultSelected) return true;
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
    if (!(options?.preserveDraft && isDirty())) {
      paint(item.value as T);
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
    if (!pending || JSON.stringify(pending.change) !== JSON.stringify(change) || pending.expected_revision !== latest.revision)
      pending = { ...request, request_id: crypto.randomUUID() };
    save.disabled = true;
    reset.disabled = true;
    error.hidden = true;
    try {
      const result = await fetchPreferences(key === MODEL_IDLE_SETTING ? MODEL_PREFERENCES : ASSISTANT_PREFERENCES, pending);
      pending = undefined;
      render(result.values[0]);
    } catch (failure) {
      error.setAttribute("role", "alert");
      molisWorkRequest.show(error, failure, undefined, { retry_save: () => void write(change), retry: () => void write(change) });
      error.hidden = false;
      if (["assistant.setting_conflict", "model_settings.setting_conflict"].includes((failure as UiRequestFailure).code ?? "")) {
        pending = undefined;
        await reload({ preserveDraft: true });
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

export function bindPreferences(root: HTMLElement) {
  const fields = new Map<string, (item: Preference, options?: { preserveDraft?: boolean }) => void>();
  const rangeForm = root.querySelector<HTMLFormElement>("[data-assistant-lookback]")!;
  const count = rangeForm.querySelector<HTMLInputElement>("[data-lookback-count]")!;
  const unit = rangeForm.querySelector<HTMLSelectElement>("[data-lookback-unit]")!;
  const rangeError = root.querySelector<HTMLElement>("[data-lookback-error]")!;
  const idleForm = root.querySelector<HTMLFormElement>("[data-assistant-model-idle]")!;
  const idleError = idleForm.querySelector<HTMLElement>("[data-model-idle-error]")!;
  const budgetForm = root.querySelector<HTMLFormElement>("[data-assistant-budgets]")!;
  const budgetError = budgetForm.querySelector<HTMLElement>("[data-budgets-error]")!;
  const report = root.querySelector<HTMLFormElement>("[data-assistant-report]")!;
  const reportError = root.querySelector<HTMLElement>("[data-report-error]")!;
  const load = async (path: string, errors: HTMLElement[], options?: { preserveDraft?: boolean }) => {
    try {
      for (const item of (await fetchPreferences(path)).values) fields.get(item.key)?.(item, options);
    } catch (failure) {
      for (const error of errors) {
        error.setAttribute("role", "alert");
        molisWorkRequest.show(error, failure);
        error.hidden = false;
      }
    }
  };
  const loadPreferences = async (options?: { preserveDraft?: boolean }) => {
    await Promise.all([
      load(ASSISTANT_PREFERENCES, [rangeError, reportError, budgetError], options),
      load(MODEL_PREFERENCES, [idleError], options),
    ]);
  };
  bindPreferenceForm(
    fields, loadPreferences, "assistant.lookback", rangeForm,
    rangeForm.querySelector<HTMLButtonElement>("[data-inherit]")!,
    root.querySelector<HTMLElement>("[data-lookback-source]")!, rangeError,
    () => ({ count: Number(count.value), unit: unit.value }),
    (value) => { count.value = String(value.count); unit.value = value.unit; },
  );
  bindPreferenceForm(
    fields, loadPreferences, MODEL_IDLE_SETTING, idleForm,
    idleForm.querySelector<HTMLButtonElement>("[data-inherit]")!,
    idleForm.querySelector<HTMLElement>("[data-model-idle-source]")!, idleError,
    () => (idleForm.elements.namedItem("minutes") as HTMLInputElement).valueAsNumber,
    (value) => { (idleForm.elements.namedItem("minutes") as HTMLInputElement).value = String(value); },
  );
  bindPreferenceForm(
    fields, loadPreferences, ASSISTANT_BUDGET_SETTING, budgetForm,
    budgetForm.querySelector<HTMLButtonElement>("[data-inherit]")!,
    budgetForm.querySelector<HTMLElement>("[data-budgets-source]")!, budgetError,
    () => Object.fromEntries(assistantBudgetFields.map((field) => [field, (budgetForm.elements.namedItem(field) as HTMLInputElement).valueAsNumber])),
    (value) => { for (const field of assistantBudgetFields) (budgetForm.elements.namedItem(field) as HTMLInputElement).value = String(value[field]); },
  );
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
  const reportFields = () => {
    r.weekday.disabled = report.querySelector<HTMLElement>("[data-report-week]")!.hidden = r.frequency.value !== "weekly";
    r.month_day.disabled = report.querySelector<HTMLElement>("[data-report-month]")!.hidden = r.frequency.value !== "monthly";
    r.month_day.required = !r.month_day.disabled;
  };
  r.frequency.addEventListener("change", reportFields);
  bindPreferenceForm(
    fields, loadPreferences, "assistant.report_schedule", report,
    report.querySelector<HTMLButtonElement>("[data-inherit]")!,
    root.querySelector<HTMLElement>("[data-report-source]")!, reportError,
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
  void loadPreferences();
}
