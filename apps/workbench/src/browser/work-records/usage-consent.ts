// Only an invalidation crosses windows. Each visible page asks the Host for current consent.
const changed = "molis-work:usage-changed";
const channel = (() => {
  try { return new BroadcastChannel(changed); }
  catch { return null; } // The Host is also checked on focus, while visible and before showing results.
})();

export function invalidateUsage(): void {
  document.dispatchEvent(new Event(changed));
  channel?.postMessage(null);
}

export function watchUsage(refresh: () => void, signal: AbortSignal): void {
  document.addEventListener(changed, refresh, { signal });
  channel?.addEventListener("message", refresh, { signal });
}
