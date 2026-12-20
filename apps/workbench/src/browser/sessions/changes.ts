// Only invalidations cross windows. Each workbench asks its own Host for the current scope.
const channel = (() => {
  if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function") return null;
  try { return new window.BroadcastChannel("molis-work:sessions-changed"); }
  catch { return null; } // Recheck when the page regains focus, including after a suspended webview resumes.
})();

export function announceSessionWrite<T>(kind: "scope" | "permit", result: T): T {
  channel?.postMessage(kind);
  return result;
}

export function watchSessionChanges(signal: AbortSignal | undefined, recheck: () => void, clear: (scope: boolean) => void) {
  channel?.addEventListener("message", event => {
    if (event.data === "scope" || event.data === "permit") clear(event.data === "scope");
  }, { signal });
  window.addEventListener("focus", recheck, { signal });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) recheck(); }, { signal });
}
