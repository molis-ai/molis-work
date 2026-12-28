import { recurrenceReadAction, type RecurrenceReading, type RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountRecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { sameRecurrenceDays } from "@molis-ai/molis-work-plugin-sdk/recurrence";
import { recurrenceTimingText, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TodoItem } from "../contract.js";
import { civil, isoDay, undoOf, type ItemPayload, type TodoPage } from "./page.js";

const uiText = globalThis.t;

/** The shared repeat editor for one todo. Nothing changes until the person presses Done. */
export function installRepeat(page: TodoPage): void {
  const { host, state } = page;
  page.openRepeat = async (item: TodoItem, back: string) => {
    const read = { capability_id: recurrenceReadAction.capability_id };
    // Whether a sentence can be read decides if its line is drawn, so it is known before the editor opens.
    const readable = await host.actionAvailability(read).then(answer => answer.available, () => false);
    if (!host.scope.alive) return;
    page.openSide("repeat", { title: uiText.text("todo.field.repeat"), back }, (body, signal) => {
      const start = item.due_date ?? item.planned_date ?? (state.today || isoDay(new Date()));
      const rule: RecurrenceRule = item.repeat?.rule ?? { unit: "week", every: 1, weekdays: [civil(start).getDay() || 7] };
      body.innerHTML = `<p class="todo-side-of" data-repeat-of></p><div data-repeat-editor></div><p class="mw-action-status" role="alert" data-repeat-error hidden></p>
        <div class="todo-side-acts">${renderButton({ label: uiText.text("todo.repeat.done"), attrs: { "data-repeat-done": true } })}${
          item.repeat ? renderButton({ label: uiText.text("todo.repeat.stop"), variant: "ghost", attrs: { "data-repeat-stop": true } }) : ""}</div>`;
      body.querySelector("[data-repeat-of]")!.textContent = item.title;
      const done = body.querySelector<HTMLButtonElement>("[data-repeat-done]")!, stop = body.querySelector<HTMLButtonElement>("[data-repeat-stop]");
      const error = body.querySelector<HTMLElement>("[data-repeat-error]")!;
      // Saving the same rule keeps the series. Only editing the rule restarts it on this to-do.
      const continuing = (draft: RecurrenceRule) => item.repeat && sameRecurrenceDays(draft, rule)
        && draft.count === rule.count && draft.until === rule.until ? item.repeat : null;
      const editor = mountRecurrenceEditor(body.querySelector<HTMLElement>("[data-repeat-editor]")!, {
        value: { rule, start, time: item.due_date ? item.due_time : null, time_zone: null }, signal, timeElsewhere: true,
        preview: draft => {
          const series = continuing(draft);
          return series ? { rule: series.rule, start: series.start, from: series.on } : undefined;
        },
        onChange: () => { done.disabled = !editor.usable(); },
        ...(readable ? { read: (text: string) => host.invokeAction<RecurrenceReading>(read, { text, start }) } : {}),
      });
      const save = async (repeat: RecurrenceRule | null) => {
        done.disabled = true;
        if (stop) stop.disabled = true;
        error.hidden = true;
        try {
          const payload = await page.post<ItemPayload>(item, "", { repeat });
          if (!signal.aborted) page.closeSide(true);
          await page.load();
          if (state.selected?.id === item.id) await page.openDetail(item.id, true);
          page.showNote(repeat ? uiText.text("todo.note.repeats", { rule: recurrenceTimingText({ rule: repeat }) }) : uiText.text("todo.note.repeat-stopped"), { undo: undoOf(payload) });
        } catch (failure) {
          if (isAbort(failure)) return;
          if (signal.aborted) { page.showFailure(failure); return; }
          done.disabled = !editor.usable();
          if (stop) stop.disabled = false;
          error.hidden = false;
          molisWorkRequest.show(error, failure, uiText.text("todo.error.request"));
        }
      };
      done.addEventListener("click", () => {
        if (!editor.usable()) return;
        const draft = editor.value().rule;
        void save(continuing(draft)?.rule ?? draft);
      }, { signal });
      stop?.addEventListener("click", () => void save(null), { signal });
      body.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
    });
  };
}
