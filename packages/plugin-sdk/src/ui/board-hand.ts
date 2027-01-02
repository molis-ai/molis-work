/// <reference lib="dom" />
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardStepWork, AgentBoardTask, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderMenu, renderMenuItem } from "./feedback.js";
import { isCraftStill, motionCurve, motionDuration } from "../browser/floating-and-ime.js";
import { type AttrValue, escapeHtml, renderAttrs } from "./html.js";
import { briefCommand, renderEndList } from "./reading.js";
import { icon, renderButton } from "./state-ring.js";
import { format, t } from "#ui-text";

/**
 * The person's hand on a conversation's board (115-2A), the same on every page that shows one: pressing a step nobody has begun lets its
 * words be written in its own line, with what else can change of it in quiet lines right under, and a new step is written at the end of
 * the list. Each change goes out at once and the board as followed shows what came of it; nothing here keeps a copy of a step.
 * The choices are menus anchored under their words: the page that draws a board installs `installAnchoredMenu` (a plugin's frame has it).
 */
export interface BoardHand {
  /** The step whose changes are open, or `NEW_STEP` while a new one is being written. */
  at?: string;
  /** The words being written there, kept for when their form is drawn anew: a step that turned out to have begun, a connection cut meanwhile. */
  words?: string;
  /** A rename can arrive before the board shows the replacement row. */
  renamed?: string;
  /** A `problem` is `html`: what the shared failure view drew of it, its diagnostic ID with it. */
  said?: { readonly text: string; readonly problem?: true } | { readonly html: string; readonly problem: true };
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

const NEW_STEP = "+";
const ENDED: ReadonlySet<AgentBoardTask["state"]> = /* @__PURE__ */ new Set(["done", "failed", "skipped"]);

/**
 * One line to write in (a step's words, what is wrong with one): a plain writing surface (`data-plain-field`) in the line's own type, with no box. What sends the words is an
 * icon action of the shared size whose glyph is the key that does the same; it is shown while the words are written.
 */
const FIELD = ".mw-step-words textarea";
export const renderLineField = ({ value, label, ok, attrs }: { readonly value: string; readonly label: string; readonly ok: string; readonly attrs: Record<string, AttrValue> }): string =>
  `<form class="mw-step-words"${renderAttrs(attrs)}><textarea rows="1" data-fit data-plain-field name="words" required aria-label="${escapeHtml(label)}" placeholder="${escapeHtml(label)}">${escapeHtml(value)}</textarea>`
  + `<button type="submit" class="mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only mw-step-words__send" data-slot="button" aria-label="${escapeHtml(ok)}" title="${escapeHtml(ok)}"><kbd class="mw-btn__key" aria-hidden="true">↵</kbd></button></form>`;

/** A menu is found by its id, and the same step can stand open on two boards of one page: each hand names its menus apart. */
const MENUS = new WeakMap<BoardHand, string>();
const menusOf = (hand: BoardHand) => MENUS.get(hand) ?? (MENUS.set(hand, `mw-step-${Math.random().toString(36).slice(2, 10)}`), MENUS.get(hand)!);
/**
 * One thing chosen of a step: what holds now, said in words, and the choices in a menu under them. What holds takes no press. The words
 * and the menu each stand right in the step's changes under a name of their own, so a page that draws the board anew keeps both where
 * they are (the keyboard on the words, an open menu open) and only puts what they say.
 */
const choice = (id: string, part: "order" | "who", label: string, now: string, choices: ReadonlyArray<readonly [value: string, label: string, chosen: boolean]>) =>
  `<button type="button" class="mw-step-pick mw-step-pick--${part}" id="${escapeHtml(id)}-button" data-anchored-menu popovertarget="${escapeHtml(id)}" aria-controls="${escapeHtml(id)}" aria-haspopup="menu" aria-expanded="false" title="${escapeHtml(label)}">`
  + `<span class="mw-sr-only">${escapeHtml(label)}</span><span class="mw-step-pick__now">${escapeHtml(now)}</span>${icon("chevron-down")}</button>`
  + renderMenu({ labelledBy: `${id}-button`, className: `mw-anchored-menu mw-step-menu--${part}`, attrs: { id, popover: "auto" },
    items: choices.map(([value, text, chosen]) => renderMenuItem({ label: text, checked: chosen, ...(chosen ? {} : { attrs: { [`data-step-${part}`]: value } }) })).join("") });

/**
 * A step's own words, where its name stood while its changes are open: written in the line, sent with Enter or the key after them. The
 * mark after the field puts the changes away again.
 */
export function renderStepWords(task: AgentBoardTask, writing = task.title): string {
  const close = t.text("common.board.change-of", { title: task.title });
  return renderLineField({ value: writing, label: t.text("common.board.words"), ok: t.text("common.board.words-ok"), attrs: { "data-step-words": "" } })
    + renderButton({ label: close, variant: "ghost", size: "sm", icon: "more", iconOnly: true, className: "mw-task-line__close", attrs: { "data-step-close": "", "aria-expanded": "true", title: close } });
}

/** What else can be changed of one step, under its line: what comes first, who does it, or that it is done at all. `hand` names its menus. */
export function renderStepChange(task: AgentBoardTask, tasks: readonly AgentBoardTask[], depth: number, hand: BoardHand): string {
  const known = new Map(tasks.map(one => [one.id, one])), first = (task.after ?? []).flatMap(id => { const one = known.get(id); return one && one.state !== "done" ? [one] : []; });
  const parents = new Set(tasks.map(one => one.parent)), mine = task.holder?.kind === "person";
  // A followed session never ends, and a step that holds others is a heading: neither is something to come after.
  const before = tasks.filter(one => one.id !== task.id && !ENDED.has(one.state) && !parents.has(one.id) && one.holder?.kind !== "external");
  const waits = first.length === 1 && before.some(one => one.id === first[0]!.id) ? first[0]!.id : "";
  // Two it waits for, or one that is not among the choices, are said as they are: none of the choices holds then.
  const order = first.length === 0 ? t.text("common.board.order-free") : waits ? t.text("common.board.order-after", { title: first[0]!.title })
    : t.text("common.board.order-several", { steps: format.list.text(first.map(one => one.title)) });
  const role = task.holder?.kind === "role", who = role ? t.text("common.board.who-role") : t.text(mine ? "common.board.who-me" : "common.board.who-ai");
  const id = `${menusOf(hand)}-${task.id}`;
  const act = (label: string, attrs: Record<string, AttrValue>) => renderButton({ label, variant: "ghost", size: "sm", attrs });
  return `<div class="mw-step-change" data-task="${escapeHtml(task.id)}/change" data-step="${escapeHtml(task.id)}" role="group" aria-label="${escapeHtml(t.text("common.board.change-of", { title: task.title }))}"${depth ? ` style="--depth:${depth}"` : ""}>`
    + choice(`${id}-order`, "order", t.text("common.board.order"), order,
      [["", t.text("common.board.order-free"), first.length === 0], ...before.map(one => [one.id, t.text("common.board.order-after", { title: one.title }), one.id === waits] as const)])
    + choice(`${id}-who`, "who", t.text("common.board.who"), who, [["session", t.text("common.board.who-ai"), !mine && !role], ["me", t.text("common.board.who-me"), mine]])
    + renderButton({ label: t.text("common.board.remove"), variant: "ghost", size: "sm", icon: "trash", iconOnly: true, className: "mw-step-change__remove", attrs: { "data-step-remove": "", title: t.text("common.board.remove") } })
    + (mine && !first.length ? `<input class="mw-step-change__note" type="text" name="note" data-plain-field data-step-note placeholder="${escapeHtml(t.text("common.board.note"))}" aria-label="${escapeHtml(t.text("common.board.note"))}">`
      + `<div class="mw-step-change__acts">${act(t.text("common.board.done"), { "data-step-result": "succeeded" })}${act(t.text("common.board.not-done"), { "data-step-result": "failed" })}</div>` : "")
    + "</div>";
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
  const came = hand.said && ("html" in hand.said ? hand.said.html : escapeHtml(hand.said.text));
  const said = [came, goOn ? escapeHtml(t.text("common.board.paused")) : undefined].filter(Boolean).join(" ");
  return said ? `<div class="mw-step-said" data-task="${NEW_STEP}/said" role="status"${hand.said?.problem ? " data-problem" : ""}${depth === undefined ? "" : ` data-under style="--depth:${depth}"`}><span>${said}</span>${goOn ? renderButton({ label: t.text("common.board.go-on"), variant: "secondary", size: "sm", icon: "play", attrs: { "data-board-go-on": "" } }) : ""}</div>` : "";
}

/** The end of the list: where a new step is written, and what became of a change that stands under no step. */
export function renderBoardFoot(hand: BoardHand, tasks: readonly AgentBoardTask[]): string {
  const add = hand.at === NEW_STEP
    ? `<div class="mw-step-add" data-task="${NEW_STEP}" data-step-writing>${renderLineField({ value: hand.words ?? "", label: t.text("common.board.add-words"), ok: t.text("common.board.add-ok"), attrs: { "data-step-new": "" } })}</div>`
    : `<button type="button" class="mw-step-add" data-task="${NEW_STEP}" data-step-add>${escapeHtml(t.text("common.board.add"))}</button>`;
  return add + (saidUnder(hand, tasks) === undefined ? renderBoardSaid(hand, tasks) : "");
}

const toEnd = (area: HTMLTextAreaElement | null) => {
  area?.focus({ preventScroll: true });
  area?.setSelectionRange(area.value.length, area.value.length);
};
const toNewStep = (place: HTMLElement) => toEnd(place.querySelector<HTMLTextAreaElement>("[data-step-new] textarea"));
/** A step just opened is written in at once. Where a touch keyboard would cover the board for it, the hand stays on the line until the words are pressed. */
const toWords = (place: HTMLElement) => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches
  ? place.querySelector<HTMLElement>("[data-step-close]")?.focus({ preventScroll: true }) : toEnd(place.querySelector<HTMLTextAreaElement>("[data-step-words] textarea"));

// Several conversations can take turns in the same pane. Only read back the one that owns this field.
const displayed = new WeakMap<HTMLElement, { hand: BoardHand; pending?: ReturnType<typeof selectionOf> }>();
const selectionOf = (area: HTMLTextAreaElement) => [area.selectionStart, area.selectionEnd, area.selectionDirection] as const;
function keepSelection(place: HTMLElement, hand: BoardHand, area: HTMLTextAreaElement | null | undefined) {
  const shown = displayed.get(place);
  if (shown?.hand !== hand) return;
  const selection = area ? area === document.activeElement && selectionOf(area) : shown.pending;
  delete shown.pending;
  if (!selection || hand.words === undefined) return;
  queueMicrotask(() => {
    const next = place.querySelector<HTMLTextAreaElement>(FIELD);
    if (!next || next === area || displayed.get(place) !== shown || (document.activeElement !== document.body && document.activeElement !== next)) return;
    next.focus({ preventScroll: true });
    next.setSelectionRange(...selection);
  });
}

/**
 * Called before the board is drawn again. While the person writes other words for a step, the step may begin, or the connection may be cut
 * and its form go: the words are kept. For a step that can no longer be changed they go where a new one is written, and why is said.
 * `tasks`: the board as it is now, left out while it takes no changes. Any other round under way than the one that is over took the change along.
 */
export function keepHand(place: HTMLElement, hand: BoardHand, tasks: readonly AgentBoardTask[] | undefined, now: BoardNow): void {
  const shown = displayed.get(place), same = shown?.hand === hand;
  if (!same) displayed.set(place, { hand });
  hand.now = now;
  if (now.round !== undefined && now.round !== hand.over) delete hand.over;
  if (hand.at === undefined) return;
  if (!hand.busy && hand.renamed && tasks?.some(task => task.id === hand.renamed)) {
    const area = same && place.querySelector<HTMLTextAreaElement>(FIELD);
    if (area) { hand.words = area.value; keepSelection(place, hand, area); }
    hand.at = hand.renamed;
    delete hand.renamed;
  }
  if (tasks && (hand.at === NEW_STEP || tasks.find(task => task.id === hand.at)?.changeable)) return;
  const area = same && place.querySelector<HTMLTextAreaElement>(FIELD);
  // The board can replace a row before its rename reply arrives. Its focused field is about to disappear.
  if (area && hand.busy && area === document.activeElement) shown.pending = selectionOf(area);
  if (area && (hand.words !== undefined || hand.at === NEW_STEP || (area.value !== area.defaultValue && (hand.busy || area.value.trim())))) hand.words = area.value;
  if (!tasks || hand.busy) return;
  if (hand.words === undefined) { delete hand.at; return; }
  delete hand.renamed;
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
  const sized = drawn.querySelector(FIELD)?.getAttribute("style");
  if (sized) next.querySelector(FIELD)?.setAttribute("style", sized);
}

/**
 * What a press, a key or a choice in a board's changes does. The page listens where the board stands and asks this first: `true` when it was
 * for the hand alone. `change` sends the person's change as it is; `goOn` lets the stopped AI go on, as the page's own way to continue does.
 */
export function boardHand(place: HTMLElement, hand: BoardHand, does: { change(change: AgentBoardChange): Promise<AgentBoardChangeResult>; goOn(): unknown; redraw(): void }) {
  // Kept as markup: the board is drawn from a string, as often as it moves. What it offers of itself (the ID to copy, a link to the settings) works from the page.
  const refuse = (error: unknown) => {
    const line = document.createElement("span");
    molisWorkRequest.show(line, error);
    hand.said = { html: line.innerHTML, problem: true };
  };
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
  /**
   * Opening or closing a step's changes puts the lines after it somewhere else at once. They are carried there instead: where each part of
   * the board stood is noted before it is drawn anew, and each one that moved is brought from there, down over `--dur-move` as the changes
   * come and up over `--dur-hover` as they go. Only the part is moved, never a size or a margin (specs/visual-ui-experience §5). Nothing
   * is noted where the page keeps still.
   */
  const stood = () => place.querySelector("[data-task]") && !isCraftStill()
    ? new Map(Array.from(place.querySelectorAll<HTMLElement>("[data-task]"), part => [part.dataset.task ?? "", part.getBoundingClientRect().top])) : undefined;
  const carry = (was: ReturnType<typeof stood>) => {
    if (!was) return;
    for (const part of place.querySelectorAll<HTMLElement>("[data-task]")) {
      const from = was.get(part.dataset.task ?? ""), by = from === undefined ? 0 : from - part.getBoundingClientRect().top;
      if (Math.abs(by) > 1) part.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], { duration: by < 0 ? motionDuration("--dur-move", 250) : motionDuration("--dur-hover", 130), easing: motionCurve() });
    }
  };
  /** `field`: the words the person sent. One that writes a new step is there again for the next. A choice is drawn from the board, so one that was not taken shows what holds. */
  const send = async (change: AgentBoardChange, field?: HTMLFormElement) => {
    if (hand.busy) return;
    const left = change.kind === "remove" ? above(change.node) : undefined;
    // As the person made it: another round may be under way by the time the answer is here.
    const shown = hand.now?.round ?? "", at = hand.at;
    // On closing the pane keepHand took the latest words. The form that sent the request can be an older one.
    const current = () => field && ((displayed.get(place)?.hand === hand && place.querySelector<HTMLTextAreaElement>(FIELD))
      || (field.isConnected || hand.words === undefined ? field.querySelector("textarea") : null));
    hand.busy = true;
    delete hand.said;
    about(change.kind === "add" ? NEW_STEP : change.node);
    try {
      const { node, told } = await does.change(change);
      // Other words make it another step, in the same place.
      if (change.kind !== "add") about(change.kind === "remove" ? left : node);
      if (hand.at === at && change.kind !== "order" && change.kind !== "assign") {
        const area = current(), draft = area?.value ?? hand.words;
        // A rename returns the replacement step. Subsequent edits belong to it.
        if (draft !== undefined && "title" in change && draft !== change.title) {
          hand.words = draft;
          if (change.kind === "rename") hand.renamed = node;
        } else {
          if (area) { area.value = ""; globalThis.window?.molisFit?.(area); }
          if (change.kind !== "add") delete hand.at;
          delete hand.words;
          delete hand.renamed;
        }
      }
      hand.said = { text: t.text(told ? "common.board.told" : "common.board.saved") };
      if (told) delete hand.over; else hand.over = shown;
    } catch (error) {
      refuse(error);
      // What the person wrote is kept, whatever went wrong. Where the step had begun meanwhile it can still be asked for as a new one.
      if (hand.at !== at) return;
      const area = current();
      if (area) hand.words = area.value;
      if ((error as { code?: unknown }).code === "agent.board_step_started") { delete hand.renamed; hand.at = NEW_STEP; about(NEW_STEP); }
    } finally {
      delete hand.busy;
      const held = displayed.get(place)?.hand === hand && place.contains(document.activeElement);
      const was = stood(), area = current(), editing = area && area === document.activeElement && hand.words !== undefined;
      keepSelection(place, hand, area);
      does.redraw();
      carry(was);
      if (held && !editing && displayed.get(place)?.hand === hand) {
        if (hand.at === NEW_STEP && (at === NEW_STEP || hand.words !== undefined)) toNewStep(place);
        else if (hand.at === undefined) land();
        // The choice was drawn anew with what holds now: the keyboard stays on it.
        else if ((change.kind === "order" || change.kind === "assign") && !place.contains(document.activeElement)) place.querySelector<HTMLElement>(`.mw-step-pick--${change.kind === "order" ? "order" : "who"}`)?.focus({ preventScroll: true });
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
    const left = hand.at, held = place.contains(document.activeElement);
    if (at === undefined) delete hand.at; else hand.at = at;
    delete hand.words;
    delete hand.renamed;
    delete hand.said;
    const was = stood();
    does.redraw();
    carry(was);
    if (at === NEW_STEP) toNewStep(place);
    else if (at !== undefined) toWords(place);
    else if (held) land(left);
  };
  return {
    click(event: Event): boolean {
      const line = part(event, "[data-step-change]"), add = part(event, "[data-step-add]"), remove = part(event, "[data-step-remove]"), result = part(event, "[data-step-result]");
      const order = part(event, "[data-step-order]"), who = part(event, "[data-step-who]");
      if (line) {
        move(hand.at === line.dataset.task ? undefined : line.dataset.task);
        // One that stopped on the way has a record too: the page opens it beside the changes.
        return line.dataset.stepChange !== "also";
      }
      // A press in a choice's menu is taken here, so the page's own listener never closes the menu: it is closed as a menu is.
      part(event, ".mw-step-change .mw-anchored-menu [role]")?.closest<HTMLElement>(".mw-anchored-menu")?.hidePopover();
      if (part(event, "[data-step-close]")) move(undefined);
      else if (add) move(NEW_STEP);
      else if (remove) void send({ kind: "remove", node: stepOf(remove) });
      else if (order) void send({ kind: "order", node: stepOf(order), after: order.dataset.stepOrder || null });
      else if (who) void send({ kind: "assign", node: stepOf(who), to: who.dataset.stepWho === "me" ? "me" : "session" });
      else if (result) {
        const note = result.closest(".mw-step-change")?.querySelector<HTMLInputElement>("[data-step-note]")?.value ?? "";
        void send({ kind: "resolve", node: stepOf(result), state: result.dataset.stepResult === "failed" ? "failed" : "succeeded", ...(note.trim() ? { note } : {}) });
      } else if (part(event, "[data-board-go-on]")) void goOn();
      else return Boolean(part(event, ".mw-step-change, .mw-step-add, .mw-task-line[data-step]"));
      return true;
    },
    submit(event: Event): void {
      const form = part(event, "[data-step-words], [data-step-new]") as HTMLFormElement | null, title = form?.querySelector("textarea")?.value ?? "";
      if (!form) return;
      event.preventDefault();
      if (title.trim()) void send(form.hasAttribute("data-step-new") ? { kind: "add", title } : { kind: "rename", node: hand.renamed ?? stepOf(form), title }, form);
    },
    /** Enter sends the words, Shift+Enter breaks the line, Escape puts the changes away. */
    keydown(event: KeyboardEvent): boolean {
      // A choice's menu keeps its own keys: the arrows move in it, and Escape closes it before it closes anything else.
      const area = part(event, ".mw-anchored-menu") ? null : part(event, ".mw-step-change, .mw-step-add:not(button), .mw-task-line[data-step]");
      if (!area) return false;
      if (event.isComposing || event.keyCode === 229) return true;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); move(undefined); }
      else if (event.key === "Enter" && !event.shiftKey && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); event.target.form?.requestSubmit(); }
      return true;
    },
  };
}

/** `Work`: with what a page keeps beside it. */
export interface StepWorkRead<Work extends AgentBoardStepWork = AgentBoardStepWork> {
  readonly step: string;
  revision?: string;
  /** How far the board and the conversation had got when it was read. */
  readonly as_of?: string;
  work?: Work;
  failed?: true;
}

/**
 * Keep earlier receipts visible only while refreshing the same step. Task IDs are local to a board. While a command of it is still left or still runs, what
 * is done after the step changes what its record says: then it is read again as the board moves on, or the conversation (`now`: its newest round and how that stands).
 */
export function stepWorkRead<Work extends AgentBoardStepWork>(previous: StepWorkRead<Work> | null, owner: string, board: AgentConversationBoardView, task: AgentBoardTask, now = ""): StepWorkRead<Work> {
  const step = JSON.stringify([owner, board.session_id, task.id]), as_of = JSON.stringify([board.version, now]);
  const revision = JSON.stringify([task.generation, task.state, task.state === "running" ? board.version : 0]);
  if (previous?.step !== step) return { step, revision, as_of };
  const open = previous.as_of !== as_of && previous.work?.commands.some(one => one.unpassed || one.end === undefined && !one.cut_off);
  return previous.revision === revision && !open ? previous : { step, revision, as_of, work: previous.work };
}

/**
 * The record of a step (115-7): its words, who did it, then in one column what it changed, what it ran with how each ended, and what whoever did it says
 * of it. Receipts and words stand apart: where it is called done and a command of it did not pass, that is said first, and so is that it failed or was taken back. `acceptance`: what it was to
 * come to, where that was written down. `file` gives a changed file its way to the page's own comparison, where the page has one and the file is in it: by
 * the round that wrote it last. `verdict`: trusted
 * markup of the page's own, in which the person says what they make of it. What could not be read (`failure`) can be read again: the page listens for
 * `[data-step-work-again]`, and opens what a command printed (`bindReadingChanges`). `there`: the plugin that did it, by the name on the way to its
 * page, which is drawn here where the page has it nowhere else (`open`). Without it, what was done elsewhere is only said to be there.
 */
export function renderStepWork(options: { readonly title: string; readonly who: string; readonly acceptance?: string; readonly work?: AgentBoardStepWork; readonly failure?: string; readonly file?: (file: AgentBoardStepWork["files"][number]) => Record<string, AttrValue> | undefined; readonly verdict?: string;
  readonly there?: { readonly plugin: string; readonly open?: { readonly label: string; readonly attrs: Record<string, AttrValue> } } }): string {
  const { title, who, acceptance, work, failure, verdict } = options;
  const end = ({ end: value, cut_off }: AgentBoardStepWork["commands"][number]) => cut_off ? t.text("common.board.work.broken-off") : value === undefined ? t.text("common.board.work.running") : value === 0 ? t.text("common.board.work.ok")
    : value === "cancelled" ? t.text("common.board.work.stopped") : value === "timed-out" ? t.text("common.board.work.timed-out") : value === "signal" ? t.text("common.board.work.broken-off") : t.text("common.board.work.exit", { code: value });
  const { files = [], commands = [] } = work ?? {}, left = commands.filter(one => one.unpassed);
  // Whose each is, is said only where it was not all one's.
  const mixed = new Set([...files, ...commands].map(one => Boolean(one.helper))).size > 1, by = (one: { readonly helper?: true }, words: string) => mixed && one.helper ? { note: words } : {};
  const row = (label: string, html: string) => html ? `<div><dt>${escapeHtml(label)}</dt><dd>${html}</dd></div>` : "";
  const changed = files.length ? renderEndList(files.map(one => { const open = options.file?.(one); return { name: one.path, counts: { added: one.added_lines, removed: one.removed_lines }, ...by(one, t.text("common.board.work.helper-wrote")), ...(open ? { open: { title: one.path, ...open } } : {}) }; })) : "";
  const ran = commands.length ? renderEndList(commands.map((one, at) => ({ name: one.command, code: true, value: end(one), ...(one.unpassed ? { failed: true } : {}), ...by(one, t.text("common.board.work.helper-ran")),
    ...(one.output ? { behind: { id: `step-output:${work!.run_id ?? ""}:${work!.generation}:${at}`, html: `<pre class="mw-process__tail" translate="no" tabindex="0">${escapeHtml(one.output)}</pre>`, ...(one.unpassed && left.length === 1 ? { along: true as const } : {}) } } : {}) }))) : "";
  const { plugin, open } = work?.elsewhere && options.there || {};
  const there = !work?.elsewhere ? "" : `<p class="mw-step-work__there"><span>${escapeHtml(plugin === undefined ? t.text("common.board.work.elsewhere-unseen") : t.text("common.board.work.elsewhere", { plugin }))}</span>${open ? renderButton({ label: open.label, variant: "secondary", size: "sm", attrs: open.attrs }) : ""}</p>`;
  const rest = failure ? `<p role="status">${escapeHtml(failure)} ${renderButton({ label: t.text("common.board.work.again"), variant: "link", size: "sm", attrs: { "data-step-work-again": "" } })}</p>`
    : work?.unreadable ? `<p role="status">${escapeHtml(t.text("common.board.work.unreadable", { count: work.unreadable }))}</p>` : "";
  const none = work && !work.elsewhere && !work.unreadable && !changed && !ran ? `<p>${escapeHtml(t.text("common.board.work.none"))}</p>` : "";
  const warn = work?.ended === "succeeded" && left.length ? `<p class="mw-step-work__warn">${escapeHtml(t.text("common.board.work.done-but", { commands: format.list.text(left.map(one => briefCommand(one.command))) }))}</p>`
    : work?.ended === "failed" ? `<p class="mw-step-work__warn">${escapeHtml(t.text("common.board.work.ended-failed"))}</p>` : work?.ended === "cancelled" ? `<p class="mw-step-work__goal">${escapeHtml(t.text("common.board.work.ended-cancelled"))}</p>` : "";
  return `<section class="mw-step-work" aria-label="${escapeHtml(t.text("common.board.work.label"))}"><header><h2>${escapeHtml(title)}</h2><span>${escapeHtml(who)}</span></header>${acceptance ? `<p class="mw-step-work__goal">${escapeHtml(acceptance)}</p>` : ""}${warn}`
    + `<dl>${row(t.text("common.board.work.files"), changed)}${row(t.text("common.board.work.commands"), ran)}${row(t.text("common.board.work.did"), none + there + rest)}${row(t.text("common.board.work.said"), work?.said ? `<p class="mw-step-work__said">${escapeHtml(work.said)}</p>` : "")}${row(t.text("common.board.work.yours"), verdict ?? "")}</dl></section>`;
}
