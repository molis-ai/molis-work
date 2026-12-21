import { createFailureToast, motionCurve, motionDuration, pluginRequest, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AutosaveController } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { dateArg, escapeHtml as esc, icon, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiPageView, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkflowInstance, WorkflowLink, WorkflowLinkKind, WorkflowPayload, WorkflowPayloadField, WorkflowStation, WorkflowStationInfo, WorkflowStepSummary } from "../model.js";
import { DEFAULT_BODY_TOKEN, usesBriefPreset } from "../template-fields.js";

export type { WorkflowPayload, WorkflowStartItem };
export { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";

/** What the workbench hands the Workflows client: the shared host fields it uses, and the shell's view for an embedded step. */
export interface WorkflowsHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "route" | "pluginRoute" | "pluginId" | "readRefusal" | "returns" | "scope" | "onRefresh" | "showToast"> {
  readonly view: Pick<UiPageView<HTMLElement>, "embed">;
}

/** One request to the Workflows routes; `path` follows `/workflows`. Without a `body` it reads; with one it writes. */
export type WorkflowsRequest = <T>(path: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;
export type ActionRef = { readonly capability_id: string; readonly provider_id: string };

/** A station as a described chain carries it: `availability` says whether its plugin can still be read and handed to. */
export interface Station extends WorkflowStation {
  readonly availability?: { readonly available: boolean; readonly reason?: string };
}
/** The chain as the editor changes it: both lists are replaced as a whole, never edited in place. */
export interface Chain { stations: Station[]; links: WorkflowLink[] }
export interface Flow extends Chain { readonly workflow_id: string; title: string; revision: number }
interface FlowSummary extends Flow { readonly instance_count: number; readonly active_count: number }

/** A run, with the stations of its starting chain described. */
export type Run = Omit<WorkflowInstance, "chain"> & { readonly chain: { readonly stations: readonly Station[]; readonly links: readonly WorkflowLink[] } };
/** A run in a workflow's list of runs: progress only, without what each action step received and returned. */
export type RunSummary = Omit<Run, "steps"> & { readonly steps: readonly WorkflowStepSummary[] };
export type StationInfo = WorkflowStationInfo;

export interface JudgmentChoice {
  readonly ref: ActionRef;
  readonly title: string;
  readonly choices: readonly string[];
  readonly available: boolean;
  readonly reason?: string;
}
interface ActionField { readonly name: string; readonly type: string; readonly required: boolean; readonly title?: string; readonly enum?: readonly (string | number | boolean)[] }
export interface ActionChoice {
  readonly ref: ActionRef;
  readonly title: string;
  readonly description?: string;
  readonly group: string;
  readonly fields: readonly ActionField[];
  readonly available: boolean;
  readonly reason?: string;
}

/** Where one input of an action step comes from while the person is still editing: a fixed value may be empty or unset. */
type MapSource = { readonly from: PayloadFieldName } | { readonly value: string | number | boolean | undefined };
export type PayloadFieldName = WorkflowPayloadField;
export interface StepDraft { ref: ActionRef | null; title: string; group?: string; mapping: Record<string, MapSource> }
interface Returning { readonly workflow: string; readonly instance: string; readonly step: number; readonly title: string }
interface ManualHandoff { readonly index: number; readonly mode: "manual"; readonly input: WorkflowPayload; draft: { title: string; body: string } }
interface Busy { readonly index: number; readonly kind: "preview" | "handoff" }

/** What the person is looking at: the list, one workflow, one run, and what is open over them. */
export interface Ui {
  workflows: FlowSummary[];
  /** Where the next page of the list starts; null once every workflow is shown. */
  listCursor: string | null;
  stations: StationInfo[];
  ai: boolean;
  loaded: boolean;
  judgments: JudgmentChoice[] | null;
  actionSteps: ActionChoice[] | null;
  stepDraft: StepDraft | null;
  stepQuery: string;
  stepIndex: number | null;
  workflow: Flow | null;
  /** The open workflow's runs shown so far, where the next page starts, and how many it has in all. */
  instances: RunSummary[];
  runsCursor: string | null;
  runsTotal: number;
  instance: Run | null;
  instanceWorkflowTitle: string;
  step: number;
  handoff: ManualHandoff | null;
  busy: Busy | null;
  openLink: number | null;
  openGap: number | null;
  returnTo: Returning | null;
}

export interface Ready { readonly ready: boolean; readonly reason: string; readonly raw?: boolean; readonly needsModel?: boolean }
/** A change to the open workflow: its chain and/or its title; the rest says how the change reads to the person. */
export interface Patch { chain?: Chain; title?: string; undoable?: boolean; announce?: string }
/** What the open workflow has not saved yet. `pending` counts writes in flight. */
export interface Edit { flow: Flow; patch: { chain?: Chain; title?: string }; pending: number; error: unknown }
export interface PendingEdit { flow: Flow; patch: Patch; timer: ReturnType<typeof setTimeout> }
export interface Undo { id: string; chain?: Chain; title?: string }

export interface ListAnswer { items: FlowSummary[]; next_cursor: string | null; stations: StationInfo[]; ai_available: boolean }
export interface FlowAnswer { workflow: Flow; ai_available: boolean }
export interface RunsAnswer { items: RunSummary[]; next_cursor: string | null; total: number }
export interface RunAnswer { instance: Run; workflow_title: string; ai_available: boolean }
export interface InstanceAnswer { instance: Run }
export interface SaveAnswer { workflow: Flow; previous?: Flow }
export interface PicksAnswer extends Page<WorkflowStartItem> { can_start_blank: boolean }
export interface PreviewAnswer { input: WorkflowPayload }

/** What the notices since the last read asked for: everything, or only what concerns the named workflows (and their runs). */
export interface RefreshWant { readonly signal: AbortSignal; readonly whole: boolean; readonly workflows: ReadonlySet<string> }
type Dragging = { readonly plugin: string } | { readonly from: number };

/**
 * One Workflows page: its host, the mounted elements and what it remembers between events. Every part of the client
 * (src/browser/*) takes this one object; nothing else holds page state.
 */
export interface WorkflowsPage {
  readonly host: WorkflowsHost;
  readonly api: WorkflowsRequest;
  readonly root: HTMLElement;
  readonly listEl: HTMLElement;
  readonly space: HTMLElement;
  readonly view: HTMLElement;
  readonly pop: HTMLElement;
  readonly dlg: HTMLDialogElement;
  readonly formEl: HTMLFormElement;
  readonly failure: ReturnType<typeof createFailureToast>;
  readonly ui: Ui;
  /** What each open workflow has not saved yet, and the changes waiting out their delay. */
  readonly edits: Map<string, Edit>;
  readonly pendingEdits: Map<string, PendingEdit>;
  readonly undos: Undo[];
  /** Counts navigations: an answer that arrives for an older one is dropped. */
  navId: number;
  /** The station to focus once the chain is drawn again. */
  focusNext: string | null;
  /** Saves run one after the other. */
  queue: Promise<void>;
  /** The open editor's save line: the platform's five states (`window.molisAutosave`), for the workflow it was drawn for. */
  autosave: { readonly id: string; readonly controller: AutosaveController } | null;
  /** Where the open popover hangs; null while it is closed. */
  popAt: (() => Element | null) | null;
  dialogId: number;
  submitForm: (() => Promise<void>) | null;
  lastRun: { id: string | null; steps: string[] | null; links: string[] | null };
  started: boolean;
  listReady: Promise<void> | null;
  /** The workflow the shell asked for (null for none), and whether it asked quietly. */
  pickedItem: string | null | undefined;
  pickedQuiet: boolean;
  dragging: Dragging | null;
  dropGap: number | null;
  dragFrom: HTMLElement | null;
  /** A change the page was told of while the person was in the middle of something; read once that settles. */
  refreshWant: RefreshWant | null;
}

const uiText = globalThis.t;

/** Requests to Workflows' routes in the current project (`path` follows `/workflows`). */
function workflowsRequest(host: WorkflowsHost): WorkflowsRequest {
  const request = pluginRequest(host, { readRefusal: true, fallback: () => uiText.text("workflows.error.request") });
  return (path, body, signal) => request(body === undefined ? "GET" : "POST", "/workflows" + path, body, signal);
}

/** Follow the owner's cursor until the last page or until `enough` says the caller has what it needs. */
export async function readPages<P extends Page<unknown>>(path: string, get: (path: string) => Promise<P>, options: {
  signal?: AbortSignal; cursor?: string | null; enough?: (items: readonly P["items"][number][]) => boolean;
} = {}): Promise<Omit<P, "items"> & { items: P["items"][number][] }> {
  const items: P["items"][number][] = [];
  let cursor = options.cursor ?? null, page: P;
  do {
    options.signal?.throwIfAborted();
    page = await get(cursor === null ? path : path + (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor));
    options.signal?.throwIfAborted();
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null && !options.enough?.(items));
  return { ...page, items };
}

export function createPage(host: WorkflowsHost, root: HTMLElement): WorkflowsPage {
  return {
    host, api: workflowsRequest(host), root,
    listEl: required(root, "[data-wf-list]"),
    space: required(root, "[data-wf-workspace]"),
    view: required(root, "[data-wf-view]"),
    pop: required(root, "[data-wf-pop]"),
    dlg: required<HTMLDialogElement>(root, "[data-wf-dialog]"),
    formEl: required<HTMLFormElement>(root, "[data-wf-dialog-form]"),
    failure: createFailureToast(root, host.scope),
    ui: {
      workflows: [], listCursor: null, stations: [], ai: false, loaded: false, judgments: null, actionSteps: null, stepDraft: null, stepQuery: "", stepIndex: null,
      workflow: null, instances: [], runsCursor: null, runsTotal: 0, instance: null, instanceWorkflowTitle: "", step: 0, handoff: null, busy: null, openLink: null, openGap: null, returnTo: null,
    },
    edits: new Map(), pendingEdits: new Map(), undos: [],
    navId: 0, focusNext: null, queue: Promise.resolve(), autosave: null, popAt: null, dialogId: 0, submitForm: null,
    lastRun: { id: null, steps: null, links: null }, started: false, listReady: null, pickedItem: undefined, pickedQuiet: false,
    dragging: null, dropGap: null, dragFrom: null, refreshWant: null,
  };
}

export function mountWorkflowsWorkbench(root: HTMLElement): void {
  root.dataset.wfMode = "list";
  const t = uiText;
  mountPluginStage(root, {
    label: uiText.text("workflows.page.title"),
    dataset: "workflows",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree wf-list" data-wf-list-pane>
      <header class="plugin-stage-chrome">
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-wf-action="new">${icon("plus")}<span>${t("workflows.ui.new-flow")}</span></button>
      </header>
      <p class="mw-alert mw-alert--info wf-gone" role="status" data-wf-gone hidden></p>
      <div data-wf-list aria-live="polite"><p class="wf-muted mw-loading">${t("workflows.ui.loading")}</p></div>
    </div>
    <div class="plugin-stage-workspace wf-workspace" data-wf-workspace hidden>
      <div class="wf-view" data-wf-view></div>
    </div>
    <div class="wf-pop" data-wf-pop popover="auto" role="dialog" aria-modal="false" aria-label="${t("workflows.ui.edit")}"></div>
    <dialog class="mw-dialog mw-dialog--form wf-dialog" data-wf-dialog aria-labelledby="wf-dialog-title">
      <form method="dialog" class="mw-form" data-wf-dialog-form>
        <header class="mw-form__header"><h2 id="wf-dialog-title" data-wf-dialog-title></h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-wf-action="dialog-close" aria-label="${t("workflows.ui.close")}">${icon("x")}</button></header>
        <div class="mw-form__body" data-wf-dialog-body></div>
        <p class="wf-error" role="alert" data-wf-dialog-error hidden></p>
        <footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-wf-action="dialog-close">${t("workflows.ui.cancel")}</button><button class="mw-btn mw-btn--primary" type="submit" data-wf-dialog-submit></button></footer>
      </form>
    </dialog>`,
  });
}

/** Draws `html` into `el`. */
export function fill(el: Element, html: string): void {
  el.innerHTML = html;
}

export const ico = (name: string) => `<svg aria-hidden="true"><use href="#icon-${esc(name)}"></use></svg>`;

export const kindName = (kind: WorkflowLinkKind) =>
  kind === "judgment"
    ? uiText.text("workflows.kind.judgment")
    : kind === "function"
      ? uiText.text("workflows.kind.function")
      : kind === "manual"
        ? uiText.text("workflows.kind.manual")
        : uiText.text("workflows.kind.ai");
export const kindHelp = (kind: WorkflowLinkKind) =>
  kind === "judgment" ? uiText.text("workflows.kind.judgment-help") : kind === "function" ? uiText.text("workflows.kind.function-help") : kind === "manual" ? uiText.text("workflows.kind.manual-help") : uiText.text("workflows.kind.ai-help");

export const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "") ? "⌘" : "Ctrl";
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
export const when = (iso: string | null | undefined) => {
  if (!iso) return "";
  const date = new Date(iso);
  return uiText.text("common.generated.formatted", { value: dateArg(iso, date.toDateString() === new Date().toDateString() ? "time" : "month-day") });
};

export const required = requiredQuery(selector => `Workflows page: ${selector} is missing`);
/** A copy that shares nothing with the original (the page edits plain data only). */
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Motion: nothing moves for a person who asked for less of it. */
export const calm = () => Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
type Clock = () => number;
export const motion = (node: Element | null | undefined, frames: Keyframe[], { duration, delay, ...options }: Omit<KeyframeAnimationOptions, "duration" | "delay"> & { duration: Clock; delay?: Clock }) =>
  (!node || !node.animate || calm()) ? null : node.animate(frames, { easing: motionCurve(), ...options, duration: duration(), ...(delay ? { delay: delay() } : {}) });
export const arrive = (node: HTMLElement | null) => {
  if (!node || calm()) return;
  node.classList.remove("is-arriving"); void node.offsetWidth; node.classList.add("is-arriving");
  node.addEventListener("animationend", () => node.classList.remove("is-arriving"), { once: true });
};
export const HOVER = () => motionDuration("--dur-hover", 130);
export const MOVE = () => motionDuration("--dur-move", 250);
export const STAGGER = () => motionDuration("--dur-stagger", 60);
export const settleMotion = (node: Element | null | undefined) => motion(node, [{ opacity: 0, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: HOVER });

/** The element an event came from (a node of this document), or null for a document, window or text node. */
export const targetOf = (event: Event): Element | null => {
  const target = event.target as Partial<Element> | null;
  return target && typeof target.closest === "function" ? event.target as Element : null;
};

/** A line on the workbench's own toast queue (UXP-02). `undo` puts 撤销 on it. */
export function toast(page: WorkflowsPage, message: string, undo?: () => void) {
  page.host.showToast(message, undo ? { undo } : undefined);
}

/** The chain rules the page edits with. New links default to direct pass-through (PF-A13) so no template syntax is needed. */
export const handLink = (): WorkflowLink => ({ kind: "function", title_template: "", body_template: DEFAULT_BODY_TOKEN, instructions: "" });
export const ruleKey = (ref: ActionRef | null | undefined) => ref ? `${ref.capability_id}@${ref.provider_id}` : "";

export function insertStn(chain: Chain, gap: number, plugin: string, id?: string): Chain {
  const stations = [...chain.stations], links = [...chain.links];
  const at = Math.max(0, Math.min(gap, stations.length));
  stations.splice(at, 0, { station_id: id || uid(), plugin });
  if (stations.length === 1) return { stations, links: [] };
  if (at === 0) links.unshift(handLink()); else if (at === stations.length - 1) links.push(handLink()); else links.splice(at, 0, handLink());
  return { stations, links };
}

export function removeStn(chain: Chain, index: number): Chain {
  const last = chain.stations.length - 1;
  const stations = chain.stations.filter((_, at) => at !== index), links = [...chain.links];
  if (links.length) links.splice(index === 0 ? 0 : index === last ? last - 1 : index, 1);
  return { stations, links };
}

export function moveStation(chain: Chain, from: number, gap: number): Chain {
  if (gap === from || gap === from + 1) return chain;
  const station = chain.stations[from]!;
  const removed = removeStn(chain, from);
  const at = gap > from ? gap - 1 : gap;
  const inserted = insertStn(removed, at, station.plugin);
  inserted.stations[at] = station;
  return inserted;
}

export const stateKey = (page: WorkflowsPage) => "molis-workflows:" + page.host.route("/");

/** A plugin as the chain editor knows it; `action` is the step that runs one action. */
export const stnMeta = (page: WorkflowsPage, plugin: string): StationInfo => plugin === "action"
  ? { plugin, label: uiText.text("workflows.station.action"), icon: "zap", supported: true, can_start_blank: false }
  : page.ui.stations.find((info) => info.plugin === plugin || info.plugin_uuid === plugin || info.provider?.plugin_id === plugin)
    || { plugin, label: plugin, icon: "grid", supported: false, can_start_blank: false };

export const label = (page: WorkflowsPage, value: Station | string) => typeof value === "string"
  ? stnMeta(page, value).label
  : value.action ? value.action.title : stnMeta(page, value.plugin).label;

/** Whether a link can carry content now, and if not, why: one of our words, or the raw reason the Host gave. */
export function readyState(page: WorkflowsPage, link: WorkflowLink): Ready {
  const { ui } = page;
  const chain = [ui.instance?.chain, ui.workflow].find((candidate) => candidate?.links.includes(link));
  const index = chain ? chain.links.indexOf(link) : -1;
  if (chain && index >= 0) {
    const absent = chain.stations.slice(index, index + 2).find((station) => station.availability?.available === false);
    if (absent) return { ready: false, reason: absent.availability?.reason ?? "", raw: true };
    // Preparation is already recorded; resuming sends that output without running its model or rule again.
    if (chain === ui.instance?.chain && ui.instance.steps[index]?.pending) return { ready: true, reason: "" };
  }
  if (link.kind === "manual") return { ready: true, reason: "" };
  if (link.kind === "judgment") {
    if (!link.judgment) return { ready: false, reason: uiText.text("workflows.ready.no-judgment") };
    const known = (ui.judgments || []).find((row) => ruleKey(row.ref) === ruleKey(link.judgment));
    if (ui.judgments && !known) return { ready: false, reason: uiText.text("workflows.ready.rule-gone") };
    if (known && !known.available) return known.reason
      ? { ready: false, reason: known.reason, raw: true } : { ready: false, reason: uiText.text("workflows.ready.rule-unavailable") };
    return (link.pass || []).length ? { ready: true, reason: "" } : { ready: false, reason: uiText.text("workflows.ready.no-pass") };
  }
  if (link.kind === "function") return link.body_template.trim() ? { ready: true, reason: "" } : { ready: false, reason: uiText.text("workflows.ready.no-template") };
  if (!usesBriefPreset(link) && !link.instructions.trim()) return { ready: false, reason: uiText.text("workflows.ready.no-instructions") };
  if (!ui.ai) return { ready: false, reason: uiText.text("workflows.ready.no-model"), needsModel: true };
  return { ready: true, reason: "" };
}

/** The Choice rules a link can use, read once and again on demand. */
export async function loadRules(page: WorkflowsPage, force?: boolean): Promise<JudgmentChoice[]> {
  const { ui } = page;
  if (ui.judgments && !force) return ui.judgments;
  try { ui.judgments = (await readPages("/judgments", path => page.api<Page<JudgmentChoice>>(path))).items; } catch (error) { ui.judgments = []; page.failure(error); }
  return ui.judgments;
}
