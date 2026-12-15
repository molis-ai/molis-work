export function bindToolKeys(keys: string[]) {
  if (window.top === window) return;
  addEventListener(
    "keydown",
    (event) => {
      const chord =
        (event.metaKey || event.ctrlKey ? "Mod+" : "") +
        (event.shiftKey ? "Shift+" : "") +
        (event.altKey ? "Alt+" : "") +
        String(event.code).replace(/^Key/, "");
      if (event.repeat || event.isComposing || !keys.includes(chord)) return;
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
