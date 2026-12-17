import type { McpTrustDetails } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ConnectionPage } from "./page.js";

export function bindMcpPermissions({ box, api, perform, output }: ConnectionPage) {
  for (const area of box.querySelectorAll<HTMLDetailsElement>("[data-mcp-permissions]")) {
    const find = (selector: string) => area.querySelector<HTMLElement>(selector)!;
    const control = area.querySelector<HTMLInputElement>("[data-mcp-trust]")!;
    const server_id = area.closest<HTMLElement>("[data-connection-scope]")!.dataset.connectionScope!;
    const panel = find(".mcp-permissions"), confirm = find("[data-mcp-confirm]"), result = find("[data-mcp-result]");
    const cancel = find("[data-mcp-cancel]"), enable = find("[data-mcp-enable]") as HTMLButtonElement;
    const list = (names: string[]) => names.length ? globalThis.format.list.text(names) : globalThis.t.text("workbench.mcp.none");
    let current: McpTrustDetails;
    function draw(view: McpTrustDetails) {
      current = view;
      panel.hidden = false;
      confirm.hidden = true;
      control.checked = view.enabled;
      find("[data-mcp-state]").textContent = globalThis.t.text(view.enabled ? "workbench.mcp.on" : "workbench.mcp.off");
      find("[data-mcp-reads]").textContent = list(view.reads);
      find("[data-mcp-ask]").textContent = list(view.ask);
      find("[data-mcp-grants]").hidden = !view.remembered.length;
      const saved = find("[data-mcp-saved]");
      saved.textContent = view.remembered.length ? "" : list([]);
      for (const { tool, grants, expired } of view.remembered) {
        const row = document.createElement("div"), button = document.createElement("button");
        button.type = "button";
        button.className = "mw-btn mw-btn--ghost";
        button.textContent = globalThis.t.text("workbench.mcp.revoke");
        const label = expired ? globalThis.t.text("workbench.mcp.expired", { name: tool }) : tool;
        button.setAttribute("aria-label", button.textContent + " " + label);
        button.onclick = () => update(button, { revoke: tool, grants, expired });
        row.append(label, button);
        saved.append(row);
      }
    }
    function update(button: HTMLButtonElement | HTMLInputElement | null, change?: { enabled: boolean } | { revoke: string; grants: string[]; expired?: true }) {
      if (area.hasAttribute("aria-busy")) return;
      area.setAttribute("aria-busy", "true");
      result.hidden = true;
      void perform(button, result, async () => {
        const view = await api<McpTrustDetails>("methods/mcp/trust", { server_id, project_id: area.dataset.project || undefined,
          details: true, ...(change ? { identity: current.identity, ...change } : {}) });
        draw(view);
        if (change && "revoke" in change) output(result, globalThis.t.text("workbench.mcp.revoked", { name: change.revoke }));
        if (change) control.focus({ preventScroll: true });
      }).finally(() => area.removeAttribute("aria-busy"));
    }
    area.ontoggle = () => { if (area.open) { panel.hidden = true; update(null); } };
    control.onchange = () => {
      control.checked = current.enabled;
      if (current.enabled) update(control, { enabled: false });
      else { confirm.hidden = false; cancel.focus(); }
    };
    cancel.onclick = () => { confirm.hidden = true; control.focus(); };
    enable.onclick = () => update(enable, { enabled: true });
  }
}
