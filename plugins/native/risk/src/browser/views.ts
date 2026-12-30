import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { parseClockTime } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DraftStore, FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { addLocalDays, escapeHtml as esc, icon, listArg, localDate, renderAlert, renderBadge, renderButton, renderCalendar,
  renderCollapsible, renderEmpty, renderFrame, renderInput, renderMenu, renderMenuItem, renderPageHead, renderPopover, renderSeverityGrid,
  renderStatusMark, renderTextarea, renderToggle, renderField, tryUiText, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { RISK_LEVELS, RISK_STATUSES, riskSeverity, type RiskEvent, type RiskLevel, type RiskLink, type RiskRecord, type RiskRow, type RiskStatus, type RiskStatusSet } from "../model.js";
import type { RiskReview } from "../actions.js";

export type { RiskEvent, RiskLevel, RiskLink, RiskRecord, RiskReview, RiskRow, RiskStatus, RiskStatusSet };

// --- Page contracts & state types ---------------------------------------------------------------------------------------------

/** The common request lifetime plus the mounted page's event and timer ownership. */
export interface Scope extends UiClientScope {
  listen(target: EventTarget, name: string, callback: (event: Event) => void, capture?: boolean): () => void;
}

/** What the workbench hands the risk page's client. */
export type RiskHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "bindDirectoryPage" | "onRefresh" | "root" | "side" | "mount" | "drafts" | "invokeAction" | "openItem" | "openPlugin" | "surfaceFor" | "view" | "confirm" | "readRefusal">
  & Partial<Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "showToast">> & {
  mountPluginClient(root: HTMLElement): Scope | null;
};

interface OverviewFilter {
  status: "open" | "all" | "closed";
  impact: RiskLevel | "";
  owner_name: string;
  linked: "" | "some" | "none";
  /** One exact object chosen from the search source; takes precedence over `linked` when set. */
  linkedSubject: ActionSubject | null;
  linkedLabel: string;
}

export interface RiskPageState {
  /** `idle` is the side view before anything was opened in it. */
  view: "overview" | "record" | "new" | "idle";
  filter: OverviewFilter;
  rows: RiskRow[];
  /** Under the default view with nothing open: whether closed risks exist, so the page does not say there are none. */
  anyClosed: boolean;
  owners: string[];
  next: string | null;
  /** The overview could not be read: says so, never shows zero risks. */
  overviewError: { error: unknown } | null;
  loading: boolean;
  record: { risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] } | null;
  recordError: { error: unknown } | null;
  review: { state: "ok" | "unavailable"; review: RiskReview | null } | null;
  reviewError: { error: unknown } | null;
  /** The record last asked for, so a failed read can be tried again. */
  recordId: string;
  editing: boolean;
  pop: "" | "status" | "review" | "link" | "linked";
  /** While the review picker is open: what it holds, kept across a redraw of the page. */
  reviewPick: ReviewPick | null;
  busy: boolean;
  /** Monotonic counters so late responses from superseded overview or record reads never overwrite the active view. */
  overviewEpoch: number;
  recordEpoch: number;
  /** In-progress note text on the open record, kept across in-place re-renders (such as language switches). */
  noteDraft: string;
  /** Follows the submitted note across navigation until the reply comes back. */
  pendingNote?: { riskId: string; value: string };
}

/** The review picker's own date: the day picked (`YYYY-MM-DD`, empty until one is), the month it shows and the time of day typed. */
export interface ReviewPick { day: string; year: number; month: number; time: string; focus: string }

/** What the edit form holds. */
export interface RiskDraft { title: string; statement: string; impact: RiskLevel; likelihood: RiskLevel; treatment: string; owner_name: string }

export interface RiskPage {
  host: RiskHost;
  scope: Scope;
  root: HTMLElement;
  /** Where the page draws (inside the root, beside its style sheet). */
  body: HTMLElement;
  /** The one-risk view in the side panel (design C) rather than the stage. */
  side: boolean;
  state: RiskPageState;
  /** The page's drafts at the platform (`host.drafts`), one store for every form draft it keeps. */
  drafts: DraftStore;
  /** The open risk's note, kept at the platform until it is added (`formDraft`): a reload or a language switch gives it back. */
  note: FormDraft | null;
  /** What is typed into the open edit or new-risk form, kept the same way until it is saved or cancelled. */
  form: FormDraft | null;
  /** Which form that is, and the impact and likelihood picked in one that was put away unsaved. */
  formKey: string;
  readonly levels: Map<string, Partial<Pick<RiskDraft, "impact" | "likelihood">>>;
  /** Unconfirmed submissions, kept with the same draft across risk switches. */
  readonly attempts: Map<string, Map<string, string>>;
  /** The draft being written in the new/edit form, owned by this mounted page instance. */
  draft: RiskDraft;
  /** Embedded surface slots currently mounted in this page's body. */
  linkSlots: { dispose(): void } | null;
  /** Debounce timer and request sequence for this page's link search picker. */
  searchTimer: ReturnType<typeof setTimeout> | undefined;
  searchSeq: number;
  /** The markup last drawn. */
  drawn: string;
  /** Runs what draws the page, or needs what was just drawn, once no press is on it: a row drawn again under a press takes the click with it. */
  settled(draw: () => void): void;
  /** Draws the page once it is settled; a background `refresh` that brings nothing new leaves it as it is. */
  render(refresh?: boolean): void;
  /** Draws the review of the open risk alone, the same way. */
  renderReview(refresh?: boolean): void;
  /** A risk action, refused or failed in the person's words. */
  call<O>(capability: string, input: unknown): Promise<O>;
  toast(message: string, failed?: boolean, undo?: () => void): void;
  /** A failure as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
  failure(error: unknown, steps?: UiFailureSteps): void;
  /** Reads what is on screen again (the open risk, or the overview): how a write whose outcome is not known is checked. */
  recheck?: () => Promise<void>;
  /** Runs work; a failure becomes a toast. */
  run(work: () => Promise<unknown>): void;
}

// --- Shared labels, marks & layout primitives ---------------------------------------------------------------------------------

const STATUS_WORD = { open: "risk.status.open", mitigating: "risk.status.mitigating", accepted: "risk.status.accepted", closed: "risk.status.closed" } as const;
const LEVEL_WORD = { high: "risk.level.high", low: "risk.level.low", medium: "risk.level.medium" } as const;
const AXIS_WORD = { impact: "risk.field.impact", likelihood: "risk.field.likelihood" } as const;
const FIELD_WORD = {
  title: "risk.field.title",
  statement: "risk.field.statement",
  impact: "risk.field.impact",
  likelihood: "risk.field.likelihood",
  treatment: "risk.field.treatment",
  owner_name: "risk.field.owner",
} as const;
const EVENT_WORD = {
  created: "risk.event.created",
  linked: "risk.event.linked",
  note: "risk.event.note",
  status: "risk.event.status",
  unlinked: "risk.event.unlinked",
  updated: "risk.event.updated",
} as const;
const REVIEW_WORD = { scheduled: "risk.review.scheduled", running: "risk.review.running", paused: "risk.review.paused", done: "risk.review.done" } as const;
const PRESET_WORD = { 3: "risk.review.in-3", 7: "risk.review.in-7", 14: "risk.review.in-14" } as const;

export const statusLabel = (status: RiskStatus) => globalThis.t.text(STATUS_WORD[status]);
export const reviewLabel = (state: RiskReview["state"]) => globalThis.t.text(REVIEW_WORD[state]);
const levelLabel = (level: RiskLevel) => globalThis.t.text(LEVEL_WORD[level]);
const axisLabel = (axis: keyof typeof AXIS_WORD) => globalThis.t.text(AXIS_WORD[axis]);

/**
 * A risk's status on the state ring: an open risk is not yet handled (idle), one being mitigated is under way (`running`, which spins
 * for as long as it is mitigated, as the person decided on 2026-12-18), an accepted one is held as it is (paused). Amber is kept for
 * what waits on the person (DESIGN.md「Palette」), which an open risk does not by itself.
 */
const STATUS_MARK: Record<RiskStatus, { tone: "idle" | "progress" | "hold" | "done"; state: "idle" | "running" | "paused" | "done" }> = {
  open: { tone: "idle", state: "idle" }, mitigating: { tone: "progress", state: "running" },
  accepted: { tone: "hold", state: "paused" }, closed: { tone: "done", state: "done" },
};
const statusMark = (status: RiskStatus) => renderStatusMark({ label: statusLabel(status), plain: true, ...STATUS_MARK[status] });

/** A risk that is accepted or closed steps back in a list; its row still opens it (DESIGN.md「Rows at rest」). */
const atRest = (status: RiskStatus) => status === "accepted" || status === "closed";

const LEVEL_INDEX: Record<RiskLevel, number> = { low: 1, medium: 2, high: 3 };
/** The level in words; the severity grid beside it carries the colour, so the words stay neutral. */
const levelBadge = (axis: "impact" | "likelihood", level: RiskLevel) =>
  renderBadge({ label: `${axisLabel(axis)} ${levelLabel(level)}`, tone: "neutral" });

/** Where the risk sits: impact up, likelihood across; the lit cell's tone is its seriousness, and the words say both axes. */
function severityGrid(risk: Pick<RiskRecord, "impact" | "likelihood">, size: "small" | "large" = "small") {
  const severity = riskSeverity(risk);
  return renderSeverityGrid({ row: LEVEL_INDEX[risk.impact], column: LEVEL_INDEX[risk.likelihood], size,
    tone: severity === "high" ? "danger" : severity === "medium" ? "warning" : "neutral",
    // The badges beside it name both levels; axis titles would say the same a third time.
    label: globalThis.t.text("risk.grid.label", { impact: levelLabel(risk.impact), likelihood: levelLabel(risk.likelihood) }) });
}

/** A button that names what it does in `data-rk-act` (and `data-rk-value`). */
function act(label: string, action: string, options: Omit<MwButtonOptions, "label"> & { value?: string } = {}) {
  const { value, attrs, ...rest } = options;
  return renderButton({ variant: "secondary", size: "sm", ...rest, label, attrs: { ...attrs, "data-rk-act": action, ...(value === undefined ? {} : { "data-rk-value": value }) } });
}

/** A row of choices, one pressed; each keeps the focus across a redraw of the page (`data-rk-focus`). */
function choices(label: string, action: string, items: readonly { value: string; label: string }[], current: string) {
  return `<div class="mw-toggle-group"${action === "filter-status" ? " data-view-switch" : ""} role="group" aria-label="${esc(label)}">${items.map(item => renderToggle({ label: item.label, pressed: item.value === current,
    attrs: { "data-rk-act": action, "data-rk-value": item.value, "data-rk-focus": `${action}:${item.value}` } })).join("")}</div>`;
}

const section = (title: string, body: string, extra = "", name = "") =>
  `<section class="rk-sec"${name ? ` data-rk-section="${esc(name)}"` : ""}><div class="rk-sec__head"><h3 class="rk-h">${esc(title)}</h3>${extra}</div>${body}</section>`;

const prose = (value: string) => (value.trim() ? `<p class="rk-prose">${esc(value)}</p>` : `<p class="rk-muted">—</p>`);
const when = (iso: string | null | undefined) => (iso ? globalThis.format.date(iso, "datetime") : "");
const ownerChip = (owner: string | null, empty = "") => (owner ? `<span class="rk-owner">${icon("user")}${esc(owner)}</span>` : empty ? `<span class="rk-muted">${esc(empty)}</span>` : "");
const anchor = (trigger: string, popover: string) => `<span class="rk-anchor">${trigger}${popover}</span>`;
const backToOverview = (page: RiskPage) => (page.side ? "" : `<div class="rk-back">${renderButton({ label: globalThis.t.text("risk.directory.name"), variant: "link", size: "sm", icon: "chevron-left", attrs: { "data-rk-act": "back" } })}</div>`);

/** A read still under way: the platform's loading line, whose ring and words appear only past the wait threshold. */
const loading = () => `<p class="mw-loading rk-loading" role="status" aria-busy="true">${esc(globalThis.t.text("risk.overview.loading"))}</p>`;

function renderLinkPicker(options: { form: string; inputId: string; label: string; placeholder?: string; foundAttr: string }): string {
  const hint = options.placeholder ? ` placeholder="${esc(options.placeholder)}"` : "";
  return renderPopover({ preview: true, className: "rk-pop rk-pop--form", body: `<form data-rk-form="${options.form}"><label class="rk-label" for="${options.inputId}">${
    esc(options.label)}</label><input class="mw-input mw-input--sm" id="${options.inputId}" name="query" autocomplete="off"${hint}></form><ul class="rk-found" ${options.foundAttr}></ul>` });
}

// --- Draft form (recording & editing share the same fields) -------------------------------------------------------------------

export const blankDraft = (): RiskDraft => ({ title: "", statement: "", impact: "medium", likelihood: "medium", treatment: "", owner_name: "" });
export const draftOf = (risk: RiskRecord): RiskDraft => ({ title: risk.title, statement: risk.statement, impact: risk.impact, likelihood: risk.likelihood,
  treatment: risk.treatment, owner_name: risk.owner_name ?? "" });

/** Reads the form's fields into this page's draft; the level choices are kept as they are pressed. */
export function readDraft(page: RiskPage, form: HTMLFormElement): RiskDraft {
  const value = (name: "title" | "statement" | "treatment" | "owner_name") => {
    const before = page.draft[name];
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
    // Single-line inputs strip newlines, textareas display them as LF. Opening the form is not an edit.
    const shown = name === "title" || name === "owner_name" ? before.replaceAll("\r", "").replaceAll("\n", "")
      : before.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    return !field || field.value === shown ? before : field.value;
  };
  page.draft = { ...page.draft, title: value("title"), statement: value("statement"), treatment: value("treatment"), owner_name: value("owner_name") };
  return page.draft;
}

export function renderDraftForm(page: RiskPage, mode: "new" | "edit"): string {
  const { draft } = page;
  const level = (axis: "impact" | "likelihood") => `<div class="mw-field" data-slot="field"><span class="mw-field__label">${esc(axisLabel(axis))}</span>${
    choices(axisLabel(axis), `draft-${axis}`, RISK_LEVELS.map(value => ({ value, label: levelLabel(value) })), draft[axis])}</div>`;
  const body = `<form class="rk-form" data-rk-form="${mode}" novalidate>
    ${page.form?.restoredAt ? `<p class="rk-muted" role="status">${esc(page.form.note)}</p>` : ""}
    ${renderField({ label: globalThis.t.text("risk.field.title"), required: true, control: renderInput({ name: "title", value: draft.title, placeholder: globalThis.t.text("risk.form.title-hint"),
      attrs: { autocomplete: "off" } }) })}
    <div class="rk-form__row">${level("impact")}${level("likelihood")}${renderField({ label: globalThis.t.text("risk.field.owner"), hint: globalThis.t.text("risk.form.optional"),
      control: renderInput({ name: "owner_name", value: draft.owner_name, attrs: { autocomplete: "off" } }) })}</div>
    ${renderField({ label: globalThis.t.text("risk.field.statement"), required: true, control: renderTextarea({ name: "statement", value: draft.statement, rows: 3,
      placeholder: globalThis.t.text("risk.form.statement-hint") }) })}
    ${renderField({ label: globalThis.t.text("risk.field.treatment"), hint: globalThis.t.text("risk.form.optional"), control: renderTextarea({ name: "treatment", value: draft.treatment, rows: 3,
      placeholder: globalThis.t.text("risk.form.treatment-hint") }) })}
    <div class="rk-actions rk-actions--end">${renderButton({ label: globalThis.t.text("risk.action.cancel"), variant: "secondary", size: "sm", attrs: { "data-rk-act": mode === "new" ? "cancel-new" : "cancel-edit" } })}${
      renderButton({ label: globalThis.t.text(mode === "new" ? "risk.action.record" : "risk.action.save"), variant: "primary", size: "sm", type: "submit", loading: page.state.busy, disabled: page.state.busy })}</div>
  </form>`;
  if (mode === "edit") return body;
  return backToOverview(page) + renderFrame({ title: globalThis.t.text("risk.action.new"), panel: body, className: "rk-frame" });
}

/** What changed against the risk as read; an edit sends only those fields. */
export function changes(risk: RiskRecord, next: RiskDraft): Partial<Record<keyof RiskDraft, string | null>> {
  const out: Partial<Record<keyof RiskDraft, string | null>> = {};
  const was = draftOf(risk);
  for (const key of Object.keys(next) as (keyof RiskDraft)[]) {
    if (next[key].trim() === was[key].trim()) continue;
    out[key] = key === "owner_name" && !next[key].trim() ? null : next[key];
  }
  return out;
}

// --- Overview (grouped by status, with filter bar) ----------------------------------------------------------------------------

const filtered = (page: RiskPage) => {
  const { impact, owner_name, linked, linkedSubject } = page.state.filter;
  return Boolean(impact || owner_name || linked || linkedSubject);
};

/** The kinds already linked on screen that an installed plugin still opens: no dead kind, no raw kind. */
export const linkedKinds = (page: RiskPage): string[] =>
  [...new Set(page.state.rows.flatMap(risk => risk.links.filter(link => page.host.surfaceFor(link.kind)).map(link => link.kind)))];

/** No risk at all in the project: the page is its empty state alone, with no filter to change. */
const barShown = (page: RiskPage) => Boolean(page.state.rows.length || filtered(page) || page.state.filter.status !== "open" || page.state.anyClosed);

const recordButton = () => renderButton({ label: globalThis.t.text("risk.action.new"), variant: "primary", size: "sm", icon: "plus", attrs: { "data-rk-act": "new" } });

/** `count` is left out while a new read is under way, so it never counts rows another filter chose. */
const pageHead = (options: { count?: number; views?: string; record?: boolean } = {}) => renderPageHead({ directory: true, title: globalThis.t.text("risk.directory.name"),
  ...(options.count === undefined ? {} : { count: String(options.count) }), ...(options.record === false ? {} : { actions: recordButton() }),
  more: { id: "rk-page-more", help: true }, ...(options.views ? { views: options.views } : {}), className: "rk-head" });

/** How the list is cut: by status, then by what narrows it further. */
function filters(page: RiskPage): string {
  const { filter, owners } = page.state;
  const select = (label: string, key: string, value: string, options: readonly [string, string][]) =>
    `<label class="rk-filter"><span>${esc(label)}</span><select class="mw-select mw-select--sm" data-slot="select" data-rk-filter="${key}" data-rk-focus="filter-${key}">${options
      .map(([option, name]) => `<option value="${esc(option)}"${option === value ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></label>`;
  const chosen = filter.linkedSubject
    ? `<span class="rk-chip"><span>${esc(filter.linkedLabel)}</span><button type="button" class="rk-chip__clear" data-rk-act="clear-linked"
        aria-label="${esc(globalThis.t.text("risk.filter.clear-linked"))}">${icon("x")}</button></span>`
    : "";
  const open = page.state.pop === "linked";
  const pick = linkedKinds(page).length || filter.linkedSubject
    ? anchor(
      act(globalThis.t.text("risk.filter.choose-linked"), "pick-linked", { variant: "ghost", icon: "search", value: "",
        attrs: { "data-rk-focus": "pick-linked", "aria-expanded": String(open), "aria-haspopup": "dialog" } }),
      open ? renderLinkPicker({ form: "linked-search", inputId: "rk-linked-query", label: globalThis.t.text("risk.filter.find-linked"),
        placeholder: globalThis.t.text("risk.filter.search-hint"), foundAttr: 'data-rk-found="linked"' }) : "",
    ) : "";
  return `${choices(globalThis.t.text("risk.filter.status"), "filter-status", [{ value: "open", label: globalThis.t.text("risk.filter.open") },
    { value: "all", label: globalThis.t.text("risk.filter.all") }, { value: "closed", label: globalThis.t.text("risk.filter.closed") }], filter.status)}
    ${select(globalThis.t.text("risk.field.impact"), "impact", filter.impact, [["", globalThis.t.text("risk.filter.any")], ...RISK_LEVELS.map(level => [level, levelLabel(level)] as [string, string])])}
    ${owners.length || filter.owner_name ? select(globalThis.t.text("risk.field.owner"), "owner_name", filter.owner_name, [["", globalThis.t.text("risk.filter.any")], ...owners.map(owner => [owner, owner] as [string, string])]) : ""}
    ${select(globalThis.t.text("risk.filter.linked"), "linked", filter.linked, [["", globalThis.t.text("risk.filter.any")], ["some", globalThis.t.text("risk.filter.some-links")], ["none", globalThis.t.text("risk.filter.no-links")]])}
    ${chosen}${pick}`;
}

/** One risk on the sheet: where it sits on the grid, its name and what it is linked to, its owner at the end. Accepted and closed ones step back. */
function overviewRow(risk: RiskRow): string {
  const sub = risk.links.length ? globalThis.t.text("risk.overview.links", { count: risk.links.length }) : globalThis.t.text("risk.filter.no-links");
  return `<li class="rk-row" role="button" tabindex="0" data-rk-open="${esc(risk.risk_id)}" data-risk-row data-risk-id="${esc(risk.risk_id)}"${atRest(risk.status) ? " data-dimmed" : ""}>
    <span class="rk-mark">${severityGrid(risk)}</span><span class="rk-row__text"><strong title="${esc(risk.title)}">${esc(risk.title)}</strong><small>${esc(sub)}</small></span>
    <span class="rk-row__end">${ownerChip(risk.owner_name)}</span></li>`;
}

function overviewGroups(page: RiskPage): string {
  const rows = page.state.rows;
  const sections = RISK_STATUSES.filter(status => status !== "closed").map(status => [status, rows.filter(risk => risk.status === status)] as const)
    .filter(([, list]) => list.length)
    .map(([status, list]) => `<section class="rk-group"><h3 class="rk-h">${statusMark(status)}<span class="rk-count">${list.length}</span></h3>
      <ul class="rk-list">${list.map(overviewRow).join("")}</ul></section>`).join("");
  const closed = rows.filter(risk => risk.status === "closed");
  const folded = closed.length
    ? renderCollapsible({ summary: globalThis.t.text("risk.overview.closed", { count: closed.length }), className: "rk-closed",
      open: page.state.filter.status === "closed", body: `<ul class="rk-list">${closed.map(overviewRow).join("")}</ul>` })
    : "";
  const more = page.state.next ? `<div class="rk-more">${act(globalThis.t.text("risk.overview.more"), "more", { variant: "ghost" })}</div>` : "";
  return sections + folded + more;
}

function overviewBody(page: RiskPage): string {
  const { state } = page;
  // A filter being changed keeps its bar where it was (and the focus on the control), only the list below waits.
  if (state.loading) return pageHead(barShown(page) ? { views: filters(page) } : {}) + loading();
  // Not read keeps the bar: a risk can still be recorded, and a filter that may be the cause can still be changed.
  if (state.overviewError) {
    return pageHead({ views: filters(page) }) + renderAlert({ tone: "danger", title: globalThis.t.text("risk.overview.failed"), attrs: { "data-rk-failure": "overview" } });
  }
  if (!barShown(page)) {
    return pageHead({ record: false }) + renderEmpty({ icon: "shield", title: globalThis.t.text("risk.empty.title"), body: globalThis.t.text("risk.empty.body"), action: act(globalThis.t.text("risk.action.new"), "new", { variant: "primary", icon: "plus" }) });
  }
  const top = pageHead({ count: state.rows.length, views: filters(page) });
  if (!state.rows.length && state.anyClosed) {
    return top + renderEmpty({ icon: "shield", title: globalThis.t.text("risk.overview.none-open"), body: globalThis.t.text("risk.overview.none-open-body"),
      action: act(globalThis.t.text("risk.overview.show-closed"), "filter-status", { value: "closed" }) });
  }
  if (!state.rows.length) {
    const action = filtered(page) ? act(globalThis.t.text("risk.overview.clear"), "clear-filter")
      : act(globalThis.t.text("risk.overview.show-all"), "filter-status", { value: "all" });
    return top + renderEmpty({ icon: "filter", title: globalThis.t.text("risk.overview.no-match"), body: globalThis.t.text("risk.overview.no-match-body"), action });
  }
  return top + overviewGroups(page);
}

export function renderOverview(page: RiskPage): string {
  return `<div class="rk-overview">${overviewBody(page)}</div>`;
}

// --- Scheduled review & calendar helpers --------------------------------------------------------------------------------------

/** A scheduled review waits for its time, as an enabled task does in Schedule: a still ring (`ready`). Only one at work now turns. */
const REVIEW_MARK: Record<RiskReview["state"], { tone: "progress" | "hold" | "done"; state: "ready" | "running" | "paused" | "done" }> = {
  running: { tone: "progress", state: "running" },
  scheduled: { tone: "progress", state: "ready" }, paused: { tone: "hold", state: "paused" }, done: { tone: "done", state: "done" },
};
/** The presets the schedule popover offers, in days from now; the round runs at nine in the morning, local time. */
const REVIEW_PRESETS = [3, 7, 14] as const;
const pad = (value: number) => String(value).padStart(2, "0");
const DEFAULT_TIME = "09:00";
export function reviewAt(days: number, now = new Date()): string | null {
  return customAt(addLocalDays(localDate(now), days), DEFAULT_TIME);
}

/** 9, 930, 9:30 and 09:30 are all a time of day; anything else is not. */
export function clock(text: string): string | null {
  return parseClockTime(text);
}

const localClock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** Reject a skipped hour instead of silently scheduling later. Keep the original instant if the same clock time occurs twice. */
export function customAt(day: string, time: string, previous?: string | null): string | null {
  if (!day || !time) return null;
  const matches = (at: Date) => Number.isFinite(at.getTime()) && localDate(at) === day && localClock(at) === time;
  if (previous && matches(new Date(previous))) return previous;
  const at = new Date(`${day}T${time}:00`);
  return matches(at) ? at.toISOString() : null;
}

/** Where the picker opens: on the review's own day and time while it is still ahead, else on this month with no day picked. */
export function reviewPick(review: RiskReview | null, now = new Date()): ReviewPick {
  const ahead = review?.at && Date.parse(review.at) > now.getTime() ? new Date(review.at) : null;
  const shown = ahead ?? now;
  return { day: ahead ? localDate(ahead) : "", year: shown.getFullYear(), month: shown.getMonth(),
    time: ahead ? localClock(ahead) : DEFAULT_TIME, focus: review?.focus ?? "" };
}

/** A day already gone by, which Schedule would refuse. */
export const pastDay = (day: string) => day < localDate();

/** The day `step` days from `day`, and the month it falls in. */
export function stepDay(day: string, step: number): { day: string; year: number; month: number } {
  const next = addLocalDays(day, step);
  return { day: next, year: Number(next.slice(0, 4)), month: Number(next.slice(5, 7)) - 1 };
}

/** The month the picker shows; the page's own calendar in place of the system's date field (DESIGN.md「Components」). */
export function reviewCalendar(pick: ReviewPick): string {
  return renderCalendar({ year: pick.year, month: pick.month, selected: pick.day, today: localDate(), labelledBy: "rk-review-custom", className: "rk-calendar",
    prevLabel: globalThis.t.text("risk.review.month-previous"), nextLabel: globalThis.t.text("risk.review.month-next"), attrs: { "data-rk-calendar": "" } });
}

/**
 * What the drawn calendar cannot say by itself: each day's full name, which day is picked, that days already past cannot be picked
 * (Schedule refuses a time gone by), and one day that takes Tab (the picked one, else today, else the month's first open day).
 */
export function settleCalendar(calendar: HTMLElement, pick: ReviewPick): void {
  const today = localDate();
  const days = [...calendar.querySelectorAll<HTMLTableCellElement>("td[data-date]")];
  for (const cell of days) {
    const day = cell.dataset.date ?? "", button = cell.querySelector<HTMLButtonElement>(".mw-calendar__day");
    if (!button) continue;
    button.setAttribute("aria-label", globalThis.format.date(day, "date"));
    button.setAttribute("aria-pressed", String(day === pick.day));
    button.disabled = pastDay(day);
    button.tabIndex = -1;
  }
  const open = days.filter(cell => !cell.querySelector<HTMLButtonElement>(".mw-calendar__day")?.disabled && !cell.classList.contains("mw-calendar__outside"));
  const stop = (open.find(cell => cell.dataset.date === pick.day) ?? open.find(cell => cell.dataset.date === today) ?? open[0])?.querySelector<HTMLButtonElement>(".mw-calendar__day");
  if (stop) stop.tabIndex = 0;
}

const reviewUsage = () => `<p class="rk-muted" data-rk-review-usage>${esc(globalThis.t.text("risk.review.usage"))}</p>`;

function reviewPicker(page: RiskPage, review: RiskReview | null): string {
  const pick = page.state.reviewPick ?? reviewPick(review);
  const presets = REVIEW_PRESETS.map(days => `<button type="submit" class="mw-btn mw-btn--secondary mw-btn--sm" data-slot="button" name="days" value="${days}">${
    esc(globalThis.t.text(PRESET_WORD[days]))}</button>`).join("");
  return renderPopover({ preview: true, className: "rk-pop rk-pop--form", body: `<form class="rk-review-form" data-rk-form="review" novalidate>
    ${page.side && !review ? `<p class="rk-muted">${esc(globalThis.t.text("risk.review.none"))}</p>` : ""}
    <label class="rk-label" for="rk-review-focus">${esc(globalThis.t.text("risk.review.focus"))}</label>
    ${renderTextarea({ id: "rk-review-focus", name: "focus", rows: 2, size: "sm", value: pick.focus,
      placeholder: globalThis.t.text("risk.review.focus-hint"), attrs: { autocomplete: "off" } })}${reviewUsage()}
    <span class="rk-label">${esc(globalThis.t.text("risk.review.when", { time: DEFAULT_TIME }))}</span><div class="rk-actions">${presets}</div>
    <span class="rk-label" id="rk-review-custom">${esc(globalThis.t.text("risk.review.custom"))}</span>${reviewCalendar(pick)}
    <div class="rk-review-time"><label class="rk-label" for="rk-review-time">${esc(globalThis.t.text("risk.review.time"))}</label>
      <input class="mw-input mw-input--sm" id="rk-review-time" name="time" inputmode="numeric" autocomplete="off" maxlength="5" value="${esc(pick.time)}" placeholder="${DEFAULT_TIME}">${
      renderButton({ label: globalThis.t.text("risk.review.schedule"), variant: "primary", size: "sm", type: "submit", attrs: { name: "days", value: "custom" } })}</div>
  </form>` });
}

function reviewOutcome(review: RiskReview): string {
  const open = review.work_id ? renderButton({ label: globalThis.t.text("risk.review.open"), variant: "ghost", size: "sm", icon: "message", attrs: { "data-rk-work": review.work_id } }) : "";
  if (review.state === "running") return open;
  if (review.failed) {
    const why = review.problem ? tryUiText(review.problem.text_key, review.problem.text_args) : undefined;
    return `${renderAlert({ tone: "danger", title: globalThis.t.text("risk.review.failed"), ...(why ? { body: why } : {}) })}${open}`;
  }
  // A reply can be visible only to the person in the original conversation.
  if (!review.result) return open || (review.last_run_at ? `<p class="rk-muted">${esc(globalThis.t.text("risk.review.no-result"))}</p>` : "");
  return `<div class="rk-result" data-rk-result><div class="rk-result__head"><span class="rk-label">${esc(globalThis.t.text("risk.review.result", { when: when(review.result.at) }))}</span>${open}</div>${prose(review.result.text)}</div>`;
}

function reviewControls(page: RiskPage, review: RiskReview | null, risk: RiskRecord): string {
  const open = page.state.pop === "review", busy = { disabled: page.state.busy };
  const cancel = review && review.state !== "done" ? act(globalThis.t.text("risk.review.cancel"), "review-cancel", { variant: "ghost", icon: "x", ...busy }) : "";
  // A closed risk's review stays paused; all that is left to decide is whether to keep it.
  if (risk.status === "closed") return cancel;
  const schedule = anchor(
    act(globalThis.t.text(!review ? "risk.review.add" : review.state === "done" ? "risk.review.again"
      : review.state === "paused" ? "risk.review.reschedule-paused" : "risk.review.reschedule"), "pop",
      { value: "review", variant: page.side || review ? "ghost" : "secondary", icon: "calendar", ...busy, attrs: { "aria-expanded": String(open), "aria-haspopup": "dialog" } }),
    open ? reviewPicker(page, review) : "",
  );
  if (!review) return schedule;
  const future = review.at !== null && Date.parse(review.at) > Date.now();
  const toggle = review.state === "scheduled" ? act(globalThis.t.text("risk.review.pause"), "review-enabled", { value: "false", variant: "ghost", icon: "pause", ...busy })
    : review.state === "paused" && future ? act(globalThis.t.text("risk.review.resume"), "review-enabled", { value: "true", variant: "ghost", icon: "play", ...busy }) : "";
  return `${schedule}${toggle}${cancel}${!open && review.state === "paused" && future ? reviewUsage() : ""}`;
}

export function renderReview(page: RiskPage, risk: RiskRecord): string {
  const { review: answer, reviewError } = page.state;
  if (page.side && !reviewError && answer?.state === "ok" && !answer.review) {
    return `<div data-rk-section="review" class="rk-schedule">${reviewControls(page, null, risk)}</div>`;
  }
  const body = reviewError ? renderAlert({ tone: "danger", title: globalThis.t.text("risk.review.read-failed"), attrs: { "data-rk-failure": "review" } })
    : !answer ? loading()
    : answer.state === "unavailable" ? renderAlert({ tone: "info", title: globalThis.t.text("risk.review.unavailable"), body: globalThis.t.text("risk.review.unavailable-body") })
    : !answer.review ? `<p class="rk-muted">${esc(globalThis.t.text(risk.status === "closed" ? "risk.review.none-closed" : "risk.review.none"))}</p><div class="rk-actions">${reviewControls(page, null, risk)}</div>`
    : `<div class="rk-review"><div class="rk-review__line">${renderStatusMark({ label: reviewLabel(answer.review.state), plain: true, ...REVIEW_MARK[answer.review.state] })}${
        answer.review.at ? `<span class="rk-review-at">${esc(when(answer.review.at))}</span>` : ""}</div>${
        answer.review.focus.trim() ? `<p class="rk-review-focus"><span class="rk-label">${esc(globalThis.t.text("risk.review.focus"))}</span>${esc(answer.review.focus)}</p>` : ""}${
        reviewOutcome(answer.review)}<div class="rk-actions">${reviewControls(page, answer.review, risk)}</div></div>`;
  return section(globalThis.t.text("risk.review.title"), body, "", "review");
}

// --- Record view (two-column stage & compact side panel) ----------------------------------------------------------------------

const EVENT_ICON: Record<RiskEvent["kind"], Parameters<typeof icon>[0]> = { created: "plus", updated: "edit", status: "switch", note: "note", linked: "link", unlinked: "x" };

function statusControl(page: RiskPage, risk: RiskRecord): string {
  if (risk.status === "closed") return statusMark(risk.status);
  const open = page.state.pop === "status";
  const menu = open ? `<div class="rk-pop">${renderMenu({ items: RISK_STATUSES.map(status => renderMenuItem({ label: status === "closed" ? globalThis.t.text("risk.status.close-hint") : statusLabel(status),
    checked: risk.status === status, attrs: { "data-rk-act": "set-status", "data-rk-value": status } })).join("") })}</div>` : "";
  return anchor(`<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm rk-status-btn" data-slot="button" data-rk-act="pop" data-rk-value="status"
    aria-haspopup="menu" aria-expanded="${open}">${statusMark(risk.status)}${icon("chevron-down")}</button>`, menu);
}

function eventText(event: RiskEvent): string {
  if (event.kind === "status" && event.detail.status) return globalThis.t.text("risk.event.status", { from: statusLabel(event.detail.previous_status ?? "open"), to: statusLabel(event.detail.status) });
  if (event.kind === "updated") return globalThis.t.text("risk.event.updated", { fields: listArg((event.detail.fields ?? []).map(field => globalThis.t.text(FIELD_WORD[field]))) });
  return globalThis.t.text(EVENT_WORD[event.kind]);
}

function noteForm(page: RiskPage, risk: RiskRecord): string {
  return risk.status === "closed" ? ""
    : `<form class="rk-note" data-rk-form="note"><input class="mw-input mw-input--sm" name="note" value="${esc(page.state.noteDraft)}" aria-label="${esc(globalThis.t.text("risk.record.note"))}" placeholder="${esc(globalThis.t.text("risk.record.note"))}">${
      renderButton({ label: globalThis.t.text("risk.action.add"), size: "sm", type: "submit", variant: "secondary", ...(page.side ? { icon: "send", iconOnly: true } as const : {}) })}</form>${
      page.note?.restoredAt ? `<p class="rk-muted" role="status">${esc(page.note.note)}</p>` : ""}`;
}

function activitySection(page: RiskPage, events: readonly RiskEvent[], risk: RiskRecord): string {
  const add = page.side ? "" : noteForm(page, risk);
  const today = localDate();
  const list = events.map(event => {
    const short = page.side && localDate(new Date(event.at)) === today;
    const time = short ? globalThis.format.date(event.at, "time") : when(event.at);
    if (page.side) {
      const note = event.kind === "note" ? event.detail.text : "";
      const quote = event.kind === "status" && event.detail.text ? `<span class="rk-quote">${esc(event.detail.text)}</span>` : "";
      return `<li><time datetime="${esc(event.at)}" title="${esc(when(event.at))}">${esc(time)}</time><span>${esc(note || eventText(event))}${quote}</span></li>`;
    }
    return `<li class="mw-source"><span class="mw-source__icon">${icon(EVENT_ICON[event.kind])}</span><span><span class="mw-source__meta">${
    esc(when(event.at))}</span>${esc(eventText(event))}${event.kind === "note" || (event.kind === "status" && event.detail.text) ? `<span class="rk-quote">${esc(event.detail.text ?? "")}</span>` : ""}</span></li>`;
  }).join("");
  return section(globalThis.t.text("risk.record.activity"), `${add}<ul class="mw-sources rk-log">${list}</ul>`);
}

function linkSection(page: RiskPage, risk: RiskRecord): string {
  const links = page.state.record!.links, writable = risk.status !== "closed", open = page.state.pop === "link";
  const none = links.length ? "" : `<p class="rk-muted">${esc(globalThis.t.text("risk.record.standalone"))}</p>`;
  // The shell draws each object as its owner presents it (or says it is gone or out of reach); the page keeps only kind and id.
  const rows = links.map(link => `<li class="rk-link"><span class="rk-link__slot" data-rk-link-slot data-kind="${esc(link.subject.kind)}" data-id="${esc(link.subject.id)}"></span>${
    writable ? renderButton({ label: globalThis.t.text("risk.action.unlink"), variant: "ghost", size: "sm", icon: "x", iconOnly: true,
      attrs: { "data-rk-act": "unlink", "data-rk-value": `${link.subject.kind}\n${link.subject.id}` } }) : ""}</li>`).join("");
  // Any object the project's search can reference may be linked, whatever plugin owns it (spec slimming §5.2: not Goals only).
  const add = writable ? anchor(
    act(globalThis.t.text("risk.action.link"), "pop", { value: "link", variant: "ghost", icon: "link",
      attrs: { "aria-expanded": String(open), "aria-haspopup": "dialog" } }),
    open ? renderLinkPicker({ form: "link-search", inputId: "rk-link-query", label: globalThis.t.text("risk.record.find-link"), foundAttr: "data-rk-found" }) : "",
  ) : "";
  if (page.side && !links.length) return add;
  return section(globalThis.t.text("risk.record.links"), `${none}${rows ? `<ul class="rk-links">${rows}</ul>` : ""}`, add);
}

function recordBody(page: RiskPage, risk: RiskRecord): string {
  if (page.state.editing) return renderDraftForm(page, "edit");
  const edit = risk.status === "closed" ? "" : act(globalThis.t.text("risk.action.edit"), "edit", { variant: "ghost", icon: "edit" });
  return `${section(globalThis.t.text("risk.field.statement"), prose(risk.statement), edit)}${section(globalThis.t.text("risk.field.treatment"), risk.treatment.trim() ? prose(risk.treatment)
    : `<p class="rk-muted">${esc(globalThis.t.text("risk.record.no-plan"))}</p>`)}`;
}

export function renderRecord(page: RiskPage): string {
  const { state } = page, back = backToOverview(page);
  const failure = state.recordError ? renderAlert({ tone: "danger", title: globalThis.t.text(state.record ? "risk.record.refresh-failed" : "risk.record.failed"),
    attrs: { "data-rk-failure": "record" } }) : "";
  if (!state.record) return back + (failure || loading());
  const risk = state.record.risk;
  const closedBanner = risk.status === "closed"
    ? renderAlert({ tone: "info", title: globalThis.t.text("risk.record.closed"), body: globalThis.t.text("risk.record.closed-body", { when: when(risk.closed_at) }),
      actions: [{ label: globalThis.t.text("risk.action.reopen"), attrs: { "data-rk-act": "set-status", "data-rk-value": "open" } }] })
    : "";
  const noOwner = globalThis.t.text("risk.record.no-owner");
  if (page.side) {
    const writable = risk.status !== "closed" && !state.editing;
    const edit = writable ? act(globalThis.t.text("risk.action.edit"), "edit", { variant: "ghost", icon: "edit", iconOnly: true }) : "";
    const expand = act(globalThis.t.text("risk.action.expand"), "expand", { variant: "ghost", icon: "maximize", iconOnly: true });
    const owner = writable ? act(risk.owner_name || globalThis.t.text("risk.side.assign"), "edit", { variant: "ghost", icon: "user", value: "owner_name" }) : ownerChip(risk.owner_name, noOwner);
    const treatment = risk.treatment.trim() ? section(globalThis.t.text("risk.field.treatment"), prose(risk.treatment))
      : writable ? act(globalThis.t.text("risk.side.plan"), "edit", { variant: "ghost", icon: "list", value: "treatment" }) : "";
    const levels = globalThis.t.text("risk.grid.label", { impact: levelLabel(risk.impact), likelihood: levelLabel(risk.likelihood) });
    const content = state.editing ? renderDraftForm(page, "edit") : `${prose(risk.statement)}
      <div class="rk-chead">${statusControl(page, risk)}${writable ? act(levels, "edit", { variant: "ghost", value: "impact", icon: "chevron-down" }) : esc(levels)}</div>
      <div class="rk-shortcuts">${owner}${renderReview(page, risk)}${treatment}${linkSection(page, risk)}</div>
      ${activitySection(page, state.record.events, risk)}`;
    return renderFrame({ title: risk.title, action: edit + expand, panel: `${failure}${closedBanner}<div class="rk-compact">${content}</div>`,
      footer: writable ? noteForm(page, risk) : "", className: "rk-frame rk-frame--side" });
  }
  const facts = section(globalThis.t.text("risk.record.facts"), `<dl class="rk-dl"><dt>${esc(globalThis.t.text("risk.field.status"))}</dt><dd>${statusControl(page, risk)}</dd>
    <dt>${esc(globalThis.t.text("risk.record.severity"))}</dt><dd class="rk-gridrow">${severityGrid(risk, "large")}<span class="rk-badges">${levelBadge("impact", risk.impact)}${levelBadge("likelihood", risk.likelihood)}</span></dd>
    <dt>${esc(globalThis.t.text("risk.field.owner"))}</dt><dd>${ownerChip(risk.owner_name, noOwner)}</dd></dl>`, "", "facts");
  const main = state.editing ? recordBody(page, risk) : `${recordBody(page, risk)}${activitySection(page, state.record.events, risk)}`;
  return back + renderFrame({ title: risk.title, description: globalThis.t.text("risk.record.updated", { when: when(risk.updated_at) }),
    panel: `${failure}${closedBanner}<div class="rk-two"><div class="rk-col rk-facts">${facts}</div><div class="rk-col rk-main">${main}</div><aside class="rk-col rk-side">${linkSection(page, risk)}${renderReview(page, risk)}</aside></div>`,
    className: "rk-frame" });
}
