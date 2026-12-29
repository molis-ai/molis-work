import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { SettingsValues, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ObservationCleanupPreview,
  ObservationCleanupResult,
  ObservationCoverageGetOutput,
  ObservationCoverageScopeFilter,
  ObservationRecordKind,
  ObservationRetentionMode,
  ObservationSettingsUpdateInput,
  ObservationSettingsView,
  ObservationSpaceView,
} from "@molis-ai/molis-work-contracts/services/observation";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORK_RECORD_STYLES } from "@molis-ai/molis-work-design-system/work-records";
import { invalidateUsage } from "./usage-consent.js";
import {
  alertHtml,
  btnHtml,
  cleanupScopePayload,
  confirmedCleanupScope,
  renderCleanTab,
  renderCleanupDialog,
  renderGapsTab,
  renderScopeTab,
  renderSpaceTab,
  selectedCleanupKinds,
  todayStr,
  type WorkRecordsProject,
  type WorkRecordsState,
  type WorkRecordsTab,
} from "./views.js";

const PAGE_STYLES = `
  .wr-page { display: grid; gap: 24px; min-width: 0; }
  .wr-page > .mw-tabs { margin-top: -8px; min-width: 0; }
  .wr-page > .mw-tabs > .mw-tabs__list { flex-wrap: wrap; }
  .wr-block { display: grid; gap: 16px; min-width: 0; }
  .wr-block > section { display: grid; gap: 8px; min-width: 0; }
  .wr-block h2 { margin: 0; font-size: 13px; font-weight: var(--weight-title, 600); color: var(--ink); }
  .wr-block .wr-sub { margin: 0; font-size: 12px; color: var(--muted); }
  :where(.wr-page) .mw-mark { display: inline-grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: var(--r-control); background: var(--paper); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-soft); }
  :where(.wr-page) .mw-mark svg { width: 16px; height: 16px; }
  .wr-page .mw-items { display: grid; grid-template-columns: minmax(0, 1fr); width: 100%; min-width: 0; margin: 0; padding: 6px; list-style: none; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper); }
  .wr-page .mw-item { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 6px 6px 10px; border-radius: var(--r-row); transition: background-color var(--dur-hover, 130ms) var(--ease-quint); }
  .wr-page .mw-item:is(:hover, :focus-within) { background: var(--nav-hover); }
  .wr-page .mw-item > span:nth-child(2) { display: flex; align-items: baseline; gap: 8px; flex: 1 1 auto; min-width: 0; }
  .wr-page .mw-item strong { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--ink); font-size: 13px; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
  .wr-page .mw-item small { flex: 1 1 0; min-width: 0; margin: 0; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 1.5; text-overflow: ellipsis; white-space: nowrap; }
  .wr-page .mw-item__end { display: flex; align-items: center; gap: 8px; flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  /* A setting here is the settings page's own row in its card (settings-rows.ts); the card sits inside this page's titled part. */
  .wr-page .mw-settings-section { margin: 0; }
  .wr-page .mw-setting-row__copy > span { overflow-wrap: anywhere; }
  .wr-page .mw-setting-row__control .mw-select { width: auto; min-width: 140px; }
  .wr-page :is(.mw-setting-row__control, .wr-filter, .mw-ix-actions) .mw-select-picker { width: auto; min-width: 140px; }
  .wr-page .mw-stat { display: grid; align-content: start; gap: 4px; padding: 16px; min-width: 0; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper); }
  .wr-page .mw-stat > p { margin: 0; font-size: 12px; color: var(--muted); }
  .wr-page .mw-stat strong { font-size: 24px; line-height: 32px; font-weight: var(--weight-title, 600); color: var(--ink); letter-spacing: -.01em; font-variant-numeric: tabular-nums; }
  .wr-page .mw-stat strong small { margin-left: 4px; font-size: 13px; font-weight: var(--weight-control, 500); letter-spacing: 0; color: var(--muted); }
  .wr-page .mw-stat__delta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-height: 20px; font-size: 12px; color: var(--muted); }
  .wr-page .mw-meter { max-width: 100%; }
  .mw-items > .wr-more { display: grid; gap: 6px; margin: 0 0 6px 54px; font-size: 12px; line-height: 1.6; color: var(--ink-soft); list-style: none; overflow-wrap: anywhere; }
  .mw-items > .wr-more b { font-weight: var(--weight-control, 500); color: var(--ink); margin-right: 6px; }
  .wr-lock { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; color: var(--muted); }
  .wr-lock svg { width: 14px; height: 14px; flex: none; }
  .wr-impact { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; font-size: 12px; color: var(--ink-soft); }
  .wr-impact li { display: flex; gap: 8px; align-items: flex-start; }
  .wr-impact svg { width: 14px; height: 14px; flex: none; margin-top: 2px; }
  .wr-impact .lose svg { color: var(--amber); }
  .wr-impact .ok svg { color: var(--green); }
  .wr-dialog-body { display: grid; gap: 16px; min-width: 0; }
  .wr-dialog-body .mw-field .mw-ix-actions { display: flex; flex-wrap: nowrap; gap: 8px; align-items: center; }
  .wr-dialog-body .mw-field .mw-ix-actions > * { min-width: 0; }
  .wr-dialog-body .mw-field .mw-ix-actions .mw-input[type="date"] { flex: 1 1 0; width: auto; min-width: 140px; }
  .wr-size { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
  .wr-size strong { font-size: 20px; font-weight: var(--weight-title, 600); color: var(--ink); font-variant-numeric: tabular-nums; }
  .wr-size span { font-size: 12px; color: var(--muted); }
  .wr-filter { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; min-width: 0; }
  .wr-filter .mw-select { width: auto; min-width: 140px; }
  .wr-block .mw-collapsible summary .mw-status { margin-left: 8px; }
  @media (max-width: 600px) {
    .mw-items > .wr-more { margin-left: 10px; }
    .wr-page .mw-item { align-items: flex-start; padding-block: 8px; }
    .wr-page .mw-item > span:nth-child(2) { flex-direction: column; align-items: flex-start; gap: 2px; }
    .wr-page .mw-item strong, .wr-page .mw-item small { white-space: normal; overflow-wrap: anywhere; flex: unset; }
    .wr-dialog-body .mw-field .mw-ix-actions { flex-wrap: wrap; }
  }
`;

function addWorkRecordsStyles(): void {
  if (document.querySelector("style[data-work-records-styles]")) return;
  const style = document.createElement("style");
  style.dataset.workRecordsStyles = "";
  style.textContent = PAGE_STYLES + WORK_RECORD_STYLES;
  document.head.append(style);
}

function postObservation<T>(path: string, body: object = {}, fallback = globalThis.t.text("workbench.settings-work-records.load-failed")): Promise<T> {
  return (globalThis as typeof globalThis & { molisWorkRequest: UiRequest }).molisWorkRequest("/api/observation/" + path, { body, fallback }) as Promise<T>;
}

function parseProjects(raw: string | undefined): WorkRecordsProject[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WorkRecordsProject[]) : [];
  } catch {
    return [];
  }
}

function panelFocusSelector(panel: HTMLElement): string | null {
  const active = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement) ? document.activeElement : null;
  if (!active) return null;
  if (active.dataset.wrUse) return `[data-wr-use="${CSS.escape(active.dataset.wrUse)}"]`;
  if (active.hasAttribute("data-wr-period")) return "[data-wr-period]";
  if (active.hasAttribute("data-wr-rem-input")) return "[data-wr-rem-input]";
  if (active.hasAttribute("data-wr-ver")) return "[data-wr-ver]";
  if (active.dataset.wrFilter) return `[data-wr-filter="${CSS.escape(active.dataset.wrFilter)}"]`;
  if (active.dataset.wrOpen) return `[data-wr-open="${CSS.escape(active.dataset.wrOpen)}"]`;
  if (active.dataset.wrAct) return `[data-wr-act="${CSS.escape(active.dataset.wrAct)}"]`;
  if (active.dataset.wrStep) return `[data-wr-step="${CSS.escape(active.dataset.wrStep)}"]`;
  const key = active.closest("[data-wr-key]")?.getAttribute("data-wr-key");
  return key ? `[data-wr-key="${CSS.escape(key)}"] > summary` : null;
}

/** One change on this page: a switch of the recorder, or one of the two settings kept with a revision. */
type WorkRecordsPatch = ObservationSettingsUpdateInput & { readonly retention_mode?: ObservationRetentionMode; readonly space_reminder_bytes?: number | null };

interface WorkRecordsActions {
  readonly root: HTMLElement;
  readonly dlg: HTMLDialogElement | null;
  readonly projects: readonly WorkRecordsProject[];
  readonly S: WorkRecordsState;
  render(): void;
  showError(err: unknown): void;
  loadAll(): Promise<void>;
  refreshFilter(): void;
  refreshPreview(): Promise<void>;
  updateSettings(patch: WorkRecordsPatch, msg?: string): Promise<void>;
}

function bindWorkRecordsEvents(ctx: WorkRecordsActions): void {
  const { root, dlg, projects, S, render, showError, loadAll, refreshFilter, refreshPreview, updateSettings } = ctx;
  const readText = globalThis.t.text;

  const cancelPeriod = () => {
    S.periodDraft = undefined;
    render();
    const select = root.querySelector<HTMLElement>("[data-wr-period]");
    (select?.parentElement?.querySelector<HTMLElement>("[data-mw-select-trigger]") ?? select)?.focus();
  };

  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && S.periodDraft && !S.busy && !S.dlgOpen && !e.defaultPrevented &&
        e.target instanceof Element && e.target.closest("[data-wr-panel]") && !root.querySelector('[data-mw-select-trigger][aria-expanded="true"]')) {
      e.preventDefault();
      e.stopPropagation();
      cancelPeriod();
      return;
    }
    const tab = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-wr-tab]") : null;
    if (!tab) return;
    const tabs = [...root.querySelectorAll<HTMLElement>("[data-wr-tab]")];
    const at = tabs.indexOf(tab);
    if (at < 0) return;
    let next = -1;
    if (e.key === "ArrowRight") next = (at + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (at - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const target = tabs[next]!;
    S.tab = target.dataset.wrTab as WorkRecordsTab;
    render();
    target.focus({ preventScroll: true });
  });

  root.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const tab = target.closest<HTMLElement>("[data-wr-tab]");
    if (tab?.dataset.wrTab) { S.tab = tab.dataset.wrTab as WorkRecordsTab; render(); return; }
    const goto = target.closest<HTMLElement>("[data-wr-goto]");
    if (goto?.dataset.wrGoto) { S.tab = goto.dataset.wrGoto as WorkRecordsTab; S.dlgOpen = false; render(); return; }
    const openBtn = target.closest<HTMLElement>("[data-wr-open]");
    if (openBtn?.dataset.wrOpen) { const k = openBtn.dataset.wrOpen; S.open[k] = !S.open[k]; render(); return; }
    const filterBtn = target.closest<HTMLElement>("[data-wr-filter]");
    if (filterBtn?.dataset.wrFilter) {
      S.scopeFilter = filterBtn.dataset.wrFilter as ObservationCoverageScopeFilter;
      refreshFilter();
      return;
    }
    const stepBtn = target.closest<HTMLElement>("[data-wr-step]");
    if (stepBtn?.dataset.wrStep) {
      const input = root.querySelector<HTMLInputElement>("[data-wr-rem-input]")!;
      if (!input.reportValidity()) return;
      const gb = Math.max(0, Math.round((input.valueAsNumber + Number(stepBtn.dataset.wrStep)) * 1e9)) / 1e9;
      S.reminderDraft = { gb: String(gb) };
      render();
      return;
    }
    const act = target.closest<HTMLElement>("[data-wr-act]")?.dataset.wrAct;
    if (!act) return;
    if (act === "reload") { void loadAll(); return; }
    if (act === "retryCoverage") { refreshFilter(); return; }
    if (act === "cancelPeriod") { cancelPeriod(); return; }
    if (act === "applyPeriod" && S.periodDraft) { void updateSettings({ retention_mode: S.periodDraft }); return; }
    if (act === "pause") { void updateSettings({ paused: true }, readText("workbench.settings-work-records.paused-alert-title")); return; }
    if (act === "resume") { void updateSettings({ paused: false }, readText("workbench.settings-work-records.st-recording")); return; }
    if (act === "openDlg") { S.dlgOpen = true; S.preview = null; renderCleanupDialog(dlg, S, projects); void refreshPreview(); return; }
    if (act === "closeDlg") { e.preventDefault(); S.dlgOpen = false; renderCleanupDialog(dlg, S, projects); return; }
    if (act === "retryPreview") { e.preventDefault(); void refreshPreview(); return; }
    if (act === "applyDlg") {
      const confirmed = confirmedCleanupScope(S);
      if (!confirmed) return;
      e.preventDefault();
      if (S.busy) return;
      S.busy = true; S.cleanupDone = null; render();
      void (async () => {
        try {
          S.cleanupDone = await postObservation<ObservationCleanupResult>("cleanup/apply", confirmed, readText("workbench.settings-work-records.cleanup-unconfirmed"));
          S.dlgOpen = false;
          await loadAll();
        } catch (error) {
          // Some or all records may already be gone. Only a fresh preview can enable another deletion.
          S.preview = null; S.previewScope = undefined; S.previewSeq++;
          if (S.dlgOpen) S.previewError = { error, applying: true };
          else if (root.isConnected) showError(error);
        } finally {
          S.busy = false;
          if (root.isConnected) render();
          invalidateUsage();
        }
      })();
      return;
    }
    if (act === "editRem") {
      S.tab = "space";
      S.reminderDraft ??= { gb: String(S.settings?.space_reminder_bytes != null ? S.settings.space_reminder_bytes / 1e9 : 2) };
      render();
      return;
    }
    if (act === "remSave") {
      const inputEl = root.querySelector<HTMLInputElement>("[data-wr-rem-input]");
      if (!inputEl?.reportValidity()) return;
      S.reminderDraft = { gb: inputEl.value };
      void updateSettings({ space_reminder_bytes: Math.round(inputEl.valueAsNumber * 1e9) });
    }
  });

  // Keep each edit, including a return to the same digits before the pending save finishes.
  root.addEventListener("input", (e) => {
    const input = e.target;
    if (input instanceof HTMLInputElement && input.hasAttribute("data-wr-rem-input")) S.reminderDraft = { gb: input.value };
  });

  root.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement)) return;
    if (t instanceof HTMLInputElement && t.dataset.wrUse) { void updateSettings({ uses: { [t.dataset.wrUse]: t.checked } }); return; }
    if (t instanceof HTMLSelectElement && t.hasAttribute("data-wr-period") && S.settings && !S.busy) {
      const next = t.value as ObservationRetentionMode;
      const current = S.settings.retention;
      // Every fixed period starts a sweep. Only the explicit apply action may start it.
      S.periodDraft = next !== current.mode && next !== "keep" && next !== "manual" ? next : undefined;
      if (S.periodDraft || next === current.mode) {
        render();
        root.querySelector<HTMLElement>("[data-wr-act=cancelPeriod]")?.focus();
      } else void updateSettings({ retention_mode: next });
      return;
    }
    if (t instanceof HTMLInputElement && t.dataset.wrAct === "remToggle") {
      if (t.checked) { S.reminderDraft = { gb: "2" }; render(); } else void updateSettings({ space_reminder_bytes: null });
      return;
    }
    if (t instanceof HTMLInputElement && t.hasAttribute("data-wr-rem-input")) {
      if (!t.reportValidity()) return;
      S.reminderDraft = { gb: t.value };
      if (!root.querySelector("[data-wr-act=remSave]")) render();
      return;
    }
    if (t instanceof HTMLSelectElement && t.hasAttribute("data-wr-ver")) {
      S.versionFilter = t.value;
      refreshFilter();
      return;
    }
    if (t instanceof HTMLSelectElement && t.hasAttribute("data-wr-dlg-range")) { S.dlgRange = t.value as "before" | "span"; renderCleanupDialog(dlg, S, projects); void refreshPreview(); return; }
    if (t instanceof HTMLInputElement && t.hasAttribute("data-wr-dlg-before")) { S.dlgBefore = t.value; void refreshPreview(); return; }
    if (t instanceof HTMLInputElement && t.hasAttribute("data-wr-dlg-since")) { S.dlgSince = t.value; void refreshPreview(); return; }
    if (t instanceof HTMLInputElement && t.hasAttribute("data-wr-dlg-until")) { S.dlgUntil = t.value; void refreshPreview(); return; }
    if (t instanceof HTMLSelectElement && t.hasAttribute("data-wr-dlg-project")) { S.dlgProject = t.value; void refreshPreview(); return; }
    if (t instanceof HTMLInputElement && t.dataset.wrDk) { S.dlgKinds[t.dataset.wrDk as ObservationRecordKind] = t.checked; renderCleanupDialog(dlg, S, projects); void refreshPreview(); }
  });

  root.addEventListener("toggle", (e) => {
    const d = e.target;
    if (d instanceof HTMLDetailsElement && d.dataset.wrKey) S.open[d.dataset.wrKey] = d.open;
  }, true);

  dlg?.addEventListener("cancel", (e) => { e.preventDefault(); S.dlgOpen = false; renderCleanupDialog(dlg, S, projects); });
  dlg?.addEventListener("close", () => { if (!dlg.open) S.dlgOpen = false; });
}

function initialWorkRecordsState(): WorkRecordsState {
  return {
    tab: "scope", open: {}, settings: null, space: null, coverage: null, busy: false,
    cleanupDone: null, scopeFilter: "all", versionFilter: "all", dlgOpen: false, dlgRange: "before",
    dlgBefore: todayStr(90), dlgSince: todayStr(90), dlgUntil: todayStr(0), dlgProject: "all",
    dlgKinds: { user: true, ai: true, content: true, flow: true, present: true }, preview: null, previewSeq: 0,
  };
}

export function mountWorkRecords(root: HTMLElement): () => void {
  const readText = globalThis.t.text;
  const panel = root.querySelector<HTMLElement>("[data-wr-panel]");
  const errBox = root.querySelector<HTMLElement>("[data-wr-error]");
  const dlg = root.querySelector<HTMLDialogElement>("[data-wr-dialog]");
  const projects = parseProjects(root.dataset.wrProjects);
  const S = initialWorkRecordsState();
  if (root.dataset.wrInitialTab) {
    S.tab = root.dataset.wrInitialTab as WorkRecordsTab;
    delete root.dataset.wrInitialTab;
  }
  const revisions = new Map<string, string>();
  let pending: SettingsWriteInput | undefined;
  let coverageSeq = 0, loadSeq = 0;

  const showError = (err: unknown, saved = false) => {
    if (!errBox) return;
    if (!err) { errBox.hidden = true; errBox.innerHTML = ""; return; }
    errBox.hidden = false;
    const failure = '<span data-wr-failure></span>';
    errBox.innerHTML = alertHtml(saved ? "warning" : "danger",
      saved ? escapeHtml(readText("workbench.settings-work-records.saved-refresh-failed")) : failure,
      saved ? failure : "", btnHtml(readText("common.control.retry"), { attrs: { "data-wr-act": "reload" } }));
    molisWorkRequest.show(errBox.querySelector("[data-wr-failure]")!, err, readText("workbench.settings-work-records.load-failed"));
  };

  const render = () => {
    if (S.tab !== "clean") S.periodDraft = undefined;
    root.querySelectorAll<HTMLElement>("[data-wr-tab]").forEach((btn) => {
      const active = btn.dataset.wrTab === S.tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
      btn.tabIndex = active ? 0 : -1;
    });
    if (!panel) return;
    panel.setAttribute("aria-labelledby", "wr-tab-" + S.tab);
    if (!S.settings || !S.space || !S.coverage) return;
    const focusSelector = panelFocusSelector(panel);
    panel.innerHTML = S.tab === "clean" ? renderCleanTab(S) : S.tab === "space" ? renderSpaceTab(S) : S.tab === "gaps" ? renderGapsTab(S) : renderScopeTab(S);
    if (S.tab === "gaps" && S.filterRead && S.filterRead !== "pending") {
      molisWorkRequest.show(panel.querySelector("[data-wr-filter-error]")!, S.filterRead.error, readText("workbench.settings-work-records.load-failed"));
    }
    if (focusSelector) panel.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
    renderCleanupDialog(dlg, S, projects);
  };

  const refreshPreview = async () => {
    if (!S.dlgOpen) return;
    const seq = ++S.previewSeq;
    S.preview = null; S.previewScope = undefined; S.previewError = undefined;
    renderCleanupDialog(dlg, S, projects);
    if (!selectedCleanupKinds(S).length) return;
    const scope = cleanupScopePayload(S);
    try {
      const res = await postObservation<ObservationCleanupPreview>("cleanup/preview", scope);
      if (seq === S.previewSeq && S.dlgOpen && root.isConnected) { S.previewScope = scope; S.preview = res; renderCleanupDialog(dlg, S, projects); }
    } catch (err) {
      if (seq === S.previewSeq && S.dlgOpen && root.isConnected) { S.previewError = { error: err }; renderCleanupDialog(dlg, S, projects); }
    }
  };

  const fetchCoverage = async () => {
    const seq = ++coverageSeq, filter = S.filterRead;
    try {
      const coverage = await postObservation<ObservationCoverageGetOutput>("coverage", {
        use: "lookback", all_projects: true, scope_filter: S.scopeFilter,
        ...(S.versionFilter !== "all" ? { platform_version: S.versionFilter } : {}),
      });
      if (seq !== coverageSeq) return;
      S.coverage = coverage;
      S.filterRead = undefined;
    } catch (error) {
      if (seq !== coverageSeq) return;
      if (!filter) throw error;
      S.filterRead = { error };
    } finally {
      if (filter && seq === coverageSeq && root.isConnected && S.tab === "gaps") render();
    }
  };

  const refreshFilter = () => {
    S.filterRead = "pending";
    render();
    void fetchCoverage();
  };

  const loadAll = async () => {
    const seq = ++loadSeq;
    showError(null);
    try {
      const [settings, space, preferences] = await Promise.all([
        postObservation<ObservationSettingsView>("settings"),
        postObservation<ObservationSpaceView>("space"),
        postObservation<SettingsValues>("preferences/read", { keys: ["observation.retention", "observation.space_reminder"] }),
        fetchCoverage(),
      ]);
      if (seq !== loadSeq || !root.isConnected) return;
      for (const preference of preferences.values) revisions.set(preference.key, preference.revision);
      S.periodDraft = undefined;
      S.settings = settings; S.space = space;
      render();
    } catch (err) { if (seq === loadSeq && root.isConnected) showError(err); }
  };

  const updateSettings = async (patch: WorkRecordsPatch, msg = "") => {
    if (S.busy) return;
    ++loadSeq;
    const submitted = S.reminderDraft;
    let confirmed = false;
    S.busy = true; showError(null); render();
    try {
      const preference: { key: string; value: JsonValue } | undefined = patch.retention_mode !== undefined ? { key: "observation.retention", value: patch.retention_mode }
        : patch.space_reminder_bytes !== undefined ? { key: "observation.space_reminder", value: patch.space_reminder_bytes === null ? {} : { bytes: patch.space_reminder_bytes } }
        : undefined;
      if (preference) {
        const revision = revisions.get(preference.key);
        if (revision === undefined) { await loadAll(); return; }
        const change = { set: preference.value };
        if (pending?.key !== preference.key || pending.expected_revision !== revision || JSON.stringify(pending.change) !== JSON.stringify(change)) {
          pending = { key: preference.key, layer: "personal", change, expected_revision: revision, request_id: crypto.randomUUID() };
        }
        const saved = await postObservation<SettingsValues>("preferences/write", pending, readText("workbench.settings-work-records.save-failed"));
        for (const setting of saved.values) revisions.set(setting.key, setting.revision);
        pending = undefined;
        // Keep the acknowledged setting even when the separate refresh fails.
        const receipt = saved.values.find(item => item.key === preference.key);
        if (patch.retention_mode !== undefined) S.periodDraft = undefined;
        if (S.settings && receipt?.state === "ok") {
          confirmed = true;
          if (patch.retention_mode !== undefined && receipt.value === patch.retention_mode) {
            S.settings = { ...S.settings, retention: { ...S.settings.retention, mode: patch.retention_mode } };
          } else if (patch.space_reminder_bytes !== undefined && receipt.value && typeof receipt.value === "object" && !Array.isArray(receipt.value)) {
            const bytes = receipt.value.bytes;
            S.settings = { ...S.settings, space_reminder_bytes: typeof bytes === "number" ? bytes : null };
            if (S.reminderDraft === submitted) S.reminderDraft = undefined;
          }
        }
        S.settings = await postObservation<ObservationSettingsView>("settings");
      } else {
        try { S.settings = await postObservation<ObservationSettingsView>("settings/set", patch, readText("workbench.settings-work-records.save-failed")); }
        finally { if (patch.uses?.statistics !== undefined || patch.paused !== undefined) invalidateUsage(); }
        confirmed = true;
      }
      const [space] = await Promise.all([postObservation<ObservationSpaceView>("space"), fetchCoverage()]);
      S.space = space;
      if (patch.space_reminder_bytes !== undefined && S.reminderDraft === submitted) S.reminderDraft = undefined;
      if (msg) window.molisAnnounce?.(msg);
    } catch (err) {
      if (!confirmed && (err as { status?: number } | null)?.status === 409 && root.isConnected) {
        pending = undefined; S.busy = false;
        await loadAll();
      }
      if (root.isConnected) showError(err, confirmed);
    } finally {
      S.busy = false;
      if (root.isConnected) {
        render();
        if (patch.retention_mode !== undefined && document.activeElement === document.body) panel?.querySelector<HTMLElement>("[data-wr-period]")?.focus({ preventScroll: true });
      }
    }
  };

  bindWorkRecordsEvents({ root, dlg, projects, S, render, showError, loadAll, refreshFilter, refreshPreview, updateSettings });
  void loadAll();
  return () => { if (!S.busy) void loadAll(); };
}

const mounted = new WeakMap<HTMLElement, () => void>();
const bind = (scope: ParentNode) => {
  const roots = scope instanceof HTMLElement && scope.matches("[data-work-records-settings]")
    ? [scope]
    : [...scope.querySelectorAll<HTMLElement>("[data-work-records-settings]")];
  for (const root of roots) {
    const sync = mounted.get(root);
    if (sync) sync();
    else {
      addWorkRecordsStyles();
      mounted.set(root, mountWorkRecords(root));
    }
  }
};
bind(document);
document.addEventListener("molis-work:settings-embed", (event) => bind((event as CustomEvent<{ root?: ParentNode }>).detail?.root ?? document));
