import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** What the shell's spatial transfer (shell/spatial-transfer.ts) may ask of one mounted frame. Answers are the page's own words: the shell checks them. */
export interface TransferFrame {
  readonly frame: HTMLIFrameElement;
  readonly pluginId: string;
  /** Shown on screen now (a hidden tab's or folded block's frame is not). */
  visible(): boolean;
  /** What the person last pressed in it, within a few seconds, as the page describes it; null when nothing or not in time. */
  source(): Promise<unknown>;
  /** A place the page registered, as the page measures it; null when it has none by that name. */
  anchor(id: string): Promise<unknown>;
  /** What flew to that registered place arrived: the page's own element catches it. */
  landed(id: string): void;
  /** What the page pulled in (its `pull` number) arrived. */
  arrived(id: number): void;
}

/** The shell's side, published by shell/spatial-transfer.ts: this relay is in the frames' shared script, the owner and its checks in the shell's. */
export interface SpatialTransferPort {
  frame(frame: TransferFrame): () => void;
  /** The person pressed something in this frame: what they start next starts there. */
  touched(frame: TransferFrame): void;
  /** The page's own `send` or `pull`, unchecked. */
  received(message: Extract<FrameUp, { type: "transfer-send" | "transfer-pull" }>, origin: TransferFrame): void;
}

declare global {
  // eslint-disable-next-line no-var
  var molisSpatialTransfer: SpatialTransferPort | undefined;
}

const ANSWER_MS = 250;
const letGo = (value: unknown) => { const picture = (value as { thumbnail?: unknown } | null)?.thumbnail; if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close(); };

/**
 * The shell's end of a frame's spatial transfer, as a relay: it carries the shell's questions to the frame and the frame's answers
 * and requests to the shell's one owner, which checks every field. A page that is not on screen moves nothing.
 */
export function pageTransfer(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, pluginId: string) {
  let next = 0;
  /** The names of the places this page registered: the shell asks about these alone, so no other page's words reach it. */
  const places = new Set<string>();
  const asked = new Map<number, (value: unknown) => void>();
  const ask = (message: FrameDown & { id: number }) => new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => { asked.delete(message.id); resolve(null); }, ANSWER_MS);
    asked.set(message.id, (value) => { clearTimeout(timer); resolve(value); });
    port.postMessage(message);
  });
  const self: TransferFrame = {
    frame, pluginId,
    visible: () => scope.alive && scope.visible && frame.isConnected && frame.getClientRects().length > 0,
    source: () => self.visible() ? ask({ type: "transfer-source", id: ++next }) : Promise.resolve(null),
    anchor: (id) => self.visible() && places.has(id) ? ask({ type: "transfer-anchor", id: ++next, anchor: id }) : Promise.resolve(null),
    landed: (id) => { if (places.has(id)) port.postMessage({ type: "transfer-landed", anchor: id } satisfies FrameDown); },
    arrived: (id) => port.postMessage({ type: "transfer-arrived", id } satisfies FrameDown),
  };
  const release = globalThis.molisSpatialTransfer?.frame(self);
  scope.own(() => { release?.(); for (const answer of asked.values()) answer(null); asked.clear(); });
  return (message: FrameUp) => {
    const shell = globalThis.molisSpatialTransfer;
    // Pressed in this frame: true only once the person is in it (the page's own word is not enough). The press and the focus it
    // moves reach the page by different ways (across processes on some platforms), so a focus still on its way is waited for a moment.
    if (message.type === "transfer-pressed") {
      if (!shell || !self.visible()) return;
      if (document.activeElement === frame) { shell.touched(self); return; }
      const take = () => { clearTimeout(late); if (self.visible()) shell.touched(self); };
      const late = setTimeout(() => frame.removeEventListener("focus", take), ANSWER_MS);
      frame.addEventListener("focus", take, { once: true });
    }
    else if (message.type === "transfer-anchor-set") {
      if (typeof message.anchor !== "string" || !message.anchor || message.anchor.length > 200) return;
      if (message.on && places.size < 200) places.add(message.anchor); else if (!message.on) places.delete(message.anchor);
    }
    else if (message.type === "transfer-source-result" || message.type === "transfer-anchor-result") {
      const answer = asked.get(message.id), value = message.type === "transfer-source-result" ? message.snapshot : message.box;
      asked.delete(message.id);
      if (answer) answer(value); else letGo(value);
    } else if (message.type === "transfer-send" || message.type === "transfer-pull") {
      if (shell && self.visible()) shell.received(message, self);
      else letGo(message.type === "transfer-send" ? message.snapshot : message);
    }
  };
}
