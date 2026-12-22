import type { ConnectionPage } from "./page.js";

/** The lines of the page: what has stopped, 「⋯」 and its few actions, and the dialogs they open (settings-connection-lines.ts). */
export function bindLines(context: ConnectionPage) {
  const { box, click, api, busy, connectionPath, usagesOf, openService, openItem, panelFor, byData, reload, editAddress } = context;
  const lineOf = (node: Element) => node.closest<HTMLElement>("[data-connection-line]")!;
  const usedBy = async (id: string) => (await usagesOf(id)).usages?.flatMap((usage) => usage.title || []) ?? [];
  const some = (titles: string[]) => titles.length > 2
    ? globalThis.t.text("workbench.connectors-settings.list-more-count", { list: globalThis.listArg(titles.slice(0, 2)), count: titles.length })
    : globalThis.format.list.text(titles);

  box.querySelectorAll<HTMLElement>("[data-line-stopped]").forEach(async (line) => {
    // What stopped is a detail of the sentence: when it cannot be read, the sentence already says the rest.
    const titles = await usedBy(line.dataset.connectionLine!).catch(() => []);
    if (!titles.length || !line.isConnected) return;
    const uses = some(titles), time = line.dataset.lineStopped;
    line.querySelector<HTMLElement>("[data-line-words]")!.textContent = time
      ? globalThis.t.text("workbench.connection-lines.expired-at-stopped", { time, uses })
      : globalThis.t.text("workbench.connection-lines.expired-stopped", { uses });
  });

  const removing = (line: HTMLElement, on: boolean) => {
    line.querySelector<HTMLElement>("[data-more-actions]")!.hidden = on;
    line.querySelector<HTMLElement>("[data-more-remove]")!.hidden = !on;
    if (on) line.querySelector<HTMLElement>('[data-line-act="remove-cancel"]')!.focus({ preventScroll: true });
  };
  box.querySelectorAll<HTMLElement>(".connection-more").forEach((menu) => menu.addEventListener("toggle", async (event) => {
    if ((event as ToggleEvent).newState !== "open") return;
    const line = lineOf(menu), said = menu.querySelector<HTMLElement>("[data-line-usages]")!;
    removing(line, false);
    try {
      const titles = await usedBy(line.dataset.connectionLine!);
      said.textContent = titles.length ? some(titles) : globalThis.t.text("workbench.connection-lines.unused");
      if (titles.length) menu.querySelector<HTMLElement>("[data-remove-words]")!.textContent = globalThis.t.text("workbench.connection-lines.remove-words-uses", { uses: some(titles) });
    } catch {
      said.textContent = globalThis.t.text("workbench.connection-lines.uses-unread");
    }
  }));

  const act = async (line: HTMLElement, button: HTMLButtonElement, done: string, run: () => Promise<unknown>) => {
    line.setAttribute("aria-busy", "true");
    busy(button, true);
    try {
      await run();
      await reload(line.dataset.lineService!);
      window.molisToast?.(done);
    } catch (error) {
      const words = line.querySelector<HTMLElement>("[data-line-words]")!;
      words.setAttribute("role", "alert");
      molisWorkRequest.show(words, error, globalThis.t.text("workbench.connectors-settings.that-didn-t-finish-please-retry"));
    } finally {
      line.removeAttribute("aria-busy");
      busy(button, false);
    }
  };
  const manage = (line: HTMLElement, action: "enable" | "disable" | "remove") =>
    api(connectionPath(line.dataset.connectionLine!) + "/manage", { action, expected_revision: line.dataset.lineRevision });
  const detail = (line: HTMLElement) => {
    const id = line.dataset.connectionLine!;
    if (openService(line.dataset.lineService!, true, id)) return;
    const orphan = byData("[data-connector-orphan]", "connectorOrphan", id);
    if (orphan) openItem(orphan);
  };

  click("[data-line-act]", (button) => {
    const line = lineOf(button), id = line.dataset.connectionLine!, name = line.dataset.lineName!;
    const close = () => line.querySelector<HTMLElement>(".connection-more")!.hidePopover();
    switch (button.dataset.lineAct) {
      case "check":
        return void act(line, button, globalThis.t.text("workbench.connection-lines.reachable", { name }), () => api(connectionPath(id) + "/verify", {}));
      case "login": {
        if (editAddress(id)) return;
        // The dialog holds the steps, the way back to the sign-in page and the cancel; the sign-in itself starts with this press.
        detail(line);
        const panel = panelFor(line.dataset.lineService!);
        const again = panel?.querySelector<HTMLButtonElement>('[data-connection-reauthorize="' + CSS.escape(id) + '"]:not([data-add-scope])');
        again?.click();
        if (again?.dataset.connectionMethod === "oauth") panel!.querySelector<HTMLButtonElement>('[data-protocol="oauth"] [data-protocol-start]')?.click();
        return;
      }
      case "key":
        detail(line);
        return byData("[data-connection-replace-open]", "connectionReplaceOpen", id)?.click();
      case "switch":
        detail(line);
        return byData("[data-connection-switch]", "connectionSwitch", id)?.click();
      case "detail":
        return detail(line);
      case "on":
        close();
        return void act(line, button, globalThis.t.text("workbench.connection-lines.turned-on", { name }), () => manage(line, "enable"));
      case "off":
        close();
        return void act(line, button, globalThis.t.text("workbench.connection-lines.turned-off", { name }), () => manage(line, "disable"));
      case "remove-cancel":
        removing(line, false);
        return line.querySelector<HTMLElement>('[data-line-act="remove"]')!.focus({ preventScroll: true });
      case "remove-confirm":
        close();
        return void act(line, button, globalThis.t.text("workbench.connection-lines.removed", { name }), () => manage(line, "remove"));
    }
  });
  // Any other item closes the menu; this one keeps it open to say what removing does.
  box.querySelectorAll<HTMLElement>('[data-line-act="remove"]').forEach((item) => item.addEventListener("click", (event) => {
    event.stopPropagation();
    removing(lineOf(item), true);
  }));

  click("[data-source-dialog-open]", (button) => box.querySelector<HTMLDialogElement>('[data-source-dialog="' + button.dataset.sourceDialogOpen + '"]')!.showModal());
  click("[data-source-dialog-close]", (button) => button.closest("dialog")!.close());
  box.querySelectorAll<HTMLDialogElement>(".connection-detail").forEach((dialog) => dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); }));
}
