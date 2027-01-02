import { format, t as uiText, renderButton, renderInput, renderObjectRow, renderSettingRow, renderSettingsSection } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shortCallId } from "@molis-ai/molis-work-ui-host";
import type { SettingsRenderPrimitives } from "./settings-renderer.js";
import type { MolisWorkSettingsView, WebPeriodicTask } from "./settings-view.js";

/**
 * One finished call as the settings pages show it. The Host keeps a message only for a command that ran and failed.
 */
export interface CallRowView {
  at: string;
  /** The operation the row is about; for a row of several identical failures, the newest. */
  call_id: string;
  /** In a lookup: the number that was asked for, when the row holds several operations. */
  matched_call_id?: string;
  capability_id: string;
  /** `unknown` when the call ran against no definition this project can see; its title is then only the id it asked for. */
  operation: "command" | "query" | "unknown";
  title: string;
  provider_title: string;
  actor_id: string;
  audience: string;
  project_id: string | null;
  ok: boolean;
  code?: string;
  message?: string;
  /** Turned away before it ran, so nothing was done. */
  refused?: true;
  count?: number;
  last_at?: string;
}

type CallText = Pick<SettingsRenderPrimitives, "readText" | "escapeHtml">;

const CALLER: Record<string, string> = { user: "workbench.call-row.label", agent: "workbench.call-row.built-agent", workflow: "workbench.call-row.workflows", mcp: "workbench.call-row.mcp-client", plugin: "workbench.call-row.plugin" };

/** Who asked. A call the Host made for itself carries its own name and the user audience; it is not the person's. */
function callerLabel(row: Pick<CallRowView, "actor_id" | "audience">, _L: CallText["readText"]): string {
  return row.audience === "user" && row.actor_id === "local-host" ? "Molis Work" : (CALLER[row.audience] ? uiText.text(CALLER[row.audience]) : row.audience);
}

/**
 * The 诊断编号 of an operation as a button that copies the whole number. `data-molis-call-id` is the hook of the shared request helper's copy
 * handler. Every page has the helper: a page opened on its own embeds it, and the Workbench's program starts with it, which is what works when
 * the page is mounted in the Workbench's settings (the scripts of a mounted page do not run there). No second hook, so one click copies once.
 */
function renderCallIdButton(id: string, { escapeHtml: e }: CallText): string {
  const short = shortCallId(id);
  return `<button type="button" class="mw-btn mw-btn--link mw-btn--sm" data-molis-call-id="${e(id)}" aria-label="${uiText("workbench.call-row.copy-diagnostic-id-id", { id: short })}">${uiText("workbench.call-row.diagnostic-id-id", { id: short })}</button>`;
}

/** One call: what was called, for whom, how it ended and its 诊断编号; `where` adds the project it was made in and the way to its call history. */
export function renderCallRow(row: CallRowView, p: CallText, where?: { label: string; href?: string }, projectId?: string): string {
  const { readText, escapeHtml: e } = p;
  const id = row.matched_call_id ?? row.call_id;
  const lookup = new URLSearchParams({ call: shortCallId(id) });
  if (projectId) lookup.set("project", projectId);
  const link = where ? "" : renderButton({ label: uiText.text("workbench.call-row.view-in-diagnostics"),
    href: "/settings/diagnostics?" + lookup, variant: "link" });
  const at = row.last_at ?? row.at;
  const localTime = (value: string) => Number.isNaN(Date.parse(value)) ? value : format.date(value, "datetime-with-seconds");
  const title = row.operation === "unknown" ? uiText.text("workbench.call-row.unknown-operation") : row.title;
  const source = row.provider_title ? e(row.provider_title) + " · " : "";
  const actor = row.audience === "mcp" || row.audience === "plugin" ? ` · ${e(row.actor_id)}` : "";
  return `<article data-call-row><header><strong>${e(title)}</strong><span${row.ok ? "" : ' class="is-unavailable"'}>${uiText(row.refused ? "workbench.call-row.not-run" : row.ok ? "workbench.call-row.succeeded" : "workbench.call-row.failed")}</span></header>`
    + `<p>${source}${e(callerLabel(row, readText))} · <time datetime="${e(at)}">${e(localTime(at))}</time></p>`
    + (row.count && row.count > 1 ? `<p>${uiText("workbench.call-row.same-result-count-count-row-first", { count: row.count, at: localTime(row.at) })}</p>` : "")
    + (!row.ok && !row.refused && row.message ? `<p>${uiText("workbench.call-row.reason-failure", { message: row.message })}</p>` : "")
    + `<p>${renderCallIdButton(id, p)} ${link}</p>`
    + (where ? `<p>${e(where.label)}${where.href ? ` · <a href="${e(where.href)}">${uiText("workbench.call-row.view-call-history")}</a>` : ""}</p>` : "")
    + `<details class="capability-contract"><summary>${uiText("workbench.call-row.technical-details")}</summary><p><code>${e(row.capability_id)}</code>${actor}</p>`
    + (!row.ok && row.code ? `<p>${uiText("workbench.call-row.error-code", { code: row.code })}</p>` : "") + "</details></article>";
}

/**
 * Settings › 诊断 › “助理与执行服务”: the execution runtime's own account of its assembly, and the Assistant's latest
 * rounds with the exact identities and versions they ran with. For developers; the conversation never shows these.
 */
export function renderAgentDiagnostics({ }: { readText(text: string): string }): string {
  // One row of the installation card; it opens in place like every other object row.
  return renderObjectRow({ name: uiText.text("workbench.settings-agent-diagnostics.assistant-execution-service"),
    hint: uiText.text("workbench.settings-agent-diagnostics.what-execution-service-actually-assembled-which-local-capabiliti"),
    attrs: { id: "agent-diagnostics", "data-agent-diagnostics": true },
    body: `<div data-agent-diagnostics-body><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-agent-diagnostics.loading")}</p></div>` });
}

/** Settings › 诊断 › “提示词与角色登记”: what each source registered, what did not take effect and why. For developers. */
export function renderPromptRegistryDiagnostics(): string {
  return renderObjectRow({ name: uiText.text("workbench.settings-call-diagnostics.prompt-character-registry"),
    hint: uiText.text("workbench.settings-call-diagnostics.see-what-each-source-registered-what-not-effect"),
    attrs: { id: "prompt-registry", "data-prompt-diagnostics": true },
    body: `<div data-prompt-diagnostics-body><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-agent-diagnostics.loading")}</p></div>` });
}

type DiagnosticsPrimitives = Pick<SettingsRenderPrimitives, "readText" | "escapeHtml" | "icon">;

/** Where a row's project is, and the way to the call history of that project; a project deleted since has none to open. */
function callPlace(row: CallRowView, view: MolisWorkSettingsView): { label: string; href?: string } {
  if (row.project_id === null) return { label: uiText.text("workbench.settings-call-diagnostics.not-any-project"), href: "/settings/history" };
  const project = view.projects.find(item => item.project_id === row.project_id);
  return project ? { label: project.display_name, href: `/settings/history?project=${encodeURIComponent(project.project_id)}` } : { label: uiText.text("workbench.settings-call-diagnostics.project-that-no-longer-exists") };
}

/** Look a call up by its 诊断编号, as the error that showed it gave it; or, with none asked for, the newest calls that failed or were turned away. A view the Host gave no call rows has no such section. */
function renderCallLookup(view: MolisWorkSettingsView, p: DiagnosticsPrimitives): string {
  const { escapeHtml: e } = p;
  const query = view.call_query;
  if (!query) return "";
  const context = view.context_project ?? null;
  const rows = (list: readonly CallRowView[], lead = "") => `<div class="capability-history">${lead}${list.map(row => renderCallRow(row, p, callPlace(row, view))).join("")}</div>`;
  const note = (title: string, detail: string) => `<div class="settings-empty" role="status"><strong>${title}</strong><span>${detail}</span></div>`;
  let result: string;
  if (query.text === "") {
    const recent = view.recent_calls ?? [];
    result = `<h3 class="mw-settings-subhead">${uiText("workbench.settings-call-diagnostics.recent-calls-that-failed-did-not-run")}</h3>${recent.length ? rows(recent)
      : note(uiText.text("workbench.settings-call-diagnostics.no-recent-calls-failed-did-not-run"), uiText.text("workbench.settings-call-diagnostics.calls-that-failed-calls-that-were-turned-away"))}`;
  } else if (query.matches === undefined) {
    result = note(uiText.text("workbench.settings-call-diagnostics.diagnostic-id-needs-least-count-count", { count: query.min_length }), uiText.text("workbench.settings-call-diagnostics.enter-few-more-so-operation-can-be-found"));
  } else if (query.matches.length === 0) {
    result = note(uiText.text("workbench.settings-call-diagnostics.no-diagnostic-id-starts-id", { id: e(query.text) }), uiText.text("workbench.settings-call-diagnostics.call-history-keeps-only-recent-calls-tidies-older"));
  } else {
    result = rows(query.matches, `<p role="status">${uiText("workbench.settings-call-diagnostics.count-count-found", { count: query.matches.length })}</p>`);
  }
  return renderSettingsSection({ title: uiText.text("workbench.settings-call-diagnostics.find-diagnostic-id"), id: "call-lookup-title", className: "settings-section", attrs: { "data-call-lookup-section": true }, body: result,
    lead: `<form class="mw-list-toolbar" data-call-lookup action="/settings/diagnostics" method="get"><div class="mw-list-toolbar__main">${context ? `<input type="hidden" name="project" value="${e(context.project_id)}">` : ""}
        <span class="mw-list-toolbar__search">${renderInput({ type: "search", name: "call", value: query.text,
          placeholder: uiText.text("workbench.settings-call-diagnostics.e-g-a1b2c3d4"),
          attrs: { autocomplete: "off", spellcheck: "false", "aria-label": uiText.text("workbench.settings-call-diagnostics.diagnostic-id") },
        })}</span>
        <span class="mw-list-toolbar__end">${query.text ? renderButton({
          href: "/settings/diagnostics" + (context ? "?project=" + encodeURIComponent(context.project_id) : ""),
          label: uiText.text("workbench.settings-call-diagnostics.clear"), variant: "link",
        }) : ""}${renderButton({ label: uiText.text("workbench.settings-call-diagnostics.find"), variant: "secondary", type: "submit" })}</span>
      </div></form>` });
}

/** What the server does on a timer: how often, when it last finished, and the error of a run that failed. */
function renderPeriodicTasks(tasks: readonly WebPeriodicTask[] | undefined, p: DiagnosticsPrimitives): string {
  if (!tasks?.length) return "";
  const { escapeHtml } = p;
  const every = (ms: number) => ms === 3_600_000 ? uiText.text("workbench.settings-call-diagnostics.hourly") : ms % 3_600_000 === 0 ? uiText.text("workbench.settings-call-diagnostics.every-count-count", { count: ms / 3_600_000 })
    : ms === 60_000 ? uiText.text("workbench.settings-call-diagnostics.every-minute") : ms % 60_000 === 0 ? uiText.text("workbench.settings-call-diagnostics.every-count-count-2", { count: ms / 60_000 }) : uiText.text("workbench.settings-call-diagnostics.every-count-count-3", { count: Math.round(ms / 1000) });
  const rows = tasks.map(task => {
    const last = task.running ? uiText.text("workbench.settings-call-diagnostics.running-now") : task.last_finished_at ? uiText.text("workbench.settings-call-diagnostics.last-time", { time: format.date(new Date(task.last_finished_at).toISOString(), "time") }) : uiText.text("workbench.settings-call-diagnostics.not-run-yet");
    const state = task.last_error ? { tone: "danger", label: uiText.text("workbench.settings-call-diagnostics.last-run-failed") } : task.runs ? { tone: "success", label: uiText.text("workbench.settings-call-diagnostics.ok") } : { tone: "neutral", label: uiText.text("workbench.settings-call-diagnostics.waiting") };
    return renderSettingRow({ name: task.title, hint: [every(task.interval_ms), last, task.last_error].filter(Boolean).join(" · "),
      control: `<span class="settings-state settings-state--${state.tone}">${escapeHtml(state.label)}</span>` });
  }).join("");
  return renderSettingsSection({ title: uiText.text("workbench.settings-call-diagnostics.background-job"), id: "periodic-tasks-title", className: "settings-section", attrs: { "data-periodic-tasks": true }, body: rows });
}

function renderWebService(service: MolisWorkSettingsView["web_service"], { escapeHtml, icon }: DiagnosticsPrimitives): string {
  if (!service) return "";
  const serviceTone = service.state === "running" ? "success" : service.state === "stopped" || service.state === "absent" || service.state === "unhealthy" ? "warning" : "danger";
  const serviceLabel = service.state === "running" ? uiText.text("workbench.settings-call-diagnostics.running") : service.state === "stopped" ? uiText.text("workbench.settings-call-diagnostics.installed-not-running") : service.state === "unhealthy" ? uiText.text("workbench.settings-call-diagnostics.process-up-page-not-healthy") : service.state === "absent" ? uiText.text("workbench.settings-call-diagnostics.not-enabled") : service.state === "unsupported" ? uiText.text("workbench.settings-call-diagnostics.not-supported-system") : service.state === "conflict" ? uiText.text("workbench.settings-call-diagnostics.config-conflict") : uiText.text("workbench.settings-call-diagnostics.needs-repair");
  const serviceActions = service.state === "running"
    ? [["restart", uiText.text("workbench.settings-call-diagnostics.restart")], ["stop", uiText.text("workbench.settings-call-diagnostics.stop")], ["remove", uiText.text("workbench.settings-call-diagnostics.remove")]]
    : service.state === "stopped"
      ? [["start", uiText.text("workbench.settings-call-diagnostics.start")], ["remove", uiText.text("workbench.settings-call-diagnostics.remove")]]
      : service.state === "unhealthy"
        ? [["restart", uiText.text("workbench.settings-call-diagnostics.restart-check")], ["remove", uiText.text("workbench.settings-call-diagnostics.remove")]]
      : service.state === "absent"
        ? [["install", uiText.text("workbench.settings-call-diagnostics.enable-persistent-service")]]
        : service.state === "needs_repair"
          ? [["install", uiText.text("workbench.settings-call-diagnostics.repair-persistent-service")]]
        : [];
  const serviceButtons = serviceActions.map(([action, label]) => `<button class="mw-btn mw-btn--secondary" type="button" data-web-service-action="${action}">${label}</button>`).join("");
  const serviceMessage = service.message ? escapeHtml(service.message) : "";
  return renderSettingsSection({ title: uiText.text("workbench.settings-call-diagnostics.persistent-web-service"), id: "web-service-title", className: "settings-section settings-project-maintenance", body: `
      <section class="project-manager-danger" aria-labelledby="web-service-state">
        <h3 id="web-service-state"><span class="settings-state settings-state--${serviceTone}">${serviceLabel}</span></h3>
        ${serviceMessage ? `<p>${serviceMessage}</p>` : ""}
        ${serviceButtons ? `<div class="project-manager-danger-actions">${serviceButtons}</div>` : ""}
        <p class="settings-form-error" data-web-service-error role="alert" hidden></p>
      </section>
      <details class="settings-data-disclosure"><summary><span class="setting-copy"><strong>${uiText("workbench.settings-call-diagnostics.service-configuration-logs")}</strong><span>${uiText("workbench.settings-call-diagnostics.view-provider-command-config-log-paths")}</span></span>${icon("chevron-down")}</summary><dl class="settings-data-list"><div><dt>${uiText("workbench.settings-call-diagnostics.mode")}</dt><dd>${service.provider === "macos-launchagent" ? uiText("workbench.settings-call-diagnostics.mac-os-user-launch-agent") : uiText("workbench.settings-call-diagnostics.not-provided-yet")}</dd></div><div><dt>${uiText("workbench.settings-call-diagnostics.command")}</dt><dd>${escapeHtml(service.command.join(" "))}</dd></div><div><dt>${uiText("workbench.settings-call-diagnostics.config")}</dt><dd>${escapeHtml(service.plist_path)}</dd></div><div><dt>${uiText("workbench.settings-call-diagnostics.logs")}</dt><dd>${escapeHtml(service.stdout_log)}<br>${escapeHtml(service.stderr_log)}</dd></div></dl></details>` });
}

/** The diagnostics page: how to find a call by its 诊断编号, then the installation, the registries, the launchers and the resident service. */
export function renderDiagnosticsSettings(view: MolisWorkSettingsView, p: DiagnosticsPrimitives): string {
  const { readText, escapeHtml, icon } = p;
  const diagnostics = view.diagnostics;
  const installation = diagnostics.installation_state === "ready"
    ? { label: uiText.text("workbench.settings-call-diagnostics.install-complete"), tone: "success" }
    : diagnostics.installation_state === "missing"
      ? { label: uiText.text("workbench.settings-call-diagnostics.install-missing"), tone: "warning" }
      : { label: uiText.text("workbench.settings-call-diagnostics.install-manifest-invalid"), tone: "danger" };
  const launchers = diagnostics.launchers.map((launcher) => renderSettingRow({ name: launcher.name, hint: launcher.path,
    control: `<span class="settings-state settings-state--${launcher.state === "ready" ? "success" : "danger"}">${launcher.state === "ready" ? uiText("workbench.settings-call-diagnostics.available") : uiText("workbench.settings-call-diagnostics.missing")}</span>` })).join("");
  return `<section class="settings-document" aria-labelledby="settings-title">
    <header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title">${uiText("workbench.settings-call-diagnostics.diagnostics")}</h1></div><p>${uiText("workbench.settings-call-diagnostics.only-reads-molis-work-s-own-installation-state")}</p></header>
    ${renderCallLookup(view, p)}
    ${renderSettingsSection({ className: "settings-section", attrs: { "aria-label": uiText.text("workbench.settings-sections.call-history") }, body: renderSettingRow({
      name: uiText.text("workbench.settings-sections.call-history"), hint: uiText.text("workbench.capabilities.recent-operations-saved-judgments-only-who-called-what"),
      control: `<a class="mw-btn mw-btn--secondary" href="/settings/history" data-call-history-link>${uiText("workbench.settings-call-diagnostics.open-call-history")}</a>` }) })}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-call-diagnostics.molis-work-install"), id: "install-title", className: "settings-section", body: `
      ${renderSettingRow({ name: uiText.text("workbench.settings-call-diagnostics.install-state"),
        // An installation that is not whole says how to mend it here: 执行工具's 查看诊断 leads to this row.
        hint: diagnostics.installation_state === "ready" ? uiText.text("workbench.settings-call-diagnostics.only-checks-local-install-manifest-does-not-scan") : uiText.text("workbench.settings-call-diagnostics.install-repair"),
        attrs: { "data-install-state": diagnostics.installation_state },
        control: `<span class="settings-state settings-state--${installation.tone}">${escapeHtml(installation.label)}</span>` })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-call-diagnostics.version"), hint: uiText.text("workbench.settings-call-diagnostics.installed-product-version"),
        control: `<span class="setting-number">${escapeHtml(diagnostics.version ?? uiText.text("workbench.settings-call-diagnostics.unrecognized"))}</span>` })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-call-diagnostics.projects"), hint: uiText.text("workbench.settings-call-diagnostics.how-many-projects-exist-device"),
        control: `<span class="setting-number">${diagnostics.project_count}</span>` })}
      <details class="settings-data-disclosure"><summary><span class="setting-copy"><strong>${uiText("workbench.settings-call-diagnostics.local-paths")}</strong><span>${uiText("workbench.settings-call-diagnostics.view-install-release-directories")}</span></span>${icon("chevron-down")}</summary><dl class="settings-data-list"><div><dt>${uiText("workbench.settings-call-diagnostics.home-directory")}</dt><dd>${escapeHtml(diagnostics.home_directory)}</dd></div><div><dt>${uiText("workbench.settings-call-diagnostics.release-directory")}</dt><dd>${escapeHtml(diagnostics.release_directory ?? uiText.text("workbench.settings-call-diagnostics.not-found"))}</dd></div></dl></details>
      ${renderPromptRegistryDiagnostics()}
      ${renderAgentDiagnostics({ readText })}` })}
    ${renderPeriodicTasks(view.periodic_tasks, p)}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-call-diagnostics.launchers"), id: "launcher-title", className: "settings-section", body: launchers })}
    ${renderWebService(view.web_service, p)}
  </section>`;
}
