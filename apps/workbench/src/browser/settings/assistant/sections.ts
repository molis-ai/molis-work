import { ASSISTANT_BUDGET_SETTING, assistantBudgetFields } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MODEL_IDLE_SETTING } from "@molis-ai/molis-work-contracts/services/models";
import type { AssistantUsage } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryListResponse, MemoryReadersView } from "@molis-ai/molis-work-contracts/services/memory";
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

interface MemorySummary {
  counts: MemoryListResponse["counts"];
  /** `null`: they could not be read, which is not the same as none. */
  candidates: unknown[] | null;
  readers: MemoryReadersView;
}

export function readMemorySummary(root: HTMLElement, project: string) {
  const summary = root.querySelector<HTMLElement>("[data-assistant-memory-summary]")!;
  const say = globalThis.t.text, line = el("span", "", say("workbench.settings-assistant.loading"));
  const retry = actionButton(say("workbench.memory-page.read-again"));
  summary.removeAttribute("role");
  summary.replaceChildren(line);
  // Keep the counts already read. Only the personal overview supplies the review count and access notice here.
  let personal = "", projectCount = "", waiting = "", off = "";
  let needPersonal = true, needProject = !!project;
  async function load() {
    if (retry.disabled || !summary.contains(line)) return;
    retry.disabled = true;
    const issues: HTMLElement[] = [];
    const overview = async (scope: string, url: string) => {
      try { return await molisWorkRequest<MemorySummary>(url); }
      catch (failure) {
        const issue = el("span", "", scope + " · "), why = el("span");
        molisWorkRequest.show(why, failure, say("workbench.settings-assistant.memory-not-ready-yet-look-again-shortly"));
        issue.append(why);
        issues.push(issue);
      }
    };
    if (needPersonal) {
      const data = await overview(say("workbench.settings-assistant.personal"), "/api/memory/overview?scope=personal&counts=1");
      if (data) {
        personal = say("workbench.settings-memory.personal-count", { count: data.counts.total });
        waiting = data.candidates?.length ? say("workbench.settings-assistant.waiting-count", { count: data.candidates.length }) : "";
        off = data.readers.assistant ? "" : say("workbench.settings-assistant.turned-off-assistant-s-use-personal-memories");
        needPersonal = !data.candidates;
        if (needPersonal) issues.push(el("span", "", say("workbench.settings-assistant.personal-candidates-unavailable")));
      }
    }
    if (needProject && summary.contains(line)) {
      const data = await overview(say("workbench.settings-memory.project-memory"), "/projects/" + encodeURIComponent(project) + "/api/memory/overview?scope=project&counts=1");
      if (data) {
        projectCount = say("workbench.settings-memory.project-count", { count: data.counts.total });
        needProject = false;
      }
    }
    if (!summary.contains(line)) return;
    const facts = [personal, projectCount, waiting, off].filter(Boolean).join(" · ");
    line.textContent = facts;
    for (const [index, issue] of issues.entries()) {
      if (facts || index) line.append(el("br"));
      line.append(issue);
    }
    retry.disabled = false;
    if (issues.length) {
      summary.setAttribute("role", "alert");
      line.append(" ", retry);
    } else summary.removeAttribute("role");
  }
  retry.addEventListener("click", () => void load());
  void load();
}

export async function refreshUsage(root: HTMLElement) {
  const line = root.querySelector<HTMLElement>("[data-assistant-usage-today]")!;
  try {
    const { today } = await molisWorkRequest<AssistantUsage>("/api/assistant/usage", { body: undefined });
    if (today.rounds === 0) {
      line.textContent = globalThis.t.text("workbench.settings-assistant.no-usage-today");
      return;
    }
    const rounds = globalThis.t.text("workbench.assistant-usage.rounds", { count: today.rounds });
    const { input, output, cached_input } = today.coverage;
    if (input === "unknown" && output === "unknown" && cached_input === "unknown") {
      line.textContent = [rounds, globalThis.t.text("workbench.settings-assistant.usage-not-reported")].join(" · ");
      return;
    }
    line.textContent = [
      subtotal(today),
      globalThis.t.text("workbench.settings-assistant.token-breakdown", {
        input: marked(today.input, today.coverage.input),
        output: marked(today.output, today.coverage.output),
      }),
      globalThis.t.text("workbench.settings-assistant.cached-count", {
        count: marked(today.cached_input, today.coverage.cached_input),
      }),
      rounds,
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
      load(ASSISTANT_PREFERENCES, [rangeError, budgetError], options),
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
  void loadPreferences();
}
