import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { Host, Session, Api } from "./types.js";

interface Options {
  paintSum: () => void;
  session: Session;
  api: Api;
  host: Host;
  getWork: () => AssistantWork | null;
  reload: () => Promise<void>;
  poll: () => void;
}

export function createBrowserHandback({ paintSum, session, api, host, getWork, reload, poll }: Options) {
  // The side panel's browser: the person took it over, or handed it back to the work whose session drives it. A plugin's round is told by
  // the Host (`browserHandedBack`).
  const browserHeld = new Set<string>();
  const holderOf = (id?: string) => typeof id === "string" && id
    ? session.works.find((work) => work.session_id === id) : null;
  document.addEventListener("molis:side-browser-control", (event) => {
    const detail = (event as CustomEvent<{ session_id?: string; action?: string }>).detail || {}, holder = holderOf(detail.session_id);
    if (!holder) return;
    if (detail.action === "takeover") { browserHeld.add(holder.work_id); paintSum(); return; }
    if (detail.action !== "handback") return;
    browserHeld.delete(holder.work_id); paintSum();
    void (async () => {
      // Handing the browser back can supplement a running round or start the next one.
      // If an answer or a check is pending, acknowledge the handback locally.
      let latest = null;
      try {
        const seen = session.view && session.view.work.work_id === holder.work_id ? session.view : await api("/works/" + encodeURIComponent(holder.work_id));
        latest = seen.rounds[seen.rounds.length - 1] || null;
      } catch { host.showToast?.(globalThis.t.text("workbench.assistant-browser-handback.browser-back-assistant-when-ask-continue-will-look")); return; }
      if (latest && (latest.phase === "awaiting-input" || latest.awaiting_input.some(item => item.answerable !== false))) { host.showToast?.(globalThis.t.text("workbench.assistant-browser-handback.browser-back-assistant-still-waiting-answer-question-above")); return; }
      if (holder.state === "needs-check" || (latest && latest.phase === "reconcile-required")) { host.showToast?.(globalThis.t.text("workbench.assistant-browser-handback.browser-back-assistant-check-result-last-step-first")); return; }
      try {
        await api("/send", "POST", { work_id: holder.work_id, request_id: crypto.randomUUID(), written_by: "page", browser_returned: true, ...(latest?.run_id ? { goes_on_run: latest.run_id } : {}), text: globalThis.t.text("workbench.assistant-browser-handback.i-ve-handed-browser-back-look-page-again") });
        await reload(); poll();
      } catch (error) { host.showToast?.(error); }
    })();
  }, { signal: session.signal });
  // A surface says the person changed something there that this work may show: read the work again.
  window.addEventListener("molis:assistant-surface-changed", (event) => {
    const detail = (event as CustomEvent<{ object?: { id: string } }>).detail || {}, work = getWork();
    const id = detail.object && detail.object.id;
    if (!work || !id || !(work.executor?.kind === "plugin" && work.executor.session_id === id)) return;
    void reload().then(poll).catch(() => {});
  }, { signal: session.signal });

  return { browserHeld };
}
