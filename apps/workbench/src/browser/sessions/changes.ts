// Only invalidations cross windows. Each workbench asks its own Host for the current scope.
const channel = (() => {
  if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function") return null;
  try { return new window.BroadcastChannel("molis-work:sessions-changed"); }
  catch { return null; } // Recheck when the page regains focus, including after a suspended webview resumes.
})();

type SessionChange = "scope" | { kind: "permit"; projectId: string };

export function announceSessionWrite<T>(change: SessionChange, result: T): T {
  channel?.postMessage(change);
  return result;
}

export function watchSessionChanges(signal: AbortSignal | undefined, projectId: string, recheck: () => void, clear: (scope: boolean) => void) {
  channel?.addEventListener("message", event => {
    const change: SessionChange = event.data;
    if (change === "scope") clear(true);
    else if (change?.kind === "permit" && change.projectId === projectId) clear(false);
  }, { signal });
  window.addEventListener("focus", recheck, { signal });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) recheck(); }, { signal });
}
