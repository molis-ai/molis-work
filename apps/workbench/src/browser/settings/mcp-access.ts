import { findPage, ownPage, type SettingsContainer, type SettingsPage } from "./elements.js";

declare global {
  var molisWorkBindMcpAccess: typeof bind;
}

function bind(scope: SettingsContainer, page: SettingsPage = ownPage) {
  const root = findPage(scope, "[data-mcp-access]");
  if (root) mount(root, page);
}

interface McpAccessCtx {
  root: HTMLElement;
  page: SettingsPage;
  rows: HTMLElement;
  q: HTMLInputElement;
  filter: HTMLSelectElement;
  feedback: HTMLElement;
  refresh: HTMLButtonElement;
  busy: boolean;
  scopeDirty: boolean;
  disabledByBusy: Array<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>;
}

function showMcpMessage(feedback: HTMLElement, text: unknown, failed = false) {
  if (failed && text && typeof text === "object") molisWorkRequest.show(feedback, text);
  else feedback.textContent = text as string;
  feedback.hidden = !text;
  feedback.dataset.tone = failed ? "error" : "success";
  if (feedback.textContent) window.molisAnnounce?.(feedback.textContent, { urgent: failed });
}

function setMcpBusy(ctx: McpAccessCtx, value: boolean) {
  ctx.busy = value;
  ctx.root.setAttribute("aria-busy", String(value));
  if (value) {
    ctx.disabledByBusy = [];
    ctx.root
      .querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>("button,select,input")
      .forEach((node) => {
        if (!node.disabled) {
          node.disabled = true;
          ctx.disabledByBusy.push(node);
        }
      });
  } else {
    for (const node of ctx.disabledByBusy) {
      if (node.isConnected) node.disabled = false;
    }
    ctx.disabledByBusy = [];
  }
}

async function updateAccessRows(ctx: McpAccessCtx) {
  const { root, page, rows, q, filter, refresh } = ctx;
  const query = new URLSearchParams({
    client_id: root.dataset.clientId!,
    project_id: root.dataset.projectId!,
    format: "html",
    q: q.value,
    filter: filter.value,
  });
  const payload = await molisWorkRequest<{ html: string }>("/api/settings/mcp/actions?" + query.toString(), {
    fallback: globalThis.t.text("workbench.mcp-access.could-not-read-access-status"),
  });
  if (!root.isConnected) return;
  if (typeof payload.html !== "string") throw new Error(globalThis.t.text("workbench.mcp-access.could-not-read-access-status"));
  const opened = Array.from(rows.querySelectorAll("details[open]")).map(
    (node) => node.closest<HTMLElement>("[data-grant-row]")!.dataset.grantRow,
  );
  rows.innerHTML = payload.html;
  rows.querySelectorAll<HTMLElement>("[data-grant-row]").forEach((node) => {
    if (opened.includes(node.dataset.grantRow)) node.querySelector("details")!.open = true;
  });
  const url = page.address();
  url.searchParams.set("q", q.value);
  url.searchParams.set("filter", filter.value);
  page.replace(url);
  refresh.hidden = true;
}

async function runAccessSave(
  ctx: McpAccessCtx,
  body: Record<string, unknown>,
  enabled: boolean,
  onSaved: () => void,
) {
  if (ctx.busy || ctx.scopeDirty) return;
  setMcpBusy(ctx, true);
  showMcpMessage(ctx.feedback, globalThis.t.text("workbench.mcp-access.saving"));
  try {
    await molisWorkRequest("/api/settings/mcp/actions", {
      body,
      fallback: globalThis.t.text("workbench.mcp-access.could-not-save-access"),
    });
    window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
    if (!ctx.root.isConnected) return;
    onSaved();
    await updateAccessRows(ctx);
    showMcpMessage(
      ctx.feedback,
      globalThis.t.text(enabled ? "workbench.mcp-access.access-saved" : "workbench.mcp-access.access-revoked"),
    );
  } catch (error) {
    showMcpMessage(ctx.feedback, error, true);
    ctx.refresh.hidden = false;
  } finally {
    setMcpBusy(ctx, false);
  }
}

function mount(root: HTMLElement, page: SettingsPage) {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const client = root.querySelector<HTMLSelectElement>("[data-mcp-client]")!;
  const custom = root.querySelector<HTMLElement>("[data-mcp-custom]")!;
  const project = root.querySelector<HTMLSelectElement>("[name=project]")!;
  const result = root.querySelector<HTMLElement>("[data-mcp-access-result]")!;
  const pendingScope = root.querySelector<HTMLElement>("[data-mcp-scope-pending]")!;
  const rows = root.querySelector<HTMLElement>("[data-mcp-access-rows]");
  let ctx: McpAccessCtx | null = null;
  const syncScope = () => {
    const selectedClient = client.value === "custom" ? custom.querySelector("input")!.value.trim() : client.value;
    const dirty = selectedClient !== root.dataset.clientId || project.value !== root.dataset.projectId;
    if (ctx) ctx.scopeDirty = dirty;
    if (pendingScope) pendingScope.hidden = !dirty;
    if (result) result.hidden = dirty;
  };
  const syncCustom = () => {
    custom.hidden = client.value !== "custom";
    custom.querySelector("input")!.required = !custom.hidden;
  };
  client?.addEventListener("change", () => {
    syncCustom();
    syncScope();
  });
  project.addEventListener("change", syncScope);
  custom.querySelector("input")!.addEventListener("input", syncScope);
  if (client) syncCustom();
  if (!rows) return;
  const form = root.querySelector<HTMLFormElement>("[data-mcp-access-search]")!;
  const { q, filter } = form.elements as HTMLFormControlsCollection & { q: HTMLInputElement; filter: HTMLSelectElement };
  ctx = {
    root,
    page,
    rows,
    q,
    filter,
    feedback: root.querySelector<HTMLElement>("[data-mcp-access-feedback]")!,
    refresh: root.querySelector<HTMLButtonElement>("[data-mcp-access-refresh]")!,
    busy: false,
    scopeDirty: false,
    disabledByBusy: [],
  };
  const active = ctx;
  const reload = async () => {
    if (active.busy || active.scopeDirty) return;
    setMcpBusy(active, true);
    showMcpMessage(active.feedback, "");
    try {
      await updateAccessRows(active);
    } catch (error) {
      showMcpMessage(active.feedback, error, true);
      active.refresh.hidden = false;
    } finally {
      setMcpBusy(active, false);
    }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void reload();
  });
  active.refresh.addEventListener("click", reload);
  root.addEventListener("click", async (event) => {
    const toggle = (event.target as Element).closest<HTMLButtonElement>("[data-mcp-client-switch]");
    if (toggle) {
      const on = toggle.dataset.mcpClientSwitch === "on";
      await runAccessSave(
        active,
        { client_id: root.dataset.clientId, project_id: root.dataset.projectId, client_switch: on },
        on,
        () => {
          toggle.dataset.mcpClientSwitch = on ? "off" : "on";
          toggle.setAttribute("aria-pressed", String(on));
          toggle.textContent = globalThis.t.text(on ? "workbench.mcp-access.turn-off" : "workbench.mcp-access.turn-on");
          toggle.closest("[data-mcp-client-switch-row]")?.setAttribute("data-mw-state", on ? "ready" : "disabled");
        },
      );
      if (root.isConnected) toggle.focus();
      return;
    }
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-mcp-grant]");
    if (!button) return;
    const [capability_id, provider_id] = JSON.parse(button.dataset.mcpGrant!) as [string, string];
    const enabled = button.dataset.grantEnabled === "true";
    const rowKey = button.dataset.mcpGrant;
    await runAccessSave(
      active,
      { client_id: root.dataset.clientId, project_id: root.dataset.projectId || null, capability_id, provider_id, enabled },
      enabled,
      () => {},
    );
    if (!root.isConnected) return;
    const row = Array.from(rows.querySelectorAll<HTMLElement>("[data-grant-row]")).find(
      (node) => node.dataset.grantRow === rowKey,
    );
    row?.querySelector<HTMLElement>("button,summary")?.focus();
  });
}

globalThis.molisWorkBindMcpAccess = bind;
bind(document);
