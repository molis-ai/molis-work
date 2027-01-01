import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";

export function sideToolKeys(event: KeyboardEvent) {
  if (event.repeat || composing(event)) return;
  return `${event.metaKey || event.ctrlKey ? "Mod+" : ""}${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${String(event.code).replace(/^Key/, "")}`;
}

export function bindToolKeys(keys: string[]) {
  if (window.top === window) return;
  addEventListener(
    "keydown",
    (event) => {
      const chord = sideToolKeys(event);
      if (!chord || !keys.includes(chord)) return;
      event.preventDefault();
      try {
        window.top!.postMessage({ type: "molis:side-key", keys: chord }, location.origin);
      } catch {
        /* A shell from another origin cannot hear it. */
      }
    },
    true,
  );
}
