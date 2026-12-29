import type { ConnectionPage } from "./page.js";

/** The lines of the page: what has stopped, 「⋯」 and its few actions, and the dialogs they open (settings-connection-lines.ts). */
export function bindLines(context: ConnectionPage) {
  const { box, api, busy, connectionPath, displayUsages, usageWords, openService, openItem, panelFor, byData, reload, readPage, editAddress, glue } = context;
  const lineOf = (node: Element) => node.closest<HTMLElement>("[data-connection-line]")!;

  /** What stopped is a detail of the sentence: when it cannot be read, the sentence already says the rest. */
  const sayStopped = async (line: HTMLElement) => {
    const read = await displayUsages(line.dataset.connectionLine!).catch(() => null);
    if (!read || !line.isConnected) return;
    const { uses } = usageWords(read);
    const time = line.dataset.lineStopped;
    line.querySelector<HTMLElement>("[data-line-words]")!.textContent = !uses
      ? time ? globalThis.t.text("workbench.connection-lines.expired-at", { time }) : globalThis.t.text("workbench.connection-lines.expired")
      : time
      ? globalThis.t.text("workbench.connection-lines.expired-at-stopped", { time, uses })
      : globalThis.t.text("workbench.connection-lines.expired-stopped", { uses });
  };
  box.querySelectorAll<HTMLElement>("[data-line-stopped]").forEach((line) => void sayStopped(line));

  /** The menu, or in its place what one of its items does, said before it is done. */
  const asking = (line: HTMLElement, about: "remove" | "free" | null) => {
    line.querySelector<HTMLElement>("[data-more-actions]")!.hidden = about !== null;
    line.querySelector<HTMLElement>("[data-more-remove]")!.hidden = about !== "remove";
    const free = line.querySelector<HTMLElement>("[data-more-free]");
    if (free) free.hidden = about !== "free";
    if (about) line.querySelector<HTMLElement>(`[data-line-act="${about}-cancel"]`)!.focus({ preventScroll: true });
  };
  // `toggle` does not bubble; it is caught on the way down, so a line that is read again needs no binding of its own.
  box.addEventListener("toggle", async (event) => {
    const menu = event.target as HTMLElement;
    if (!menu.matches(".connection-more") || (event as ToggleEvent).newState !== "open") return;
    const line = lineOf(menu), said = menu.querySelector<HTMLElement>("[data-line-usages]")!;
    asking(line, null);
    said.textContent = globalThis.t.text("workbench.connection-lines.reading");
    const warning = menu.querySelector<HTMLElement>("[data-remove-words]")!;
    warning.textContent = globalThis.t.text("workbench.connection-lines.remove-words");
    try {
      const read = await displayUsages(line.dataset.connectionLine!);
      if (!read) return;
      const { uses, words, partly } = usageWords(read);
      said.textContent = uses || partly ? words : globalThis.t.text("workbench.connection-lines.unused");
      warning.textContent = glue(
        partly ? globalThis.t.text("workbench.connection-lines.uses-maybe-more") : null,
        uses ? globalThis.t.text("workbench.connection-lines.remove-words-uses", { uses }) : globalThis.t.text("workbench.connection-lines.remove-words"),
      );
    } catch {
      said.textContent = globalThis.t.text("workbench.connection-lines.uses-unread");
    }
  }, true);

  const act = async (line: HTMLElement, button: HTMLButtonElement, message: string, run: () => Promise<unknown>) => {
    line.setAttribute("aria-busy", "true");
    busy(button, true);
    try {
      await run();
      // The result is said on the page and by the line itself; nothing opens over it.
      await reload(line.dataset.lineService!, { id: line.dataset.connectionLine!, message });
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

  const press = (button: HTMLButtonElement, event: Event) => {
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
      case "remove":
      case "free":
        // Any other item closes the menu; these keep it open to say what they do.
        event.stopPropagation();
        return asking(line, button.dataset.lineAct);
      case "remove-cancel":
      case "free-cancel":
        asking(line, null);
        return line.querySelector<HTMLElement>(`[data-line-act="${button.dataset.lineAct.replace("-cancel", "")}"]`)!.focus({ preventScroll: true });
      case "free-confirm":
        close();
        return void act(line, button, globalThis.t.text("workbench.connection-lines.freed", { name }), () => api(connectionPath(id), { isolated: false }, "PATCH"));
      case "isolate":
        close();
        return void act(line, button, globalThis.t.text("workbench.connection-lines.isolated", { name }), () => api(connectionPath(id), { isolated: true }, "PATCH"));
      case "remove-confirm":
        close();
        return void act(line, button, globalThis.t.text("workbench.connection-lines.removed", { name }), () => manage(line, "remove"));
    }
  };
  box.addEventListener("click", (event) => {
    const target = event.target as Element, button = target.closest<HTMLButtonElement>("[data-line-act]");
    if (button) return press(button, event);
    if (target.closest("[data-source-dialog-close]")) return target.closest("dialog")!.close();
    if (target.matches("dialog.connection-detail")) (target as HTMLDialogElement).close();
  });

  /** Puts in what the page now says in these places and leaves the rest, with whatever the person is typing there, alone. */
  const reread = async (selector: string) => {
    const next = await readPage("").catch(() => null);
    if (!next) return;
    const fresh = [...next.querySelectorAll<HTMLElement>(selector)];
    box.querySelectorAll<HTMLElement>(selector).forEach((old, index) => {
      if (!fresh[index] || old.querySelector(":popover-open")) return;
      const focused = old.contains(document.activeElement);
      old.replaceWith(fresh[index]);
      if (focused) fresh[index].querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      if (fresh[index].dataset.lineStopped !== undefined) void sayStopped(fresh[index]);
    });
  };
  box.addEventListener("connection-checked", (event) => void reread('[data-connection-line="' + CSS.escape((event as CustomEvent<string>).detail) + '"]'));
  // A slot change affects both accounts. Read only what is already visible.
  return (id?: string | null) => {
    if (!id) return;
    context.forgetUsages(id);
    const line = byData("[data-connection-line]", "connectionLine", id);
    if (line?.dataset.lineStopped !== undefined) void sayStopped(line);
  };
}
