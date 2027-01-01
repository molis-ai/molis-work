import { activeLeafSteps, hasRecord, verdictStands } from "../active-steps.js";
import {
  formatBoardProgressSummary,
  parseStepProgressPercent,
  planStepOf as stepOf,
  scopeRemovedStep as scopeRemoved,
  settledStep as settled,
  skippedStep as skipped,
  stepPointsBadge,
} from "../page/recovery-parts.js";
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { boardHand, keepHand, renderBoardFoot, renderBoardSaid, renderStepChange, renderStepWords, saidUnder, t as uiText, type BoardHand, type BoardNow } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, svgIcon as svg } from "@molis-ai/molis-work-plugin-sdk/browser";
import { isValidFibonacciStoryPoints } from "../active-steps.js";
import { stepActorText, el, type PlanEntry, type StepNode, type PagePorts, type Translate } from "./dom.js";
import { stepReportNote } from "../step-report.js";

/** The round the progress belongs to, as far as the card reads it. */
export interface ProgressRun {
  readonly ref: { readonly run_id: string };
  readonly phase: string;
  readonly frozen?: { readonly role_id?: string; readonly character?: { readonly title?: string } };
}

export interface ProgressPorts extends Pick<PagePorts, "lifetime" | "translate" | "current" | "status" | "refresh"> {
  /** The conversation's board as it is followed, none while it takes no changes: the card's steps are cells on it, and the person's hand is the board's own. */
  readonly tasks: () => readonly AgentBoardTask[] | undefined;
  /** How the conversation stands, where the card is on show. */
  readonly now: () => BoardNow;
  readonly change: (change: AgentBoardChange) => Promise<AgentBoardChangeResult>;
  readonly goOn: () => unknown;
  /** Draws the card again where it is on show. */
  readonly redraw: () => void;
  /** Opens the record of a step. */
  readonly openStep: (task: string) => void;
  /** The words of the person a step was added on, and the way to them, while the conversation shows them. */
  readonly source: (task: AgentBoardTask) => { readonly text: string; open(): void } | undefined;
  /** A step state in the page's word. */
  readonly word: (state: string) => string;
  /** The name of a round's role, when the page knows the role. */
  readonly roleLabel: (roleId: string) => string | undefined;
}

export interface PlanProgress {
  /** The card of a round's plan graph, or null when the round has none. */
  render(run: ProgressRun, entry: PlanEntry | undefined, live: boolean, latest?: boolean): HTMLElement | null;
}

/** An input of the inline form: its name, placeholder, starting text and whether it may be left empty. Nothing typed is cut. */
type FormField = readonly [name: string, placeholder: string, value?: string, optional?: boolean];

type Board = NonNullable<PlanEntry["board"]>;

/** Everything one drawing of the card shares. */
interface Drawing {
  readonly ports: ProgressPorts;
  readonly card: HTMLElement;
  readonly run: ProgressRun;
  readonly entry: PlanEntry;
  readonly board: Board;
  readonly editable: boolean;
  /** Who runs the plan's steps by default: the Character, the role, or "Agent". */
  readonly who: string;
  readonly change: (change: AgentBoardChange) => Promise<void>;
  readonly hand: BoardHand;
}

const MARK: Readonly<Record<string, string>> = { succeeded: "done", running: "running", failed: "failed", blocked: "blocked", cancelled: "cancelled", ready: "ready", "not-started": "waiting" };
const TONE: Readonly<Record<string, string>> = { succeeded: "done", running: "progress", failed: "blocked", blocked: "blocked", cancelled: "quiet", ready: "ready", "not-started": "idle" };
const WAITING = ["not-started", "ready"];

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => {
  const date = new Date(ms);
  return pad(date.getHours()) + ":" + pad(date.getMinutes());
};
const hueOf = (text: string) => {
  let hue = 0;
  for (const char of text) hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return hue;
};

/** A plan's step by its id on the conversation's board, and the cell that is doing it now: a step run again is a new one there. */
const cellOf = (board: Board, node: StepNode) => `plan-${board.plan}.${node.id}`;
const taskOf = (d: Pick<Drawing, "ports" | "board">, node: StepNode) =>
  d.ports.tasks()?.filter(task => task.id === cellOf(d.board, node) || task.id.startsWith(`plan-${d.board.plan}.rerun--${node.id}--`)).at(-1);

/** Only a successful reply to this exact form can close it. Retyping the same text is still another edit. */
const submitting = new WeakMap<HTMLElement, { box: HTMLFormElement; edited: boolean }>();

/** Sends one change of the board, then reads the session again. */
async function send(ports: ProgressPorts, card: HTMLElement, change: AgentBoardChange) {
  const { lifetime, current, status, refresh } = ports, id = current(), form = submitting.get(card);
  if (card.dataset.busy === "true") return;
  card.dataset.busy = "true";
  try {
    const { told } = await ports.change(change);
    if (!lifetime.alive || id !== current()) return;
    const same = form && form.box === card.querySelector(".coding-plan-form");
    if (same && !form.edited) {
      form.box.remove();
      delete card.dataset.editing;
    }
    const saved = uiText.text(told ? "common.board.told" : "common.board.saved");
    status(same && form.edited ? saved + " " + uiText.text("common.board.newer") : saved);
  } catch (error) {
    if (lifetime.alive && id === current()) status({ error });
  } finally {
    if (form) submitting.delete(card);
    delete card.dataset.busy;
    card.dataset.signature = "";
    const button = card.querySelector(".coding-plan-form")?.querySelector<HTMLButtonElement>("[type=submit]");
    if (button) button.disabled = false;
    if (lifetime.alive && id === current()) await refresh();
  }
}

/** One inline form at a time, placed under the step it acts on. */
function openForm(ports: ProgressPorts, card: HTMLElement, row: HTMLElement, fields: readonly FormField[], submit: (values: string[]) => Promise<void>, label: string) {
  const { lifetime } = ports;
  card.querySelector(".coding-plan-form")?.remove();
  card.dataset.editing = "true";
  const box = el("form", "", "coding-plan-form");
  const inputs = fields.map(([name, placeholder, value, optional]) => {
    const input = el("input", "", "mw-input");
    input.name = name;
    input.placeholder = placeholder;
    input.required = !optional;
    input.value = value || "";
    lifetime.listen(input, "input", () => {
      const request = submitting.get(card);
      if (request?.box === box) request.edited = true;
    });
    box.append(input);
    return input;
  });
  const actions = el("div", "", "coding-plan-form-actions"), cancel = el("button", uiText.text("coding.board.cancel"), "mw-btn mw-btn--ghost"), ok = el("button", label, "mw-btn mw-btn--primary");
  cancel.type = "button";
  ok.type = "submit";
  ok.disabled = card.dataset.busy === "true";
  actions.append(cancel, ok);
  box.append(actions);
  const close = () => {
    box.remove();
    delete card.dataset.editing;
  };
  lifetime.listen(cancel, "click", close);
  lifetime.listen(box, "keydown", event => {
    if (event instanceof KeyboardEvent && event.key === "Escape" && !composing(event)) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  lifetime.listen(box, "submit", event => {
    event.preventDefault();
    if (ok.disabled || inputs.some((input, idx) => !fields[idx]?.[3] && !input.value.trim())) return;
    ok.disabled = true;
    const request = { box, edited: false };
    submitting.set(card, request);
    void submit(inputs.map(input => input.value.trim())).finally(() => {
      if (submitting.get(card) === request) {
        submitting.delete(card);
        ok.disabled = false;
      }
    });
  });
  row.after(box);
  inputs[0]?.focus();
}

/** The step's state: the verdict when the person has given one, else what the graph says. */
function stateMark(d: Drawing, node: StepNode, decided: string | null) {
  const { ports, run } = d, { word } = ports;
  const removed = scopeRemoved(node);
  const unknownOutcome = Boolean(node.unknown_outcome);
  const state = el("span", "", "coding-board-state coding-plan-state");
  state.dataset.tone = decided === "accepted" ? "accepted" : decided === "needs-work" || unknownOutcome ? "attention" : skipped(node) || removed ? "quiet" : TONE[node.state] || "idle";
  const running = node.owner?.kind === "person" ? "running" : ({ paused: "paused", pausing: "paused", "awaiting-input": "answer", "awaiting-review": "approval" } as Readonly<Record<string, string>>)[run.phase] || "running";
  state.dataset.mwState = decided === "accepted" ? "done" : decided === "needs-work" ? "blocked" : unknownOutcome ? "verify" : skipped(node) || removed ? "cancelled" : node.state === "running" ? running : MARK[node.state] || "idle";
  const yours = node.owner?.kind === "person" && ["succeeded", "failed"].includes(node.state);
  state.append(el("span", decided === "accepted" ? uiText.text("coding.board.state.accepted") : decided === "needs-work" ? uiText.text("coding.board.state.needs-work") : removed ? uiText.text("coding.board.state.removed") : unknownOutcome ? uiText.text("coding.board.state.unknown-outcome") : skipped(node) ? uiText.text("coding.plan.you-skipped") : yours ? (node.state === "succeeded" ? uiText.text("coding.board.state.you-done") : uiText.text("coding.board.state.you-failed")) : word(node.state)));
  if (decided) state.dataset.verdict = decided;
  return state;
}

/** What the step waits for, as a chip. */
function depsChip(d: Drawing, node: StepNode) {
  const deps = (node.depends_on || []).map(id => d.board.nodes.find(other => other.id === id)).filter((dep): dep is StepNode => Boolean(dep));
  const waiting = deps.filter(dep => !settled(dep)), stuck = waiting.filter(dep => ["failed", "blocked"].includes(dep.state));
  const chip = el("span", "", "coding-board-deps " + (!deps.length ? "is-empty" : stuck.length ? "is-blocked" : waiting.length ? "is-waiting" : "is-ready"));
  if (deps.length) {
    chip.textContent = uiText.text("coding.board.deps", { count: deps.length }) + " · " + (stuck.length ? uiText.text("coding.board.deps-blocked", { count: stuck.length }) : waiting.length ? uiText.text("coding.board.deps-waiting", { count: waiting.length }) : uiText.text("coding.board.deps-ready"));
    chip.title = deps.map(dep => stepOf(d.entry.plan, dep).title).join("\n");
  }
  return chip;
}

/** When the step last moved, and who holds it: this session (its executor), a subtask, you, or no one. */
function stepMeta(d: Drawing, node: StepNode) {
  const readText = d.ports.translate, holder = node.owner;
  const name = !holder || holder.kind === "session" ? d.who : stepActorText(readText, holder);
  const last = node.reports.at(-1);
  const meta = el("span", "", "coding-board-meta"), time = el("time", last?.at_ms !== undefined ? clock(last.at_ms) : "", "coding-board-time" + (node.reports.length ? "" : " is-empty"));
  const avatar = el("span", holder?.kind === "none" ? "" : Array.from(name)[0] ?? "", "coding-board-avatar" + (holder?.kind === "none" ? " is-unknown" : ""));
  if (holder?.kind === "none") avatar.innerHTML = svg("user");
  else avatar.style.setProperty("--board-avatar-hue", String(holder && holder.kind !== "session" ? hueOf(name) : hueOf(d.who)));
  avatar.title = uiText.text("coding.board.holder", { holder: holder ? (holder.kind === "session" ? uiText.text("coding.board.this-session") + " · " + d.who : stepActorText(readText, holder)) : d.who }) + (holder?.expired ? " · " + uiText.text("coding.board.expired") : "");
  avatar.setAttribute("aria-label", avatar.title);
  meta.append(time, avatar);
  return meta;
}

/** The step's title, a button once it has a record to open, with where it came from. */
function stepLead(d: Drawing, node: StepNode, index: number, step: { readonly title: string; readonly acceptance?: string }) {
  const { lifetime, openStep } = d.ports, task = taskOf(d, node), opens = !d.ports.tasks() || hasRecord(task);
  const lead = el("span", "", "coding-board-lead"), main = el(opens ? "button" : "span", "", "coding-board-node coding-plan-title");
  if (main instanceof HTMLButtonElement) main.type = "button";
  const report = node.reports.at(-1), note = report && stepReportNote(report);
  main.title = (step.acceptance ? uiText.text("coding.board.acceptance", { acceptance: step.acceptance }) : "") + (note ? "\n" + uiText.text("coding.board.last-report", { report: note }) : "") || uiText.text("coding.plan.open-step");
  const name = el("strong", step.title);
  name.dataset.insertedLabel = uiText.text("coding.plan.you-inserted");
  main.append(el("span", node.inserted ? uiText.text("coding.board.inserted") : "S" + (index + 1), "coding-board-key"), name);
  if (opens) lifetime.listen(main, "click", () => openStep(task?.id ?? cellOf(d.board, node)));
  lead.append(el("span", "", "coding-board-guide"), main);
  const pts = stepPointsBadge(d.board.nodes, node, d.entry.plan);
  if (!pts.pending || d.board.nodes.some(other => other.story_points !== undefined)) {
    const badge = el("span", pts.text, "coding-plan-points");
    badge.title = pts.title;
    if (pts.pending) badge.dataset.pending = "true";
    lead.append(badge);
  }
  const source = task && d.ports.source(task);
  if (source) {
    const link = el("button", source.text, "mw-btn mw-btn--sm mw-btn--link");
    link.type = "button";
    lifetime.listen(link, "click", () => source.open());
    lead.append(link);
  }
  return lead;
}

/** The controls a person has on a step in its state: what any step of a board takes opens under it, and beside that what only a plan's does. */
function stepTools(d: Drawing, row: HTMLElement, node: StepNode, title: string) {
  const { ports, card, change } = d, { lifetime } = ports, cell = cellOf(d.board, node), task = taskOf(d, node);
  const tools = el("span", "", "coding-board-tools coding-plan-tools");
  /** One without an action of its own is heard by the board's own changes (`boardHand`). */
  const tool = (label: string, icon: string, action?: () => void) => {
    const button = el("button", "", "mw-btn mw-btn--ghost mw-btn--icon-only");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", uiText.text("common.punctuation.label-value", { label, value: title }));
    button.innerHTML = svg(icon);
    if (action) lifetime.listen(button, "click", action);
    tools.append(button);
    return button;
  };
  const form = (fields: readonly FormField[], submit: (values: string[]) => Promise<void>, label: string) => openForm(ports, card, row, fields, submit, label);
  if (task?.changeable) Object.assign(tool(uiText.text("common.board.change"), "edit").dataset, { task: task.id, stepChange: "" });
  if (node.unknown_outcome) {
    tool(uiText.text("coding.board.reconcile-confirm"), "check", () => form([["note", uiText.text("coding.board.reconcile-confirm-note"), "", true]], ([note]) => change({ kind: "reconcile", node: cell, action: "confirm-done", note: note ?? "" }), uiText.text("coding.board.reconcile-confirm")));
    tool(uiText.text("coding.board.reconcile-rerun"), "undo", () => form([["note", uiText.text("coding.board.reconcile-rerun-note"), "", true]], ([note]) => change({ kind: "reconcile", node: cell, action: "rerun", note: note ?? "" }), uiText.text("coding.board.reconcile-rerun")));
  }
  const waiting = WAITING.includes(node.state);
  if (node.state === "blocked") tool(uiText.text("coding.board.decide"), "edit", () => form([["note", uiText.text("coding.plan.decide-note"), "", true]], ([note]) => change({ kind: "unblock", node: cell, note: note ?? "" }), uiText.text("coding.board.decide-ok")));
  if (waiting || node.state === "blocked" || node.state === "failed") tool(node.state === "failed" ? uiText.text("coding.board.pass-over") : uiText.text("coding.board.skip"), "minus", () => form([["reason", uiText.text("coding.board.skip-reason"), "", true]], ([reason]) => change({ kind: "skip", node: cell, reason: reason ?? "" }), uiText.text("coding.board.skip")));
  if (node.state !== "cancelled") {
    tool(uiText.text("coding.board.estimate"), "edit", () => form([["points", uiText.text("coding.board.estimate-points"), typeof node.story_points === "number" ? String(node.story_points) : "", true], ["reason", uiText.text("coding.board.estimate-reason"), node.estimate_reason || "", true]], async ([pts, reason]) => {
      const cleaned = (pts ?? "").trim();
      if (!cleaned || cleaned === "0" || cleaned === "-") {
        await change({ kind: "estimate", node: cell, story_points: null, ...(reason ? { reason } : {}) });
        return;
      }
      const parsed = Number(cleaned);
      if (!isValidFibonacciStoryPoints(parsed)) {
        ports.status(uiText.text("coding.server.plan-story-points"), true);
        return;
      }
      await change({ kind: "estimate", node: cell, story_points: parsed, ...(reason ? { reason } : {}) });
    }, uiText.text("coding.board.estimate-ok")));
    if (node.state !== "succeeded") {
      const initPct = node.progress !== undefined ? String(Math.round(node.progress * 100)) : "";
      tool(uiText.text("coding.board.progress-edit"), "edit", () => form([["percent", uiText.text("coding.board.progress-percent"), initPct], ["basis", uiText.text("coding.board.progress-basis-input"), node.progress_basis || "", true]], async ([pctText, basis]) => {
        const fraction = parseStepProgressPercent(pctText ?? "");
        if (fraction === null) {
          ports.status(uiText.text("coding.board.progress-percent"), true);
          return;
        }
        await change({ kind: "progress", node: cell, progress: fraction, basis: basis ?? "" });
      }, uiText.text("coding.board.progress-save")));
      if (node.state === "failed") tool(uiText.text("common.board.remove"), "x", () => void change({ kind: "remove", node: cell }));
    }
  }
  return tools;
}

/** A row in the TaskBoard's grammar: state, prerequisites, when it last moved and who is doing it. */
function stepRow(d: Drawing, node: StepNode, index: number) {
  const { entry } = d, step = stepOf(entry.plan, node), row = el("li", "", "coding-board-item coding-plan-step");
  row.dataset.state = skipped(node) ? "skipped" : node.state;
  row.dataset.step = node.id;
  if (node.inserted) row.dataset.inserted = "true";
  const verdict = entry.verdicts?.[node.id], decided = verdict && verdictStands(verdict, node) ? verdict.status : null;
  const line = el("div", "", "coding-board-entry");
  line.append(stepLead(d, node, index, step), stateMark(d, node, decided), depsChip(d, node), stepMeta(d, node));
  row.append(line);
  if (d.editable) {
    line.append(stepTools(d, row, node, step.title));
    const task = taskOf(d, node);
    // The card's own row keeps the step's title; its words are written in a line of the board's right under it, then what else can change.
    if (task?.changeable && d.hand.at === task.id) {
      const words = el("div", "", "mw-task-line");
      words.dataset.step = task.id;
      words.innerHTML = renderStepWords(task, d.hand.words);
      row.append(words);
      row.insertAdjacentHTML("beforeend", renderStepChange(task, d.ports.tasks()!, 0, d.hand));
    }
    if (task && saidUnder(d.hand, d.ports.tasks()!) === task.id) row.insertAdjacentHTML("beforeend", renderBoardSaid(d.hand, d.ports.tasks()!, 0));
  }
  return row;
}

function drawHead(_L: Translate, card: HTMLElement, entry: PlanEntry, board: Board) {
  const activeLeaves = activeLeafSteps(board.nodes), total = activeLeaves.length, done = activeLeaves.filter(settled).length;
  const weighted = formatBoardProgressSummary(board.progress_summary, board.nodes);
  const head = el("header", "", "coding-plan-head");
  head.innerHTML = svg("list");
  head.append(el("strong", entry.plan?.content.title || uiText.text("coding.plan.this-turn")), el("span", uiText.text("coding.board.steps-done", { done, total }), "coding-plan-count"));
  if (weighted) head.append(el("span", weighted, "coding-plan-weighted"));
  head.append(el("span", entry.revision ? uiText.text("coding.board.plan-revision", { revision: entry.revision }) : "", "coding-plan-revision"));
  card.append(head);
}

/** Draws the card again at once, whatever it was drawn from. */
function again({ ports, card }: Pick<Drawing, "ports" | "card">) {
  card.dataset.signature = "";
  delete card.dataset.editing;
  ports.redraw();
}

/** What the person can write in the changes of a step, or of a new one. */
const fields = (card: HTMLElement) => [...card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(".mw-step-words textarea, .mw-step-change input")];

/** The card of the running plan, in the conversation. */
function drawCard(ports: ProgressPorts, card: HTMLElement, hand: BoardHand, run: ProgressRun, entry: PlanEntry, board: Board, live: boolean, latest: boolean) {
  const readText = ports.translate, before = card.dataset.hand === (hand.at ?? "") ? fields(card).map(one => ({ name: one.name, value: one.value, held: one === document.activeElement })) : [];
  card.dataset.hand = hand.at ?? "";
  delete card.dataset.composing;
  card.replaceChildren();
  drawHead(readText, card, entry, board);
  // The latest round's unfinished graph stays open to change after the round ends: a blocked step is decided, a
  // step skipped or added, and "继续计划" carries on from the graph as changed.
  const hasUnknown = board.nodes.some(node => node.unknown_outcome);
  const editable = (live || latest) && (!board.terminal || hasUnknown), list = el("ul", "", "coding-board-tree coding-board--compact coding-plan-steps");
  card.dataset.live = String(Boolean(live));
  const role = run.frozen?.role_id ? ports.roleLabel(run.frozen.role_id) : undefined, who = run.frozen?.character?.title || role || "Agent";
  const d: Drawing = { ports, card, run, entry, board, editable, who, hand, change: change => send(ports, card, change) };
  board.nodes.forEach((node, index) => list.append(stepRow(d, node, index)));
  card.append(list);
  if (editable && !board.terminal && ports.tasks()) card.insertAdjacentHTML("beforeend", `<div class="mw-tasks">${renderBoardFoot(hand, ports.tasks()!)}</div>`);
  // What was being written in the changes is there again, with the keyboard still in it.
  for (const field of fields(card)) {
    const was = before.find(one => one.name === field.name);
    if (was) { field.value = was.value; if (was.held) field.focus({ preventScroll: true }); }
  }
  card.append(el("p", editable ? (live ? uiText.text("coding.plan.foot.live") : uiText.text("coding.plan.foot.ended")) : uiText.text("coding.plan.foot.fixed"), "coding-plan-foot"));
}

/**
 * The running plan, in the conversation: every step of the round's own graph with its reported state, the changes any step of the board
 * takes (the same part, board-hand.ts) and what only a plan's step has: points, progress and a decision. Each control is one board
 * operation through the Host; the card never infers a step's state from the model's prose.
 */
export function planProgress(ports: ProgressPorts): PlanProgress {
  const hands = new WeakMap<HTMLElement, BoardHand>();
  const take = (card: HTMLElement) => {
    const hand: BoardHand = {}, { lifetime } = ports;
    const changes = boardHand(card, hand, { goOn: ports.goOn, redraw: () => again({ ports, card }), explain: error => molisWorkRequest.text(error),
      change: async change => { const result = await ports.change(change); void ports.refresh(); return result; } });
    lifetime.listen(card, "click", event => changes.click(event));
    lifetime.listen(card, "submit", event => changes.submit(event));
    lifetime.listen(card, "keydown", event => changes.keydown(event as KeyboardEvent));
    lifetime.listen(card, "compositionstart", () => { card.dataset.composing = "true"; });
    lifetime.listen(card, "compositionend", () => { delete card.dataset.composing; });
    // A choice's menu that is open would close when the card is drawn anew: the card holds still under it and catches up once it closes.
    lifetime.listen(card, "toggle", event => { if ((event as ToggleEvent).newState === "closed" && (event.target as Element).classList.contains("mw-anchored-menu")) lifetime.timeout(ports.redraw, 0); }, { capture: true });
    // The card held still while the person wrote catches up once they leave the field. A press on one of its buttons goes first: drawn anew
    // under the pointer, the button would not hear it.
    lifetime.listen(card, "focusout", () => {
      const draw = () => { lifetime.timeout(ports.redraw, 0); };
      if (card.matches(":active")) lifetime.listen(window, "pointerup", draw, { once: true }); else draw();
    });
    hands.set(card, hand);
  };
  return {
    render(run, entry, live, latest = false) {
      const board = entry?.board;
      if (!entry || !board) return null;
      let card = document.querySelector<HTMLElement>('[data-coding-plan-progress="' + CSS.escape(run.ref.run_id) + '"]');
      if (!card) {
        card = el("section", "", "coding-plan-progress");
        card.dataset.codingPlanProgress = run.ref.run_id;
        card.setAttribute("aria-label", uiText.text("coding.plan.progress"));
        take(card);
      }
      // Never rebuild under the person's hands: what they are writing keeps the card as it is until they finish, unless its step can no longer
      // be changed. A field they have written nothing in does not.
      const hand = hands.get(card)!;
      keepHand(card, hand, ports.tasks(), ports.now());
      const signature = JSON.stringify([board.version, board.terminal, board.progress_summary, board.nodes.map(node => [node.id, node.state, node.skipped, node.unknown_outcome, node.scope_removed, node.story_points, node.progress]), live, latest, run.phase, entry.verdicts, ports.tasks()?.map(task => [task.id, task.changeable, hasRecord(task)]), hand.at, hand.on, hand.over, hand.now?.goesOn, hand.said?.text]);
      const writing = card.dataset.signature && card.dataset.hand === (hand.at ?? "") && fields(card).some(field => field === document.activeElement && (card.dataset.composing === "true" || field.value !== field.defaultValue));
      if (writing || card.dataset.signature && card.querySelector(".mw-anchored-menu:popover-open") || card.dataset.editing === "true" || card.dataset.busy === "true" || card.dataset.signature === signature) return card;
      card.setAttribute("aria-label", uiText.text("coding.plan.progress"));
      card.dataset.signature = signature;
      drawCard(ports, card, hand, run, entry, board, live, latest);
      return card;
    },
  };
}

