/// <reference lib="dom" />
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardStepWork, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AttrValue, escapeHtml, renderAttrs } from "./html.js";
import { renderButton } from "./state-ring.js";
import { format, t } from "./text.js";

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
  /** The last change found nothing running: the AI goes on when the person says so. */
  paused?: true;
  busy?: true;
}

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

/** The end of the list: where a new step is written, what became of the last change, and the way to let a stopped AI go on. */
export function renderBoardFoot(hand: BoardHand, tasks: readonly AgentBoardTask[]): string {
  const add = hand.at === NEW_STEP
    ? `<div class="mw-step-add" data-task="${NEW_STEP}">${words(hand.words ?? "", t.text("common.board.add-words"), t.text("common.board.add-ok"), { "data-step-new": "" })}</div>`
    : `<button type="button" class="mw-step-add" data-task="${NEW_STEP}" data-step-add>${escapeHtml(t.text("common.board.add"))}</button>`;
  // Going on is worth offering only while something is the AI's to begin: not when all that is left waits for the person first.
  const known = new Map(tasks.map(task => [task.id, task])), parents = new Set(tasks.map(task => task.parent));
  const clear = (task: AgentBoardTask): boolean => (task.after ?? []).every(id => (known.get(id)?.state ?? "done") === "done") && (!task.parent || !known.has(task.parent) || clear(known.get(task.parent)!));
  const goOn = hand.paused && !tasks.some(task => task.state === "running") && tasks.some(task => task.state === "queued" && task.holder?.kind !== "person" && !parents.has(task.id) && clear(task));
  const said = [hand.said?.text, goOn ? t.text("common.board.paused") : undefined].filter(Boolean).join(" ");
  return add + (said ? `<div class="mw-step-said" data-task="${NEW_STEP}/said" role="status"${hand.said?.problem ? " data-problem" : ""}><span>${escapeHtml(said)}</span>${goOn ? renderButton({ label: t.text("common.board.go-on"), variant: "secondary", size: "sm", icon: "play", attrs: { "data-board-go-on": "" } }) : ""}</div>` : "");
}

const toNewStep = (place: HTMLElement) => {
  const area = place.querySelector<HTMLTextAreaElement>("[data-step-new] textarea");
  area?.focus({ preventScroll: true });
  area?.setSelectionRange(area.value.length, area.value.length);
};

/**
 * Called before the board is drawn again. While the person writes other words for a step, the step may begin, or the connection may be cut
 * and its form go: the words are kept. For a step that can no longer be changed they go where a new one is written, and why is said.
 * `tasks`: the board as it is now, left out while it takes no changes. A round `running` again ends the pause.
 */
export function keepHand(place: HTMLElement, hand: BoardHand, tasks: readonly AgentBoardTask[] | undefined, running: boolean): void {
  if (running) delete hand.paused;
  if (hand.at === undefined || hand.busy || tasks && (hand.at === NEW_STEP || tasks.find(task => task.id === hand.at)?.changeable)) return;
  const area = place.querySelector<HTMLTextAreaElement>(".mw-step-change__words textarea");
  if (area && area.value.trim() && area.value !== area.defaultValue) hand.words = area.value;
  if (!tasks) return;
  if (hand.words === undefined) { delete hand.at; return; }
  hand.at = NEW_STEP;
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
  /** `field`: what the person used. One that writes a new step is there again for the next; a choice that was not taken goes back to what holds. */
  const send = async (change: AgentBoardChange, field?: HTMLFormElement | HTMLSelectElement) => {
    const back = () => { if (field instanceof HTMLSelectElement) for (const one of Array.from(field.options)) one.selected = one.defaultSelected; };
    if (hand.busy) { back(); return; }
    const held = place.contains(document.activeElement);
    hand.busy = true;
    delete hand.said;
    try {
      const { told } = await does.change(change);
      if (field instanceof HTMLFormElement) {
        const area = field.querySelector("textarea")!;
        area.value = "";
        globalThis.window?.molisFit?.(area);
      }
      // A step whose order or hand changed stays open for the next change; the line for a new step stays for the next one.
      if (change.kind !== "add" && change.kind !== "order" && change.kind !== "assign") delete hand.at;
      delete hand.words;
      hand.said = { text: t.text(told ? "common.board.told" : "common.board.saved") };
      if (told) delete hand.paused; else hand.paused = true;
    } catch (error) {
      refuse(error);
      back();
      // What the person wrote is kept, whatever went wrong. Where the step had begun meanwhile it can still be asked for as a new one.
      if (change.kind === "rename") hand.words = change.title;
      if ((error as { code?: unknown }).code === "agent.board_step_started") hand.at = NEW_STEP;
    } finally {
      delete hand.busy;
      does.redraw();
      if (hand.at === NEW_STEP) toNewStep(place); else if (held && hand.at === undefined) land();
    }
  };
  /** The way on stays until a round runs: one that could not start is asked for again. */
  const goOn = async () => {
    if (hand.busy) return;
    hand.busy = true;
    delete hand.said;
    try { await does.goOn(); } catch (error) { refuse(error); } finally { delete hand.busy; does.redraw(); }
  };
  const part = (event: Event, selector: string) => event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;
  const stepOf = (element: Element) => element.closest<HTMLElement>("[data-step]")?.dataset.step ?? "";
  const move = (at: string | undefined) => {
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

/**
 * What was done at a step, at the head of its record: who did it, the files changed with their lines, and the commands run with how each
 * ended. `file` gives a changed file its way to the page's own comparison, where the page has one. What could not be read (`failure`) can be
 * read again: the page listens for `[data-step-work-again]`.
 */
export function renderStepWork(options: { readonly who: string; readonly work?: AgentBoardStepWork; readonly failure?: string; readonly file?: (path: string) => Record<string, AttrValue> }): string {
  const { work } = options, end = (value: AgentBoardStepWork["commands"][number]["end"]) => value === undefined ? t.text("common.board.work.running") : value === 0 ? t.text("common.board.work.ok")
    : value === "cancelled" ? t.text("common.board.work.stopped") : value === "timed-out" ? t.text("common.board.work.timed-out") : value === "signal" ? t.text("common.board.work.broken-off") : t.text("common.board.work.exit", { code: value });
  const files = work?.files.map(({ path, added_lines, removed_lines }) => {
    const body = `<code>${escapeHtml(path)}</code><span><ins>+${added_lines}</ins> <del>−${removed_lines}</del></span>`;
    return `<li>${options.file ? `<button type="button" title="${escapeHtml(path)}"${renderAttrs(options.file(path))}>${body}</button>` : `<span title="${escapeHtml(path)}">${body}</span>`}</li>`;
  }) ?? [];
  const commands = work?.commands.map(({ command, end: value }) => `<li><span title="${escapeHtml(command)}"><code>${escapeHtml(command)}</code><span${value === undefined || value === 0 ? "" : ' data-tone="error"'}>${escapeHtml(end(value))}</span></span></li>`) ?? [];
  const list = (label: string, rows: readonly string[]) => rows.length ? `<details${rows.length > 6 ? "" : " open"}><summary>${escapeHtml(label)}</summary><ul>${rows.join("")}</ul></details>` : "";
  const rest = options.failure ?? (work?.unreadable ? t.text("common.board.work.unreadable", { count: work.unreadable }) : work && !files.length && !commands.length ? t.text("common.board.work.none") : "");
  return `<section class="mw-step-work" aria-label="${escapeHtml(t.text("common.board.work.label"))}"><p>${escapeHtml(t.text("common.board.work.who", { who: options.who }))}</p>${list(t.text("common.board.work.files", { count: files.length }), files)}${list(t.text("common.board.work.commands", { count: commands.length }), commands)}${rest ? `<p role="status">${escapeHtml(rest)}${options.failure ? ` ${renderButton({ label: t.text("common.board.work.again"), variant: "link", size: "sm", attrs: { "data-step-work-again": "" } })}` : ""}</p>` : ""}</section>`;
}
