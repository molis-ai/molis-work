// Only an invalidation crosses windows. Each visible page asks the Host for current consent.
const changed = "molis-work:usage-changed";
const channel = (() => {
  try { return new BroadcastChannel(changed); }
  catch { return null; } // The Host also emits `platform("observation")` over `/api/events` and is checked on focus.
})();

export function invalidateUsage(): void {
  document.dispatchEvent(new Event(changed));
  channel?.postMessage(null);
}

export function watchUsage(refresh: () => void, signal: AbortSignal): void {
  if (signal.aborted) return;
  document.addEventListener(changed, refresh, { signal });
  channel?.addEventListener("message", refresh, { signal });
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) {
      if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "observation")) refresh();
    },
  });
  if (stream) signal.addEventListener("abort", () => stream.close(), { once: true });
}
