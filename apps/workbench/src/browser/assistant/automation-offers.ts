import { AUTOMATION_OFFER_INTERVAL_MS } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import type { Host } from "./types.js";

/** The Assistant's own look for what a project could automate, whose card stands under 「建议」 (`suggestions/loader.ts`): soon after the page opens, then when the person comes back or the board moved, at most once an interval. */
export function watchAutomationOffers(host: Host, island: HTMLElement, signal: AbortSignal) {
  let looking = false, lastLookAt = 0, lastOfferCursor: string | undefined;
  const look = async (force = false) => {
    if (looking || document.hidden || !island.isConnected) return;
    if (!force && lastLookAt && Date.now() - lastLookAt < AUTOMATION_OFFER_INTERVAL_MS) return;
    looking = true; lastLookAt = Date.now();
    try { const result = await molisWorkRequest<{ offered: boolean }>(host.route("/api/automation/recommendations/offer"), { method: "POST", body: {}, signal }); if (result?.offered && !signal.aborted) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh")); }
    catch { /* retry next time */ }
    finally { looking = false; }
  };
  const ended = new AbortController(), on = AbortSignal.any([signal, ended.signal]);
  const bootTimer = setTimeout(() => void look(true), 1500);
  const stop = () => { clearTimeout(bootTimer); ended.abort(); };
  document.addEventListener("visibilitychange", () => { if (!island.isConnected) stop(); else if (!document.hidden) void look(); }, { signal: on });
  document.addEventListener("molis-work:attention", event => {
    const cursor = (event as CustomEvent<{ board_cursor?: string }>).detail?.board_cursor;
    if (!island.isConnected) { stop(); return; }
    if (cursor === undefined || cursor === lastOfferCursor) return;
    lastOfferCursor = cursor; if (lastLookAt > 0) void look();
  }, { signal: on });
  signal.addEventListener("abort", stop, { once: true });
  window.addEventListener("pagehide", stop, { once: true, signal });
}
