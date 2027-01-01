import type {
  ExternalSessionAttributionInput,
  ExternalSessionRow,
  ExternalSessionSuggestion,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, renderAlert } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../browser-utils.js";
import { watchSessionChanges } from "./changes.js";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { FrameScope } from "../plugin-frame/types.js";
import { createSessionControl } from "./control.js";
import { createSessionBoardPin } from "./board-pin.js";
import { createSessionFollow } from "./follow.js";
import { createSessionHandoff } from "./handoff.js";
import {
  bindSourcesEvents,
  createDiscoveryPoller,
  currentProjectId,
  ensureAttributionDialog,
  pickSuggestBatchKeys,
  renderSourceRow,
  renderSourcesSection,
  renderUnfiledList,
  SESSIONS_SURFACE,
  sessionsApi,
  supportsHistory,
  type DiscoveryPoller,
  type SessionScopeWithMeta,
  type SessionToolMeta,
} from "./detail-view.js";
import { firstRead } from "./first-view.js";
import { emptyResults, renderSessionRows } from "./list-view.js";
import { sessionMark, sessionName } from "./mark.js";
import { createSessionOrganizer } from "./organize.js";
import {
  bindSessionsClientEvents,
  paintReader,
  readHistory,
  stepHit,
  type SessionsSurfaceMutable,
  showEntry,
  visibleSessions,
} from "./reader.js";
import { createSessionsScopeSheet, type ScopeSheetController, type ScopeTabId } from "./scope-sheet.js";

const uiText = globalThis.t;

interface SurfaceCtx extends SessionsSurfaceMutable {
  readonly sourcesEl: HTMLDialogElement;
  readonly sourceButton: HTMLButtonElement;
  readonly bodyEl: HTMLElement;
  scope: SessionScopeWithMeta | null;
  scopeSeq: number;
  filings: { started: number; latestSaved: number };
  invalidate: () => void;
  setStale?: (error: unknown) => void;
  saved: (next: SessionScopeWithMeta) => void;
  readonly droidBar: HTMLElement;
  readonly unfiledBadge: HTMLElement;
  poller: DiscoveryPoller;
  toolMeta: readonly SessionToolMeta[];
  selectedKey: string | null;
  listRead: {
    controller: AbortController; state: "loading" | "ready" | "failed"; error?: unknown; retry?: () => void;
    tool?: { assigned: Map<string, ExternalSessionRow>; refresh: boolean };
  } | null;
  pageCursors: Array<string | null>;
  total: number;
  listed?: { view: SessionsSurfaceMutable["view"]; tool: string; query: string };
  nextCursor: string | null;
  detailSeq: number;
  newestSeq: number;
  readonly liveSuggestions: Map<string, ExternalSessionSuggestion>;
  follow?: ReturnType<typeof createSessionFollow>;
}

const invalidateDirectory = () =>
  document.dispatchEvent(new CustomEvent("molis-work:directory-invalidated", { detail: { surface: SESSIONS_SURFACE } }));

const showError = (error: unknown) => toastFailure(error, uiText.text("workbench.sessions.read-failed"));

function paintSurfaceList(ctx: SurfaceCtx): void {
  ctx.root.dataset.sessionsActive = ctx.view;
  const shown = visibleSessions(ctx);
  const skipped = ctx.droid?.skipped_count;
  ctx.droidHint.textContent = !ctx.droid ? uiText.text("workbench.sessions.droid-search-hint")
    : uiText.text("workbench.sessions.droid-matched", { count: shown.length })
      + (skipped ? " · " + uiText.text("workbench.sessions.droid-skipped", { count: skipped }) : "");
  const allowed = ctx.sources.some((s) => s.state !== "not_allowed" && s.state !== "unsupported");
  for (const el of ctx.root.querySelectorAll<HTMLElement>("[data-sessions-index]")) el.hidden = !allowed;
  ctx.root.querySelector<HTMLElement>("[data-sessions-intro-help]")!.hidden = allowed;
  ctx.follow?.paint();
  const organize = ctx.root.querySelector<HTMLButtonElement>(".sessions-head [data-session-organize]");
  if (organize) {
    const more = !ctx.droid && ctx.total > ctx.rows.length;
    organize.hidden = ctx.view !== "project" || (!more && shown.length > 0 && !shown.some(supportsHistory));
    organize.disabled = ctx.listRead?.state !== "ready" || !shown.length;
  }
  ctx.root.querySelectorAll<HTMLButtonElement>("[data-sessions-view]").forEach((btn) => {
    const on = btn.dataset.sessionsView === ctx.view;
    btn.classList.toggle("is-current", on);
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
  });
  if (allowed) ctx.bodyEl.setAttribute("aria-labelledby", `sessions-tab-${ctx.view}`);
  else ctx.bodyEl.removeAttribute("aria-labelledby");
  ctx.droidBar.hidden = !ctx.toolMeta.find((m) => m.id === ctx.toolFilter)?.can_tool_search;
  if (ctx.listRead?.state === "failed" && shown.length === 0) {
    ctx.bodyEl.innerHTML = `<div class="mw-empty mw-empty--error" role="alert"><p></p><div><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-retry>${uiText("common.control.retry")}</button></div></div>`;
    const { error, retry } = ctx.listRead;
    ctx.bodyEl.querySelector<HTMLButtonElement>("[data-sessions-retry]")!.hidden = Boolean(stepOf(error));
    molisWorkRequest.show(ctx.bodyEl.querySelector("p")!, error, uiText.text("workbench.sessions.read-failed"), { retry });
    return;
  }
  if (!ctx.listRead || (ctx.listRead.state === "loading" && !shown.length)) {
    ctx.bodyEl.innerHTML = `<p role="status" class="mw-loading">${uiText("workbench.sessions.source-reading")}</p>`;
    return;
  }
  if (!allowed) {
    if (ctx.scope && !ctx.bodyEl.querySelector(".sessions-first")) firstRead(ctx.bodyEl, ctx.scope, ctx.saved);
    return;
  }
  const filtered = Boolean(ctx.searchQuery.trim() || ctx.toolFilter);
  if (filtered && !shown.length) {
    ctx.bodyEl.innerHTML = emptyResults(true, false);
    return;
  }
  if (ctx.view === "unfiled") {
    ctx.bodyEl.innerHTML = renderUnfiledList({ rows: shown, projects: ctx.projects, dirtyChoices: ctx.dirtyChoices, liveSuggestions: ctx.liveSuggestions, selectedKey: ctx.selectedKey });
  } else {
    ctx.bodyEl.innerHTML = shown.length
      ? renderSessionRows(shown, ctx.selectedKey, ctx.view === "all", ctx.searchQuery.trim())
      : ctx.sources.some((s) => s.state === "reading")
        ? `<p role="status" class="mw-loading">${uiText("workbench.sessions.source-reading")}</p>`
        : ctx.sources.some((s) => s.state === "complete")
          ? emptyResults(false, ctx.view === "project")
          : "";
  }
  if (!ctx.droid && (ctx.pageCursors.length > 1 || ctx.nextCursor)) {
    const busy = ctx.listRead?.state === "loading";
    ctx.bodyEl.innerHTML += `<div class="sessions-head-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-page="previous"${busy || ctx.pageCursors.length === 1 ? " disabled" : ""}>${uiText("workbench.sessions.previous-page")}</button><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-page="next"${busy || !ctx.nextCursor ? " disabled" : ""}>${uiText("workbench.sessions.next-page")}</button></div>`;
  }
}

function applySurfaceScopeMeta(ctx: SurfaceCtx, sc: SessionScopeWithMeta): void {
  ctx.scope = sc;
  ctx.toolMeta = sc.tool_meta;
  ctx.projects = sc.project_ai_reads.map((r) => r.project);
  ctx.toolSelect.innerHTML = `<option value="">${uiText("workbench.sessions.all-tools")}</option>` + ctx.toolMeta.filter((m) => m.group === "connected")
    .map((m) => `<option value="${escapeHtml(m.id)}"${m.id === ctx.toolFilter ? " selected" : ""}>${escapeHtml(m.display_name)}</option>`).join("");
}

// Tool names follow the window language. Only the actual grants, connections and linked folders
// determine whether an already open personal transcript is still covered by the same read scope.
function personalReadScope(scope: SessionScopeWithMeta): string {
  return JSON.stringify([
    scope.sources.map((s) => [s.entry_id, s.location_key, s.revision, s.allowed, s.directories, s.adapter, s.connection_id, s.connections.map((c) => c.connection_id)]),
    scope.project_ai_reads.map((row) => [row.project.project_id, row.directories]),
  ]);
}

/** Answers whether the page holds a scope to go on with: the one read now, or the one from before where this read failed. */
async function loadSurfaceScopeMeta(ctx: SurfaceCtx) {
  const seq = ++ctx.scopeSeq;
  try {
    const next = await sessionsApi.scopeRead(false);
    if (seq !== ctx.scopeSeq) return false;
    applySurfaceScopeMeta(ctx, next);
  } catch (err) {
    if (seq !== ctx.scopeSeq) return false;
    if (!ctx.scope) {
      // Nothing says what may be shown, so nothing is: the list says why in its place, and trying again begins with the scope.
      ctx.listRead?.controller.abort();
      ctx.listRead = { controller: new AbortController(), state: "failed", error: err, retry: () => { void loadSurfaceList(ctx); } };
      paintSurfaceList(ctx);
      return false;
    }
    showError(err);
  }
  return true;
}

async function loadSurfaceList(ctx: SurfaceCtx, withSuggest = true, page: "reset" | "refresh" | "next" | "previous" = "reset", background = false): Promise<void> {
  if (!ctx.scope && !await loadSurfaceScopeMeta(ctx)) return;
  if (page === "next" && !ctx.nextCursor || page === "previous" && ctx.pageCursors.length === 1) return;
  const pageCursors = page === "reset" ? [null] : page === "next" ? [...ctx.pageCursors, ctx.nextCursor]
    : page === "previous" ? ctx.pageCursors.slice(0, -1) : ctx.pageCursors;
  const query = ctx.searchQuery.trim();
  if (page === "reset") {
    ctx.pageCursors = [null];
    ctx.nextCursor = null;
    // A pending or failed request must never expose the previous view's rows as the new selection.
    if (ctx.listed?.view !== ctx.view || ctx.listed.tool !== ctx.toolFilter || ctx.listed.query !== query) {
      ctx.rows = [];
      ctx.droid = null;
      ctx.total = 0;
    }
  }
  ctx.listRead?.controller.abort();
  const read: NonNullable<SurfaceCtx["listRead"]> = { controller: new AbortController(), state: "loading" };
  ctx.listRead = read;
  paintSurfaceList(ctx);
  try {
    const out = await sessionsApi.list({
      view: ctx.view,
      cursor: pageCursors.at(-1),
      ...(query ? { query } : {}),
      ...(ctx.toolFilter ? { entry_ids: [ctx.toolFilter as never] } : {}),
    }, read.controller.signal);
    if (ctx.listRead !== read) return;
    if (ctx.scope && ctx.scope.scope_revision !== out.scope_revision) {
      ctx.invalidate();
      return;
    }
    ctx.pageCursors = pageCursors;
    ctx.nextCursor = out.next_cursor;
    ctx.listed = { view: ctx.view, tool: ctx.toolFilter, query };
    ctx.rows = out.sessions;
    ctx.total = out.total;
    const discovered = ctx.sources.some((s) => s.state === "reading") && !out.sources.some((s) => s.state === "reading");
    ctx.sources = out.sources;
    if (discovered) invalidateDirectory();
    renderSourcesSection(ctx.sourcesEl, ctx.sources, ctx.sourceButton);
    ctx.root.querySelector<HTMLElement>("[data-sessions-attention]")!.innerHTML = ctx.sources
      .filter((s) => s.state === "failed" || s.state === "version_unreadable" || s.state === "needs_login")
      .map(renderSourceRow).join("");
    ctx.unfiledBadge.hidden = !out.unfiled_count;
    if (out.unfiled_count) ctx.unfiledBadge.textContent = String(out.unfiled_count);
    const fresh = ctx.selectedKey ? ctx.rows.find((r) => r.session_key === ctx.selectedKey) : undefined;
    if (fresh && ctx.detail && (ctx.detailEl.querySelector("[data-detail-prev]") === null ||
        fresh.attribution_revision !== ctx.detail.row.attribution_revision || fresh.title !== ctx.detail.row.title)) {
      ctx.detail = { ...ctx.detail, row: fresh };
      paintReader(ctx);
    }
    read.state = "ready";
    ctx.setStale?.(null);
    if (page === "reset") void ctx.follow?.refresh();
    // The first empty read often precedes discovery. Reserve stop() for unmount.
    ctx.poller.kick(!ctx.sources.some((s) => s.state === "reading"));
    if (withSuggest && ctx.view === "unfiled") {
      const keys = pickSuggestBatchKeys(ctx.rows, ctx.liveSuggestions);
      if (keys.length) void sessionsApi.attributionSuggest({ session_keys: keys }).then((res) => {
        if (ctx.listRead !== read) return;
        for (const item of res.suggestions) ctx.liveSuggestions.set(item.session_key, item.suggestion);
        if (ctx.view === "unfiled") paintSurfaceList(ctx);
      }).catch(() => {});
    }
  } catch (error) {
    if (ctx.listRead !== read || read.controller.signal.aborted) return;
    read.state = "failed";
    read.error = error;
    read.retry = () => { if (ctx.listRead === read) void loadSurfaceList(ctx, withSuggest, page); };
    if (background) {
      const { status = 0 } = error as { status?: number };
      if (status >= 400 && status < 500) { ctx.invalidate(); return; }
      ctx.setStale?.(error);
    } else if (visibleSessions(ctx).length) {
      // With nothing listed yet, the list says it in place with its own retry; a toast would say it twice.
      showError(error);
    }
  } finally {
    if (ctx.listRead === read) paintSurfaceList(ctx);
  }
}

async function openSurfaceSession(ctx: SurfaceCtx, sessionKey: string, query = "", revalidate = false): Promise<void> {
  const seq = ++ctx.detailSeq;
  const knownRow = visibleSessions(ctx).find((r) => r.session_key === sessionKey)
    ?? (ctx.detail?.row.session_key === sessionKey ? ctx.detail.row : null);
  ctx.selectedKey = sessionKey;
  ctx.root.dataset.expanded = "true";
  ctx.detail = null;
  paintReader(ctx, true);
  ctx.detailEl.scrollTop = 0;
  for (const row of ctx.bodyEl.querySelectorAll<HTMLElement>("[data-session-key]")) {
    row.classList.toggle("is-selected", row.dataset.sessionKey === sessionKey);
  }
  ctx.detailEl.focus({ preventScroll: true });
  try {
    const hist = await readHistory(sessionKey, query, () => seq === ctx.detailSeq);
    if (seq !== ctx.detailSeq) return;
    void markSeen(ctx, hist, query);
    ctx.detail = { row: hist.session, entries: hist.entries, olderCursor: hist.older_cursor, loadingEarlier: false, query, history: hist, error: null, leftOff: query ? null : hist.session.news?.new_from ?? null };
    if (query && hist.matches.length) return stepHit(ctx, 0);
  } catch (err) {
    if (seq !== ctx.detailSeq) return;
    if (!knownRow && !revalidate) {
      const status = ctx.detailEl.querySelector<HTMLElement>('[role="status"]')!;
      status.role = "alert";
      const again = () => void openSurfaceSession(ctx, sessionKey, query);
      molisWorkRequest.show(status, err, uiText.text("workbench.sessions.read-failed"), { retry: again });
      // A failure that names its own next step offers it in the view; otherwise the read can simply be tried again.
      if (!stepOf(err)) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
        retry.textContent = uiText.text("common.control.retry");
        retry.onclick = again;
        status.append(" ", retry);
      }
      return;
    }
    if (knownRow && !revalidate) {
      ctx.detail = {
        row: knownRow,
        entries: [],
        olderCursor: null,
        loadingEarlier: false,
        query,
        history: null,
        error: err,
        retry: () => { if (ctx.detailSeq === seq) void openSurfaceSession(ctx, sessionKey, query); },
      };
    } else {
      ctx.selectedKey = null;
      ctx.root.dataset.expanded = "false";
      ctx.detail = null;
    }
    if (revalidate) ctx.root.removeAttribute("data-session-item");
  }
  paintReader(ctx);
  // It opens where they left off, with a little of what they had read above it.
  const line = ctx.detailEl.querySelector<HTMLElement>("[data-left-off]");
  if (line) ctx.detailEl.scrollTop += line.getBoundingClientRect().top - ctx.detailEl.getBoundingClientRect().top - ctx.detailEl.clientHeight / 3;
}

/** The newest page was shown, so what is on it is not new any more; the line where they left off stays while the session is open. */
async function markSeen(ctx: SurfaceCtx, hist: { session: ExternalSessionRow; entries: ReadonlyArray<{ position: string }> }, query: string): Promise<void> {
  const { session_key, news } = hist.session, last = hist.entries.at(-1);
  if (query || !last || !news || news.skipped || !news.new_count && !news.new_from) return;
  try { await sessionsApi.followSeen({ session_key, position: last.position }); }
  catch { return; } // It stays new, and is marked the next time it is opened.
  ctx.rows = ctx.rows.map(row => row.session_key === session_key && row.news ? { ...row, news: { ...row.news, new_count: 0, new_from: null } } : row);
  paintSurfaceList(ctx);
}

/** What a run added at the end of the record: put after what is already read, with the reader left where the person has it. */
async function loadNewestEntries(ctx: SurfaceCtx, sessionKey: string, background = false): Promise<void> {
  const seq = ctx.detailSeq;
  if (ctx.detail?.row.session_key !== sessionKey || ctx.detail.query) return;
  // Delivery and completion both request the newest page, sometimes before the other read returns.
  const request = ++ctx.newestSeq;
  const current = () => seq === ctx.detailSeq && request === ctx.newestSeq;
  try {
    const hist = await sessionsApi.history({ session_key: sessionKey });
    if (!current() || ctx.detail?.row.session_key !== sessionKey || ctx.detail.query) return;
    void markSeen(ctx, hist, "");
    const first = hist.entries[0]?.position, joined = ctx.detail.entries.findIndex(entry => entry.position === first);
    const el = ctx.detailEl, top = el.scrollTop, low = el.scrollHeight - top - el.clientHeight < 80;
    // Keep visible approval cards at the same place on screen when transcript entries arrive above them.
    const pane = el.getBoundingClientRect();
    const asksBefore = el.querySelector<HTMLElement>("[data-session-asks]");
    const asksBox = asksBefore?.querySelector("[data-agent-review-item]") ? asksBefore.getBoundingClientRect() : null;
    const keepAsks = asksBox && asksBox.bottom > pane.top && asksBox.top < pane.bottom ? asksBox.top : null;
    ctx.detail = { ...ctx.detail, row: hist.session, history: hist, error: null, leftOff: ctx.detail.leftOff ?? hist.session.news?.new_from ?? null,
      ...(joined > 0 ? { entries: [...ctx.detail.entries.slice(0, joined), ...hist.entries] } : {
        entries: hist.entries, olderCursor: hist.older_cursor,
        loadingEarlier: ctx.detail.loadingEarlier && ctx.detail.olderCursor === hist.older_cursor,
      }) };
    paintReader(ctx);
    const asksAfter = keepAsks === null ? null : el.querySelector<HTMLElement>("[data-session-asks]");
    if (keepAsks !== null && asksAfter?.querySelector("[data-agent-review-item]")) {
      el.scrollTop += asksAfter.getBoundingClientRect().top - keepAsks;
    } else {
      el.scrollTop = low ? el.scrollHeight : top;
    }
  } catch (error) {
    if (current() && !background) showError(error);
  }
}

async function searchSurfaceTool(ctx: SurfaceCtx): Promise<void> {
  const source = ctx.sources.find((row) => row.entry_id === ctx.toolFilter && row.location_key);
  const query = ctx.searchQuery.trim();
  if (!source?.location_key || !query) return;
  ctx.listRead?.controller.abort();
  const tool = { assigned: new Map<string, ExternalSessionRow>(), refresh: false };
  const read: NonNullable<SurfaceCtx["listRead"]> = { controller: new AbortController(), state: "loading", tool };
  ctx.listRead = read;
  paintSurfaceList(ctx);
  try {
    const result = await sessionsApi.toolSearch({ entry_id: source.entry_id, location_key: source.location_key, query }, read.controller.signal);
    if (ctx.listRead !== read) return;
    ctx.droid = { ...result, sessions: result.sessions.map(row => tool.assigned.get(row.session_key) ?? row) };
    ctx.listed = { view: ctx.view, tool: ctx.toolFilter, query };
    read.state = "ready";
  } catch (error) {
    if (ctx.listRead !== read || read.controller.signal.aborted) return;
    read.state = "failed";
    read.error = error;
    read.retry = () => { if (ctx.listRead === read) void searchSurfaceTool(ctx); };
    if (visibleSessions(ctx).length) showError(error);
  } finally {
    if (ctx.listRead === read) {
      paintSurfaceList(ctx);
      ctx.poller.kick(false);
      if (tool.refresh && read.state === "ready") await loadSurfaceList(ctx, false);
    }
  }
}

async function loadEarlierEntries(ctx: SurfaceCtx): Promise<void> {
  const olderCursor = ctx.detail?.olderCursor;
  if (!ctx.detail || !olderCursor || ctx.detail.loadingEarlier) return;
  const seq = ctx.detailSeq;
  const key = ctx.detail.row.session_key;
  ctx.detail = { ...ctx.detail, loadingEarlier: true };
  paintReader(ctx);
  try {
    const hist = await sessionsApi.history({ session_key: key, from: { before: olderCursor } });
    if (seq !== ctx.detailSeq || ctx.detail?.row.session_key !== key || ctx.detail.olderCursor !== olderCursor) return;
    ctx.detail = { ...ctx.detail, entries: [...hist.entries, ...ctx.detail.entries], olderCursor: hist.older_cursor, loadingEarlier: false };
  } catch (err) {
    if (seq !== ctx.detailSeq || ctx.detail?.olderCursor !== olderCursor) return;
    ctx.detail = { ...ctx.detail, loadingEarlier: false };
    showError(err);
  }
  paintReader(ctx);
}

async function applySurfaceAttribution(
  ctx: SurfaceCtx,
  organizer: ReturnType<typeof createSessionOrganizer>,
  undo: HTMLElement,
  row: ExternalSessionRow,
  decision: ExternalSessionAttributionInput["decision"],
  signal?: AbortSignal,
): Promise<void> {
  // A scope reset retires pending assignments. A metadata read for another row does not.
  const { filings } = ctx, order = ++filings.started, chosen = ctx.dirtyChoices.get(row.session_key);
  const current = () => filings === ctx.filings && !signal?.aborted;
  // Keep the tool's matching order even when the person has already started another search.
  const refresh = async (changed: ExternalSessionRow) => {
    if (ctx.listRead?.state === "loading") ctx.listRead.tool?.assigned.set(changed.session_key, changed);
    if (ctx.droid) ctx.droid.sessions = ctx.droid.sessions.map(match => match.session_key === changed.session_key ? changed : match);
    if (ctx.detail?.row.session_key === changed.session_key) { ctx.detail = { ...ctx.detail, row: changed }; paintReader(ctx); }
    organizer.invalidate();
    if (!await loadSurfaceScopeMeta(ctx)) return;
    void organizer.refresh();
    const pending = ctx.listRead;
    if (pending?.state === "loading" && pending.tool) pending.tool.refresh = true;
    else await loadSurfaceList(ctx, !ctx.droid);
  };
  const updated = await sessionsApi.attributionSet({ session_key: row.session_key, decision });
  invalidateDirectory();
  if (!current()) return;
  if (ctx.dirtyChoices.get(row.session_key) === chosen) ctx.dirtyChoices.delete(row.session_key);
  ctx.liveSuggestions.delete(row.session_key);
  if (order < filings.latestSaved) return refresh(updated);
  filings.latestSaved = order;
  undo.replaceChildren();
  if (decision.kind === "project" && updated.attribution.state === "manual") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = uiText.text("workbench.sessions.undo-attribution");
    button.onclick = () => {
      button.disabled = true;
      void sessionsApi.attributionSet({ session_key: row.session_key, decision: { kind: "undo" } }).then((result) => {
        invalidateDirectory();
        if (!current()) return;
        if (undo.firstElementChild === button) undo.replaceChildren();
        return refresh(result);
      }).catch((error) => { button.disabled = false; showError(error); });
    };
    undo.append(uiText.text("workbench.sessions.filed", { project: updated.attribution.project.display_name }), button);
  }
  await refresh(updated);
}

function createScopeLifecycle(
  ctx: SurfaceCtx,
  organizer: ReturnType<typeof createSessionOrganizer>,
  undoEl: HTMLElement,
  attentionEl: HTMLElement,
  staleEl: HTMLElement,
  signal?: AbortSignal,
) {
  /** Says above the page that what it shows was read earlier; null once it was checked again. Drawn only when it changes, so the button keeps its focus. */
  function sayStale(error: unknown) {
    const html = error === null ? "" : renderAlert({
      title: uiText.text("workbench.sessions.stale"), body: molisWorkRequest.text(error), role: null,
      actions: [{ label: uiText.text("common.control.retry"), variant: "secondary" }],
    });
    ctx.root.toggleAttribute("data-stale", !!html);
    if (staleEl.dataset.drawn === html) return;
    staleEl.innerHTML = staleEl.dataset.drawn = html;
  }
  staleEl.onclick = event => { if ((event.target as Element).closest("button")) void recheck(true); };
  function resetOrganizer() {
    organizer.invalidate();
    void organizer.refresh();
  }
  async function recheck(refresh = false, online = false) {
    const before = ctx.scope, seq = ctx.scopeSeq;
    if (signal?.aborted) return;
    if (!before) {
      if ((refresh || online) && ctx.listRead?.state === "failed") void loadSurfaceList(ctx);
      return;
    }
    try {
      const next = await sessionsApi.scopeRead(false);
      if (seq !== ctx.scopeSeq || before !== ctx.scope) return;
      const current = (scope: SessionScopeWithMeta) => scope.project_ai_reads.find((row) => row.current);
      const permit = current(next), prior = current(before);
      if (next.scope_revision !== before.scope_revision || personalReadScope(before) !== personalReadScope(next)) {
        scopeSaved(next);
        return;
      }
      const turned = permit?.revision !== prior?.revision || permit?.allowed !== prior?.allowed;
      if (turned) resetOrganizer();
      ctx.scope = next;
      if (turned) ctx.follow?.paint();
      const stale = ctx.root.hasAttribute("data-stale") || (online && ctx.listRead?.state === "failed");
      if (refresh || !stale) sayStale(null);
      if (refresh || stale) {
        await loadSurfaceList(ctx, true, refresh ? "reset" : "refresh", !refresh);
        if (stale && !refresh && ctx.listRead?.state === "ready") void ctx.follow?.refresh();
      }
    } catch (error) {
      if (seq !== ctx.scopeSeq || before !== ctx.scope) return;
      // Refused, so the person may no longer read this. With no answer nothing says the scope changed: what they are reading and writing stays.
      const { status = 0 } = error as { status?: number };
      if (status >= 400 && status < 500) scopeSaved();
      else sayStale(error);
    }
  }
  function scopeSaved(scope?: SessionScopeWithMeta) {
    invalidateDirectory();
    ++ctx.scopeSeq;
    ctx.filings = { started: 0, latestSaved: 0 };
    sayStale(null);
    resetOrganizer();
    document.dispatchEvent(new Event("molis-work:sessions-scope-changed"));
    undoEl.replaceChildren();
    attentionEl.replaceChildren();
    ctx.sources = [];
    ctx.sourcesEl.close();
    if (ctx.attrDialog.open && ctx.attrDialog.dataset.owner === (ctx.root.dataset.paneTab ?? "")) ctx.attrDialog.close();
    ctx.sourcesEl.querySelector("[data-sources-list]")!.replaceChildren();
    ctx.toolFilter = ctx.searchQuery = ctx.searchInput.value = "";
    ctx.root.dataset.expanded = "false";
    const selected = ctx.selectedKey, query = ctx.detail?.query ?? "", seq = ++ctx.detailSeq;
    ctx.listRead?.controller.abort();
    ctx.listRead = null;
    ctx.rows = []; ctx.droid = null; ctx.selectedKey = null; ctx.detail = null;
    ctx.pageCursors = [null]; ctx.nextCursor = null;
    ctx.liveSuggestions.clear(); ctx.dirtyChoices.clear();
    paintReader(ctx);
    ctx.scope = null;
    ctx.total = 0;
    paintSurfaceList(ctx);
    const reload = async () => {
      if (scope) applySurfaceScopeMeta(ctx, scope);
      if (!signal?.aborted) await loadSurfaceList(ctx);
    };
    void reload().then(() => {
      if (selected && ctx.scope && seq === ctx.detailSeq) return openSurfaceSession(ctx, selected, query, true);
    });
  }
  function permitChanged() {
    resetOrganizer();
    void recheck();
  }
  return { recheck, scopeSaved, permitChanged, sayStale };
}

interface SessionNavigation {
  readonly openPlugin?: (plugin: string) => void;
  readonly openItem?: (plugin: string, id: string, title?: string, view?: string, options?: { focus: boolean }) => void;
}

function mountSessionsSurface(
  root: HTMLElement,
  scopeSheet: ScopeSheetController,
  showToast: SessionsHost["showToast"],
  signal: AbortSignal | undefined,
  host: SessionsHost,
): void {
  const q = <T extends HTMLElement = HTMLElement>(sel: string): T => root.querySelector<T>(sel)!;
  const projectId = currentProjectId();
  let ctx: SurfaceCtx;
  let lifecycle!: ReturnType<typeof createScopeLifecycle>;
  const poller = createDiscoveryPoller({
    isActive: () => root.isConnected && !root.closest("[hidden], [data-surface-pool]") && ctx.listRead?.state !== "loading" && ctx.sources.some((s) => s.state === "reading"),
    async onTick() { await loadSurfaceList(ctx, false, "refresh", true); return ctx.sources.some((s) => s.state === "reading"); },
  });
  ctx = {
    root, sourcesEl: q("[data-sessions-sources]"), sourceButton: q("[data-sources-toggle]"), bodyEl: q("[data-sessions-body]"),
    detailEl: q("[data-sessions-detail]"), scope: null, scopeSeq: 0, filings: { started: 0, latestSaved: 0 }, invalidate: () => lifecycle.scopeSaved(), saved: (next) => scopeSheet.notify(next),
    toolSelect: q("[data-sessions-tool-filter]"), searchInput: q("[data-sessions-search]"),
    droidBar: q("[data-sessions-droid-bar]"), droidHint: q("[data-sessions-droid-hint]"),
    unfiledBadge: q("[data-sessions-unfiled-count]"), attrDialog: ensureAttributionDialog(), poller,
    view: projectId && projectId !== PERSONAL_SPACE_PROJECT_ID ? "project" : "all", toolFilter: "", searchQuery: "",
    rows: [], droid: null, sources: [], toolMeta: [], projects: [],
    selectedKey: null, detail: null, listRead: null, total: 0, pageCursors: [null], nextCursor: null, detailSeq: 0, newestSeq: 0, dirtyChoices: new Map(), liveSuggestions: new Map(),
  };
  ctx.handoff = createSessionHandoff({
    paneEl: q("[data-sessions-handoff]"), detailEl: ctx.detailEl, control: () => ctx.control?.view() ?? null, refresh: async () => { await ctx.control?.refresh(); }, signal,
    stop: async force => { await ctx.control!.act(force ? "kill" : "stop"); }, resume: async () => { await ctx.control!.act("resume"); },
    showEntry: position => showEntry(ctx, position), openSession: (key, title) => { if (host?.openItem) host.openItem(SESSIONS_SURFACE, key, title); else void openSurfaceSession(ctx, key); },
    changed: () => ctx.control?.paint(),
    mark: (id, display_name) => sessionMark({ display_name, session_feature: externalTool(id)?.session_feature }),
  });
  ctx.control = createSessionControl({ detailEl: ctx.detailEl, reload: (key) => loadNewestEntries(ctx, key), handoff: ctx.handoff, mount: host.mountPluginClient, signal });
  createSessionBoardPin({ detailEl: ctx.detailEl, row: () => ctx.detail?.row ?? null, toast: message => showToast?.(message), signal });
  const followEl = root.querySelector<HTMLElement>("[data-sessions-follow]");
  if (followEl && projectId && projectId !== PERSONAL_SPACE_PROJECT_ID) {
    ctx.follow = createSessionFollow({
      el: followEl, projectId, signal, scope: () => ctx.scope,
      shown: () => ctx.view === "project" && ctx.sources.some(source => source.state !== "not_allowed" && source.state !== "unsupported"),
      changed: async () => { await loadSurfaceScopeMeta(ctx); await loadSurfaceList(ctx, false, "refresh"); },
      look: async () => {
        if (!ctx.scope) return false;
        await loadSurfaceList(ctx, false, "refresh", true);
        if (ctx.listRead?.state !== "ready") return false;
        const row = ctx.detail && ctx.rows.find(one => one.session_key === ctx.detail!.row.session_key);
        if (row?.news?.new_count) await loadNewestEntries(ctx, row.session_key, true);
        return true;
      },
      showUnfiled: () => { ctx.view = "unfiled"; void loadSurfaceList(ctx); },
    });
  }
  ctx.detailEl.addEventListener("click", event => {
    const row = ctx.detail?.row;
    if (!row?.news || !(event.target as Element).closest("[data-session-skip]")) return;
    const skipped = !row.news.skipped;
    void sessionsApi.followSkip({ session_key: row.session_key, skipped }).then(async () => {
      if (ctx.detail?.row.session_key === row.session_key) { ctx.detail = { ...ctx.detail, row: { ...ctx.detail.row, news: { ...row.news!, skipped } } }; paintReader(ctx); }
      await Promise.all([loadSurfaceList(ctx, false, "refresh"), ctx.follow?.refresh()]);
    }).catch(showError);
  }, { signal });
  const retryingEntries = new Set<string>();
  ctx.sourceButton.onclick = () => ctx.sourcesEl.showModal();
  bindSourcesEvents(root, {
    onRetry: (entryId) => {
      if (retryingEntries.has(entryId)) return;
      retryingEntries.add(entryId);
      void sessionsApi.discoveryRun({ entry_id: entryId as never })
        .then(() => { ctx.poller.kick(true); return loadSurfaceList(ctx, false); })
        .catch(showError).finally(() => { retryingEntries.delete(entryId); });
    },
  });
  const organizer = createSessionOrganizer(root, {
    projectId,
    rows: () => (ctx.view === "project" ? visibleSessions(ctx) : []),
    more: () => {
      if (ctx.view !== "project" || ctx.droid || ctx.total <= ctx.rows.length) return undefined;
      const query = ctx.searchQuery.trim(), id = ctx.toolFilter;
      let cursor: string | null = ctx.pageCursors.length === 1 ? ctx.nextCursor : null;
      return async () => {
        const page = await sessionsApi.list({ view: "project", cursor, ...(query ? { query } : {}), ...(id ? { entry_ids: [id as never] } : {}) });
        const next = page.next_cursor;
        const more = !!next && next !== cursor;
        cursor = next;
        return { rows: page.sessions, more, revision: page.scope_revision };
      };
    },
    reloadScope: async () => { await loadSurfaceScopeMeta(ctx); },
    changed: () => void organizer.refresh(),
  });
  lifecycle = createScopeLifecycle(ctx, organizer, q("[data-sessions-undo]"), q("[data-sessions-attention]"), q("[data-sessions-stale]"), signal);
  ctx.setStale = lifecycle.sayStale;
  signal?.addEventListener("abort", () => {
    ctx.listRead?.controller.abort();
    ++ctx.scopeSeq;
    ++ctx.detailSeq;
    ctx.poller.stop();
    organizer.dispose();
  });
  const selectRow = (row: ExternalSessionRow) => {
    if (!ctx.detail && host?.openItem) {
      // An explicit row click must reopen a cleared tab, even when its last restore was for the same item.
      host.openItem(SESSIONS_SURFACE, row.session_key, sessionName(row), undefined, { focus: true });
    } else {
      document.dispatchEvent(new CustomEvent("molis-work:record-selected", {
        detail: {
          plugin: SESSIONS_SURFACE,
          itemId: row.session_key,
          title: sessionName(row),
          paneId: root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane,
          paneTab: root.dataset.paneTab,
        },
      }));
      void openSurfaceSession(ctx, row.session_key);
    }
  };
  bindSessionsClientEvents(ctx, {
    organize: () => organizer.open(ctx.detail?.row),
    select: selectRow,
    back: () => host?.openPlugin?.(SESSIONS_SURFACE),
    stepHit: (direction) => void stepHit(ctx, direction).catch(showError),
    loadList: (w) => loadSurfaceList(ctx, w),
    refresh: () => { void lifecycle.recheck(true); },
    retryList: async () => { if (ctx.listRead?.retry) ctx.listRead.retry(); else await loadSurfaceList(ctx); },
    paintList: () => paintSurfaceList(ctx),
    loadPage: async (page, fromReader) => {
      const before = ctx.pageCursors, seq = ctx.detailSeq;
      if (fromReader && ctx.listRead?.state === "loading") return;
      await loadSurfaceList(ctx, true, page);
      if (fromReader && before !== ctx.pageCursors && ctx.detailSeq === seq && ctx.listRead?.state === "ready") {
        const target = ctx.rows.at(page === "next" ? 0 : -1);
        if (target) selectRow(target);
      }
    },
    searchTool: () => searchSurfaceTool(ctx),
    openSession: (id, s) => openSurfaceSession(ctx, id, s),
    showEntry: position => showEntry(ctx, position),
    loadEarlier: () => loadEarlierEntries(ctx),
    clearDetail: () => {
      const selected = ctx.selectedKey;
      ++ctx.detailSeq; ctx.selectedKey = null; ctx.detail = null;
      root.dataset.expanded = "false";
      paintReader(ctx);
      if (!selected) return;
      const row = ctx.bodyEl.querySelector<HTMLElement>(`[data-session-key="${CSS.escape(selected)}"]`);
      row?.classList.remove("is-selected");
      (row ?? ctx.searchInput).focus({ preventScroll: true });
    },
    applyAttribution: (row, decision) => applySurfaceAttribution(ctx, organizer, q("[data-sessions-undo]"), row, decision, signal),
    kickPoller: () => ctx.poller.kick(true),
    toast: (msg, err) => showToast?.(msg, err),
  }, signal);
  scopeSheet.onSaved(lifecycle.scopeSaved, signal, lifecycle.permitChanged);
  watchSessionChanges(signal, projectId, (online) => void lifecycle.recheck(false, online), (scope) => scope ? lifecycle.scopeSaved() : lifecycle.permitChanged());
  void organizer.refresh();
  paintSurfaceList(ctx);
  void loadSurfaceList(ctx);
}

interface SessionsHost extends SessionNavigation {
  readonly root: HTMLElement;
  readonly mountPluginClient?: (root: HTMLElement) => FrameScope | null;
  readonly showToast?: (message: string, isError?: boolean) => void;
}

declare global {
  var molisOpenSessionsScope: ((tab?: ScopeTabId, options?: { overlay?: boolean }) => Promise<void>) | undefined;
}

const scopeSheet = createSessionsScopeSheet();
globalThis.molisWorkbenchPluginFactories ||= {};
globalThis.molisWorkbenchPluginFactories.sessions = (host: SessionsHost) => {
  mountSessionsSurface(host.root, scopeSheet, host.showToast, host.mountPluginClient?.(host.root)?.signal, host);
};
globalThis.molisOpenSessionsScope = (tab = "tools", options = {}) => scopeSheet.open(tab, options);
