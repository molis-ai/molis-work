import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import type {
  ExternalSessionAttributionInput,
  ExternalSessionRow,
  ExternalSessionSource,
  ExternalSessionSuggestion,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, renderBadge } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../browser-utils.js";
import {
  bindSourcesEvents,
  createDiscoveryPoller,
  currentProjectId,
  ensureAttributionDialog,
  formatActivityTime,
  nextRovingTab,
  pickSuggestBatchKeys,
  populateAttributionDialog,
  renderDetailPane,
  renderSourcesSection,
  renderUnfiledList,
  sessionsApi,
  type DetailViewState,
  type DiscoveryPoller,
  type SessionScopeWithMeta,
  type SessionToolMeta,
} from "./detail-view.js";
import { createSessionsScopeSheet, type ScopeSheetController, type ScopeTabId } from "./scope-sheet.js";

const uiText = globalThis.t;

type SessionsViewMode = "project" | "all" | "unfiled";

interface SurfaceCtx {
  readonly root: HTMLElement;
  readonly sourcesEl: HTMLDialogElement;
  readonly sourceButton: HTMLButtonElement;
  readonly bodyEl: HTMLElement;
  readonly detailEl: HTMLElement;
  readonly detailEmptyEl: HTMLElement;
  readonly droidBar: HTMLElement;
  readonly droidHint: HTMLElement;
  readonly unfiledBadge: HTMLElement;
  readonly toolSelect: HTMLSelectElement;
  readonly searchInput: HTMLInputElement;
  readonly attrDialog: HTMLDialogElement;
  poller: DiscoveryPoller;
  view: SessionsViewMode;
  toolFilter: string;
  searchQuery: string;
  rows: ExternalSessionRow[];
  droidRows: ExternalSessionRow[] | null;
  sources: ExternalSessionSource[];
  toolMeta: readonly SessionToolMeta[];
  projects: ProjectSelection[];
  selectedKey: string | null;
  detail: DetailViewState | null;
  listRead: { controller: AbortController; state: "loading" | "ready" | "failed"; error?: unknown; retry?: () => void } | null;
  pageCursors: Array<string | null>;
  nextCursor: string | null;
  detailSeq: number;
  readonly dirtyChoices: Map<string, string>;
  readonly liveSuggestions: Map<string, ExternalSessionSuggestion>;
}

interface SessionsClientActions {
  loadList(withSuggest?: boolean): Promise<void>;
  retryList(): Promise<void>;
  loadPage(page: "next" | "previous"): Promise<void>;
  searchTool(): Promise<void>;
  paintList(): void;
  openSession(sessionKey: string, query?: string): Promise<void>;
  clearDetail(): void;
  loadEarlier(): Promise<void>;
  applyAttribution(row: ExternalSessionRow, decision: ExternalSessionAttributionInput["decision"]): Promise<void>;
  kickPoller(): void;
  toast(msg: string, isError?: boolean): void;
}

interface EventGuards {
  refreshing: boolean;
  readonly busyAttr: Set<string>;
}

const showError = (error: unknown) => toastFailure(error, uiText.text("workbench.sessions.read-failed"));

function renderSessionRows(rows: readonly ExternalSessionRow[], selectedKey: string | null, showProjectBadge: boolean): string {
  const items = rows.map((row) => {
    const title = row.title?.trim() || row.tool.display_name;
    const active = row.session_key === selectedKey ? " is-selected" : "";
    const projBadge = showProjectBadge && (row.attribution.state === "confirmed" || row.attribution.state === "automatic" || row.attribution.state === "reported")
      ? renderBadge({ label: row.attribution.project.display_name })
      : row.attribution.state === "unfiled"
        ? renderBadge({ label: uiText.text("workbench.sessions.view-unfiled") })
        : "";
    return `<button class="sessions-row${active}" type="button" role="listitem" data-session-key="${escapeHtml(row.session_key)}" data-frame-asset-title="${escapeHtml(title)}"><span class="sessions-row-head"><span class="sessions-row-title">${escapeHtml(title)}</span><time class="sessions-row-time">${escapeHtml(formatActivityTime(row.last_activity_at))}</time></span><span class="sessions-row-meta"><span>${escapeHtml(row.tool.display_name)}</span>${projBadge}${row.directory ? `<span class="sessions-row-dir">${escapeHtml(row.directory)}</span>` : ""}</span></button>`;
  }).join("");
  return `<div class="sessions-row-list" role="list">${items}</div>`;
}

function paintSurfaceList(ctx: SurfaceCtx): void {
  ctx.root.querySelectorAll<HTMLButtonElement>("[data-sessions-view]").forEach((btn) => {
    const on = btn.dataset.sessionsView === ctx.view;
    btn.classList.toggle("is-current", on);
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
  });
  ctx.bodyEl.setAttribute("aria-labelledby", `sessions-tab-${ctx.view}`);
  ctx.droidBar.hidden = !ctx.toolMeta.find((m) => m.id === ctx.toolFilter)?.can_tool_search;
  if (ctx.listRead?.state === "failed" && ctx.rows.length === 0) {
    ctx.bodyEl.innerHTML = `<div class="mw-empty mw-empty--error" role="alert"><p></p><div><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-retry>${uiText("common.control.retry")}</button></div></div>`;
    const { error, retry } = ctx.listRead;
    ctx.bodyEl.querySelector<HTMLButtonElement>("[data-sessions-retry]")!.hidden = Boolean(stepOf(error));
    molisWorkRequest.show(ctx.bodyEl.querySelector("p")!, error, uiText.text("workbench.sessions.read-failed"), { retry });
    return;
  }
  if (!ctx.listRead || (ctx.listRead.state === "loading" && !ctx.rows.length)) {
    ctx.bodyEl.innerHTML = `<p role="status" class="mw-loading">${uiText("workbench.sessions.source-reading")}</p>`;
    return;
  }
  if (!ctx.sources.some((s) => s.state !== "not_allowed" && s.state !== "unsupported")) {
    ctx.bodyEl.innerHTML = `<div class="sessions-empty-card"><strong>${uiText("workbench.sessions.onboarding-title")}</strong><span>${uiText("workbench.sessions.onboarding-body")}</span><div><button class="mw-btn mw-btn--primary mw-btn--sm" type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.choose-read-scope")}</button></div></div>`;
    return;
  }
  const shown = ctx.droidRows ?? ctx.rows;
  if (ctx.view === "unfiled") {
    ctx.bodyEl.innerHTML = renderUnfiledList({ rows: shown, projects: ctx.projects, dirtyChoices: ctx.dirtyChoices, liveSuggestions: ctx.liveSuggestions, selectedKey: ctx.selectedKey });
  } else {
    ctx.bodyEl.innerHTML = shown.length === 0
      ? `<div class="sessions-empty-card"><strong>${uiText("workbench.sessions.empty-list-title")}</strong><span>${uiText("workbench.sessions.empty-list-body")}</span></div>`
      : renderSessionRows(shown, ctx.selectedKey, ctx.view === "all");
  }
  if (!ctx.droidRows && (ctx.pageCursors.length > 1 || ctx.nextCursor)) {
    const busy = ctx.listRead?.state === "loading";
    ctx.bodyEl.innerHTML += `<div class="sessions-head-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-page="previous"${busy || ctx.pageCursors.length === 1 ? " disabled" : ""}>${uiText("workbench.sessions.previous-page")}</button><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-page="next"${busy || !ctx.nextCursor ? " disabled" : ""}>${uiText("workbench.sessions.next-page")}</button></div>`;
  }
}

function applySurfaceScopeMeta(ctx: SurfaceCtx, sc: SessionScopeWithMeta): void {
  ctx.toolMeta = sc.tool_meta;
  ctx.projects = sc.project_ai_reads.map((r) => r.project);
  ctx.toolSelect.innerHTML = `<option value="">${uiText("workbench.sessions.all-tools")}</option>` + ctx.toolMeta.filter((m) => m.group === "connected")
    .map((m) => `<option value="${escapeHtml(m.id)}"${m.id === ctx.toolFilter ? " selected" : ""}>${escapeHtml(m.display_name)}</option>`).join("");
}

async function loadSurfaceScopeMeta(ctx: SurfaceCtx): Promise<void> {
  try { applySurfaceScopeMeta(ctx, await sessionsApi.scopeRead(false)); } catch (err) { showError(err); }
}

async function loadSurfaceList(ctx: SurfaceCtx, withSuggest = true, page: "reset" | "refresh" | "next" | "previous" = "reset"): Promise<void> {
  if (page === "next" && !ctx.nextCursor || page === "previous" && ctx.pageCursors.length === 1) return;
  const pageCursors = page === "reset" ? [null] : page === "next" ? [...ctx.pageCursors, ctx.nextCursor]
    : page === "previous" ? ctx.pageCursors.slice(0, -1) : ctx.pageCursors;
  if (page === "reset") { ctx.pageCursors = [null]; ctx.nextCursor = null; }
  ctx.listRead?.controller.abort();
  const read: NonNullable<SurfaceCtx["listRead"]> = { controller: new AbortController(), state: "loading" };
  ctx.listRead = read;
  paintSurfaceList(ctx);
  try {
    const query = ctx.searchQuery.trim();
    const out = await sessionsApi.list({ view: ctx.view, cursor: pageCursors.at(-1), ...(query ? { query } : {}), ...(ctx.toolFilter ? { entry_ids: [ctx.toolFilter as never] } : {}) }, read.controller.signal);
    if (ctx.listRead !== read) return;
    ctx.pageCursors = pageCursors; ctx.nextCursor = out.next_cursor; ctx.rows = out.sessions; ctx.sources = out.sources;
    renderSourcesSection(ctx.sourcesEl, ctx.sources, ctx.sourceButton);
    ctx.unfiledBadge.hidden = !out.unfiled_count;
    if (out.unfiled_count) ctx.unfiledBadge.textContent = String(out.unfiled_count);
    const fresh = ctx.selectedKey ? ctx.rows.find((r) => r.session_key === ctx.selectedKey) : undefined;
    if (fresh && ctx.detail) { ctx.detail = { ...ctx.detail, row: fresh }; renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, ctx.detail); }
    read.state = "ready";
    if (ctx.sources.some((s) => s.state === "reading")) ctx.poller.kick(false); else ctx.poller.stop();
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
    read.state = "failed"; read.error = error;
    read.retry = () => { if (ctx.listRead === read) void loadSurfaceList(ctx, withSuggest, page); };
    if (ctx.rows.length) showError(error);
  } finally {
    if (ctx.listRead === read) paintSurfaceList(ctx);
  }
}

async function openSurfaceSession(ctx: SurfaceCtx, sessionKey: string, query = "", revalidate = false): Promise<void> {
  const seq = ++ctx.detailSeq;
  const knownRow = ctx.rows.find((r) => r.session_key === sessionKey)
    ?? ctx.droidRows?.find((r) => r.session_key === sessionKey)
    ?? (ctx.detail?.row.session_key === sessionKey ? ctx.detail.row : null);
  ctx.selectedKey = sessionKey;
  ctx.root.dataset.expanded = "true";
  ctx.detail = null;
  renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, null, true);
  for (const row of ctx.bodyEl.querySelectorAll<HTMLElement>("[data-session-key]")) {
    row.classList.toggle("is-selected", row.dataset.sessionKey === sessionKey);
  }
  ctx.detailEl.focus({ preventScroll: true });
  try {
    const hist = await sessionsApi.history({ session_key: sessionKey, ...(query ? { query } : {}) });
    if (seq !== ctx.detailSeq) return;
    ctx.detail = { row: hist.session, entries: hist.entries, olderCursor: hist.older_cursor, loadingEarlier: false, query, history: hist, error: null };
  } catch (err) {
    if (seq !== ctx.detailSeq) return;
    if (!knownRow && !revalidate) {
      const status = ctx.detailEl.querySelector<HTMLElement>('[role="status"]')!;
      status.role = "alert";
      const again = () => void openSurfaceSession(ctx, sessionKey, query);
      molisWorkRequest.show(status, err, uiText.text("workbench.sessions.read-failed"), { retry: again });
      if (!stepOf(err)) {
        const retry = document.createElement("button");
        retry.type = "button"; retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
        retry.textContent = uiText.text("common.control.retry"); retry.onclick = again;
        status.append(" ", retry);
      }
      return;
    }
    if (knownRow && !revalidate) {
      ctx.detail = { row: knownRow, entries: [], olderCursor: null, loadingEarlier: false, query, history: null, error: err,
        retry: () => { if (ctx.detailSeq === seq) void openSurfaceSession(ctx, sessionKey, query); } };
    } else {
      ctx.selectedKey = null; ctx.root.dataset.expanded = "false"; ctx.detail = null;
    }
    if (revalidate) ctx.root.removeAttribute("data-session-item");
  }
  renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, ctx.detail);
}

async function searchSurfaceTool(ctx: SurfaceCtx): Promise<void> {
  const source = ctx.sources.find(row => row.entry_id === ctx.toolFilter && row.location_key);
  const query = ctx.searchQuery.trim();
  if (!source?.location_key || !query) return;
  ctx.listRead?.controller.abort();
  const read: NonNullable<SurfaceCtx["listRead"]> = { controller: new AbortController(), state: "loading" };
  ctx.listRead = read;
  try {
    const result = await sessionsApi.toolSearch({ entry_id: source.entry_id, location_key: source.location_key, query }, read.controller.signal);
    if (ctx.listRead !== read) return;
    ctx.droidRows = result.sessions;
    ctx.droidHint.textContent = result.skipped_count > 0
      ? uiText.text("workbench.sessions.droid-skipped", { count: result.skipped_count })
      : uiText.text("workbench.sessions.droid-matched", { count: result.sessions.length });
    read.state = "ready";
  } catch (error) {
    if (ctx.listRead !== read || read.controller.signal.aborted) return;
    read.state = "failed"; read.error = error;
    read.retry = () => { if (ctx.listRead === read) void searchSurfaceTool(ctx); };
    showError(error);
  } finally {
    if (ctx.listRead === read) { paintSurfaceList(ctx); ctx.poller.kick(false); }
  }
}

async function loadEarlierEntries(ctx: SurfaceCtx): Promise<void> {
  const olderCursor = ctx.detail?.olderCursor;
  if (!ctx.detail || !olderCursor || ctx.detail.loadingEarlier) return;
  const seq = ctx.detailSeq, key = ctx.detail.row.session_key;
  ctx.detail = { ...ctx.detail, loadingEarlier: true };
  renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, ctx.detail);
  try {
    const hist = await sessionsApi.history({ session_key: key, from: { before: olderCursor } });
    if (seq !== ctx.detailSeq || ctx.detail?.row.session_key !== key) return;
    ctx.detail = { ...ctx.detail, entries: [...hist.entries, ...ctx.detail.entries], olderCursor: hist.older_cursor, loadingEarlier: false };
  } catch (err) {
    if (seq !== ctx.detailSeq || !ctx.detail) return;
    ctx.detail = { ...ctx.detail, loadingEarlier: false };
    showError(err);
  }
  renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, ctx.detail);
}

/* ───────── Surface events ───────── */

function runAttributionAction(
  act: SessionsClientActions,
  guards: EventGuards,
  row: ExternalSessionRow,
  decision: ExternalSessionAttributionInput["decision"],
  control: HTMLElement,
): void {
  const button = control instanceof HTMLButtonElement ? control : null;
  if (guards.busyAttr.has(row.session_key) || button?.disabled) return;
  guards.busyAttr.add(row.session_key);
  if (button) button.disabled = true;
  void act.applyAttribution(row, decision)
    .catch(showError)
    .finally(() => { guards.busyAttr.delete(row.session_key); if (button) button.disabled = false; });
}

function handleDetailClick(ctx: SurfaceCtx, act: SessionsClientActions, guards: EventGuards, target: HTMLElement): void {
  const copyResume = target.closest<HTMLElement>("[data-detail-copy-resume]");
  if (copyResume?.dataset.detailCopyResume) {
    void window.molisCopy!(copyResume, copyResume.dataset.detailCopyResume, { done: uiText.text("workbench.sessions.copied-command") });
    return;
  }
  const detail = ctx.detail;
  if (target.closest("[data-detail-change-attr]") && detail) { populateAttributionDialog(ctx.attrDialog, detail.row, ctx.projects); ctx.attrDialog.showModal(); return; }
  const confirmBtn = target.closest<HTMLElement>("[data-detail-confirm-project]");
  if (confirmBtn?.dataset.detailConfirmProject && detail) {
    runAttributionAction(act, guards, detail.row, { kind: "project", project_id: confirmBtn.dataset.detailConfirmProject }, confirmBtn);
    return;
  }
  if (target.closest("[data-detail-load-earlier]")) { void act.loadEarlier(); return; }
  if (target.closest("[data-detail-retry]") && detail) { void act.openSession(detail.row.session_key, detail.query); return; }
  if (target.closest("[data-detail-search-run]") && detail) {
    void act.openSession(detail.row.session_key, ctx.detailEl.querySelector<HTMLInputElement>("[data-detail-query]")?.value ?? "");
  }
}

function handleSurfaceClick(ctx: SurfaceCtx, act: SessionsClientActions, guards: EventGuards, target: HTMLElement): void {
  const page = target.closest<HTMLElement>("[data-sessions-page]")?.dataset.sessionsPage;
  if (page === "next" || page === "previous") { void act.loadPage(page); return; }
  const viewBtn = target.closest<HTMLElement>("[data-sessions-view]");
  if (viewBtn?.dataset.sessionsView) { ctx.view = viewBtn.dataset.sessionsView as SessionsViewMode; ctx.droidRows = null; void act.loadList(); return; }
  if (target.closest("[data-sessions-retry]")) { void act.retryList(); return; }
  const refreshBtn = target.closest<HTMLButtonElement>("[data-sessions-refresh]");
  if (refreshBtn) {
    if (guards.refreshing || refreshBtn.disabled) return;
    guards.refreshing = true; refreshBtn.disabled = true;
    void sessionsApi.discoveryRun({}).then(() => { act.kickPoller(); return act.loadList(); })
      .catch(showError).finally(() => { guards.refreshing = false; refreshBtn.disabled = false; });
    return;
  }
  if (target.closest("[data-sessions-droid-run]")) { void act.searchTool(); return; }
  const fileBtn = target.closest<HTMLElement>("[data-unfiled-file]");
  if (fileBtn?.dataset.unfiledFile) {
    const key = fileBtn.dataset.unfiledFile;
    const row = ctx.rows.find((r) => r.session_key === key);
    const card = ctx.root.querySelector<HTMLElement>(`[data-unfiled-card="${CSS.escape(key)}"]`);
    const chosen = ctx.root.querySelector<HTMLSelectElement>(`[data-unfiled-select="${CSS.escape(key)}"]`)?.value;
    if (row && chosen) runAttributionAction(act, guards, row, { kind: "project", project_id: chosen, suggestion_accepted: card?.dataset.suggestedProject === chosen }, fileBtn);
    return;
  }
  const keepBtn = target.closest<HTMLElement>("[data-unfiled-keep]");
  if (keepBtn?.dataset.unfiledKeep) {
    const row = ctx.rows.find((r) => r.session_key === keepBtn.dataset.unfiledKeep);
    if (row) runAttributionAction(act, guards, row, { kind: "leave_unfiled" }, keepBtn);
    return;
  }
  const rowBtn = target.closest<HTMLElement>("[data-session-key]");
  if (rowBtn?.dataset.sessionKey) { void act.openSession(rowBtn.dataset.sessionKey); return; }
  if (target.closest("[data-sessions-back]")) { act.clearDetail(); return; }
  handleDetailClick(ctx, act, guards, target);
}

function bindSessionsClientEvents(ctx: SurfaceCtx, act: SessionsClientActions): void {
  const guards: EventGuards = { refreshing: false, busyAttr: new Set() };
  ctx.root.addEventListener("click", (event) => { const target = event.target as HTMLElement | null; if (target) handleSurfaceClick(ctx, act, guards, target); });
  ctx.root.addEventListener("change", (event) => {
    const el = event.target as HTMLElement | null;
    if (el === ctx.toolSelect) {
      ctx.toolFilter = ctx.toolSelect.value; ctx.droidRows = null;
      ctx.droidHint.textContent = uiText.text("workbench.sessions.droid-search-hint");
      void act.loadList(); return;
    }
    const unfiledSel = el?.closest<HTMLSelectElement>("[data-unfiled-select]");
    if (unfiledSel?.dataset.unfiledSelect) ctx.dirtyChoices.set(unfiledSel.dataset.unfiledSelect, unfiledSel.value);
  });
  ctx.root.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (event.key === "Enter" && target.hasAttribute("data-detail-query")) {
      event.preventDefault(); if (ctx.detail) void act.openSession(ctx.detail.row.session_key, (target as HTMLInputElement).value); return;
    }
    if (event.key === "Enter" && target === ctx.searchInput && !ctx.root.querySelector<HTMLElement>("[data-sessions-droid-bar]")?.hidden) {
      event.preventDefault(); void act.searchTool(); return;
    }
    const tabBtn = target.closest<HTMLButtonElement>("[data-sessions-view]");
    const next = tabBtn && nextRovingTab([...ctx.root.querySelectorAll<HTMLButtonElement>("[data-sessions-view]")], tabBtn, event.key);
    if (next?.dataset.sessionsView) { event.preventDefault(); ctx.view = next.dataset.sessionsView as SessionsViewMode; ctx.droidRows = null; void act.loadList(); next.focus(); }
  });
  ctx.searchInput.addEventListener("input", () => { ctx.searchQuery = ctx.searchInput.value; ctx.droidRows = null; void act.loadList(); });
  ctx.attrDialog.querySelector("[data-sessions-attr-cancel]")?.addEventListener("click", () => ctx.attrDialog.close());
  ctx.attrDialog.querySelector("[data-sessions-attr-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const detail = ctx.detail, submitBtn = ctx.attrDialog.querySelector<HTMLButtonElement>("[data-sessions-attr-submit]");
    if (!detail || guards.busyAttr.has(detail.row.session_key) || submitBtn?.disabled) return;
    const val = ctx.attrDialog.querySelector<HTMLSelectElement>("[data-sessions-attr-select]")?.value || "";
    const decision = val === "__unfiled__" ? { kind: "leave_unfiled" as const } : val === "__undo__" ? { kind: "undo" as const } : val === "__clear__" ? { kind: "clear" as const } : { kind: "project" as const, project_id: val };
    guards.busyAttr.add(detail.row.session_key);
    if (submitBtn) submitBtn.disabled = true;
    void act.applyAttribution(detail.row, decision).then(() => ctx.attrDialog.close()).catch((err: Error) => {
      const errEl = ctx.attrDialog.querySelector<HTMLElement>("[data-sessions-attr-error]");
      if (errEl) { errEl.hidden = false; molisWorkRequest.show(errEl, err, uiText.text("common.request-client.can-t-do-that-right-now-try-again")); }
    }).finally(() => { guards.busyAttr.delete(detail.row.session_key); if (submitBtn) submitBtn.disabled = false; });
  });
  ctx.root.addEventListener("molis-work:view-refresh", () => { void act.loadList(); });
  ctx.root.addEventListener("molis-work:select-item", (event) => {
    const d = (event as CustomEvent<{ itemId?: string | null; panel?: string; intent?: string }>).detail;
    if (d?.panel === "unfiled" || d?.panel === "all" || d?.panel === "project") { ctx.view = d.panel; void act.loadList(); }
    if (d?.itemId !== undefined) ctx.root.toggleAttribute("data-session-item", !!d.itemId && d.intent === "restore");
    if (d?.itemId) void act.openSession(d.itemId);
    else if (d?.itemId === null) act.clearDetail();
  });
}

function mountSessionsSurface(root: HTMLElement, scopeSheet: ScopeSheetController, showToast?: (msg: string, isError?: boolean) => void): void {
  const q = <T extends HTMLElement = HTMLElement>(sel: string): T => root.querySelector<T>(sel)!;
  let ctx: SurfaceCtx;
  const poller = createDiscoveryPoller({
    isActive: () => root.isConnected && !root.closest("[hidden], [data-surface-pool]") && ctx.listRead?.state !== "loading" && ctx.sources.some((s) => s.state === "reading"),
    async onTick() { await loadSurfaceList(ctx, false, "refresh"); return ctx.sources.some((s) => s.state === "reading"); },
  });
  ctx = {
    root, sourcesEl: q("[data-sessions-sources]"), sourceButton: q("[data-sources-toggle]"), bodyEl: q("[data-sessions-body]"),
    detailEl: q("[data-sessions-detail]"), detailEmptyEl: q("[data-sessions-detail-empty]"),
    toolSelect: q("[data-sessions-tool-filter]"), searchInput: q("[data-sessions-search]"),
    droidBar: q("[data-sessions-droid-bar]"), droidHint: q("[data-sessions-droid-hint]"),
    unfiledBadge: q("[data-sessions-unfiled-count]"), attrDialog: ensureAttributionDialog(), poller,
    view: currentProjectId() ? "project" : "all", toolFilter: "", searchQuery: "",
    rows: [], droidRows: null, sources: [], toolMeta: [], projects: [],
    selectedKey: null, detail: null, listRead: null, pageCursors: [null], nextCursor: null, detailSeq: 0, dirtyChoices: new Map(), liveSuggestions: new Map(),
  };
  const retryingEntries = new Set<string>();
  ctx.sourceButton.onclick = () => ctx.sourcesEl.showModal();
  bindSourcesEvents(ctx.sourcesEl, {
    onRetry: (entryId) => {
      if (retryingEntries.has(entryId)) return;
      retryingEntries.add(entryId);
      void sessionsApi.discoveryRun({ entry_id: entryId as never })
        .then(() => { ctx.poller.kick(true); return loadSurfaceList(ctx, false); })
        .catch(showError).finally(() => { retryingEntries.delete(entryId); });
    },
  });
  bindSessionsClientEvents(ctx, {
    loadList: (w) => loadSurfaceList(ctx, w),
    retryList: () => loadSurfaceScopeMeta(ctx).then(() => loadSurfaceList(ctx)),
    paintList: () => paintSurfaceList(ctx),
    loadPage: page => loadSurfaceList(ctx, true, page),
    searchTool: () => searchSurfaceTool(ctx),
    openSession: (id, s) => openSurfaceSession(ctx, id, s),
    loadEarlier: () => loadEarlierEntries(ctx),
    clearDetail: () => {
      const selected = ctx.selectedKey;
      ++ctx.detailSeq; ctx.selectedKey = null; ctx.detail = null;
      root.dataset.expanded = "false";
      renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, null);
      if (!selected) return;
      const row = ctx.bodyEl.querySelector<HTMLElement>(`[data-session-key="${CSS.escape(selected)}"]`);
      row?.classList.remove("is-selected");
      (row ?? ctx.searchInput).focus({ preventScroll: true });
    },
    applyAttribution: async (row, decision) => {
      const updated = await sessionsApi.attributionSet({ session_key: row.session_key, decision });
      ctx.dirtyChoices.delete(row.session_key);
      if (ctx.detail?.row.session_key === row.session_key) { ctx.detail = { ...ctx.detail, row: updated }; renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, ctx.detail); }
      await loadSurfaceList(ctx);
    },
    kickPoller: () => ctx.poller.kick(true),
    toast: (msg, err) => showToast?.(msg, err),
  });
  scopeSheet.onSaved(scope => {
    const selected = ctx.selectedKey, query = ctx.detail?.query ?? "", seq = ++ctx.detailSeq;
    ctx.listRead?.controller.abort(); ctx.listRead = null;
    ctx.rows = []; ctx.droidRows = null; ctx.selectedKey = null; ctx.detail = null;
    ctx.pageCursors = [null]; ctx.nextCursor = null; ctx.liveSuggestions.clear(); ctx.dirtyChoices.clear();
    renderDetailPane(ctx.detailEl, ctx.detailEmptyEl, null);
    applySurfaceScopeMeta(ctx, scope);
    void loadSurfaceList(ctx).then(() => { if (selected && seq === ctx.detailSeq) return openSurfaceSession(ctx, selected, query, true); });
  });
  paintSurfaceList(ctx);
  void loadSurfaceScopeMeta(ctx).then(() => loadSurfaceList(ctx));
}

interface SessionsHost {
  readonly root: HTMLElement;
  readonly showToast?: (message: string, isError?: boolean) => void;
}

declare global {
  var molisOpenSessionsScope: ((tab?: ScopeTabId, options?: { overlay?: boolean }) => Promise<void>) | undefined;
}

const scopeSheet = createSessionsScopeSheet();
globalThis.molisWorkbenchPluginFactories ||= {};
globalThis.molisWorkbenchPluginFactories.sessions = (host: SessionsHost) => {
  mountSessionsSurface(host.root, scopeSheet, host.showToast);
};
globalThis.molisOpenSessionsScope = (tab = "tools", options = {}) => scopeSheet.open(tab, options);
