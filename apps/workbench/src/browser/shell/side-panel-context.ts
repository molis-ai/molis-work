/** Presentation binding only. The owner still authorizes every object read and write. The page is read once per frame, before
 * it draws: a microtask ran between every change of one click and measured the page each time. */
export const bindSideContext = ({
  panel,
  strip,
  select,
  current,
}: {
  panel: HTMLElement;
  strip: HTMLElement;
  select(id: string, target?: unknown): void;
  current(): string | null | undefined;
}) => {
  let entries = [...strip.querySelectorAll<HTMLElement>("[data-side-context-owner]")];
  let epoch = 0,
    signature = "",
    context: NonNullable<ReturnType<typeof inspect>>["context"] | null = null,
    owner: HTMLElement | null = null,
    lastTool: string | null = null,
    queued = false,
    target: { tab: string; value: { page_id?: string } } | null = null,
    sendPending = false;
  const pending = new Map<string, { entry: HTMLElement; source: Window }>();
  const visible = (node: HTMLElement | null): node is HTMLElement =>
    !!node && !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  const send = () => {
    sendPending = false;
    for (const entry of entries) {
      const frame = panel.querySelector<HTMLIFrameElement>('[data-side-body="' + entry.dataset.sideTab + '"] iframe');
      frame?.contentWindow?.postMessage(
        {
          type: "molis:side-context",
          context_epoch: epoch,
          context: context?.plugin_id === entry.dataset.sideContextOwner ? context : null,
        },
        location.origin,
      );
      if (target?.tab === entry.dataset.sideTab)
        frame?.contentWindow?.postMessage({ type: "molis:side-shown", target: target!.value }, location.origin);
    }
  };
  const watch = () => {
    const target =
      document.querySelector<HTMLElement>("[data-tab-panes]") ||
      document.querySelector<HTMLElement>("[data-tab-workspace]") ||
      document.querySelector<HTMLElement>("[data-work-surface]");
    if (!target) return;
    const observer = new MutationObserver(schedule);
    observer.observe(target, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-assistant-context", "hidden", "class", "data-expanded"],
    });
  };
  const inspect = (doc: ParentNode, paneId: string, tabId?: string) => {
    for (const entry of entries) {
      const surface = [...doc.querySelectorAll<HTMLElement>("[data-work-surface]")].find(
        (node) => node.dataset.workSurface === entry.dataset.sideContextSurface && visible(node),
      );
      if (!surface) continue;
      const holder = surface.matches("[data-assistant-context]") ? surface : surface.querySelector<HTMLElement>("[data-assistant-context]");
      let value;
      try {
        value = JSON.parse(holder?.getAttribute("data-assistant-context") || "null");
      } catch {
        continue;
      }
      if (
        value?.plugin_id !== entry.dataset.sideContextOwner ||
        typeof value.object?.id !== "string" ||
        typeof value.object.kind !== "string"
      )
        continue;
      return {
        surface,
        context: {
          plugin_id: value.plugin_id,
          pane_id: paneId,
          tab_id: surface.dataset.paneTab || tabId,
          view_id: entry.dataset.sideContextSurface,
          object_ref: { kind: value.object.kind, id: value.object.id, title: value.object.title, version: value.object.version },
          revision: value.object.version ?? null,
          unsaved: value.unsaved === true,
        },
      };
    }
    return null;
  };
  const update = () => {
    queued = false;
    const pane = document.querySelector<HTMLElement>("[data-tab-pane].is-focused");
    const paneId = pane?.dataset.tabPane || "";
    let inspected = null;
    if (pane && visible(pane)) {
      const strip =
        pane.querySelector<HTMLElement>("[data-tab-strip]:not([hidden])") || document.querySelector<HTMLElement>("[data-titlebar-tabs]");
      inspected = inspect(pane, paneId, strip?.querySelector<HTMLElement>('[data-tab-id][aria-current="page"]')?.dataset.tabId || "");
    }
    const next = inspected?.context ?? null,
      surface = inspected?.surface ?? null,
      key = JSON.stringify(next);
    if (owner === surface && key === signature) {
      if (sendPending) send();
      return;
    }
    if (
      owner !== surface ||
      context?.tab_id !== next?.tab_id ||
      context?.pane_id !== next?.pane_id ||
      context?.object_ref.id !== next?.object_ref.id
    )
      pending.clear();
    signature = key;
    context = next;
    owner = surface;
    epoch++;
    if (next?.object_ref.id !== target?.value?.page_id) target = null;
    const active = current();
    if (active && !entries.some((entry) => entry.dataset.sideTab === active)) lastTool = active;
    for (const entry of entries) entry.hidden = entry.dataset.sideContextOwner !== context?.plugin_id;
    if (entries.some((entry) => entry.dataset.sideTab === active && entry.hidden)) {
      const tool = [...strip.querySelectorAll<HTMLElement>("[data-side-tab]")].find(
        (entry) => !entry.hidden && entry.dataset.sideTab === lastTool,
      );
      select(tool?.dataset.sideTab!);
    }
    send();
  };
  function schedule() {
    if (!queued) {
      queued = true;
      (document.hidden ? setTimeout : requestAnimationFrame)(update);
    }
  }
  const publish = () => {
    sendPending = true;
    schedule();
  };
  document.addEventListener("molis-work:plugins-changed", (event) => {
    const next: Document | undefined = (event as CustomEvent).detail?.next;
    if (!next) return;
    const all = [...next.querySelectorAll<HTMLElement>("[data-side-tab]")],
      theirs = all.filter((tab) => tab.hasAttribute("data-side-context-owner"));
    const body = (root: ParentNode, id: string) =>
      [...root.querySelectorAll<HTMLElement>("[data-side-body]")].find((node) => node.dataset.sideBody === id);
    const item = (tab: HTMLElement) => tab.closest<HTMLElement>(".tab-item") ?? tab;
    for (const entry of entries)
      if (!theirs.some((tab) => tab.dataset.sideTab === entry.dataset.sideTab)) {
        body(panel, entry.dataset.sideTab!)?.remove();
        item(entry).remove();
      }
    for (const tab of theirs)
      if (!entries.some((entry) => entry.isConnected && entry.dataset.sideTab === tab.dataset.sideTab)) {
        const following = all
          .slice(all.indexOf(tab) + 1)
          .map((node) =>
            [...strip.querySelectorAll<HTMLElement>("[data-side-tab]")].find((live) => live.dataset.sideTab === node.dataset.sideTab),
          )
          .find(Boolean);
        strip.insertBefore(document.importNode(item(tab), true), following ? item(following) : null);
        const view = body(next, tab.dataset.sideTab!);
        if (view) panel.append(document.importNode(view, true));
      }
    entries = [...strip.querySelectorAll<HTMLElement>("[data-side-context-owner]")];
    signature = "";
    if (![...strip.querySelectorAll<HTMLElement>("[data-side-tab]")].some((tab) => tab.dataset.sideTab === current())) select(lastTool!);
    update();
  });
  document.addEventListener("molis-work:place-changed", schedule);
  document.addEventListener("molis:side-shown", (event) => {
    if (!entries.some((entry) => entry.dataset.sideTab === (event as CustomEvent).detail?.tab))
      lastTool = (event as CustomEvent).detail?.tab;
    if ((event as CustomEvent).detail?.target)
      target = { tab: (event as CustomEvent).detail.tab, value: (event as CustomEvent).detail.target };
    publish();
  });
  document.addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLIFrameElement) schedule();
    },
    true,
  );
  const tool = (entry: HTMLElement) =>
    panel.querySelector<HTMLIFrameElement>('[data-side-body="' + entry.dataset.sideTab + '"] iframe[data-side-frame]')?.contentWindow;
  // The surface can move before the next inspection frame.
  const currentOwner = () =>
    visible(owner) &&
    owner.closest<HTMLElement>("[data-tab-pane].is-focused")?.dataset.tabPane === context!.pane_id &&
    (!owner.dataset.paneTab || owner.dataset.paneTab === context!.tab_id);
  document.addEventListener("molis:side-context-result", (event) => {
    const data = (event as CustomEvent).detail,
      request = pending.get(data?.request_id);
    if (
      !request ||
      event.target !== owner ||
      !currentOwner() ||
      data.type !== "molis:side-context-result" ||
      data.object_id !== context!.object_ref.id
    )
      return;
    pending.delete(data.request_id);
    if (tool(request.entry) === request.source) request.source.postMessage(data, location.origin);
  });
  addEventListener("message", (event) => {
    if (event.origin !== location.origin || !event.source) return;
    const entry = entries.find((entry) => tool(entry) === event.source);
    if (!entry) return;
    if (event.data?.type === "molis:side-ready") publish();
    if (event.data?.type !== "molis:side-context-command" || entry.hidden || !context) return;
    // Asked under a context that has since moved on (the document was just saved, another one opened): nothing runs, and the
    // view hears so, to ask again under the context it is about to receive, rather than wait for an answer that never comes.
    if (event.data.context_epoch !== epoch) {
      (event.source as Window).postMessage(
        { type: "molis:side-context-result", request_id: event.data.command?.request_id, object_id: context.object_ref.id, stale: true },
        location.origin,
      );
      return;
    }
    const message = { type: "molis:side-context-command", context_epoch: epoch, context, command: event.data.command };
    const id = message.command?.request_id;
    if (!currentOwner() || typeof id !== "string" || !id || pending.has(id)) return;
    pending.set(id, { entry, source: event.source as Window });
    owner!.dispatchEvent(new CustomEvent("molis:side-context-command", { bubbles: true, detail: message }));
  });
  watch();
  schedule();
};
