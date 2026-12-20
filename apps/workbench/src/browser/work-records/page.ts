import { invalidateUsage } from "./usage-consent.js";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type {
  ObservationCleanupPreview,
  ObservationCleanupResult,
  ObservationCoverageGetOutput,
  ObservationCoverageScopeFilter,
  ObservationRecordKind,
  ObservationRetentionMode,
  ObservationSettingsView,
  ObservationSpaceView,
} from "@molis-ai/molis-work-contracts/services/observation";
import type { SettingsValues, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import {
  alertHtml,
  btnHtml,
  postObservation,
  readText,
  todayStr,
  type SettingsPatch,
  type WorkRecordsProject,
  type WorkRecordsState,
  type WorkRecordsTab,
} from "./common.js";
import { cleanupScopePayload, confirmedCleanupScope, renderCleanupDialog, selectedCleanupKinds } from "./dialog.js";
import { renderGapsTab } from "./gaps.js";
import { renderCleanTab, renderScopeTab, renderSpaceTab } from "./views.js";

function parseProjects(raw: string | undefined): WorkRecordsProject[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WorkRecordsProject[]) : [];
  } catch {
    return [];
  }
}

interface WorkRecordsActions {
  readonly root: HTMLElement;
  readonly dlg: HTMLDialogElement | null;
  readonly projects: readonly WorkRecordsProject[];
  readonly S: WorkRecordsState;
  render(): void;
  showError(err: unknown): void;
  loadAll(): Promise<void>;
  fetchCoverage(): Promise<boolean>;
  refreshPreview(): Promise<void>;
  updateSettings(patch: SettingsPatch, msg?: string): Promise<void>;
}

function bindWorkRecordsEvents(ctx: WorkRecordsActions): void {
  const { root, dlg, projects, S, render, showError, loadAll, fetchCoverage, refreshPreview, updateSettings } = ctx;

  root.addEventListener("keydown", (e) => {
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
      void fetchCoverage().then(current => { if (current && root.isConnected) render(); }).catch(showError);
      return;
    }
    const stepBtn = target.closest<HTMLElement>("[data-wr-step]");
    if (stepBtn?.dataset.wrStep) {
      const input = root.querySelector<HTMLInputElement>("[data-wr-rem-input]")!;
      if (!input.reportValidity()) return;
      S.remDraftGb = Math.max(0, Math.round((input.valueAsNumber + Number(stepBtn.dataset.wrStep)) * 1e9)) / 1e9;
      S.editingRem = true;
      render();
      return;
    }
    const act = target.closest<HTMLElement>("[data-wr-act]")?.dataset.wrAct;
    if (!act) return;
    if (act === "reload") { void loadAll(); return; }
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
      S.busy = true; renderCleanupDialog(dlg, S, projects);
      void (async () => {
        try {
          S.cleanupDone = await postObservation<ObservationCleanupResult>("cleanup/apply", confirmed, "workbench.settings-work-records.save-failed");
          invalidateUsage();
          S.dlgOpen = false;
          await loadAll();
        } catch (err) {
          if (root.isConnected) showError(err);
        } finally {
          S.busy = false;
          if (root.isConnected) render();
        }
      })();
      return;
    }
    if (act === "editRem") {
      S.tab = "space"; S.editingRem = true;
      S.remDraftGb = S.settings?.space_reminder_bytes != null ? S.settings.space_reminder_bytes / 1e9 : 2;
      render();
      return;
    }
    if (act === "remSave") {
      const inputEl = root.querySelector<HTMLInputElement>("[data-wr-rem-input]");
      if (!inputEl?.reportValidity()) return;
      S.remDraftGb = inputEl.valueAsNumber;
      void updateSettings({ space_reminder_bytes: Math.round(S.remDraftGb * 1e9) });
    }
  });

  root.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement)) return;
    if (t instanceof HTMLInputElement && t.dataset.wrUse) { void updateSettings({ uses: { [t.dataset.wrUse]: t.checked } }); return; }
    if (t instanceof HTMLSelectElement && t.hasAttribute("data-wr-period")) {
      const next = t.value as ObservationRetentionMode;
      void updateSettings({ retention_mode: next });
      return;
    }
    if (t instanceof HTMLInputElement && t.dataset.wrAct === "remToggle") {
      if (t.checked) { S.editingRem = true; S.remDraftGb = 2; render(); }
      else { void updateSettings({ space_reminder_bytes: null }); }
      return;
    }
    if (t instanceof HTMLInputElement && t.hasAttribute("data-wr-rem-input")) {
      if (!t.reportValidity()) return;
      S.remDraftGb = t.valueAsNumber;
      if (!S.editingRem) { S.editingRem = true; render(); }
      return;
    }
    if (t instanceof HTMLSelectElement && t.hasAttribute("data-wr-ver")) {
      S.versionFilter = t.value;
      void fetchCoverage().then(current => { if (current && root.isConnected) render(); }).catch(showError);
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

  dlg?.addEventListener("cancel", (e) => {
    e.preventDefault();
    S.dlgOpen = false;
    renderCleanupDialog(dlg, S, projects);
  });
  dlg?.addEventListener("close", () => {
    if (!dlg.open) S.dlgOpen = false;
  });
}

export function mountWorkRecords(root: HTMLElement): () => void {
  const panel = root.querySelector<HTMLElement>("[data-wr-panel]");
  const errBox = root.querySelector<HTMLElement>("[data-wr-error]");
  const dlg = root.querySelector<HTMLDialogElement>("[data-wr-dialog]");
  const projects = parseProjects(root.dataset.wrProjects);

  const S: WorkRecordsState = {
    tab: "scope",
    open: {},
    settings: null,
    space: null,
    coverage: null,
    busy: false,
    editingRem: false,
    remDraftGb: 2,
    cleanupDone: null,
    scopeFilter: "all",
    versionFilter: "all",
    dlgOpen: false,
    dlgRange: "before",
    dlgBefore: todayStr(90),
    dlgSince: todayStr(90),
    dlgUntil: todayStr(0),
    dlgProject: "all",
    dlgKinds: { user: true, ai: true, content: true, flow: true, present: true },
    preview: null,
    previewSeq: 0,
  };

  const announce = (msg: string) => { window.molisAnnounce?.(msg); };
  const showError = (err: unknown) => {
    if (!errBox) return;
    if (!err) { errBox.hidden = true; errBox.innerHTML = ""; return; }
    errBox.hidden = false;
    errBox.innerHTML = alertHtml("danger", '<span data-wr-failure></span>', "", btnHtml(readText("common.control.retry"), { attrs: { "data-wr-act": "reload" } }));
    molisWorkRequest.show(errBox.querySelector("[data-wr-failure]")!, err, readText("workbench.settings-work-records.load-failed"));
  };

  const render = () => {
    root.querySelectorAll<HTMLElement>("[data-wr-tab]").forEach((btn) => {
      const active = btn.dataset.wrTab === S.tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
      btn.tabIndex = active ? 0 : -1;
    });
    if (!panel) return;
    panel.setAttribute("aria-labelledby", "wr-tab-" + S.tab);
    if (!S.settings || !S.space || !S.coverage) return;
    const active = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement) ? document.activeElement : null;
    const focusSelector = !active ? null
      : active.dataset.wrUse ? `[data-wr-use="${CSS.escape(active.dataset.wrUse)}"]`
      : active.hasAttribute("data-wr-period") ? "[data-wr-period]"
      : active.hasAttribute("data-wr-rem-input") ? "[data-wr-rem-input]"
      : active.hasAttribute("data-wr-ver") ? "[data-wr-ver]"
      : active.dataset.wrFilter ? `[data-wr-filter="${CSS.escape(active.dataset.wrFilter)}"]`
      : active.dataset.wrOpen ? `[data-wr-open="${CSS.escape(active.dataset.wrOpen)}"]`
      : active.dataset.wrAct ? `[data-wr-act="${CSS.escape(active.dataset.wrAct)}"]`
      : active.dataset.wrStep ? `[data-wr-step="${CSS.escape(active.dataset.wrStep)}"]`
      : active.closest("[data-wr-key]")?.getAttribute("data-wr-key") ? `[data-wr-key="${CSS.escape(active.closest("[data-wr-key]")!.getAttribute("data-wr-key")!)}"] > summary`
      : null;
    panel.innerHTML = S.tab === "clean" ? renderCleanTab(S)
      : S.tab === "space" ? renderSpaceTab(S, projects)
      : S.tab === "gaps" ? renderGapsTab(S)
      : renderScopeTab(S);
    if (focusSelector) panel.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
    renderCleanupDialog(dlg, S, projects);
  };

  const refreshPreview = async () => {
    if (!S.dlgOpen) return;
    const seq = ++S.previewSeq;
    S.preview = null;
    S.previewScope = undefined;
    S.previewError = undefined;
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

  let coverageSeq = 0;
  const fetchCoverage = async () => {
    const seq = ++coverageSeq;
    try {
      const coverage = await postObservation<ObservationCoverageGetOutput>("coverage", {
        use: "lookback",
        all_projects: true,
        scope_filter: S.scopeFilter,
        ...(S.versionFilter !== "all" ? { platform_version: S.versionFilter } : {}),
      });
      if (seq !== coverageSeq) return false;
      S.coverage = coverage;
      return true;
    } catch (err) {
      if (seq === coverageSeq) throw err;
      return false;
    }
  };

  const revisions = new Map<string, string>();
  let pending: SettingsWriteInput | undefined;
  const loadAll = async () => {
    showError(null);
    try {
      const [settings, space, preferences] = await Promise.all([
        postObservation<ObservationSettingsView>("settings"),
        postObservation<ObservationSpaceView>("space"),
        postObservation<SettingsValues>("preferences/read", { keys: ["observation.retention", "observation.space_reminder"] }),
        fetchCoverage(),
      ]);
      if (!root.isConnected) return;
      for (const preference of preferences.values) revisions.set(preference.key, preference.revision);
      S.settings = settings;
      S.space = space;
      render();
    } catch (err) {
      if (root.isConnected) showError(err);
    }
  };

  const updateSettings = async (patch: SettingsPatch, msg = "") => {
    if (S.busy) return;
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
        const saved = await postObservation<SettingsValues>("preferences/write", pending, "workbench.settings-work-records.save-failed");
        for (const setting of saved.values) revisions.set(setting.key, setting.revision);
        pending = undefined;
        S.settings = await postObservation<ObservationSettingsView>("settings");
      } else {
        try {
          S.settings = await postObservation<ObservationSettingsView>("settings/set", patch, "workbench.settings-work-records.save-failed");
        } finally {
          if (patch.uses?.statistics !== undefined || patch.paused !== undefined) invalidateUsage();
        }
      }
      const [space] = await Promise.all([postObservation<ObservationSpaceView>("space"), fetchCoverage()]);
      S.space = space;
      if (patch.space_reminder_bytes !== undefined) S.editingRem = false;
      if (msg) announce(msg);
    } catch (err) {
      if ((err as { status?: number } | null)?.status === 409 && root.isConnected) {
        pending = undefined;
        S.busy = false;
        await loadAll();
      }
      if (root.isConnected) showError(err);
    } finally {
      S.busy = false;
      if (root.isConnected) render();
    }
  };

  bindWorkRecordsEvents({ root, dlg, projects, S, render, showError, loadAll, fetchCoverage, refreshPreview, updateSettings });
  void loadAll();
  return () => { void loadAll(); };
}
