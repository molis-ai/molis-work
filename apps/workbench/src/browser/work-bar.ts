/**
 * The foot of the workbench and the information column's lists (specs/screen-polish §4「底栏第十三版」; specs/work-line §2, §4).
 * Lists & stack live in `work-line-layout.ts` (re-exported here for tests), tasks in `work-tasks.ts`, cards & acceptance in `work-acceptance.ts`.
 */
import { eventSaid, WORK_LINE_TO_CHECK as CHECK } from "@molis-ai/molis-work-contracts/services/work-line";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { StateRingState, UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiTransferAnchor } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import type { BackgroundTaskRow, BackgroundTasksReadResult, MainlineIssue, WorkLineEvent, WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { format, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  glyphOfEvent, renderLineEvent, renderLineUnreadable, renderReplyPlaced, renderReplyWaiting,
  renderStackItem, renderStackLook, renderStackOtherItems, renderStateGlyph, workListName,
  type LineEventState, type LineEventView, type LineOwnerView, type WorkListId,
} from "../work-line-parts.js";
import type { ConversationKey } from "./assistant/types.js";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import { lineIsWhole } from "./attention-store.js";
import type { MattersLine } from "./matters/ports.js";
import { NOTIFICATION_LATER_CHANGED } from "@molis-ai/molis-work-contracts/services/notifications";
import { createPutOffs, waitingOf } from "./notifications/put-offs.js";
import { installAcceptance, installEventCards, type EventCardHandle, type EventCardOpen, type PositionViews } from "./work-acceptance.js";
import { inFront, requestTransfer } from "./shell/spatial-transfer.js";
import { SUGGESTION, type Suggestions } from "./suggestions/loader.js";
import type { CircleRecorder, CircleSubject } from "./work-circle-log.js";
import { installLists, installStack, installWorkLineLayout, type StackItem } from "./work-line-layout.js";
import { ASKS, FAILED, installTasks, type SubtaskRef, type WorkTasks } from "./work-tasks.js";

export { installLists, installStack };

type WorkLineDisplay = Pick<WorkLineReadResult, "events" | "issues">;
type AttentionDetail = { notifications?: PersonNotifications | null; line?: WorkLineReadResult | null; tasks?: BackgroundTasksReadResult | null; started?: number; sequence?: number; sources?: BackgroundTaskRow["source"][] };

export interface WorkBarHost {
  route(path: string): string;
  openEvent(event: { subject: ActionSubject; title: string; mark: string; owner: string }, quiet?: boolean): void;
  toNow(quiet?: boolean): void;
  openItem(surface: string, id: string, title: string): void;
  openSurface(surface: string): void;
  openObject?(subject: ActionSubject): Promise<boolean>;
  positions?(): PositionViews | null | undefined;
  positionRead?(path: string, body: unknown, signal: AbortSignal): Promise<unknown>;
  records?(): CircleRecorder | undefined;
  parked?(subject: ActionSubject): void;
  dialog?(open: boolean): void;
  subtasks?(): readonly SubtaskRef[];
  openSubtask?(key: string): void;
  attention?(): readonly ActionSubject[];
  openAttention?(from: HTMLElement, only: readonly ActionSubject[]): void;
  placeName?(): string;
  /** What the Assistant says by itself (`suggestions/loader.ts`). */
  readonly suggestions?: Suggestions;
  front?(): { surface: string; id: string } | { owner: string; id: string } | null;
}

export interface WorkBarHandle {
  focus(subject: ActionSubject | null): void;
  conversation(state: ConversationKey): void;
  event(subject: ActionSubject): (LineEventPress & { group: WorkListId | "you" }) | null;
  events(): LineEventPress[];
  placed(task: { subject: ActionSubject; title: string; serves: readonly ActionSubject[]; own: boolean }): string;
  place(subject: ActionSubject): void;
  waiting(): { key: string; at: string; settled: boolean; html: string }[];
  goWaiting(key: string): void;
  card(slot: HTMLElement, card: EventCardOpen): EventCardHandle;
  /** The same state for the page of all matters (`matters/`): one read, one answer, wherever it is given. */
  readonly matters: MattersLine;
}
export type LineEventPress = Parameters<WorkBarHost["openEvent"]>[0];

const EVENT_PAGES = "event";
const RUNNING: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["doing", "starting", "running", "generating", "saving", "indexing", "syncing", "retrying"]);
const QUEUED: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["queued", "waiting"]);
const STOPPED: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["paused", "stopped", "cancelled", "interrupted"]);
const DONE: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["done", "saved", "round-ended", "staged"]);

const keyOf = (subject: ActionSubject) => `${subject.kind}:${subject.id}`;
const ownerOf = (from: { title: string; icon: string; surface: string }): LineOwnerView => ({ name: from.title, glyph: from.icon as PluginIconName, hue: "" });
const eventOfSubject = (events: Map<string, WorkLineEvent>, subject: ActionSubject) => [...events.values()].find(one => keyOf(one.subject) === keyOf(subject));
/** What the person left open is not done: the line of matters has it, and none of the lists here. */
const wingOf = (events: Map<string, WorkLineEvent>, id: WorkListId) =>
  [...events.values()].filter(event => groupOf(event) === id && !(id === "done" && event.left_open)).sort((a, b) => Number(a.wing !== id) - Number(b.wing !== id) || a.rank - b.rank);
function waitingEventsOf(events: Map<string, WorkLineEvent>): WorkLineEvent[] {
  const bySubject = new Map<string, WorkLineEvent>();
  for (const event of [...events.values()].filter(event => event.waiting).sort((a, b) => Number(a.wing !== "now") - Number(b.wing !== "now") || a.rank - b.rank)) {
    const k = keyOf(event.subject); if (!bySubject.has(k)) bySubject.set(k, event);
  }
  return [...bySubject.values()];
}
function findFrontEvent(front: NonNullable<ReturnType<NonNullable<WorkBarHost["front"]>>>, events: Map<string, WorkLineEvent>): WorkLineEvent | undefined {
  return [...events.values()].find(one => "owner" in front
    ? JSON.stringify([one.subject.kind, one.subject.id]) === front.id
    : Boolean(front.id) && one.open?.kind !== "surface" && one.open?.surface === front.surface && one.open?.id === front.id);
}
function renderPlacedReply(events: Map<string, WorkLineEvent>, task: { subject: ActionSubject; title: string; serves: readonly ActionSubject[]; own: boolean }): string {
  const served = task.serves.map(subject => eventOfSubject(events, subject)).find(Boolean);
  return renderReplyPlaced({ task: keyOf(task.subject), where: served ? { kind: "for-event", name: served.title } : task.own ? { kind: "new-event", name: task.title } : { kind: "none" } });
}
function readCachedLine(key: string): { at: string; line: WorkLineDisplay } | null {
  try { const last = JSON.parse(sessionStorage.getItem(key) ?? "null") as { at: string; line: WorkLineDisplay } | null; return last?.line && Array.isArray(last.line.events) ? last : null; }
  catch { return null; }
}
const lineDisplaySignature = (result: WorkLineDisplay) => JSON.stringify([
  result.events.map(ev => [ev.id, ev.title, ev.summary, ev.wing, ev.rank, stateOf(ev), ev.waiting, ev.tasks.running, ev.tasks.waiting, Boolean(ev.suggestion), Boolean(ev.left_open)]),
  result.issues.map(i => i.title),
]);
function workCardParts(event: WorkLineEvent, focused: string) {
  const said = viewOf(event, false, focused), group = groupOf(event);
  return { owner: event.origin.title, state: said.stateLabel || said.note || (group === "you" ? uiText.text("workbench.work-line.waiting-for-you") : workListName(group)), glyph: glyphOfEvent(said) };
}
function workCardFacts(event: WorkLineEvent, focused: string) {
  const { stateLabel, note } = viewOf(event, false, focused);
  return [uiText.text("workbench.work-line.registered-by", { plugin: event.origin.title }), stateLabel || note].filter(Boolean).join(" · ");
}
function createCheckingLabel(line: HTMLElement, onChanged: () => void) {
  let asOf = "";
  const set = (since: string | null, repaintStack = true) => {
    const was = asOf;
    asOf = since === null ? "" : since ? uiText.text("workbench.work-line.checking-as-of", { time: format.date(since, "time") }) : uiText.text("workbench.work-line.checking");
    line.toggleAttribute("data-checking", since !== null);
    if (repaintStack && was !== asOf) onChanged();
  };
  return [() => asOf, set] as const;
}
function bindScopeToggle(scopeGroup: HTMLElement | null, onSwitch: () => void): void {
  scopeGroup?.addEventListener("click", event => {
    const btn = (event.target as Element)?.closest<HTMLElement>("[data-work-scope]");
    if (!btn?.dataset.workScope) return;
    document.body.dataset.workLineScope = btn.dataset.workScope;
    onSwitch();
  });
}

function stateOf(event: WorkLineEvent): LineEventState {
  const ring = event.line_state;
  if (ring && ASKS.has(ring)) return "wait";
  if (!ring) return event.tasks.running > 0 ? "running" : "";
  return FAILED.has(ring) ? "failed" : CHECK.has(ring) ? "verify" : STOPPED.has(ring) ? "stopped" : RUNNING.has(ring) ? "running" : QUEUED.has(ring) ? "queued" : DONE.has(ring) ? "done" : "";
}

function groupOf(event: WorkLineEvent): WorkListId | "you" {
  const state = stateOf(event);
  return event.waiting ? "you" : state === "done" || event.wing === "done" ? "done" : (state === "running" || state === "queued") && !event.suggestion ? "now" : "next";
}

function viewOf(event: WorkLineEvent, fresh: boolean, focused: string): LineEventView {
  const state = stateOf(event), behind = event.tasks.running + event.tasks.waiting, quiet = state === "" || state === "running" || state === "queued";
  return {
    id: event.id, title: event.title, kind: "", state, stateLabel: quiet ? "" : state === "wait" && !event.needs_attention ? uiText.text("workbench.work-line.waiting-for-you") : event.summary,
    owner: ownerOf(event.origin),
    ...(quiet && event.summary ? { note: event.summary } : {}),
    ...(behind > 0 ? { tasks: { count: behind, lead: event.tasks.waiting > 0 ? "answer" as const : "running" as const } } : {}),
    ...(fresh ? { fresh: true } : {}), ...(focused === keyOf(event.subject) ? { current: true } : {}), ...(event.suggestion ? { suggestion: true } : {}),
  };
}

const pressOf = (event: WorkLineEvent, focused: string): LineEventPress => ({ subject: event.subject, title: event.title, mark: renderStateGlyph(glyphOfEvent(viewOf(event, false, focused))), owner: event.origin.title });

/**
 * What waits now and did not at the last look. The first look of a scope says what was there, not what came; and what a source could not be
 * read for this time is still known, so it does not come a second time when the source answers again.
 */
function newcomers() {
  let known: ReadonlyMap<string, string> | null = null;
  return {
    forget(): void { known = null; },
    take(now: readonly { readonly id: string; readonly provider: string }[], unread: ReadonlySet<string>): ReadonlySet<string> {
      const before = known;
      known = new Map([...[...before ?? []].filter(([, provider]) => unread.has(provider)), ...now.map(one => [one.id, one.provider] as const)]);
      return new Set(before ? now.filter(one => !before.has(one.id)).map(one => one.id) : []);
    },
  };
}

function paintWaiting(waiting: number): void {
  const said = document.querySelector<HTMLElement>("[data-project-waiting]");
  if (!said) return;
  said.hidden = waiting === 0;
  said.textContent = waiting ? uiText.text("workbench.work-line.your-turn-n", { n: waiting }) : "";
}

function openEventPage(host: WorkBarHost, event: WorkLineEvent): void {
  const to = event.open;
  if (to) { if (to.kind === "surface" || !to.id) host.openSurface(to.surface); else host.openItem(to.surface, to.id, to.title); return; }
  document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { detail: { owner: EVENT_PAGES, id: JSON.stringify([event.subject.kind, event.subject.id]), title: event.title }, cancelable: true }));
}

function bindDialogDismissal(dialog: HTMLElement, host: WorkBarHost, onDialogToggle: () => void): void {
  const putAway = () => { if (!dialog.hidden) host.dialog?.(false); };
  // On a phone the right side stands above the panel and comes down as it goes: what was pressed there gets its click first.
  const settled = afterPress(() => true);
  // What was pressed may be what opens it: then it stays.
  let asked = false, openedAt = 0;
  // A page beside the conversation is meant to be worked on. Exclusive views still dismiss both layouts below.
  const dismissFloat = () => { if (!dialog.hasAttribute("data-paired")) putAway(); };
  const leave = () => { if (!asked) dismissFloat(); };
  document.addEventListener("molis:assistant-open", event => {
    if ((event as CustomEvent<{ open?: boolean } | null>).detail?.open === false) return;
    asked = true;
    openedAt = performance.timeOrigin + event.timeStamp;
  });
  document.addEventListener("pointerdown", event => {
    asked = false;
    // Opening the directory can suspend pairing before the click settles. That press was still beside the answer.
    if (dialog.hasAttribute("data-paired")) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-side-files-preview][data-returnable]")) return;
    if (dialog.hasAttribute("data-max") && target?.closest("[data-directory-toggle], [data-workspace-history], [data-assistant-chrome], [data-side-reading] [data-side-block=files]")) return;
    if (dialog.hidden || !target?.closest("[data-tab-workspace], .immersive-titlebar, [data-side-panel]") || target.closest("[data-work-line], [data-work-task-float], [popover], dialog, .mw-menu, .mw-ctx, .mw-ctx-menu")) return;
    settled(leave);
  });
  window.addEventListener("molis:surface-interaction", event => {
    // A frame's earlier press can reach us after the person has already reopened the conversation.
    const at = (event as CustomEvent<unknown>).detail;
    if (typeof at === "number" && at < openedAt) return;
    dismissFloat();
  });
  const sheet = document.querySelector<HTMLElement>("[data-tab-workspace]");
  if (sheet) new MutationObserver(() => { if (sheet.dataset.exclusive) putAway(); }).observe(sheet, { attributes: true, attributeFilter: ["data-exclusive"] });
  let wasHidden = dialog.hidden;
  new MutationObserver(() => {
    if (wasHidden && !dialog.hidden) openedAt = Math.max(openedAt, performance.timeOrigin + performance.now());
    wasHidden = dialog.hidden;
    onDialogToggle();
  }).observe(dialog, { attributes: true, attributeFilter: ["hidden"] });
}

function bindEventSystemPages(line: HTMLElement, cards: ReturnType<typeof installEventCards>): void {
  const pages = new Map<string, { root: HTMLElement; handle: EventCardHandle }>();
  line.dataset.systemViewOwner = EVENT_PAGES;
  line.dataset.systemViewIcon = "flag";
  document.addEventListener("molis-work:system-view-changed", changed => {
    const open = ((changed as CustomEvent<{ open?: Array<{ owner: string; id: string; tab_id: string }> }>).detail?.open ?? []).filter(tab => tab.owner === EVENT_PAGES);
    for (const [id, page] of pages) if (!open.some(tab => tab.tab_id === id) || !page.root.isConnected) { page.handle.destroy(); pages.delete(id); }
    for (const tab of open) {
      const root = document.querySelector<HTMLElement>(`[data-system-tab="${CSS.escape(tab.tab_id)}"]`);
      if (!root || pages.has(tab.tab_id)) continue;
      let subject: ActionSubject | null = null;
      try { const [kind, id] = JSON.parse(tab.id) as unknown[]; if (typeof kind === "string" && typeof id === "string") subject = { kind, id }; } catch { /* not a page of ours */ }
      if (!subject) continue;
      const slot = document.createElement("div"); slot.className = "work-event-page-slot"; root.replaceChildren(slot);
      pages.set(tab.tab_id, { root, handle: cards.page(slot, { subject, title: "", mark: "", owner: "", composed: true }) });
    }
  });
}

const eventWaiting = (event: WorkLineEvent, tasks: WorkTasks) => waitingOf(event.subject, event.title, tasks.asking(event.subject), eventSaid(event));
const taskWaiting = (task: BackgroundTaskRow, tasks: WorkTasks) => waitingOf(task.subject, task.title, tasks.asking(task.subject));

/** The version is of what is asked, where the owner gives one: how far a task got is no new version of it. */
function aboutOf(subject: ActionSubject, asking: readonly BackgroundTaskRow[]): CircleSubject {
  const version = asking.flatMap(task => task.decisions).find(one => one.reference)?.reference?.version;
  return { kind: subject.kind, id: subject.id, ...(version ? { version } : {}) };
}

/** What stands in the list the circle opens, one builder for what waits, what is under way and what comes next. */
function stackItems(tasks: WorkTasks, focused: string, offline: () => boolean) {
  const standing = (of: Parameters<WorkTasks["behind"]>[0]) => { const { acts, rows } = tasks.behind(of); return { acts, tasks: rows }; };
  const item = (event: WorkLineEvent, later?: StackItem["later"]): StackItem => ({
    id: event.id, title: event.title, subject: event.subject, about: aboutOf(event.subject, later ? tasks.asking(event.subject) : []), ...(later ? { later } : {}),
    draw(open) {
      const said = viewOf(event, false, focused), asking = later ? tasks.asking(event.subject) : [], asked = open ? tasks.asked(asking, { keys: true, blocked: offline() }) : "";
      return renderStackItem({ id: event.id, title: event.title, owner: said.owner, open, from: !later && (said.stateLabel || said.note) || event.origin.title, later: Boolean(later),
        ...(open ? { said: later ? said.stateLabel || event.summary || uiText.text("workbench.work-line.waiting-for-you") : event.content, decisions: asked, ...(later ? {} : standing(event.subject)), stays: asking.some(task => task.decisions.some(one => !one.answers.length)) } : {}) });
    },
  });
  const loose = (task: BackgroundTaskRow, later?: StackItem["later"]): StackItem => ({
    id: `task:${task.id}`, title: task.title, about: aboutOf(task.subject, later ? [task] : []), ...(later ? { later } : {}),
    draw: open => renderStackItem({ id: `task:${task.id}`, title: task.title, owner: ownerOf(task.origin), from: later ? task.origin.title : offline() ? uiText.text("workbench.work-line.checking") : task.step?.text || task.origin.title, open, later: Boolean(later),
      ...(!open ? {} : !later ? { said: task.details.map(one => one.text).join(" · "), ...standing(task) } : { said: task.step?.text || uiText.text("workbench.work-line.waiting-for-you"), decisions: tasks.asked([task], { keys: true, blocked: offline() }), stays: task.decisions.some(one => !one.answers.length) }) }),
  });
  return { item, loose };
}

function bindWorkBarInteractions(
  host: WorkBarHost, getEvent: (id: string) => WorkLineEvent | undefined, tasks: WorkTasks,
  cardStack: ReturnType<typeof installStack>, toLook: () => ActionSubject[],
  pressEvent: (pressed: WorkLineEvent, from: Element) => void, again: () => void, takeBack: (id: string) => void,
): void {
  document.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null, within = target?.closest("[data-work-line],[data-work-lists],[data-parked-list]");
    if (!target || !within) return;
    if (target.closest("[data-work-line-retry]") || target.closest("[data-work-line-checking]")) { again(); return; }
    const later = target.closest<HTMLElement>("[data-work-later-back]")?.dataset.workLaterBack;
    if (later !== undefined) { takeBack(later); return; }
    // The board it opens is the conversation's (`assistant/work-objects.ts`); the list over it has done its part.
    if (target.closest("[data-work-own] [data-board-open]")) { cardStack.close(); return; }
    // A task's card, or what it asks, opens in the conversation, which this list stands over.
    if (target.closest("[data-work-pop] :is([data-task-open], [data-subtask-open], [data-decision-go])")) { cardStack.close(); return; }
    const looked = target.closest<HTMLElement>("[data-work-stack-look]");
    if (looked) { host.openAttention?.(looked, toLook()); return; }
    if (target.closest("[data-work-stack-other]")) {
      cardStack.close();
      document.dispatchEvent(new CustomEvent("molis-work:work-item-switch", { detail: { open_switcher: true } }));
      return;
    }
    const openId = target.closest<HTMLElement>("[data-work-event]")?.dataset.workEvent ?? target.closest<HTMLElement>("[data-work-stack-open]")?.dataset.workStackOpen;
    if (openId?.startsWith("task:")) { cardStack.close(); tasks.open(openId.slice(5)); return; }
    const pressed = getEvent(openId ?? "");
    if (pressed) pressEvent(pressed, target);
  });
  document.addEventListener("keydown", event => {
    if (event.code !== "KeyL" || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.target instanceof Element && event.target.closest(".xterm"))) return;
    event.preventDefault(); cardStack.open();
  });
}

function queryWorkBarDom() {
  const bar = document.querySelector<HTMLElement>("[data-work-bar]"), line = bar?.querySelector<HTMLElement>("[data-work-line]");
  const state = line?.querySelector<HTMLElement>("[data-work-state]"), keys = line?.querySelector<HTMLElement>("[data-work-keys]"), pop = line?.querySelector<HTMLElement>("[data-work-pop]");
  const stack = pop?.querySelector<HTMLElement>("[data-work-stack]"), overview = pop?.querySelector<HTMLElement>("[data-work-overview]");
  const dialog = document.querySelector<HTMLElement>("[data-assistant-panel]"), column = dialog?.querySelector<HTMLElement>("[data-assistant-side]"), tabs = column?.querySelector<HTMLElement>("[data-info-tabs]");
  const lists = column?.querySelector<HTMLElement>("[data-work-lists]"), body = lists?.querySelector<HTMLElement>("[data-work-lists-body]"), sources = lists?.querySelector<HTMLElement>("[data-work-lists-sources]") ?? null, heading = lists?.querySelector<HTMLElement>("[data-work-lists-title]");
  const { molisWorkRequest: request } = globalThis as typeof globalThis & { molisWorkRequest?: UiRequest };
  if (!bar || !line || !state || !keys || !pop || !stack || !overview || !dialog || !column || !tabs || !lists || !body || !heading || !request) return undefined;
  return [bar, line, state, keys, pop, stack, overview, dialog, column, tabs, lists, body, sources, heading, request] as const;
}

function bindWorkBarDialog(keys: HTMLElement, dialog: HTMLElement, host: WorkBarHost, onDialogToggle: () => void): (unread: boolean) => void {
  const expand = keys.querySelector<HTMLElement>("[data-dialog-open]"), dot = expand?.querySelector<HTMLElement>("[data-work-expand-dot]");
  const paintExpand = (unread: boolean) => {
    if (!expand || !dot) return;
    const open = !dialog.hidden, said = !open && unread;
    dot.hidden = !said; expand.setAttribute("aria-expanded", String(open));
    const name = uiText.text(open ? "workbench.work-line.close-conversation" : said ? "workbench.work-line.open-conversation-reply" : "workbench.work-line.open-conversation");
    expand.setAttribute("aria-label", name); expand.title = name;
  };
  expand?.addEventListener("click", () => host.dialog?.(dialog.hidden));
  bindDialogDismissal(dialog, host, onDialogToggle);
  return paintExpand;
}

function paintScopeToggle(scopeGroup: HTMLElement | null, activeItemId: string | null): void {
  if (!scopeGroup) return;
  // While the page of matters is in view the line is the whole project's whatever was chosen: there is nothing to switch.
  scopeGroup.hidden = !activeItemId || document.body.dataset.workLineWhole !== undefined;
  const mode = document.body.dataset.workLineScope === "project" ? "project" : "item";
  for (const btn of scopeGroup.querySelectorAll<HTMLElement>("[data-work-scope]")) btn.setAttribute("aria-pressed", String(btn.dataset.workScope === mode));
}

function createWaitingLog(
  tasks: WorkTasks, getItemId: () => string | null, isReady: () => boolean,
  getEvent: (id: string) => WorkLineEvent | undefined, openWaiting: (ev: WorkLineEvent) => void,
) {
  const askedByScope = new Map<string, Map<string, { at: string; provider: string; title: string; event: WorkLineEvent; settled: boolean }>>();
  const askedForScope = () => { const scope = getItemId() ?? ""; let map = askedByScope.get(scope); if (!map) askedByScope.set(scope, map = new Map()); return map; };
  const waiting = () => {
    const asked = askedForScope();
    if (isReady()) {
      const now = tasks.waiting(), live = new Set(now.map(one => one.key)), unread = tasks.unreadable();
      for (const one of now) asked.set(one.key, { at: asked.get(one.key)?.at ?? new Date().toISOString(), provider: one.provider, title: one.title, event: one.event, settled: false });
      for (const [k, one] of asked) if (!live.has(k) && !unread.has(one.provider)) one.settled = true;
    }
    return [...asked].map(([key, one]) => ({ key, at: one.at, settled: one.settled, html: renderReplyWaiting({ key, task: one.title, event: one.event.title, settled: one.settled }) }));
  };
  const goWaiting = (key: string) => {
    const one = askedForScope().get(key);
    if (one && !one.settled) openWaiting(getEvent(one.event.id) ?? one.event);
  };
  return [waiting, goWaiting] as const;
}

/** A relation between two matters is no object of a plugin: the matters draw it themselves. */
const RELATION = "relation", bears = () => globalThis.molisWorkMatters?.relations;

export function installWorkBar(host: WorkBarHost): WorkBarHandle | undefined {
  const dom = queryWorkBarDom();
  if (!dom) return undefined;
  const [bar, line, state, keys, pop, stack, overview, dialog, column, tabs, lists, body, sources, heading, request] = dom;
  const craft = () => (globalThis as typeof globalThis & { molisCraft?: { ask?(node: Element | null): void; carry?(from: Element, change: () => unknown): unknown } }).molisCraft;
  installWorkLineLayout(bar);

  const hue = new Map<string, string>(), scopeGroup = lists.querySelector<HTMLElement>("[data-work-lists-scope]");
  const projectCache = `molis.work-line.last:${document.body.dataset.projectId ?? ""}`;
  let events = new Map<string, WorkLineEvent>(), issues: readonly MainlineIssue[] = [], shown = "", focused = "", pressing = "", paged = "", followed = false;
  let activeItemId: string | null = null, otherItemsWaiting = 0, knownAt: string | null = null, unread = false;
  let lineStarted: number | undefined;
  let tasksState: ReturnType<MattersLine["read"]>["state"] = "loading";
  let taskItems: Readonly<Record<string, { readonly item_id: string; readonly name: string }>> = {}, behind: ReadonlySet<string> = new Set();
  const itemScope = () => Boolean(activeItemId && !lineIsWhole());
  const cacheKey = () => itemScope() ? projectCache + ":item:" + activeItemId : projectCache;
  const focusKey = () => projectCache + ":focus:" + (activeItemId ?? "");
  const again = () => document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  const mattersListeners = new Set<() => void>(), tellMatters = () => { for (const run of mattersListeners) run(); };
  const eventOf = (subject: ActionSubject) => eventOfSubject(events, subject);
  const wing = (id: WorkListId) => wingOf(events, id);
  const askingEvents = () => waitingEventsOf(events);
  const putOffs = createPutOffs(request, () => [...askingEvents().map(event => eventWaiting(event, tasks)), ...tasks.loose().map(task => taskWaiting(task, tasks))], () => { list.draw(); cardStack.paint(); tellMatters(); }, again);
  // What the person put off does not wait for them now, nor what is in a matter they put behind another one.
  const standsBehind = (event: WorkLineEvent) => [event.subject, ...tasks.asking(event.subject).map(task => task.subject)].some(subject => behind.has(keyOf(subject)));
  const waitingEvents = () => askingEvents().filter(event => !putOffs.has(eventWaiting(event, tasks)) && !standsBehind(event));
  const looseTasks = () => tasks.loose().filter(task => !putOffs.has(taskWaiting(task, tasks)) && !behind.has(keyOf(task.subject)));
  const toLook = () => (host.attention?.() ?? []).filter(subject =>
    (!itemScope() || taskItems[keyOf(subject)]?.item_id === activeItemId)
    && !askingEvents().some(e => keyOf(e.subject) === keyOf(subject)) && !tasks.loose().some(t => keyOf(t.subject) === keyOf(subject)));
  const waitingCount = () => waitingEvents().length + looseTasks().length;
  const renderIssues = () => [...new Set(issues.map(issue => issue.title))].map(renderLineUnreadable).join("");
  const openPressed = (ev: WorkLineEvent, showInfo = true) => {
    if (showInfo) list.show("info");
    pressing = keyOf(ev.subject); host.openEvent(pressOf(ev, focused)); openEventPage(host, ev);
  };

  const settled = afterPress(target => [pop, column, document.querySelector<HTMLElement>("[data-side-parked]")].some(part => part?.contains(target)));
  const list = installLists({ line, state, column, tabs, lists, body, sources, heading, dialog }, {
    settled, wing, row: (event, fresh) => `<div class="work-list-item"${event.suggestion ? " data-suggested" : ""}>${renderLineEvent(viewOf(event, fresh, focused))}${tasks.rows(event.subject).html}</div>`,
    unplaced: () => tasks.unplaced(), waiting: waitingCount, current: id => { const ev = events.get(id); return ev ? keyOf(ev.subject) === focused : false; },
    issues: renderIssues, dialog: open => { if (open && dialog.hidden) host.dialog?.(true); return !dialog.hidden; },
    closeFloat: () => tasks.close(), parkedChanged: () => cards.sideChanged(),
    carry: (from, change) => (craft()?.carry ?? ((_from: Element, run: () => unknown) => run()))(from, change),
  });
  const isChecking = () => line.hasAttribute("data-checking"); let heard = false;
  /** What the open conversation is about is said there, not a second time in the list over it. */
  const notInFront = (event: WorkLineEvent) => dialog.hidden || keyOf(event.subject) !== focused;
  const [getAsOf, checking] = createCheckingLabel(line, () => cardStack.paint());
  const cardStack = installStack({ state, stack, pop, overview }, {
    settled, counted: () => paintWaiting(waitingCount()), checking: getAsOf, running: () => wing("now").filter(notInFront).length, issues: renderIssues, later: putOffs.rows,
    waiting() {
      const { item, loose } = stackItems(tasks, focused, isChecking), look = toLook().length;
      return [
        ...waitingEvents().filter(notInFront).map(event => item(event, putOffs.later(eventWaiting(event, tasks), true))),
        ...looseTasks().map(task => loose(task, putOffs.later(taskWaiting(task, tasks), true))),
        ...(look ? [{ id: "look", title: "", note: true as const, draw: () => renderStackLook({ n: look }) }] : []),
        ...(itemScope() && otherItemsWaiting > 0 ? [{ id: "other-items", title: "", note: true as const, draw: () => renderStackOtherItems({ n: otherItemsWaiting }) }] : []),
      ];
    },
    groups() {
      const { item, loose } = stackItems(tasks, focused, isChecking), running = tasks.underWay(), of = (id: "now" | "next") => wing(id).filter(notInFront);
      return [
        { id: "now", n: of("now").length + running.length, items: [...of("now").map(event => item(event)), ...running.map(task => loose(task))], rows: "" },
        { id: "next", n: of("next").length, items: of("next").map(event => item(event)), rows: "" },
        { id: "done", n: wing("done").length, items: [], rows: list.rows("done") },
      ];
    },
    opened() {
      const relations = bears();
      if (!heard && relations) { heard = true; relations.changed(() => cardStack.paint()); }
      relations?.read(); host.suggestions?.opened();
    },
    suggestions() {
      const one = bears()?.next();
      return [...host.suggestions?.items() ?? [],
        ...(one ? [{ id: `relation:${one.id}`, title: one.title, subject: { kind: RELATION, id: one.id }, draw: (open: boolean) => renderStackItem({ id: `relation:${one.id}`, title: one.title, owner: { name: "", glyph: "sparkles", hue: "" }, open, from: uiText.text("workbench.suggestions.relation"), stays: true }) }] : [])];
    },
    closed: () => host.suggestions?.closed(),
    // The same card of the owner's as the event's own page shows, read through the same door.
    object: (slot, subject) => subject.kind === SUGGESTION ? host.suggestions?.mount(slot, subject.id) : subject.kind === RELATION ? bears()?.mount(slot, subject.id, "circle") : host.positions?.()?.mount(slot, ((body, signal) => host.positionRead!("/api/mainline/event/surfaces", body, signal)) as Parameters<PositionViews["mount"]>[1], { source: () => ({ subject }), visibilityRoot: pop }),
    records: () => host.records?.(),
  });

  host.suggestions?.changed(() => cardStack.paint());
  host.suggestions?.stand({ circle: state, input: state.closest<HTMLElement>(".work-line-input")!, show: id => cardStack.open(`suggestion:${id}`), close: () => cardStack.close(),
    free: () => pop.hidden && dialog.hidden && ![...bar.querySelectorAll<HTMLTextAreaElement>("textarea")].some(field => field.value.trim()) });
  const paintKey = () => { if (!dialog.hidden) unread = false; paintExpand(unread); };
  const paintExpand = bindWorkBarDialog(keys, dialog, host, () => {
    paintKey();
    cardStack.paint(dialog.hidden ? [...events.values()].find(one => keyOf(one.subject) === focused)?.id : undefined);
  });

  const withPage: WorkBarHost = { ...host, openEvent(event, quiet) {
    const found = quiet ? undefined : eventOf(event.subject);
    if (found) { list.show("info"); pressing = keyOf(found.subject); }
    host.openEvent(event, quiet);
    if (found) openEventPage(host, found);
  } };
  const acceptance = installAcceptance(host.route, request, subject => void host.openObject?.(subject));
  const tasks = installTasks(withPage, {
    events: () => events.values(), press: ev => pressOf(ev, focused), keyOf, hue, again, request,
    repaint: () => { cards.paint(); list.draw(); cardStack.paint(); tellMatters(); },
    acceptance: (slot, target) => acceptance.overview(slot, () => [target]),
    subtasks: () => host.subtasks?.() ?? [],
    answered(task, role) {
      const event = askingEvents().find(one => tasks.asking(one.subject).some(asking => asking.id === task.id));
      cardStack.answered(event?.id ?? `task:${task.id}`, event?.title ?? task.title, role);
    },
    itemName: (subject, serves) => taskItems[keyOf(subject)]?.name ?? serves.map(one => taskItems[keyOf(one)]?.name).find(Boolean),
  });
  const cards = installEventCards(withPage, {
    event: eventOf, keyOf, press: ev => pressOf(ev, focused), rows: tasks.rows, decisions: tasks.decisions,
    acceptance: (slot, subject) => acceptance.overview(slot, () => { const ev = eventOf(subject); return [...(ev ? [{ provider_id: ev.source.provider_id, subject }] : []), ...tasks.subjects(subject)]; }),
    parts: event => workCardParts(event, focused), facts: event => workCardFacts(event, focused),
  });
  bindEventSystemPages(line, cards);

  const askingSeen = newcomers(), looseSeen = newcomers();
  /** What was settled on the way: the line of matters tells it, this bar's own lists are of the things themselves. */
  let passed: WorkLineEvent[] = [];
  const adopt = (result: WorkLineDisplay) => { const before = events; events = new Map(result.events.filter(e => !e.along_the_way).map(e => [e.id, e])); passed = result.events.filter(e => e.along_the_way); issues = result.issues; return before; };
  const draw = (result: WorkLineDisplay, before = adopt(result)): boolean => {
    const drawn = lineDisplaySignature(result);
    if (drawn === shown) return false;
    const first = shown === ""; shown = drawn;
    list.draw(event => !first && !before.has(event.id));
    const unread = new Set(result.issues.map(issue => issue.source.provider_id)), waiting = result.events.filter(event => event.waiting);
    // What was put off, or behind another matter, is known: it neither comes while it is so nor again when it is back.
    const fresh = askingSeen.take(waiting.map(event => ({ id: event.id, provider: event.source.provider_id })), unread);
    const arrived = first ? [] : waiting.filter(event => fresh.has(event.id) && !putOffs.has(eventWaiting(event, tasks)) && !standsBehind(event));
    cardStack.paint(arrived[0]?.id);
    arrive(arrived.map(event => ({ subject: event.subject, title: event.title, surface: event.open?.surface ?? event.origin.surface })));
    return true;
  };
  /**
   * What began to wait for the person goes to the circle (T-27): out of the conversation or the plugin's page it came from, when that is what
   * the person has before them. Asked anywhere else, only the circle answers.
   */
  const arrive = (arrived: ReadonlyArray<{ subject: ActionSubject; title: string; surface?: string }>) => {
    if (!arrived.length) return;
    const flights = arrived.flatMap(({ subject, title, surface }) => {
      const from: UiTransferAnchor | undefined = !dialog.hidden ? keyOf(subject) === focused ? { kind: "assistant-composer" } : undefined : surface && inFront(surface) ? { kind: "plugin", plugin_id: surface } : undefined;
      return from ? [{ from, title }] : [];
    });
    if (!flights.length) craft()?.ask?.(state);
    for (const { from, title } of flights) requestTransfer({ from, to: { kind: "attention-stack" }, tone: "ask", snapshot: { title }, coalesceKey: `asks:${from.kind === "plugin" ? from.plugin_id : from.kind}` });
  };
  /** Tasks that ask for no event of the line. */
  const looseArrived = () => {
    const fresh = looseSeen.take(tasks.loose().map(task => ({ id: task.id, provider: task.source.provider_id })), tasks.unreadable());
    return looseTasks().filter(task => fresh.has(task.id));
  };
  const follow = () => {
    const front = host.front?.();
    if (!front || ("owner" in front && front.owner !== EVENT_PAGES)) return;
    const found = findFrontEvent(front, events);
    if (found) {
      const at = keyOf(found.subject), enteringItemPage = Boolean(activeItemId) && paged !== at;
      paged = at;
      if ((at !== focused || enteringItemPage) && at !== pressing) { list.show("info"); host.openEvent(pressOf(found, focused), true); }
    } else { if (paged && paged === focused) host.toNow(true); paged = ""; }
  };
  const restoreScopeLine = () => {
    lineStarted = undefined; knownAt = null; tasksState = "loading"; askingSeen.forget(); looseSeen.forget(); tasks.clear(); draw({ events: [], issues: [] }); shown = ""; checking("");
    const last = readCachedLine(cacheKey());
    if (last) { draw(last.line); knownAt = last.at; checking(last.at); }
  };
  bindScopeToggle(scopeGroup, () => { restoreScopeLine(); paintScopeToggle(scopeGroup, activeItemId); again(); });
  document.addEventListener("molis-work:place-changed", () => queueMicrotask(follow));
  bindWorkBarInteractions(host, id => events.get(id), tasks, cardStack, toLook, (pressed, from) => {
    if (from.closest("[data-work-pop]")) cardStack.close();
    openPressed(pressed, !from.closest("[data-work-lists]"));
  }, again, putOffs.back);
  document.addEventListener("molis-work:attention", event => {
    const { line: read, tasks: table, notifications, started, sequence, sources } = (event as CustomEvent<AttentionDetail>).detail;
    const putOffChanged = putOffs.take(notifications, started);
    const before = read ? adopt(read) : events, wasChecking = line.hasAttribute("data-checking");
    let enteredChecking = false;
    if (read) {
      if (!sources) lineStarted = started;
      checking(null, false); knownAt = new Date().toISOString();
      try { sessionStorage.setItem(cacheKey(), JSON.stringify({ at: knownAt, line: { events: read.events, issues: read.issues } })); } catch { /* tab convenience */ }
    } else if (read === null) { checking(knownAt ?? "", false); tasks.offline(knownAt ? format.date(knownAt, "time") : ""); enteredChecking = !wasChecking; }
    if (read && !followed) { followed = true; follow(); }
    const resumed = table ? tasks.offline(null) : false;
    if (table) tasksState = "ready";
    else if (table === null && tasksState === "loading") tasksState = "error";
    const tasksChanged = table ? tasks.take(table, started ?? 0, sequence, sources) : false;
    const lineDrawn = read ? draw(read, before) : false;
    const loose = table ? looseArrived() : [];
    if (loose.length) { cardStack.paint(`task:${loose[0]!.id}`); arrive(loose.map(task => ({ subject: task.subject, title: task.title, surface: task.open?.surface ?? task.origin.surface }))); }
    if (!lineDrawn && (putOffChanged || tasksChanged || resumed || (read && wasChecking) || enteredChecking)) {
      if (putOffChanged || tasksChanged || resumed || enteredChecking) list.draw();
      cardStack.paint();
    }
    if (read || table) cardStack.refresh();
    if (read && table && !tasks.unreadable().size) putOffs.release(!itemScope() && !issues.length, tasks.unread());
    cards.paint(); acceptance.refresh(); tellMatters();
  });
  document.addEventListener("molis-work:attention-unreachable", event => {
    const since = (event as CustomEvent<{ since?: string | null }>).detail?.since ?? knownAt;
    checking(since ?? ""); tasks.offline(since ? format.date(since, "time") : ""); list.draw();
    if (tasksState === "loading") { tasksState = "error"; tellMatters(); }
  });
  document.addEventListener("molis-work:work-item-changed", event => {
    const detail = (event as CustomEvent<{ item_id?: string | null; other_waiting?: number; task_items?: typeof taskItems; behind?: readonly string[]; turned?: readonly string[] }>).detail;
    const prevItem = activeItemId; activeItemId = detail?.item_id ?? null;
    otherItemsWaiting = typeof detail?.other_waiting === "number" ? detail.other_waiting : 0; taskItems = detail?.task_items ?? {};
    const stood = behind; behind = new Set(detail?.behind ?? []);
    if (prevItem !== activeItemId) {
      delete document.body.dataset.workLineScope; cards.setItem(activeItemId); paged = ""; pressing = ""; followed = false;
      try { focused = sessionStorage.getItem(focusKey()) ?? ""; } catch { focused = ""; }
      // Restoring the active matter can arrive after the open menu has already read the whole project.
      if (!lineIsWhole()) restoreScopeLine();
      queueMicrotask(follow); list.setParkedItem(activeItemId);
    }
    paintScopeToggle(scopeGroup, activeItemId); list.draw(); cardStack.paint();
    if (stood.size !== behind.size || [...stood].some(key => !behind.has(key))) tellMatters();
    // It was known all along and asked nothing of the person until now.
    const turned = new Set(detail?.turned ?? []), comes = (subject: ActionSubject) => turned.has(keyOf(subject));
    if (turned.size) {
      const arrived = [...waitingEvents().filter(event => [event.subject, ...tasks.asking(event.subject).map(task => task.subject)].some(comes)).map(event => ({ subject: event.subject, title: event.title, surface: event.open?.surface ?? event.origin.surface })),
        ...looseTasks().filter(task => comes(task.subject)).map(task => ({ subject: task.subject, title: task.title, surface: task.open?.surface ?? task.origin.surface }))];
      if (arrived.length) arrive(arrived);
      else craft()?.ask?.(state);
    }
  });
  const [waiting, goWaiting] = createWaitingLog(tasks, () => activeItemId, () => tasksState === "ready", id => events.get(id), openPressed);
  restoreScopeLine(); paintKey();
  const waitingStep = (step: Parameters<MattersLine["passOver"]>[0]) => waitingOf(step.subject, step.title, tasks.asking(step.subject), step.event && eventSaid(step.event));
  const matters: MattersLine = {
    read: () => ({ ...(lineStarted === undefined ? {} : { started: lineStarted }), events: [...events.values(), ...passed], tasks: tasks.all(), putOffs: putOffs.all(), state: tasksState }),
    stopped: () => waitingEvents().filter(event => !event.tasks.waiting).map(event => event.subject),
    quiet: () => [...askingEvents().filter(event => putOffs.has(eventWaiting(event, tasks))).flatMap(event => tasks.asking(event.subject)), ...tasks.loose().filter(task => putOffs.has(taskWaiting(task, tasks)))],
    // Matters are looked at as a whole: the line goes back to what it was read for when their page is out of view.
    whole(on) {
      const before = itemScope();
      if (on) document.body.dataset.workLineWhole = ""; else delete document.body.dataset.workLineWhole;
      paintScopeToggle(scopeGroup, activeItemId);
      if (before !== itemScope()) { restoreScopeLine(); again(); }
    },
    changed(run) { mattersListeners.add(run); return () => { mattersListeners.delete(run); }; },
    questions: list => tasks.asked(list),
    putOff: (step, from, within) => { void putOffs.later(waitingStep(step))(from, within, () => {}); },
    passOver: (step, until = NOTIFICATION_LATER_CHANGED) => putOffs.put(waitingStep(step), until),
    takeBack: putOffs.back,
  };
  return {
    matters,
    event(subject) { const found = eventOf(subject); return found ? { ...pressOf(found, focused), group: groupOf(found) } : null; },
    card: cards.mount, events: () => [...events.values()].map(ev => pressOf(ev, focused)),
    placed: task => renderPlacedReply(events, task), place: subject => tasks.place(subject), waiting, goWaiting,
    focus(subject) { focused = subject ? keyOf(subject) : ""; try { sessionStorage.setItem(focusKey(), focused); } catch { /* window only */ } pressing = ""; list.draw(); cardStack.paint(); },
    conversation(now) {
      if (now.unread && dialog.hidden) unread = true;
      paintKey(); cardStack.paint();
    },
  };
}
