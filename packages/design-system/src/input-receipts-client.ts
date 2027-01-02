/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentInputQuestion, AgentTurnSteer } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ReceiptWords } from "@molis-ai/molis-work-contracts/platform/ui";
import { afterPress, createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { compactScript } from "./micro-rules.js";

const FACT = {
  received: "common.input-receipts.fact.received",
  applied: "common.input-receipts.fact.applied",
  read: "common.input-receipts.fact.read",
  unread: "common.input-receipts.fact.unread",
  withdrawn: "common.input-receipts.fact.withdrawn",
} as const;
const QUESTION = {
  open: "common.input-receipts.question.open",
  settled: "common.input-receipts.question.settled",
  expired: "common.input-receipts.question.expired",
  cancelled: "common.input-receipts.question.cancelled",
  unresolved: "common.input-receipts.question.unresolved",
} as const;
const STEP = {
  "not-started": "common.input-receipts.step.not-started",
  ready: "common.input-receipts.step.ready",
  running: "common.input-receipts.step.running",
  waiting: "common.input-receipts.step.waiting",
  succeeded: "common.input-receipts.step.succeeded",
  failed: "common.input-receipts.step.failed",
  cancelled: "common.input-receipts.step.cancelled",
  blocked: "common.input-receipts.step.blocked",
  "needs-reconciliation": "common.input-receipts.step.needs-reconciliation",
} as const;

/** The browser receipt and the Host delivery note read the same fixed words for the same ledger values. */
export const RECEIPT_TEXT_KEYS = { FACT, QUESTION, STEP } as const satisfies ReceiptWords;

type AgentStepState = AgentStepBoard["nodes"][number]["state"];
/** What the receipt reads of a run-view turn (`AgentTurnView`) and its round: the round's run id and the questions it waits on. */
export interface InputReceiptTurn { turn_id: string; kind: string; text: string; steer?: AgentTurnSteer }
export interface InputReceiptRound {
  run_id?: string; awaiting_input?: readonly unknown[];
  /** The steps the reply `read_by` added to the list of this round (SDK `stepsAddedOn`), read again each time the receipt is drawn. Undefined
   * while the list is not read yet: what it then holds was there before, and is no news. */
  added?(read_by: string): readonly InputReceiptStep[] | undefined;
  /** Opens a step where the page shows it. */
  openStep?(id: string): void;
}
/** A step on the conversation's board, its state in the page's own words. */
export interface InputReceiptStep { readonly id: string; readonly title: string; readonly state: string }
/** What the tray reads of an input waiting in the session for the next round (`AgentQueuedInput`). */
/** `text` is empty for a note of the Host's, which is not listed, and for another session's update, which is named by whose it is. */
export interface InputReceiptQueued { input_id: string; text: string; source?: string }
/**
 * What the page that sent a supplement lets the person do from its receipt (stage 3b-2a). Each resolves to the words the
 * page says once (or nothing), or throws with them; the page reads its round again afterwards.
 */
export interface InputReceiptActions {
  /** Takes it back before the model saw it (`agent.inputs.withdraw`). */
  withdraw(inputId: string): Promise<string | void>;
  /** Sends the person's words as a new supplement naming this one (`about`).
   * An unconfirmed error can carry a read-only `checkSend` for this key. */
  correct(about: string, text: string, key: string): Promise<string | void>;
}
export interface InputReceipts {
  /** The same thread element is about to show another conversation. */
  release(owner: Element): void;
  /**
   * The receipt under one of the person's supplements, or the Host's mark on a note it wrote for them; null for anything
   * else. `owner` is the surface that draws it (the Assistant's thread, Coding's conversation): each keeps its own, so two
   * showing the same round do not pull one element back and forth. On one surface the same turn always gets the same
   * element back, changed in place, so an open detail stays open across repaints, and so does a correction being written in
   * it. Without `act` it only shows.
   */
  line(owner: Element, turn: InputReceiptTurn, round?: InputReceiptRound, act?: InputReceiptActions): HTMLElement | null;
  /**
   * 「N 条还没处理完」 (stage 3b-2b): what waits in the session for the next round, and what the latest round's ledger
   * leaves open, drawn from the receipts `owner` has drawn; null when nothing is open. `owner` is the surface that draws it,
   * the same as its receipts': each keeps its own element across repaints, so an open tray stays open. `queued` undefined: the
   * session's queue was not read this time (a round is live), so the tray says nothing about it, not that it is empty.
   */
  tray(owner: Element, queued: readonly InputReceiptQueued[] | undefined, round?: InputReceiptRound, act?: Pick<InputReceiptActions, "withdraw">): HTMLElement | null;
  /** A button that opens the receipt `owner` drew for the input, focus on its summary; null when it drew none (an earlier round not shown), so no button does nothing. */
  link(owner: Element, inputId: string): HTMLElement | null;
  /**
   * Whose words a step was added on, for the step's own place: the first the reply `read_by` of round `run_id` read, how many more it read with
   * them, and the way back. None where `owner` drew none, whether that round is not shown or nothing was read then.
   */
  source(owner: Element, run_id: string, read_by: string): { readonly text: string; open(): void } | undefined;
  /** What the receipt `owner` drew for the input says was added on reading it; empty when nothing was, or none was drawn. */
  added(owner: Element, inputId: string): string;
  /** The words for a plan step's state, the same everywhere a plan's step is shown (Coding's plan card; stage 3d-4). */
  step(state: AgentStepState): string;
  /** Draws again what `owner` shows: the board moved, and a step a receipt names may stand elsewhere now. */
  redraw(owner: Element): void;
}

/**
 * One receipt for every conversation that takes supplements: Coding's bubble and the Assistant's thread
 * (specs/ai-input-receipts §3.3, §4.2, §4.3; stage 3c).
 *
 * The fact line says what the runtime's ledger says (`steer.state`: sent, in the context, read, not read by the end of the round, taken
 * back) and never that the model followed it. Beside it stands the one effect the records prove: a step the AI added to its list in the
 * reply that read these words (120-3). Questions asked about the input get their own line while one waits.
 *
 * The receipt is a disclosure (`details`): the summary is the lines, the body answers what it can from the ledger today (the
 * questions, the steps added on reading it, and the ids behind each line). One polite status region per page says each change once, naming the supplement, and
 * never moves focus; the first paint says nothing, and the receipts themselves are `aria-live=off` so a surrounding log does
 * not say it twice.
 *
 * With the page's actions (§4.6, stage 3b-2a), the detail takes a supplement back while its round says no model has seen
 * it yet (`received`), and offers a correction to any it has not taken back: a few phrases fill an editable
 * sentence, and what is sent is the person's own words with `about` naming this input. Nothing is kept in Molis: the
 * original's 「你改为」 and the correction's 「纠正：针对」 are read from the corrections' `about` on the ledger.
 *
 * The tray of what is still open is `createInputTray`, made from these receipts' own pieces.
 */
export function createInputReceipts(readText: InputReceiptParts["readText"], tray: typeof createInputTray, correction: <E extends CorrectionEntry>(parts: InputReceiptParts, again: (entry: E) => void, tailFactory?: typeof createImeGuard) => (entry: E) => void, words: typeof RECEIPT_TEXT_KEYS, tailFactory?: typeof createImeGuard, press?: typeof afterPress): InputReceipts {
  const { FACT, QUESTION, STEP }: ReceiptWords = words;
  type Surface = { shown: Map<string, Shown>; notes: Map<string, HTMLElement>; byInput: Map<string, Shown>; fixes: Map<string, string[]> };
  type Shown = CorrectionEntry & { at: Surface; said: string; round?: InputReceiptRound; problem?: string };
  // What each surface drew: its receipts, which one is each input's latest, and the corrections it has seen of each input.
  const surfaces = new WeakMap<Element, Surface>();
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = "") => {
    const node = document.createElement(tag); node.className = cls; node.textContent = text; return node;
  };
  const say = (words: string) => window.molisAnnounce?.(words);
  const row = (list: HTMLElement, term: string, value: string) => { list.append(make("dt", "", term ? readText(term) : ""), make("dd", "", value)); };
  /** Both ends of a correction, as drawn on the same surface: the input this one corrects, and the latest one correcting it. */
  const ends = ({ at, turn }: Shown) => [at.byInput.get(turn.steer!.about ?? ""), at.byInput.get(at.fixes.get(turn.steer!.id)?.at(-1) ?? "")] as const;
  const button = (cls: string, text: string, click: () => void) => {
    const node = make("button", "mw-btn mw-btn--sm " + cls, text); node.type = "button"; node.addEventListener("click", click); return node;
  };
  const reveal = (entry: Shown | undefined) => { if (!entry) return; entry.root.open = true; entry.root.scrollIntoView({ block: "nearest" }); entry.root.querySelector("summary")?.focus(); };
  const asking = (questions: readonly AgentInputQuestion[]) => {
    const open = questions.filter(one => one.state === "open").length;
    return open ? readText("common.input-receipts.question-about-waits-answer") : questions.some(one => one.state === "unresolved") ? readText("common.input-receipts.question-about-was-never-answered") : ""; };
  /** What the reply that read an input added, and how many other inputs it read at once. */
  const outcome = ({ at, turn: { steer }, round }: Shown) => {
    const read = steer!.state === "read" ? steer!.read_by : undefined, listed = round?.added?.(read ?? ""), steps = read ? listed ?? [] : [];
    return { steps, listed: !!listed, others: steps.length ? [...at.byInput.values()].filter(one => one.turn.steer!.read_by === read && one.round?.run_id === round?.run_id).length - 1 : 0 };
  };
  const addedText = ({ steps }: ReturnType<typeof outcome>) => !steps[0] ? "" : steps.length > 1
    ? readText("common.input-receipts.added-steps", { title: steps[0].title, n: steps.length }) : readText("common.input-receipts.added-step", { title: steps[0].title, state: steps[0].state });
  const body = ({ turn, round }: Shown, { steps, others }: Pick<ReturnType<typeof outcome>, "steps" | "others">) => {
    const steer = turn.steer!, part = make("div", "mw-receipt__body"), facts = make("dl", "mw-receipt__facts");
    part.append(make("p", "mw-receipt__note", readText("common.input-receipts.read-does-not-mean-followed-does-not-undo")), facts);
    row(facts, "common.input-receipts.run-record", readText(FACT[steer.state]) + readText("common.input-receipts.input") + steer.id);
    for (const [index, question] of (steer.questions ?? []).entries()) row(facts, index ? "" : "common.input-receipts.questions-about", readText(QUESTION[question.state]) + readText("common.input-receipts.question") + question.pending_id);
    if (!steps.length) return part;
    const list = make("ul", "mw-tray__list");
    list.setAttribute("aria-label", readText("common.input-receipts.steps-added"));
    for (const step of steps) {
      const li = make("li", "mw-receipt__acts");
      li.append(round?.openStep ? button("mw-btn--link", step.title, () => round.openStep!(step.id)) : make("span", "", step.title), make("span", "", step.state));
      list.append(li);
    }
    part.append(make("p", "mw-receipt__who", readText("common.input-receipts.steps-added")), list);
    if (others > 0) part.append(make("p", "mw-receipt__note", readText("common.input-receipts.read-together", { n: others })));
    return part;
  };
  const acts = (entry: Shown, part: HTMLElement) => {
    const steer = entry.turn.steer!, act = entry.act;
    const [about, latest] = ends(entry);
    const links = make("div", "mw-receipt__acts");
    if (about) links.append(button("mw-btn--link", readText("common.input-receipts.see-original"), () => reveal(about)));
    if (latest) links.append(button("mw-btn--link", readText("common.input-receipts.see-correction"), () => reveal(latest)));
    if (act && steer.state !== "withdrawn") {
      // Only a round under way can give one back from its receipt; one left waiting in the session is the session's to give back.
      if (steer.state === "received") links.append(button("mw-btn--secondary", readText("common.input-receipts.withdraw"), () => withdraw(entry)));
      else if (steer.state !== "unread") part.append(make("p", "mw-receipt__note", readText("common.input-receipts.ai-has-seen-so-can-t-be-withdrawn")));
      if (!entry.form) links.append(button("mw-btn--ghost", readText("common.input-receipts.correct"), () => correct(entry)));
    }
    if (entry.problem) part.append(make("p", "mw-receipt__problem", entry.problem));
    if (links.childElementCount) part.append(links);
  };
  /** A withdraw from a receipt or the tray: its words are said once; a refusal is kept on `holder` and said. */
  const attempt = async (holder: { problem?: string }, work: () => Promise<string | void>) => {
    holder.problem = undefined;
    try { const words = await work(); if (words) say(words); }
    catch (error) {
      const request = (globalThis as { molisWorkRequest?: { text?: (err: unknown, fallback?: string) => string } }).molisWorkRequest;
      const fallback = readText("common.error.unavailable");
      holder.problem = request?.text
        ? request.text(error, fallback)
        : (typeof error === "object" && error !== null && (error as Error).name === "Error" && typeof (error as Error).message === "string" && (error as Error).message ? (error as Error).message : fallback);
      say(holder.problem);
    }
  };
  const settled = press ? press(target => Boolean((target as Element).closest?.(".mw-receipt"))) : (paint: () => void) => paint();
  // What each receipt or tray is to show next, and the one drawing that shows it.
  const next = new WeakMap<HTMLElement, { parts: [summary: HTMLElement, part: HTMLElement, form?: HTMLElement]; paint(): void }>();
  /**
   * Draws `summary` and `part` in place of what `root` showed, keeping `form`; focus on what was redrawn moves to its new copy. A round
   * under way moves its steps at any time: what the person is pressing is replaced only once the press is over.
   */
  const redraw = (root: HTMLElement, ...parts: [summary: HTMLElement, part: HTMLElement, form?: HTMLElement]) => {
    const one = next.get(root) ?? { parts, paint() {
      const [summary, part, form] = one.parts, focused = document.activeElement;
      const kept = focused && root.contains(focused) && !form?.contains(focused) ? focused.textContent : null;
      for (const child of [...root.children]) if (child !== form) child.remove();
      root.prepend(summary, part);
      if (kept !== null) ([...part.querySelectorAll("button")].find(node => node.textContent === kept) ?? summary).focus();
    } };
    one.parts = parts; next.set(root, one);
    if (root.childElementCount) settled(one.paint); else one.paint();
  };
  const withdraw = async (entry: Shown) => {
    // The receipt's own fact line says 「已撤回」 once the round's record does; the page adds words only where it will not.
    await attempt(entry, () => entry.act!.withdraw(entry.turn.steer!.id));
    draw(entry, true);
  };
  const draw = (entry: Shown, force = false) => {
    const { turn, round, root } = entry, steer = turn.steer!;
    const waits = (round?.awaiting_input ?? []).length > 0 && (steer.state === "received" || steer.state === "applied");
    const fact = readText(waits ? "common.input-receipts.added-turn-question-still-waits-answer" : FACT[steer.state]);
    const ask = asking(steer.questions ?? []);
    const [about, fixed] = ends(entry), made = outcome(entry), added = addedText(made);
    const link = steer.about
      ? readText("common.input-receipts.corrects", {
        target: about ? readText("common.punctuation.quoted", { value: about.turn.text }) : readText("common.input-receipts.earlier-one"),
      })
      : fixed ? readText("common.input-receipts.changed", { text: fixed.turn.text }) : "";
    const key = JSON.stringify([fact, ask, steer, link, Boolean(entry.act), added, made]), before = entry.said ? JSON.parse(entry.said) as [string, string, unknown, string, boolean, string, { listed: boolean }] : null;
    if (!force && entry.said === key) return;
    const summary = make("summary", ""), head = make("span", "mw-receipt__fact", fact), part = body(entry, made);
    summary.append(head);
    if (added) summary.append(make("span", "mw-receipt__added", added));
    if (ask) summary.append(make("span", "mw-receipt__ask", ask));
    if (link) summary.append(make("span", "mw-receipt__link", link));
    acts(entry, part);
    root.dataset.state = waits ? "waiting" : steer.state; root.setAttribute("aria-live", "off");
    // A correction being written stays where it is, focus and words untouched: only what comes before it is drawn again,
    // and focus on what was redrawn moves to its new copy rather than falling back to the page.
    redraw(root, summary, part, entry.form);
    if (before) { const words = turn.text;
      if (before[0] !== fact) say(readText("common.input-receipts.supplement", { text: words, fact }));
      if (ask && before[1] !== ask) say(ask);
      // Once, as the steps come: their states move with the board, which says so itself.
      if (added && !before[5] && before[6].listed) say(added);
    }
    entry.said = key;
  };
  /** The latest drawing of each input on the surface `owner`, each with a way to open it (the tray's items). It opens the
   * latest drawing at the click: a list kept because it reads the same still opens a supplement carried into a later round. */
  const latest = (owner: Element) => {
    const at = surfaces.get(owner);
    return at ? [...at.byInput.values()].map(entry => ({ turn: entry.turn, round: entry.round, open: () => reveal(at.byInput.get(entry.turn.steer!.id)) })) : [];
  };
  // What the tray and the correction form share of the receipts.
  const parts = { readText, say, make, button, latest, attempt, redraw }, correct = correction<Shown>(parts, entry => draw(entry, true), tailFactory);
  const queue = tray(parts);
  return {
    tray: queue.draw,
    release(owner) {
      surfaces.get(owner)?.shown.forEach(entry => { entry.form = undefined; entry.act = undefined; });
      surfaces.delete(owner);
      queue.release(owner);
    },
    link(owner, inputId) {
      const entry = surfaces.get(owner)?.byInput.get(inputId);
      return entry ? button("mw-btn--link", readText("common.input-receipts.link-about", { text: entry.turn.text }), () => reveal(entry)) : null;
    },
    added(owner, inputId) { const entry = surfaces.get(owner)?.byInput.get(inputId); return entry ? addedText(outcome(entry)) : ""; },
    step: state => readText(STEP[state]),
    source(owner, run_id, read_by) {
      const [first, ...others] = [...surfaces.get(owner)?.byInput.values() ?? []].filter(one => one.round?.run_id === run_id && one.turn.steer!.read_by === read_by);
      return first && { text: others.length ? readText("common.input-receipts.link-origins", { text: first.turn.text, n: others.length + 1 }) : readText("common.input-receipts.link-origin", { text: first.turn.text }), open: () => reveal(first) };
    },
    // One of another conversation's, kept for when it is shown again, has another list: this one says nothing of it.
    redraw(owner) { surfaces.get(owner)?.shown.forEach(entry => { if (entry.root.isConnected) draw(entry); }); },
    line(owner, turn, round, act) {
      const steer = turn.steer;
      if (!steer) return null;
      if (turn.kind !== "user" && turn.kind !== "notice") return null;
      // Known by its round and input id: a turn id only counts within one round, the page draws every round, and a supplement
      // a round did not read is carried into the next under the same input id (decision D28).
      const at = surfaces.get(owner) ?? surfaces.set(owner, { shown: new Map(), notes: new Map(), byInput: new Map(), fixes: new Map() }).get(owner)!;
      const id = round?.run_id + " " + steer.id;
      if (turn.kind === "notice") {
        // One mark for a note, however often its round is drawn: the caller finds it where it put it.
        const note = at.notes.get(id) ?? make("small", "mw-receipt mw-receipt--host", ""), words = readText("common.input-receipts.note-molis-not-words");
        if (note.textContent !== words) note.textContent = words;
        at.notes.set(id, note);
        return note;
      }
      const entry = at.shown.get(id) ?? { at, root: make("details", "mw-receipt"), said: "", turn };
      Object.assign(entry, { turn, round, act }); at.shown.set(id, entry); at.byInput.set(steer.id, entry);
      const list = steer.about ? at.fixes.get(steer.about) ?? [] : [];
      // A correction seen for the first time changes its original's receipt too: each surface that draws it redraws its own copy.
      if (steer.about && !list.includes(steer.id)) { at.fixes.set(steer.about, [...list, steer.id]); const original = at.byInput.get(steer.about); draw(entry); if (original) draw(original); }
      else draw(entry);
      return entry.root;
    },
  };
}

/** The receipt a correction is written in: its element, its supplement and actions, the open form, the key of words sent. */
type Correction = { key: string; text: string; checkSend?: () => Promise<"sent" | "not-sent" | "unknown"> };
export interface CorrectionEntry { root: HTMLDetailsElement; turn: InputReceiptTurn; act?: InputReceiptActions; form?: HTMLFormElement; fix?: Correction }

/**
 * 「更正…」 (stage 3b-2a): a form in the receipt whose choices fill in a sentence the person can change; what is sent is
 * their words naming this supplement (`about`), under one key until it arrives. Esc or 取消 closes it, focus back on 「更正…」.
 */
export function createCorrection<E extends CorrectionEntry>({ readText, say, make, button }: InputReceiptParts, again: (entry: E) => void, tailFactory?: typeof createImeGuard): (entry: E) => void {
  return (entry: E) => {
    const steer = entry.turn.steer!;
    const form = entry.form = make("form", "mw-receipt__body"), area = make("textarea", "mw-textarea"), status = make("p", "mw-receipt__note");
    const phrases = [readText("common.input-receipts.not-what-i-meant-instead"),
      readText("common.input-receipts.about"), readText("common.input-receipts.one-more-thing")];
    const choices = make("div", "mw-receipt__acts"), submit = readText("common.input-receipts.send-correction");
    const send = make("button", "mw-btn mw-btn--sm mw-btn--primary", submit);
    const tell = (words: string, problem = false) => { status.textContent = words; status.hidden = false; status.className = problem ? "mw-receipt__problem" : "mw-receipt__note"; };
    let edited = false;
    area.addEventListener("input", () => { edited = true; });
    const pending = () => {
      send.textContent = readText("common.input-receipts.check");
      tell(readText("common.input-receipts.pending"), true);
    };
    if (entry.fix?.checkSend) { area.value = entry.fix.text; pending(); }
    for (const phrase of phrases) choices.append(button("mw-btn--secondary", phrase, () => {
      edited = true;
      area.value = !area.value.trim() || phrases.includes(area.value) ? phrase : area.value + "\n" + phrase; area.focus(); area.selectionStart = area.value.length;
    }));
    const close = () => {
      imeTail?.reset();
      const focused = form.contains(document.activeElement);
      entry.form = undefined; form.remove(); again(entry);
      if (focused) entry.root.querySelector<HTMLElement>(".mw-receipt__acts .mw-btn--ghost")?.focus({ preventScroll: true });
    };
    const imeTail = tailFactory ? tailFactory() : null;
    if (imeTail) imeTail.bind(form);
    const done = make("div", "mw-receipt__acts");
    done.append(send, button("mw-btn--ghost", readText("common.control.cancel"), close));
    area.setAttribute("aria-label", readText("common.input-receipts.correct-2") + readText("common.punctuation.quoted", { value: entry.turn.text }));
    status.setAttribute("role", "status"); status.hidden = true;
    form.append(make("p", "mw-receipt__note", readText("common.input-receipts.correction-goes-out-new-supplement-that-points-one")), choices, area, status, done);
    form.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      if (imeTail ? imeTail.isActive(event) : event.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      close();
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (send.disabled || entry.form !== form || !entry.act) return;
      const text = area.value.trim();
      if (!entry.fix?.checkSend) {
        if (!text || phrases.includes(area.value)) { tell(readText("common.input-receipts.write-what-should-change"), true); return; }
        if (entry.fix?.text !== text) entry.fix = { key: crypto.randomUUID(), text };
      }
      const fix = entry.fix;
      send.disabled = true;
      try {
        let words: string | void = undefined;
        if (fix.checkSend) {
          const state = await fix.checkSend();
          if (entry.form !== form) return;
          if (state === "unknown") { pending(); return; }
          if (state === "not-sent") {
            delete fix.checkSend;
            send.textContent = submit;
            tell(readText("common.input-receipts.not-sent"));
            return;
          }
        } else {
          edited = false;
          tell(readText("common.input-receipts.sending"));
          words = await entry.act.correct(steer.id, fix.text, fix.key);
        }
        if (entry.fix === fix) entry.fix = undefined;
        if (entry.form !== form) return;
        const receipt = words || readText("common.input-receipts.correction-sent");
        say(receipt);
        // A delayed receipt can only close the exact draft it accepted.
        if (!edited && area.value.trim() === fix.text) close();
        else { send.textContent = submit; tell(receipt); }
      } catch (error) {
        const failure = error as Error & Pick<Correction, "checkSend">;
        if (failure.checkSend) fix.checkSend = failure.checkSend;
        if (entry.form !== form) return;
        const request = (globalThis as { molisWorkRequest?: { show?: (target: HTMLElement, err: unknown, fallback?: string) => void; text?: (err: unknown, fallback?: string) => string } }).molisWorkRequest;
        const fallback = readText("common.error.unavailable");
        if (fix.checkSend) pending();
        else if (request?.show) { status.hidden = false; status.className = "mw-receipt__problem"; request.show(status, error, fallback); }
        else tell(request?.text ? request.text(error, fallback) : (typeof error === "object" && error !== null && (error as Error).name === "Error" && typeof (error as Error).message === "string" && (error as Error).message ? (error as Error).message : fallback), true);
      } finally { send.disabled = false; }
    });
    again(entry);
    entry.root.open = true; entry.root.append(form); area.focus();
  };
}

/** What the tray and the correction form borrow from the receipts: the same small helpers, and the latest drawing of each input with a way to open it. */
export interface InputReceiptParts {
  /** The page's translate; `vars` fill the sentence's `{name}` placeholders after it is translated. */
  readText(text: string, vars?: Record<string, string | number>): string;
  say(words: string): void;
  make<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K];
  button(cls: string, text: string, click: () => void): HTMLButtonElement;
  latest(owner: Element): Array<{ turn: InputReceiptTurn; round?: InputReceiptRound; open(): void }>;
  attempt(holder: { problem?: string }, work: () => Promise<string | void>): Promise<void>;
  redraw(root: HTMLElement, summary: HTMLElement, part: HTMLElement): void;
}

/**
 * 「N 条还没处理完」 (§4.4, D37, D38; stage 3b-2b), for Coding and the Assistant alike. It lists only what the ledger has:
 * what waits in the session for the next round, which can be taken back one by one before it starts; and from the latest
 * round, what a question asked about it still waits on. Each item opens its receipt; its count is
 * said once when it changes, never on the first paint.
 */
export function createInputTray({ readText, say, make, button, latest, attempt, redraw }: InputReceiptParts) {
  const GROUPS = ["common.input-receipts.waiting-next-turn-takes-them", "common.input-receipts.question-about-them-still-waits-answer"];
  // One tray per surface that draws it, so a Coding page and the Assistant beside it showing the same round each keep their own.
  type Tray = { root: HTMLDetailsElement; said: string; run?: string; count?: number; problem?: string };
  const trays = new WeakMap<Element, Tray>();
  const open = (owner: Element, queued: readonly InputReceiptQueued[], round?: InputReceiptRound) => {
    const drawn = latest(owner), groups: { text: string; id: string; open?: () => void; queued?: boolean }[][] = GROUPS.map(() => []);
    for (const one of queued) if (one.text || one.source === "peer") groups[0]!.push({ text: one.text || readText("common.input-receipts.another-session"), id: one.input_id, open: drawn.find(item => item.turn.steer!.id === one.input_id)?.open, queued: true });
    for (const { turn, round: of, open: show } of drawn) {
      const steer = turn.steer!;
      // Only the latest round; one waiting in the session is listed with the queue.
      if (of?.run_id !== round?.run_id || queued.some(one => one.input_id === steer.id)) continue;
      if ((steer.questions ?? []).some(one => one.state === "open" || one.state === "unresolved")) groups[1]!.push({ text: turn.text, id: steer.id, open: show });
    }
    return groups;
  };
  const take = async (tray: Tray, inputId: string, act: Pick<InputReceiptActions, "withdraw">) => {
    await attempt(tray, async () => (await act.withdraw(inputId)) || readText("common.input-receipts.withdrawn"));
    tray.said = "";
  };
  const draw: InputReceipts["tray"] = (owner, queued, round, act) => {
    let tray = trays.get(owner);
    // A new round starts afresh (the same element), so its first count is not a change in the last one's.
    if (!tray || tray.run !== round?.run_id) trays.set(owner, tray = { root: tray?.root ?? make("details", "mw-receipt mw-tray"), said: "", run: round?.run_id });
    const { root } = tray;
    const groups = open(owner, queued ?? [], round), total = groups.flat().length;
    // With the queue unread, none open in the round is not none open at all.
    if (tray.count !== undefined && tray.count !== total && (total || queued)) say(total ? total + readText("common.input-receipts.still-open") : readText("common.input-receipts.nothing-still-open"));
    tray.count = total;
    if (!total) { tray.said = ""; return null; }
    const key = JSON.stringify([groups.map(group => group.map(item => [item.id, item.text, Boolean(item.open)])), tray.problem, Boolean(act)]);
    if (tray.said === key) return root;
    const summary = make("summary", ""), part = make("div", "mw-receipt__body");
    summary.append(make("span", "mw-receipt__fact", total + readText("common.input-receipts.still-open")));
    for (const [index, group] of groups.entries()) {
      if (!group.length) continue;
      const list = make("ul", "mw-tray__list");
      list.setAttribute("aria-label", readText(GROUPS[index]!));
      for (const item of group) {
        const li = make("li", "mw-receipt__acts");
        // An item with a receipt opens it; one that only waits in the session has nothing to open, so taking it back is its button.
        li.append(item.open ? button("mw-btn--link", item.text, item.open) : make("span", "", item.text));
        if (item.queued && act) li.append(button("mw-btn--secondary", readText("common.input-receipts.withdraw"), () => void take(tray, item.id, act)));
        list.append(li);
      }
      part.append(make("p", "mw-receipt__who", readText(GROUPS[index]!)), list);
    }
    if (tray.problem) part.append(make("p", "mw-receipt__problem", tray.problem));
    redraw(root, summary, part);
    tray.said = key;
    return root;
  };
  return { draw, release(owner: Element) { trays.delete(owner); } };
}

export const createReceiptClient = (readText: InputReceiptParts["readText"]): InputReceipts =>
  createInputReceipts(readText, createInputTray, createCorrection, RECEIPT_TEXT_KEYS, createImeGuard, afterPress);

/** The page program: `(translate) => InputReceipts`. The workbench makes one and hands it to the Assistant and every plugin (`host.receipts`). */
export const INPUT_RECEIPTS_CLIENT_SCRIPT = /* @__PURE__ */ (() => compactScript("(readText) => (" + createInputReceipts.toString() + ")(readText, " + createInputTray.toString() + ", " + createCorrection.toString() + ", " + JSON.stringify(RECEIPT_TEXT_KEYS) + ", " + createImeGuard.toString() + ", " + afterPress.toString() + ")"))();

/** The receipt's words in English (served through the workbench catalog, `apps/workbench/src/i18n/en.ts`). */
