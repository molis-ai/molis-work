import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";

/** CUI-03 / Decision 63: WebKit may emit candidate-confirming Return up to 500ms after compositionend. */
const IME_TAIL_MS = 500;

export interface ImeGuard {
  start(target: EventTarget | null): void;
  end(target: EventTarget | null, timeStamp?: number): void;
  isComposing(target: EventTarget | null): boolean;
  isProtected(target: EventTarget | null): boolean;
  /** Returns true while composing or on a plain Enter within 500ms after compositionend; clears tail otherwise. */
  isTailEnter(event: Pick<KeyboardEvent, "target" | "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode" | "timeStamp">): boolean;
}

export function createImeGuard(): ImeGuard {
  const active = new WeakSet<EventTarget>();
  const endedAt = new WeakMap<EventTarget, number>();
  const endedStamp = new WeakMap<EventTarget, number>();

  const recentWall = (target: EventTarget): boolean => {
    const at = endedAt.get(target);
    return at !== undefined && Date.now() - at < IME_TAIL_MS;
  };

  return {
    start(target) {
      if (!target) return;
      active.add(target);
      endedAt.delete(target);
      endedStamp.delete(target);
    },
    end(target, timeStamp) {
      if (!target) return;
      active.delete(target);
      endedAt.set(target, Date.now());
      if (typeof timeStamp === "number") endedStamp.set(target, timeStamp);
      else endedStamp.delete(target);
    },
    isComposing(target) {
      return Boolean(target && active.has(target));
    },
    isProtected(target) {
      return Boolean(target && (active.has(target) || recentWall(target)));
    },
    isTailEnter(event) {
      const target = event.target;
      if (composing(event) || (target && active.has(target))) return true;
      if (!target) return false;
      const stamp = endedStamp.get(target);
      const recent = typeof event.timeStamp === "number" && stamp !== undefined
        ? event.timeStamp >= stamp && event.timeStamp - stamp < IME_TAIL_MS
        : recentWall(target);
      if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && recent) return true;
      endedAt.delete(target);
      endedStamp.delete(target);
      return false;
    },
  };
}
