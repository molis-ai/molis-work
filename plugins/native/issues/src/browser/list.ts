import type { IssueListResult } from "../store.js";
import { afterPress, createImeGuard, isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, escapeHtml as esc, formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { issueNoteText } from "./note.js";
import type { IssuesPage, IssueSummary, Pending } from "./types.js";

const t = globalThis.t;

const KIND_KEYS: Record<string, string> = { bug: "issues.kind.bug", experience: "issues.kind.experience", feature: "issues.kind.feature" };

export const kindLabel = (type: string) => KIND_KEYS[type] ? t.text(KIND_KEYS[type]!) : type;

const MINUTE_MS = 60_000;

/**
 * Where a capture that is not a record yet stands, as its row shows it: on its way, the person's turn (Issue asked a question or left
 * the type to them) or held as a draft Issue could not name. Only the person's turn takes amber (DESIGN.md「Current」); a capture
 * that could not be named is a draft waiting to be saved, said in the quiet ring.
 */
type Wait = "organizing" | "ask" | "held";
const RINGS: Record<Wait, string> = { organizing: "running", ask: "answer", held: "unsaved" };
const waitOf = (item: Pending): Wait => item.state !== "attention" ? "organizing" : item.kind === "question" || item.kind === "pick" ? "ask" : "held";

/** The list: the person's captures that are still on their way, then their saved records, newest first. */
export function installList(page: IssuesPage): void {
  const { el, state, host, mac, scope } = page;
  const when = (iso: string) => {
    const date = new Date(iso), now = new Date();
    const minutes = Math.round((now.getTime() - date.getTime()) / MINUTE_MS), today = new Date(now).setHours(0, 0, 0, 0);
    const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
    const time = dateArg(iso, "time");
    return minutes < 1 ? t.text("issues.when.now") : minutes < 60 ? t.text("issues.when.minutes-ago", { count: minutes })
      : date.getTime() >= today ? t.text("issues.when.today", { time }) : date.getTime() >= yesterday.getTime() ? t.text("issues.when.yesterday", { time })
      : formatDirectoryDate(iso, t);
  };
  // A saved row is a record that opens on its own (`ui.search_row`, the object tabs); a capture's row opens only here.
  const row = (id: string, title: string, meta: string, wait?: Wait) =>
    '<li><button type="button" class="issues-row" data-issue-id="' + esc(id) + '"' + (wait ? ' data-state="' + wait + '"' : " data-issue-saved")
    + ">" + (wait ? '<span data-mw-state="' + RINGS[wait] + '" aria-hidden="true"></span>' : "")
    + "<span><strong>" + esc(title) + "</strong><small>" + esc(meta) + "</small></span></button></li>";
  const savedRow = (issue: IssueSummary) => row(issue.id, issue.title, [kindLabel(issue.type), when(issue.created_at), issue.context?.page?.title?.split(" · ")[0],
    issue.image_count ? t.text("issues.list.shot-count", { count: issue.image_count }) : ""].filter(Boolean).join(" · "));
  const pendingRow = (item: Pending) => {
    const wait = waitOf(item);
    const missing = item.missingShots && !item.text.trim() && !item.images.length;
    const title = item.text.trim() || (missing ? t.text("issues.capture.unfinished-shots") : t.text("issues.list.shot-count", { count: item.images.length }));
    return row(item.id, title, wait === "organizing" ? t.text("issues.list.organizing") : issueNoteText(item.note, item.missingShots && !missing), wait);
  };

  const recent = el.root.querySelector<HTMLElement>(".issues-recent");
  const filter = recent?.querySelector<HTMLInputElement>("[data-issue-filter]");
  const find = recent?.querySelector<HTMLButtonElement>("[data-issue-find]");
  const resetFilter = () => {
    if (!filter) return;
    filter.hidden = true;
    filter.value = "";
    find?.setAttribute("aria-expanded", "false");
  };
  const matchRows = () => {
    if (!filter || !recent) return;
    const empty = !state.pending.length && !state.rows.length;
    recent.hidden = empty;
    if (empty) resetFilter();
    else if (filter.hidden && filter.value) filter.value = "";
    const query = filter.hidden ? "" : filter.value.trim().toLocaleLowerCase();
    let matched = false;
    for (const button of el.list.querySelectorAll<HTMLButtonElement>(".issues-row")) {
      const show = !query || (button.textContent ?? "").toLocaleLowerCase().includes(query);
      button.parentElement!.hidden = !show;
      if (show) matched = true;
    }
    recent.querySelector<HTMLElement>("[role=status]")!.hidden = matched || !query;
  };
  const toggleFilter = () => {
    if (!filter || !find) return;
    filter.hidden = !filter.hidden;
    find.setAttribute("aria-expanded", String(!filter.hidden));
    if (filter.hidden) { filter.value = ""; matchRows(); find.focus(); }
    else filter.focus();
  };
  const filterIme = createImeGuard();
  if (filter) filterIme.bind(filter, scope.signal);
  find?.addEventListener("click", toggleFilter, { signal: scope.signal });
  filter?.addEventListener("input", matchRows, { signal: scope.signal });
  filter?.addEventListener("keydown", event => {
    if (event.key === "Escape" && !filterIme.isActive(event)) { event.preventDefault(); event.stopPropagation(); toggleFilter(); }
  }, { signal: scope.signal });

  page.listSettled = afterPress(target => el.list.contains(target) || page.$("more").contains(target), scope.signal);
  let unread: { readonly error: unknown } | null = null;
  const drawRows = () => {
    const focused = el.list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.issueId : undefined;
    el.list.removeAttribute("aria-busy");
    const held = new Set(state.pending.map(item => item.id));
    el.list.innerHTML = state.pending.map(pendingRow).join("")
      // Where it was written (the place before the project) tells two short titles apart at a glance.
      + state.rows.filter(row => !held.has(row.id)).map(savedRow).join("")
      || '<li class="issues-empty">' + esc(t.text("issues.list.empty", { keys: mac ? "⌘⇧I" : "Ctrl+Shift+I" })) + "</li>";
    // Keep interactive diagnostics outside the row button.
    state.pending.forEach((item, index) => {
      if (!item.failure) return;
      const detail = document.createElement("small");
      detail.className = "issues-meta";
      molisWorkRequest.show(detail, item.failure, t.text(stepOf(item.failure) === "check_result" ? "issues.error.lost-write" : "issues.error.failed"), {
        check_result: () => page.run(() => page.checkCapture(item)),
      });
      el.list.children[index]?.append(detail);
    });
    if (state.fresh && filter) resetFilter();
    matchRows();
    page.$("more").hidden = !state.next;
    const count = el.list.closest("[data-issue-root]")?.querySelector<HTMLElement>("[data-issue-count]");
    // How many there are is known once the last of them is read.
    if (count) count.textContent = unread || state.next || !state.rows.length ? "" : String(state.rows.length);
    drawUnread();
    if (focused) (el.list.querySelector<HTMLElement>(`[data-issue-id="${CSS.escape(focused)}"]`) ?? el.desc).focus({ preventScroll: true });
    // What was just written, or just became a record, lands once where it now is.
    if (state.fresh) window.molisCraft?.land(el.list.querySelector(`[data-issue-id="${CSS.escape(state.fresh)}"]`));
    state.fresh = null;
  };
  page.render = () => {
    // The shell marks this tool while a capture is on its way or needs the person, also when the panel is closed.
    const status = state.pending.some((item) => item.state === "attention") ? "attention" : state.pending.length ? "busy" : "";
    if (status !== state.reported) { state.reported = status; host.status?.(status); }
    page.remember();
    page.listSettled(drawRows);
  };
  // Why the list could not be read, over the rows there are or in their place. Over them it moves them too, so it waits with them.
  const drawUnread = () => {
    const listError = page.$("list-error"), listed = state.pending.length + state.rows.length > 0;
    listError.hidden = !unread || !listed;
    listError.replaceChildren();
    if (!unread) return;
    const steps = { retry: () => void page.refreshList(scope.signal) };
    if (listed) { molisWorkRequest.show(listError, unread.error, t.text("issues.list.read-failed"), steps); return; }
    el.list.removeAttribute("aria-busy");
    const line = document.createElement("li");
    line.className = "issues-empty";
    molisWorkRequest.show(line, unread.error, t.text("issues.list.read-failed"), steps);
    el.list.replaceChildren(line);
    page.$("more").hidden = true;
  };
  const readPage = (cursor: string | null, signal: AbortSignal) =>
    page.api<IssueListResult>(cursor === null ? "list" : "list?cursor=" + encodeURIComponent(cursor), undefined, signal);

  // Serialize a person's “Load more” with refreshes. A local save or undo can still finish during a read.
  let reading = Promise.resolve();
  const load = (signal: AbortSignal, mode: "refresh" | "more", read: (rows: IssueSummary[]) => Promise<IssueListResult | undefined>) => {
    const done = reading.then(async () => {
      while (!signal.aborted) {
        const rows = state.rows;
        const result = await read(rows);
        scope.assertCurrent(signal);
        if (!result) return;
        if (rows !== state.rows) continue;
        state.rows = [...result.items];
        state.next = result.next_cursor;
        state.pending = state.pending.filter(item => !item.restored || item.edited?.length || state.current === item || !state.rows.some(saved => saved.id === item.id));
        if (mode === "refresh") unread = null;
        page.render();
        return;
      }
    });
    reading = done.catch(() => undefined);
    return done;
  };
  let more: Promise<void> | undefined;
  page.loadMore = () => more ??= load(scope.signal, "more", async rows => {
    if (state.next === null) return;
    const result = await readPage(state.next, scope.signal);
    return { items: [...rows, ...result.items], next_cursor: result.next_cursor };
  }).finally(() => { more = undefined; });

  // Reread only as far as the person has paged. The owner supplies both the order and each continuation.
  const readWindow = async (count: number, signal: AbortSignal): Promise<IssueListResult> => {
    const items: IssueSummary[] = [];
    let cursor: string | null = null;
    do {
      const result = await readPage(cursor, signal);
      scope.assertCurrent(signal);
      items.push(...result.items);
      cursor = result.next_cursor;
    } while (cursor !== null && items.length < count);
    return { items, next_cursor: cursor };
  };
  page.refreshList = (signal, ids) => load(signal, "refresh", async rows => {
    // A single known row cannot fill a gap left by a failed refresh.
    if (unread || !ids) {
      if (filter && document.activeElement !== filter) resetFilter();
      return readWindow(rows.length, signal);
    }
    const known = new Map(rows.map(row => [row.id, row]));
    if ([...ids].some(id => !known.has(id))) return readWindow(rows.length, signal);
    // A known row needs only its summary, including when it had screenshots.
    for (const id of ids) {
      const result = await page.api<IssueListResult>("list?id=" + encodeURIComponent(id), undefined, signal);
      scope.assertCurrent(signal);
      const item = result.items[0];
      if (!item) known.delete(id);
      else if (item.created_at === known.get(id)!.created_at) known.set(id, item);
      else return readWindow(rows.length, signal);
    }
    return { items: [...known.values()], next_cursor: state.next };
  }).catch((error: unknown) => {
    if (signal.aborted || !scope.alive || isAbort(error)) return;
    unread = { error };
    page.render();
  });
}
