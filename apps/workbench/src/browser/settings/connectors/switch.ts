import { connectorSwitchLeft as switchLeft } from "../../../scripts/connector-replacement.js";
import type { SwitchReport, UsageRead } from "./page.js";
type Choices = (Node | undefined | null)[];
import type { ConnectionPage } from "./page.js";

export function bindSwitching(context: ConnectionPage) {
  const {
    click,
    make,
    itemOf,
    detailOf,
    showState,
    restoreState,
    output,
    say,
    glue,
    fail,
    busy,
    perform,
    api,
    connectionPath,
    reload,
    usagesOf,
    rereadUsages,
    expand,
    unname,
    resultFor,
    reveal,
  } = context;
  // After a new MCP login or another account added to switch to (§13.2, ASC-59), the new connection offers to take over the old one's
  // uses; the pair only decides what is offered, the switch and removal check both connections themselves.
  const switchReasons: Record<string, string> = {
    "connector.plugin_slots.installation_missing": globalThis.t.text("workbench.connectors-settings.plugin-that-used-gone"),
    "connector.plugin_slots.usage_missing": globalThis.t.text("workbench.connectors-settings.no-longer-uses-old-connection"),
    "connector.plugin_slots.project_required": globalThis.t.text(
      "workbench.connectors-settings.open-project-belongs-choose-connection-plugin-s-connection",
    ),
    "connector.switch.target_unavailable": globalThis.t.text(
      "workbench.connectors-settings.new-connection-isn-t-available-right-now-check",
    ),
  };
  // What a switch did, against the uses read before it. Places the read could not check (its issues) and plugins that failed the
  // switch as a whole without a use read for them are said too: then it is never "nothing to switch" nor "all moved" (ASC-77).
  const switchNotes = (read: UsageRead, report: SwitchReport) => {
    const providers = new Set<unknown>((read.usages || []).map((usage) => usage.source?.provider_id));
    const unseen = (report?.failed || []).filter((entry) => !providers.has(entry.provider_id)).length;
    return [
      ...(read.issues || []).map((issue) => globalThis.t.text("workbench.connectors-settings.couldn-t-check-issue", { issue })),
      ...(unseen
        ? [globalThis.t.text("workbench.connectors-settings.count-count-using-did-not-switch-may-still", { count: unseen })]
        : []),
    ];
  };
  const switchOutcome = (outcome: ReturnType<typeof switchLeft>, total: number, notes: string[] = []): [string, string[]] => {
    const lines = [
      ...outcome.left.map((entry) =>
        globalThis.t.text("workbench.connectors-settings.title-reason", {
          title: entry.title,
          reason:
            switchReasons[entry.code] || globalThis.t.text("workbench.connectors-settings.can-t-be-switched-one-step-yet-choose"),
        }),
      ),
      ...notes,
    ];
    if (outcome.left.length)
      return [
        globalThis.t.text("workbench.connectors-settings.moved-switched-count-not-moved", {
          switched: outcome.switched,
          count: outcome.left.length,
        }),
        lines,
      ];
    if (notes.length)
      return [
        globalThis.t.text("workbench.connectors-settings.moved-count-not-everything-could-be-checked-moved", {
          count: outcome.switched,
        }),
        lines,
      ];
    return [
      total || outcome.switched
        ? globalThis.t.text("workbench.connectors-settings.all-moved-count", { count: outcome.switched })
        : globalThis.t.text("workbench.connectors-settings.nothing-was-found-using-so-there-nothing-switch"),
      [],
    ];
  };
  const listInto = (node: HTMLElement, lines: string[]) => {
    if (!lines.length) return;
    const list = make("ul");
    for (const line of lines) {
      const item = make("li");
      item.textContent = line;
      list.append(item);
    }
    node.append(list);
  };
  // Only for another connection of this service made the same way; for MCP, at the same known address.
  const offerReplacement = (panel: HTMLElement, newId: string | undefined, oldId: string) => {
    const rows = [...panel.querySelectorAll<HTMLElement>("[data-connection-row]")],
      find = (id?: string) => rows.find((node) => node.dataset.connectionRow === id);
    const row = find(newId),
      old = find(oldId),
      service = panel.dataset.connectorDetail!,
      mcp = old?.dataset.connectionAuth === "mcp";
    if (
      !row ||
      !old ||
      row === old ||
      row.dataset.connectionService !== service ||
      old.dataset.connectionService !== service ||
      row.dataset.connectionAuth !== old.dataset.connectionAuth
    )
      return false;
    if (
      mcp
        ? !row.dataset.connectionEndpoint ||
          row.dataset.connectionEndpoint !== old.dataset.connectionEndpoint ||
          !old.querySelector<HTMLElement>('[data-connection-method="mcp"]')!
        : !old.querySelector<HTMLElement>("[data-connection-switch]")!
    )
      return false;
    const result = row.querySelector<HTMLElement>("[data-connection-result]")!,
      name = old.dataset.connectionName || "";
    const link = () =>
      mcp
        ? panel.querySelector<HTMLElement>('[data-connector-next-link][data-connector-next-kind="mcp-tools"]')?.cloneNode(true)
        : null;
    let shown: Choices,
      left = 0;
    const controls = (nodes: Choices) => {
      shown = nodes;
      const actions = make("div");
      actions.className = "settings-connector-actions";
      actions.append(...nodes.filter((node): node is Node => Boolean(node)));
      result.append(actions);
      result.focus();
    };
    // The message, the usages it lists, then notes of their own (what could not be read, and what the page cannot see), then the choices.
    const show = (message: string, lines: string[], nodes: Choices, error: boolean, notes: string[] = []) => {
      output(result, message, error);
      listInto(result, lines);
      for (const note of notes) {
        const text = make("p");
        text.textContent = note;
        result.append(text);
      }
      // The lines and notes are part of the result: said with the message, in the same breath.
      for (const line of [...lines, ...notes]) say(line, error);
      controls(nodes);
    };
    // A step that fails says why and leaves the same choices, so the person can try again or keep both connections.
    const run = async (node: HTMLButtonElement | null, step: () => Promise<void>) => {
      busy(node, true);
      try {
        await step();
      } catch (error) {
        fail(result, error);
        controls(shown);
      } finally {
        busy(node, false);
      }
    };
    const button = (label: string, tone: string, step: (node: HTMLButtonElement) => Promise<void>) => {
      const node = make("button");
      node.type = "button";
      node.className = "mw-btn mw-btn--" + tone;
      node.textContent = label;
      node.addEventListener("click", () => run(node, () => step(node)));
      return node;
    };
    const keep = button(globalThis.t.text("workbench.connectors-settings.keep"), "secondary", async () => {
      output(result, globalThis.t.text("workbench.connectors-settings.old-name-kept-both-connections-work-remove-its", { name }));
      result.focus();
    });
    // One-step removal of the superseded old connection (D-16); the new replacement is already active.
    const remove = button(globalThis.t.text("workbench.connectors-settings.remove-old-connection"), "danger-outline", async () => {
      await api(connectionPath(oldId) + "/manage", { action: "remove", expected_revision: old.dataset.connectionRevision });
      await reload(service, { message: globalThis.t.text("workbench.connectors-settings.removed-name", { name }) });
    });
    const intro = globalThis.t.text(
      mcp
        ? "workbench.connectors-settings.logged-again-place-name"
        : "workbench.connectors-settings.account-was-added-replace-name",
      { name },
    );
    result.tabIndex = -1;
    result.dataset.connectionReplacement = oldId;
    shown = [remove, keep];
    output(result, globalThis.t.text("workbench.connectors-settings.checking-what-uses-name", { name }));
    run(null, async () => {
      const read = await usagesOf(oldId),
        usages = read.usages || [],
        item = itemOf(panel);
      const issues = (read.issues || []).map((issue) =>
        globalThis.t.text("workbench.connectors-settings.couldn-t-check-issue", { issue }),
      );
      left = usages.length;
      result.scrollIntoView({ block: "center" });
      if (!left)
        return show(
          glue(intro, globalThis.t.text("workbench.connectors-settings.nothing-that-can-be-checked-was-found-using")),
          [],
          [remove, keep, link()],
          false,
          issues,
        );
      const move = button(
        globalThis.t.text("workbench.connectors-settings.move-what-uses-name-one-count", { name, count: left }),
        "primary",
        async (node) => {
          let report;
          try {
            report = await api<SwitchReport>(connectionPath(newId!) + "/switch", { from_connection_id: oldId });
          } finally {
            rereadUsages(item);
          }
          const outcome = switchLeft(report, usages);
          node.remove();
          left = outcome.left.length;
          const [message, lines] = switchOutcome(outcome, usages.length, switchNotes(read, report));
          show(message, lines, [remove, keep, link()], lines.length > 0 && !outcome.switched);
        },
      );
      show(
        glue(
          intro,
          globalThis.t.text("workbench.connectors-settings.found-count-count-where-could-be-checked-can", { count: left }),
        ),
        usages.slice(0, 5).map((usage) => usage.title),
        [move, remove, keep, link()],
        false,
        issues,
      );
    });
    return true;
  };
  click("[data-connection-reauthorize]", (button) => {
    const panel = detailOf(button);
    const method = button.dataset.connectionMethod;
    const area = panel.querySelector<HTMLElement>('[data-protocol="' + method + '"]');
    if (!area) return;
    // MCP names no stable account, so logging in again is a new connection; the old one stays until the person moves its uses (ASC-59).
    if (button.dataset.addScope) area.dataset.addScope = button.dataset.addScope;
    else delete area.dataset.addScope;
    expand(area);
    unname(panel);
    if (method === "oauth") {
      area.dataset.connectionId = button.dataset.connectionReauthorize;
      delete area.dataset.replaces;
    } else {
      delete area.dataset.connectionId;
      area.dataset.replaces = button.dataset.connectionReauthorize;
      // The same server as before: only a login at the old connection's address is offered as its replacement.
      const old = button.closest<HTMLElement>("[data-connection-row]")!,
        endpoint = old.dataset.connectionEndpoint,
        field = area.querySelector<HTMLInputElement>('[data-protocol-field="endpoint"]')!;
      if (endpoint && field) field.value = endpoint;
      const authentication = area.querySelector<HTMLSelectElement>('select[data-protocol-field="authentication"]');
      if (authentication) {
        authentication.value = old.dataset.mcpAuthentication || "oauth";
        for (const secret of area.querySelectorAll<HTMLInputElement>(
          '[data-protocol-field="token"], [data-protocol-field="client_secret"]',
        ))
          secret.value = "";
      }
      // A name told apart from the old one's where only names show (Coding's MCP settings), within a name's 100 characters.
      const named = panel.querySelector<HTMLInputElement>("[data-connector-new-name]");
      if (named && !named.value.trim()) {
        const label = globalThis.t.text("workbench.connectors-settings.name-logged-again-date", {
          name: old.dataset.connectionName || "",
          date: globalThis.format.date(new Date().toISOString(), "month-day"),
        });
        expand(named);
        named.value = named.dataset.prefilled = [...label].slice(0, 100).join("");
      }
    }
    output(
      resultFor(area),
      globalThis.t.text(
        method === "oauth"
          ? "workbench.connectors-settings.sign-same-account-connect-another-one-use-switch"
          : "workbench.connectors-settings.logging-again-makes-new-connection-leaves-one-once",
      ),
    );
    reveal(area);
    area.querySelector<HTMLButtonElement>("[data-protocol-start]")?.focus({ preventScroll: true });
  });
  // 换账号 (§13.2): pick another connected account, or log in one more; the account switched from stays and keeps working.
  click("[data-connection-switch]", (button) => {
    const scope = button.closest<HTMLElement>("[data-connection-row]")!,
      chooser = scope.querySelector<HTMLElement>("[data-connection-switch-panel]")!;
    if (!chooser) return;
    chooser.hidden = false;
    button.setAttribute("aria-expanded", "true");
    showState(itemOf(scope), "switching");
    (chooser.querySelector<HTMLInputElement>("input:checked") || chooser.querySelector("input")!)?.focus();
  });
  // The choice closes and the row is as it was; focus goes back to 换账号 on this account, not to a hidden button.
  const closeSwitch = (scope: HTMLElement, focus?: boolean) => {
    scope.querySelector<HTMLElement>("[data-connection-switch-panel]")!.hidden = true;
    restoreState(itemOf(scope));
    const opener = scope.querySelector<HTMLElement>("[data-connection-switch]");
    opener?.setAttribute("aria-expanded", "false");
    if (focus) opener?.focus();
  };
  click("[data-connection-switch-cancel]", (button) => closeSwitch(button.closest<HTMLElement>("[data-connection-row]")!, true));
  click("[data-connection-switch-go]", (button) => {
    const scope = button.closest<HTMLElement>("[data-connection-row]")!,
      chooser = scope.querySelector<HTMLElement>("[data-connection-switch-panel]")!,
      item = itemOf(scope);
    const from = scope.dataset.connectionScope!,
      to = chooser.querySelector<HTMLInputElement>("input:checked")?.value,
      result = scope.querySelector<HTMLElement>("[data-connection-result]")!;
    if (to === "add") {
      const panel = detailOf(scope),
        area =
          panel.querySelector<HTMLElement>('[data-connector-add] [data-protocol="oauth"]') ||
          panel.querySelector<HTMLElement>('[data-protocol="oauth"]')!;
      if (!area) return;
      closeSwitch(scope);
      expand(area);
      unname(panel);
      delete area.dataset.connectionId;
      area.dataset.replaces = from;
      reveal(area);
      area.querySelector<HTMLButtonElement>("[data-protocol-start]")?.click();
      return;
    }
    if (!to) return;
    return perform(
      button,
      result,
      async () => {
        const read = await usagesOf(from, true),
          usages = read.usages || [];
        const report = await api<SwitchReport>(connectionPath(to) + "/switch", { from_connection_id: from }),
          outcome = switchLeft(report, usages);
        closeSwitch(scope, true);
        const [message, lines] = switchOutcome(outcome, usages.length, switchNotes(read, report));
        output(
          result,
          glue(
            message,
            lines.length ? "" : globalThis.t.text("workbench.connectors-settings.original-account-stays-keeps-working"),
          ),
          lines.length > 0 && !outcome.switched,
        );
        listInto(result, lines);
        rereadUsages(item);
      },
      () => rereadUsages(item),
    );
  });
  return offerReplacement;
}
