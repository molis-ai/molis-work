import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { sameRecurrenceDays } from "@molis-ai/molis-work-plugin-sdk/recurrence";
import { mountRecurrenceEditor, type RecurrenceDraft, type RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { addLocalDays, dateArg, localDate, recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CreatedOnPage, ScheduleItem } from "../manifest.js";
import type { ScheduleSentence } from "../sentence.js";
import { renderForm, takerOf, timingLabel, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;

export type ScheduleHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "bindDirectoryPage" | "root" | "scope" | "pluginId" | "invokeAction" | "actionAvailability" | "showToast" | "readRefusal" | "onRefresh" | "confirm" | "returns" | "view" | "recordSelected" | "openBeside">;
export type ScheduleAction = "schedule.tasks.get" | "schedule.tasks.create_on_page" | "schedule.tasks.discard" | "schedule.tasks.update" | "schedule.tasks.enabled" | "schedule.tasks.run" | "schedule.tasks.delete" | "schedule.sentence.read"
  | "schedule.takers.list" | "schedule.tasks.let" | "schedule.others.read" | "schedule.others.stop" | "schedule.others.hold";
export type Failure = Error & { status?: number; code?: string };

type CallAction = <O>(capability: ScheduleAction, input: unknown) => Promise<O>;
type ShowError = (slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void) => void;

// Compare in the textarea's line endings and with the same outer trim as the store. Send the entered words.
const comparable = (text: string): string => text.trim().replace(/\r\n?/gu, "\n");
const written = (draft: Draft) => [
  comparable(draft.title), comparable(draft.instructions), JSON.stringify(draft.mode === "once" ? [draft.date, draft.time] : draft.repeat), JSON.stringify(draft.hand),
];
const isoWeekday = (day: string): number => new Date(`${day}T12:00:00`).getDay() || 7;

function draftOf(item: ScheduleItem | null): Draft {
  const tomorrow = addLocalDays(localDate(), 1), at = item?.run_at ? new Date(item.run_at) : null;
  const draft: Draft = {
    item, title: item?.title ?? "", instructions: item?.instructions ?? "", mode: at ? "once" : "repeat",
    date: at ? localDate(at) : tomorrow, time: at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "09:00",
    repeat: item?.repeat ?? { rule: { unit: "week", every: 1, weekdays: [isoWeekday(tomorrow)] }, start: localDate(), time: "09:00", time_zone: null },
    hand: { plugin_id: item?.hand_to?.plugin_id ?? "", folder: item?.hand_to?.folder ?? "" },
    busy: false, error: null, opened: [],
  };
  draft.opened = written(draft);
  return draft;
}

/** The form as a sentence was read; what was not understood stays as the form has it, and the words are all there. */
function draftFrom(text: string, read: ScheduleSentence | null): Draft {
  const draft = draftOf(null);
  Object.assign(draft, { title: read?.title ?? "", instructions: read?.instructions ?? text, ...(read?.hand_to ? { hand: { plugin_id: read.hand_to.plugin_id, folder: "" } } : {}) }, read?.once ? { mode: "once", ...read.once } : read?.repeat ? { repeat: read.repeat } : {});
  return draft;
}

function validateAndBuildSaveInput(draft: Draft, state: ScheduleState, before: string[] | null, now: string[]): { readonly ok: true; readonly input: Record<string, unknown> } | { readonly ok: false; readonly field?: string; readonly message?: string } {
  if (!draft.instructions.trim()) return { ok: false, field: "instructions", message: uiText.text("schedule.error.instructions-missing") };
  if (!draft.title.trim()) return { ok: false, field: "title", message: uiText.text("schedule.error.title-missing") };
  const { time } = draft.repeat;
  // An unchanged time is left out: sending it again would also turn a paused one on.
  const timed = !before || before[2] !== now[2];
  const at = new Date(`${draft.date}T${draft.time}`);
  if (timed && draft.mode === "once") {
    if (!draft.date) return { ok: false, field: "date", message: uiText.text("schedule.error.date-invalid") };
    if (!draft.time || !Number.isFinite(at.getTime()) || localDate(at) !== draft.date
        || at.getHours() !== Number(draft.time.slice(0, 2)) || at.getMinutes() !== Number(draft.time.slice(3, 5)))
      return { ok: false, field: "time", message: uiText.text("schedule.error.time-invalid") };
    if (at.getTime() <= Date.now()) return { ok: false, field: "date", message: uiText.text("schedule.error.time-past") };
  }
  if (timed && draft.mode === "repeat" && time === null) return { ok: false };
  const { hand } = draft, to = takerOf(state, hand.plugin_id);
  if (!draft.item && hand.plugin_id && (!to || to.problem)) return { ok: false, field: "hand", message: uiText.text("schedule.error.hand-unavailable") };
  if (to && to.folders.length > 1 && !to.folders.some(one => one.workspace_id === hand.folder)) return { ok: false, field: "folder", message: uiText.text("schedule.error.hand-folder") };
  const handed = before ? before[3] !== now[3] : hand.plugin_id !== "";
  const input = {
    ...(!handed ? {} : { hand_to: hand.plugin_id ? { plugin_id: hand.plugin_id, ...(to && to.folders.length > 1 ? { folder: hand.folder } : {}) } : null }),
    // Omitted fields keep the latest stored value, even if another caller saved while this form was open.
    ...(!before || before[0] !== now[0] ? { title: draft.title } : {}),
    ...(!before || before[1] !== now[1] ? { instructions: draft.instructions } : {}),
    ...(!timed ? {} : draft.mode === "once" ? { at: at.toISOString() } : { repeat: { ...draft.repeat, time } }),
  };
  return { ok: true, input };
}

// This compares the editor's two projections. The stored rule may use a different key order,
// list weekdays in another order, or spell out a default the controls leave implicit.
const sameRepeat = (a: RecurrenceDraft, b: RecurrenceDraft): boolean =>
  a.start === b.start && a.time === b.time && a.time_zone === b.time_zone
  && a.rule.until === b.rule.until && a.rule.count === b.rule.count && sameRecurrenceDays(a.rule, b.rule);

function mountDraftRecurrence(
  box: HTMLElement,
  draft: Draft,
  readable: boolean,
  host: ScheduleHost,
  onChange: () => void,
): readonly [RecurrenceEditor, AbortController] {
  const life = new AbortController();
  const editor = mountRecurrenceEditor(box, {
    value: draft.repeat,
    signal: AbortSignal.any([host.scope.signal, life.signal]),
    onChange: value => {
      const initial = draft.initialRepeat;
      draft.repeat = initial && sameRepeat(initial.shown, value) ? initial.original : value;
      onChange();
    },
    ...(readable ? { read: text => host.invokeAction<RecurrenceReading>({ capability_id: recurrenceReadAction.capability_id }, { text, start: draft.repeat.start }) } : {}),
  });
  // Keep the first projection across switching to Once and back, and across validation errors.
  draft.initialRepeat ??= { original: draft.repeat, shown: editor.value() };
  return [editor, life];
}

function syncFormToState(
  panel: HTMLElement,
  state: ScheduleState,
  onSentence: (text: string) => void,
): void {
  const { draft, sentence } = state, form = panel.querySelector<HTMLFormElement>("form");
  if (!form) return;
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value;
  if (sentence && !draft) {
    const text = value("sentence") ?? sentence.text;
    if (text !== sentence.text) sentence.read = null;
    sentence.text = text;
    onSentence(sentence.text);
    return;
  }
  if (!draft) return;
  draft.title = value("title") ?? draft.title;
  draft.instructions = value("instructions") ?? draft.instructions;
  draft.date = value("date") ?? draft.date;
  draft.time = value("time") ?? draft.time;
  const plugin_id = value("hand") ?? draft.hand.plugin_id;
  draft.hand = { plugin_id, folder: plugin_id === draft.hand.plugin_id ? value("folder") ?? draft.hand.folder : "" };
}

function confirmChanges(host: ScheduleHost, item: ScheduleItem, draft: Draft, input: Record<string, unknown>) {
  const messages: string[] = [];
  for (const field of ["title", "instructions"] as const) {
    if (field in input) messages.push(uiText.text("schedule.review.field", {
      field: field === "title" ? uiText.text("schedule.form.name") : uiText.text("schedule.form.instructions"),
      current: item[field], mine: draft[field],
    }));
  }
  const timed = "repeat" in input || "at" in input, restart = timed && item.state !== "on";
  if (timed) {
    // Even a past start can change which weeks a fortnightly task runs.
    const repeat = ({ start, ...rule }: RecurrenceDraft) => uiText.text("common.recurrence.with-start", {
      rule: recurrenceTimingText(rule), date: dateArg(start, "date"),
    });
    messages.push(uiText.text("schedule.reschedule.body", {
      current: item.repeat ? repeat(item.repeat) : timingLabel(item),
      mine: draft.mode === "repeat" ? repeat(draft.repeat) : timingLabel({ run_at: draft.date + "T" + draft.time, repeat: null }),
    }));
  }
  return host.confirm({
    title: restart ? uiText.text("schedule.reschedule.restart", {
      state: item.state === "paused" ? uiText.text("schedule.state.paused") : uiText.text("schedule.state.ended"),
    }) : timed ? uiText.text("schedule.reschedule.title") : uiText.text("schedule.review.title"),
    body: messages.join("\n\n"),
    confirmLabel: restart ? uiText.text("schedule.reschedule.enable") : timed ? uiText.text("schedule.reschedule.confirm") : uiText.text("schedule.form.save"),
    cancelLabel: uiText.text("schedule.leave.stay"), tone: "danger",
  });
}

async function saveScheduleDraft(
  host: ScheduleHost,
  panel: HTMLElement,
  state: ScheduleState,
  call: CallAction,
  paintPanel: () => void,
  load: (more?: boolean, signal?: AbortSignal) => Promise<void>,
  recordLatest: (id: string, item: ScheduleItem | null) => void,
  readForm: () => void,
  create: (input: Record<string, unknown>) => Promise<CreatedOnPage>,
  added: (made: CreatedOnPage) => Promise<void>,
  askToLet: (item: ScheduleItem) => void,
): Promise<void> {
  const { draft } = state;
  if (!draft || draft.busy) return;
  readForm();
  // While it is being saved the form stands still: what is sent is what is shown, and nothing typed meanwhile is lost with it.
  const hold = (busy: boolean) => { draft.busy = busy; if (state.draft === draft) panel.inert = busy; };
  hold(true);
  try {
    const { sent, opened, item: original } = draft, now = written(draft);
    const read = () => call<{ item: ScheduleItem }>("schedule.tasks.get", { id: original?.id });
    let result = sent && await read(), before = opened, review = false;
    if (sent && result) {
      // Only acknowledge fields actually sent. A different value, even the old one, may be a later edit.
      const saved = draftOf(result.item).opened;
      before = opened.map((value, i) => saved[i] === sent[i] || saved[i] === now[i] ? saved[i]! : value);
      review = before.some((value, i) => i < 3 && value !== now[i] && saved[i] !== sent[i])
        || (before[2] !== now[2] && result.item.state !== original?.state);
    }
    const built = validateAndBuildSaveInput(draft, state, original ? before : null, now);
    if (!built.ok) {
      hold(false);
      if (built.field && built.message) {
        draft.error = new Error(built.message);
        draft.invalid = built.field;
        paintPanel();
        panel.querySelector<HTMLElement>(`[name="${built.field}"]`)?.focus();
      }
      return;
    }
    if (!original) { await added(await create(built.input)); return; }
    if (Object.keys(built.input).length) {
      const latest = result?.item ?? original;
      const timed = "at" in built.input || "repeat" in built.input;
      if (review && !await confirmChanges(host, latest, draft, built.input)) {
        hold(false);
        draft.error = null;
        draft.invalid = undefined;
        paintPanel();
        return;
      }
      built.input.reviewed = {
        ...("title" in built.input ? { title: latest.title } : {}),
        ...("instructions" in built.input ? { instructions: latest.instructions } : {}),
        ...(timed ? { enabled: latest.state !== "paused", ...(latest.repeat ? { repeat: latest.repeat } : { at: latest.run_at }) } : {}),
      };
      result = await call<{ item: ScheduleItem }>("schedule.tasks.update", { task_id: original.id, ...built.input }).catch(error => {
        if (stepOf(error) === "check_result" || codeOf(error) === "actions.conflict") {
          draft.opened = before;
          draft.item = latest;
          draft.sent = now;
        }
        throw error;
      });
    }
    const { item } = result ?? await read();
    if (state.draft === draft) Object.assign(state, { draft: null, open: item.id, detail: item });
    recordLatest(item.id, item);
    if (Object.keys(built.input).length) askToLet(item);
    await load();
  } catch (error) {
    hold(false);
    if (isAbort(error)) return;
    draft.error = error;
    draft.invalid = undefined;
    if (state.draft === draft) paintPanel();
  }
}

/** Sentence intake, recurrence form editing, draft leave guards, and task save/create flows for Schedule. */
export function createScheduleEditor(
  host: ScheduleHost,
  panel: HTMLElement,
  state: ScheduleState,
  run: (task: () => Promise<unknown> | unknown) => void,
  call: CallAction,
  draw: (box: HTMLElement, html: string, revision?: string) => boolean,
  showError: ShowError,
  paint: () => void,
  paintPanel: () => void,
  load: (more?: boolean, signal?: AbortSignal) => Promise<void>,
  recordLatest: (id: string, item: ScheduleItem | null) => void,
  inView: () => void,
  askToLet: (item: ScheduleItem) => void,
  readTakers: () => Promise<void>,
) {
  let editor: RecurrenceEditor | undefined;
  let editorLife: AbortController | undefined;
  let readable = false;
  let unfinished = "", opening = 0;
  // Remember each unconfirmed submission on this form, including when a sentence becomes an editable draft.
  const attempts = new WeakMap<object, Map<string, string>>();

  const clearEditor = () => { editorLife?.abort(); editor = undefined; };
  const saveable = () => {
    // Update the summary in place. Changing the cached form markup on refresh would replace unsaved fields.
    const timing = panel.querySelector<HTMLElement>("[data-schedule-timing]");
    if (timing && state.draft?.mode === "repeat") timing.textContent = editor?.usable() === false
      ? uiText.text("schedule.error.repeat-invalid") : recurrenceTimingText(state.draft.repeat);
    const button = panel.querySelector<HTMLButtonElement>('[data-schedule-act="save"]');
    if (button && !button.hasAttribute("data-loading")) button.disabled = state.draft?.mode === "repeat" && editor?.usable() === false;
  };
  const readForm = () => syncFormToState(panel, state, text => { unfinished = text; });
  /** True when nothing written would be lost, or the person says it may be. A sentence is kept for the next time the line is opened. */
  async function leaveForm(): Promise<boolean> {
    if (state.draft?.busy || state.sentence?.busy && state.sentence.read) return false;
    readForm();
    const { draft } = state;
    if (!draft || !draft.sent && written(draft).every((value, i) => value === draft.opened[i])) return true;
    return host.confirm({
      title: uiText.text("schedule.leave.title"), body: uiText.text("schedule.leave.body"),
      confirmLabel: uiText.text("schedule.leave.confirm"), cancelLabel: uiText.text("schedule.leave.stay"), tone: "danger",
    });
  }
  async function write(item: ScheduleItem | null, answer?: ScheduleSentence): Promise<void> {
    if (item && !await leaveForm()) return;
    // Whether a sentence can be read decides if its line is drawn, so it is known before the form opens.
    const { sentence, draft: prior, open } = state, turn = ++opening;
    const [available] = await Promise.all([host.actionAvailability({ capability_id: recurrenceReadAction.capability_id }).then(answer => answer.available, () => false), readTakers()]);
    if (turn !== opening || sentence !== state.sentence || prior !== state.draft || open !== state.open || host.scope.signal.aborted) return;
    // Read at the hand-off: the sentence was still editable during the availability check.
    if (sentence) readForm();
    const draft = sentence ? draftFrom(sentence.text, answer ?? sentence.read) : draftOf(item);
    readable = available;
    const pending = sentence && attempts.get(sentence);
    if (!item && pending) attempts.set(draft, pending);
    Object.assign(state, { draft, sentence: null }, item ? {} : { open: null, detail: null });
    paint();
    panel.querySelector<HTMLElement>("[name=instructions]")?.focus();
  }
  /** One line to say it in, where a model can read it; the form otherwise. */
  async function begin(): Promise<void> {
    if (state.sentence) { panel.querySelector<HTMLElement>("[name=sentence]")?.focus(); return; }
    if (!await leaveForm()) return;
    if (!state.modelReady) return write(null);
    Object.assign(state, { draft: null, open: null, detail: null, sentence: { text: unfinished, read: null, busy: false, error: null } });
    paint();
    panel.querySelector<HTMLElement>("[name=sentence]")?.focus();
  }
  async function readSentence(): Promise<void> {
    const { sentence } = state;
    if (!sentence || sentence.busy) return;
    ++opening;
    readForm();
    if (!sentence.text.trim()) { paintPanel(); return; }
    Object.assign(sentence, { busy: true, read: null, error: null });
    paintPanel();
    try {
      const [answer] = await Promise.all([call<ScheduleSentence>("schedule.sentence.read", { text: sentence.text }), readTakers()]);
      if (state.sentence !== sentence) return;
      const to = takerOf(state, answer.hand_to?.plugin_id);
      if (!answer.title || !answer.once && !answer.repeat || answer.hand_to && (!to || to.problem || to.folders.length > 1)) return await write(null, answer);
      Object.assign(sentence, { busy: false, read: answer });
    } catch (error) {
      if (isAbort(error)) return;
      Object.assign(sentence, { busy: false, error });
    }
    if (state.sentence !== sentence) return;
    paintPanel();
    panel.querySelector<HTMLElement>('[data-schedule-act="yes"]')?.focus({ preventScroll: true });
  }
  const create = (input: Record<string, unknown>): Promise<CreatedOnPage> => {
    const form = state.draft ?? state.sentence!;
    const pending = attempts.get(form) ?? new Map<string, string>();
    const fields = JSON.stringify(input), request_id = pending.get(fields) ?? crypto.randomUUID();
    pending.set(fields, request_id);
    attempts.set(form, pending);
    return call<CreatedOnPage>("schedule.tasks.create_on_page", { ...input, request_id });
  };
  async function added({ item, creation_token }: CreatedOnPage): Promise<void> {
    unfinished = "";
    Object.assign(state, { draft: null, sentence: null, open: item.id, detail: item, selected: item.id, history: false, expanded: null, readError: null });
    recordLatest(item.id, item);
    if (!creation_token) host.showToast(uiText.text("schedule.new.recovered"));
    else host.showToast(uiText.text("schedule.new.done"), { undo: () => run(async () => {
      if (state.draft?.item?.id === item.id) throw new Error(uiText.text("schedule.error.discard-editing"));
      try {
        await call("schedule.tasks.discard", { id: item.id, creation_token });
        recordLatest(item.id, null);
      } finally { await load(); }
    }) });
    if (creation_token) askToLet(item);
    await load();
    inView();
  }
  async function agree(): Promise<void> {
    const { sentence } = state, answer = sentence?.read;
    if (!sentence || sentence.busy || !answer) return;
    // Changed since it was read: what is said yes to is read first.
    readForm();
    if (!sentence.read) return readSentence();
    ++opening;
    panel.inert = sentence.busy = true;
    try {
      await added(await create({
        title: answer.title, instructions: answer.instructions, ...(answer.hand_to ? { hand_to: answer.hand_to } : {}),
        ...(answer.repeat ? { repeat: answer.repeat } : { at: new Date(`${answer.once!.date}T${answer.once!.time}`).toISOString() }),
      }));
    } catch (error) {
      if (isAbort(error)) return;
      sentence.error = error;
      if (state.sentence === sentence) showError(panel.querySelector("[data-schedule-error]"), error, uiText.text("schedule.error.save"), () => run(agree));
    } finally {
      if (state.sentence === sentence) panel.inert = sentence.busy = false;
    }
  }
  const save = async () => {
    if (state.draft?.mode === "repeat" && editor?.usable() === false) return;
    return saveScheduleDraft(host, panel, state, call, paintPanel, load, recordLatest, readForm, create, added, askToLet);
  };
  function paintDraft(draft: Draft): void {
    if (draw(panel, renderForm(draft, state), draft.mode + draft.hand.plugin_id)) {
      const box = panel.querySelector<HTMLElement>("[data-schedule-recurrence]");
      clearEditor();
      if (box) [editor, editorLife] = mountDraftRecurrence(box, draft, readable, host, saveable);
    }
    for (const field of panel.querySelectorAll("[name]")) field.toggleAttribute("aria-invalid", field.getAttribute("name") === draft.invalid);
    showError(panel.querySelector("[data-schedule-error]"), draft.error, uiText.text("schedule.error.save"), () => run(save));
    saveable();
  }
  return [paintDraft, clearEditor, readForm, leaveForm, write, begin, readSentence, agree, save] as const;
}
