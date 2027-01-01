import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import {
  EXTERNAL_SESSION_HISTORY_MAX,
  EXTERNAL_SESSION_LIST_DEFAULT,
  type ExternalSessionAttributionInput,
  type ExternalSessionHistoryOutput,
  type ExternalSessionRow,
  type ExternalSessionSource,
  type ExternalSessionToolSearchOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { toastFailure } from "../browser-utils.js";
import type { SessionControlPane } from "./control.js";
import type { SessionHandoffPane } from "./handoff.js";
import {
  currentProjectId,
  nextRovingTab,
  populateAttributionDialog,
  renderDetailPane,
  sessionsApi,
  type DetailViewState,
} from "./detail-view.js";

const uiText = globalThis.t;

interface Reader extends Pick<SessionsSurfaceMutable, "view" | "rows" | "droid"> {
  readonly detailEl: HTMLElement;
  detail: DetailViewState | null;
  detailSeq: number;
  sourceRead?: symbol;
  pageCursors: Array<string | null>;
  total: number;
  control?: SessionControlPane;
  handoff?: SessionHandoffPane;
}

/** A tool searches the whole source. The same visible subset drives the list, reader, organizer and actions. */
export function visibleSessions({ view, rows, droid }: Pick<SessionsSurfaceMutable, "view" | "rows" | "droid">) {
  if (!droid) return rows;
  if (view === "all") return droid.sessions;
  const project = currentProjectId();
  return droid.sessions.filter(({ attribution }) => attribution.state === "unfiled"
    ? view === "unfiled" : view === "project" && attribution.project.project_id === project);
}

export function paintReader(ctx: Reader, loading = false) {
  const rows = visibleSessions(ctx);
  const index = rows.findIndex((row) => row.session_key === ctx.detail?.row.session_key);
  const offset = ctx.droid ? 0 : (ctx.pageCursors.length - 1) * EXTERNAL_SESSION_LIST_DEFAULT;
  const answering = ctx.detailEl.querySelector<HTMLElement>("[data-session-asks] :focus");
  renderDetailPane(ctx.detailEl, ctx.detail, index < 0 ? -1 : offset + index, ctx.droid ? rows.length : ctx.total, loading);
  ctx.handoff?.drawn(ctx.detail?.row ?? null);
  ctx.control?.drawn(ctx.detail?.row ?? null);
  // Reattaching the same questions after a history refresh drops focus. Never pass it to a replacement card.
  if (answering && document.activeElement === document.body && ctx.detailEl.contains(answering)) {
    answering.focus({ preventScroll: true });
  }
}

/** Brings one entry into sight and marks it, reading the part of the record around it when that is not here; null takes the mark away. Resolves to what it says. */
export async function showEntry(ctx: Reader, position: string | null): Promise<string> {
  const node = () => {
    const index = ctx.detail?.entries.findIndex(entry => entry.position === position) ?? -1;
    return index < 0 ? null : ctx.detailEl.querySelector<HTMLElement>(".mw-transcript__log")?.children[index] as HTMLElement | undefined ?? null;
  };
  // A local hit or collapse supersedes the previous source, not a pending page of older messages.
  const source = ctx.sourceRead = Symbol();
  ctx.detailEl.querySelector("[data-shown]")?.removeAttribute("data-shown");
  if (position !== null && !node() && ctx.detail) {
    const seq = ctx.detailSeq;
    const next = await sessionsApi.history({ session_key: ctx.detail.row.session_key, from: { around: position } });
    if (source !== ctx.sourceRead || seq !== ctx.detailSeq || !ctx.detail) return "";
    // Only replacing the visible range invalidates its pagination and releases its loading state.
    ++ctx.detailSeq;
    ctx.detail = { ...ctx.detail, entries: next.entries, olderCursor: next.older_cursor, history: next, loadingEarlier: false };
    paintReader(ctx);
  }
  const found = position === null ? null : node();
  found?.setAttribute("data-shown", "true");
  found?.scrollIntoView({ block: "center" });
  return ctx.detail?.entries.find(entry => entry.position === position)?.text ?? "";
}

export async function readHistory(key: string, query: string, current: () => boolean) {
  let history = await sessionsApi.history({ session_key: key, ...(query ? { query } : {}) });
  const from = query ? null : history.session.news?.new_from;
  // More is new than one page holds: as much of it as one read gives, so the person can begin where they left off.
  if (from && current() && !history.entries.some(entry => entry.position === from)) history = await sessionsApi.history({ session_key: key, limit: EXTERNAL_SESSION_HISTORY_MAX });
  const cursors = new Set<string>();
  while (current() && query && history.search?.next_cursor && !cursors.has(history.search.next_cursor)) {
    const after = history.search.next_cursor;
    cursors.add(after);
    const next = await sessionsApi.history({ session_key: key, query, from: { after } });
    history.matches.push(...next.matches);
    history.search = next.search;
    if (next.stopped) {
      history.stopped = next.stopped;
      history.read_state = "partial";
      break;
    }
  }
  return history;
}

function hitPosition(history: ExternalSessionHistoryOutput, index: number) {
  let n = index;
  for (const { position, ranges } of history.matches) {
    if (n < ranges.length) return position;
    n -= ranges.length;
  }
  return null;
}

export async function stepHit(ctx: Reader, direction: number) {
  const detail = ctx.detail, hist = detail?.history;
  if (!detail || !hist) return;
  const total = hist.matches.reduce((n, m) => n + m.ranges.length, 0);
  if (!total) return;
  const hit = ((detail.hit ?? 0) + direction + total) % total;
  const position = hitPosition(hist, hit);
  if (!position) return;
  const seq = ++ctx.detailSeq;
  const found = { ...detail, hit, loadingEarlier: false, error: null, retry: undefined };
  if (detail.entries.some((e) => e.position === position)) ctx.detail = found;
  else {
    try {
      const next = await sessionsApi.history({ session_key: detail.row.session_key, from: { around: position } });
      if (seq !== ctx.detailSeq) return;
      ctx.detail = { ...found, entries: next.entries, olderCursor: next.older_cursor, history: { ...next, matches: hist.matches, search: hist.search } };
    } catch (error) {
      if (seq !== ctx.detailSeq) return;
      ctx.detail = {
        ...detail,
        loadingEarlier: false,
        error,
        retry: () => {
          if (seq === ctx.detailSeq) {
            ctx.detail = { ...detail, loadingEarlier: false, error: null };
            void stepHit(ctx, direction);
          }
        },
      };
    }
  }
  paintReader(ctx);
}

export function revealSearch(root: HTMLElement) {
  const bar = root.querySelector<HTMLElement>(".sessions-detail-search");
  if (!bar) return;
  bar.hidden = false;
  const field = bar.querySelector<HTMLInputElement>("[data-detail-query]")!;
  field.focus();
  field.select();
}

export function closeReaderLayer(root: HTMLElement): boolean {
  const origin = root.querySelector<HTMLElement>(".sessions-origin:not([hidden])");
  if (origin) {
    origin.hidden = true;
    root.querySelector<HTMLElement>(".sessions-detail-meta [data-detail-origin]")?.focus();
    return true;
  }
  const search = root.querySelector<HTMLElement>(".sessions-detail-search:not([hidden])");
  if (!search) return false;
  search.hidden = true;
  root.querySelector<HTMLElement>("[data-detail-find]")?.focus();
  return true;
}

/* ───────── Surface events ───────── */

export type SessionsViewMode = "project" | "all" | "unfiled";

export interface SessionsSurfaceMutable {
  control?: SessionControlPane;
  handoff?: SessionHandoffPane;
  readonly root: HTMLElement;
  readonly detailEl: HTMLElement;
  readonly droidHint: HTMLElement;
  readonly toolSelect: HTMLSelectElement;
  readonly searchInput: HTMLInputElement;
  readonly attrDialog: HTMLDialogElement;
  view: SessionsViewMode;
  toolFilter: string;
  searchQuery: string;
  rows: ExternalSessionRow[];
  droid: ExternalSessionToolSearchOutput | null;
  sources: ExternalSessionSource[];
  projects: ProjectSelection[];
  detail: DetailViewState | null;
  readonly dirtyChoices: Map<string, string>;
}

export interface SessionsClientActions {
  loadList(withSuggest?: boolean): Promise<void>;
  retryList(): Promise<void>;
  refresh(): void;
  loadPage(page: "next" | "previous", fromReader?: boolean): Promise<void>;
  searchTool(): Promise<void>;
  paintList(): void;
  openSession(sessionKey: string, query?: string): Promise<void>;
  showEntry(position: string): Promise<string>;
  clearDetail(): void;
  stepHit(direction: number): void;
  select(row: ExternalSessionRow): void;
  back(): void;
  organize(): void;
  loadEarlier(): Promise<void>;
  applyAttribution(row: ExternalSessionRow, decision: ExternalSessionAttributionInput["decision"]): Promise<void>;
  kickPoller(): void;
  toast(msg: string, isError?: boolean): void;
}

interface EventGuards {
  refreshing: boolean;
  readonly busyAttr: Set<string>;
}

function runAttributionAction(
  act: SessionsClientActions,
  guards: EventGuards,
  row: ExternalSessionRow,
  decision: Parameters<SessionsClientActions["applyAttribution"]>[1],
  control: HTMLElement,
): void {
  const button = control instanceof HTMLButtonElement ? control : null;
  if (guards.busyAttr.has(row.session_key) || button?.disabled) return;
  guards.busyAttr.add(row.session_key);
  if (button) button.disabled = true;
  void act.applyAttribution(row, decision)
    .catch((err) => toastFailure(err, uiText.text("workbench.sessions.read-failed")))
    .finally(() => {
      guards.busyAttr.delete(row.session_key);
      if (button) button.disabled = false;
    });
}

function handleSurfaceClick(ctx: SessionsSurfaceMutable, act: SessionsClientActions, guards: EventGuards, target: HTMLElement): void {
  if (target.closest("[data-session-organize]")) { act.organize(); return; }
  if (target.closest("[data-sessions-clear]")) {
    ctx.toolFilter = ctx.toolSelect.value = ctx.searchQuery = ctx.searchInput.value = "";
    ctx.droid = null;
    void act.loadList();
    ctx.searchInput.focus();
    return;
  }
  const page = target.closest<HTMLElement>("[data-sessions-page]")?.dataset.sessionsPage;
  if (page === "next" || page === "previous") { void act.loadPage(page); return; }
  const viewBtn = target.closest<HTMLElement>("[data-sessions-view]");
  if (viewBtn?.dataset.sessionsView) {
    ctx.view = viewBtn.dataset.sessionsView as SessionsViewMode;
    ctx.droid = null;
    void act.loadList();
    return;
  }
  if (target.closest("[data-sessions-retry]")) { void act.retryList(); return; }
  const refreshBtn = target.closest<HTMLButtonElement>("[data-sessions-refresh]");
  if (refreshBtn) {
    if (guards.refreshing || refreshBtn.disabled) return;
    guards.refreshing = true;
    refreshBtn.disabled = true;
    void sessionsApi.discoveryRun({}).then(() => {
      act.kickPoller();
      return act.loadList();
    })
      .catch((err) => toastFailure(err, uiText.text("workbench.sessions.read-failed")))
      .finally(() => {
        guards.refreshing = false;
        refreshBtn.disabled = false;
      });
    return;
  }
  if (target.closest("[data-sessions-droid-run]")) { void act.searchTool(); return; }
  const fileBtn = target.closest<HTMLElement>("[data-unfiled-file]");
  if (fileBtn?.dataset.unfiledFile) {
    const key = fileBtn.dataset.unfiledFile;
    const row = visibleSessions(ctx).find((r) => r.session_key === key);
    const chosen = ctx.root.querySelector<HTMLSelectElement>(`[data-unfiled-select="${CSS.escape(key)}"]`)?.value;
    if (ctx.view === "unfiled" && row?.attribution.state === "unfiled" && chosen) runAttributionAction(act, guards, row, { kind: "project", project_id: chosen }, fileBtn);
    return;
  }
  const keepBtn = target.closest<HTMLElement>("[data-unfiled-keep]");
  if (keepBtn?.dataset.unfiledKeep) {
    const row = visibleSessions(ctx).find((r) => r.session_key === keepBtn.dataset.unfiledKeep);
    if (ctx.view === "unfiled" && row?.attribution.state === "unfiled") runAttributionAction(act, guards, row, { kind: "leave_unfiled" }, keepBtn);
    return;
  }
  const rowBtn = target.closest<HTMLElement>("[data-session-key]");
  if (rowBtn?.dataset.sessionKey) {
    const row = visibleSessions(ctx).find((r) => r.session_key === rowBtn.dataset.sessionKey);
    if (row) act.select(row);
    return;
  }
  if (target.closest("[data-sessions-back]")) { act.clearDetail(); act.back(); return; }
  handleDetailClick(ctx, act, guards, target);
}

function handleDetailClick(ctx: SessionsSurfaceMutable, act: SessionsClientActions, guards: EventGuards, target: HTMLElement): void {
  if (target.closest("[data-detail-find]")) { revealSearch(ctx.detailEl); return; }
  if (target.closest("[data-detail-dismiss]")) { closeReaderLayer(ctx.detailEl); return; }
  if (target.closest("[data-detail-hit-prev], [data-detail-hit-next]")) {
    act.stepHit(target.closest("[data-detail-hit-prev]") ? -1 : 1);
    return;
  }
  if (target.closest("[data-detail-prev], [data-detail-next]") && ctx.detail) {
    const rows = visibleSessions(ctx);
    const i = rows.findIndex((r) => r.session_key === ctx.detail!.row.session_key);
    const row = rows[i + (target.closest("[data-detail-prev]") ? -1 : 1)];
    if (i >= 0 && row) act.select(row);
    else if (i >= 0 && !ctx.droid) void act.loadPage(target.closest("[data-detail-prev]") ? "previous" : "next", true);
    return;
  }
  if (target.closest("[data-detail-origin]")) {
    const origin = ctx.detailEl.querySelector<HTMLElement>(".sessions-origin")!;
    origin.hidden = !origin.hidden;
    if (!origin.hidden) origin.focus();
    return;
  }
  const copyResume = target.closest<HTMLElement>("[data-detail-copy-resume]");
  if (copyResume?.dataset.detailCopyResume) {
    void window.molisCopy!(copyResume, copyResume.dataset.detailCopyResume, { done: uiText.text("workbench.sessions.copied-command") });
    return;
  }
  const detail = ctx.detail;
  if (target.closest("[data-detail-change-attr]") && detail) {
    ctx.attrDialog.dataset.owner = ctx.root.dataset.paneTab ?? "";
    populateAttributionDialog(ctx.attrDialog, detail.row, ctx.projects);
    ctx.attrDialog.showModal();
    return;
  }
  const confirmBtn = target.closest<HTMLElement>("[data-detail-confirm-project]");
  if (confirmBtn?.dataset.detailConfirmProject && detail) {
    runAttributionAction(act, guards, detail.row, { kind: "project", project_id: confirmBtn.dataset.detailConfirmProject }, confirmBtn);
    return;
  }
  if (target.closest("[data-detail-load-earlier]")) { void act.loadEarlier(); return; }
  if (target.closest("[data-detail-retry]") && detail) {
    if (detail.retry) detail.retry();
    else void act.openSession(detail.row.session_key, detail.query);
    return;
  }
  if (target.closest("[data-detail-search-run]") && detail) {
    void act.openSession(detail.row.session_key, ctx.detailEl.querySelector<HTMLInputElement>("[data-detail-query]")?.value.trim() ?? "");
  }
}

export function bindSessionsClientEvents(ctx: SessionsSurfaceMutable, act: SessionsClientActions, signal?: AbortSignal): void {
  const guards: EventGuards = { refreshing: false, busyAttr: new Set() };
  document.addEventListener("click", (event) => {
    const node = event.target as Element;
    for (const menu of ctx.root.querySelectorAll<HTMLDetailsElement>(".sessions-menu[open]")) {
      if (!menu.querySelector("summary")?.contains(node)) menu.open = false;
    }
  }, { signal });
  ctx.root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (target) handleSurfaceClick(ctx, act, guards, target);
  });
  ctx.root.addEventListener("change", (event) => {
    const el = event.target as HTMLElement | null;
    if (el === ctx.toolSelect) {
      ctx.toolFilter = ctx.toolSelect.value;
      ctx.droid = null;
      void act.loadList();
      return;
    }
    const unfiledSel = el?.closest<HTMLSelectElement>("[data-unfiled-select]");
    if (unfiledSel?.dataset.unfiledSelect) ctx.dirtyChoices.set(unfiledSel.dataset.unfiledSelect, unfiledSel.value);
  });
  ctx.root.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest("dialog[open]")) return;
    if (event.key === "Escape") {
      const menu = ctx.root.querySelector<HTMLDetailsElement>(".sessions-menu[open]");
      if (menu) { menu.open = false; menu.querySelector("summary")?.focus(); }
      else if (ctx.root.dataset.expanded === "true") { if (!closeReaderLayer(ctx.detailEl)) { act.clearDetail(); act.back(); } }
      else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Enter" && target.hasAttribute("data-detail-query")) {
      event.preventDefault();
      const value = (target as HTMLInputElement).value.trim();
      if (ctx.detail?.query && ctx.detail.query === value) act.stepHit(event.shiftKey ? -1 : 1);
      else if (ctx.detail) void act.openSession(ctx.detail.row.session_key, value);
      return;
    }
    if (event.key === "Enter" && target === ctx.searchInput && !ctx.root.querySelector<HTMLElement>("[data-sessions-droid-bar]")?.hidden) {
      event.preventDefault();
      void act.searchTool();
      return;
    }
    const tabBtn = target.closest<HTMLButtonElement>("[data-sessions-view]");
    const next = tabBtn && nextRovingTab([...ctx.root.querySelectorAll<HTMLButtonElement>("[data-sessions-view]")], tabBtn, event.key);
    if (next?.dataset.sessionsView) {
      event.preventDefault();
      ctx.view = next.dataset.sessionsView as SessionsViewMode;
      ctx.droid = null;
      void act.loadList();
      next.focus();
    }
  });
  ctx.searchInput.addEventListener("input", () => {
    ctx.searchQuery = ctx.searchInput.value;
    ctx.droid = null;
    void act.loadList();
  });
  ctx.attrDialog.querySelector("[data-sessions-attr-cancel]")?.addEventListener("click", () => ctx.attrDialog.close(), { signal });
  ctx.attrDialog.querySelector("[data-sessions-attr-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (signal?.aborted || ctx.attrDialog.dataset.owner !== (ctx.root.dataset.paneTab ?? "")) return;
    const detail = ctx.detail;
    const submitBtn = ctx.attrDialog.querySelector<HTMLButtonElement>("[data-sessions-attr-submit]");
    if (!detail || guards.busyAttr.has(detail.row.session_key) || submitBtn?.disabled) return;
    const val = ctx.attrDialog.querySelector<HTMLSelectElement>("[data-sessions-attr-select]")?.value || "";
    const decision = val === "__unfiled__" ? { kind: "leave_unfiled" as const } : val === "__undo__" ? { kind: "undo" as const } : val === "__clear__" ? { kind: "clear" as const } : { kind: "project" as const, project_id: val };
    guards.busyAttr.add(detail.row.session_key);
    if (submitBtn) submitBtn.disabled = true;
    void act.applyAttribution(detail.row, decision).then(() => ctx.attrDialog.close()).catch((err: Error) => {
      const errEl = ctx.attrDialog.querySelector<HTMLElement>("[data-sessions-attr-error]");
      if (errEl) { errEl.hidden = false; molisWorkRequest.show(errEl, err, uiText.text("common.request-client.can-t-do-that-right-now-try-again")); }
    }).finally(() => {
      guards.busyAttr.delete(detail.row.session_key);
      if (submitBtn) submitBtn.disabled = false;
    });
  }, { signal });
  ctx.root.addEventListener("molis-work:view-refresh", act.refresh);
  ctx.root.addEventListener("molis-work:select-item", (event) => {
    const d = (event as CustomEvent<{ itemId?: string | null; panel?: string; intent?: string; at?: string }>).detail;
    if (d?.panel === "unfiled" || d?.panel === "all" || d?.panel === "project") { ctx.view = d.panel; void act.loadList(); }
    if (d?.itemId !== undefined) ctx.root.toggleAttribute("data-session-item", !!d.itemId && d.intent === "restore");
    if (d?.itemId) {
      const { itemId, at } = d;
      void act.openSession(itemId).then(() => {
        if (!at || ctx.detail?.row.session_key !== itemId) return;
        if (at.startsWith("handoff:")) ctx.handoff?.showSaved(at.slice("handoff:".length));
        else return act.showEntry(at);
      }).catch(error => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); });
    } else if (d?.itemId === null) act.clearDetail();
  });
}
