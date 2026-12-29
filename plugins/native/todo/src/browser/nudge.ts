import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, escapeHtml, icon, listArg, renderButton, renderSelect } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TodoWaitingPerson } from "../contract.js";
import type { TodoNudgeDraft, TodoNudged } from "../nudge.js";
import { isMailAddress } from "../shared.js";
import { isoDay, readTodoPages, type TodoPage, type TodoRow } from "./page.js";

const uiText = globalThis.t;

/** What the person has on the letter so far. It outlives the panel, so closing it loses nothing; it goes once the nudge is recorded. */
interface Letter {
  subject: string; text: string; address: string;
  /** In how many days to look again when nobody answered, or null for never. The day itself is worked out when the nudge is written down. */
  follow: number | null;
  /** What the person took out of the letter, and everything that was here when they last had it open. */
  readonly left: Set<string>; readonly seen: Set<string>;
  typed: boolean;
  /** What the draft asks about, so that one nobody touched is written again once that changed. */
  about: string;
  /** What the letter asked about when Send was pressed, from then until it is known what became of it and, if it went out, written down. */
  sending: Pick<TodoRow, "id" | "revision" | "title">[] | null;
}
type Drafting = "drafting" | "ready" | "no-model" | "unread" | "failed";

const inDays = (days: number) => { const at = new Date(); at.setHours(12, 0, 0, 0); at.setDate(at.getDate() + days); return isoDay(at); };
const FOLLOWS = [1, 2, 7, null] as const;
const FOLLOW_NAMES: Record<string, string> = { "1": "todo.nudge.follow-tomorrow", "2": "todo.nudge.follow-two-days", "7": "todo.nudge.follow-week" };

/** One letter to one person about everything they are waited on for. It is drafted for the person, who may start typing at once. */
export function installNudge(page: TodoPage): void {
  const { host, state } = page, letters = new Map<string, Letter>();
  const draftAction = { capability_id: "todo.nudge.draft" };
  page.openNudge = async (person: TodoWaitingPerson) => {
    if (letters.get(person.key)?.sending) { page.showNote(uiText.text("todo.note.letter-on-its-way", { who: person.who })); return; }
    const items = await readTodoPages<TodoRow>(page.request, `/items?${new URLSearchParams({ view: "waiting", person: person.key })}`, host.scope.signal);
    if (!host.scope.alive || !items.length) return;
    const letter = letters.get(person.key) ?? { subject: "", text: "", address: person.contact?.address ?? "", follow: 2, left: new Set<string>(), seen: new Set<string>(), typed: false, about: "", sending: null };
    letters.set(person.key, letter);
    // What joined since the person wrote is not in their words, so it is theirs to tick.
    for (const { id } of items) { if (letter.typed && !letter.seen.has(id)) letter.left.add(id); letter.seen.add(id); }
    page.openSide("nudge", { title: uiText.text("todo.nudge.title"), back: `[data-todo-nudge="${CSS.escape(person.key)}"]` }, (body, signal) => {
      const follow = renderSelect({ size: "sm", attrs: { "data-nudge-follow": true }, optionsHtml: FOLLOWS.map(days =>
        `<option value="${days ?? ""}"${days === letter.follow ? " selected" : ""}>${escapeHtml(days === null ? uiText.text("todo.nudge.follow-never") : uiText.text(FOLLOW_NAMES[days]!, { date: dateArg(inDays(days), "month-day") }))}</option>`).join("") });
      body.innerHTML = `${items.length > 1 || items.some(item => letter.left.has(item.id)) ? `<div class="todo-nudge-items" role="group" aria-label="${escapeHtml(uiText.text("todo.nudge.items-label"))}">${items.map(item =>
          `<button type="button" class="todo-nudge-item" data-nudge-item="${escapeHtml(item.id)}">${icon("check")}<span>${escapeHtml(item.title)}</span></button>`).join("")}</div>` : ""}
        <div data-nudge-note aria-live="polite"></div>
        <div class="todo-nudge-letter" data-nudge-letter></div>
        <label class="todo-nudge-after"><span>${escapeHtml(uiText.text("todo.nudge.follow-label"))}</span>${follow}</label>
        <p class="mw-action-status" role="alert" data-nudge-error hidden></p>
        <div class="todo-side-acts">${renderButton({ label: uiText.text("todo.nudge.sent"), variant: "secondary", attrs: { "data-nudge-sent": true } })}${
          renderButton({ label: uiText.text("todo.nudge.later"), variant: "ghost", attrs: { "data-nudge-later": true } })}</div>`;
      const $ = <T extends HTMLElement = HTMLElement>(selector: string) => body.querySelector<T>(selector)!;
      const sent = $<HTMLButtonElement>("[data-nudge-sent]"), note = $("[data-nudge-note]"), error = $("[data-nudge-error]");
      let drafting: AbortController | null = null, stage: Drafting = "ready", raw = "", busy = false, gone = false;
      const asked = () => items.filter(item => !letter.left.has(item.id));
      const about = () => JSON.stringify(asked().map(item => item.id));
      const place = $("[data-nudge-letter]");
      if (!letter.typed && letter.about !== about()) Object.assign(letter, { subject: "", text: "" });
      // Typing is the person's letter: whatever was being drafted stops and never writes over it.
      const card = host.letter(place, { to: letter.address, subject: letter.subject, text: letter.text }, { signal, onEdit: ({ to, subject, text }, written) => {
        letter.address = to;
        // Correcting the address alone is not writing the letter.
        if (written || letter.typed) Object.assign(letter, { subject, text, typed: written });
        if (letter.typed && stage !== "ready") { drafting?.abort(); drafting = null; stage = "ready"; paint(); }
      }, onSending: on => { letter.sending = on ? asked() : null; paint(); } });
      const paint = () => {
        const none = asked().length === 0, waiting = stage === "drafting";
        place.hidden = none;
        for (const chip of body.querySelectorAll<HTMLElement>("[data-nudge-item]")) { chip.setAttribute("aria-pressed", String(!letter.left.has(chip.dataset.nudgeItem!))); (chip as HTMLButtonElement).disabled = busy || letter.sending !== null; }
        // On its way the letter says what it says; once it went out, the button is there to write it down again if that failed.
        sent.disabled = busy || none || letter.sending !== null && !gone;
        const say = (text: string, action?: { name: string; label: string }) => {
          note.innerHTML = `<p class="mw-note">${icon("sparkles")}<span>${escapeHtml(text)}${action ? ` <button type="button" class="mw-btn mw-btn--link" data-nudge-act="${action.name}">${escapeHtml(action.label)}</button>` : ""}</span></p>`;
        };
        if (none) say(uiText.text("todo.nudge.none-left"));
        else if (waiting) say(uiText.text("todo.nudge.drafting"));
        else if (stage === "no-model") say(uiText.text("todo.nudge.no-model"), { name: "model", label: uiText.text("todo.nudge.choose-model") });
        else if (stage === "failed") say(uiText.text("todo.nudge.not-drafted"), { name: "again", label: uiText.text("todo.nudge.draft-again") });
        else if (stage === "unread") {
          say(uiText.text("todo.nudge.not-drafted"), { name: "again", label: uiText.text("todo.nudge.draft-again") });
          const kept = document.createElement("details"), words = document.createElement("summary"), text = document.createElement("pre");
          kept.className = "todo-batch-raw";
          words.textContent = uiText.text("todo.nudge.raw-reply");
          text.textContent = raw;
          kept.append(words, text);
          note.append(kept);
        } else note.replaceChildren();
      };
      const draft = async () => {
        if (letter.typed || busy || letter.sending || signal.aborted) return;
        drafting?.abort();
        const ids = asked().map(item => item.id);
        if (!ids.length) { drafting = null; stage = "ready"; paint(); return; }
        const run = drafting = new AbortController();
        stage = "drafting";
        Object.assign(letter, { subject: "", text: "", about: JSON.stringify(ids) });
        card.update({ subject: "", text: "" });
        paint();
        try {
          const answer = await page.request<TodoNudgeDraft>("POST", "/nudge/draft", { ids }, AbortSignal.any([signal, run.signal]));
          if (run !== drafting || signal.aborted) return;
          if (answer.raw_reply !== undefined) { raw = answer.raw_reply; stage = "unread"; }
          else { Object.assign(letter, { subject: answer.subject, text: answer.letter }); stage = "ready"; card.update({ subject: letter.subject, text: letter.text }); }
        } catch (failure) {
          if (isAbort(failure) || run !== drafting || signal.aborted) return;
          stage = (failure as { code?: string }).code === "actions.model_required" ? "no-model" : "failed";
        }
        drafting = null;
        paint();
      };
      const start = async () => {
        const requested = about();
        const answer = await host.actionAvailability(draftAction).catch(() => null);
        if (signal.aborted || letter.typed || requested !== about() || drafting) return;
        if (answer && !answer.available) { stage = answer.code === "actions.model_required" ? "no-model" : "failed"; paint(); return; }
        await draft();
      };
      const chooseModel = async () => {
        const outcome = await host.returns.go({ kind: "model" }, {}, { signal }).catch(failure => { if (!isAbort(failure)) page.showFailure(failure); return null; });
        if (outcome?.status === "ready" && !signal.aborted && !letter.typed) await draft();
      };
      const record = async () => {
        if (busy) return;
        const selected = letter.sending ?? asked(), to = letter.address.trim();
        const ids = selected.map(item => item.id), read_revisions = selected.map(({ id, revision }) => ({ id, revision }));
        if (!ids.length) return;
        busy = true;
        error.hidden = true;
        paint();
        let payload: TodoNudged;
        try {
          payload = await page.request<TodoNudged>("POST", "/nudge", { ids, read_revisions, follow_up_on: letter.follow === null ? null : inDays(letter.follow), ...(isMailAddress(to) ? { address: to } : {}) });
        } catch (failure) {
          busy = false;
          if (isAbort(failure)) return;
          // Nothing on screen any more to write it down with: the letter is kept, and the person says so from there.
          if (signal.aborted) { letter.sending = null; page.showNote(uiText.text("todo.note.nudge-not-recorded"), { failure: { error: failure } }); return; }
          paint();
          error.hidden = false;
          molisWorkRequest.show(error, failure, uiText.text("todo.error.request"));
          return;
        }
        letters.delete(person.key);
        if (!signal.aborted) page.closeSide(true);
        // A failed refresh does not undo the record or call for another send.
        try {
          await page.load();
          if (state.selected && ids.includes(state.selected.id)) await page.openDetail(state.selected.id, true);
        } catch (failure) {
          if (!isAbort(failure)) page.showFailure(failure);
          return;
        }
        if (!payload.batch_id) { page.showNote(uiText.text("todo.note.no-longer-waiting")); return; }
        const recorded = new Set(payload.items.map(item => item.id));
        const skipped = selected.filter(item => !recorded.has(item.id));
        const result = skipped.length ? uiText.text("todo.note.nudged-some", { count: recorded.size, skipped: listArg(skipped.map(item => item.title)) })
          : uiText.text("todo.note.nudged", { who: person.who });
        page.showNote(result, { undo: { batch_id: payload.batch_id } });
      };
      $<HTMLSelectElement>("[data-nudge-follow]").addEventListener("change", event => { const { value } = event.target as HTMLSelectElement; letter.follow = value ? Number(value) : null; }, { signal });
      sent.addEventListener("click", () => void record(), { signal });
      $("[data-nudge-later]").addEventListener("click", () => page.closeSide(true), { signal });
      body.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target : null;
        const chip = target?.closest<HTMLElement>("[data-nudge-item]")?.dataset.nudgeItem, act = target?.closest<HTMLElement>("[data-nudge-act]")?.dataset.nudgeAct;
        if (chip) {
          if (busy || letter.sending) return;
          if (!letter.left.delete(chip)) letter.left.add(chip);
          // A letter the person has written in stays theirs; an untouched draft follows what it asks about.
          if (letter.typed || stage === "no-model") paint(); else void draft();
        } else if (act === "model") void chooseModel();
        else if (act === "again") void draft();
      }, { signal });
      paint();
      if (!letter.typed && !letter.text && asked().length) void start();
      // Sent from the card: the page only writes down that it was, to whom.
      card.sent.then(({ letter: { to } }) => { gone = true; letter.address = to; return record(); }, failure => {
        const wasSending = letter.sending !== null;
        letter.sending = null;
        if (!isAbort(failure)) page.showFailure(failure, wasSending ? uiText.text("todo.note.letter-unconfirmed") : undefined);
      });
      return () => { drafting?.abort(); if (gone && !busy) letter.sending = null; };
    });
  };
}
