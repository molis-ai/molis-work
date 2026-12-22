import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, escapeHtml, icon, renderButton, renderInput, renderSelect, renderSkeleton } from "@molis-ai/molis-work-plugin-sdk/ui";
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
      const follows: [string, string][] = [[inDays(today, 1), "todo.nudge.follow-tomorrow"], [inDays(today, 2), "todo.nudge.follow-two-days"], [inDays(today, 7), "todo.nudge.follow-week"], ["", "todo.nudge.follow-never"]];
      const follow = renderSelect({ size: "sm", attrs: { "data-nudge-follow": true, "aria-label": uiText.text("todo.nudge.follow-label") }, optionsHtml: follows.map(([day, key]) =>
        `<option value="${day}"${day === letter.follow ? " selected" : ""}>${escapeHtml(day ? uiText.text(key, { date: dateArg(day, "month-day") }) : uiText.text(key))}</option>`).join("") });
      body.innerHTML = `<div class="todo-nudge-to"><span data-nudge-who></span><span data-nudge-known>${escapeHtml(letter.address)}</span>${
          renderButton({ label: uiText.text("todo.nudge.change-address"), variant: "link", size: "sm", attrs: { "data-nudge-change": true } })}${renderInput({ type: "email", size: "sm", value: letter.address, attrs: { "data-nudge-address": true, spellcheck: "false",
          autocomplete: "off", "aria-label": uiText.text("todo.field.address"), placeholder: uiText.text("todo.nudge.address-placeholder") } })}</div>
        ${items.length > 1 ? `<div class="todo-nudge-items" role="group" aria-label="${escapeHtml(uiText.text("todo.nudge.items-label"))}">${items.map(item =>
          `<button type="button" class="todo-nudge-item" data-nudge-item="${escapeHtml(item.id)}">${icon("check")}<span>${escapeHtml(item.title)}</span></button>`).join("")}</div>` : ""}
        <div data-nudge-note aria-live="polite"></div>
        <div class="todo-nudge-letter" data-nudge-box>
          <input class="todo-nudge-subject" data-nudge-subject aria-label="${escapeHtml(uiText.text("todo.nudge.subject"))}" placeholder="${escapeHtml(uiText.text("todo.nudge.subject"))}">
          <textarea class="todo-nudge-text" data-nudge-text data-fit rows="7" aria-label="${escapeHtml(uiText.text("todo.nudge.letter"))}"></textarea>
          <div class="todo-nudge-wait" data-nudge-wait hidden>${renderSkeleton()}${renderSkeleton()}${renderSkeleton()}</div>
        </div>
        <p class="mw-action-status" role="alert" data-nudge-error hidden></p>
        <div class="todo-side-acts">${renderButton({ label: uiText.text("todo.nudge.copy"), attrs: { "data-nudge-copy": true } })}${
          renderButton({ label: uiText.text("todo.nudge.sent"), variant: "secondary", attrs: { "data-nudge-sent": true } })}${
          renderButton({ label: uiText.text("todo.nudge.later"), variant: "ghost", attrs: { "data-nudge-later": true } })}</div>
        <p class="todo-nudge-after">${escapeHtml(uiText.text("todo.nudge.follow-before"))}${follow}${escapeHtml(uiText.text("todo.nudge.follow-after"))}</p>`;
      const $ = <T extends HTMLElement = HTMLElement>(selector: string) => body.querySelector<T>(selector)!;
      const subject = $<HTMLInputElement>("[data-nudge-subject]"), area = $<HTMLTextAreaElement>("[data-nudge-text]"), address = $<HTMLInputElement>("[data-nudge-address]");
      const copy = $<HTMLButtonElement>("[data-nudge-copy]"), sent = $<HTMLButtonElement>("[data-nudge-sent]"), note = $("[data-nudge-note]"), error = $("[data-nudge-error]");
      let drafting: AbortController | null = null, stage: Drafting = "ready", raw = "", busy = false;
      const asked = () => items.filter(item => !letter.left.has(item.id));
      $("[data-nudge-who]").textContent = uiText.text("todo.nudge.to", { who: person.who || uiText.text("todo.review.someone") });

      // Known, the address is read; unknown or being changed, it is a field.
      const addressing = (editing: boolean) => { address.hidden = !editing; $("[data-nudge-known]").hidden = $("[data-nudge-change]").hidden = editing; };
      addressing(!letter.address);
      const paint = () => {
        const none = asked().length === 0, waiting = stage === "drafting";
        for (const chip of body.querySelectorAll<HTMLElement>("[data-nudge-item]")) chip.setAttribute("aria-pressed", String(!letter.left.has(chip.dataset.nudgeItem!)));
        $("[data-nudge-wait]").hidden = !waiting;
        area.placeholder = waiting ? "" : uiText.text("todo.nudge.letter-placeholder");
        copy.disabled = busy || none || !area.value.trim();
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
      const show = () => { subject.value = letter.subject; area.value = letter.text; window.molisFit?.(area); };
      const draft = async () => {
        drafting?.abort();
        const ids = asked().map(item => item.id);
        if (!ids.length) { drafting = null; stage = "ready"; paint(); return; }
        const run = drafting = new AbortController();
        stage = "drafting";
        Object.assign(letter, { subject: "", text: "" });
        show();
        paint();
        try {
          const answer = await page.request<TodoNudgeDraft>("POST", "/nudge/draft", { ids }, AbortSignal.any([signal, run.signal]));
          if (run !== drafting || signal.aborted) return;
          if (answer.raw_reply !== undefined) { raw = answer.raw_reply; stage = "unread"; }
          else { Object.assign(letter, { subject: answer.subject, text: answer.letter }); stage = "ready"; show(); }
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
      // Typing is the person's letter: whatever was being drafted stops and never writes over it.
      const typed = () => {
        letter.typed = Boolean(subject.value || area.value);
        Object.assign(letter, { subject: subject.value, text: area.value });
        if (drafting) { drafting.abort(); drafting = null; stage = "ready"; }
        paint();
      };
      const chooseModel = async () => {
        const outcome = await host.returns.go({ kind: "model" }, {}, { signal }).catch(failure => { if (!isAbort(failure)) page.showFailure(failure); return null; });
        if (outcome?.status === "ready" && !signal.aborted && !letter.typed) await draft();
      };
      const record = async () => {
        const ids = asked().map(item => item.id);
        busy = true;
        error.hidden = true;
        paint();
        try {
          const to = address.value.trim();
          const payload = await page.request<{ batch_id: string }>("POST", "/nudge", { ids, follow_up_on: letter.follow || null, ...(to ? { address: to } : {}) });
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
      area.addEventListener("input", () => { window.molisFit?.(area); typed(); }, { signal });
      subject.addEventListener("input", typed, { signal });
      $("[data-nudge-change]").addEventListener("click", () => { addressing(true); address.focus(); }, { signal });
      address.addEventListener("input", () => { letter.address = address.value; }, { signal });
      $<HTMLSelectElement>("[data-nudge-follow]").addEventListener("change", event => { letter.follow = (event.target as HTMLSelectElement).value; }, { signal });
      copy.addEventListener("click", () => void host.copyText(area.value).then(() => page.showNote(uiText.text("todo.nudge.copied")), failure => page.showFailure(failure)), { signal });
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
      show();
      paint();
      if (!letter.typed && !letter.text) void start();
      area.focus({ preventScroll: true });
      return () => drafting?.abort();
    });
  };
}
