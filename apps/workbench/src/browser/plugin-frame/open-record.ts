import { createOpenRecordHandler } from "@molis-ai/molis-work-plugin-sdk/open-record";
import type { OpenRecordRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameDown, FramePack, FrameScope, FrameUp } from "./types.js";

/** What the shell asks with `molis-work:open-record`: the view to ask and a reply for whether the page showed the record. */
export interface OpenRecordAsk {
  readonly surface: string;
  readonly view?: string;
  readonly request: OpenRecordRequest;
  reply(shown: boolean): void;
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
 * The shell's side of `open-record` for one framed view (specs/slimming-and-unified-permissions S02/S11): the shell never reads the
 * page's document. The visible frame of the asked surface (and view, when this frame is one view) claims the ask, hands the record
 * to its page once the page is ready, and replies with the page's answer; a page that goes away answers `false`.
 */
export function pageOpenRecords(port: MessagePort, scope: FrameScope, root: HTMLElement, pack: FramePack, visible: () => boolean, ready: Promise<void>) {
  const pending = new Map<number, (shown: boolean) => void>();
  let sequence = 0;
  scope.own(() => { for (const reply of pending.values()) reply(false); pending.clear(); });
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
  return (message: Extract<FrameUp, { type: "open-record-result" }>) => {
    const reply = pending.get(message.id);
    pending.delete(message.id);
    reply?.(message.shown === true);
  };
}

/** The page's side: one `host.onOpenRecord` handler, answered back through the port. */
export function childOpenRecords(port: MessagePort, scope: FrameScope) {
  const records = createOpenRecordHandler(scope.signal);
  return {
    onOpenRecord: records.onOpenRecord,
    receive(message: Extract<FrameDown, { type: "open-record" }>) {
      void records.receive(message.request).then(shown => port.postMessage({ type: "open-record-result", id: message.id, shown } satisfies FrameUp));
    },
  };
}
