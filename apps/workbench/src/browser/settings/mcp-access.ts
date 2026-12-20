import { findPage, type SettingsContainer } from "./elements.js";
import { ownPage, type SettingsPage } from "./page.js";

declare global {
  var molisWorkBindMcpAccess: typeof bind;
}

function bind(scope: SettingsContainer, page: SettingsPage = ownPage) {
  const root = findPage(scope, "[data-mcp-access]");
  if (root) mount(root, page);
}

function mount(root: HTMLElement, page: SettingsPage) {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const client = root.querySelector<HTMLSelectElement>("[data-mcp-client]")!;
  const custom = root.querySelector<HTMLElement>("[data-mcp-custom]")!;
  const project = root.querySelector<HTMLSelectElement>("[name=project]")!;
  const result = root.querySelector<HTMLElement>("[data-mcp-access-result]")!;
  const pendingScope = root.querySelector<HTMLElement>("[data-mcp-scope-pending]")!;
  let scopeDirty = false;
  const syncScope = () => {
    const selectedClient = client.value === "custom" ? custom.querySelector("input")!.value.trim() : client.value;
    scopeDirty = selectedClient !== root.dataset.clientId || project.value !== root.dataset.projectId;
    if (pendingScope) pendingScope.hidden = !scopeDirty;
    if (result) result.hidden = scopeDirty;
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
  const rows = root.querySelector<HTMLElement>("[data-mcp-access-rows]");
  if (!rows) return;
  const form = root.querySelector<HTMLFormElement>("[data-mcp-access-search]")!;
  const { q, filter } = form.elements as HTMLFormControlsCollection & { q: HTMLInputElement; filter: HTMLSelectElement };
  const feedback = root.querySelector<HTMLElement>("[data-mcp-access-feedback]")!;
  const refresh = root.querySelector<HTMLButtonElement>("[data-mcp-access-refresh]")!;
  let busy = false;
  // Shown in place and read out once through the page's one announcer; the line itself is not a live region.
  const message = (text: unknown, failed = false) => {
    if (failed && text && typeof text === "object") molisWorkRequest.show(feedback, text);
    else feedback.textContent = text as string;
    feedback.hidden = !text;
    feedback.dataset.tone = failed ? "error" : "success";
    if (feedback.textContent) window.molisAnnounce?.(feedback.textContent, { urgent: failed });
  };
  let disabledByBusy: Array<HTMLButtonElement | HTMLSelectElement | HTMLInputElement> = [];
  const setBusy = (value: boolean) => {
    busy = value;
    root.setAttribute("aria-busy", String(value));
    if (value) {
      disabledByBusy = [];
      root.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>("button,select,input").forEach((node) => {
        if (!node.disabled) {
          node.disabled = true;
          disabledByBusy.push(node);
        }
      });
    } else {
      for (const node of disabledByBusy) {
        if (node.isConnected) node.disabled = false;
      }
      disabledByBusy = [];
    }
  };
  const update = async () => {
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
  };
  async function reload() {
    if (busy || scopeDirty) return;
    setBusy(true);
    message("");
    try {
      await update();
    } catch (error) {
      message(error, true);
      refresh.hidden = false;
    } finally {
      setBusy(false);
    }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void reload();
  });
  refresh.addEventListener("click", reload);
  root.addEventListener("click", async (event) => {
    const toggle = (event.target as Element).closest<HTMLButtonElement>("[data-mcp-client-switch]");
    if (toggle && !busy && !scopeDirty) {
      const on = toggle.dataset.mcpClientSwitch === "on";
      setBusy(true);
      message(globalThis.t.text("workbench.mcp-access.saving"));
      try {
        await molisWorkRequest("/api/settings/mcp/actions", {
          body: { client_id: root.dataset.clientId, project_id: root.dataset.projectId, client_switch: on },
          fallback: globalThis.t.text("workbench.mcp-access.could-not-save-access"),
        });
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
        if (!root.isConnected) return;
        toggle.dataset.mcpClientSwitch = on ? "off" : "on";
        toggle.setAttribute("aria-pressed", String(on));
        toggle.textContent = globalThis.t.text(on ? "workbench.mcp-access.turn-off" : "workbench.mcp-access.turn-on");
        toggle.closest("[data-mcp-client-switch-row]")?.setAttribute("data-mw-state", on ? "ready" : "disabled");
        await update();
        message(globalThis.t.text(on ? "workbench.mcp-access.access-saved" : "workbench.mcp-access.access-revoked"));
        toggle.focus();
      } catch (error) {
        message(error, true);
        refresh.hidden = false;
      } finally {
        setBusy(false);
      }
      return;
    }
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-mcp-grant]");
    if (!button || busy || scopeDirty) return;
    const [capability_id, provider_id] = JSON.parse(button.dataset.mcpGrant!) as [string, string];
    const enabled = button.dataset.grantEnabled === "true";
    const rowKey = button.dataset.mcpGrant;
    setBusy(true);
    message(globalThis.t.text("workbench.mcp-access.saving"));
    try {
      await molisWorkRequest("/api/settings/mcp/actions", {
        body: { client_id: root.dataset.clientId, project_id: root.dataset.projectId || null, capability_id, provider_id, enabled },
        fallback: globalThis.t.text("workbench.mcp-access.could-not-save-access"),
      });
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      if (!root.isConnected) return;
      await update();
      message(globalThis.t.text(enabled ? "workbench.mcp-access.access-saved" : "workbench.mcp-access.access-revoked"));
      const row = Array.from(rows.querySelectorAll<HTMLElement>("[data-grant-row]")).find(
        (node) => node.dataset.grantRow === rowKey,
      );
      row?.querySelector<HTMLElement>("button,summary")?.focus();
    } catch (error) {
      message(error, true);
      refresh.hidden = false;
    } finally {
      setBusy(false);
    }
  });
}

globalThis.molisWorkBindMcpAccess = bind;
bind(document);
