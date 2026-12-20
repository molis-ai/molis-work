import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PositionMount, PositionView } from "./project-position.js";

/** Native object-chip bridge for project discussion (BLIND-25). */
export interface DiscussionObjectBridge {
  send<T>(path: string, body: unknown): Promise<T>;
  search(room: string, query: string, signal: AbortSignal): Promise<{ items: Array<ActionSubject & { label: string; owner?: string }> }>;
  update(room: string, stream: HTMLElement, shown: boolean): void;
  clear(): void;
}

/** Translate visible, actual message parts into bounded reads; the shared view owns rendering and navigation. */
export function mountDiscussionObjects(container: HTMLElement,
  api: <Result>(path: string, body: unknown, signal?: AbortSignal) => Promise<Result>, mount: PositionMount,
  visible: (root: HTMLElement) => boolean,
) {
  type Part = "message" | "quote" | "share";
  type PartEntry = { part: Part; id: string; root: HTMLElement; view: PositionView; read: boolean; hasData: boolean; failed: boolean };
  const entries = new Map<HTMLElement, PartEntry[]>();
  let room = "", stream: HTMLElement | null = null, frameId = 0, task: AbortController | undefined;
  type Defaults = { root: HTMLElement; view: PositionView; source?: { id: string; part: Part } };
  let defaults: Defaults | undefined;
  const docOf = () => container instanceof HTMLIFrameElement ? container.contentDocument : container.ownerDocument;
  const path = (id: string) => "/im/api/rooms/" + encodeURIComponent(id) + "/surfaces";
  // Rows scrolled into view read their objects then, not at the discussion's next render.
  let scroller: HTMLElement | null = null;
  const schedule = () => { if (!frameId) frameId = requestAnimationFrame(() => { frameId = 0; refresh(); }); };
  const clear = () => {
    task?.abort(); cancelAnimationFrame(frameId); frameId = 0;
    scroller?.removeEventListener("scroll", schedule); scroller = null;
    for (const parts of entries.values()) for (const entry of parts) { entry.view.destroy(); entry.root.remove(); }
    defaults?.view.destroy(); defaults?.root.remove(); defaults = undefined;
    entries.clear(); stream = null;
  };
  const inViewport = (row: HTMLElement) => {
    if (!stream?.contains(row)) return false;
    const bounds = (stream.closest("[data-scroll]") ?? stream).getBoundingClientRect(), box = row.getBoundingClientRect();
    return box.bottom > bounds.top && box.top < bounds.bottom && box.width > 0;
  };
  const refresh = () => {
    if (!stream?.isConnected || docOf() !== stream.ownerDocument || container.closest("[hidden]")) { clear(); return; }
    const rows = [...stream.querySelectorAll<HTMLElement>("[data-message]")];
    for (const [row, parts] of entries) if (!rows.includes(row)) {
      for (const entry of parts) entry.view.destroy();
      entries.delete(row);
    }
    const waiting = [];
    for (const row of rows) {
      if (!inViewport(row)) continue;
      let parts = entries.get(row);
      if (!parts) {
        const id = row.dataset.message!, copy = row.querySelector(".im-message-copy") ?? row;
        if (!id) continue;
        parts = [];
        for (const [part, selectors] of [
          ["message", [".mw-disc-msg-body", ".im-message-body"]],
          ["quote", [".mw-disc-msg-quote", ".im-quoted-message"]],
          ["share", [".mw-disc-msg-share", ".im-shared-reply"]],
        ] as const) {
          const anchor = selectors.map(sel => copy.querySelector(sel)).find(Boolean);
          if (!anchor) continue;
          const root = row.ownerDocument.createElement("div"); root.dataset.imObjectPart = part; anchor.after(root);
          const at = room;
          const view = mount(root, ({ expanded, ...input }, signal) => api(path(at),
            { ...input, views: [{ message_id: id, part, ...(expanded ? { expanded: true } : {}) }] }, signal),
            { source: () => ({}), batched: true, defaults: false });
          parts.push({ part, id, root, view, read: false, hasData: false, failed: false });
        }
        entries.set(row, parts);
      }
      waiting.push(...parts.filter(entry => !entry.read && !entry.failed).map(entry => ({ row, entry })));
    }
    if (!waiting.length) return;
    const paintPartError = (entry: PartEntry, error: unknown) => {
      const doc = entry.root.ownerDocument;
      entry.root.querySelector("[data-im-object-error]")?.remove();
      const box = doc.createElement("div");
      box.className = "mw-empty mw-empty--error";
      box.dataset.imObjectError = "";
      box.setAttribute("role", "alert");
      const msg = doc.createElement("p");
      const retry = () => {
        entry.failed = false;
        entry.read = false;
        box.remove();
        refresh();
      };
      molisWorkRequest.show(msg, error, uiText.text("workbench.position.could-not-read"), { retry });
      box.append(msg);
      if (!stepOf(error)) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "mw-btn mw-btn--ghost mw-btn--sm";
        btn.dataset.imObjectRetry = "";
        btn.textContent = uiText.text("common.control.retry");
        btn.addEventListener("click", retry);
        box.append(btn);
      }
      if (entry.hasData) entry.root.prepend(box);
      else entry.root.replaceChildren(box);
    };
    task?.abort(); const request = task = new AbortController(), at = room;
    void (async () => {
      for (let offset = 0; offset < waiting.length; offset += 6) {
        const batch = waiting.slice(offset, offset + 6).filter(({ row }) => inViewport(row));
        if (!batch.length) continue;
        try {
          const data = await api<SurfaceHomeDisplay>(path(at), { views: batch.map(({ entry: { id, part, view } }) =>
            ({ message_id: id, part, ...(view.expanded() ? { expanded: true } : {}) })) }, request.signal);
          if (task !== request || request.signal.aborted || at !== room) return;
          if (offset === 0 && stream) {
            const original = batch[0]!.entry;
            if (!defaults) {
              const root = stream.ownerDocument.createElement("div");
              root.className = "discussion-display-defaults";
              (stream.closest("[data-scroll]") ?? stream).before(root);
              const entry: Defaults = { root, view: mount(root, (input, signal) => {
                const source = entry.source;
                return source ? api(path(at), { ...input, views: [{ message_id: source.id, part: source.part }] }, signal)
                  : Promise.reject(new DOMException("Message changed", "AbortError"));
              }, { source: () => ({}), batched: true, headerOnly: true }) };
              defaults = entry;
            }
            defaults.source = original;
            defaults.view.paint(data, 0);
          }
          const viewport = stream?.closest<HTMLElement>("[data-scroll]") ?? stream;
          const focusedRow = viewport?.ownerDocument.activeElement?.closest<HTMLElement>("[data-message]");
          const anchor = focusedRow && inViewport(focusedRow) ? focusedRow : null;
          const anchorTop = anchor?.getBoundingClientRect().top;
          // Sample visibility before any row changes height. Keep the message the person was working in at the same place.
          const painting = batch.flatMap(({ row, entry }, index) => visible(entry.root) && inViewport(row) ? [{ entry, index }] : []);
          for (const { entry, index } of painting) {
            entry.root.querySelector("[data-im-object-error]")?.remove();
            entry.view.paint(data, index); entry.read = true; entry.hasData = true; entry.failed = false;
            if (entry.view.recovery()) void entry.view.update();
          }
          if (viewport && anchor?.isConnected && anchorTop !== undefined) viewport.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
        } catch (error) {
          if (request.signal.aborted || task !== request) return;
          for (const { entry } of batch) {
            entry.failed = true;
            paintPartError(entry, error);
          }
          return;
        }
      }
    })();
  };
  if (container instanceof HTMLIFrameElement) container.contentWindow?.addEventListener("pagehide", clear, { once: true });
  const bridge: DiscussionObjectBridge = {
    send(path, body) {
      if (!/^\/rooms\/[A-Za-z0-9_-]+\/(?:messages|threads(?:\/[A-Za-z0-9_-]+\/messages)?)$/u.test(path) || container.closest("[hidden]"))
        return Promise.reject(new Error(uiText.text("workbench.position.send-in-discussion")));
      return api("/im/api" + path, body);
    },
    search(room, query, signal) { return api(path(room), { query }, signal); },
    update(id, node, shown) {
      if (!shown || docOf() !== node.ownerDocument) { clear(); return; }
      if (room !== id || stream !== node) {
        clear(); room = id; stream = node;
        scroller = node.closest<HTMLElement>("[data-scroll]") ?? node; scroller.addEventListener("scroll", schedule, { passive: true });
      }
      schedule();
    },
    clear,
  };
  return { bridge, clear, invalidate() {
    defaults?.view.suspend();
    for (const [row, parts] of entries) for (const entry of parts) {
      if (inViewport(row)) entry.view.suspend();
      else { entry.view.clear(); entry.hasData = false; }
      entry.read = false;
      entry.failed = false;
    }
    refresh();
  } };
}
