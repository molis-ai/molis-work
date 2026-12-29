/// <reference lib="dom" />
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardStepWork, AgentBoardTask, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AttrValue, escapeHtml, renderAttrs } from "./html.js";
import { renderButton } from "./state-ring.js";
import { format, t } from "#ui-text";

/**
 * The person's hand on a conversation's board (115-2A), the same on every page that shows one: pressing a step nobody has begun opens its
 * changes right under it, and a new step is written at the end of the list. Each change goes out at once and the board as followed shows
 * what came of it; nothing here keeps a copy of a step.
 */
export interface BoardHand {
  /** The step whose changes are open, or `NEW_STEP` while a new one is being written. */
  at?: string;
  /** The words being written there, kept for when their form is drawn anew: a step that turned out to have begun, a connection cut meanwhile. */
  words?: string;
  said?: { readonly text: string; readonly problem?: true };
  /** The step the last change was about: what came of it, and the way to go on, stand right under it. `NEW_STEP`, or one that is over by now: after the last step. */
  on?: string;
  /** What the page last said of the conversation (`keepHand`). */
  now?: BoardNow;
  /** The last change found nothing running: the AI goes on when the person says so. The round the page still showed then, `""` for none: that one is over, whether or not the page has heard. */
  over?: string;
  busy?: true;
}

/** What a page knows of the conversation whose board it draws. */
export interface BoardNow {
  /** The round it shows under way. */
  readonly round?: string;
  /** Where the AI is let go on. `there`: what the person sees beside the board has its own press for it. `here`: nothing runs or waits, and nothing beside the board has one. */
  readonly goesOn?: "there" | "here";
}

// Board listeners may make a fresh controller on every event. The pending form belongs to this board and opening only.
interface PendingChange { hand: BoardHand; moved?: boolean }
const pending = /* @__PURE__ */ new WeakMap<HTMLElement, PendingChange>();
const replaced = /* @__PURE__ */ new WeakMap<BoardHand, string>();
const NEW_STEP = "+";
const ENDED: ReadonlySet<AgentBoardTask["state"]> = /* @__PURE__ */ new Set(["done", "failed", "skipped"]);

const option = (value: string, label: string, chosen: boolean, more = "") => `<option value="${escapeHtml(value)}"${chosen ? " selected" : ""}${more}>${escapeHtml(label)}</option>`;
const choice = (part: string, label: string, options: string) =>
  `<label class="mw-step-change__${part}"><span>${escapeHtml(label)}</span><select class="mw-select mw-select--sm" data-mw-select-skip="true" data-step-${part}>${options}</select></label>`;
const words = (value: string, label: string, ok: string, attrs: Record<string, AttrValue>) =>
  `<form class="mw-step-change__words"${renderAttrs(attrs)}><textarea class="mw-textarea" rows="1" data-fit name="words" required aria-label="${escapeHtml(label)}" placeholder="${escapeHtml(label)}">${escapeHtml(value)}</textarea>${renderButton({ label: ok, type: "submit", variant: "secondary", size: "sm" })}</form>`;

/** What can be changed of one step: its words (`writing`: as the person has them so far), what comes first, who does it, or that it is done at all. */
export function renderStepChange(task: AgentBoardTask, tasks: readonly AgentBoardTask[], depth: number, writing = task.title): string {
  const known = new Map(tasks.map(one => [one.id, one])), first = (task.after ?? []).flatMap(id => { const one = known.get(id); return one && one.state !== "done" ? [one] : []; });
  const parents = new Set(tasks.map(one => one.parent)), mine = task.holder?.kind === "person";
  // A followed session never ends, and a step that holds others is a heading: neither is something to come after.
  const before = tasks.filter(one => one.id !== task.id && !ENDED.has(one.state) && !parents.has(one.id) && one.holder?.kind !== "external");
  const waits = first.length === 1 ? first[0]!.id : "";
  const order = (first.length > 1 || waits && !before.some(one => one.id === waits) ? option("\n", t.text("common.board.order-several", { steps: format.list.text(first.map(one => one.title)) }), true, " disabled") : "")
    + option("", t.text("common.board.order-free"), first.length === 0) + before.map(one => option(one.id, t.text("common.board.order-after", { title: one.title }), one.id === waits)).join("");
  const who = (task.holder?.kind === "role" ? option("\n", t.text("common.board.who-role"), true, " disabled") : "")
    + option("session", t.text("common.board.who-ai"), !mine && task.holder?.kind !== "role") + option("me", t.text("common.board.who-me"), mine);
  const act = (label: string, attrs: Record<string, AttrValue>) => renderButton({ label, variant: "ghost", size: "sm", attrs });
  return `<div class="mw-step-change" data-task="${escapeHtml(task.id)}/change" data-step="${escapeHtml(task.id)}" role="group" aria-label="${escapeHtml(t.text("common.board.change-of", { title: task.title }))}"${depth ? ` style="--depth:${depth}"` : ""}>`
    + words(writing, t.text("common.board.words"), t.text("common.board.words-ok"), { "data-step-words": "" })
    + choice("order", t.text("common.board.order"), order) + choice("who", t.text("common.board.who"), who)
    + (mine && !first.length ? `<input class="mw-input mw-step-change__note" type="text" name="note" data-step-note placeholder="${escapeHtml(t.text("common.board.note"))}" aria-label="${escapeHtml(t.text("common.board.note"))}">` : "")
    + `<div class="mw-step-change__acts">${mine && !first.length ? act(t.text("common.board.done"), { "data-step-result": "succeeded" }) + act(t.text("common.board.not-done"), { "data-step-result": "failed" }) : ""}${act(t.text("common.board.remove"), { "data-step-remove": "" })}</div></div>`;
}

/** Whether 「接着做」 has something to go on with: a step the AI can begin, and none under way. Not when all that is left waits for the person first. */
export function boardGoesOn(tasks: readonly AgentBoardTask[]): boolean {
  return !tasks.some(task => task.state === "running") && tasks.some(itsToDo(tasks));
}

/** One it was at when it was stopped is its own to take up again. A sub-task that was stopped has its own way on. */
const wasAt = ({ state, holder }: AgentBoardTask): boolean => state === "held" && holder?.kind === "session" && holder.relation === "self";

/** What the AI could begin now: a step that holds no other, or the one it was at once all that this holds is over. */
function itsToDo(tasks: readonly AgentBoardTask[]): (task: AgentBoardTask) => boolean {
  const known = new Map(tasks.map(task => [task.id, task])), parents = new Set(tasks.map(task => task.parent)), open = new Set(tasks.flatMap(task => ENDED.has(task.state) ? [] : [task.parent]));
  const clear = (task: AgentBoardTask): boolean => (task.after ?? []).every(id => (known.get(id)?.state ?? "done") === "done") && (!task.parent || !known.has(task.parent) || clear(known.get(task.parent)!));
  return task => (task.state === "queued" ? task.holder?.kind !== "person" && !parents.has(task.id) : wasAt(task) && !open.has(task.id)) && clear(task);
}

/** The step the AI was at and can take up again, where that is offered without a change first. */
const takesUp = (hand: BoardHand, tasks: readonly AgentBoardTask[]): AgentBoardTask | undefined => hand.now?.goesOn === "here" && boardGoesOn(tasks) ? tasks.find(task => wasAt(task) && itsToDo(tasks)(task)) : undefined;

/** The step what is said stands under: the one the last change was about, else the one the AI was at. None: after the last step. */
export function saidUnder(hand: BoardHand, tasks: readonly AgentBoardTask[]): string | undefined {
  const on = tasks.find(task => task.id === hand.on && !ENDED.has(task.state));
  return on?.id ?? (hand.said && hand.on !== undefined ? undefined : takesUp(hand, tasks)?.id);
}

/** What became of the last change, and the way to let a stopped AI go on, which stands in one place of what the person sees. */
export function renderBoardSaid(hand: BoardHand, tasks: readonly AgentBoardTask[], depth?: number): string {
  const goOn = hand.now?.goesOn !== "there" && (hand.over === undefined ? takesUp(hand, tasks) !== undefined : boardGoesOn(tasks));
  const said = [hand.said?.text, goOn ? t.text("common.board.paused") : undefined].filter(Boolean).join(" ");
  return said ? `<div class="mw-step-said" data-task="${NEW_STEP}/said" role="status"${hand.said?.problem ? " data-problem" : ""}${depth === undefined ? "" : ` data-under style="--depth:${depth}"`}><span>${escapeHtml(said)}</span>${goOn ? renderButton({ label: t.text("common.board.go-on"), variant: "secondary", size: "sm", icon: "play", attrs: { "data-board-go-on": "" } }) : ""}</div>` : "";
}

/** The end of the list: where a new step is written, and what became of a change that stands under no step. */
export function renderBoardFoot(hand: BoardHand, tasks: readonly AgentBoardTask[]): string {
  const add = hand.at === NEW_STEP
    ? `<div class="mw-step-add" data-task="${NEW_STEP}">${words(hand.words ?? "", t.text("common.board.add-words"), t.text("common.board.add-ok"), { "data-step-new": "" })}</div>`
    : `<button type="button" class="mw-step-add" data-task="${NEW_STEP}" data-step-add>${escapeHtml(t.text("common.board.add"))}</button>`;
  return add + (saidUnder(hand, tasks) === undefined ? renderBoardSaid(hand, tasks) : "");
}

const toNewStep = (place: HTMLElement) => {
  const area = place.querySelector<HTMLTextAreaElement>("[data-step-new] textarea");
  area?.focus({ preventScroll: true });
  area?.setSelectionRange(area.value.length, area.value.length);
};

/**
 * Called before the board is drawn again. While the person writes other words for a step, the step may begin, or the connection may be cut
 * and its form go: the words are kept. For a step that can no longer be changed they go where a new one is written, and why is said.
 * `tasks`: the board as it is now, left out while it takes no changes. Any other round under way than the one that is over took the change along.
 */
export function keepHand(place: HTMLElement, hand: BoardHand, tasks: readonly AgentBoardTask[] | undefined, now: BoardNow): void {
  const editing = pending.get(place);
  if (editing && editing.hand !== hand) pending.delete(place);
  hand.now = now;
  if (now.round !== undefined && now.round !== hand.over) delete hand.over;
  // A rename can confirm before the board shows the replacement. The old snapshot cannot say it has already gone.
  const previous = replaced.get(hand);
  if (previous && tasks) {
    if (!tasks.some(task => task.id === hand.at) && tasks.some(task => task.id === previous && task.changeable)) return;
    replaced.delete(hand);
  }
  if (hand.at === undefined || hand.busy || tasks && (hand.at === NEW_STEP || tasks.find(task => task.id === hand.at)?.changeable)) return;
  const area = place.querySelector<HTMLTextAreaElement>(".mw-step-change__words textarea");
  if (area && area.value.trim() && area.value !== area.defaultValue) hand.words = area.value;
  if (!tasks) return;
  if (hand.words === undefined) { delete hand.at; return; }
  hand.at = hand.on = NEW_STEP;
  hand.said = { text: t.text("common.board.overtaken"), problem: true };
  if (area === document.activeElement) queueMicrotask(() => toNewStep(place));
}

/**
 * Called with the board as drawn and as it is to be drawn, before the two are compared. Where the engine cannot size a field by its
 * content, the page's sizing (`data-fit`) writes the height on the field: that is no change of the board's, and the field with what the
 * person is writing in it must not be put anew for it.
 */
export function carryFit(drawn: ParentNode, next: ParentNode): void {
  const field = ".mw-step-change__words textarea", sized = drawn.querySelector(field)?.getAttribute("style");
  if (sized) next.querySelector(field)?.setAttribute("style", sized);
}

/**
 * What a press, a key or a choice in a board's changes does. The page listens where the board stands and asks this first: `true` when it was
 * for the hand alone. `change` sends the person's change as it is; `goOn` lets the stopped AI go on, as the page's own way to continue does.
 */
export function boardHand(place: HTMLElement, hand: BoardHand, does: { change(change: AgentBoardChange): Promise<AgentBoardChangeResult>; goOn(): unknown; redraw(): void; explain(error: unknown): string }) {
  const refuse = (error: unknown) => { hand.said = { text: does.explain(error), problem: true }; };
  /** What was open is gone and the keyboard with it: back to `line`, or to the end of the list, which is always there. */
  const land = (line?: string) => {
    if (place.contains(document.activeElement)) return;
    ((line !== undefined && place.querySelector<HTMLElement>(`[data-step-change][data-task="${CSS.escape(line)}"]`)) || place.querySelector<HTMLElement>("[data-step-add]"))?.focus({ preventScroll: true });
  };
  /** One taken off leaves its place to the step above it. */
  const above = (id: string) => {
    let row = place.querySelector(`.mw-task-line[data-task="${CSS.escape(id)}"]`)?.previousElementSibling;
    while (row && !row.classList.contains("mw-task-line")) row = row.previousElementSibling;
    return row instanceof HTMLElement ? row.dataset.task : undefined;
  };
  const about = (id: string | undefined) => { if (id === undefined) delete hand.on; else hand.on = id; };
  /** `field`: what the person used. One that writes a new step is there again for the next; a choice that was not taken goes back to what holds. */
  const send = async (change: AgentBoardChange, field?: HTMLFormElement | HTMLSelectElement) => {
    const back = () => { if (field instanceof HTMLSelectElement) for (const one of Array.from(field.options)) one.selected = one.defaultSelected; };
    if (hand.busy) { back(); return; }
    const left = change.kind === "remove" ? above(change.node) : undefined;
    const request: PendingChange = { hand };
    pending.set(place, request);
    const current = () => pending.get(place) === request;
    const area = field instanceof HTMLFormElement ? field.querySelector("textarea") : null;
    const title = area?.value;
    const live = () => place.querySelector<HTMLTextAreaElement>(".mw-step-change__words textarea");
    // A redraw can replace the field. Typing and then returning to the same words is still a new draft.
    let draft: string | undefined;
    const input = (event: Event) => {
      if (current() && !request.moved && event.target instanceof HTMLTextAreaElement && event.target === live()) draft = event.target.value;
    };
    if (area) place.addEventListener("input", input);
    const newer = () => draft ?? (area && area.value !== title ? area.value : undefined);
    // As the person made it: another round may be under way by the time the answer is here.
    const shown = hand.now?.round ?? "";
    hand.busy = true;
    delete hand.said;
    about(change.kind === "add" ? NEW_STEP : change.node);
    try {
      const { node, told } = await does.change(change);
      if (!current()) return;
      // Other words make it another step, in the same place.
      if (change.kind !== "add") about(change.kind === "remove" ? left : node);
      const words = newer();
      if (!request.moved) {
        if (words !== undefined) {
          hand.words = words;
          if (change.kind === "rename" && change.node !== node) {
            replaced.set(hand, change.node);
            hand.at = node;
          }
        } else {
          const clear = area && (live() ?? area);
          if (clear) { clear.value = ""; globalThis.window?.molisFit?.(clear); }
          if (change.kind !== "add" && change.kind !== "order" && change.kind !== "assign") delete hand.at;
          delete hand.words;
        }
      }
      const saved = t.text(told ? "common.board.told" : "common.board.saved");
      hand.said = { text: !request.moved && words?.trim() ? saved + " " + t.text("common.board.newer") : saved };
      if (told) delete hand.over; else hand.over = shown;
    } catch (error) {
      if (!current()) return;
      refuse(error);
      // What the person wrote is kept, whatever went wrong. Where the step had begun meanwhile it can still be asked for as a new one.
      if (!request.moved) {
        back();
        if (change.kind === "rename" || change.kind === "add") hand.words = newer() ?? change.title;
        if ((error as { code?: unknown }).code === "agent.board_step_started") { hand.at = NEW_STEP; about(NEW_STEP); }
      }
    } finally {
      if (area) place.removeEventListener("input", input);
      delete hand.busy;
      if (current()) {
        pending.delete(place);
        const held = !request.moved && place.contains(document.activeElement);
        const focus = held && area && live() === document.activeElement ? document.activeElement as HTMLTextAreaElement : null;
        does.redraw();
        if (focus && hand.words !== undefined) {
          const next = live();
          if (next && next !== focus) { next.focus({ preventScroll: true }); next.setSelectionRange(focus.selectionStart, focus.selectionEnd); }
        } else if (held && hand.at === NEW_STEP) toNewStep(place);
        else if (held && hand.at === undefined) land();
      }
    }
  };
  /** The way on stays until a round runs: one that could not start is asked for again. */
  const goOn = async () => {
    if (hand.busy) return;
    hand.busy = true;
    delete hand.said;
    // Asked for while the page still shows the round that is over: what it shows next is the new one.
    try { await does.goOn(); if (hand.now?.round !== undefined) delete hand.over; } catch (error) { refuse(error); } finally { delete hand.busy; does.redraw(); }
  };
  const part = (event: Event, selector: string) => event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;
  const stepOf = (element: Element) => element.closest<HTMLElement>("[data-step]")?.dataset.step ?? "";
  const move = (at: string | undefined) => {
    const request = pending.get(place);
    if (request) request.moved = true;
    replaced.delete(hand);
    const left = hand.at, held = place.contains(document.activeElement);
    if (at === undefined) delete hand.at; else hand.at = at;
    delete hand.words;
    delete hand.said;
    does.redraw();
    if (at === NEW_STEP) toNewStep(place); else if (held) land(at ?? left);
  };
  return {
    click(event: Event): boolean {
      const line = part(event, "[data-step-change]"), add = part(event, "[data-step-add]"), remove = part(event, "[data-step-remove]"), result = part(event, "[data-step-result]");
      if (line) {
        move(hand.at === line.dataset.task ? undefined : line.dataset.task);
        // One that stopped on the way has a record too: the page opens it beside the changes.
        return line.dataset.stepChange !== "also";
      }
      if (add) move(NEW_STEP);
      else if (remove) void send({ kind: "remove", node: stepOf(remove) });
      else if (result) {
        const note = result.closest(".mw-step-change")?.querySelector<HTMLInputElement>("[data-step-note]")?.value ?? "";
        void send({ kind: "resolve", node: stepOf(result), state: result.dataset.stepResult === "failed" ? "failed" : "succeeded", ...(note.trim() ? { note } : {}) });
      } else if (part(event, "[data-board-go-on]")) void goOn();
      else return Boolean(part(event, ".mw-step-change, .mw-step-add"));
      return true;
    },
    choose(event: Event): void {
      const order = part(event, "[data-step-order]") as HTMLSelectElement | null, who = part(event, "[data-step-who]") as HTMLSelectElement | null;
      if (order) void send({ kind: "order", node: stepOf(order), after: order.value || null }, order);
      else if (who) void send({ kind: "assign", node: stepOf(who), to: who.value === "me" ? "me" : "session" }, who);
    },
    submit(event: Event): void {
      const form = part(event, "[data-step-words], [data-step-new]") as HTMLFormElement | null, title = form?.querySelector("textarea")?.value ?? "";
      if (!form) return;
      event.preventDefault();
      if (title.trim()) void send(form.hasAttribute("data-step-new") ? { kind: "add", title } : { kind: "rename", node: stepOf(form), title }, form);
    },
    /** Enter sends the words, Shift+Enter breaks the line, Escape puts the changes away. */
    keydown(event: KeyboardEvent): boolean {
      const area = part(event, ".mw-step-change, .mw-step-add:not(button)");
      if (!area) return false;
      if (event.isComposing || event.keyCode === 229) return true;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); move(undefined); }
      else if (event.key === "Enter" && !event.shiftKey && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); event.target.form?.requestSubmit(); }
      return true;
    },
  };
}

export interface StepWorkRead {
  readonly step: string;
  readonly revision: string;
  work?: AgentBoardStepWork;
  failed?: true;
}

/** Keep earlier receipts visible only while refreshing the same step. Task IDs are local to a board. */
export function stepWorkRead(previous: StepWorkRead | null, owner: string, board: AgentConversationBoardView, task: AgentBoardTask): StepWorkRead {
  const step = JSON.stringify([owner, board.session_id, task.id]);
  const revision = JSON.stringify([task.generation, task.state, task.state === "running" ? board.version : 0]);
  if (previous?.step !== step) return { step, revision };
  return previous.revision === revision ? previous : { step, revision, work: previous.work };
}

/**
 * What was done at a step, at the head of its record: who did it, the files changed with their lines, and the commands run with how each
 * ended. `file` gives a changed file its way to the page's own comparison, where the page has one. What could not be read (`failure`) can be
 * read again: the page listens for `[data-step-work-again]`. `there`: the plugin that did it, by the name on the way to its page, which is drawn
 * here where the page has it nowhere else (`open`). Without it, what was done elsewhere is only said to be there.
 */
export function renderStepWork(options: { readonly who: string; readonly work?: AgentBoardStepWork; readonly failure?: string; readonly file?: (path: string) => Record<string, AttrValue>;
  readonly there?: { readonly plugin: string; readonly open?: { readonly label: string; readonly attrs: Record<string, AttrValue> } } }): string {
  const { work } = options, end = (value: AgentBoardStepWork["commands"][number]["end"]) => value === undefined ? t.text("common.board.work.running") : value === 0 ? t.text("common.board.work.ok")
    : value === "cancelled" ? t.text("common.board.work.stopped") : value === "timed-out" ? t.text("common.board.work.timed-out") : value === "signal" ? t.text("common.board.work.broken-off") : t.text("common.board.work.exit", { code: value });
  const files = work?.files.map(({ path, added_lines, removed_lines }) => {
    const body = `<code>${escapeHtml(path)}</code><span><ins>+${added_lines}</ins> <del>−${removed_lines}</del></span>`;
    return `<li>${options.file ? `<button type="button" title="${escapeHtml(path)}"${renderAttrs(options.file(path))}>${body}</button>` : `<span title="${escapeHtml(path)}">${body}</span>`}</li>`;
  }) ?? [];
  const commands = work?.commands.map(({ command, end: value }) => `<li><span title="${escapeHtml(command)}"><code>${escapeHtml(command)}</code><span${value === undefined || value === 0 ? "" : ' data-tone="error"'}>${escapeHtml(end(value))}</span></span></li>`) ?? [];
  const list = (label: string, rows: readonly string[]) => rows.length ? `<details${rows.length > 6 ? "" : " open"}><summary>${escapeHtml(label)}</summary><ul>${rows.join("")}</ul></details>` : "";
  const rest = options.failure ?? (work?.unreadable ? t.text("common.board.work.unreadable", { count: work.unreadable }) : work && !work.elsewhere && !files.length && !commands.length ? t.text("common.board.work.none") : "");
  const { plugin, open } = work?.elsewhere && options.there || {};
  const there = !work?.elsewhere ? "" : `<p class="mw-step-work__there"><span>${escapeHtml(plugin === undefined ? t.text("common.board.work.elsewhere-unseen") : t.text("common.board.work.elsewhere", { plugin }))}</span>${open ? renderButton({ label: open.label, variant: "secondary", size: "sm", attrs: open.attrs }) : ""}</p>`;
  return `<section class="mw-step-work" aria-label="${escapeHtml(t.text("common.board.work.label"))}"><p>${escapeHtml(t.text("common.board.work.who", { who: options.who }))}</p>${list(t.text("common.board.work.files", { count: files.length }), files)}${list(t.text("common.board.work.commands", { count: commands.length }), commands)}${rest ? `<p role="status">${escapeHtml(rest)}${options.failure ? ` ${renderButton({ label: t.text("common.board.work.again"), variant: "link", size: "sm", attrs: { "data-step-work-again": "" } })}` : ""}</p>` : ""}${there}</section>`;
}
