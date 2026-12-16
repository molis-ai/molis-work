import type {
  AutomationNext,
  AutomationSuggestion,
  AutomationReport,
  AutomationPreferenceChoice,
  AutomationReportSaveResult,
  AutomationSavedReport,
} from "@molis-ai/molis-work-contracts/services/automation-recommender";
import type { OpenAutomation } from "./open.js";

interface Entry {
  project: string;
  trigger: HTMLElement;
}

function bind(dialog: HTMLDialogElement): OpenAutomation {
  const CATEGORY = {
    hooks: "workbench.automation.hooks",
    skills: "workbench.automation.skills",
    connections: "workbench.automation.connections",
    roles: "workbench.automation.roles",
    commands: "workbench.automation.commands",
  };
  const CHOICE = {
    ignored: "workbench.automation.ignored",
    "already-have": "workbench.automation.already-have",
    hidden: "workbench.automation.hidden",
  };
  const GAP = {
    "no-workspace": "workbench.automation.no-workspace",
    budget: "workbench.automation.budget",
    unreadable: "workbench.automation.unreadable",
    "document-buffer": "workbench.automation.document-buffer",
    "directory-unavailable": "workbench.automation.directory-unavailable",
    "preferences-unavailable": "workbench.automation.preferences-unavailable",
    "judgment-unavailable": "workbench.automation.judgment-unavailable",
  };
  const CONFIDENCE = { high: "workbench.automation.confidence-high", medium: "workbench.automation.confidence-medium" };
  const part = <T extends HTMLElement = HTMLElement>(name: string) =>
    dialog.querySelector<T>("[data-automation-" + name + "]")!;
  const status = part("progress"),
    error = part("error"),
    result = part("result");
  const save = part<HTMLButtonElement>("save"),
    retry = part<HTMLButtonElement>("retry");
  const destination = part("destination"),
    select = destination.querySelector("select")!;
  const saveLabel = (key: string) => {
    save.querySelector("[data-slot=button-label]")!.textContent = globalThis.t.text(key);
  };
  const setStatus = (key?: string) => {
    status.textContent = key ? globalThis.t.text(key) : "";
  };
  let request: AbortController | undefined, report: AutomationReport | undefined, entry: Entry | undefined;
  let sending = false,
    navigating = false,
    saved: AutomationSavedReport["open"] | undefined;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, textContent?: string, className?: string) =>
    Object.assign(document.createElement(tag), textContent ? { textContent } : {}, className ? { className } : {});
  const actionClass = (variant: string) => "mw-btn mw-btn--" + variant + " mw-btn--sm";
  const link = (label: string, path: string, fields: Record<string, string>) =>
    Object.assign(node("a", globalThis.t.text(label), actionClass("secondary")), {
      href: path + "?" + new URLSearchParams(fields),
    });
  const button = (label: string, call: () => void) => {
    const item = node("button", label, actionClass("ghost"));
    item.type = "button";
    item.onclick = () => {
      void call();
    };
    return item;
  };
  const prefix = (id: string) => "/projects/" + encodeURIComponent(id);
  function nextOf(next: AutomationNext, project: string) {
    if (next.kind === "connection")
      return link("workbench.automation.connect", "/settings/connectors", { connector: next.service_id });
    const path = prefix(project) + "/settings/kit";
    if (next.kind === "skill") {
      const ref = next.ref;
      return link("workbench.automation.open-skill", path, {
        skill: ref.skill_id,
        install: ref.install_id,
      });
    }
    return link("workbench.automation.open-role", path, {
      owner: next.owner_id,
      role: next.role_id,
    });
  }
  function suggestion(row: AutomationSuggestion, project: string, preferences: AutomationReport["preferences"]) {
    const details = node("details"),
      summary = node("summary", row.title);
    details.dataset.automationSuggestion = row.id;
    details.append(
      summary,
      node("p", row.reason),
      node("p", row.effect),
      node("p", globalThis.t.text(CONFIDENCE[row.confidence])),
    );
    const evidence = node("ul");
    for (const file of row.evidence) evidence.append(node("li", file.workspace + " / " + file.path));
    details.append(evidence);
    if (row.requirements.length)
      details.append(
        node("p", globalThis.t.text("workbench.automation.requires", { items: globalThis.listArg(row.requirements) })),
      );
    details.append(node("p", row.risk));
    const controls = node("div", "", "automation-actions");
    controls.append(nextOf(row.next, project));
    if (preferences)
      for (const choice of ["ignored", "already-have", "hidden"] as const)
        controls.append(button(globalThis.t.text(CHOICE[choice]), () => preference(row.id, choice)));
    details.append(controls);
    return details;
  }
  function draw(report: AutomationReport, project: string) {
    result.replaceChildren();
    for (const group of report.groups) {
      const section = node("section"),
        title = node("h3", globalThis.t.text(CATEGORY[group.category]));
      section.append(title);
      for (const row of group.suggestions) section.append(suggestion(row, project, report.preferences));
      if (!group.suggestions.length)
        section.append(node("p", globalThis.t.text("workbench.automation.empty"), "settings-muted"));
      result.append(section);
    }
    if (report.gaps.length) {
      const gaps = node("details"),
        list = node("ul");
      gaps.append(node("summary", globalThis.t.text("workbench.automation.partial")), list);
      for (const gap of report.gaps) {
        const at = [gap.category && globalThis.t.text(CATEGORY[gap.category]), gap.workspace, gap.path]
          .filter(Boolean)
          .join(" / ");
        list.append(
          node(
            "li",
            globalThis.t.text(GAP[gap.code], gap.max_bytes === undefined ? undefined : { bytes: gap.max_bytes }) +
              (at ? " · " + at : ""),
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
          button(globalThis.t.text("workbench.automation.show"), () => preference(row.id, "show")),
        );
        prefs.append(line);
      }
      result.append(prefs);
    }
  }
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
    saveLabel("workbench.automation.save");
    error.hidden = true;
    save.hidden = true;
    retry.hidden = true;
    destination.hidden = true;
    setStatus("workbench.automation.loading");
    result.replaceChildren();
    try {
      const loaded = await molisWorkRequest<AutomationReport>(route(at), { signal });
      if (stale(signal, at)) return;
      report = loaded;
      draw(loaded, at.project);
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
    const at = entry,
      source = report;
    const signal = begin();
    const controls = [...result.querySelectorAll("button"), save];
    sending = true;
    controls.forEach((button) => {
      button.disabled = true;
    });
    error.hidden = true;
    setStatus("workbench.automation.saving");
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
        controls.forEach((button) => {
          button.disabled = false;
        });
      }
    }
  }
  const preference = (id: string, choice: AutomationPreferenceChoice | "show") =>
    change("preference", { suggestion_id: id, choice }, async () => {
      await load();
      if (report) setStatus("workbench.automation.preference-saved");
    });
  retry.onclick = () => {
    void load();
  };
  function saveReport(pluginUuid?: string) {
    if (sending) return;
    destination.hidden = true;
    save.hidden = false;
    return change<AutomationReportSaveResult>("save", pluginUuid ? { plugin_uuid: pluginUuid } : {}, (value) => {
      if ("status" in value) {
        const placeholder = new Option(globalThis.t.text("workbench.automation.choose-plugin"), "", true, true);
        placeholder.disabled = true;
        const names = new Set(),
          repeated = new Set();
        for (const { name } of value.candidates) {
          if (names.has(name)) repeated.add(name);
          names.add(name);
        }
        const options = document.createDocumentFragment();
        options.append(placeholder);
        for (const { name, plugin_uuid } of value.candidates) {
          options.append(
            new Option(
              repeated.has(name)
                ? globalThis.t.text("workbench.automation.plugin-with-id", { name, id: plugin_uuid })
                : name,
              plugin_uuid,
            ),
          );
        }
        select.replaceChildren(options);
        setStatus();
        save.hidden = true;
        destination.hidden = false;
        select.focus();
        destination.querySelector<HTMLElement>("[data-mw-select-trigger]")?.click();
        return;
      }
      saved = value.open;
      setStatus("workbench.automation.saved");
      saveLabel("workbench.automation.open-document");
    });
  }
  select.onchange = () => {
    if (select.value) void saveReport(select.value);
  };
  save.onclick = () => {
    if (saved) {
      location.href =
        prefix(entry!.project) +
        "/?" +
        new URLSearchParams({
          openPlugin: saved.surface,
          openItem: saved.id,
          openTitle: saved.title || globalThis.t.text("workbench.automation.title"),
        });
      return;
    }
    void saveReport();
  };
  function open(project: string, trigger: HTMLElement) {
    if (!project || project === "personal" || dialog.open) return;
    entry = { project, trigger };
    dialog.showModal();
    void load();
  }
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
  return open;
}

const dialogs = new WeakMap<HTMLDialogElement, OpenAutomation>();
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
