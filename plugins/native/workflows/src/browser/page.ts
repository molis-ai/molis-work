import { createFailureToast, pluginRequest, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { icon, mountPluginStage, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CharacterRoleCatalog, CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import type { SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page as Paged } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RunView } from "../actions.js";
import type { StepGaps } from "../uses.js";
import type { AutoLook, AutoView } from "../auto-actions.js";
import type { Ability, JudgeRule, ObjectSource } from "../catalog.js";
import type { RunItem, Workflow } from "../run.js";
import type { WorkflowStep } from "../shape.js";
import type { RunSummary, WorkflowSummary } from "../store.js";

export interface WorkflowsHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "route" | "pluginRoute" | "pluginId" | "readRefusal" | "scope" | "onRefresh" | "showToast" | "openItem" | "recordSelected" | "sendCard" | "grantCard" | "returns" | "invokeAction" | "actionAvailability"> {}

/** One object a person can pick, with whose it is and what its owner calls that kind. */
export interface PickedObject { readonly owner: string; readonly group: string; readonly kind: string; readonly id: string; readonly title: string }

export interface PickedRole { readonly ref: CharacterTaskSelection; readonly title: string; readonly note: string; readonly off?: true }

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
  rest: { readonly source: ObjectSource; readonly cursor: string }[];
  /** More is being read just now. */
  seeking: boolean;
  rules: readonly JudgeRule[] | null;
  /** The person's roles, as an AI step can work as one. */
  roles: readonly PickedRole[];
  menu: Menu | null;
  query: string;
  /** In the picker: the plugin or the object whose abilities are listed, or the page of what is not a plugin of this project. */
  within: { readonly owner: string; readonly group: string; readonly object?: PickedObject; readonly more?: true } | null;
  /** The steps before the last change, for one press back. */
  undo: readonly WorkflowStep[] | null;
  /** Start was pressed on something unfinished: every step now says what it lacks. */
  asked: boolean;
  folds: Record<string, boolean>;
  /** The thing of a run that is opened, and what was read of it. */
  opened: { readonly run: string; readonly step: string; readonly item: string; /** It waited for the person when it was opened: once dealt with, the next one opens. */ readonly asked?: true; readonly whole?: RunItem } | null;
  busy: boolean;
}

export interface WorkflowsPage {
  readonly host: WorkflowsHost;
  readonly root: HTMLElement;
  readonly listEl: HTMLElement;
  readonly space: HTMLElement;
  readonly view: HTMLElement;
  readonly pop: HTMLElement;
  readonly api: <T>(path: string, body?: Record<string, unknown>) => Promise<T>;
  readonly failure: (error: unknown) => void;
  readonly ui: Ui;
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
  typed: { timer: ReturnType<typeof setTimeout>; run: () => void } | null;
}

export const required = requiredQuery(selector => `Workflows page: ${selector} is missing`);

export function createPage(host: WorkflowsHost, root: HTMLElement): WorkflowsPage {
  const request = pluginRequest(host, { readRefusal: true, fallback: () => t.text("workflows.error.request") });
  return { host, root, listEl: required(root, "[data-wf-list]"), space: required(root, "[data-wf-workspace]"), view: required(root, "[data-wf-view]"), pop: required(root, "[data-wf-pop]"),
    api: (path, body) => request(body === undefined ? "GET" : "POST", "/workflows" + path, body), failure: createFailureToast(root, host.scope),
    ui: { list: [], listCursor: null, loaded: false, flow: null, gaps: {}, auto: null, asking: null, timing: false, ai: false, run: null, past: false, runs: [], runsCursor: null, abilities: null, sources: [], objects: null, rest: [], seeking: false, rules: null, roles: [],
      menu: null, query: "", within: null, undo: null, asked: false, folds: {}, opened: null, busy: false },
    nav: 0, asks: null, saving: Promise.resolve(), typed: null };
}

export function mountWorkflows(root: HTMLElement): void {
  mountPluginStage(root, { label: t.text("workflows.directory.name"), dataset: "workflows", body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree wf-list" data-wf-list-pane>
      <header class="plugin-stage-chrome"><button class="mw-btn mw-btn--ghost tree-create" type="button" data-wf="new">${icon("plus")}<span>${t("workflows.page.new")}</span></button></header>
      <div data-wf-list aria-live="polite"><p class="wf-low mw-loading">${t("workflows.page.loading")}</p></div>
    </div>
    <div class="plugin-stage-workspace wf-space" data-wf-workspace hidden><div class="wf-page" data-wf-view></div></div>
    <div class="wf-pop" data-wf-pop popover="auto" role="dialog" aria-modal="false" tabindex="-1" aria-label="${t("workflows.page.pick")}"></div>` });
}

/** Every page of a list, for a picker that searches what it holds. */
export async function everyPage<T, A extends Paged<T>>(page: WorkflowsPage, path: string): Promise<{ readonly items: T[]; readonly last: A }> {
  const items: T[] = [];
  let last: A, cursor: string | null = null;
  do {
    last = await page.api<A>(`${path}?page_size=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    items.push(...last.items); cursor = last.next_cursor;
  } while (cursor !== null);
  return { items, last };
}

/** What a workflow can be made of, read once per visit to the page and again after something here was refused as gone. */
export async function loadAbilities(page: WorkflowsPage, again = false): Promise<void> {
  const { ui } = page;
  if (ui.abilities && !again) return;
  const [{ items, last }, rules] = await Promise.all([everyPage<Ability, Paged<Ability> & { objects: readonly ObjectSource[]; roles: CharacterRoleCatalog | null }>(page, "/abilities"), readRules(page)]);
  ui.abilities = items; ui.sources = last.objects; ui.rules = rules; ui.roles = rolesOf(last.roles);
}
const readRules = async (page: WorkflowsPage) => (await everyPage<JudgeRule, Paged<JudgeRule>>(page, "/judgments")).items;
/** The judgment rules read again: what one can answer may be changed while this page is open. Answers whether anything did change. */
export async function loadRules(page: WorkflowsPage): Promise<boolean> {
  const rules = await readRules(page), changed = JSON.stringify(rules) !== JSON.stringify(page.ui.rules);
  page.ui.rules = rules;
  return changed;
}

/** The roles of this project first, those its plugins bring with their plugin's name, then the person's own that are not in it. */
function rolesOf(catalog: CharacterRoleCatalog | null): PickedRole[] {
  if (!catalog) return [];
  const members = catalog.members.map((entry): PickedRole => ({ ref: { kind: "project", member_id: entry.role.current.member_id }, title: entry.title, note: t.text("workflows.ai.in-project"), ...(entry.availability.available ? {} : { off: true }) }));
  const here = new Set(catalog.members.map(entry => entry.role.current.original.character_id));
  const brought = catalog.plugin_roles.map((entry): PickedRole => ({ ref: entry.ref, title: entry.title, note: entry.plugin_title, ...(entry.availability.available ? {} : { off: true }) }));
  return [...members, ...brought, ...catalog.originals.filter(entry => !here.has(entry.ref.character_id)).map((entry): PickedRole => ({ ref: { kind: "personal", character_id: entry.ref.character_id }, title: entry.title, note: "", ...(entry.availability.available ? {} : { off: true }) }))];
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
      if (cursor !== null) rest.push({ source, cursor });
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
    for (let pages = 0; ui.rest.length && ui.query.trim() && pages < PAGES_AT_ONCE; pages++) {
      const { items, rest } = await readObjects(page, ui.rest);
      const stuck = !items.length && rest.length === ui.rest.length;
      ui.objects.push(...items); ui.rest = rest;
      if (stuck) break;
      show();
    }
  } finally { ui.seeking = false; show(); }
}

export const abilityFor = (ui: Ui, step: WorkflowStep) => step.type === "ability"
  ? ui.abilities?.find(one => one.action.capability_id === step.action.capability_id && one.action.provider_id === step.action.provider_id) : undefined;
