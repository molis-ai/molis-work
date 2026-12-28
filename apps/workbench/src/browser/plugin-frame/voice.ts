import { canDictateInto, voiceField, type VoiceField } from "@molis-ai/molis-work-design-system/browser";
import type { VoiceStrip } from "@molis-ai/molis-work-design-system/voice-port";
import type { FrameGestureCheck, TakeInteractionCredential } from "./interaction-credential.js";
import { isSafePositiveId, validBox } from "./port-rpc.js";
import type { FrameBox, FrameDown, FrameScope, FrameUp } from "./types.js";

/**
 * Dictation into a field of a plugin's page (`window.molisDictate`, S-voice-input). The frame says which field, on the person's own press
 * in it; everything about the recording is in the Workbench's page, over the frame. What comes back is the words, once the person said
 * they were done or put them in; the frame has no message that starts, finishes or reads a recording.
 */

export type VoiceUp =
  | { type: "voice-open"; call: number; box: FrameBox; credential?: string }
  /** The field moved, or went out of sight. */
  | { type: "voice-box"; call: number; box: FrameBox | null }
  /** Whether the field took the words of the last `voice-insert`. */
  | { type: "voice-inserted"; call: number; taken: boolean }
  | { type: "voice-close"; call: number };
export type VoiceDown = { type: "voice-mark"; call: number } | { type: "voice-insert"; call: number; text: string; here: boolean } | { type: "voice-done"; call: number };

const boxOf = (field: Element): FrameBox | null => {
  const { x, y, width, height } = field.getBoundingClientRect();
  return width && y + height > 0 && y < innerHeight ? { x, y, width, height } : null;
};

export function childVoice(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  let sequence = 0, open: { call: number; life: AbortController; field: VoiceField } | null = null;
  const send = (message: VoiceUp) => port.postMessage(message satisfies FrameUp);
  const close = () => { open?.life.abort(); open = null; };
  const letGo = () => { if (open && scope.alive) send({ type: "voice-close", call: open.call }); close(); };
  scope.listen(port, "message", event => {
    const message = (event as MessageEvent<FrameDown>).data;
    if (!open || !message || (message.type !== "voice-mark" && message.type !== "voice-insert" && message.type !== "voice-done") || message.call !== open.call) return;
    if (message.type === "voice-mark") open.field.mark();
    else if (message.type === "voice-insert") send({ type: "voice-inserted", call: open.call, taken: open.field.insert(message.text, message.here) });
    else close();
  });
  window.molisDictate = (field, { signal: ended } = {}) => {
    const box = boxOf(field);
    if (!box || !canDictateInto(field) || ended?.aborted) return;
    letGo();
    const life = new AbortController(), { signal } = life, call = ++sequence, credential = takeCredential?.();
    open = { call, life, field: voiceField(field, signal, letGo) };
    ended?.addEventListener("abort", letGo, { once: true, signal });
    const moved = () => send({ type: "voice-box", call, box: boxOf(field) });
    window.addEventListener("scroll", moved, { capture: true, passive: true, signal });
    window.addEventListener("resize", moved, { signal });
    send({ type: "voice-open", call, box, ...(credential ? { credential } : {}) });
  };
  scope.own(() => { letGo(); delete window.molisDictate; });
}

export function pageVoice(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, visible: () => boolean, consumeGesture: FrameGestureCheck): (message: VoiceUp) => void {
  let open: { call: number; box: FrameBox | null; inserted?: (taken: boolean) => void; strip?: VoiceStrip | null } | null = null;
  const send = (message: VoiceDown) => { if (scope.alive) port.postMessage(message satisfies FrameDown); };
  const close = () => { const last = open; open = null; last?.strip?.close(); };
  scope.own(close);
  scope.whenVisible(() => close);
  return message => {
    if (!isSafePositiveId(message.call)) return;
    if (message.type !== "voice-open") {
      if (open?.call !== message.call) return;
      if (message.type === "voice-close") close();
      else if (message.type === "voice-inserted") open.inserted?.(message.taken === true);
      else { open.box = validBox(message.box) ? message.box : null; open.strip?.settle(); }
      return;
    }
    const { call } = message;
    close();
    if (!validBox(message.box) || !scope.visible || !visible() || frame.hidden || !consumeGesture(message.credential, { requireFocus: true, requirePress: true })) { send({ type: "voice-done", call }); return; }
    const mine = open = { call, box: message.box } as NonNullable<typeof open>;
    void window.molisVoiceStrip?.({
      mark: () => send({ type: "voice-mark", call }),
      insert: (text, here) => new Promise(taken => { mine.inserted = taken; send({ type: "voice-insert", call, text, here }); }),
      place: () => { const at = frame.getBoundingClientRect(); return mine.box && { left: at.left + mine.box.x, top: at.top + mine.box.y, width: mine.box.width, height: mine.box.height }; },
      done: () => { if (open === mine) open = null; send({ type: "voice-done", call }); },
    }).then(strip => { if (open === mine) mine.strip = strip; else strip?.close(); });
  };
}
