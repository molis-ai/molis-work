import type { McpTrustDetails } from "@molis-ai/molis-work-contracts/services/connector-host";
import { bindBox } from "./box.js";
import { bindLines } from "./lines.js";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import type { SettingsPage } from "../elements.js";
import { mount as mountWebSearch } from "../web-search.js";
import { bindAccounts, bindSwitching } from "./accounts.js";
import { bindAuthorization, createConnectionPage, type Connected, type ConnectionPage, type Field, type Notice } from "./page.js";

interface Pending {
  service: string;
  method: string;
  authorizationId: string;
  expires: number;
  replaces?: string;
  id?: string;
  url?: string;
}
interface CliStatus {
  state: string;
  version?: string;
  module_command?: string;
}

function bindDrafts(context: ConnectionPage) {
  const { box, click, unname, detailOf, reveal, byData, expand, remember, recalled, draftKey, template } = context;
  click("[data-connector-add] > summary", (summary) => {
    unname(detailOf(summary) || box);
    summary.parentElement!.querySelectorAll<HTMLElement>("[data-protocol]").forEach((area) => {
      delete area.dataset.connectionId;
      delete area.dataset.replaces;
    });
  });
  click("[data-connector-advanced-open]", (button) => {
    const advanced = detailOf(button)?.querySelector<HTMLDetailsElement>("[data-connector-advanced]")!;
    if (!advanced) return;
    advanced.open = true;
    const first = advanced.querySelector<HTMLElement>("[data-method-choice] > summary") || advanced.querySelector("summary")!;
    reveal(first);
    first?.focus({ preventScroll: true });
  });
  click("[data-connection-replace-open]", (button) => {
    const form = byData("[data-connection-replace]", "connectionReplace", button.dataset.connectionReplaceOpen!);
    if (!form) return;
    expand(form);
    reveal(form);
    form.querySelector("input")?.focus({ preventScroll: true });
  });
  const draftable = (advanced: HTMLElement) =>
    [...advanced.querySelectorAll<Field>("[data-protocol-field], [data-connector-new-name]")].filter(
      (input) => input.type !== "password" && input.type !== "hidden",
    );
  const draftId = (input: Field) =>
    (input.closest<HTMLElement>("[data-method-choice]")?.dataset.methodChoice || "name") + ":" + (input.dataset.protocolField! || "name");
  const bare = (value: string) => {
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol) || !(url.search || url.hash || url.username || url.password)) return value;
      url.search = url.hash = url.username = url.password = "";
      return url.href;
    } catch {
      return value;
    }
  };
  const initial = (input: Field) =>
    "options" in input ? ([...input.options].find((option) => option.defaultSelected)?.value ?? input.options[0]?.value) : input.defaultValue;
  box.querySelectorAll<HTMLDetailsElement>("[data-connector-advanced]").forEach((advanced) => {
    const service = detailOf(advanced)?.dataset.connectorDetail!;
    if (!service) return;
    const key = draftKey(service);
    let pending = (box.dataset.setupId ? null : recalled<Record<string, string>>(key)) ?? {};
    const note = Object.keys(pending).length ? template("draft") : null;
    const save = (event?: Event) => {
      const changed: Record<string, string> = {};
      for (const input of draftable(advanced)) {
        const id = draftId(input);
        // A direct edit, including clearing the field, settles just that part of the old draft.
        if (input === event?.target && Object.hasOwn(pending, id)) {
          delete pending[id];
          if (!Object.keys(pending).length) note?.remove();
        }
        if (input.dataset.prefilled && input.value !== input.dataset.prefilled) delete input.dataset.prefilled;
        const value = pending[id] ?? input.value;
        if (value !== initial(input) && value !== input.dataset.prefilled) changed[id] = bare(value);
      }
      remember(key, Object.keys(changed).length ? changed : null);
    };
    advanced.addEventListener("input", save);
    advanced.addEventListener("change", save);
    if (!note) return;
    note.querySelector<HTMLElement>("[data-draft-resume]")!.addEventListener("click", () => {
      let first: Field | null = null;
      for (const input of draftable(advanced)) {
        const id = draftId(input);
        if (!Object.hasOwn(pending, id)) continue;
        input.value = pending[id];
        expand(input);
        first ||= input;
      }
      pending = {};
      note.remove();
      advanced.open = true;
      first?.focus();
    });
    note.querySelector<HTMLElement>("[data-draft-drop]")!.addEventListener("click", () => {
      pending = {};
      save();
      note.remove();
      advanced.querySelector("summary")?.focus();
    });
    advanced.before(note);
  });
}

function bindMcpPermissions({ box, api, perform, output }: ConnectionPage) {
  for (const area of box.querySelectorAll<HTMLDetailsElement>("[data-mcp-permissions]")) {
    const find = (selector: string) => area.querySelector<HTMLElement>(selector)!;
    const control = area.querySelector<HTMLInputElement>("[data-mcp-trust]")!;
    const server_id = area.closest<HTMLElement>("[data-connection-scope]")!.dataset.connectionScope!;
    const panel = find(".mcp-permissions");
    const confirm = find("[data-mcp-confirm]");
    const result = find("[data-mcp-result]");
    const cancel = find("[data-mcp-cancel]");
    const enable = find("[data-mcp-enable]") as HTMLButtonElement;
    const list = (names: string[]) => (names.length ? globalThis.format.list.text(names) : globalThis.t.text("workbench.mcp.none"));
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
        const row = document.createElement("div");
        const button = document.createElement("button");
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
        const view = await api<McpTrustDetails>("methods/mcp/trust", {
          server_id,
          project_id: area.dataset.project || undefined,
          details: true,
          ...(change ? { identity: current.identity, ...change } : {}),
        });
        draw(view);
        if (change && "revoke" in change) output(result, globalThis.t.text("workbench.mcp.revoked", { name: change.revoke }));
        if (change) control.focus({ preventScroll: true });
      }).finally(() => area.removeAttribute("aria-busy"));
    }
    area.ontoggle = () => { if (area.open) { panel.hidden = true; update(null); } };
    control.onchange = () => {
      control.checked = current.enabled;
      if (current.enabled) update(control, { enabled: false });
      else {
        confirm.hidden = false;
        cancel.focus();
      }
    };
    cancel.onclick = () => {
      confirm.hidden = true;
      control.focus();
    };
    enable.onclick = () => update(enable, { enabled: true });
  }
}

function bindTools(context: ConnectionPage) {
  const { box, protocolAction, connectionAction, api, protocolBody, completed, say, busy, perform, output, resultFor, reload, connectionPath } = context;
  bindMcpPermissions(context);
  const connectCli = async (area: HTMLElement) =>
    completed(
      await api<Connected>("methods/cli/connect", protocolBody(area)),
      area.dataset.protocolService!,
      globalThis.t.text("workbench.connectors-settings.local-account-check-passed-connection-saved"),
    );
  const showCli = (area: HTMLElement, status: CliStatus) => {
    const view = area.querySelector<HTMLElement>("[data-cli-state]");
    if (!view) return;
    view.dataset.cliState = status.state;
    view.querySelector<HTMLElement>("[data-cli-version]")!.textContent = status.version || "";
    if (status.module_command) view.querySelector<HTMLElement>("[data-cli-module-command]")!.textContent = status.module_command;
    area.querySelectorAll<HTMLButtonElement>("[data-cli-login], [data-cli-connect], [data-cli-configure]").forEach((b) => { b.disabled = status.state !== "ready"; });
  };
  protocolAction("[data-cli-detect]", async (area) => {
    const view = area.querySelector<HTMLElement>("[data-cli-state]")!;
    const checks = (on: boolean) => view.querySelectorAll<HTMLButtonElement>("[data-cli-detect]").forEach((button) => busy(button, on));
    const note = view.querySelector<HTMLElement>("[data-cli-note]")!;
    view.dataset.cliBusy = "";
    checks(true);
    note.hidden = true;
    try {
      const status = await api<CliStatus>("methods/cli/check", protocolBody(area));
      showCli(area, status);
      if (status.state === "check_failed") say(globalThis.t.text("workbench.connectors-settings.check-did-not-finish"), true);
      else {
        note.textContent = globalThis.t.text(
          status.state === "ready"
            ? "workbench.connectors-settings.client-ready-can-sign"
            : "workbench.connectors-settings.still-not-found-install-then-recheck",
        );
        note.hidden = false;
      }
    } finally {
      delete view.dataset.cliBusy;
      checks(false);
    }
  });
  protocolAction("[data-cli-connect]", connectCli);
  const watchCli = (area: HTMLElement, id: string) =>
    perform(null, resultFor(area), async () => {
      const controls = (on: boolean) =>
        area.querySelectorAll<HTMLButtonElement>("[data-cli-login], [data-cli-connect], [data-cli-configure], [data-cli-detect]").forEach((button) => busy(button, on));
      controls(true);
      try {
        area.dataset.cliJob = id;
        area.querySelector<HTMLElement>("[data-cli-session]")!.hidden = false;
        output(resultFor(area), globalThis.t.text("workbench.connectors-settings.waiting-client-page-will-update-when-finishes"));
        while (box.isConnected) {
          const result = await api<{ output: string; status: string; operation: string }>("methods/cli/job", { job_id: id });
          area.querySelector<HTMLElement>("[data-cli-output]")!.textContent = result.output;
          if (result.status !== "running") {
            if (result.status === "succeeded")
              await (box.dataset.setupId || result.operation === "configure" ? reload(area.dataset.protocolService!) : connectCli(area));
            else output(resultFor(area), globalThis.t.text("workbench.connectors-settings.client-operation-did-not-finish-check-its-prompt"), true);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      } finally {
        controls(false);
      }
    });
  protocolAction("[data-cli-login], [data-cli-configure]", async (area, button) => {
    const job = await api<{ job_id: string }>("methods/cli/login", { ...protocolBody(area), configure: button.hasAttribute("data-cli-configure") });
    area.querySelectorAll<HTMLInputElement>("input[type=password]").forEach((input) => { input.value = ""; });
    await watchCli(area, job.job_id);
  });
  box.querySelectorAll<HTMLElement>("[data-cli-job]").forEach((area) => watchCli(area, area.dataset.cliJob!));
  protocolAction("[data-cli-input], [data-cli-cancel]", async (area, button) => {
    const input = area.querySelector<HTMLInputElement>('[data-protocol-field="cli_input"]')!;
    await api("methods/cli/job", { job_id: area.dataset.cliJob!, ...(button.hasAttribute("data-cli-cancel") ? { cancel: true } : { input: input.value }) });
    input.value = "";
  });
  connectionAction("[data-mcp-tool-call], [data-mcp-resource-read]", async (scope, button) => {
    const body = button.hasAttribute("data-mcp-tool-call")
      ? {
          action: "call",
          name: scope.querySelector<HTMLInputElement>("[data-mcp-tool-name]")!.value.trim(),
          arguments: JSON.parse(scope.querySelector<HTMLTextAreaElement>("[data-mcp-tool-arguments]")!.value),
        }
      : { action: "read", uri: scope.querySelector<HTMLInputElement>("[data-mcp-resource-uri]")!.value.trim() };
    output(scope.querySelector<HTMLElement>("[data-connection-result]")!, globalThis.t.text("workbench.connectors-settings.done"), false, await api(connectionPath(scope.dataset.connectionScope!) + "/mcp", body));
  });
}

export function mount(box: HTMLElement, page: SettingsPage) {
  if (box.dataset.connectorsBound === "1") return;
  box.dataset.connectorsBound = "1";
  const context = createConnectionPage(box, page, mount);
  const watchConnection = bindAuthorization(context);
  bindAccounts(context);
  const offerReplacement = bindSwitching(context);
  bindDrafts(context);
  bindTools(context);
  const { click, openService, perform, api, output, recheck, recalled, remember, noticeKey, stateKey, reload, panelFor, glue, reveal, expand } = context;
  installAnchoredMenu();
  const bindingChanged = bindLines(context);
  bindBox(context);
  mountWebSearch(box.querySelector<HTMLElement>("[data-web-search-settings]"), (id, service, message) => context.reload(service, { id, message }));
  const slots = box.querySelector<HTMLElement>("[data-plugin-slots]");
  slots?.querySelectorAll<HTMLSelectElement>("[data-plugin-slot-account]").forEach((select) =>
    select.addEventListener("change", () => {
      const row = select.closest<HTMLElement>("[data-plugin-slot]")!;
      const result = row.querySelector<HTMLElement>("[data-plugin-slot-result]")!;
      const choice = select.selectedOptions[0];
      if (select.disabled || !choice || choice.value === select.dataset.saved || choice.disabled) return;
      const account = choice.value || null;
      result.hidden = true;
      void perform(
        select,
        result,
        async () => {
          await api(slots.dataset.pluginSlots!, { ...JSON.parse(row.dataset.pluginSlot!), connection_id: account });
          bindingChanged(select.dataset.saved);
          bindingChanged(account);
          select.dataset.saved = choice.value;
          // Only the original selection can need reconnection. Once replaced or cleared, it cannot be chosen again.
          select.querySelectorAll<HTMLOptionElement>("[data-needs-reconnect]").forEach(option => { option.disabled = true; });
          const connect = row.querySelector<HTMLElement>("[data-connector-open]");
          if (connect) {
            connect.hidden = [...select.options].some(option => option.value && !option.disabled);
            if (!account && connect.dataset.connectLabel) connect.textContent = connect.dataset.connectLabel;
          }
          output(
            result,
            globalThis.t.text(
              account
                ? "workbench.connectors-settings.saved-plugin-s-requests-now-use-account"
                : "tenant" in select.dataset
                  ? "workbench.connectors-settings.removed-plugin-can-no-longer-send-requests-service"
                  : "workbench.connectors-settings.removed-plugin-s-requests-now-carry-no-credentials",
            ),
          );
        },
        () => { select.value = select.dataset.saved || ""; },
      );
    }),
  );
  box.querySelectorAll<HTMLElement>("[data-connection-retry-at]").forEach(recheck);
  const params = page.address().searchParams;
  const id = box.dataset.openConnector || params.get("connector") || "";
  const notice = recalled<Notice & { service: string }>(noticeKey);
  if (id && !notice) openService(id);
  click("[data-setup-cancel]", (button) =>
    perform(button, box.querySelector<HTMLElement>("[data-connector-feedback]")!, async () => {
      await api("authorizations/" + box.dataset.setupId, undefined, "DELETE");
      await reload(id);
    }),
  );
  const panel = notice && panelFor(notice.service);
  if (notice) {
    remember(noticeKey, null);
    const feedback = panel?.querySelector<HTMLElement>("[data-connector-feedback]");
    const offered = panel && notice.replaces && !box.dataset.setupId && offerReplacement(panel, notice.id, notice.replaces);
    if (feedback && (offered || box.dataset.setupId)) {
      openService(notice.service, false);
      output(feedback, box.dataset.setupId ? glue(feedback.textContent, notice.message)
        : glue(notice.message, globalThis.t.text("workbench.connectors-settings.below-can-move-what-used-old-connection-new")));
      if (!offered) requestAnimationFrame(() => { reveal(feedback); feedback.focus?.({ preventScroll: true }); });
    } else {
      // Back on the page: the line says how things stand now, so the result is only announced and the line shown.
      context.leaveService();
      window.molisToast?.(notice.message);
      const line = box.querySelector<HTMLElement>(notice.id ? '[data-connection-line="' + CSS.escape(notice.id) + '"]' : '[data-line-service="' + CSS.escape(notice.service) + '"]');
      reveal(line);
      (line?.querySelector<HTMLElement>(".connection-line__side button") ?? box.querySelector<HTMLElement>("[data-box-input]"))?.focus({ preventScroll: true });
    }
  }
  box.querySelectorAll<HTMLAnchorElement>("[data-connector-next-link]").forEach((link) => {
    const project = params.get("project") || /^\/projects\/([^/]+)/.exec(location.pathname)?.[1];
    const plugin = link.dataset.connectorNextLink;
    const next = new URL(link.getAttribute("href")!, location.origin);
    if (project && plugin) {
      next.pathname = "/projects/" + encodeURIComponent(project) + "/";
      next.searchParams.set("openPlugin", plugin);
      if (link.dataset.connectorProjectLabel) link.textContent = link.dataset.connectorProjectLabel;
    } else if (project && next.pathname.startsWith("/settings/")) next.searchParams.set("project", project);
    link.href = next.pathname + next.search;
  });
  const preparedWait = box.querySelector<HTMLElement>("[data-pending-setup]");
  if (preparedWait) {
    watchConnection(preparedWait, undefined, null, Number(preparedWait.dataset.setupExpires), preparedWait.dataset.pendingSetup!);
    return;
  }
  const pending = recalled<Pending>(stateKey);
  if (pending?.authorizationId && pending.expires > Date.now()) {
    const area = panelFor(pending.service)?.querySelector<HTMLElement>('[data-protocol="' + pending.method + '"]');
    if (area) {
      openService(pending.service, false);
      expand(area);
      if (typeof pending.replaces === "string") area.dataset.replaces = pending.replaces;
      watchConnection(area, pending.id, pending.url || null, pending.expires, pending.authorizationId);
    }
  } else if (pending) remember(stateKey, null);
}
