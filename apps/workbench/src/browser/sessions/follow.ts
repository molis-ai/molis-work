import type { ExternalSessionFollowView, ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { toastFailure } from "../browser-utils.js";
import { sessionsApi } from "./detail-view.js";

const uiText = globalThis.t;

interface Options {
  readonly detailEl: HTMLElement;
  row(): ExternalSessionRow | null;
  toast(message: string): void;
  readonly signal?: AbortSignal;
}

/** The menu's word on following: whose task board has the session, or would get it. It is read when the menu opens. */
export function createSessionFollow({ detailEl, row, toast, signal }: Options) {
  let view: ExternalSessionFollowView | null = null, reading: AbortController | null = null;
  const button = () => detailEl.querySelector<HTMLButtonElement>("[data-session-follow]");

  function paint(problem?: string): void {
    const el = button(), at = row();
    if (!el || !at) return;
    const known = view?.session_key === at.session_key ? view : null, place = known?.on ?? known?.offered;
    el.disabled = !place;
    el.setAttribute("aria-busy", String(!known && !problem));
    el.querySelector("[data-follow-label]")!.textContent = uiText.text(known?.on ? "workbench.sessions.follow.stop" : "workbench.sessions.follow.start");
    el.querySelector("small")!.textContent = problem ?? (!known ? "" : place ? uiText.text("workbench.sessions.follow.place", { title: place.title })
      : uiText.text(at.attribution.state === "unfiled" ? "workbench.sessions.follow.unfiled" : "workbench.sessions.follow.no-conversation"));
  }

  async function read(): Promise<void> {
    const session_key = row()?.session_key;
    if (!session_key) return;
    reading?.abort();
    const mine = reading = new AbortController();
    paint();
    try {
      const next = await sessionsApi.follow({ session_key }, mine.signal);
      if (reading === mine) { view = next; paint(); }
    } catch { if (reading === mine) paint(uiText.text("workbench.sessions.read-failed")); }
  }

  async function press(): Promise<void> {
    if (!view) return;
    const { session_key, on } = view, el = button();
    reading?.abort();
    if (el) el.disabled = true;
    try {
      view = await sessionsApi.followSet({ session_key, follow: !on });
      toast(view.on ? uiText.text("workbench.sessions.follow.started", { title: view.on.title.slice(0, UI_ITEM_TITLE_LIMIT) }) : uiText.text("workbench.sessions.follow.stopped"));
    } catch (error) { toastFailure(error, uiText.text("workbench.sessions.read-failed")); }
    paint();
  }

  // `toggle` does not bubble.
  detailEl.addEventListener("toggle", event => {
    if ((event.target as Element).matches(".sessions-menu[open]")) void read();
  }, { capture: true, signal });
  detailEl.addEventListener("click", event => { if ((event.target as Element).closest("[data-session-follow]")) void press(); }, { signal });
  signal?.addEventListener("abort", () => reading?.abort());
}
