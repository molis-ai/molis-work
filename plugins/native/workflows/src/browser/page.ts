import { afterPress, collectPages, createFailureToast, pluginRequest, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { mountPluginStage, renderButton, renderPageHead, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page as Paged } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RunView } from "../actions.js";
import type { StepGaps } from "../uses.js";
import type { AutoLook, AutoView } from "../auto-actions.js";
import type { Ability, JudgeRule, ObjectSource, StepRoles } from "../catalog.js";
import type { RunItem, Workflow } from "../run.js";
import type { JudgeStep, WorkflowStart, WorkflowStep } from "../shape.js";
import type { RunSummary, WorkflowSummary } from "../store.js";

export interface WorkflowsHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "bindDirectoryPage" | "root" | "route" | "pluginRoute" | "pluginId" | "readRefusal" | "scope" | "onRefresh" | "showToast" | "openItem" | "openBeside" | "recordSelected" | "sendCard" | "grantCard" | "returns" | "reviews" | "invokeAction" | "actionAvailability"> {}

/** One object a person can pick, with whose it is and what its owner calls that kind. */
export interface PickedObject { readonly owner: string; readonly group: string; readonly kind: string; readonly id: string; readonly title: string }


/** What an open menu is about: adding a step after another, or one word of a step's sentence. */
export type Menu =
  | { readonly kind: "add"; readonly after: string | null; /** Inside a step: one of its paths, or the step done for each thing. */ readonly inside?: string }
  | { readonly kind: "answers"; readonly step: string; readonly path: string }
  | { readonly kind: "value"; readonly step: string; readonly field: string }
  /** What starts it, and which object it starts for. */
  | { readonly kind: "start" | "thing" }
  | { readonly kind: "swap" | "how" | "pass" | "otherwise" | "only" | "more" | "step" | "who" | "doing" | "out"; readonly step: string };

/** Before it is turned on: what is there already (null while it is counted), and what the person says to do with it. */
export interface Asking { readonly look: AutoLook | null; readonly old: "do" | "skip"; readonly left: "do" | "skip" }

export interface Ui {
  list: readonly WorkflowSummary[];
  listCursor: string | null;
  loaded: boolean;
  flow: Workflow | null;
  gaps: StepGaps;
  /** Whether it starts by itself on this computer, and what there is to say about that. */
  auto: AutoView | null;
  asking: Asking | null;
  /** The editor of the time it starts at is open. */
  timing: boolean;
  ai: boolean;
  /** The run shown under the steps: the one under way, or the one just over. */
  run: RunView | null;
  /** An earlier run the page was turned to; the workflow itself is one press away. */
  past: boolean;
  runs: readonly RunSummary[];
  runsCursor: string | null;
  abilities: readonly Ability[] | null;
  sources: readonly ObjectSource[];
  objects: PickedObject[] | null;
  /** The sources that hold more than was read so far, each with where it goes on; they are read when the person looks for something by name. */
  rest: { readonly source: ObjectSource; readonly cursor: string | null; readonly failed?: true }[];
  /** More is being read just now. */
  seeking: boolean;
  rules: readonly JudgeRule[] | null;
  /** Whom an AI step can be given to; none until they are read, or where the person may not read them. */
  roles: StepRoles | null;
  menu: Menu | null;
  query: string;
  /** A plugin, an object or the list of other providers, and the search that led here. */
  within: {
    readonly owner: string; readonly group: string; readonly object?: PickedObject; readonly more?: true;
    readonly back?: Pick<Ui, "within" | "query">;
  } | null;
  /** The steps before the last change, for one press back. */
  undo: readonly WorkflowStep[] | null;
  /** Start was pressed on something unfinished: every step now says what it lacks. */
  asked: boolean;
  folds: Record<string, boolean>;
  /** The thing of a run that is opened, and what was read of it. */
  opened: { readonly run: string; readonly step: string; readonly item: string; /** It waited for the person when it was opened: once dealt with, the next one opens. */ readonly asked?: true; readonly whole?: RunItem } | null;
  /** The request is on its way. Only the returned run can say it has stopped. */
  stopping?: string;
  busy: boolean;
  starting?: boolean;
}

/** What the person changed of a workflow, as a save takes it; `start: null` takes the start away. */
export interface Patch { readonly title?: string; readonly steps?: readonly WorkflowStep[]; readonly start?: WorkflowStart | null }
/** What was changed here and is not stored yet. `error`: why the last save did not go through; `again`: it is on its way once more. */
export interface Held {
  readonly patch: Patch;
  readonly error?: unknown;
  readonly again?: boolean;
  /** The patch itself was stored; only reading back `gaps` and `auto` has not succeeded yet. */
  readonly read?: true;
}

export interface WorkflowsPage {
  readonly host: WorkflowsHost;
  readonly root: HTMLElement;
  readonly listEl: HTMLElement;
  /** Where the platform puts its card for work that waits for the person's yes; the list and an open workflow share it. */
  readonly yes: HTMLElement;
  readonly space: HTMLElement;
  readonly view: HTMLElement;
  readonly pop: HTMLElement;
  readonly api: <T>(path: string, body?: Record<string, unknown>) => Promise<T>;
  readonly failure: (error: unknown) => void;
  readonly ui: Ui;
  /** Runs what draws the list or the open workflow, or needs what was just drawn there, once no press is on them: what is drawn again or moves under a press takes the click with it. */
  readonly settled: (draw: () => void) => void;
  drawRows?: () => void;
  drawOpen?: () => void;
  /** Raised with every place the person goes to: an answer for an earlier one is dropped. */
  nav: number;
  /** The step last seen to need the person, so that it is brought into view once. */
  asks: string | null;
  /** The place the platform's send card stands over. */
  sending?: HTMLElement;
  /** The person opened a thing themselves, and its send, if it has one, is still to be put before the others. */
  picked?: boolean;
  /** The place the platform's card for turning it on stands over. */
  granting?: HTMLElement;
  /** The repeat editor, for as long as its place is there. */
  timing?: { readonly box: HTMLElement; readonly life: AbortController; readonly editor: Pick<RecurrenceEditor, "value" | "usable"> };
  /** Saves go out one after another, so the last thing typed is the last thing kept. */
  saving: Promise<unknown>;
  /** By workflow, until it is stored. It stands over whatever is read meanwhile, and goes out whole with the next save: sending the same words twice changes nothing. */
  readonly held: Map<string, Held>;
  /** Raised when discarded edits are given up, so stale in-flight saves cannot resurrect them. */
  readonly saveGen: Map<string, number>;
  readonly reviews: Map<string, { run: string; text: string }>;
  reading?: string;
  typed: { timer: ReturnType<typeof setTimeout>; run: () => void } | null;
}

export const required = requiredQuery(selector => `Workflows page: ${selector} is missing`);

export function createPage(host: WorkflowsHost, root: HTMLElement): WorkflowsPage {
  const request = pluginRequest(host, { readRefusal: true, fallback: () => t.text("workflows.error.request") });
  const listEl = required(root, "[data-wf-list]"), view = required(root, "[data-wf-view]");
  return { host, root, listEl, yes: required(root, "[data-wf-yes]"), space: required(root, "[data-wf-workspace]"), view, pop: required(root, "[data-wf-pop]"),
    settled: afterPress(target => listEl.contains(target) || view.contains(target), host.scope.signal),
    api: (path, body) => request(body === undefined ? "GET" : "POST", "/workflows" + path, body), failure: createFailureToast(root, host.scope),
    ui: { list: [], listCursor: null, loaded: false, flow: null, gaps: {}, auto: null, asking: null, timing: false, ai: false, run: null, past: false, runs: [], runsCursor: null, abilities: null, sources: [], objects: null, rest: [], seeking: false, rules: null, roles: null,
      menu: null, query: "", within: null, undo: null, asked: false, folds: {}, opened: null, busy: false },
    nav: 0, asks: null, saving: Promise.resolve(), held: new Map(), saveGen: new Map(), reviews: new Map(), typed: null };
}

export function mountWorkflows(root: HTMLElement): void {
  mountPluginStage(root, { label: t.text("workflows.directory.name"), dataset: "workflows", body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree wf-list" data-wf-list-pane>
      ${renderPageHead({ directory: true, title: t.text("workflows.directory.name"), actions: renderButton({ label: t.text("workflows.page.new"), icon: "plus", variant: "primary", attrs: { "data-wf": "new" } }), more: { id: "wf-page-more", help: true } })}
      <div class="wf-yes" data-wf-yes hidden></div>
      <div data-wf-list aria-live="polite"><p class="wf-low mw-loading">${t("workflows.page.loading")}</p></div>
    </div>
    <div class="plugin-stage-workspace wf-space" data-wf-workspace hidden><div class="wf-page" data-wf-view></div></div>
    <div class="wf-pop" data-wf-pop popover="auto" role="dialog" aria-modal="false" tabindex="-1" aria-label="${t("workflows.page.pick")}"></div>` });
}

/** Every page of a list, for a picker that searches what it holds. */
export async function everyPage<T, A extends Paged<T>>(page: WorkflowsPage, path: string): Promise<{ readonly items: T[]; readonly last: A }> {
  let last!: A;
  const items = await collectPages<T, A>(
    cursor => page.api<A>(`${path}?page_size=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
    { onPage: answer => { last = answer; } },
  );
  return { items, last };
}

/** What a workflow can be made of, read once per visit to the page and again after something here was refused as gone. */
export async function loadAbilities(page: WorkflowsPage, again = false): Promise<void> {
  const { ui } = page;
  if (ui.abilities && !again) return;
  const [{ items, last }, rules] = await Promise.all([everyPage<Ability, Paged<Ability> & { objects: readonly ObjectSource[]; roles: StepRoles | null }>(page, "/abilities"), readRules(page)]);
  ui.abilities = items; ui.sources = last.objects; ui.rules = rules; ui.roles = last.roles;
}
const readRules = async (page: WorkflowsPage) => (await everyPage<JudgeRule, Paged<JudgeRule>>(page, "/judgments")).items;
/** The judgment rules read again: what one can answer may be changed while this page is open. Answers whether anything did change. */
export async function loadRules(page: WorkflowsPage): Promise<boolean> {
  const rules = await readRules(page), changed = JSON.stringify(rules) !== JSON.stringify(page.ui.rules);
  page.ui.rules = rules;
  return changed;
}

/** The things of this project that can be picked. A plugin that cannot list its own just now leaves the others there. */
export async function loadObjects(page: WorkflowsPage): Promise<void> {
  const { ui } = page, { items, rest } = await readObjects(page, ui.sources.map(source => ({ source, cursor: null })));
  Object.assign(ui, { objects: items, rest });
}
async function readObjects(page: WorkflowsPage, from: readonly { readonly source: ObjectSource; readonly cursor: string | null }[]): Promise<{ items: PickedObject[]; rest: Ui["rest"] }> {
  const rest: Ui["rest"] = [], lists = await Promise.all(from.map(async ({ source, cursor }) => {
    try {
      const { items, next_cursor } = await page.api<{ items: readonly SearchEntry[]; next_cursor: string | null }>("/objects", { source: source.action, cursor });
      if (next_cursor !== null) rest.push({ source, cursor: next_cursor });
      return items.map((entry): PickedObject => ({ owner: source.owner, group: source.group, kind: entry.subject.kind, id: entry.subject.id, title: entry.title || t.text("workflows.page.untitled") }));
    } catch {
      // What could not be read on is not all there is: it is gone on with the next time something is typed.
      rest.push({ source, cursor, failed: true });
      return [];
    }
  }));
  return { items: lists.flat(), rest };
}
/** How far each source is read on for one thing typed; typing more goes on from there. */
const PAGES_AT_ONCE = 20;
/** Reads on where a source holds more, for as long as the person looks for something by its name. */
export async function seekObjects(page: WorkflowsPage, show: () => void): Promise<void> {
  const { ui } = page;
  if (ui.seeking || !ui.objects) return;
  ui.seeking = true;
  try {
    let pending = ui.rest;
    const failed: Ui["rest"] = [];
    for (let pages = 0; pending.length && ui.query.trim() && pages < PAGES_AT_ONCE; pages++) {
      const { items, rest } = await readObjects(page, pending);
      failed.push(...rest.filter(one => one.failed));
      pending = rest.filter(one => !one.failed);
      ui.objects.push(...items); ui.rest = [...pending, ...failed];
      show();
    }
  } finally { ui.seeking = false; show(); }
}

/** A workflow as it was read, with what is held of it here over it. */
export function withHeld(page: WorkflowsPage, workflow: Workflow): Workflow {
  const patch = page.held.get(workflow.workflow_id)?.patch;
  if (!patch) return workflow;
  const { start: stored, ...rest } = workflow, { start = stored, ...changed } = patch;
  return { ...rest, ...changed, ...(start ? { start } : {}) };
}
/** Whether the last save of a workflow did not go through. */
export const isUnsaved = (page: WorkflowsPage, id: string) => page.held.get(id)?.error !== undefined;

export const abilityFor = (ui: Ui, step: WorkflowStep) => step.type === "ability"
  ? ui.abilities?.find(one => one.action.capability_id === step.action.capability_id && one.action.provider_id === step.action.provider_id) : undefined;
export const ruleFor = (ui: Ui, { rule }: JudgeStep) => rule && ui.rules?.find(one => one.action.capability_id === rule.capability_id && one.action.provider_id === rule.provider_id);
