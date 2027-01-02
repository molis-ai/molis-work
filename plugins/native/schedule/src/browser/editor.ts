import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { mountRecurrenceEditor, type RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { addLocalDays, localDate, recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleItem } from "../manifest.js";
import type { ScheduleSentence } from "../sentence.js";
import { renderForm, takerOf, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;

export type ScheduleHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "bindDirectoryPage" | "root" | "scope" | "pluginId" | "invokeAction" | "actionAvailability" | "showToast" | "readRefusal" | "onRefresh" | "confirm" | "returns" | "view" | "recordSelected" | "openBeside">;
export type ScheduleAction = "schedule.tasks.get" | "schedule.tasks.created" | "schedule.tasks.create" | "schedule.tasks.update" | "schedule.tasks.enabled" | "schedule.tasks.run" | "schedule.tasks.delete" | "schedule.sentence.read"
  | "schedule.takers.list" | "schedule.tasks.let" | "schedule.others.read" | "schedule.others.stop" | "schedule.others.resume" | "schedule.others.hold";
export type Failure = Error & { status?: number; code?: string };

type CallAction = <O>(capability: ScheduleAction, input: unknown) => Promise<O>;
type ShowError = (slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void) => void;

const timingOf = (draft: Omit<Draft, "opened">) => JSON.stringify(draft.mode === "once" ? [draft.date, draft.time] : draft.repeat);
export const handOf = (hand: ScheduleItem["hand_to"]) => JSON.stringify([hand?.plugin_id ?? "", hand?.folder ?? ""]);
export const reviewOf = (item: ScheduleItem) => ({ reviewed_at: item.updated_at, reviewed_hand: item.hand_to });
const written = (draft: Omit<Draft, "opened">) =>
  ({ title: draft.title, instructions: draft.instructions, timing: timingOf(draft), hand: handOf(draft.hand) });
const changed = (draft: Draft) => {
  const before = draft.checking ?? draft.opened;
  return draft.title !== before.title || draft.instructions !== before.instructions || timingOf(draft) !== before.timing || handOf(draft.hand) !== before.hand;
};
function keepUnchanged(sent: Partial<Draft["opened"]>, fields: Draft["opened"]) {
  for (const key of ["title", "instructions", "timing", "hand"] as const) if (sent[key] !== fields[key]) delete sent[key];
}
const isoWeekday = (day: string): number => new Date(`${day}T12:00:00`).getDay() || 7;

function draftOf(item: ScheduleItem | null): Draft {
  const tomorrow = addLocalDays(localDate(), 1), at = item?.run_at ? new Date(item.run_at) : null;
  const fields: Omit<Draft, "opened"> = {
    source: item, title: item?.title ?? "", instructions: item?.instructions ?? "", mode: at ? "once" : "repeat",
    date: at ? localDate(at) : tomorrow, time: at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "09:00",
    repeat: item?.repeat ?? { rule: { unit: "week", every: 1, weekdays: [isoWeekday(tomorrow)] }, start: localDate(), time: "09:00", time_zone: null },
    hand: { plugin_id: item?.hand_to?.plugin_id ?? "", folder: item?.hand_to?.folder ?? "" },
    error: null,
  };
  return { ...fields, opened: written(fields) };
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
  if (!draft.source && hand.plugin_id && (!to || to.problem)) return { ok: false, field: "hand", message: uiText.text("schedule.error.hand-unavailable") };
  if (to && to.folders.length > 1 && !to.folders.some(one => one.workspace_id === hand.folder)) return { ok: false, field: "folder", message: uiText.text("schedule.error.hand-folder") };
  const before = draft.source ? draft.opened : null;
  // Leave untouched fields out. Repeating a time would turn a paused task on, and old words would replace edits from another window.
  const timed = !before || before.timing !== timingOf(draft), handed = before ? before.hand !== handOf(draft.hand) : hand.plugin_id !== "";
  const input = {
    ...(before?.title === draft.title ? {} : { title: draft.title }),
    ...(before?.instructions === draft.instructions ? {} : { instructions: draft.instructions }),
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
    const text = value("sentence") ?? sentence.text;
    if (text !== sentence.text) sentence.read = null;
    sentence.text = text;
    onSentence(sentence.text);
    return;
  }
  if (!draft) return;
  // A one-line input drops line breaks and a textarea normalizes them. A time edit must not rewrite either field.
  const title = value("title"), instructions = value("instructions");
  if (title !== undefined && title !== draft.title.replace(/[\r\n]/gu, "")) draft.title = title;
  if (instructions !== undefined && instructions !== draft.instructions.replace(/\r\n?/gu, "\n")) draft.instructions = instructions;
  draft.date = value("date") || draft.date;
  draft.time = value("time") || draft.time;
  const plugin_id = value("hand") ?? draft.hand.plugin_id;
  draft.hand = { plugin_id, folder: plugin_id === draft.hand.plugin_id ? value("folder") ?? draft.hand.folder : "" };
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
  let pending: { request_id: string; sent: Partial<Draft["opened"]> } | undefined;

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
    if (panel.inert || state.sentence?.busy) return false;
    readForm();
    if (!state.draft || !changed(state.draft)) return true;
    return host.confirm({
      title: uiText.text("schedule.leave.title"), body: uiText.text("schedule.leave.body"),
      confirmLabel: uiText.text("schedule.leave.confirm"), cancelLabel: uiText.text("schedule.leave.stay"), tone: "danger",
    });
  }
  async function write(item: ScheduleItem | null, answer?: ScheduleSentence): Promise<void> {
    const { sentence, open } = state, text = sentence?.text, read = sentence?.read;
    if (item && !await leaveForm()) return;
    // The page may have recovered the task or read another sentence while the form was being prepared.
    const [available] = await Promise.all([host.actionAvailability({ capability_id: recurrenceReadAction.capability_id }).then(answer => answer.available, () => false), readTakers()]);
    if (sentence !== state.sentence || open !== state.open || state.draft || panel.inert || sentence?.read !== read || sentence?.busy && !answer) return;
    readable = available;
    if (!item && !sentence) pending = undefined;
    readForm();
    const draft = sentence ? draftFrom(sentence.text, sentence.text === text ? answer ?? read ?? null : null) : draftOf(item);
    Object.assign(state, { draft, sentence: null });
    paint();
    panel.querySelector<HTMLElement>("[name=instructions]")?.focus();
  }
  /** One line to say it in, where a model can read it; the form otherwise. */
  async function begin(): Promise<void> {
    if (state.sentence) { panel.querySelector<HTMLElement>("[name=sentence]")?.focus(); return; }
    if (!await leaveForm()) return;
    if (!state.modelReady) return write(null);
    pending = undefined;
    Object.assign(state, { draft: null, open: null, detail: null, sentence: { text: unfinished, read: null, busy: false, error: null } });
    paint();
    panel.querySelector<HTMLElement>("[name=sentence]")?.focus();
  }
  async function readSentence(): Promise<void> {
    const { sentence } = state;
    if (!sentence || sentence.busy || panel.inert) return;
    readForm();
    if (!sentence.text.trim()) return;
    Object.assign(sentence, { busy: true, read: null, error: null });
    paintPanel();
    try {
      const [answer] = await Promise.all([call<ScheduleSentence>("schedule.sentence.read", { text: sentence.text }), readTakers()]);
      if (state.sentence !== sentence) return;
      const to = takerOf(state, answer.hand_to?.plugin_id);
      // Which of several folders is the person's to say, so that is said in the form.
      if (!answer.title || !answer.once && !answer.repeat || answer.hand_to && (!to || to.problem || to.folders.length > 1)) return await write(null, answer);
      Object.assign(sentence, { busy: false, read: answer });
    } catch (error) {
      Object.assign(sentence, { busy: false, error: isAbort(error) ? null : error });
    }
    if (state.sentence !== sentence) return;
    paintPanel();
    panel.querySelector<HTMLElement>('[data-schedule-act="yes"]')?.focus({ preventScroll: true });
  }
  /** Keep only local edits on top of the current task, including a change back after an unconfirmed save. */
  function editsOn(item: ScheduleItem, draft: Draft, sent: Partial<Draft["opened"]>): Draft | null {
    const edit = draftOf(item);
    if (sent.title !== draft.title) edit.title = draft.title;
    if (sent.instructions !== draft.instructions) edit.instructions = draft.instructions;
    if (sent.hand !== handOf(draft.hand) || !draft.source && item.needs_review && !item.hand_to) edit.hand = draft.hand;
    if (sent.timing !== timingOf(draft)) Object.assign(edit, { mode: draft.mode, date: draft.date, time: draft.time, repeat: draft.repeat });
    if (!changed(edit)) return null;
    edit.recovered = true;
    return edit;
  }

  // Check the receipt before validating a new time. The time that was accepted can have passed.
  async function recover(draft: Draft): Promise<boolean> {
    if (!pending) return false;
    const { request_id, sent } = pending;
    const { item } = await call<{ item: ScheduleItem | null }>("schedule.tasks.created", { request_id }).catch((error: unknown) => {
      // A refused hand-off removes the task. Keep the draft, but never re-create a missing task without another press.
      if (codeOf(error) === "schedule.not_found") pending = undefined;
      throw error;
    });
    if (!item) return false;
    added(item, true, editsOn(item, draft, sent));
    return true;
  }

  // The reply contains the whole task. Show it even if a separate refresh of the list fails.
  function showSaved(item: ScheduleItem, draft: Draft | null = null) {
    recordLatest(item.id, item);
    state.items = [item, ...state.items.filter(row => row.id !== item.id)];
    Object.assign(state, { draft, sentence: null, open: item.id, detail: item, selected: item.id, readError: null });
    paint();
    inView();
  }

  function added(item: ScheduleItem, replayed = false, draft: Draft | null = null) {
    const ask = !replayed || item.state === "on" && pending?.sent.hand === handOf(item.hand_to);
    pending = undefined;
    unfinished = "";
    state.history = false;
    state.expanded = null;
    showSaved(item, draft);
    if (draft || item.needs_review) return;
    if (replayed) host.showToast(uiText.text("schedule.new.recovered"));
    else host.showToast(uiText.text("schedule.new.done"), { undo: () => run(async () => {
      await call("schedule.tasks.delete", { id: item.id });
      recordLatest(item.id, null);
      await load();
    }) });
    if (ask) askToLet(item);
  }

  // A retry can be looking up a receipt before it makes a write. Never start another save on quit.
  let saving: Promise<void> | undefined;
  saveOnDraftFlush(document, () => saving?.then(() => {
    if (state.draft) throw new Error("Schedule still needs review");
  }), host.scope.signal);

  async function submit(draft: Draft) {
    try { await (saving = saveDraft(draft)); }
    finally { saving = undefined; }
  }

  async function saveDraft(draft: Draft): Promise<void> {
    if (!draft.source && await recover(draft)) return;
    let current = draft;
    if (draft.source && (draft.source.needs_review || draft.recovered || draft.checking)) {
      const { item } = await call<{ item: ScheduleItem }>("schedule.tasks.get", { id: draft.source.id });
      const edit = editsOn(item, draft, draft.checking ?? draft.opened);
      if (!edit) return showSaved(item);
      const before = draft.opened, now = edit.opened;
      // A later pause or another schedule needs a new decision. Unrelated changes to the words stand.
      if (draft.source.state !== item.state || draft.source.needs_review !== item.needs_review || before.timing !== now.timing || before.hand !== now.hand ||
        before.title !== now.title && edit.title !== now.title || before.instructions !== now.instructions && edit.instructions !== now.instructions)
        return showSaved(item, edit);
      current = edit;
    }
    const built = validateAndBuildSaveInput(current, state);
    if (!built.ok) {
      if (built.field && built.message) {
        draft.invalid = built.field;
        throw new Error(built.message);
      }
      return;
    }
    if (!current.source) {
      const fields = written(draft);
      pending ??= { request_id: crypto.randomUUID(), sent: fields };
      const { request_id, sent } = pending;
      // Either attempt could have landed if both replies were lost. Only unchanged fields are certain.
      keepUnchanged(sent, fields);
      try {
        const result = await call<{ item: ScheduleItem; replayed?: boolean }>("schedule.tasks.create", { ...built.input, request_id });
        added(result.item, result.replayed);
      } catch (error) {
        // The earlier save could have landed between the lookup and this write.
        if (codeOf(error) === "actions.request_reused" && await recover(draft)) return;
        throw error;
      }
      return;
    }
    const { source } = current;
    const input = { task_id: source.id, ...built.input, ...(current.recovered ? reviewOf(source) : {}) };
    const { item } = await call<{ item: ScheduleItem }>("schedule.tasks.update", input).catch((error: unknown) => {
      keepUnchanged(draft.checking ??= { ...draft.opened }, written(draft));
      throw error;
    });
    if (state.draft === draft) { showSaved(item); askToLet(item); }
  }

  async function save() {
    const { draft } = state;
    if (!draft || panel.inert) return;
    readForm();
    draft.invalid = undefined;
    panel.inert = true;
    try { await submit(draft); }
    catch (error) {
      if (state.draft !== draft || isAbort(error)) return;
      draft.error = error;
      panel.inert = false;
      paintPanel();
      if (draft.invalid) panel.querySelector<HTMLElement>(`[name="${draft.invalid}"]`)?.focus();
    } finally { if (state.draft === draft) panel.inert = false; }
  }
  async function agree(): Promise<void> {
    const { sentence } = state;
    if (!sentence || sentence.busy || panel.inert) return;
    readForm();
    if (!sentence.read) return readSentence();
    panel.inert = true;
    try {
      await submit(draftFrom(sentence.text, sentence.read));
    } catch (error) {
      if (state.sentence !== sentence || isAbort(error)) return;
      sentence.error = error;
      paintPanel();
    } finally { if (state.sentence === sentence) panel.inert = false; }
  }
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
