import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

export function childCopy(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): (text: string) => Promise<void> {
  let sequence = 0;
  const pending = new Map<number, { resolve(): void; reject(error: Error): void }>();
  scope.own(() => { for (const entry of pending.values()) entry.reject(new Error("View closed")); pending.clear(); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "copied") return;
    const entry = pending.get(event.data.id); if (!entry) return;
    pending.delete(event.data.id);
    if (event.data.error) entry.reject(new Error(event.data.error)); else entry.resolve();
  });
  return text => new Promise<void>((resolve, reject) => {
    if (!scope.alive) { reject(new Error("View closed")); return; }
    const id = ++sequence; pending.set(id, { resolve, reject });
    const credential = takeCredential?.();
    port.postMessage({ type: "copy", id, text, ...(credential ? { credential } : {}) } satisfies FrameUp);
  });
}

/** A page can copy text after an actual interaction; it never receives clipboard read access. */
export async function copyFromPage(port: MessagePort, message: Extract<FrameUp, { type: "copy" }>, consumeGesture: FrameGestureCheck = fallbackGestureCheck): Promise<void> {
  try {
    if (typeof message.text !== "string" || message.text.length > 2_000_000 || !consumeGesture(message.credential)) throw new Error(uiText.text("workbench.plugin-frame.retry-copy"));
    await navigator.clipboard.writeText(message.text);
    port.postMessage({ type: "copied", id: message.id } satisfies FrameDown);
  } catch (error) { port.postMessage({ type: "copied", id: message.id, error: error instanceof Error ? error.message : uiText.text("workbench.plugin-frame.copy-failed") } satisfies FrameDown); }
}

/** The frame can open a blank workbench field. It cannot supply its value or submit it. */
export function childMaterialPaste(port: MessagePort, scope: FrameScope) {
  let id = 0, pending: ((text: string | null) => void) | undefined;
  scope.own(() => { pending?.(null); pending = undefined; });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const answer = event.data;
    if (answer.type !== "material-pasted" || answer.id !== id) return;
    pending?.(answer.text); pending = undefined;
  });
  return () => new Promise<string | null>(resolve => {
    if (!scope.alive || pending) { resolve(null); return; }
    pending = resolve;
    port.postMessage({ type: "material-paste", id: ++id } satisfies FrameUp);
  });
}
