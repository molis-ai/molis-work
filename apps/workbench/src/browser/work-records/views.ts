import type {
  ObservationCleanupPreview,
  ObservationCleanupResult,
  ObservationCleanupScopeInput,
  ObservationCoverageGetOutput,
  ObservationCoverageScopeFilter,
  ObservationRecordKind,
  ObservationRetentionMode,
  ObservationSettingsView,
  ObservationSpaceView,
} from "@molis-ai/molis-work-contracts/services/observation";
import { renderCategoryBar, renderKindMark, type MwKindMarkHue } from "@molis-ai/molis-work-design-system/work-records";
import { addLocalDays, escapeHtml as esc, formatDirectoryDate, icon, localDate, renderBadge, renderButton, renderSettingRow, renderSettingsSection, type AttrValue, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface WorkRecordsProject {
  readonly project_id: string;
  readonly display_name: string;
}

export type WorkRecordsTab = "scope" | "clean" | "space" | "gaps";

export interface WorkRecordsState {
  tab: WorkRecordsTab;
  open: Record<string, boolean>;
  settings: ObservationSettingsView | null;
  space: ObservationSpaceView | null;
  coverage: ObservationCoverageGetOutput | null;
  busy: boolean;
  periodDraft?: ObservationRetentionMode;
  reminderDraft?: { gb: string };
  cleanupDone: ObservationCleanupResult | null;
  filterRead?: "pending" | { error: unknown };
  scopeFilter: ObservationCoverageScopeFilter;
  versionFilter: string;
  dlgOpen: boolean;
  dlgRange: "before" | "span";
  dlgBefore: string;
  dlgSince: string;
  dlgUntil: string;
  dlgProject: string;
  dlgKinds: Record<ObservationRecordKind, boolean>;
  preview: ObservationCleanupPreview | null;
  previewScope?: ObservationCleanupScopeInput;
  previewSeq: number;
  previewError?: { error: unknown; applying?: boolean };
}

interface KindMeta {
  readonly id: ObservationRecordKind;
  readonly hue: MwKindMarkHue;
  readonly icon: PluginIconName;
  readonly name: string;
  readonly rec: string;
  readonly not: string;
}

/** The date `offsetDays` days before today, on this computer's calendar (not the UTC day). */
export const todayStr = (offsetDays = 0): string => addLocalDays(localDate(), -offsetDays);

const fmtDate = (iso: string | null | undefined, style: "month-day" | "datetime" = "month-day"): string => {
  if (!iso) return "";
  if (style === "month-day") return formatDirectoryDate(iso, globalThis.t);
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: d.toISOString(), style } }) : String(iso);
};

const fmtNum = (n: number) => ({ kind: "number" as const, number: Number(n) || 0, style: "decimal" as const });

const fmtBytes = (bytes: number): string => {
  const b = Number(bytes) || 0;
  if (b >= 1e9) return (b / 1e9).toFixed(2) + " GB";
  if (b >= 1e6) return (b / 1e6).toFixed(1) + " MB";
  if (b > 0) return Math.max(1, Math.round(b / 1e3)) + " KB";
  return "0 MB";
};

const statParts = (bytes: number): [string, string] => {
  const b = Number(bytes) || 0;
  if (b >= 1e8 || b === 0) return [(b / 1e9).toFixed(2), "GB"];
  if (b >= 1e5) return [(b / 1e6).toFixed(2), "MB"];
  return [Math.max(1, Math.round(b / 1e3)).toString(), "KB"];
};

export const btnHtml = (label: string, options: { v?: "primary" | "secondary" | "ghost" | "danger"; icon?: PluginIconName; attrs?: Record<string, AttrValue>; disabled?: boolean } = {}) =>
  renderButton({ label, variant: options.v ?? "secondary", size: "sm", icon: options.icon, attrs: options.attrs, disabled: options.disabled });

const iconBtnHtml = (label: string, iconName: PluginIconName, attrs: Record<string, AttrValue> = {}, className = "") =>
  renderButton({ label, variant: "ghost", iconOnly: true, icon: iconName, attrs, className: className || undefined });

const statusHtml = (label: string, tone: string) =>
  `<span class="mw-status mw-status--${tone}" data-slot="status"><span>${esc(label)}</span></span>`;

export const alertHtml = (tone: string, title: string, body = "", actions = "") =>
  `<div class="mw-alert mw-alert--${tone}" data-slot="alert" role="status"><strong>${title}</strong>${body ? `<p>${body}</p>` : ""}${actions ? `<div class="mw-alert__actions">${actions}</div>` : ""}</div>`;

const switchHtml = (on: boolean, attrs = "", disabled = false) =>
  `<span class="mw-switch" data-slot="switch"><input type="checkbox" role="switch"${on ? " checked" : ""}${disabled ? " disabled" : ""}${attrs ? " " + attrs : ""}><span class="mw-switch__track" aria-hidden="true"></span></span>`;

const selectHtml = (attrs: string, options: readonly [string, string][], cur: string) =>
  `<select class="mw-select" data-slot="select" ${attrs}>${options.map(([v, n]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`;

const settingHtml = (id: string, title: string, note: string, control: string) =>
  renderSettingRow({ name: title, nameAttrs: { id }, hint: note || undefined, control });

const settingsHtml = (rows: string) => renderSettingsSection({ body: rows });

const itemHtml = (mark: string, title: string, meta: string, end: string, extra = "") =>
  `<li class="mw-item">${mark}<span><strong>${esc(title)}</strong><small>${esc(meta)}</small></span><span class="mw-item__end">${end}</span></li>${extra ? `<li class="wr-more">${extra}</li>` : ""}`;

const collapsibleHtml = (summary: string, body: string, open: boolean, key: string) =>
  `<details class="mw-collapsible" data-slot="collapsible" data-wr-key="${esc(key)}"${open ? " open" : ""}><summary>${esc(summary)}</summary><div class="mw-collapsible__body">${body}</div></details>`;

const kindsMeta = (): readonly KindMeta[] => {
  const readText = globalThis.t.text;
  return [
    { id: "user", hue: "blue", icon: "edit", name: readText("workbench.settings-work-records.kind-user"), rec: readText("workbench.settings-work-records.kind-user-summary"), not: readText("workbench.settings-work-records.kind-user-not") },
    { id: "ai", hue: "plum", icon: "sparkles", name: readText("workbench.settings-work-records.kind-ai"), rec: readText("workbench.settings-work-records.kind-ai-summary"), not: readText("workbench.settings-work-records.kind-ai-not") },
    { id: "content", hue: "slate", icon: "history", name: readText("workbench.settings-work-records.kind-content"), rec: readText("workbench.settings-work-records.kind-content-summary"), not: readText("workbench.settings-work-records.kind-content-not") },
    { id: "flow", hue: "ochre", icon: "workflow", name: readText("workbench.settings-work-records.kind-flow"), rec: readText("workbench.settings-work-records.kind-flow-summary"), not: readText("workbench.settings-work-records.kind-flow-not") },
    { id: "present", hue: "clay", icon: "eye", name: readText("workbench.settings-work-records.kind-present"), rec: readText("workbench.settings-work-records.kind-present-summary"), not: readText("workbench.settings-work-records.kind-present-not") },
  ];
};

const kindById = (id: string | undefined): KindMeta | undefined => kindsMeta().find((k) => k.id === id);

const periodLabel = (p: ObservationRetentionMode): string => {
  const readText = globalThis.t.text;
  if (p === "365") return readText("workbench.settings-work-records.period-365");
  if (p === "180") return readText("workbench.settings-work-records.period-180");
  if (p === "90") return readText("workbench.settings-work-records.period-90");
  if (p === "30") return readText("workbench.settings-work-records.period-30");
  if (p === "manual") return readText("workbench.settings-work-records.period-manual");
  return readText("workbench.settings-work-records.period-keep");
};

const periodDays = (p: ObservationRetentionMode): number => p === "keep" || p === "manual" ? Infinity : Number(p);

/* ───────── Scope, Clean, and Space tabs ───────── */

export function renderScopeTab(S: WorkRecordsState): string {
  const readText = globalThis.t.text;
  const settings = S.settings!, rec = settings.recording, uses = settings.uses;
  const pausedAt = rec.paused_at ? fmtDate(rec.paused_at, "datetime") : "";
  const sinceWord = rec.complete_since ? fmtDate(rec.complete_since, "month-day") : "";
  const earliestWord = rec.earliest_record_at ? fmtDate(rec.earliest_record_at, "month-day") : "";
  let top = "", recRow = "";
  if (rec.state === "paused") {
    top = alertHtml("warning", esc(readText("workbench.settings-work-records.paused-alert-title")), esc(pausedAt ? readText("workbench.settings-work-records.paused-alert-body", { when: pausedAt }) : readText("workbench.settings-work-records.paused-note-plain")));
    recRow = settingHtml("wr-rec", readText("workbench.settings-work-records.paused-row-title"), pausedAt ? readText("workbench.settings-work-records.paused-row-note", { when: pausedAt }) : readText("workbench.settings-work-records.paused-note-plain"),
      statusHtml(readText("workbench.settings-work-records.st-paused"), "hold") + btnHtml(readText("workbench.settings-work-records.resume-btn"), { v: "primary", attrs: { "data-wr-act": "resume" }, disabled: S.busy }));
  } else if (rec.state === "catching_up") {
    const readCount = readText("common.generated.formatted", { value: fmtNum(rec.catch_up_progress?.read_count || 0) });
    top = alertHtml("info", esc(readText("workbench.settings-work-records.catchup-title")), esc(readText("workbench.settings-work-records.catchup-body")));
    recRow = settingHtml("wr-rec", readText("workbench.settings-work-records.catchup-row-title"), readText("workbench.settings-work-records.catchup-row-note"), statusHtml(readCount, "progress"));
  } else {
    const note = sinceWord
      ? (earliestWord && earliestWord !== sinceWord ? readText("workbench.settings-work-records.rec-note-both", { since: sinceWord, earliest: earliestWord }) : readText("workbench.settings-work-records.rec-note-since", { since: sinceWord }))
      : readText("workbench.settings-work-records.rec-note-ready");
    recRow = settingHtml("wr-rec", readText("workbench.settings-work-records.rec-row-title"), note,
      statusHtml(readText("workbench.settings-work-records.st-recording"), "done") + btnHtml(readText("workbench.settings-work-records.pause-btn"), { icon: "pause", attrs: { "data-wr-act": "pause" }, disabled: S.busy }));
  }
  const kindsHtml = kindsMeta().map((k) => {
    const open = !!S.open["kind-" + k.id];
    const more = open ? `<div><b>${esc(readText("workbench.settings-work-records.label-recorded"))}</b>${esc(k.rec)}</div><div><b>${esc(readText("workbench.settings-work-records.label-not-recorded"))}</b>${esc(k.not)}</div>` : "";
    return itemHtml(renderKindMark({ icon: k.icon, hue: k.hue }), k.name, k.rec,
      iconBtnHtml(open ? readText("workbench.settings-work-records.collapse") : readText("workbench.settings-work-records.expand"), open ? "chevron-down" : "chevron-right", { "aria-expanded": open, "data-wr-open": "kind-" + k.id }), more);
  }).join("");
  const useRows = [
    settingHtml("wr-use-lookback", readText("workbench.settings-work-records.use-lookback"), readText("workbench.settings-work-records.use-lookback-note"), switchHtml(true, 'aria-labelledby="wr-use-lookback"', true)),
    settingHtml("wr-use-assistant", readText("workbench.settings-work-records.use-assistant"), readText("workbench.settings-work-records.use-assistant-note"), switchHtml(uses.assistant, 'data-wr-use="assistant" aria-labelledby="wr-use-assistant"', S.busy)),
    settingHtml("wr-use-statistics", readText("workbench.settings-usage.title"), readText("workbench.settings-usage.local"), switchHtml(uses.statistics, 'data-wr-use="statistics" aria-labelledby="wr-use-statistics"', S.busy)),
    settingHtml("wr-use-evaluation", readText("workbench.settings-work-records.use-evaluation"), uses.evaluation ? "" : readText("workbench.settings-work-records.use-evaluation-off"), switchHtml(uses.evaluation, 'data-wr-use="evaluation" aria-labelledby="wr-use-evaluation"', S.busy)),
    settingHtml("wr-use-export", readText("workbench.settings-work-records.use-export"), readText("workbench.settings-work-records.use-export-note"), switchHtml(uses.export, 'data-wr-use="export" aria-labelledby="wr-use-export"', S.busy)),
    settingHtml("wr-use-upload", readText("workbench.settings-work-records.use-upload"), readText("workbench.settings-work-records.use-upload-note"), switchHtml(false, 'aria-labelledby="wr-use-upload"', true)),
  ].join("");
  return `${top}${settingsHtml(recRow)}<section><h2>${esc(readText("workbench.settings-work-records.tab-scope"))}</h2><ul class="mw-items">${kindsHtml}</ul></section><section><h2>${esc(readText("workbench.settings-work-records.uses-heading"))}</h2>${settingsHtml(useRows)}</section><p class="wr-lock">${icon("lock")}${esc(readText("workbench.settings-work-records.local-only"))}</p>`;
}

function retentionNeeds(settings: ObservationSettingsView) {
  const readText = globalThis.t.text;
  // The server owns the retention needs; never keep a second copy of the day counts here.
  return settings.retention.requirements.map((requirement) => ({
    days: requirement.need_days,
    name: requirement.consumer === "weekly_report" ? readText("workbench.settings-work-records.need-weekly")
      : requirement.consumer === "cross_period_compare" ? readText("workbench.settings-work-records.need-compare")
      : readText("workbench.settings-work-records.need-eval"),
  }));
}

export function renderCleanTab(S: WorkRecordsState): string {
  const readText = globalThis.t.text;
  const settings = S.settings!, curMode = S.periodDraft ?? settings.retention.mode, days = periodDays(curMode);
  const reqs = retentionNeeds(settings);
  const top = S.cleanupDone
    ? alertHtml("success", esc(readText("workbench.settings-work-records.clean-done-title", { size: fmtBytes(S.cleanupDone.freed_bytes), count: fmtNum(S.cleanupDone.deleted_records) })),
        esc(readText("workbench.settings-work-records.clean-done-body")), btnHtml(readText("workbench.settings-work-records.see-gaps"), { attrs: { "data-wr-goto": "gaps" } }))
    : "";
  const periodOpts: readonly [string, string][] = [
    ["keep", readText("workbench.settings-work-records.period-keep")], ["365", readText("workbench.settings-work-records.period-365")],
    ["180", readText("workbench.settings-work-records.period-180")], ["90", readText("workbench.settings-work-records.period-90")],
    ["30", readText("workbench.settings-work-records.period-30")], ["manual", readText("workbench.settings-work-records.period-manual")],
  ];
  const periodNote = curMode === "keep" ? readText("workbench.settings-work-records.period-note-keep")
    : curMode === "manual" ? readText("workbench.settings-work-records.period-note-manual") : "";
  const periodRow = settingHtml("wr-period", readText("workbench.settings-work-records.period-row-title"), periodNote,
    selectHtml(`data-wr-period aria-labelledby="wr-period"${S.busy ? " disabled" : ""}`, periodOpts, curMode));
  const needsHtml = curMode === "keep" || curMode === "manual" ? ""
    : `<ul class="mw-items">${reqs.map((r) => {
        const ok = days >= r.days;
        return itemHtml(renderKindMark({ icon: ok ? "check" : "alert" }), r.name, readText("workbench.settings-work-records.need-days", { days: fmtNum(r.days) }),
          statusHtml(ok ? readText("workbench.settings-work-records.st-kept") : readText("workbench.settings-work-records.st-will-lose"), ok ? "done" : "attention"));
      }).join("")}</ul>`
      + (S.periodDraft ? alertHtml("warning",
          esc(readText("workbench.settings-work-records.period-confirm-title", { days: fmtNum(days) })),
          esc(readText("workbench.settings-work-records.period-confirm-body")),
          btnHtml(readText("workbench.settings-work-records.period-cancel"), { attrs: { "data-wr-act": "cancelPeriod" }, disabled: S.busy })
          + btnHtml(readText("workbench.settings-work-records.period-confirm-apply"), { v: "danger", attrs: { "data-wr-act": "applyPeriod" }, disabled: S.busy }))
        : "");
  const holds = settings.evaluation_holds;
  return `${top}<section><h2>${esc(readText("workbench.settings-work-records.auto-clean-heading"))}</h2>${settingsHtml(periodRow)}${needsHtml}</section><section><h2>${esc(readText("workbench.settings-work-records.manual-clean-heading"))}</h2>${settingsHtml(settingHtml("wr-manual", readText("workbench.settings-work-records.manual-row-title"), readText("workbench.settings-work-records.manual-row-note"), btnHtml(readText("workbench.settings-work-records.choose-btn"), { icon: "trash", attrs: { "data-wr-act": "openDlg" }, disabled: S.busy })))}</section><section><h2>${esc(readText("workbench.settings-work-records.samples-heading"))}</h2>${settingsHtml(settingHtml("wr-samples", readText("workbench.settings-work-records.samples-row-title"), readText("workbench.settings-work-records.samples-row-note", { days: fmtNum(holds.retention_days) }), renderBadge({ label: readText("workbench.settings-work-records.samples-badge", { count: fmtNum(holds.count) }), tone: "neutral" })))}</section>`;
}

export function renderSpaceTab(S: WorkRecordsState): string {
  const readText = globalThis.t.text;
  const sp = S.space!, settings = S.settings!;
  const remBytes = settings.space_reminder_bytes, remGb = remBytes != null ? remBytes / 1e9 : null;
  const [numWord, unitWord] = statParts(sp.total_bytes);
  const amounts = { used: numWord + " " + unitWord, limit: remGb + " GB" };
  const remActions = btnHtml(readText("workbench.settings-work-records.goto-clean"), { attrs: { "data-wr-goto": "clean" } })
    + btnHtml(readText("workbench.settings-work-records.change-reminder"), { v: "ghost", attrs: { "data-wr-act": "editRem" } });
  let top = "";
  if (sp.write_failure?.has_recent_loss) {
    top = alertHtml("danger", esc(readText("workbench.settings-work-records.loss-alert-title", { count: fmtNum(sp.write_failure.lost_count) })), esc(readText("workbench.settings-work-records.loss-alert-body")),
      btnHtml(readText("workbench.settings-work-records.see-gaps"), { attrs: { "data-wr-goto": "gaps" } }) + btnHtml(readText("workbench.settings-work-records.goto-clean"), { v: "ghost", attrs: { "data-wr-goto": "clean" } }));
  } else if (sp.reminder_status === "exceeded" && remGb != null) {
    top = alertHtml("warning", esc(readText("workbench.settings-work-records.rem-over-title", amounts)), esc(readText("workbench.settings-work-records.rem-over-body")), remActions);
  } else if (sp.reminder_status === "near" && remGb != null) {
    top = alertHtml("warning", esc(readText("workbench.settings-work-records.rem-near-title", amounts)), "", remActions);
  }
  const byKindMap = new Map(sp.by_kind.map((x) => [x.kind, x.bytes || 0]));
  const filesVal = byKindMap.get("files") || 0;
  const barHtml = renderCategoryBar({
    label: readText("workbench.settings-work-records.usage-by-kind"),
    segments: [
      ...kindsMeta().map((k) => { const val = byKindMap.get(k.id) || 0; return { hue: k.hue, label: k.name, value: val, formatted: fmtBytes(val) }; }),
      { hue: "muted" as const, label: readText("workbench.settings-work-records.files-and-images"), value: filesVal, formatted: fmtBytes(filesVal) },
    ],
  });
  const earliest = settings.recording.earliest_record_at ? fmtDate(settings.recording.earliest_record_at, "month-day") : "";
  const deltaWord = earliest
    ? readText("workbench.settings-work-records.space-delta", { since: earliest, count: fmtNum(sp.by_project.length) })
    : readText("workbench.settings-work-records.space-delta-empty");
  const statHtml = `<article class="mw-stat"><p>${esc(readText("workbench.settings-work-records.used-by-work-records"))}</p><strong>${esc(numWord)}<small>${esc(unitWord)}</small></strong><p class="mw-stat__delta">${esc(deltaWord)}</p>${barHtml}</article>`;
  const on = remGb != null || !!S.reminderDraft;
  const draftVal = S.reminderDraft?.gb ?? remGb ?? 2;
  const numCtl = `<div class="mw-number" data-slot="number-field">${iconBtnHtml(readText("workbench.settings-work-records.decrease"), "minus", { "data-wr-step": "-0.5" })}<input class="mw-input" data-slot="input" type="number" data-wr-rem-input value="${esc(String(draftVal))}" min="0" step="any" required aria-label="GB">${iconBtnHtml(readText("workbench.settings-work-records.increase"), "plus", { "data-wr-step": "0.5" })}</div>`;
  const remCtl = (on ? `${numCtl}<span class="wr-sub">GB</span>${S.reminderDraft ? btnHtml(readText("common.control.save"), { v: "primary", attrs: { "data-wr-act": "remSave" }, disabled: S.busy }) : ""}` : "")
    + switchHtml(on, 'data-wr-act="remToggle" aria-labelledby="wr-rem"', S.busy);
  const remRow = settingHtml("wr-rem", readText("workbench.settings-work-records.rem-row-title"), on ? readText("workbench.settings-work-records.rem-note-on") : readText("workbench.settings-work-records.rem-note-off"), remCtl);
  const pct = remBytes ? Math.round(((sp.total_bytes || 0) / remBytes) * 100) : 0;
  const meterRow = remBytes != null && remBytes > 0 && !S.reminderDraft
    ? settingHtml("wr-meter", readText("workbench.settings-work-records.rem-pct", { pct: fmtNum(pct) }), "", `<meter class="mw-meter" data-slot="meter" min="0" max="${remBytes}" value="${Math.min(sp.total_bytes || 0, remBytes)}" aria-labelledby="wr-meter"></meter>`)
    : "";
  const expiryRow = settingHtml("wr-expiry", readText("workbench.settings-work-records.expiry-row-title"), readText("workbench.settings-work-records.expiry-row-note", { mode: periodLabel(settings.retention.mode) }),
    btnHtml(readText("workbench.settings-work-records.goto-settings"), { attrs: { "data-wr-goto": "clean" } }));
  return `${top}${statHtml}<section><h2>${esc(readText("workbench.settings-work-records.rem-heading"))}</h2>${settingsHtml(remRow + meterRow)}</section><section><h2>${esc(readText("workbench.settings-work-records.clean-short-heading"))}</h2>${settingsHtml(expiryRow)}</section>`;
}

/* ───────── Coverage gaps tab ───────── */

function ownerLabel(owner: string | undefined): string {
  const readText = globalThis.t.text;
  if (!owner) return readText("workbench.settings-work-records.gap-all-sources");
  if (owner === "shell") return readText("workbench.settings-work-records.src-workbench");
  if (owner === "service:gateway") return readText("workbench.settings-work-records.src-gateway");
  if (owner === "service:agent") return readText("workbench.settings-work-records.src-agent");
  if (owner === "service:assistant") return readText("workbench.settings-work-records.src-assistant");
  if (owner === "service:scheduler") return readText("workbench.settings-work-records.src-scheduler");
  if (owner === "service:grants") return readText("workbench.settings-work-records.src-grants");
  if (owner === "service:connections") return readText("workbench.settings-work-records.src-connections");
  if (owner === "service:sessions") return readText("workbench.sessions.navigation-name");
  if (owner === "observation") return readText("workbench.settings-work-records.title");
  if (owner.startsWith("plugin:")) return readText("workbench.settings-work-records.src-plugin");
  return owner;
}

function reasonCause(reason: string | null | undefined, count: number): string {
  const readText = globalThis.t.text;
  if (reason === "recording_paused") return readText("workbench.settings-work-records.cause-paused");
  if (reason === "manual_cleanup") return readText("workbench.settings-work-records.cause-manual-cleanup");
  if (reason === "retention_expired") return readText("workbench.settings-work-records.cause-auto-cleanup");
  if (reason === "disk_cap") return readText("workbench.settings-work-records.cause-disk-cap");
  if (reason === "write_failed" || reason === "store_unavailable") return readText("workbench.settings-work-records.cause-storage-failed", { count: fmtNum(count || 1) });
  if (reason === "queue_full") return readText("workbench.settings-work-records.cause-queue-full", { count: fmtNum(count || 1) });
  if (reason === "plugin_data_cleared") return readText("workbench.settings-work-records.cause-plugin-cleared");
  if (reason === "evidence_key") return readText("workbench.settings-work-records.cause-evidence-key", { count: fmtNum(count || 1) });
  if (reason === "unknown_exit") return readText("workbench.settings-work-records.cause-unknown-exit");
  if (reason === "exit_failed" || reason === "record_failed") return readText("workbench.settings-work-records.cause-record-failed", { count: fmtNum(count || 1) });
  if (reason === "fact_not_owned") return readText("workbench.settings-work-records.cause-fact-not-owned", { count: fmtNum(count || 1) });
  if (reason === "not_connected" || reason?.endsWith("_not_wired")) return readText("workbench.settings-work-records.cause-not-connected");
  if (reason === "image_resources_not_kept") return readText("workbench.settings-work-records.cause-image-refs");
  if (reason === "child_stream_not_followed") return readText("workbench.settings-work-records.cause-subagent-stream");
  if (reason === "sandbox_callbacks_outside_scope") return readText("workbench.settings-work-records.cause-sandbox-scope");
  if (reason === "isolated_page_scroll_not_seen") return readText("workbench.settings-work-records.cause-plugin-scroll");
  if (reason === "page_read_result_digest_only") return readText("workbench.settings-work-records.cause-page-digest");
  if (reason === "context_read_digest_only") return readText("workbench.settings-work-records.cause-context-digest");
  if (reason === "no_home_no_records") return readText("workbench.settings-work-records.cause-no-home");
  if (reason === "no_desktop_work_entry") return readText("workbench.settings-work-records.cause-desktop-ipc");
  if (reason === "unsent_draft_not_kept") return readText("workbench.settings-work-records.cause-unsent-draft");
  if (reason === "person_only_not_kept") return readText("workbench.settings-work-records.cause-person-only");
  if (reason === "reads_coalesced_per_minute") return readText("workbench.settings-work-records.cause-reads-coalesced");
  if (reason === "kept_by_action_exit") return readText("workbench.settings-work-records.cause-action-exit");
  if (reason === "runtime_reports_loop_turns_only") return readText("workbench.settings-work-records.cause-compaction");
  if (reason === "owner_keeps_history") return readText("workbench.settings-work-records.cause-owner-history");
  if (reason === "host_diagnostic_only") return readText("workbench.settings-work-records.cause-host-diagnostic");
  if (reason === "dwell_summed_per_minute") return readText("workbench.settings-work-records.cause-dwell-minute");
  if (reason === "report_channel_itself") return readText("workbench.settings-work-records.cause-report-self");
  if (reason === "truncated") return readText("workbench.settings-work-records.cause-truncated", { count: fmtNum(count || 1) });
  if (reason === "redacted") return readText("workbench.settings-work-records.cause-redacted", { count: fmtNum(count || 1) });
  return readText("workbench.settings-work-records.cause-generic");
}

function stateEffect(state: string): string {
  const readText = globalThis.t.text;
  if (state === "lost") return readText("workbench.settings-work-records.effect-lost");
  if (state === "expired") return readText("workbench.settings-work-records.effect-expired");
  if (state === "purged") return readText("workbench.settings-work-records.effect-purged");
  if (state === "truncated") return readText("workbench.settings-work-records.effect-truncated");
  if (state === "redacted") return readText("workbench.settings-work-records.effect-redacted");
  if (state === "not_connected") return readText("workbench.settings-work-records.effect-not-connected");
  if (state === "by_rule") return readText("workbench.settings-work-records.effect-by-rule");
  return readText("workbench.settings-work-records.effect-unavailable");
}

function stateBadge(state: string): string {
  const readText = globalThis.t.text;
  if (state === "complete") return statusHtml(readText("workbench.settings-work-records.st-complete"), "done");
  if (state === "not_connected") return statusHtml(readText("workbench.settings-work-records.st-not-connected"), "idle");
  if (state === "not_applicable") return statusHtml(readText("workbench.settings-work-records.st-na"), "quiet");
  if (state === "by_rule") return statusHtml(readText("workbench.settings-work-records.st-by-rule"), "quiet");
  if (state === "lost") return statusHtml(readText("workbench.settings-work-records.status-lost"), "blocked");
  if (state === "truncated") return statusHtml(readText("workbench.settings-work-records.status-truncated"), "attention");
  if (state === "redacted") return statusHtml(readText("workbench.settings-work-records.st-redacted"), "hold");
  if (state === "expired") return statusHtml(readText("workbench.settings-work-records.status-cleared"), "hold");
  if (state === "purged") return statusHtml(readText("workbench.settings-work-records.st-purged"), "hold");
  return statusHtml(readText("workbench.settings-work-records.st-unavailable"), "attention");
}

interface GapRowItem {
  readonly key: string;
  readonly k: KindMeta | undefined;
  readonly title: string;
  readonly meta: string;
  readonly state: string;
  readonly effect: string;
  readonly spaceJump?: boolean;
}

export function renderGapsTab(S: WorkRecordsState): string {
  const readText = globalThis.t.text;
  const cov = S.coverage!, entries = cov.entries, gaps = cov.gaps;
  const filters: readonly [string, string][] = [
    ["all", readText("workbench.settings-work-records.filter-all")], ["entry", readText("workbench.settings-work-records.filter-entry")],
    ["plugin", readText("workbench.settings-work-records.filter-plugin")], ["flow", readText("workbench.settings-work-records.filter-flow")],
  ];
  const versions = S.versionFilter !== "all" && !cov.versions.includes(S.versionFilter) ? [S.versionFilter, ...cov.versions] : cov.versions;
  const verOpts: readonly [string, string][] = [["all", readText("workbench.settings-work-records.ver-all")], ...versions.map((v): [string, string] => [v, v])];
  const filterBar = `<div class="wr-filter"><div class="mw-toggle-group" data-slot="toggle-group" data-view-switch role="group" aria-label="${esc(readText("workbench.settings-work-records.filter-label"))}">${filters.map(([id, n]) => `<button type="button" class="mw-toggle${S.scopeFilter === id ? " is-current" : ""}" aria-pressed="${S.scopeFilter === id}" data-wr-filter="${id}">${esc(n)}</button>`).join("")}</div>${selectHtml(`data-wr-ver aria-label="${esc(readText("workbench.settings-work-records.ver-label"))}"`, verOpts, S.versionFilter)}</div>`;
  if (S.filterRead === "pending") return filterBar + `<p role="status">${esc(readText("workbench.settings-work-records.loading"))}</p>`;
  if (S.filterRead) return filterBar + alertHtml("danger", '<span data-wr-filter-error></span>', "",
    btnHtml(readText("common.control.retry"), { attrs: { "data-wr-act": "retryCoverage" } }));
  const attnRows: GapRowItem[] = [];
  gaps.forEach((g, idx) => {
    const k = g.fact === "*" ? undefined : kindById(g.kind);
    const span = g.started_at && g.ended_at && g.started_at !== g.ended_at
      ? `${fmtDate(g.started_at, "month-day")} – ${fmtDate(g.ended_at, "month-day")}`
      : fmtDate(g.ended_at || g.started_at, "month-day");
    attnRows.push({
      key: `gap-${g.gap_id ?? idx}`, k, title: ownerLabel(g.owner) + (k ? ` · ${k.name}` : ""),
      meta: (span ? `${span} · ` : "") + reasonCause(g.reason, g.count), state: g.state, effect: stateEffect(g.state), spaceJump: g.state === "lost",
    });
  });
  entries.filter((e) => e.state === "unavailable" || e.truncated > 0 || e.redacted > 0).forEach((e, idx) => {
    const k = kindById(e.kind);
    const st = e.state === "unavailable" ? "unavailable" : e.truncated > 0 ? "truncated" : "redacted";
    attnRows.push({
      key: `ent-attn-${idx}-${e.fact}`, k, title: ownerLabel(e.owner) + (k ? ` · ${k.name}` : ""),
      meta: reasonCause(e.state === "unavailable" ? e.reason : st, e.truncated || e.redacted || 0), state: st, effect: stateEffect(st),
    });
  });
  const notConnRows: GapRowItem[] = entries.filter((e) => e.state === "not_connected").map((e, idx) => {
    const k = kindById(e.kind);
    return {
      key: `ent-nc-${idx}-${e.fact}`, k, title: ownerLabel(e.owner) + (k ? ` · ${k.name}` : ""),
      meta: reasonCause(e.reason || "not_connected", 0), state: "not_connected", effect: stateEffect("not_connected"),
    };
  });
  const hasExpiredOnly = gaps.some((g) => g.state === "expired")
    && !gaps.some((g) => g.state === "lost" || g.state === "unavailable" || g.state === "purged")
    && !entries.some((e) => e.state === "unavailable" || e.truncated > 0 || e.redacted > 0);
  const sinceWord = cov.recording.complete_since ? fmtDate(cov.recording.complete_since, "month-day") : "";
  const headSub = sinceWord
    ? readText("workbench.settings-work-records.cov-sub-since", { since: sinceWord, count: fmtNum(notConnRows.length) })
    : readText("workbench.settings-work-records.cov-sub-plain", { count: fmtNum(notConnRows.length) });
  const head = hasExpiredOnly ? alertHtml("info", esc(readText("workbench.settings-work-records.cov-cleared-title")), esc(headSub))
    : attnRows.length > 0 ? alertHtml("warning", esc(readText("workbench.settings-work-records.cov-attn-title", { count: fmtNum(attnRows.length) })), esc(headSub))
    : settingsHtml(settingHtml("wr-cov", readText("workbench.settings-work-records.cov-ok-title"), headSub, statusHtml(readText("workbench.settings-work-records.st-complete"), "done")));
  const renderGapItem = (row: GapRowItem) => {
    const open = !!S.open[row.key];
    const mark = row.k ? renderKindMark({ icon: row.k.icon, hue: row.k.hue }) : renderKindMark({ icon: "database" });
    const jump = row.spaceJump ? `<div class="mw-ix-actions">${btnHtml(readText("workbench.settings-work-records.see-space"), { attrs: { "data-wr-goto": "space" } })}</div>` : "";
    const more = open ? `<div><b>${esc(readText("workbench.settings-work-records.label-effect"))}</b>${esc(row.effect)}</div>${jump}` : "";
    return itemHtml(mark, row.title, row.meta, stateBadge(row.state) + iconBtnHtml(open ? readText("workbench.settings-work-records.collapse") : readText("workbench.settings-work-records.expand"), open ? "chevron-down" : "chevron-right", { "aria-expanded": open, "data-wr-open": row.key }), more);
  };
  const okEntries = entries.filter((e) => e.state === "complete");
  const okByOwner = new Map<string, Set<string>>();
  for (const e of okEntries) {
    const label = ownerLabel(e.owner);
    let set = okByOwner.get(label);
    if (!set) okByOwner.set(label, set = new Set());
    const k = kindById(e.kind);
    if (k) set.add(k.name);
  }
  const okBody = okByOwner.size
    ? `<ul class="mw-items">${[...okByOwner.entries()].map(([owner, kset]) => itemHtml(renderKindMark({ icon: "check" }), owner, globalThis.format.list.text([...kset]), "")).join("")}</ul>`
    : `<p class="wr-sub">${esc(readText("workbench.settings-work-records.empty-group"))}</p>`;
  const naEntries = entries.filter((e) => e.state === "not_applicable" || e.state === "by_rule");
  const naList = naEntries.length
    ? `<ul class="mw-items">${naEntries.map((e) => itemHtml(renderKindMark({ icon: "minus" }), ownerLabel(e.owner), reasonCause(e.reason, e.by_rule), stateBadge(e.state))).join("")}</ul>`
    : "";
  const naBody = `<p class="wr-sub">${esc(readText("workbench.settings-work-records.na-note"))}</p>${naList}`;
  return `${head}${filterBar}${attnRows.length ? `<section><h2>${esc(readText("workbench.settings-work-records.attn-heading"))}</h2><ul class="mw-items">${attnRows.map(renderGapItem).join("")}</ul></section>` : ""}${notConnRows.length ? `<section><h2>${esc(readText("workbench.settings-work-records.not-conn-heading"))}</h2><ul class="mw-items">${notConnRows.map(renderGapItem).join("")}</ul></section>` : ""}<section>${collapsibleHtml(readText("workbench.settings-work-records.ok-fold", { count: fmtNum(okEntries.length) }), okBody, !!S.open.okList, "okList")}${collapsibleHtml(readText("workbench.settings-work-records.na-fold", { count: fmtNum(naEntries.length) }), naBody, !!S.open.naList, "naList")}</section>`;
}

/* ───────── Manual cleanup dialog ───────── */

export function selectedCleanupKinds(S: WorkRecordsState): ObservationRecordKind[] {
  return (Object.entries(S.dlgKinds) as [ObservationRecordKind, boolean][]).filter(([, on]) => on).map(([k]) => k);
}

export function cleanupScopePayload(S: WorkRecordsState): ObservationCleanupScopeInput {
  const base = S.dlgRange === "span"
    ? { time_range: "custom" as const, since: S.dlgSince, until: S.dlgUntil }
    : { time_range: "custom" as const, before: S.dlgBefore };
  return { ...base, ...(S.dlgProject !== "all" ? { project_id: S.dlgProject } : {}), kinds: selectedCleanupKinds(S) };
}

export function confirmedCleanupScope(S: WorkRecordsState): ObservationCleanupScopeInput | undefined {
  return S.dlgOpen && S.preview && S.previewScope && JSON.stringify(S.previewScope) === JSON.stringify(cleanupScopePayload(S))
    ? S.previewScope : undefined;
}

export function renderCleanupDialog(dlg: HTMLDialogElement | null, S: WorkRecordsState, projects: readonly WorkRecordsProject[]): void {
  if (!dlg) return;
  if (!S.dlgOpen) { if (dlg.open) dlg.close(); return; }
  const readText = globalThis.t.text;
  const kinds = selectedCleanupKinds(S);
  const prev = confirmedCleanupScope(S) ? S.preview : null;
  const sizeWord = prev ? fmtBytes(prev.estimated_freed_bytes) : "0 MB";
  const countWord = !kinds.length ? readText("workbench.settings-work-records.dlg-count", { count: fmtNum(0) })
    : prev ? readText("workbench.settings-work-records.dlg-count", { count: fmtNum(prev.matching_records) })
    : readText("workbench.settings-work-records.calculating");
  const field = (label: string, ctl: string) => `<div class="mw-field" data-slot="field"><span class="mw-field__label">${esc(label)}</span>${ctl}</div>`;
  const whenCtl = `<div class="mw-ix-actions">${selectHtml(`data-wr-dlg-range aria-label="${esc(readText("workbench.settings-work-records.dlg-when"))}"`, [["before", readText("workbench.settings-work-records.dlg-before")], ["span", readText("workbench.settings-work-records.dlg-span")]], S.dlgRange)}${S.dlgRange === "span"
    ? `<input class="mw-input" data-slot="input" type="date" data-wr-dlg-since value="${esc(S.dlgSince)}" aria-label="${esc(readText("workbench.settings-work-records.dlg-start-date"))}"><input class="mw-input" data-slot="input" type="date" data-wr-dlg-until value="${esc(S.dlgUntil)}" aria-label="${esc(readText("workbench.settings-work-records.dlg-end-date"))}">`
    : `<input class="mw-input" data-slot="input" type="date" data-wr-dlg-before value="${esc(S.dlgBefore)}" aria-label="${esc(readText("workbench.settings-work-records.dlg-cutoff-date"))}">`}</div>`;
  const projOpts: readonly [string, string][] = [["all", readText("workbench.settings-work-records.dlg-all-projects")], ...projects.map((p): [string, string] => [p.project_id, p.display_name])];
  const kindsField = `<fieldset class="mw-check-group" data-slot="checkbox-group"><legend>${esc(readText("workbench.settings-work-records.dlg-kinds"))}</legend>${kindsMeta().map((k) => `<label class="mw-check-row"><input class="mw-check" data-slot="checkbox" type="checkbox" data-wr-dk="${k.id}"${S.dlgKinds[k.id] ? " checked" : ""}><span>${esc(k.name)}</span></label>`).join("")}</fieldset>`;
  const impacts: string[] = [];
  if (prev?.impacts.some((i) => i.impact === "timeline_expired_gap" && i.affected)) impacts.push(`<li class="lose">${icon("alert")}<span>${esc(readText("workbench.settings-work-records.impact-timeline"))}</span></li>`);
  if (prev?.impacts.some((i) => i.impact === "comparison_basis_lost" && i.affected)) impacts.push(`<li class="lose">${icon("alert")}<span>${esc(readText("workbench.settings-work-records.impact-compare"))}</span></li>`);
  impacts.push(`<li class="ok">${icon("check")}<span>${esc(readText("workbench.settings-work-records.impact-originals"))}</span></li>`);
  const holdCount = prev?.preserved.evaluation_samples_count ?? S.settings?.evaluation_holds.count ?? 0;
  impacts.push(`<li class="ok">${icon("check")}<span>${esc(readText("workbench.settings-work-records.impact-samples", { count: fmtNum(holdCount) }))}</span></li>`);
  const size = S.previewError
    ? `<div role="alert"><span data-wr-preview-failure></span> ${btnHtml(readText("workbench.settings-work-records.preview-again"), { attrs: { "data-wr-act": "retryPreview" } })}</div>`
    : `<div class="wr-size"><strong>${esc(sizeWord)}</strong><span>${esc(countWord)}</span></div>`;
  const wasOpen = dlg.open;
  const active = wasOpen && document.activeElement instanceof HTMLElement && dlg.contains(document.activeElement) ? document.activeElement : null;
  const focusSelector = !active ? null
    : active.hasAttribute("data-wr-dlg-range") ? "[data-wr-dlg-range]"
    : active.hasAttribute("data-wr-dlg-before") ? "[data-wr-dlg-before]"
    : active.hasAttribute("data-wr-dlg-since") ? "[data-wr-dlg-since]"
    : active.hasAttribute("data-wr-dlg-until") ? "[data-wr-dlg-until]"
    : active.hasAttribute("data-wr-dlg-project") ? "[data-wr-dlg-project]"
    : active.dataset.wrDk ? `[data-wr-dk="${CSS.escape(active.dataset.wrDk)}"]`
    : active.dataset.wrAct ? `[data-wr-act="${CSS.escape(active.dataset.wrAct)}"]` : null;
  dlg.innerHTML = `<form method="dialog" class="mw-form mw-dialog__shell"><header class="mw-form__header"><div><h2 id="wr-dlg-title">${esc(readText("workbench.settings-work-records.dlg-title"))}</h2><p>${esc(readText("workbench.settings-work-records.dlg-desc"))}</p></div>${iconBtnHtml(readText("common.control.close"), "x", { "data-wr-act": "closeDlg" }, "mw-dialog__close")}</header><div class="mw-form__body wr-dialog-body">${field(readText("workbench.settings-work-records.dlg-when"), whenCtl)}${field(readText("workbench.settings-work-records.dlg-project"), selectHtml(`data-wr-dlg-project aria-label="${esc(readText("workbench.settings-work-records.dlg-project"))}"`, projOpts, S.dlgProject))}${kindsField}${size}<ul class="wr-impact">${impacts.join("")}</ul></div><footer class="mw-form__footer">${btnHtml(readText("common.control.cancel"), { v: "ghost", attrs: { "data-wr-act": "closeDlg" }, disabled: S.busy })}${btnHtml(readText("workbench.settings-work-records.dlg-apply", { size: sizeWord }), { v: "danger", icon: "trash", attrs: { "data-wr-act": "applyDlg" }, disabled: S.busy || !prev })}</footer></form>`;
  dlg.querySelector<HTMLElement>(".wr-dialog-body")!.inert = S.busy;
  if (S.previewError) molisWorkRequest.show(dlg.querySelector("[data-wr-preview-failure]")!, S.previewError.error,
    S.previewError.applying ? readText("workbench.settings-work-records.cleanup-unconfirmed") : readText("workbench.settings-work-records.load-failed"));
  if (focusSelector) dlg.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
  if (!wasOpen) {
    try { dlg.showModal(); } catch { dlg.setAttribute("open", ""); }
  }
}
