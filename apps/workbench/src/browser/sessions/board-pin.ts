import type { ExternalSessionBoardView, ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { toastFailure } from "../browser-utils.js";
import { sessionsApi } from "./detail-view.js";

const uiText = globalThis.t;

interface Options {
  readonly detailEl: HTMLElement;
  row(): ExternalSessionRow | null;
  toast(message: string): void;
  readonly signal?: AbortSignal;
}

/** The menu's word on the task board: whose has the session, or would get it. It is read when the menu opens. */
export function createSessionBoardPin({ detailEl, row, toast, signal }: Options) {
  let view: ExternalSessionBoardView | null = null, reading: AbortController | null = null;
  const button = () => detailEl.querySelector<HTMLButtonElement>("[data-session-board]");

  function paint(problem?: string): void {
    const el = button(), at = row();
    if (!el || !at) return;
    const known = view?.session_key === at.session_key ? view : null, place = known?.on ?? known?.offered;
    el.disabled = !place;
    el.setAttribute("aria-busy", String(!known && !problem));
    el.querySelector("[data-board-label]")!.textContent = uiText.text(known?.on ? "workbench.sessions.board.stop" : "workbench.sessions.board.start");
    el.querySelector("small")!.textContent = problem ?? (!known ? "" : known.handed_by && !place ? uiText.text("workbench.sessions.handed-by", { title: known.handed_by.title }) : place ? uiText.text("workbench.sessions.board.place", { title: place.title })
      : uiText.text(at.attribution.state === "unfiled" ? "workbench.sessions.board.unfiled" : "workbench.sessions.board.no-conversation"));
  }

  async function read(): Promise<void> {
    const session_key = row()?.session_key;
    if (!session_key) return;
    reading?.abort();
    const mine = reading = new AbortController();
    paint();
    try {
      const next = await sessionsApi.board({ session_key }, mine.signal);
      if (reading === mine) { view = next; paint(); }
    } catch { if (reading === mine) paint(uiText.text("workbench.sessions.read-failed")); }
  }

  async function press(): Promise<void> {
    if (!view) return;
    const { session_key, on } = view, el = button();
    reading?.abort();
    if (el) el.disabled = true;
    try {
      view = await sessionsApi.boardSet({ session_key, shown: !on });
      toast(view.on ? uiText.text("workbench.sessions.board.started", { title: view.on.title }) : uiText.text("workbench.sessions.board.stopped"));
    } catch (error) { toastFailure(error, uiText.text("workbench.sessions.read-failed")); }
    paint();
  }

  // `toggle` does not bubble.
  detailEl.addEventListener("toggle", event => {
    if ((event.target as Element).matches(".sessions-menu[open]")) void read();
  }, { capture: true, signal });
  detailEl.addEventListener("click", event => { if ((event.target as Element).closest("[data-session-board]")) void press(); }, { signal });
  signal?.addEventListener("abort", () => reading?.abort());
}
