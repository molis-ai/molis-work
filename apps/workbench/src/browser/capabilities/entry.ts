import { connectionSettingsPath } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type {
  AutomationNext,
  AutomationPreferenceChoice,
  AutomationReport,
  AutomationReportSaveResult,
  AutomationSavedReport,
  AutomationSuggestion,
} from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { bindAuthorizationSettings } from "../settings/authorizations/bind.js";
import type { OpenAutomation } from "./open.js";

interface Entry {
  project: string;
  trigger: HTMLElement;
}

const CATEGORY = {
  hooks: "workbench.automation.hooks",
  skills: "workbench.automation.skills",
  connections: "workbench.automation.connections",
  roles: "workbench.automation.roles",
  commands: "workbench.automation.commands",
} as const;

const CHOICE = {
  ignored: "workbench.automation.ignored",
  "already-have": "workbench.automation.already-have",
  hidden: "workbench.automation.hidden",
} as const;

const GAP = {
  "no-workspace": "workbench.automation.no-workspace",
  budget: "workbench.automation.budget",
  unreadable: "workbench.automation.unreadable",
  "document-buffer": "workbench.automation.document-buffer",
  "directory-unavailable": "workbench.automation.directory-unavailable",
  "preferences-unavailable": "workbench.automation.preferences-unavailable",
  "judgment-unavailable": "workbench.automation.judgment-unavailable",
} as const;

const CONFIDENCE = {
  high: "workbench.automation.confidence-high",
  medium: "workbench.automation.confidence-medium",
} as const;

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, textContent?: string, className?: string) =>
  Object.assign(document.createElement(tag), textContent ? { textContent } : {}, className ? { className } : {});
const actionClass = (variant: string) => "mw-btn mw-btn--" + variant + " mw-btn--sm";
const prefix = (id: string) => "/projects/" + encodeURIComponent(id);

function actionLink(label: string, path: string, fields?: Record<string, string>): HTMLAnchorElement {
  return Object.assign(node("a", label, actionClass("secondary")), {
    href: fields ? path + "?" + new URLSearchParams(fields) : path,
  });
}

function actionButton(label: string, call: () => void): HTMLButtonElement {
  const item = node("button", label, actionClass("ghost"));
  item.type = "button";
  item.onclick = () => { void call(); };
  return item;
}

function nextOf(next: AutomationNext, project: string): HTMLAnchorElement {
  if (next.kind === "connection") {
    return actionLink(globalThis.t.text("workbench.automation.connect"), connectionSettingsPath(next.service_id, project));
  }
  if (next.kind === "check") return actionLink(globalThis.t.text("workbench.automation.open-checks"), "/settings/" + next.plugin_id, { project, checks_folder: next.workspace_id });
  const path = prefix(project) + "/settings/kit";
  if (next.kind === "skill") {
    return actionLink(globalThis.t.text("workbench.automation.open-skill"), path, { skill: next.ref.skill_id, install: next.ref.install_id });
  }
  return actionLink(globalThis.t.text("workbench.automation.open-role"), path, { owner: next.owner_id, role: next.role_id });
}

function renderSuggestion(
  row: AutomationSuggestion,
  project: string,
  preferences: AutomationReport["preferences"],
  onPreference: (id: string, choice: AutomationPreferenceChoice | "show") => void,
): HTMLDetailsElement {
  const details = node("details");
  details.dataset.automationSuggestion = row.id;
  details.append(
    node("summary", row.title),
    node("p", row.reason),
    node("p", row.effect),
    node("p", globalThis.t.text(CONFIDENCE[row.confidence])),
  );
  const evidence = node("ul");
  for (const file of row.evidence) evidence.append(node("li", file.workspace + " / " + file.path));
  details.append(evidence);
  if (row.requirements.length) {
    details.append(node("p", globalThis.t.text("workbench.automation.requires", { items: globalThis.listArg(row.requirements) })));
  }
  details.append(node("p", row.risk));
  const controls = node("div", "", "automation-actions");
  controls.append(nextOf(row.next, project));
  if (preferences) {
    for (const choice of ["ignored", "already-have", "hidden"] as const) {
      controls.append(actionButton(globalThis.t.text(CHOICE[choice]), () => onPreference(row.id, choice)));
    }
  }
  details.append(controls);
  return details;
}

function renderReport(
  result: HTMLElement,
  report: AutomationReport,
  project: string,
  onPreference: (id: string, choice: AutomationPreferenceChoice | "show") => void,
): void {
  result.replaceChildren();
  for (const group of report.groups) {
    const section = node("section");
    section.append(node("h3", globalThis.t.text(CATEGORY[group.category])));
    for (const row of group.suggestions) section.append(renderSuggestion(row, project, report.preferences, onPreference));
    if (!group.suggestions.length) {
      section.append(node("p", globalThis.t.text("workbench.automation.empty"), "settings-muted"));
    }
    result.append(section);
  }
  if (report.gaps.length) {
    const gaps = node("details");
    const list = node("ul");
    gaps.append(node("summary", globalThis.t.text("workbench.automation.partial")), list);
    for (const gap of report.gaps) {
      const at = [gap.category && globalThis.t.text(CATEGORY[gap.category]), gap.workspace, gap.path].filter(Boolean).join(" / ");
      list.append(
        node(
          "li",
          globalThis.t.text(GAP[gap.code], gap.max_bytes === undefined ? undefined : { bytes: gap.max_bytes }) + (at ? " · " + at : ""),
        ),
      );
    }
    result.append(gaps);
  }
  if (report.preferences?.choices.length) {
    const prefs = node("details");
    prefs.append(node("summary", globalThis.t.text("workbench.automation.preferences")));
    for (const row of report.preferences.choices) {
      const line = node("div", "", "automation-actions");
      line.append(
        node("span", row.title + " · " + globalThis.t.text(CHOICE[row.choice])),
        actionButton(globalThis.t.text("workbench.automation.show"), () => onPreference(row.id, "show")),
      );
      prefs.append(line);
    }
    result.append(prefs);
  }
}

function fillCandidateOptions(select: HTMLSelectElement, candidates: readonly { name: string; plugin_uuid: string }[]): void {
  const placeholder = new Option(globalThis.t.text("workbench.automation.choose-plugin"), "", true, true);
  placeholder.disabled = true;
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of candidates) {
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  const options = document.createDocumentFragment();
  options.append(placeholder);
  for (const { name, plugin_uuid } of candidates) {
    options.append(
      new Option(
        repeated.has(name) ? globalThis.t.text("workbench.automation.plugin-with-id", { name, id: plugin_uuid }) : name,
        plugin_uuid,
      ),
    );
  }
  select.replaceChildren(options);
}

function bind(dialog: HTMLDialogElement): OpenAutomation {
  const part = <T extends HTMLElement = HTMLElement>(name: string) => dialog.querySelector<T>("[data-automation-" + name + "]")!;
  const status = part("progress"), error = part("error"), result = part("result");
  const save = part<HTMLButtonElement>("save"), retry = part<HTMLButtonElement>("retry");
  const destination = part("destination"), select = destination.querySelector("select")!;
  const setSaveLabel = (label: string) => { save.querySelector("[data-slot=button-label]")!.textContent = label; };
  const setStatus = (text = "") => { status.textContent = text; };
  let request: AbortController | undefined, report: AutomationReport | undefined, entry: Entry | undefined;
  let sending = false, navigating = false, saved: AutomationSavedReport["open"] | undefined;

  const showError = (failure: unknown) => {
    setStatus();
    error.hidden = false;
    molisWorkRequest.show(error, failure);
  };
  const route = (at: Entry) => prefix(at.project) + "/api/automation/recommendations";
  const begin = () => (request = new AbortController()).signal;
  const stale = (signal: AbortSignal, at: Entry) => signal.aborted || at !== entry;

  async function load() {
    const at = entry!;
    request?.abort();
    const signal = begin();
    report = undefined;
    saved = undefined;
    setSaveLabel(globalThis.t.text("workbench.automation.save"));
    error.hidden = save.hidden = retry.hidden = destination.hidden = true;
    setStatus(globalThis.t.text("workbench.automation.loading"));
    result.replaceChildren();
    try {
      const loaded = await molisWorkRequest<AutomationReport>(route(at), { signal });
      if (stale(signal, at)) return;
      report = loaded;
      renderReport(result, loaded, at.project, preference);
      setStatus();
      save.hidden = false;
      save.disabled = false;
    } catch (failure) {
      if (stale(signal, at)) return;
      showError(failure);
      retry.hidden = false;
    }
  }

  async function change<T>(action: "preference" | "save", body: object, complete: (value: T) => void | Promise<void>) {
    if (sending || !report || !entry) return;
    const at = entry, source = report;
    const signal = begin();
    const controls = [...result.querySelectorAll("button"), save];
    sending = true;
    controls.forEach((btn) => { btn.disabled = true; });
    error.hidden = true;
    setStatus(globalThis.t.text("workbench.automation.saving"));
    try {
      const answer = await molisWorkRequest<T>(route(at) + "/" + action, {
        body: { ...body, save_token: source.save_token },
        signal,
      });
      if (stale(signal, at)) return;
      await complete(answer);
    } catch (failure) {
      if (stale(signal, at)) return;
      showError(failure);
      if ((failure as { status?: number })?.status === 409) retry.hidden = false;
    } finally {
      if (at === entry) {
        sending = false;
        controls.forEach((btn) => { btn.disabled = false; });
      }
    }
  }

  const preference = (id: string, choice: AutomationPreferenceChoice | "show") =>
    change("preference", { suggestion_id: id, choice }, async () => {
      await load();
      if (report) setStatus(globalThis.t.text("workbench.automation.preference-saved"));
    });

  function saveReport(pluginUuid?: string) {
    if (sending) return;
    destination.hidden = true;
    save.hidden = false;
    return change<AutomationReportSaveResult>("save", pluginUuid ? { plugin_uuid: pluginUuid } : {}, (value) => {
      if ("status" in value) {
        fillCandidateOptions(select, value.candidates);
        setStatus();
        save.hidden = true;
        destination.hidden = false;
        select.focus();
        destination.querySelector<HTMLElement>("[data-mw-select-trigger]")?.click();
        return;
      }
      saved = value.open;
      setStatus(globalThis.t.text("workbench.automation.saved"));
      setSaveLabel(globalThis.t.text("workbench.automation.open-document"));
    });
  }

  retry.onclick = () => { void load(); };
  select.onchange = () => { if (select.value) void saveReport(select.value); };
  save.onclick = () => {
    if (saved) {
      location.href = prefix(entry!.project) + "/?" + new URLSearchParams({
        openPlugin: saved.surface,
        openItem: saved.id,
        openTitle: saved.title || globalThis.t.text("workbench.automation.title"),
      });
      return;
    }
    void saveReport();
  };
  result.onclick = (event) => {
    if (
      (event.target as Element).closest?.("a") &&
      !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button)
    ) {
      navigating = true;
      document.querySelector<HTMLElement>("[data-assistant-panel]:not([hidden]) [data-assistant-panel-close]")?.click();
      queueMicrotask(() => dialog.close());
    }
  };
  dialog.querySelector<HTMLElement>("[data-dialog-close]")!.onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    request?.abort();
    if (!navigating) entry?.trigger.focus();
    navigating = false;
    entry = undefined;
    report = undefined;
    sending = false;
    result.replaceChildren();
  });

  return (project: string, trigger: HTMLElement) => {
    if (!project || project === "personal" || dialog.open) return;
    entry = { project, trigger };
    dialog.showModal();
    void load();
  };
}

const dialogs = /* @__PURE__ */ new WeakMap<HTMLDialogElement, OpenAutomation>();
export const openAutomation: OpenAutomation = (project, trigger) => {
  const dialog = document.querySelector<HTMLDialogElement>("[data-automation-dialog]");
  if (!dialog) return;
  let open = dialogs.get(dialog);
  if (!open) {
    open = bind(dialog);
    dialogs.set(dialog, open);
  }
  open(project, trigger);
};

globalThis.molisWorkBindAuthorizationSettings = bindAuthorizationSettings;
bindAuthorizationSettings();
globalThis.molisWorkOpenAutomation = openAutomation;
