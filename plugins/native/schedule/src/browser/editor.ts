import { recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountRecurrenceEditor, type RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { addLocalDays, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleItem } from "../manifest.js";
import type { ScheduleSentence } from "../sentence.js";
import { renderForm, takerOf, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;

export type ScheduleHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "bindDirectoryPage" | "root" | "scope" | "pluginId" | "invokeAction" | "actionAvailability" | "showToast" | "readRefusal" | "onRefresh" | "confirm" | "returns" | "view" | "recordSelected" | "openBeside">;
export type ScheduleAction = "schedule.tasks.get" | "schedule.tasks.create" | "schedule.tasks.update" | "schedule.tasks.enabled" | "schedule.tasks.run" | "schedule.tasks.delete" | "schedule.sentence.read"
  | "schedule.takers.list" | "schedule.tasks.let" | "schedule.others.read" | "schedule.others.stop" | "schedule.others.hold";
export type Failure = Error & { status?: number; code?: string };

type CallAction = <O>(capability: ScheduleAction, input: unknown) => Promise<O>;
type ShowError = (slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void) => void;

/** What the person can write in the form, as one text to compare. */
const written = (draft: Draft): string => JSON.stringify([draft.title, draft.instructions, draft.mode, draft.mode === "once" ? [draft.date, draft.time] : draft.repeat, draft.hand]);
const isoWeekday = (day: string): number => new Date(`${day}T12:00:00`).getDay() || 7;

function draftOf(item: ScheduleItem | null): Draft {
  const tomorrow = addLocalDays(localDate(), 1), at = item?.run_at ? new Date(item.run_at) : null;
  const draft: Draft = {
    id: item?.id ?? null, title: item?.title ?? "", instructions: item?.instructions ?? "", mode: at ? "once" : "repeat",
    date: at ? localDate(at) : tomorrow, time: at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "09:00",
    repeat: item?.repeat ?? { rule: { unit: "week", every: 1, weekdays: [isoWeekday(tomorrow)] }, start: localDate(), time: "09:00", time_zone: null },
    hand: { plugin_id: item?.hand_to?.plugin_id ?? "", folder: item?.hand_to?.folder ?? "" },
    busy: false, error: null, opened: "",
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

function validateAndBuildSaveInput(draft: Draft, state: Pick<ScheduleState, "takers">): { readonly ok: true; readonly input: Record<string, unknown> } | { readonly ok: false; readonly field?: string; readonly message?: string } {
  if (!draft.instructions.trim()) return { ok: false, field: "instructions", message: uiText.text("schedule.error.instructions-missing") };
  if (!draft.title.trim()) return { ok: false, field: "title", message: uiText.text("schedule.error.title-missing") };
  const at = new Date(`${draft.date}T${draft.time}`), { time } = draft.repeat;
  if (draft.mode === "once" && !(at.getTime() > Date.now())) return { ok: false, field: "date", message: uiText.text("schedule.error.time-past") };
  if (draft.mode === "repeat" && time === null) return { ok: false };
  const { hand } = draft, to = takerOf(state, hand.plugin_id);
  if (!draft.id && hand.plugin_id && (!to || to.problem)) return { ok: false, field: "hand", message: uiText.text("schedule.error.hand-unavailable") };
  if (to && to.folders.length > 1 && !to.folders.some(one => one.workspace_id === hand.folder)) return { ok: false, field: "folder", message: uiText.text("schedule.error.hand-folder") };
  const before = draft.id ? JSON.parse(draft.opened) as unknown[] : null, now = JSON.parse(written(draft)) as unknown[];
  // An unchanged time is left out: sending it again would also turn a paused one on. So is an unchanged plugin.
  const same = (from: number, until: number) => before !== null && JSON.stringify(before.slice(from, until)) === JSON.stringify(now.slice(from, until)), timed = !same(2, 4), handed = before ? !same(4, 5) : hand.plugin_id !== "";
  const input = {
    title: draft.title,
    instructions: draft.instructions,
    ...(!timed ? {} : draft.mode === "once" ? { at: at.toISOString() } : { repeat: { ...draft.repeat, time } }),
    ...(!handed ? {} : { hand_to: hand.plugin_id ? { plugin_id: hand.plugin_id, ...(to && to.folders.length > 1 ? { folder: hand.folder } : {}) } : null }),
  };
  return { ok: true, input };
}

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
    // Keep the original rule until it is edited. Reading back untouched controls can lose a second end condition.
    onChange: value => { draft.repeat = value; onChange(); },
    ...(readable ? { read: text => host.invokeAction<RecurrenceReading>({ capability_id: recurrenceReadAction.capability_id }, { text, start: draft.repeat.start }) } : {}),
  });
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
    sentence.text = value("sentence") ?? sentence.text;
    onSentence(sentence.text);
    return;
  }
  if (!draft) return;
  draft.title = value("title") ?? draft.title;
  draft.instructions = value("instructions") ?? draft.instructions;
  draft.date = value("date") || draft.date;
  draft.time = value("time") || draft.time;
  const plugin_id = value("hand") ?? draft.hand.plugin_id;
  draft.hand = { plugin_id, folder: plugin_id === draft.hand.plugin_id ? value("folder") ?? draft.hand.folder : "" };
}

async function saveScheduleDraft(
  panel: HTMLElement,
  state: ScheduleState,
  call: CallAction,
  paintPanel: () => void,
  load: (more?: boolean, signal?: AbortSignal) => Promise<void>,
  recordLatest: (id: string, item: ScheduleItem | null) => void,
  readForm: () => void,
  create: (input: unknown) => Promise<ScheduleItem>,
  added: (item: ScheduleItem) => Promise<void>,
  askToLet: (item: ScheduleItem) => void,
): Promise<void> {
  const { draft } = state;
  if (!draft || draft.busy) return;
  readForm();
  const built = validateAndBuildSaveInput(draft, state);
  if (!built.ok) {
    if (built.field && built.message) {
      draft.error = new Error(built.message);
      draft.invalid = built.field;
      paintPanel();
      panel.querySelector<HTMLElement>(`[name="${built.field}"]`)?.focus();
    }
    return;
  }
  // While it is being saved the form stands still: what is sent is what is shown, and nothing typed meanwhile is lost with it.
  const hold = (busy: boolean) => { draft.busy = busy; if (state.draft === draft) panel.inert = busy; };
  hold(true);
  try {
    if (!draft.id) { await added(await create(built.input)); return; }
    const { item } = await call<{ item: ScheduleItem }>("schedule.tasks.update", { task_id: draft.id, ...built.input });
    recordLatest(item.id, item);
    if (state.draft === draft) { Object.assign(state, { draft: null, open: item.id, detail: item }); paintPanel(); }
    await load();
    askToLet(item);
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
  /** Asks the person at once whether work may go to the plugin they chose, where they do not let it yet. */
  askToLet: (item: ScheduleItem) => void,
  /** Who can make changes, read once the form or a line needs it. */
  readTakers: () => Promise<void>,
) {
  let editor: RecurrenceEditor | undefined;
  let editorLife: AbortController | undefined;
  let readable = false;
  let unfinished = "";

  const clearEditor = () => { editorLife?.abort(); editor = undefined; };
  const saveable = () => {
    // Update the summary in place. Changing the cached form markup on refresh would replace unsaved fields.
    const timing = panel.querySelector<HTMLElement>("[data-schedule-timing]");
    if (timing && state.draft?.mode === "repeat") timing.textContent = recurrenceTimingText(state.draft.repeat);
    const button = panel.querySelector<HTMLButtonElement>('[data-schedule-act="save"]');
    if (button && !button.hasAttribute("data-loading")) button.disabled = state.draft?.mode === "repeat" && editor?.usable() === false;
  };
  const readForm = () => syncFormToState(panel, state, text => { unfinished = text; });
  /** True when nothing written would be lost, or the person says it may be. A sentence is kept for the next time the line is opened. */
  async function leaveForm(): Promise<boolean> {
    if (state.draft?.busy || state.sentence?.busy) return false;
    readForm();
    if (!state.draft || written(state.draft) === state.draft.opened) return true;
    return host.confirm({
      title: uiText.text("schedule.leave.title"), body: uiText.text("schedule.leave.body"),
      confirmLabel: uiText.text("schedule.leave.confirm"), cancelLabel: uiText.text("schedule.leave.stay"), tone: "danger",
    });
  }
  async function write(item: ScheduleItem | null, draft?: Draft): Promise<void> {
    const origin = state.sentence, open = state.open;
    if (item && !await leaveForm()) return;
    // Whether a sentence can be read decides if its line is drawn, so it is known before the form opens.
    [readable] = await Promise.all([host.actionAvailability({ capability_id: recurrenceReadAction.capability_id }).then(answer => answer.available, () => false), readTakers()]);
    if (origin !== state.sentence || open !== state.open || state.draft) return;
    if (origin && !draft) {
      if (origin.busy) return;
      const { text } = origin;
      readForm();
      draft = draftFrom(origin.text, origin.text === text ? origin.read : null);
    }
    Object.assign(state, { draft: draft ?? draftOf(item), sentence: null });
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
    readForm();
    if (!sentence.text.trim()) return;
    Object.assign(sentence, { busy: true, read: null, error: null });
    paintPanel();
    try {
      const [answer] = await Promise.all([call<ScheduleSentence>("schedule.sentence.read", { text: sentence.text }), readTakers()]);
      if (state.sentence !== sentence) return;
      const to = takerOf(state, answer.hand_to?.plugin_id);
      // Which of several folders is the person's to say, so that is said in the form.
      if (!answer.title || !answer.once && !answer.repeat || answer.hand_to && (!to || to.problem || to.folders.length > 1)) return await write(null, draftFrom(sentence.text, answer));
      Object.assign(sentence, { busy: false, read: answer });
    } catch (error) {
      Object.assign(sentence, { busy: false, error: isAbort(error) ? null : error });
    }
    if (state.sentence !== sentence) return;
    paintPanel();
    panel.querySelector<HTMLElement>('[data-schedule-act="yes"]')?.focus({ preventScroll: true });
  }
  const create = async (input: unknown): Promise<ScheduleItem> => (await call<{ item: ScheduleItem }>("schedule.tasks.create", input)).item;
  async function added(item: ScheduleItem): Promise<void> {
    recordLatest(item.id, item);
    unfinished = "";
    Object.assign(state, { draft: null, sentence: null, open: item.id, detail: item, selected: item.id, history: false, expanded: null });
    paint();
    host.showToast(uiText.text("schedule.new.done"), { undo: () => run(async () => {
      await call("schedule.tasks.delete", { id: item.id });
      recordLatest(item.id, null);
      await load();
    }) });
    await load();
    inView();
    askToLet(item);
  }
  async function agree(): Promise<void> {
    const { sentence } = state, answer = sentence?.read;
    if (!sentence || !answer || sentence.busy) return;
    // Changed since it was read: what is said yes to is read first.
    const { text } = sentence;
    readForm();
    if (sentence.text !== text) return readSentence();
    sentence.busy = true;
    panel.inert = true;
    try {
      await added(await create({
        title: answer.title, instructions: answer.instructions, ...(answer.hand_to ? { hand_to: answer.hand_to } : {}),
        ...(answer.repeat ? { repeat: answer.repeat } : { at: new Date(`${answer.once!.date}T${answer.once!.time}`).toISOString() }),
      }));
    } catch (error) {
      if (state.sentence !== sentence) return;
      panel.inert = sentence.busy = false;
      sentence.error = isAbort(error) ? null : error;
      paintPanel();
    }
  }
  const save = () => saveScheduleDraft(panel, state, call, paintPanel, load, recordLatest, readForm, create, added, askToLet);
  function paintDraft(draft: Draft): void {
    // While a draft is open, its controls own the latest keystrokes and recurrence state.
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
