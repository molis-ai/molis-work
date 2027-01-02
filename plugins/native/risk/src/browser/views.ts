import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientScope, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { reviewCalendar, reviewPick } from "./calendar.js";
import type { DraftStore, FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { escapeHtml as esc, icon, listArg, localDate, renderAlert, renderAttrs, renderButton, renderDirectoryViews,
  renderCollapsible, renderEmpty, renderFrame, renderInput, renderMenu, renderMenuItem, renderPageHead, renderSeverityGrid,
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
  "recordSelected" | "bindDirectoryPage" | "onRefresh" | "root" | "side" | "mount" | "drafts" | "invokeAction" | "openItem" | "openPlugin" | "surfaceFor" | "view" | "confirm" | "readRefusal">
  & Partial<Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "showToast">> & {
  mountPluginClient(root: HTMLElement): Scope | null;
};

interface OverviewFilter {
  keyword: string;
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
  scroll: number;
  showClosed: boolean;
  searchOpen: boolean;
  log: "progress" | "changes";
  linkQuery: string;
  rows: RiskRow[];
  /** The filter `rows` were read under. */
  rowsOf: string;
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
  pop: "" | "note" | "review" | "link" | "linked";
  popFailure?: { error: unknown; steps?: UiFailureSteps } | { message: string };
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
export interface ReviewPick { day: string; year: number; month: number; time: string; focus: string; preset?: number }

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
  listTimer: ReturnType<typeof setTimeout> | undefined;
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
/** Where the risk sits: impact up, likelihood across; the lit cell's tone is its seriousness, and the words say both axes. */
function severityGrid(risk: Pick<RiskRecord, "impact" | "likelihood">, size: "small" | "large" = "small") {
  const severity = riskSeverity(risk);
  return renderSeverityGrid({ row: LEVEL_INDEX[risk.impact], column: LEVEL_INDEX[risk.likelihood], size,
    tone: severity === "high" ? "danger" : severity === "medium" ? "warning" : "neutral",
    label: globalThis.t.text("risk.grid.label", { impact: levelLabel(risk.impact), likelihood: levelLabel(risk.likelihood) }) });
}

/** A button that names what it does in `data-rk-act` (and `data-rk-value`). */
function act(label: string, action: string, options: Omit<MwButtonOptions, "label"> & { value?: string } = {}) {
  const { value, attrs, ...rest } = options;
  return renderButton({ variant: "secondary", size: "sm", ...rest, label, attrs: { ...attrs, "data-rk-act": action, ...(value === undefined ? {} : { "data-rk-value": value }) } });
}

const SEVERITY_WORD = { high: "risk.severity.high", medium: "risk.severity.medium", low: "risk.severity.low" } as const;
function rating(risk: Pick<RiskRecord, "impact" | "likelihood">, detail = false): string {
  const severity = riskSeverity(risk);
  const axes = detail ? globalThis.t("risk.grid.label", { impact: levelLabel(risk.impact), likelihood: levelLabel(risk.likelihood) }) : "";
  return `<span class="rk-score" data-level="${severity}">${severityGrid(risk, detail ? "large" : "small")}<span><strong>${globalThis.t(SEVERITY_WORD[severity])}</strong>${
    detail ? `<small>${axes}</small>` : ""}</span></span>`;
}

const menuAttrs = (id: string) => ({ id: `${id}-button`, "data-anchored-menu": true, popovertarget: id, "aria-controls": id, "aria-haspopup": "menu", "aria-expanded": "false" });
const menu = (id: string, items: string) => renderMenu({ items, labelledBy: `${id}-button`, className: "mw-anchored-menu", attrs: { id, popover: "auto" } });
const item = (label: string, action: string, value = "", checked?: boolean, danger = false) => renderMenuItem({
  label, danger, ...(checked === undefined ? {} : { checked }), attrs: { "data-rk-act": action, "data-rk-value": value },
});

const when = (iso: string | null | undefined) => iso ? globalThis.format.date(iso, "datetime") : "";
const stamp = (iso: string) => localDate(new Date(iso)) === localDate()
  ? globalThis.t.text("risk.record.today", { time: globalThis.format.date(iso, "time") }) : when(iso);
const prose = (value: string) => `<p class="rk-prose">${esc(value)}</p>`;
const ownerChip = (owner: string | null) => `<span class="rk-owner">${icon("user")}<span>${esc(owner || globalThis.t.text("risk.record.no-owner"))}</span></span>`;
const section = (name: string, heading: string, content: string, action = "") =>
  `<section class="rk-sec" data-rk-section="${name}"><div class="rk-sec__head">${heading}${action}</div>${content}</section>`;
const heading = (text: string, count?: number) => `<h2 class="rk-h">${esc(text)}${count === undefined ? "" : `<small>${count}</small>`}</h2>`;

/** A read still under way: the platform's loading line, whose ring and words appear only past the wait threshold. */
const loading = () => `<p class="mw-loading rk-loading" role="status" aria-busy="true">${esc(globalThis.t.text("risk.overview.loading"))}</p>`;

function dialog(title: string, body: string): string {
  return `<dialog class="mw-dialog rk-pop" aria-labelledby="rk-dialog-title"><header><h2 id="rk-dialog-title">${esc(title)}</h2>${
    act(globalThis.t.text("common.control.close"), "dismiss", { variant: "ghost", icon: "x", iconOnly: true })}</header>${body}</dialog>`;
}

function renderLinkPicker(page: RiskPage, filter: boolean): string {
  const label = globalThis.t.text(filter ? "risk.filter.find-linked" : "risk.record.find-link");
  return dialog(label, `<form data-rk-form="${filter ? "linked-search" : "link-search"}">${
    renderInput({ name: "query", value: page.state.linkQuery, placeholder: globalThis.t.text("risk.filter.search-hint"),
      attrs: { id: filter ? "rk-linked-query" : "rk-link-query", autocomplete: "off", "aria-label": label } })}</form>
    <ul class="rk-found" data-rk-found="${filter ? "linked" : ""}"></ul>`);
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
  const { draft, state } = page;
  const level = (axis: "impact" | "likelihood") => {
    const label = axisLabel(axis);
    return `<div class="mw-field" data-slot="field"><span class="mw-field__label">${esc(label)}</span>
      <div class="mw-toggle-group" role="group" aria-label="${esc(label)}">${RISK_LEVELS.map(value =>
        renderToggle({ label: levelLabel(value), pressed: draft[axis] === value, attrs: {
          disabled: state.busy, "data-rk-act": `draft-${axis}`, "data-rk-value": value, "data-rk-focus": `${axis}:${value}`,
        } })).join("")}</div></div>`;
  };
  const optional = globalThis.t.text("risk.form.optional");
  return `<form class="rk-form" data-rk-form="${mode}" novalidate>
    <header class="rk-bar">${act(globalThis.t.text("risk.action.cancel"), mode === "new" ? "cancel-new" : "cancel-edit", { variant: "ghost", icon: "chevron-left" })}${
      renderButton({ label: globalThis.t.text(mode === "new" ? "risk.action.record" : "risk.action.save"), variant: "primary", icon: "check", type: "submit", loading: state.busy })}</header>
    <h1>${globalThis.t(mode === "new" ? "risk.action.new" : "risk.form.edit")}</h1>
    ${page.form?.restoredAt ? `<p class="rk-muted" role="status">${esc(page.form.note)}</p>` : ""}
    <fieldset class="rk-fields">
    ${renderField({ label: globalThis.t.text("risk.field.title"), required: true, control: renderInput({ name: "title", value: draft.title, attrs: { autocomplete: "off" }, placeholder: globalThis.t.text("risk.form.title-hint") }) })}
    ${renderField({ label: globalThis.t.text("risk.field.statement"), required: true, control: renderTextarea({ name: "statement", value: draft.statement, rows: 3,
      attrs: { "data-fit": true }, placeholder: globalThis.t.text("risk.form.statement-hint") }) })}
    <div class="rk-form__row">${level("impact")}${level("likelihood")}<output>${rating(draft)}</output></div>
    ${renderField({ label: globalThis.t.text("risk.field.treatment"), hint: optional, control: renderTextarea({ name: "treatment", value: draft.treatment, rows: 3,
      attrs: { "data-fit": true }, placeholder: globalThis.t.text("risk.form.treatment-hint") }) })}
    ${renderField({ label: globalThis.t.text("risk.field.owner"), hint: optional, control: renderInput({ name: "owner_name", value: draft.owner_name, attrs: { autocomplete: "off" } }) })}
    </fieldset>
  </form>`;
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
  return Boolean(page.state.filter.keyword || impact || owner_name || linked || linkedSubject);
};

/** The kinds already linked on screen that an installed plugin still opens: no dead kind, no raw kind. */
export const linkedKinds = (page: RiskPage): string[] =>
  [...new Set(page.state.rows.flatMap(risk => risk.links.filter(link => page.host.surfaceFor(link.kind)).map(link => link.kind)))];

/** No risk at all in the project: the page is its empty state alone, with no filter to change. */
const barShown = (page: RiskPage) => Boolean(page.state.rows.length || filtered(page) || page.state.filter.status !== "open" || page.state.anyClosed);

function filters(page: RiskPage): string {
  const { filter, owners } = page.state;
  const any = globalThis.t.text("risk.filter.any");
  const choices = [
    { id: "impact", label: globalThis.t.text("risk.field.impact"), chosen: filter.impact && levelLabel(filter.impact),
      items: item(any, "impact", "", !filter.impact) + RISK_LEVELS.map(value => item(levelLabel(value), "impact", value, value === filter.impact)).join("") },
    { id: "owner", label: globalThis.t.text("risk.field.owner"), chosen: filter.owner_name,
      items: item(any, "owner", "", !filter.owner_name) + owners.map(name => item(name, "owner", name, name === filter.owner_name)).join("") },
    { id: "links", label: globalThis.t.text("risk.filter.linked"),
      chosen: filter.linkedLabel || (filter.linked && globalThis.t.text(filter.linked === "some" ? "risk.filter.some-links" : "risk.filter.no-links")),
      items: item(any, "links", "", !filter.linked && !filter.linkedSubject)
        + item(globalThis.t.text("risk.filter.some-links"), "links", "some", filter.linked === "some")
        + item(globalThis.t.text("risk.filter.no-links"), "links", "none", filter.linked === "none")
        + (linkedKinds(page).length || filter.linkedSubject ? item(globalThis.t.text("risk.filter.choose-linked"), "pop", "linked", Boolean(filter.linkedSubject)) : "") },
  ].filter(choice => choice.id !== "owner" || owners.length || filter.owner_name);
  const count = choices.filter(choice => choice.chosen).length;
  const trigger = (key: string, label: string, chosen: string, options: string) => {
    const id = `rk-filter-${key}`;
    return renderButton({ label: chosen || label, variant: "ghost", icon: "chevron-down", className: chosen ? "rk-applied" : "",
      attrs: { ...menuAttrs(id), title: chosen ? `${label} · ${chosen}` : label } }) + menu(id, options);
  };
  const tools = choices.map(choice => trigger(choice.id, choice.label, choice.chosen, choice.items)).join("");
  const combined = trigger("all", globalThis.t.text("risk.filter.title"), count ? globalThis.t.text("risk.filter.count", { count }) : "",
    choices.map(choice => `<div class="rk-label">${esc(choice.label)}</div>${choice.items}`).join("") + (count ? item(globalThis.t.text("risk.overview.clear"), "clear-filter") : ""));
  const view = (value: OverviewFilter["status"], label: string) => ({ label, active: filter.status === value, attrs: {
    "data-rk-act": "filter-status", "data-rk-value": value, "data-rk-focus": `filter-status:${value}`,
  } });
  return renderDirectoryViews({ label: globalThis.t.text("risk.filter.status"), choices: [
    view("open", globalThis.t.text("risk.filter.open")), view("all", globalThis.t.text("risk.filter.all")), view("closed", globalThis.t.text("risk.filter.closed")),
  ], actions: `<div class="rk-filters">${tools}</div><div class="rk-combined">${combined}</div>` });
}

const overviewRow = (risk: RiskRow) => `<li class="rk-row" role="button" tabindex="0" data-rk-open="${esc(risk.risk_id)}"
  data-risk-row data-risk-id="${esc(risk.risk_id)}"${atRest(risk.status) ? " data-dimmed" : ""}>
  <strong title="${esc(risk.title)}">${esc(risk.title)}</strong>${rating(risk)}${ownerChip(risk.owner_name)}</li>`;

/** The list, arrows and jump menu share the same order, including closed rows only when their section is open. */
function groups(state: RiskPageState) {
  return RISK_STATUSES.map(status => ({ status, rows: state.rows.filter(row => row.status === status) })).filter(group => group.rows.length);
}

function overviewGroups({ state }: RiskPage): string {
  const sections = groups(state).map(({ status, rows }) => {
    const body = `<ul class="rk-list">${rows.map(overviewRow).join("")}</ul>`;
    if (status === "closed" && state.filter.status !== "closed") {
      return renderCollapsible({ summary: globalThis.t.text("risk.overview.closed", { count: rows.length }), className: "rk-closed", open: state.showClosed, body });
    }
    return `<section class="rk-group"><h2 class="rk-h">${statusMark(status)}<small>${rows.length}</small></h2>${body}</section>`;
  }).join("");
  return sections + (state.next ? `<div class="rk-more">${act(globalThis.t.text("risk.overview.more"), "more", { variant: "ghost" })}</div>` : "");
}

function results(page: RiskPage): string {
  const { state } = page;
  if (state.loading) return loading();
  if (state.overviewError) return renderAlert({ tone: "danger", title: globalThis.t.text("risk.overview.failed"), attrs: { "data-rk-failure": "overview" } });
  if (state.rows.length) return overviewGroups(page);
  if (state.anyClosed) return renderEmpty({ icon: "shield", title: globalThis.t.text("risk.overview.none-open"), body: globalThis.t.text("risk.overview.none-open-body"),
    action: act(globalThis.t.text("risk.overview.show-closed"), "filter-status", { value: "closed" }) });
  if (filtered(page) || state.filter.status === "closed") {
    const action = filtered(page) ? act(globalThis.t.text("risk.overview.clear"), "clear-filter")
      : act(globalThis.t.text("risk.overview.show-all"), "filter-status", { value: "all" });
    return renderEmpty({ icon: "filter", title: globalThis.t.text("risk.overview.no-match"), body: globalThis.t.text("risk.overview.no-match-body"), action });
  }
  return renderEmpty({ icon: "shield", title: globalThis.t.text("risk.empty.title"), body: globalThis.t.text("risk.empty.body") });
}

export function renderOverview(page: RiskPage): string {
  const { state } = page;
  const label = globalThis.t.text("risk.overview.search"), show = barShown(page) || Boolean(state.overviewError) || state.searchOpen;
  const search = show ? act(label, "search", { variant: "ghost", icon: "search", iconOnly: true, attrs: { "aria-expanded": String(state.searchOpen) } }) : "";
  const head = renderPageHead({ title: globalThis.t.text("risk.directory.name"), className: "rk-head",
    ...(show ? { search: { label, attrs: { "data-rk-search": true, value: state.filter.keyword } }, views: filters(page) } : {}),
    ...(state.loading || state.overviewError ? {} : { count: String(state.rows.length) + (state.next ? "+" : "") }),
    actions: search + act(globalThis.t.text("risk.action.new"), "new", { variant: "primary", icon: "plus" }),
    more: { id: "rk-page-more", help: true, items: renderMenuItem({ label: globalThis.t.text("common.directory-list.search"), iconName: "search", attrs: { "data-mw-open-directory": true } }) },
  });
  return `<div class="rk-overview"${state.searchOpen || state.filter.keyword ? " data-search" : ""}>${head}${results(page)}${
    state.pop === "linked" ? renderLinkPicker(page, true) : ""}</div>`;
}

// --- Scheduled review & calendar helpers --------------------------------------------------------------------------------------

/** A scheduled review waits for its time, as an enabled task does in Schedule: a still ring (`ready`). Only one at work now turns. */
const REVIEW_MARK: Record<RiskReview["state"], { tone: "progress" | "hold" | "done"; state: "ready" | "running" | "paused" | "done" }> = {
  running: { tone: "progress", state: "running" },
  scheduled: { tone: "progress", state: "ready" }, paused: { tone: "hold", state: "paused" }, done: { tone: "done", state: "done" },
};
/** The presets the schedule popover offers, in days from now; the round runs at nine in the morning, local time. */
const REVIEW_PRESETS = [3, 7, 14] as const;
const reviewUsage = () => `<p class="rk-muted" data-rk-review-usage>${globalThis.t("risk.review.usage")}</p>`;
function reviewPicker(page: RiskPage, review: RiskReview | null): string {
  const pick = page.state.reviewPick ?? reviewPick(review);
  const moving = review && review.state !== "done";
  const presets = renderDirectoryViews({ label: globalThis.t.text("risk.review.when"), choices: [
    ...REVIEW_PRESETS.map(days => ({ label: globalThis.t.text(PRESET_WORD[days]), active: pick.preset === days,
      attrs: { "data-rk-act": "preset", "data-rk-value": days } })),
    { label: globalThis.t.text("risk.review.custom"), active: !pick.preset, attrs: { id: "rk-review-custom", "data-rk-act": "preset" } },
  ] });
  return dialog(globalThis.t.text(moving ? "risk.review.move" : "risk.review.add"), `<form class="rk-review-form" data-rk-form="review" novalidate>
    <div><p class="rk-muted">${globalThis.t("risk.review.explain")}</p>${reviewUsage()}</div>
    <fieldset class="rk-fields"${page.state.busy ? " disabled" : ""}>${presets}${reviewCalendar(pick)}
    <div class="rk-review-time"><label class="rk-label" for="rk-review-time">${globalThis.t("risk.review.when")}</label>
      <input class="mw-input" id="rk-review-time" name="time" inputmode="numeric" autocomplete="off" maxlength="5" value="${esc(pick.time)}" placeholder="09:00"></div>
    ${renderField({ label: globalThis.t.text("risk.review.focus"), hint: globalThis.t.text("risk.form.optional"), control:
      renderTextarea({ name: "focus", rows: 2, value: pick.focus, placeholder: globalThis.t.text("risk.review.focus-hint"), attrs: { id: "rk-review-focus", "data-fit": true } }) })}
    </fieldset>${dialogActions(page, globalThis.t.text("risk.action.cancel"), globalThis.t.text(review?.state === "paused" ? "risk.review.reschedule-paused" : moving ? "risk.review.save" : "risk.review.add"))}
  </form>`);
}

function dialogActions(page: RiskPage, cancel: string, confirm: string): string {
  return `<div class="rk-actions">${act(cancel, "dismiss", { variant: "ghost" })}${
    renderButton({ label: confirm, variant: "primary", type: "submit", loading: page.state.busy, attrs: { value: "custom" } })}</div>`;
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

function reviewControls(review: RiskReview | null, risk: RiskRecord): string {
  const closed = risk.status === "closed";
  if (!review || review.state === "done") {
    return closed ? "" : act(globalThis.t.text(review ? "risk.review.again" : "risk.review.add"), "pop",
      { value: "review", variant: "ghost", icon: "plus", attrs: { "aria-haspopup": "dialog" } });
  }
  const future = review.at !== null && Date.parse(review.at) > Date.now();
  const toggle = review.state === "scheduled" ? item(globalThis.t.text("risk.review.pause"), "review-enabled", "false")
    : review.state === "paused" && future ? item(globalThis.t.text("risk.review.resume"), "review-enabled", "true") : "";
  const change = closed ? "" : item(globalThis.t.text(review.state === "paused" ? "risk.review.reschedule-paused" : "risk.review.reschedule"), "pop", "review") + toggle;
  return renderButton({ label: globalThis.t.text("risk.review.options"), variant: "ghost", icon: "more", iconOnly: true, attrs: menuAttrs("rk-review") })
    + menu("rk-review", change + item(globalThis.t.text("risk.review.cancel"), "review-cancel", "", undefined, true));
}

export function renderReview(page: RiskPage, risk: RiskRecord): string {
  const { review: answer, reviewError } = page.state;
  const review = answer?.state === "ok" ? answer.review : null;
  const tools = answer?.state === "ok" ? reviewControls(review, risk) : "";
  if (page.side && !reviewError && answer?.state === "ok" && !review) {
    return `<div data-rk-section="review" class="rk-schedule">${tools}</div>`;
  }
  const body = reviewError ? renderAlert({ tone: "danger", title: globalThis.t.text("risk.review.read-failed"), attrs: { "data-rk-failure": "review" } })
    : !answer ? loading()
    : answer.state === "unavailable" ? renderAlert({ tone: "info", title: globalThis.t.text("risk.review.unavailable"), body: globalThis.t.text("risk.review.unavailable-body") })
    : !review ? `<p class="rk-muted">${globalThis.t(risk.status === "closed" ? "risk.review.none-closed" : "risk.review.none")}</p>`
    : `<div class="rk-review"><div class="rk-review__line">${
      renderStatusMark({ label: reviewLabel(review.state), plain: true, ...REVIEW_MARK[review.state],
        ...(review.state === "scheduled" && review.at ? { className: "mw-sr-only" } : {}) })}${
      review.state === "scheduled" && review.at ? icon("calendar") : ""}${
      review.at ? `<span class="rk-review-at">${esc(stamp(review.at))}</span>` : ""}</div>${
      review.focus.trim() ? `<p class="rk-muted rk-review-focus">${esc(review.focus)}</p>` : ""}${
      review.state === "paused" && review.at && Date.parse(review.at) > Date.now() && risk.status !== "closed" && page.state.pop !== "review" ? reviewUsage() : ""}${
      reviewOutcome(review)}</div>`;
  return section("review", heading(globalThis.t.text("risk.review.title")), body, tools);
}

// --- One risk -----------------------------------------------------------------------------------------------------------------

function toolbar(state: RiskPageState, risk?: RiskRecord): string {
  const rows = groups(state).filter(group => group.status !== "closed" || state.filter.status === "closed" || state.showClosed).flatMap(group => group.rows);
  const index = rows.findIndex(row => row.risk_id === state.recordId);
  const back = globalThis.t.text("risk.record.back");
  const step = (by: number, label: string) => act(label, "jump", { value: rows[index + by]?.risk_id ?? "", variant: "ghost", icon: by < 0 ? "chevron-up" : "chevron-down",
    iconOnly: true, disabled: !rows[index + by], attrs: { title: label } });
  const picker = !risk || index < 0 || rows.length < 2 ? "" : `<span class="rk-divider"></span>${step(-1, globalThis.t.text("risk.record.previous"))}${
    renderButton({ label: `${index + 1} / ${rows.length}${state.next ? "+" : ""}`, variant: "ghost", attrs: menuAttrs("rk-jump") })
  }${menu("rk-jump", rows.map(row => item(row.title, "jump", row.risk_id, row.risk_id === state.recordId)).join(""))}${step(1, globalThis.t.text("risk.record.next"))}`;
  const tools = !risk ? "" : risk.status === "closed"
    ? act(globalThis.t.text("risk.action.reopen"), "set-status", { value: "open", variant: "primary" })
    : act(globalThis.t.text("risk.action.edit"), "edit", { variant: "ghost", icon: "edit", attrs: { "aria-label": globalThis.t.text("risk.form.edit") } })
      + act(globalThis.t.text(state.noteDraft ? "risk.action.continue" : "risk.action.progress"), "pop", { value: "note", icon: "plus", variant: "primary", attrs: { "aria-haspopup": "dialog" } });
  return `<header class="rk-bar"><nav>${act(back, "back", { variant: "ghost", icon: "chevron-left", attrs: { "aria-label": back } })}${picker}</nav>
    <div class="rk-tools">${tools}</div></header>`;
}

function statusControl(risk: RiskRecord): string {
  if (risk.status === "closed") return statusMark(risk.status);
  const options = RISK_STATUSES.map(status => item(status === "closed" ? globalThis.t.text("risk.status.close-hint") : statusLabel(status),
    "set-status", status, risk.status === status));
  return `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm rk-status-btn" data-slot="button"${renderAttrs(menuAttrs("rk-status"))}>${
    statusMark(risk.status)}${icon("chevron-down")}</button>${menu("rk-status", options.join(""))}`;
}

function eventText(event: RiskEvent): string {
  if (event.kind === "status" && event.detail.status) return globalThis.t.text("risk.event.status", { from: statusLabel(event.detail.previous_status ?? "open"), to: statusLabel(event.detail.status) });
  if (event.kind === "updated") return globalThis.t.text("risk.event.updated", { fields: listArg((event.detail.fields ?? []).map(field => globalThis.t.text(FIELD_WORD[field]))) });
  return globalThis.t.text(EVENT_WORD[event.kind]);
}

function noteForm(page: RiskPage, risk: RiskRecord): string {
  if (risk.status === "closed") return "";
  const label = globalThis.t.text("risk.record.activity");
  const control = renderTextarea({ name: "note", value: page.state.noteDraft, rows: page.side ? 1 : 4, placeholder: globalThis.t.text("risk.record.note"),
    attrs: { "data-fit": true, "aria-label": label } });
  const kept = page.note?.restoredAt ? `<p class="rk-muted" role="status">${esc(page.note.note)}</p>` : "";
  if (page.side) return `<form class="rk-note" data-rk-form="note">${control}${
    renderButton({ label: globalThis.t.text("risk.action.add"), type: "submit", variant: "secondary", icon: "send", iconOnly: true, loading: page.state.busy })}</form>${kept}`;
  // Draft recovery needs the field before the person opens the dialog.
  if (page.state.pop !== "note") return `<form data-rk-form="note" hidden>${control}</form>`;
  return dialog(globalThis.t.text("risk.action.progress"), `<form data-rk-form="note"><p class="rk-muted">${esc(risk.title)}</p>
    ${renderField({ label, control })}${kept}${dialogActions(page, globalThis.t.text("risk.action.later"), globalThis.t.text("risk.action.add"))}</form>`);
}

export function activitySection({ state }: RiskPage, events: readonly RiskEvent[]): string {
  const progress = events.filter(event => event.kind === "note"), changes = events.filter(event => event.kind !== "note");
  const tabs = renderDirectoryViews({ label: globalThis.t.text("risk.record.log"), choices: [
    { label: globalThis.t.text("risk.record.activity"), count: progress.length, active: state.log === "progress",
      attrs: { "data-rk-act": "log", "data-rk-value": "progress", "data-rk-focus": "progress" } },
    { label: globalThis.t.text("risk.record.changes"), count: changes.length, active: state.log === "changes",
      attrs: { "data-rk-act": "log", "data-rk-value": "changes", "data-rk-focus": "changes" } },
  ] });
  const list = (state.log === "progress" ? progress : changes).map(event => {
    const text = event.kind === "note" ? event.detail.text : "";
    const quote = event.kind === "status" && event.detail.text ? `<span class="rk-quote">${esc(event.detail.text)}</span>` : "";
    return `<li><time datetime="${esc(event.at)}" title="${esc(when(event.at))}">${esc(stamp(event.at))}</time><span>${esc(text || eventText(event))}${quote}</span></li>`;
  }).join("");
  return section("log", tabs, list ? `<ul class="rk-log">${list}</ul>`
    : `<p class="rk-muted">${globalThis.t(state.log === "progress" ? "risk.record.no-progress" : "risk.record.no-changes")}</p>`);
}

function linkSection(page: RiskPage, risk: RiskRecord): string {
  const links = page.state.record!.links, writable = risk.status !== "closed";
  // The shell draws each object as its owner presents it (or says it is gone or out of reach); the page keeps only kind and id.
  const rows = links.map(link => `<li class="rk-link"><span class="rk-link__slot" data-rk-link-slot data-kind="${esc(link.subject.kind)}" data-id="${esc(link.subject.id)}"></span>${
    writable ? renderButton({ label: globalThis.t.text("risk.action.unlink"), variant: "ghost", size: "sm", icon: "x", iconOnly: true,
      attrs: { "data-rk-act": "unlink", "data-rk-value": `${link.subject.kind}\n${link.subject.id}` } }) : ""}</li>`).join("");
  const add = writable ? act(globalThis.t.text("risk.action.link"), "pop", { value: "link", variant: "ghost", icon: "plus", attrs: { "aria-haspopup": "dialog" } }) : "";
  if (page.side && !links.length) return add;
  return section("links", heading(globalThis.t.text("risk.record.links"), links.length),
    rows ? `<ul class="rk-links">${rows}</ul>` : `<p class="rk-muted">${globalThis.t("risk.record.standalone")}</p>`, add);
}

function details(page: RiskPage, risk: RiskRecord, events: RiskEvent[]): string {
  const closed = risk.status === "closed";
  const owner = closed ? ownerChip(risk.owner_name) : act(risk.owner_name || globalThis.t.text("risk.side.assign"), "edit", { variant: "ghost", icon: "user", value: "owner_name" });
  const levels = rating(risk, true);
  const score = closed ? levels : `<button type="button" data-rk-act="edit" data-rk-value="impact" title="${esc(globalThis.t.text("risk.record.severity"))}">${levels}</button>`;
  const facts = `<section class="rk-facts" aria-label="${esc(globalThis.t.text("risk.record.facts"))}">
    <div><span>${globalThis.t("risk.field.status")}</span>${statusControl(risk)}</div>
    <div><span>${globalThis.t("risk.field.owner")}</span>${owner}</div>${score}</section>`;
  const plan = risk.treatment.trim() ? `<h2>${globalThis.t("risk.field.treatment")}</h2>${prose(risk.treatment)}`
    : closed ? "" : act(globalThis.t.text("risk.side.plan"), "edit", { variant: "ghost", icon: "plus", value: "treatment" });
  const date = closed && risk.closed_at ? globalThis.t("risk.record.closed-body", { when: when(risk.closed_at) })
    : globalThis.t("risk.record.updated", { when: stamp(risk.updated_at) });
  return toolbar(page.state, risk) + `<article class="rk-two">
    <div class="rk-summary"><header><h1>${esc(risk.title)}</h1><p${closed ? " data-closed" : ""}>${date}</p></header>
      <div class="rk-story">${prose(risk.statement)}${plan}</div></div>
    <div class="rk-follow">${facts}${renderReview(page, risk)}</div>
    <div class="rk-related">${activitySection(page, events)}${linkSection(page, risk)}</div></article>${noteForm(page, risk)}`;
}

function compact(page: RiskPage, risk: RiskRecord, events: RiskEvent[]): string {
  const writable = risk.status !== "closed";
  const action = writable ? act(globalThis.t.text("risk.action.edit"), "edit", { variant: "ghost", icon: "edit", iconOnly: true })
    : act(globalThis.t.text("risk.action.reopen"), "set-status", { value: "open", variant: "primary" });
  const expand = act(globalThis.t.text("risk.action.expand"), "expand", { variant: "ghost", icon: "maximize", iconOnly: true });
  const owner = writable ? act(risk.owner_name || globalThis.t.text("risk.side.assign"), "edit", { variant: "ghost", icon: "user", value: "owner_name" }) : ownerChip(risk.owner_name);
  const treatment = risk.treatment.trim() ? section("plan", heading(globalThis.t.text("risk.field.treatment")), prose(risk.treatment))
    : writable ? act(globalThis.t.text("risk.side.plan"), "edit", { variant: "ghost", icon: "list", value: "treatment" }) : "";
  const levels = globalThis.t.text("risk.grid.label", { impact: levelLabel(risk.impact), likelihood: levelLabel(risk.likelihood) });
  return renderFrame({ title: risk.title, action: action + expand, panel: `<div class="rk-compact">${prose(risk.statement)}
    <div class="rk-chead">${statusControl(risk)}${writable ? act(levels, "edit", { variant: "ghost", value: "impact" }) : esc(levels)}</div>
    <div class="rk-shortcuts">${owner}${renderReview(page, risk)}${treatment}${linkSection(page, risk)}</div>
    ${activitySection(page, events)}</div>`, footer: noteForm(page, risk), className: "rk-frame rk-frame--side" });
}

export function renderRecord(page: RiskPage): string {
  const { state, side } = page;
  const failure = state.recordError ? renderAlert({ tone: "danger", title: globalThis.t.text(state.record ? "risk.record.refresh-failed" : "risk.record.failed"),
    attrs: { "data-rk-failure": "record" } }) : "";
  if (!state.record) return (side ? "" : toolbar(state)) + (failure || loading());
  if (state.editing) return failure + renderDraftForm(page, "edit");
  const { risk, events } = state.record;
  const modal = state.pop === "link" ? renderLinkPicker(page, false) :
    state.pop === "review" ? reviewPicker(page, state.review?.state === "ok" ? state.review.review : null) : "";
  return failure + (side ? compact : details)(page, risk, events) + modal;
}
