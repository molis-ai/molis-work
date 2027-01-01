/**
 * The tasks behind the events (specs/work-line §2「后台任务在哪看」, §6; WLN-34～WLN-36), from the task table the page's one
 * attention read brings. A part of the work bar's bundle (work-bar.ts).
 */
import { dropNote, dropNotesOf, keepNote, noteKey } from "./decision-note.js";
import { taskStopped, workLineWindow, WORK_LINE_ASKING as ASKS, WORK_LINE_FAILED as FAILED } from "@molis-ai/molis-work-contracts/services/work-line";
import { BACKGROUND_TASK_DONE_STATES, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { StateRingState, UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { BackgroundTaskRow, BackgroundTasksReadResult, WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderButton, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPlaceMenu, renderTaskCard, renderTaskDecision, renderTaskRow, type TaskRowView } from "../work-line-parts.js";
import { acceptedAnswers, type AcceptedAnswers } from "./browser-utils.js";
import type { LineEventPress, WorkBarHost } from "./work-bar.js";
import { installTaskFloatShell, installWorkLineLayout } from "./work-line-layout.js";

export { ASKS, FAILED };

export interface SubtaskRef { parent: ActionSubject; key: string; subject?: ActionSubject; title: string; ring: StateRingState; step: string }

export interface TaskPanelLine {
  events(): Iterable<WorkLineEvent>;
  press(event: WorkLineEvent): LineEventPress;
  keyOf(subject: ActionSubject): string;
  hue: ReadonlyMap<string, string>;
  again(): void;
  repaint(): void;
  request: UiRequest;
  acceptance(slot: HTMLElement, target: { provider_id: string; subject: ActionSubject }): { update(): void; destroy(): void };
  subtasks(): readonly SubtaskRef[];
  itemName?(subject: ActionSubject, serves: readonly ActionSubject[]): string | undefined;
  /** The owner took the person's answer to one thing this task asked. */
  answered?(task: BackgroundTaskRow, role: "approve" | "revise" | "reject"): void;
}

function installDecisionAnswers(host: WorkBarHost, request: TaskPanelLine["request"], accepted: AcceptedAnswers, ports: { task(id: string | undefined): BackgroundTaskRow | undefined; repaint(): void; again(): void; failed(error: unknown): void; go(task: BackgroundTaskRow): void; answered?: TaskPanelLine["answered"] }) {
  let revising = "";
  const deciding = new Set<string>(), asked = (task: BackgroundTaskRow, id: string) => `${task.id}\n${id}`;
  const answer = (part: HTMLElement, target: Element) => {
    if (part.closest("[data-work-pop]") && part.closest("[data-work-line][data-checking]")) return;
    const task = ports.task(part.dataset.task), id = part.dataset.taskDecision ?? "";
    if (!task) return;
    const reviewVersion = part.hasAttribute("data-task-held-review") ? part.dataset.reviewVersion : undefined;
    const key = asked(task, id), root = part.closest<HTMLElement>("[data-event-card],[data-work-task-float],[data-work-pop],[data-matters-bound]") ?? document.body;
    const field = () => root.querySelector<HTMLTextAreaElement>(`[data-task-decision="${CSS.escape(id)}"][data-task="${CSS.escape(task.id)}"] [data-decision-note]`);
    const written = noteKey(part);
    const send = (role: string, note?: string) => {
      deciding.add(key); ports.repaint();
      void request(host.route("/api/mainline/tasks/decide"), { body: { source: task.source, subject: task.subject, decision: id, role,
        ...(reviewVersion ? { review_version: reviewVersion } : {}), ...(note ? { note } : {}) } })
        .then(() => { if (revising === key) revising = ""; accepted.accept(key, task.source); dropNote(written); ports.answered?.(task, role as "approve" | "revise" | "reject"); }).catch(ports.failed).finally(() => {
          deciding.delete(key); ports.repaint(); ports.again();
        });
    };
    const role = target.closest<HTMLElement>("[data-decision-answer]")?.dataset.decisionAnswer;
    if (role === "revise") { revising = key; ports.repaint(); field()?.focus(); }
    else if (role) send(role);
    else if (target.closest("[data-decision-cancel]")) { revising = ""; dropNote(written); ports.repaint(); }
    else if (target.closest("[data-decision-send]")) {
      const words = field(), note = words?.value.trim() ?? "";
      if (!note) { words?.setAttribute("aria-invalid", "true"); words?.focus(); return; }
      send("revise", note);
    } else if (target.closest("[data-decision-go]")) {
      // What the Assistant asks on a card of its own is answered in that conversation, often the very one in front: it comes up there, with its card in sight.
      if (task.open?.surface !== "assistant" || !task.open.id) { ports.go(task); return; }
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: task.open.id } }));
      document.querySelector(`[data-assistant-island] [data-review="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };
  return { answer, settled(task: string, id: string) { if (revising === `${task}\n${id}`) revising = ""; dropNotesOf(task, id); }, revising: (task: BackgroundTaskRow, id: string) => revising === asked(task, id), busy: (task: BackgroundTaskRow, id: string) => deciding.has(asked(task, id)) || accepted.has(asked(task, id)) };
}

function installDecisionKeys(close: () => boolean): void {
  const imeTail = createImeGuard();
  imeTail.bind(document);
  document.addEventListener("keydown", event => {
    const part = event.target instanceof Element ? event.target.closest("[data-decision-note]")?.closest("[data-task-decision]") : null;
    if (!part) return;
    if (imeTail.isActive(event)) {
      // Escape dismisses candidates. Leave its default action alone and keep it from closing the list.
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape" || event.key === "Enter" && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation();
      part.querySelector<HTMLElement>(event.key === "Escape" ? "[data-decision-cancel]" : "[data-decision-send]")?.click();
    }
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !imeTail.isActive(event) && !event.defaultPrevented && close()) {
      event.preventDefault(); event.stopPropagation();
    }
  });
}

function stopCommandKey(task: BackgroundTaskRow, command: BackgroundTaskRow["commands"][number]): string {
  return JSON.stringify([task.id, command.role, command.action, command.input]);
}

function installTaskStops(host: WorkBarHost, { request, again }: Pick<TaskPanelLine, "request" | "again">, accepted: AcceptedAnswers, repaint: () => void, failed: (error: unknown) => void) {
  const pending = new Set<string>();
  return {
    busy(task: BackgroundTaskRow): boolean {
      const command = task.commands.find(one => one.role === "stop");
      if (!command) return false;
      const key = stopCommandKey(task, command);
      return pending.has(key) || accepted.has(key);
    },
    stop(task: BackgroundTaskRow): void {
      const command = task.commands.find(one => one.role === "stop");
      if (!command) return;
      const key = stopCommandKey(task, command);
      if (pending.has(key) || accepted.has(key)) return;
      pending.add(key); repaint();
      void request(host.route("/api/mainline/tasks/command"), { body: { source: task.source, subject: task.subject, command } })
        .then(() => { accepted.accept(key, task.source); }).catch(failed).finally(() => { pending.delete(key); repaint(); again(); });
    },
  };
}

export interface WorkTasks {
  take(result: BackgroundTasksReadResult, started: number, sequence?: number, sources?: readonly BackgroundTaskRow["source"][]): boolean;
  /** Another scope is read from here on: nothing of the last one is known, and nothing in it was settled by that. */
  clear(): void;
  offline(since: string | null): boolean;
  place(subject: ActionSubject): void;
  rows(subject: ActionSubject): { html: string; includesEvent: boolean };
  unplaced(): string;
  decisions(subject: ActionSubject): { html: string; hasChanges: boolean };
  subjects(subject: ActionSubject): { provider_id: string; subject: ActionSubject }[];
  /** The tasks that ask the person for something: this one, when it is a task, and those that serve it. */
  asking(subject: ActionSubject): BackgroundTaskRow[];
  waiting(): { key: string; provider: string; title: string; event: WorkLineEvent }[];
  loose(): BackgroundTaskRow[];
  /** Under way for no event of the line, and asking nothing: what asks is in `loose`. */
  underWay(): BackgroundTaskRow[];
  /** What stands behind something named already: what can be done about its own task, and a row for each other task and each step handed on. */
  behind(of: ActionSubject | BackgroundTaskRow): { acts: string; rows: string };
  unreadable(): ReadonlySet<string>;
  /** The tasks, by id, whose own state could not be read this time. */
  unread(): string[];
  questions(of: ActionSubject | BackgroundTaskRow): { task: string; id: string; ask: string; answers: BackgroundTaskRow["decisions"][number]["answers"][number]["role"][]; hasChanges: boolean; busy: boolean }[];
  open(id: string): void;
  close(): boolean;
  all(): readonly BackgroundTaskRow[];
  /** The questions of these tasks as their card draws them; an answer given anywhere goes the one way. `blocked`: nothing can be answered now. */
  asked(list: readonly BackgroundTaskRow[], options?: { readonly keys?: boolean; readonly blocked?: boolean }): string;
}

const decisionHasChanges = (decision: BackgroundTaskRow["decisions"][number]) =>
  decision.changes.length > 0 || ("review_html" in decision && Boolean(decision.review_html));
const taskAsks: (task: BackgroundTaskRow) => boolean = taskStopped;
const taskWeight = (task: BackgroundTaskRow) => taskAsks(task) ? 0 : FAILED.has(task.state) ? 1 : 2;
const orderedTasks = (list: readonly BackgroundTaskRow[]) => [...list].sort((a, b) => taskWeight(a) - taskWeight(b) || b.updated_at.localeCompare(a.updated_at));
const taskEnded = (task: BackgroundTaskRow) => BACKGROUND_TASK_DONE_STATES.has(task.state);

function renderTaskCardView(
  task: BackgroundTaskRow, placing: boolean, allEvents: readonly WorkLineEvent[], event: WorkLineEvent | undefined,
  keyOf: TaskPanelLine["keyOf"], hue: ReadonlyMap<string, string>, decisionsHtml: string, stopBusy: boolean, offline: boolean,
): string {
  const own = task.serves.some(subject => keyOf(subject) === keyOf(task.subject));
  const button = (label: string, attrs: Record<string, string>) => renderButton({ variant: "secondary", size: "sm", label, attrs });
  const actions = placing
    ? renderPlaceMenu({ task: task.id, own, none: task.serves.length === 0,
        events: allEvents.filter(one => keyOf(one.subject) !== keyOf(task.subject)).map(one => ({ id: one.id, title: one.title, current: one === event && !own })) })
    : (task.commands.some(command => command.role === "stop") ? button(uiText.text("workbench.work-line.stop"), { "data-task-control": "stop", "data-task": task.id, ...(stopBusy || offline ? { disabled: "" } : {}) }) : "")
      + (event ? button(uiText.text("workbench.work-line.go-to-event"), { "data-task-event": task.id }) : "") + (task.open ? button(task.open.label, { "data-task-go": task.id }) : "");
  return renderTaskCard({ id: task.id, decisions: decisionsHtml, title: task.title, ring: task.state,
    state: [task.step?.text, ...task.details.map(one => one.text)].filter(Boolean).join(" · ") || (ASKS.has(task.state) ? uiText.text("workbench.work-line.waiting-for-you") : ""),
    owner: { name: task.origin.title, glyph: task.origin.icon as PluginIconName, hue: hue.get(task.origin.surface) ?? "" }, who: task.executor.label,
    serves: event?.title ?? uiText.text("workbench.work-line.no-event"), returnsTo: task.origin.title,
    steps: task.step ? [{ name: task.step.text, at: "current", ring: task.state, who: task.executor.label }] : [], actions });
}

function handleTasksClick(
  event: MouseEvent, host: WorkBarHost, line: TaskPanelLine,
  shell: ReturnType<typeof installTaskFloatShell>,
  state: [BackgroundTaskRow[], string, boolean], paintCard: () => void,
  answers: ReturnType<typeof installDecisionAnswers>, stops: ReturnType<typeof installTaskStops>,
  servedBy: (task: BackgroundTaskRow) => WorkLineEvent | undefined, eventById: (id: string) => WorkLineEvent | undefined,
  go: (task: BackgroundTaskRow) => void, open: (id: string) => void, failed: (error: unknown) => void,
): void {
  const target = event.target instanceof Element ? event.target : null;
  const decision = target?.closest<HTMLElement>("[data-task-decision]");
  if (decision && target) { answers.answer(decision, target); return; }
  const sub = target?.closest<HTMLElement>("[data-subtask-open]");
  if (sub && !target?.closest("[data-task-control]")) { host.dialog?.(true); host.openSubtask?.(sub.dataset.subtaskOpen ?? ""); return; }
  const float = shell.shown ? shell.root : null, tasks = state[0];
  const control = target?.closest<HTMLElement>("[data-task-control]"), opened = target?.closest<HTMLElement>("[data-task-open]");
  if ((control || opened) && !(float && target && float.contains(target))) {
    const on = tasks.find(one => one.id === (control?.dataset.task ?? opened?.dataset.taskOpen));
    if (!on) return;
    if (control?.dataset.taskControl === "stop") stops.stop(on); else if (control) go(on); else open(on.id);
    return;
  }
  if (!float) return;
  if (target?.closest("[data-work-task-float] [data-acceptance-open]") || target?.closest("[data-task-panel-close]")) { shell.hide(); return; }
  const path = event.composedPath();
  if (!target || !path.includes(float)) {
    if (!document.querySelector("dialog[open]") && !path.some(node => node instanceof Element && node.matches("[data-assistant-panel],[data-work-bar],[data-side-panel],dialog,[popover]"))) shell.hide();
    return;
  }
  const stop = target.closest<HTMLElement>('[data-task-control="stop"]'), task = tasks.find(one => one.id === (stop?.dataset.task ?? state[1]));
  if (!task) return;
  const to = target.closest<HTMLElement>("[data-place-to]"), served = servedBy(task);
  if (stop) stops.stop(task);
  else if (target.closest("[data-place-change]")) { state[2] = !state[2]; paintCard(); }
  else if (to) {
    const subject = eventById(to.dataset.placeEvent ?? "")?.subject;
    state[2] = false; paintCard();
    void line.request(host.route("/api/mainline/place"), { body: { task: task.subject, to: { kind: to.dataset.placeTo, ...(subject ? { subject } : {}) },
      window: workLineWindow() } }).catch(failed).finally(line.again);
  } else if (target.closest("[data-task-event]")) { if (served) { shell.hide(); host.openEvent(line.press(served)); } }
  else if (target.closest("[data-task-go]")) go(task);
}

export function installTasks(host: WorkBarHost, line: TaskPanelLine): WorkTasks {
  const { keyOf, hue, again, request } = line;
  const eventValues = () => [...line.events()], eventById = (id: string) => eventValues().find(one => one.id === id);
  const st: [BackgroundTaskRow[], string, boolean] = [[], "", false];
  let tasksShown = "", wanted = "", offlineSince: string | null = null;
  let accepting: { update(): void; destroy(): void } | undefined;
  let unread: ReadonlySet<string> = new Set();
  const rowOf = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-task-open="${CSS.escape(id)}"]`)].find(row => row.getClientRects().length);
  const shell = installTaskFloatShell({ dialog: "assistant-panel",
    shown() { again(); paintCard(); },
    hidden(content) {
      const was = st[1]; accepting?.destroy(); accepting = undefined;
      st[1] = ""; st[2] = false;
      if (!content && was) rowOf(was)?.focus({ preventScroll: true });
    },
    back() { if (st[1]) paintCard(); else shell.hide(); },
  });
  const accepted = acceptedAnswers();
  const failed = (error: unknown) => request.toast?.(document.querySelector("[data-toast]") as never, error);
  const repaint = () => { paintCard(); line.repaint(); };
  const go = (task: BackgroundTaskRow) => {
    if (!task.open) return;
    if (task.open.kind === "surface" || !task.open.id) host.openSurface(task.open.surface); else host.openItem(task.open.surface, task.open.id, task.open.title);
  };
  const stops = installTaskStops(host, line, accepted, repaint, failed);
  const answers = installDecisionAnswers(host, request, accepted, { task: id => st[0].find(one => one.id === id), repaint, again, failed, go, answered: line.answered });
  const decisionsOf = (list: readonly BackgroundTaskRow[], named: (task: BackgroundTaskRow) => boolean, { keys, blocked }: { readonly keys?: boolean; readonly blocked?: boolean } = {}) => {
    // Digits run on from one question to the next, so each names one answer of the card; writing words into one leaves the others theirs.
    let digit = 1;
    return list.flatMap(task => task.decisions.map(decision => { const from = digit; digit += decision.answers.length; return { task, decision, from }; })).map(({ task, decision, from }, at) => renderTaskDecision({ task: task.id, id: decision.id, ...(decision.reference ? { reference: { id: decision.reference.id, version: decision.reference.version } } : {}), ask: decision.ask, ...(decision.why ? { why: decision.why } : {}), ...(named(task) ? { from: task.title } : {}),
      changes: decision.changes, ...("review_html" in decision ? { reviewHtml: decision.review_html } : {}),
      answers: decision.answers.map(answer => answer.role), lead: at === 0, revising: answers.revising(task, decision.id), busy: blocked || answers.busy(task, decision.id), ...(keys ? { keysFrom: from } : {}) })).join("");
  };
  /** Every question seen in this scope that is not known to be settled, with whose it is. */
  const asking = new Map<string, { task: string; id: string; provider: string }>();
  /**
   * What was asked and is not any more is settled. It is not while that cannot be told: its source could not be read, or the task is listed but
   * its questions are not (it is unavailable, or waits without naming one).
   */
  const settle = (tasks: readonly BackgroundTaskRow[]) => {
    const now = new Map(tasks.map(task => [task.id, task]));
    for (const [key, one] of asking) {
      const task = now.get(one.task), untold = task ? task.state === "unavailable" || task.waiting && !task.decisions.length : unread.has(one.provider);
      if (untold || task?.decisions.some(each => each.id === one.id)) continue;
      asking.delete(key); answers.settled(one.task, one.id);
    }
    for (const task of tasks) for (const { id } of task.decisions) asking.set(`${task.id}\n${id}`, { task: task.id, id, provider: task.source.provider_id });
  };
  const servedBy = (task: BackgroundTaskRow) => task.serves.map(subject => eventValues().find(one => keyOf(one.subject) === keyOf(subject))).find(Boolean);
  const serving = (subject: ActionSubject) => st[0].filter(task => task.serves.some(one => keyOf(one) === keyOf(subject)));
  const row = (task: BackgroundTaskRow, level: 1 | 2 = 1): TaskRowView => {
    const item = line.itemName?.(task.subject, task.serves);
    return { id: task.id, title: task.title, ring: task.state, step: [task.step?.text, task.executor.label].filter(Boolean).join(" · "), level,
      ...(item ? { item } : {}), ...(taskEnded(task) ? { done: true } : {}),
      ...(offlineSince !== null && !taskEnded(task) ? { checking: true } : taskAsks(task) && task.open && !task.decisions.length ? { control: "decide" as const }
        : task.commands.some(command => command.role === "stop") ? { control: "stop" as const, busy: stops.busy(task) } : {}) };
  };
  const tree = (list: readonly BackgroundTaskRow[], named?: BackgroundTaskRow): string => {
    if (!list.length) return "";
    const at = new Map(list.map(task => [keyOf(task.subject), task]));
    const steps = new Map<string, SubtaskRef[]>(), inner = new Set<string>();
    for (const sub of line.subtasks()) {
      const parent = keyOf(sub.parent);
      if (!at.has(parent) || named && sub.subject && at.get(keyOf(sub.subject)) === named) continue;
      const parts = steps.get(parent) ?? [];
      parts.push(sub); steps.set(parent, parts);
      if (sub.subject) inner.add(keyOf(sub.subject));
    }
    const under = (task: BackgroundTaskRow): string => (steps.get(keyOf(task.subject)) ?? []).map(sub => {
      const child = sub.subject && at.get(keyOf(sub.subject));
      return child ? renderTaskRow({ ...row(child, 2), sub: sub.key }) + under(child)
        : renderTaskRow({ id: sub.key, sub: sub.key, title: sub.title, ring: sub.ring, step: sub.step, level: 2, ...(offlineSince !== null ? { checking: true } : {}) });
    }).join("");
    // A card names its own task already. Keep it in the tree so its steps are not also listed as separate tasks.
    const roots = list.filter(task => task !== named && !inner.has(keyOf(task.subject)));
    return (named ? under(named) : "") + orderedTasks(roots).map(task => renderTaskRow(row(task)) + under(task)).join("");
  };
  const paintCard = () => {
    const shown = st[0].find(task => task.id === st[1]);
    if (!shell.shown || !shell.root || shell.content) return;
    if (!shown) { if (st[1]) shell.hide(); return; }
    const on = shell.cards!;
    keepNote(on, () => { on.innerHTML = renderTaskCardView(shown, st[2], eventValues(), servedBy(shown), keyOf, hue, decisionsOf([shown], () => false), stops.busy(shown), offlineSince !== null); });
    installWorkLineLayout(document);
    accepting?.destroy(); accepting = undefined;
    const slot = shell.root.querySelector<HTMLElement>("[data-task-acceptance]");
    if (slot) { accepting = line.acceptance(slot, { provider_id: shown.source.provider_id, subject: shown.subject }); accepting.update(); }
  };
  const open = (id: string, menu = false) => {
    if (!st[0].some(task => task.id === id)) return;
    host.dialog?.(true); wanted = ""; st[1] = id; st[2] = menu;
    if (shell.shown) shell.back(); else shell.show();
    shell.root?.querySelector<HTMLElement>(menu ? "[data-place-to]" : "[data-task-panel-close]")?.focus({ preventScroll: true });
  };
  document.addEventListener("click", event => handleTasksClick(event, host, line, shell, st, paintCard, answers, stops, servedBy, eventById, go, open, failed));
  installDecisionKeys(() => { if (!shell.shown || document.querySelector("dialog[open]")) return false; shell.hide(); return true; });
  return {
    take(result, started, sequence, sources) {
      unread = new Set(result.issues.map(issue => issue.source.provider_id));
      const commandChanged = accepted.observe(result.issues, started, sequence, sources);
      // Also when the list reads as before: a source that could not be read then may say now that nothing is asked.
      settle(result.tasks);
      const next = JSON.stringify(result.tasks);
      if (next === tasksShown && !commandChanged) { wanted = ""; return false; }
      tasksShown = next; st[0] = result.tasks;
      const asked = wanted ? st[0].find(task => keyOf(task.subject) === wanted) : undefined;
      wanted = "";
      if (asked) open(asked.id, true); else paintCard();
      return true;
    },
    clear() { asking.clear(); tasksShown = ""; wanted = ""; unread = new Set(); st[0] = []; paintCard(); },
    offline(since) { if (since === offlineSince) return false; offlineSince = since; paintCard(); return true; },
    rows(subject) { const list = serving(subject); return { html: tree(list), includesEvent: list.some(task => keyOf(task.subject) === keyOf(subject)) }; },
    unplaced: () => tree(st[0].filter(task => !taskEnded(task) && !servedBy(task))),
    decisions: subject => { const list = orderedTasks(serving(subject)); return { html: decisionsOf(list, task => keyOf(task.subject) !== keyOf(subject)), hasChanges: list.some(task => task.decisions.some(decisionHasChanges)) }; },
    waiting: () => st[0].filter(taskAsks).flatMap(task => { const event = servedBy(task); return event ? [{ key: `${keyOf(task.subject)}|${task.decisions[0]?.id ?? ""}`, provider: task.source.provider_id, title: task.title, event }] : []; }),
    loose: () => orderedTasks(st[0].filter(task => taskAsks(task) && !taskEnded(task) && !servedBy(task))),
    underWay: () => orderedTasks(st[0].filter(task => !taskAsks(task) && !taskEnded(task) && !servedBy(task))),
    behind(of) {
      const list = "source" in of ? [of] : serving(of), key = keyOf("source" in of ? of.subject : of), own = list.find(task => keyOf(task.subject) === key);
      const button = (variant: "secondary" | "ghost", label: string, attrs: Record<string, string>) => renderButton({ variant, size: "sm", label, attrs });
      return { acts: (own?.commands.some(command => command.role === "stop") && !taskEnded(own)
        ? button("secondary", uiText.text("workbench.work-line.stop"), { "data-task-control": "stop", "data-task": own.id, ...(stops.busy(own) || offlineSince !== null ? { disabled: "" } : {}) }) : "")
        // An event opens its own page; how the work on it goes is on the task's card. A task by itself opens that card.
        + (own && !("source" in of) ? button("ghost", uiText.text("workbench.work-line.see-process"), { "data-task-open": own.id }) : ""),
        rows: tree(list, own) };
    },
    unreadable: () => unread,
    unread: () => st[0].filter(task => task.state === "unavailable").map(task => task.subject.id),
    questions: of => ("subject" in of ? [of] : orderedTasks(serving(of)).filter(taskAsks))
      .flatMap(task => task.decisions.map(decision => ({ task: task.id, id: decision.id, ask: decision.ask, answers: decision.answers.map(answer => answer.role), hasChanges: decisionHasChanges(decision), busy: answers.busy(task, decision.id) }))),
    asking: subject => st[0].filter(task => taskAsks(task) && !taskEnded(task) && [task.subject, ...task.serves].some(one => keyOf(one) === keyOf(subject))),
    subjects: subject => serving(subject).map(task => ({ provider_id: task.source.provider_id, subject: task.subject })),
    place(subject) { const now = st[0].find(task => keyOf(task.subject) === keyOf(subject)); if (now) open(now.id, true); else { wanted = keyOf(subject); again(); } },
    open: id => open(id), all: () => st[0], asked: (list, options) => decisionsOf(list, () => false, options),
    close() { if (!shell.shown) return false; shell.hide(); return true; },
  };
}
