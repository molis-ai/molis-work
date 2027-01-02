import type { AgentMcpServerView as McpServer } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiPluginClientHost, UiRequestScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { el, showFailure } from "../dom.js";
import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";

const uiText = globalThis.t;
const mcpPart = requiredQuery(selector => "mcp settings: " + selector);

type Control = "connect" | "disconnect" | "cancel" | "remove";
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export type CodingSettingsHost = Pick<UiPluginClientHost, "onRefresh" | "invalidate" | "pluginRoute" | "scope" | "confirm"> & {
  readonly root: Element;
};

/** What the section holds while the settings frame is open. */
interface Mcp {
  readonly host: CodingSettingsHost;
  readonly root: HTMLElement;
  readonly form: HTMLFormElement;
  readonly q: <Found extends HTMLElement = HTMLElement>(selector: string) => Found;
  readonly field: <Kind extends Field = HTMLInputElement>(name: string) => Kind;
  servers: McpServer[];
  workspaces: Workspace[];
  draft: { editing: { id: string; version: number } | null; revision: number };
  readonly pending: Map<string, Control>;
  inFlight?: Promise<void>;
  again?: boolean;
  saved?: string;
  announceRead: boolean;
}

const currentLocale = () => document.documentElement.lang || "";
const isHidden = (state: Mcp) => document.hidden || Boolean(state.root.closest("[hidden]"));

const unreadable = (state: Mcp, error: unknown) => {
  state.announceRead = true;
  const context = [state.saved, uiText.text("coding.mcp-config.unreadable")].filter(Boolean).join(" ");
  showFailure(state.q("[data-mcp-status]"), error, context, { retry: () => void refresh(state) });
};

const status = (state: Mcp, text: string) => {
  state.announceRead = false;
  delete state.saved;
  state.q("[data-mcp-status]").textContent = text;
};
const api = <Answer>(state: Mcp, path: string, body?: unknown) =>
  codingRequest<Answer>(state.host.pluginRoute, path, body, uiText.text("coding.mcp-config.failed"), { scope: state.host.scope, signal: state.host.scope.signal });

const transport = (state: Mcp) => {
  const kind = state.field("transport").value;
  state.q("[data-mcp-stdio]").hidden = kind !== "stdio";
  state.q("[data-mcp-http]").hidden = kind !== "http";
};
function targetForm(state: Mcp, server?: McpServer) {
  state.draft = { editing: server ? { id: server.id, version: server.version } : null, revision: 0 };
  state.q("[data-mcp-form-title]").textContent = server ? uiText.text("coding.mcp-config.edit-title", { name: server.label }) : uiText.text("coding.mcp-config.add");
}
const reset = (state: Mcp) => {
  targetForm(state);
  state.form.reset();
  transport(state);
};

/** Selects a saved wait. One that is not on the list, such as one an Agent set, is shown as it is. */
function chooseWait(select: HTMLSelectElement, ms: number) {
  if (![...select.options].some(option => Number(option.value) === ms)) {
    const option = el("option", uiText.text("coding.settings.mcp.wait-seconds", { count: ms / 1000 }));
    option.value = String(ms);
    select.append(option);
  }
  select.value = String(ms);
}

/** Puts a server in the form to change it. */
function edit(state: Mcp, server: McpServer) {
  const { field } = state;
  targetForm(state, server);
  field("label").value = server.label;
  field<HTMLSelectElement>("transport").value = server.transport;
  field("enabled").checked = server.enabled;
  chooseWait(field<HTMLSelectElement>("connect_timeout_ms"), server.connect_timeout_ms);
  chooseWait(field<HTMLSelectElement>("idle_timeout_ms"), server.idle_timeout_ms);
  field("executable").value = server.executable || "";
  field("argv").value = JSON.stringify(server.argv || []);
  field("endpoint").value = server.endpoint || "";
  field<HTMLSelectElement>("auth").value = server.auth_connection_id ? "connection" : server.credential === "present" ? "keep-existing" : "none";
  field<HTMLSelectElement>("auth_connection_id").value = server.auth_connection_id || "";
  field<HTMLSelectElement>("workspace").value = state.workspaces.find(item => item.canonical_path === server.directory?.canonical_path)?.workspace_id || "";
  transport(state);
  field("label").focus();
}

/** One line under a server: the tools it offers, or the resources it exposes. */
function listOf(items: readonly string[]) {
  const list = el("ul");
  for (const text of items) list.append(el("li", text));
  return list;
}

/** The buttons a server in its state is offered. */
function serverActions(state: Mcp, server: McpServer, busy: string | undefined) {
  const actions = el("div", "", "mw-form__actions");
  const add = (label: string, action: () => unknown) => {
    const button = el("button", label, "mw-btn mw-btn--secondary");
    button.type = "button";
    button.setAttribute("aria-label", uiText.text("coding.mcp-config.action-label", { action: label, name: server.label }));
    button.addEventListener("click", () => void action(), { signal: state.host.scope.signal });
    actions.append(button);
  };
  if (!busy) {
    add(uiText.text("coding.mcp-config.edit"), () => edit(state, server));
    if (server.enabled && server.health !== "connected") add(uiText.text("coding.mcp-config.connect"), () => control(state, server, "connect"));
    if (server.health === "connected") add(uiText.text("coding.mcp-config.disconnect"), () => control(state, server, "disconnect"));
    add(uiText.text("coding.mcp-config.remove"), () => control(state, server, "remove"));
  } else if (busy === "connect") {
    add(uiText.text("coding.mcp-config.cancel"), () => control(state, server, "cancel"));
  }
  return actions;
}

/** What a server is doing, in words. */
function busyWords(busy: string | undefined) {
  if (!busy) return "";
  const names: Readonly<Record<string, string>> = { connect: uiText.text("coding.mcp-config.connect"), disconnect: uiText.text("coding.mcp-config.disconnect"), remove: uiText.text("coding.mcp-config.remove"), cancel: uiText.text("coding.mcp-config.cancel"), save: uiText.text("coding.mcp-config.save") };
  return uiText.text("coding.mcp-config.busy", { action: names[busy] || busy });
}

function serverRow(state: Mcp, server: McpServer, opened: ReadonlySet<string | undefined>) {
  const row = el("details");
  row.dataset.server = server.id;
  row.open = opened.has(server.id);
  const health: Readonly<Record<string, string>> = { connected: uiText.text("coding.mcp-config.health.connected"), disconnected: uiText.text("coding.mcp-config.health.disconnected"), unavailable: uiText.text("coding.mcp-config.health.unavailable"), "not-reattached": uiText.text("coding.mcp-config.health.not-reattached") };
  row.append(el("summary", server.label + " · " + (server.enabled ? health[server.health] || server.health : uiText.text("coding.mcp-config.disabled"))));
  row.append(el("p", server.transport === "stdio" ? server.executable + " " + JSON.stringify(server.argv) : server.endpoint));
  const error = el("p", server.error || "");
  error.setAttribute("role", "status");
  row.append(error, listOf(server.tools.map(tool => uiText.text("common.punctuation.label-value", { label: tool.tool, value: tool.description }))), listOf((server.resources || []).map(uri => uiText.text("coding.mcp-config.resource", { uri }))));
  const busy = state.pending.get(server.id) || server.busy;
  row.append(serverActions(state, server, busy), el("p", busyWords(busy)));
  return row;
}

/** Draws the servers, unless nothing they show changed. */
function render(state: Mcp) {
  const list = state.q("[data-mcp-servers]"), key = JSON.stringify([currentLocale(), state.servers, [...state.pending]]);
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  const opened = new Set([...list.querySelectorAll<HTMLElement>("details[open]")].map(item => item.dataset.server));
  list.replaceChildren();
  for (const server of state.servers) list.append(serverRow(state, server, opened));
  if (!state.servers.length) list.textContent = uiText.text("coding.mcp-config.none");
}

type Listing = { mcp?: McpServer[]; workspaces: Workspace[] };

function showList(state: Mcp, result: Listing) {
  state.servers = result.mcp || [];
  state.workspaces = result.workspaces;
  const select = state.field<HTMLSelectElement>("workspace"), key = JSON.stringify(state.workspaces), previous = select.value;
  if (select.dataset.options !== key) {
    select.replaceChildren(...state.workspaces.map(item => {
      const option = el("option", item.canonical_path);
      option.value = item.workspace_id;
      return option;
    }));
    select.dataset.options = key;
    if (state.workspaces.some(item => item.workspace_id === previous)) select.value = previous;
  }
  render(state);
}

/** A refresh requested during a read needs a newer answer, in particular just after a save. */
function refresh(state: Mcp): Promise<void> {
  if (state.inFlight) {
    state.again = true;
    return state.inFlight;
  }
  const read = async () => {
    try {
      do {
        state.again = false;
        try {
          const result = await api<Listing>(state, "/state");
          if (!state.host.scope.alive) return;
          if (state.again) continue;
          showList(state, result);
          if (state.announceRead) status(state, state.saved ?? uiText.text("coding.mcp-config.read"));
          delete state.saved;
        } catch (error) {
          if (!state.again && state.host.scope.alive) unreadable(state, error);
        }
      } while (state.again && state.host.scope.alive);
    } finally {
      delete state.inFlight;
    }
  };
  state.inFlight = read();
  return state.inFlight;
}

/** Asks the Host to connect, disconnect, cancel or remove a server. */
async function control(state: Mcp, server: McpServer, action: Control) {
  if (state.pending.has(server.id) && action !== "cancel") return;
  if (action === "remove") {
    // 3C #30: deleting an MCP server always requires explicit confirmation, regardless of secrets or active sessions.
    const confirmed = await state.host.confirm({
      title: uiText.text("coding.mcp-config.remove-confirm-title", { name: server.label }),
      body: uiText.text("coding.mcp-config.remove-confirm-body"),
      confirmLabel: uiText.text("coding.mcp-config.remove"),
      cancelLabel: uiText.text("coding.common.cancel"),
      tone: "danger",
    });
    if (!confirmed || !state.root.isConnected || state.host.scope.signal.aborted || state.pending.has(server.id)) return;
  }
  if (action !== "cancel") state.pending.set(server.id, action);
  render(state);
  const doing = { connect: uiText.text("coding.mcp-config.doing.connect"), disconnect: uiText.text("coding.mcp-config.doing.disconnect"), cancel: uiText.text("coding.mcp-config.doing.cancel"), remove: uiText.text("coding.mcp-config.doing.remove") };
  status(state, doing[action]);
  try {
    await api(state, "/mcp/" + encodeURIComponent(server.id) + "/control", { action });
    if (!state.host.scope.alive) return;
    state.host.invalidate?.();
    status(state, action === "connect" ? uiText.text("coding.mcp-config.connected") : action === "remove" ? uiText.text("coding.mcp-config.removed") : uiText.text("coding.mcp-config.confirmed"));
  } catch (error) {
    if (!state.host.scope.alive) return;
    showFailure(state.q("[data-mcp-status]"), error);
  } finally {
    if (action !== "cancel") state.pending.delete(server.id);
    if (state.host.scope.alive) {
      await refresh(state);
      if (state.host.scope.alive) render(state);
    }
  }
}

/** What the form holds, as the Host's save route takes it. */
function formBody(state: Mcp) {
  const { field, draft: { editing } } = state, kind = field<HTMLSelectElement>("transport").value;
  const body: Record<string, unknown> = { ...(editing ? { id: editing.id } : {}), expected_version: editing?.version ?? 0, label: field("label").value, transport: kind, enabled: field("enabled").checked,
    connect_timeout_ms: Number(field<HTMLSelectElement>("connect_timeout_ms").value), idle_timeout_ms: Number(field<HTMLSelectElement>("idle_timeout_ms").value) };
  if (kind === "stdio") {
    body.workspace_id = field<HTMLSelectElement>("workspace").value;
    body.executable = field("executable").value;
    try { body.argv = JSON.parse(field("argv").value); } catch { throw new Error(uiText.text("coding.mcp-config.argv-json")); }
  } else {
    const auth = field<HTMLSelectElement>("auth").value;
    body.endpoint = field("endpoint").value;
    body.auth = { kind: auth, ...(auth === "connection" ? { connection_id: field<HTMLSelectElement>("auth_connection_id").value } : {}) };
  }
  return body;
}

async function submit(state: Mcp, event: Event) {
  event.preventDefault();
  const button = state.form.querySelector<HTMLButtonElement>("[type=submit]");
  if (!button || button.disabled) return;
  button.disabled = true;
  delete state.saved;
  const { draft } = state, revision = draft.revision;
  try {
    const { server } = await api<{ server: McpServer }>(state, "/mcp", formBody(state));
    if (!state.host.scope.alive) return;
    state.host.invalidate?.();
    const moved = draft !== state.draft, newer = draft.revision !== revision;
    // Keep typing in the same form after an add: the next Save edits this server. Never rebind a different form.
    if (!moved) {
      if (newer) targetForm(state, server);
      else reset(state);
    }
    const saved = moved ? uiText.text("coding.mcp-config.saved-other", { name: server.label })
      : newer ? uiText.text("coding.mcp-config.saved-newer", { name: server.label }) : uiText.text("coding.mcp-config.saved");
    status(state, saved);
    state.saved = saved;
    await refresh(state);
  } catch (error) {
    if (!state.host.scope.alive) return;
    showFailure(state.q("[data-mcp-status]"), error);
  } finally {
    button.disabled = false;
  }
}

/** Mounts the Coding MCP settings section inside its opaque srcdoc settings frame. */
export function mountCodingSettings(host: CodingSettingsHost, settingsRoot: HTMLElement): void {
  const root = settingsRoot.querySelector<HTMLElement>("[data-coding-mcp-settings]");
  if (!root) return;
  const q = <Found extends HTMLElement = HTMLElement>(selector: string) => mcpPart<Found>(root, selector);
  const form = q<HTMLFormElement>("[data-mcp-config]");
  const field = <Kind extends Field = HTMLInputElement>(name: string) => {
    const found = form.elements.namedItem(name);
    if (!found) throw new Error("mcp settings: " + name);
    return found as Kind;
  };
  const state: Mcp = { host, root, form, q, field, servers: [], workspaces: [], draft: { editing: null, revision: 0 }, pending: new Map(), announceRead: true };
  const listenOptions = { signal: host.scope.signal };
  for (const event of ["input", "change"]) form.addEventListener(event, () => { state.draft.revision++; }, listenOptions);
  form.addEventListener("submit", event => void submit(state, event), listenOptions);
  field<HTMLSelectElement>("auth_connection_id").addEventListener("change", () => {
    const select = field<HTMLSelectElement>("auth_connection_id");
    const option = select.selectedOptions[0];
    const endpoint = option?.dataset.mcpEndpoint;
    if (!endpoint) return;
    field("endpoint").value = endpoint;
    field<HTMLSelectElement>("auth").value = "connection";
    if (!field("label").value.trim() && option.textContent) field("label").value = option.textContent;
  }, listenOptions);
  field("transport").addEventListener("change", () => transport(state), listenOptions);
  q("[data-mcp-reset]").addEventListener("click", () => reset(state), listenOptions);
  const offRefresh = host.onRefresh(() => { if (host.scope.alive) return refresh(state); });
  if (typeof offRefresh === "function") host.scope.own(offRefresh);
  const onVisibilityChanged = () => {
    if (!state.root.isConnected || !host.scope.alive || host.scope.signal.aborted) {
      document.removeEventListener("visibilitychange", onVisibilityChanged);
      return;
    }
    if (!isHidden(state) && !state.inFlight) void refresh(state);
  };
  document.addEventListener("visibilitychange", onVisibilityChanged, listenOptions);
  host.scope.own(() => document.removeEventListener("visibilitychange", onVisibilityChanged));
  transport(state);
  // The first read fills both the server list above the form and its workspace selector.
  void refresh(state).finally(() => { if (host.scope.alive) form.hidden = false; });
}

// Merged from browser/settings/page.ts
/** A directory the project has granted. */
export interface Workspace { readonly workspace_id: string; readonly canonical_path: string }

/** One request to Coding's own routes through the plugin frame's scoped route builder. */
export function codingRequest<Answer>(
  pluginRoute: (path: string) => string,
  path: string,
  body?: unknown,
  fallback?: string,
  options?: { readonly scope?: UiRequestScope; readonly signal?: AbortSignal },
): Promise<Answer> {
  return molisWorkRequest<Answer>(pluginRoute(path), {
    ...(body === undefined ? {} : { body }),
    fallback,
    ...(options?.scope ? { scope: options.scope } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}
