import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, showFailure } from "../dom.js";
import { sessionTitle } from "../session-title.js";
import type { CodingWorkbenchHost } from "../workbench.js";
import { hostRequest } from "./request.js";
import type { SessionRecord } from "./shapes.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";

/** How many sessions one read brings; the person pages on from there. */
const PAGE = 50;

/** The already declared directory surface reads its own owner, with the same filter and explicit restore as the workbench. */
export function mountCodingDirectory(host: CodingWorkbenchHost): void {
  const root = host.root, lifetime = host.mountPluginClient(root);
  if (!lifetime) return;
  const list = root.querySelector<HTMLElement>("[data-coding-sessions]"), archivedButton = root.querySelector<HTMLButtonElement>("[data-coding-archived]"),
    more = root.querySelector<HTMLButtonElement>("[data-coding-archived-more]");
  if (!list || !archivedButton || !more) return;
  const notice = el("p", "", "coding-face-note"); notice.setAttribute("role", "status"); list.after(notice);
  let archived = false, rows: SessionRecord[] = [], cursor: string | null = null, generation = 0, readTicket = 0, loading = false;
  const request = <T>(path: string, method: "GET" | "PATCH" = "GET", body?: unknown, signal?: AbortSignal) =>
    hostRequest<T>(host, lifetime, path, { method, body, signal: signal ?? lifetime.signal });
  const render = () => {
    archivedButton.setAttribute("aria-pressed", String(archived));
    const needle = root.querySelector<HTMLInputElement>("[data-coding-search]")?.value.trim().toLocaleLowerCase() ?? "";
    const filter = root.querySelector<HTMLElement>("[data-coding-filter][aria-pressed=true]")?.dataset.codingFilter ?? "all";
    const visible = rows.filter(row => sessionTitle(row).toLocaleLowerCase().includes(needle)
      && (archived || filter === "all" || filter === "running" && row.state === "running" || filter === "needs-you" && ["paused", "waiting-answer", "waiting-approval", "failed", "reconcile-required"].includes(row.state)));
    list.replaceChildren();
    for (const session of visible) {
      const incomplete = !session.archived && session.execution_state === "archived", restoring = archived || incomplete;
      const row = el("div", "", "mw-dir-row-wrap"), link = el("a", "", "mw-dir-row mw-dir-row--meta coding-session-row");
      link.href = "#session-" + encodeURIComponent(session.session_id); link.dataset.codingSession = session.session_id;
      const shownTitle = sessionTitle(session);
      const title = el("strong", shownTitle, "coding-session-title"); title.title = shownTitle;
      const copy = el("span", "", "mw-dir-row__copy"); copy.append(title);
      if (incomplete || session.runtime_session_id && session.execution_state === null) copy.append(el("small", uiText.text(incomplete ? "coding.session.lifecycle-incomplete" : "coding.session.lifecycle-unavailable"), "coding-session-state"));
      link.append(copy); row.append(link);
      const label = uiText.text(restoring ? "coding.session.restore" : "coding.context.archive");
      const change = el("button", restoring ? "↩" : "↓", "mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only"); change.type = "button";
      change.setAttribute("aria-label", label); change.title = label;
      if (restoring) change.dataset.codingRestore = session.session_id; else change.dataset.codingDirectoryArchive = session.session_id;
      row.append(change);
      list.append(row);
    }
    if (!visible.length) list.append(el("p", needle ? uiText.text("coding.directory.no-match") : uiText.text("coding.directory.empty"), "mw-empty"));
    more.hidden = cursor === null; more.disabled = loading;
  };
  /** The first page, the next one (`append`), or on a refresh the rows already shown, in one read so the list keeps its length. */
  const read = async (append = false, signal?: AbortSignal) => {
    const ticket = ++readTicket, started = generation; loading = true;
    try {
      const value = await request<Page<SessionRecord>>("/sessions?archived=" + archived + "&page_size=" + (append ? PAGE : Math.max(PAGE, rows.length))
        + (append && cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), "GET", undefined, signal);
      lifetime.assertCurrent(signal);
      if (started !== generation || ticket !== readTicket) return;
      rows = append ? [...rows, ...value.items] : [...value.items]; cursor = value.next_cursor; notice.textContent = ""; render();
    } finally { if (ticket === readTicket) { loading = false; more.disabled = false; } }
  };
  const fail = (error: unknown) => {
    const reread = () => { if (lifetime.alive && !loading) void read().catch(fail); };
    if (lifetime.alive) showFailure(notice, error, undefined, { check_result: reread });
  };
  const failedRead = (error: unknown) => {
    if (lifetime.alive) showFailure(notice, error, undefined, { retry: () => void read().catch(failedRead) });
  };
  /** Archives or restores a session at once; archiving is restorable, so the toast offers it back (BP coding archive without confirm). */
  const change = async (id: string, archive: boolean) => {
    await request("/sessions/" + encodeURIComponent(id), "PATCH", { archive }); await read();
    if (!archive) { notice.textContent = uiText.text("coding.session.restored"); return; }
    notice.textContent = "";
    host.showToast(uiText.text("coding.session.archived"), { undo: () => { if (lifetime.alive) void change(id, false).catch(fail); } });
  };
  lifetime.listen(root, "click", event => {
    const mouse = event as MouseEvent, target = (event.target as Element | null)?.closest<HTMLElement>("button,a");
    if (!target) return;
    const action = async () => {
      if (target === archivedButton) { archived = !archived; generation++; rows = []; await read(); }
      else if (target === more) await read(true);
      else if (target.dataset.codingRestore || target.dataset.codingDirectoryArchive) {
        const archive = Boolean(target.dataset.codingDirectoryArchive), id = target.dataset.codingRestore ?? target.dataset.codingDirectoryArchive!;
        target.setAttribute("disabled", "");
        try { await change(id, archive); }
        finally { target.removeAttribute("disabled"); }
      } else if (target.dataset.codingSession) {
        event.preventDefault(); const session = rows.find(row => row.session_id === target.dataset.codingSession);
        const shownTitle = session ? sessionTitle(session) : undefined;
        if ((mouse.metaKey || mouse.ctrlKey) && host.openBeside) host.openBeside(CODING_PLUGIN_ID, target.dataset.codingSession, shownTitle);
        else host.openItem?.(CODING_PLUGIN_ID, target.dataset.codingSession, shownTitle);
      } else if (target.dataset.codingFilter) {
        root.querySelectorAll("[data-coding-filter]").forEach(button => button.setAttribute("aria-pressed", String(button === target))); render();
      } else if (target.hasAttribute("data-coding-search-toggle")) {
        const query = root.querySelector<HTMLElement>("[data-coding-query]"); if (query) { query.hidden = !query.hidden; target.setAttribute("aria-expanded", String(!query.hidden)); }
      } else if (target.hasAttribute("data-coding-new")) host.openPlugin?.(CODING_PLUGIN_ID);
      else if (target.dataset.codingFace) host.openPlugin?.(CODING_PLUGIN_ID);
    };
    void action().catch(fail);
  });
  const search = root.querySelector("[data-coding-search]"); if (search) lifetime.listen(search, "input", render);
  // Changes arrive as the Host's notices; coming back into view reads again too (the view's `refresh` in the Manifest).
  const unsubscribe = host.onRefresh?.(({ signal }) => read(false, signal).catch(error => { if (!signal.aborted) failedRead(error); }));
  if (unsubscribe) lifetime.own(unsubscribe);
  void read().catch(failedRead);
}
