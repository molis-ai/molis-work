import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, escapeHtml, icon, renderButton, renderSelect } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TodoWaitingPerson } from "../contract.js";
import type { TodoNudgeDraft } from "../nudge.js";
import { isoDay, readTodoPages, type TodoPage, type TodoRow } from "./page.js";

const uiText = globalThis.t;

/** What the person has on the letter so far. It outlives the panel, so closing it loses nothing; it goes once the nudge is recorded. */
interface Letter { subject: string; text: string; address: string; follow: string; readonly left: Set<string>; typed: boolean }
type Drafting = "drafting" | "ready" | "no-model" | "unread" | "failed";

const inDays = (today: string, days: number) => { const at = new Date(`${today}T12:00:00`); at.setDate(at.getDate() + days); return isoDay(at); };

/** One letter to one person about everything they are waited on for. It is drafted for the person, who may start typing at once. */
export function installNudge(page: TodoPage): void {
  const { host, state } = page, letters = new Map<string, Letter>();
  const draftAction = { capability_id: "todo.nudge.draft" };
  page.openNudge = async (person: TodoWaitingPerson) => {
    const items = await readTodoPages<TodoRow>(page.request, `/items?${new URLSearchParams({ view: "waiting", person: person.key })}`, host.scope.signal);
    if (!host.scope.alive || !items.length) return;
    const today = state.today || isoDay(new Date());
    const letter = letters.get(person.key) ?? { subject: "", text: "", address: person.contact?.address ?? "", follow: inDays(today, 2), left: new Set<string>(), typed: false };
    letters.set(person.key, letter);
    page.openSide("nudge", { title: uiText.text("todo.nudge.title"), back: `[data-todo-nudge="${CSS.escape(person.key)}"]` }, (body, signal) => {
      const on = (days: number) => ({ date: dateArg(inDays(today, days), "month-day") });
      const follows: [string, string][] = [[inDays(today, 1), uiText.text("todo.nudge.follow-tomorrow", on(1))], [inDays(today, 2), uiText.text("todo.nudge.follow-two-days", on(2))],
        [inDays(today, 7), uiText.text("todo.nudge.follow-week", on(7))], ["", uiText.text("todo.nudge.follow-never")]];
      const follow = renderSelect({ size: "sm", attrs: { "data-nudge-follow": true }, optionsHtml: follows.map(([day, label]) =>
        `<option value="${day}"${day === letter.follow ? " selected" : ""}>${escapeHtml(label)}</option>`).join("") });
      body.innerHTML = `${items.length > 1 ? `<div class="todo-nudge-items" role="group" aria-label="${escapeHtml(uiText.text("todo.nudge.items-label"))}">${items.map(item =>
          `<button type="button" class="todo-nudge-item" data-nudge-item="${escapeHtml(item.id)}">${icon("check")}<span>${escapeHtml(item.title)}</span></button>`).join("")}</div>` : ""}
        <div data-nudge-note aria-live="polite"></div>
        <div class="todo-nudge-letter" data-nudge-letter></div>
        <label class="todo-nudge-after"><span>${escapeHtml(uiText.text("todo.nudge.follow-label"))}</span>${follow}</label>
        <p class="mw-action-status" role="alert" data-nudge-error hidden></p>
        <div class="todo-side-acts">${renderButton({ label: uiText.text("todo.nudge.sent"), variant: "secondary", attrs: { "data-nudge-sent": true } })}${
          renderButton({ label: uiText.text("todo.nudge.later"), variant: "ghost", attrs: { "data-nudge-later": true } })}</div>`;
      const $ = <T extends HTMLElement = HTMLElement>(selector: string) => body.querySelector<T>(selector)!;
      const sent = $<HTMLButtonElement>("[data-nudge-sent]"), note = $("[data-nudge-note]"), error = $("[data-nudge-error]");
      let drafting: AbortController | null = null, stage: Drafting = "ready", raw = "", busy = false;
      // Typing is the person's letter: whatever was being drafted stops and never writes over it.
      const card = host.letter($("[data-nudge-letter]"), { to: letter.address, subject: letter.subject, text: letter.text }, { signal, onEdit: ({ to, subject, text }) => {
        Object.assign(letter, { address: to, subject, text, typed: Boolean(subject || text) });
        if (letter.typed && drafting) { drafting.abort(); drafting = null; stage = "ready"; paint(); }
      } });
      const asked = () => items.filter(item => !letter.left.has(item.id));
      const paint = () => {
        const none = asked().length === 0, waiting = stage === "drafting";
        for (const chip of body.querySelectorAll<HTMLElement>("[data-nudge-item]")) chip.setAttribute("aria-pressed", String(!letter.left.has(chip.dataset.nudgeItem!)));
        sent.disabled = busy || none;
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
        drafting?.abort();
        const ids = asked().map(item => item.id);
        if (!ids.length) { drafting = null; stage = "ready"; paint(); return; }
        const run = drafting = new AbortController();
        stage = "drafting";
        Object.assign(letter, { subject: "", text: "" });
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
        const answer = await host.actionAvailability(draftAction).catch(() => null);
        if (signal.aborted || letter.typed) return;
        if (answer && !answer.available) { stage = "no-model"; paint(); return; }
        await draft();
      };
      const chooseModel = async () => {
        const outcome = await host.returns.go({ kind: "model" }, {}, { signal }).catch(failure => { if (!isAbort(failure)) page.showFailure(failure); return null; });
        if (outcome?.status === "ready" && !signal.aborted && !letter.typed) await draft();
      };
      const record = async () => {
        if (busy) return;
        const ids = asked().map(item => item.id);
        busy = true;
        error.hidden = true;
        paint();
        try {
          const to = letter.address.trim();
          const payload = await page.request<{ batch_id: string }>("POST", "/nudge", { ids, follow_up_on: letter.follow || null, ...(to && !to.includes(",") ? { address: to } : {}) });
          letters.delete(person.key);
          if (!signal.aborted) page.closeSide(true);
          await page.load();
          if (state.selected && ids.includes(state.selected.id)) await page.openDetail(state.selected.id, true);
          page.showNote(uiText.text("todo.note.nudged", { who: person.who }), { undo: { batch_id: payload.batch_id } });
        } catch (failure) {
          busy = false;
          if (isAbort(failure)) return;
          if (signal.aborted) { page.showFailure(failure); return; }
          paint();
          error.hidden = false;
          molisWorkRequest.show(error, failure, uiText.text("todo.error.request"));
        }
      };
      $<HTMLSelectElement>("[data-nudge-follow]").addEventListener("change", event => { letter.follow = (event.target as HTMLSelectElement).value; }, { signal });
      sent.addEventListener("click", () => void record(), { signal });
      $("[data-nudge-later]").addEventListener("click", () => page.closeSide(true), { signal });
      body.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target : null;
        const chip = target?.closest<HTMLElement>("[data-nudge-item]")?.dataset.nudgeItem, act = target?.closest<HTMLElement>("[data-nudge-act]")?.dataset.nudgeAct;
        if (chip) {
          if (!letter.left.delete(chip)) letter.left.add(chip);
          // A letter the person has written in stays theirs; an untouched draft follows what it asks about.
          if (letter.typed || stage === "no-model") paint(); else void draft();
        } else if (act === "model") void chooseModel();
        else if (act === "again") void draft();
      }, { signal });
      paint();
      if (!letter.typed && !letter.text) void start();
      // Sent from the card: the page only writes down that it was, to whom.
      card.sent.then(({ letter: { to } }) => { letter.address = to; return record(); }, failure => { if (!isAbort(failure)) page.showNote(uiText.text("todo.note.letter-unconfirmed"), { failure: { error: failure } }); });
      return () => drafting?.abort();
    });
  };
}
