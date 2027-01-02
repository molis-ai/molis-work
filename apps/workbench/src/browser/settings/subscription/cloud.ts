import type { CloudLifecycle } from "./billing.js";

export async function lifecycle(id: string, signal: AbortSignal) {
  try {
    return await globalThis.molisWorkRequest<CloudLifecycle>("/api/sync/subscription/lifecycle?spaceId=" + encodeURIComponent(id),
      { method: "GET", headers: { "x-molis-sync-space": id }, signal });
  } catch {
    // Do not substitute zero usage or an acknowledgement when the service is unavailable.
    return undefined;
  }
}

export function lifecycleNotice(cloud: CloudLifecycle) {
  const valid = (ms: number | null): ms is number => ms !== null && Number.isSafeInteger(ms) && ms > 0 && ms <= 8_640_000_000_000_000;
  if (!valid(cloud.expiresAt) || !valid(cloud.cleanupAt) || cloud.cleanupAt <= cloud.expiresAt) return "";
  const stamp = (ms: number) => ({ kind: "date", at: new Date(ms).toISOString(), style: "datetime-with-seconds" } as const);
  const dates = { end: stamp(cloud.expiresAt), cleanup: stamp(cloud.cleanupAt) };
  if (cloud.notice === "expiring") return globalThis.t.text("workbench.subscription.cloud-expiring", dates);
  return cloud.notice === "expired" || cloud.notice === "cleanup"
    ? globalThis.t.text("workbench.subscription.cloud-expired", dates) : "";
}

/** A background tab, an obscured banner or a different account must not authorize cleanup. */
export function observeNotice(node: HTMLElement, id: string, noticeId: string, current: () => boolean) {
  let stopped = false;
  const observer = new IntersectionObserver(entries => {
    if (stopped || document.hidden || !current() || !node.isConnected || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      || !entries.some(entry => entry.intersectionRatio === 1)) return;
    const rect = node.getBoundingClientRect();
    if (!node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) return;
    stop();
    void globalThis.molisWorkRequest("/api/sync/subscription/lifecycle/ack", {
      method: "POST", headers: { "x-molis-sync-space": id }, body: { spaceId: id, noticeId },
    }).catch(() => { /* A later visit retries the reminder. */ });
  }, { threshold: 1 });
  function refresh() { observer.disconnect(); observer.observe(node); }
  function stop() {
    stopped = true;
    observer.disconnect();
    document.removeEventListener("visibilitychange", refresh);
  }
  document.addEventListener("visibilitychange", refresh);
  refresh();
  return stop;
}
