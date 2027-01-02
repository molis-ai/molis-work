import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { isConnectionLoginUrl } from "../../connection-need-card.js";
import type { Session, Api, Card } from "./types.js";

type Connection = { state: "link"; html?: never; setup?: never } | {
  state: "prepared" | "pending" | "connected" | "cancelled";
  html: string;
  setup?: { service_id: string; display_name: string; setup_id: string; connection_id?: string; generation?: string };
};
interface Options {
  api: Api;
  thread: HTMLElement;
  session: Session;
}

export function createConnection({ api, thread, session }: Options) {
  const watching = new Set<() => void>();
  const reset = () => { for (const stop of watching) stop(); };
  session.signal.addEventListener("abort", reset, { once: true });
  const connectionCard = (mount: HTMLElement, work: AssistantWork, card: Card) => {
    if (mount.dataset.bound !== undefined) return; mount.dataset.bound = "";
    const path = "/works/" + encodeURIComponent(work.work_id) + "/cards/" + encodeURIComponent(card.card_id) + "/connection";
    const KEY = "[data-connection-need-key]";

    let state: Connection | null = null, timer = 0, busy = false, drawn = "";
    const gone = () => { watching.delete(gone); clearTimeout(timer); window.removeEventListener("focus", focused); document.removeEventListener("visibilitychange", shown); };
    const show = (next: Connection) => {
      state = next; clearTimeout(timer);
      if (session.signal.aborted || !mount.isConnected) { gone(); return; }
      mount.hidden = next.state === "link";
      if (next.state === "link") { gone(); return; }
      mount.dataset.stage = next.state === "connected" || next.state === "cancelled" ? "line" : next.state;
      if (next.html !== drawn) {
        const held = mount.contains(document.activeElement) && document.activeElement as HTMLElement, typed = mount.querySelector<HTMLInputElement>(KEY)?.value || "";
        drawn = mount.innerHTML = next.html;
        const key = mount.querySelector<HTMLInputElement>(KEY); if (key) key.value = typed;
        if (held) (mount.querySelector<HTMLElement>(held.matches(KEY) ? KEY : "[data-framed-control='" + held.dataset.framedControl + "']") || mount.querySelector<HTMLElement>("[tabindex='-1'],[data-framed-control]"))?.focus({ preventScroll: true });
      }
      if (next.state === "pending") { watching.add(gone); window.addEventListener("focus", focused); timer = window.setTimeout(tick, 2000); } else gone();
    };
    const read = () => api<Connection>(path).then(show, () => show({ state: "link" }));
    const tick = () => { if (!mount.isConnected) gone(); else if (document.hidden) document.addEventListener("visibilitychange", shown); else read(); };
    const shown = () => { if (document.hidden) return; document.removeEventListener("visibilitychange", shown); tick(); };
    const focused = () => { if (!mount.isConnected) gone(); else if (state && state.state === "pending") read(); };
    const say = (text: string, error?: unknown) => {
      const note = mount.querySelector<HTMLElement>(".connection-need-area__note");
      if (!note) return;
      molisWorkRequest.show(note, error, text);
      note.classList.add("is-error");
    };
    const failed = globalThis.t.text("workbench.assistant-connection.not-connected-nothing-changed-here-can-try-again");
    const settings = (sub: string, body: object, method?: "PATCH") => molisWorkRequest<{ authorization_url: string }>("/api/settings/connectors/" + sub, { method: method || "POST", body, fallback: failed, signal: session.signal });
    mount.addEventListener("click", async (event) => {
      const control = (event.target as Element).closest<HTMLElement>("[data-framed-control]");
      if (!control || !event.isTrusted || busy || !state || !state.html) return;
      const step = control.dataset.framedControl, setup = state.setup, external = globalThis.molisWorkOpenExternalUrl;
      const popup = step === "connect" && !external ? window.open("", "_blank") : null; if (popup) popup.opener = null;
      const input = mount.querySelector<HTMLInputElement>(KEY);
      if (input) input.readOnly = true;
      busy = true; mount.setAttribute("aria-busy", "true");
      try {
        if (step === "cancel") show(await api<Connection>(path, "POST", { step: "cancel" }));
        else if (step === "connect" && setup) {
          const started = await settings("methods/oauth/start", { service_id: setup.service_id, display_name: setup.display_name, setup_id: setup.setup_id, ...(setup.connection_id ? { connection_id: setup.connection_id } : {}) });
          if (session.signal.aborted || !mount.isConnected) { popup?.close(); return; }
          const url = started.authorization_url;
          if (!isConnectionLoginUrl(url)) throw new Error(globalThis.t.text("workbench.assistant-connection.service-returned-invalid-authorization-address-please-retry"));
          if (external) await external(url); else if (popup && !popup.closed) popup.location.replace(url);
          else { say(globalThis.t.text("workbench.assistant-connection.browser-blocked-new-window-allow-pop-ups-then")); return; }
          await read();
        } else if (step === "save" && setup) {
          const token = input ? input.value.trim() : "";
          if (!token) { input?.focus(); return; }
          await (setup.connection_id ? settings("connections/" + encodeURIComponent(setup.connection_id), { token, setup_id: setup.setup_id }, "PATCH")
            : settings("connections", { service_id: setup.service_id, display_name: setup.display_name, token, setup_id: setup.setup_id, generation: setup.generation }));
          await read();
        }
      } catch (error) { popup?.close(); say(failed, error); }
      finally {
        if (input) input.readOnly = false;
        busy = false; mount.removeAttribute("aria-busy");
      }
    });
    void read();
  };
  // 继续接入 opens the connections page for the work shown here and waits for the authorization the host named on the link
  // (specs/draft-and-return §2.3): the settings close onto this work once it is connected. Only where the settings open in place (the
  // settings directory with its return bar); elsewhere (Home with no project) the link goes where it points, by mouse or keyboard (ASC-23).
  thread.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href][data-return-setup]");
    if (!link || !session.curId || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (!document.querySelector("[data-work-line-slot] [data-return-bar]")) return;
    event.preventDefault();
    document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: link.href, from: { kind: "assistant", work_id: session.curId }, need: { kind: "setup", authorization_id: link.dataset.returnSetup } } }));
  });

  return { connectionCard, reset };
}
