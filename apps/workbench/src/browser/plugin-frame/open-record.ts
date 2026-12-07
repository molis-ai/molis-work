import { createOpenRecordHandler, markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record";
import type { OpenRecordRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameDown, FramePack, FrameScope, FrameUp } from "./types.js";

/** What the shell asks with `molis-work:open-record`: the view to ask and a reply for whether the page showed the record. */
export interface OpenRecordAsk {
  readonly surface: string;
  readonly view?: string;
  readonly request: OpenRecordRequest;
  reply(shown: boolean): void;
}

/** What the shell asks with `molis-work:locate-text` (BLIND-21): highlight and scroll plain text inside an opaque `srcdoc` frame. */
export interface LocateTextAsk {
  readonly surface: string;
  readonly text: string;
  reply(found: boolean): void;
}

const short = (value: unknown, max: number) => typeof value === "string" && value.length <= max ? value : undefined;

/** Only plain words cross into the page: kind, id and a search's matched text, never markup or anything else the event carried. */
function plainRequest(value: OpenRecordRequest): OpenRecordRequest | null {
  const reason = value?.reason;
  if (reason !== "search" && reason !== "restore" && reason !== "link") return null;
  const kind = short(value.kind, 200), id = short(value.id, 1000), text = short(value.text, 200);
  return { reason, ...(kind ? { kind } : {}), ...(id ? { id } : {}), ...(text ? { text } : {}) };
}

/**
 * The shell's side of `open-record` and `locate-text` (BLIND-21, S02/S11) for one framed view: the shell never reads the
 * page's document. The visible frame of the asked surface (and view, when this frame is one view) claims the ask, hands the record
 * or text query to its page once the page is ready, and replies with the page's answer; a page that goes away answers `false`.
 */
export function pageOpenRecords(port: MessagePort, scope: FrameScope, root: HTMLElement, pack: FramePack, visible: () => boolean, ready: Promise<void>) {
  const pending = new Map<number, (shown: boolean) => void>();
  const pendingLocate = new Map<number, (found: boolean) => void>();
  let sequence = 0;
  scope.own(() => {
    for (const reply of pending.values()) reply(false);
    pending.clear();
    for (const reply of pendingLocate.values()) reply(false);
    pendingLocate.clear();
  });
  scope.listen(document, "molis-work:open-record", event => {
    const ask = (event as CustomEvent<OpenRecordAsk>).detail;
    if (event.defaultPrevented || !ask || ask.surface !== pack.id || (ask.view && pack.view_id && ask.view !== pack.view_id)
      || !root.isConnected || !visible() || typeof ask.reply !== "function") return;
    const request = plainRequest(ask.request);
    if (!request) return;
    event.preventDefault();
    const id = ++sequence;
    pending.set(id, ask.reply);
    void ready.then(() => { if (scope.alive) port.postMessage({ type: "open-record", id, request } satisfies FrameDown); }, () => undefined);
  });
  scope.listen(document, "molis-work:locate-text", event => {
    const ask = (event as CustomEvent<LocateTextAsk>).detail;
    if (event.defaultPrevented || !ask || ask.surface !== pack.id
      || !root.isConnected || !visible() || typeof ask.text !== "string" || typeof ask.reply !== "function") return;
    const text = ask.text.trim().slice(0, 200);
    if (!text) return;
    event.preventDefault();
    const id = ++sequence;
    pendingLocate.set(id, ask.reply);
    void ready.then(() => { if (scope.alive) port.postMessage({ type: "locate-text", id, text } satisfies FrameDown); }, () => undefined);
  });
  return (message: Extract<FrameUp, { type: "open-record-result" | "locate-text-result" }>) => {
    if (message.type === "locate-text-result") {
      const reply = pendingLocate.get(message.id);
      pendingLocate.delete(message.id);
      reply?.(message.found === true);
      return;
    }
    const reply = pending.get(message.id);
    pending.delete(message.id);
    reply?.(message.shown === true);
  };
}

/**
 * The page's side: one `host.onOpenRecord` handler and in-frame `locate-text` highlighting, answered back through the port.
 * A page without a handler is asked the way the shell selects its record (`select`: the page's own selection handler or its
 * declared row), and answers whether that showed it.
 */
export function childOpenRecords(
  port: MessagePort,
  scope: FrameScope,
  select: (detail: { itemId: string; quiet: boolean }) => Promise<boolean>,
  root?: HTMLElement,
) {
  const records = createOpenRecordHandler(scope.signal);
  let registered: (() => void) | undefined;
  return {
    onOpenRecord(handler: Parameters<typeof records.onOpenRecord>[0]): () => void {
      const off = records.onOpenRecord(handler);
      const mine = () => { off(); if (registered === mine) registered = undefined; };
      registered = mine;
      return mine;
    },
    receive(message: Extract<FrameDown, { type: "open-record" }>) {
      const { request } = message;
      const shown = registered ? records.receive(request)
        : typeof request.id === "string" && request.id ? select({ itemId: request.id, quiet: request.reason === "restore" }) : Promise.resolve(false);
      void shown.then(answer => port.postMessage({ type: "open-record-result", id: message.id, shown: answer } satisfies FrameUp));
    },
    locate(message: Extract<FrameDown, { type: "locate-text" }>) {
      const target = root ?? (typeof document !== "undefined" ? document.body : undefined);
      const text = typeof message.text === "string" ? message.text.trim() : "";
      const found = Boolean(target && text && markRecordText(target, text, { signal: scope.signal }));
      if (found && typeof document !== "undefined") {
        const lower = text.toLowerCase();
        document.documentElement.dataset.searchHit = lower;
        const clear = () => {
          if (typeof document !== "undefined" && document.documentElement.dataset.searchHit === lower) {
            delete document.documentElement.dataset.searchHit;
          }
        };
        const timer = setTimeout(clear, 6000);
        scope.signal.addEventListener("abort", () => { clearTimeout(timer); clear(); }, { once: true });
      }
      port.postMessage({ type: "locate-text-result", id: message.id, found } satisfies FrameUp);
    },
  };
}
