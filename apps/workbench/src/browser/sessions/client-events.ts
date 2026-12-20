import { toastFailure } from "../failure-toast.js";
import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ExternalSessionAttributionInput, ExternalSessionRow, ExternalSessionSource } from "@molis-ai/molis-work-contracts/services/sessions";
import { closeReaderLayer, revealSearch } from "./reader.js";
import { sessionsApi } from "./api.js";
import { populateAttributionDialog, type DetailViewState } from "./detail-view.js";
import { nextRovingTab } from "./poll.js";

const uiText = globalThis.t;

export type SessionsViewMode = "project" | "all" | "unfiled";

export interface SessionsSurfaceMutable {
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
  droidRows: ExternalSessionRow[] | null;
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
  clearDetail(): void;
  stepHit(direction: number): void;
  select(row: ExternalSessionRow): void;
  back(): void;
  organize(): void;
  loadEarlier(): Promise<void>;
  applyAttribution(
    row: ExternalSessionRow,
    decision: ExternalSessionAttributionInput["decision"],
  ): Promise<void>;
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
    ctx.droidRows = null;
    void act.loadList();
    ctx.searchInput.focus();
    return;
  }
  const page = target.closest<HTMLElement>("[data-sessions-page]")?.dataset.sessionsPage;
  if (page === "next" || page === "previous") { void act.loadPage(page); return; }
  const viewBtn = target.closest<HTMLElement>("[data-sessions-view]");
  if (viewBtn?.dataset.sessionsView) {
    ctx.view = viewBtn.dataset.sessionsView as SessionsViewMode;
    ctx.droidRows = null;
    void act.loadList();
    return;
  }
  if (target.closest("[data-sessions-retry]")) {
    void act.retryList();
    return;
  }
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
  if (rowBtn?.dataset.sessionKey) {
    const row = (ctx.droidRows ?? ctx.rows).find(r => r.session_key === rowBtn.dataset.sessionKey);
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
    const rows = ctx.droidRows ?? ctx.rows;
    const i = rows.findIndex(r => r.session_key === ctx.detail!.row.session_key);
    const row = rows[i + (target.closest("[data-detail-prev]") ? -1 : 1)];
    if (i >= 0 && row) act.select(row);
    else if (i >= 0 && !ctx.droidRows) void act.loadPage(target.closest("[data-detail-prev]") ? "previous" : "next", true);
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
    if (detail.retry) detail.retry(); else void act.openSession(detail.row.session_key, detail.query);
    return;
  }
  if (target.closest("[data-detail-search-run]") && detail) {
    void act.openSession(detail.row.session_key, ctx.detailEl.querySelector<HTMLInputElement>("[data-detail-query]")?.value.trim() ?? "");
  }
}

export function bindSessionsClientEvents(ctx: SessionsSurfaceMutable, act: SessionsClientActions, signal?: AbortSignal): void {
  const guards: EventGuards = { refreshing: false, busyAttr: new Set() };
  document.addEventListener("click", event => {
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
      ctx.droidRows = null;
      ctx.droidHint.textContent = uiText.text("workbench.sessions.droid-search-hint");
      void act.loadList();
      return;
    }
    const unfiledSel = el?.closest<HTMLSelectElement>("[data-unfiled-select]");
    if (unfiledSel?.dataset.unfiledSelect) ctx.dirtyChoices.set(unfiledSel.dataset.unfiledSelect, unfiledSel.value);
  });

  ctx.root.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("dialog[open]")) return;
    if (event.key === "Escape") {
      const menu = ctx.root.querySelector<HTMLDetailsElement>(".sessions-menu[open]");
      if (menu) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      } else if (ctx.root.dataset.expanded === "true") {
        if (!closeReaderLayer(ctx.detailEl)) { act.clearDetail(); act.back(); }
      } else return;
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
      ctx.droidRows = null;
      void act.loadList();
      next.focus();
    }
  });

  ctx.searchInput.addEventListener("input", () => {
    ctx.searchQuery = ctx.searchInput.value;
    ctx.droidRows = null;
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
    const d = (event as CustomEvent<{ itemId?: string | null; panel?: string; intent?: string }>).detail;
    if (d?.panel === "unfiled" || d?.panel === "all" || d?.panel === "project") {
      ctx.view = d.panel;
      void act.loadList();
    }
    if (d?.itemId !== undefined) ctx.root.toggleAttribute("data-session-item", !!d.itemId && d.intent === "restore");
    if (d?.itemId) void act.openSession(d.itemId);
    else if (d?.itemId === null) act.clearDetail();
  });
}
