import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { AutomaticReadResult, AutomaticRow } from "@molis-ai/molis-work-contracts/services/mainline";
import type { UiPageData, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { createFailureToast, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { mountRecurrenceEditor, type RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { addLocalDays, localDate, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleItem } from "../manifest.js";
import type { ScheduleSentence } from "../sentence.js";
import { nextMorning, renderDetail, renderForm, renderHead, renderList, renderOther, renderSentence, rowKey, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;
const PAGE = 100;

type ScheduleHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "scope" | "pluginId" | "invokeAction" | "actionAvailability" | "showToast" | "readRefusal" | "onRefresh" | "confirm" | "returns" | "view" | "recordSelected" | "openBeside">;
type ListPage = Page<ScheduleItem> & { readonly model_ready: boolean };
type ScheduleAction = "schedule.tasks.get" | "schedule.tasks.create" | "schedule.tasks.update" | "schedule.tasks.enabled" | "schedule.tasks.run" | "schedule.tasks.delete" | "schedule.sentence.read"
  | "schedule.others.read" | "schedule.others.stop" | "schedule.others.hold";
type Failure = Error & { status?: number; code?: string };

/** What the person can write in the form, as one text to compare. */
const written = (draft: Draft): string => JSON.stringify([draft.title, draft.instructions, draft.mode, draft.mode === "once" ? [draft.date, draft.time] : draft.repeat]);
const isoWeekday = (day: string): number => new Date(`${day}T12:00:00`).getDay() || 7;

function draftOf(item: ScheduleItem | null): Draft {
  const tomorrow = addLocalDays(localDate(), 1), at = item?.run_at ? new Date(item.run_at) : null;
  const draft: Draft = { id: item?.id ?? null, title: item?.title ?? "", instructions: item?.instructions ?? "", mode: at ? "once" : "repeat",
    date: at ? localDate(at) : tomorrow, time: at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "09:00",
    repeat: item?.repeat ?? { rule: { unit: "week", every: 1, weekdays: [isoWeekday(tomorrow)] }, start: localDate(), time: "09:00", time_zone: null }, busy: false, error: null, opened: "" };
  draft.opened = written(draft);
  return draft;
}
/** The form as a sentence was read; what was not understood stays as the form has it, and the words are all there. */
function draftFrom(text: string, read: ScheduleSentence | null): Draft {
  const draft = draftOf(null);
  Object.assign(draft, { title: read?.title ?? "", instructions: read?.instructions ?? text }, read?.once ? { mode: "once", ...read.once } : read?.repeat ? { repeat: read.repeat } : {});
  return draft;
}

/**
 * The Schedule page: one table of what the project does by itself, Schedule's own and everybody else's (`schedule.others.read`), and in it the row
 * that is open or being changed. Its own are read and written through its own actions; another's is stopped here and changed at its owner's.
 * What a run answered is the conversation's: the page opens it and shows none of it.
 */
export function scheduleClient(host: ScheduleHost): void {
  const { root, scope } = host;
  root.dataset.stageCustomLayout = "";
  mountPluginStage(root, { dataset: "schedule", label: uiText.text("schedule.directory.name"), body: `<div class="sch" data-schedule-page><div class="sch-main" data-schedule-main><div data-schedule-head></div><section class="sch-new" data-schedule-new></section><div data-schedule-list></div></div></div>` });
  const page = root.querySelector<HTMLElement>("[data-schedule-page]")!, [main, head, fresh, list] = ["main", "head", "new", "list"].map(name => page.querySelector<HTMLElement>(`[data-schedule-${name}]`)!) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  // What is open is one element, put where it belongs: in its row of the table, or above the table for a new one.
  const panel = Object.assign(document.createElement("div"), { className: "sch-panel" });
  const state: ScheduleState = { load: "loading", error: null, items: [], next: null, modelReady: true, others: [], othersRead: false, unread: null, heldUntil: null, open: null, detail: null, draft: null, sentence: null };
  const work = createPageWork(root), ime = createImeGuard(), toastFailure = createFailureToast(root, scope);
  ime.bind(page, scope.signal);
  let editor: RecurrenceEditor | undefined, editorLife: AbortController | undefined, readable = false, reads = 0, asks = 0, otherReads = 0, unfinished = "", shown: unknown = null;

  const fail = (error: unknown) => toastFailure(error, uiText.text("schedule.error.action"));
  const run = (task: () => Promise<unknown> | unknown) => { void Promise.resolve().then(task).catch(fail); };
  async function call<O>(capability: ScheduleAction, input: unknown): Promise<O> {
    try { return await host.invokeAction<O>({ capability_id: capability }, input); }
    catch (error) {
      if (isAbort(error)) throw error;
      const failure = (error && typeof error === "object" ? error : new Error(uiText.text("schedule.error.action"))) as Failure;
      failure.message = host.readRefusal(failure.status ?? 0, failure.code) || failure.message || uiText.text("schedule.error.action");
      throw failure;
    }
  }

  // ---- Drawing ---------------------------------------------------------------------------------------------------------------

  const drawn = new WeakMap<Element, string>();
  function draw(box: HTMLElement, html: string): boolean {
    if (drawn.get(box) === html) return false;
    const active = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? document.activeElement : null, inside = active && panel !== box && panel.contains(active);
    const key = active && ["data-schedule-row", "data-schedule-act", "data-schedule-mode", "name"].map(name => active.hasAttribute(name) ? `[${name}="${CSS.escape(active.getAttribute(name)!)}"]` : "").find(Boolean);
    const { scrollTop } = main;
    box.innerHTML = html;
    drawn.set(box, html);
    window.molisEnhanceDateInputs?.(box);
    if (box === list) place();
    main.scrollTop = scrollTop;
    if (inside) active.focus({ preventScroll: true }); else if (key) box.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
    return true;
  }
  function place(): void {
    const at = state.sentence || state.draft && !state.draft.id ? fresh : list.querySelector<HTMLElement>("[data-schedule-slot]");
    if (!at) panel.remove(); else if (panel.parentElement !== at) at.append(panel);
  }
  function showError(slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void): void {
    if (!slot) return;
    slot.hidden = !error;
    if (error) molisWorkRequest.show(slot, error, fallback, retry ? { retry, retry_save: retry } : undefined);
  }
  function paint(): void {
    draw(head, renderHead(state));
    // The table stands still while a row of it is being written in.
    if (!state.draft?.id || state.draft !== shown) draw(list, renderList(state));
    if (state.load === "failed") showError(list.querySelector("[data-schedule-load-error]"), state.error, uiText.text("schedule.error.load"), () => run(load));
    paintPanel();
    const item = state.draft || state.sentence ? null : state.detail;
    root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: host.pluginId, surface_title: uiText.text("schedule.directory.name"),
      ...(item ? { object: { kind: "schedule_task", id: item.id, version: item.updated_at, title: item.title } } : {}) }));
    // Whoever opened its tab may have known it by an older name.
    if (item) host.recordSelected?.(item.id, item.title);
  }
  function paintPanel(): void {
    const { draft, detail, sentence } = state;
    place();
    if ((draft ?? sentence) !== shown) { drawn.delete(panel); shown = draft ?? sentence; panel.inert = false; }
    if (!draft) {
      editorLife?.abort();
      editor = undefined;
      const other = state.others.find(row => rowKey(row) === state.open);
      draw(panel, sentence ? renderSentence(sentence) : other ? renderOther(other) : detail ? renderDetail(detail) : "");
      if (sentence) showError(panel.querySelector("[data-schedule-error]"), sentence.error, uiText.text("schedule.sentence.failed"), () => run(readSentence));
      return;
    }
    if (draw(panel, renderForm(draft))) {
      const box = panel.querySelector<HTMLElement>("[data-schedule-recurrence]");
      editorLife?.abort();
      editor = undefined;
      if (box) {
        const life = editorLife = new AbortController();
        editor = mountRecurrenceEditor(box, { value: draft.repeat, signal: AbortSignal.any([scope.signal, life.signal]),
          onChange: value => { draft.repeat = value; saveable(); },
          ...(readable ? { read: text => host.invokeAction<RecurrenceReading>({ capability_id: recurrenceReadAction.capability_id }, { text, start: draft.repeat.start }) } : {}) });
      }
    }
    for (const field of panel.querySelectorAll("[name]")) field.toggleAttribute("aria-invalid", field.getAttribute("name") === draft.invalid);
    showError(panel.querySelector("[data-schedule-error]"), draft.error, uiText.text("schedule.error.save"), () => run(save));
    saveable();
  }
  const saveable = () => {
    const button = panel.querySelector<HTMLButtonElement>('[data-schedule-act="save"]');
    if (button && !button.hasAttribute("data-loading")) button.disabled = state.draft?.mode === "repeat" && editor?.usable() === false;
  };

  // ---- Reading ---------------------------------------------------------------------------------------------------------------

  const pageOf = (answer: UiPageData): ListPage | undefined => answer.data as unknown as ListPage | undefined;
  /**
   * What was last said of a row by itself, by a read or a change, and when that was asked for: answers come in another order than they
   * were asked for, and the one asked for last counts. The table asked for after it says it again.
   */
  const said = new Map<string, { readonly asked: number; readonly item: ScheduleItem | null }>();
  function newest(id: string, asked: number, item: ScheduleItem | null): ScheduleItem | null {
    const held = said.get(id);
    if (held && held.asked > asked) return held.item;
    said.set(id, { asked, item });
    return item;
  }
  const otherOf = (id: string | null): AutomaticRow | undefined => id === null ? undefined : state.others.find(row => rowKey(row) === id);
  /** Reads the table again, as far as it is shown, and the open row. A later read's answer is not drawn over by an earlier one's. */
  async function load(more = false, signal: AbortSignal = scope.signal): Promise<void> {
    const turn = ++reads, asked = ++asks, want = state.items.length + (more ? PAGE : 0), open = otherOf(state.open) ? null : state.open;
    try {
      const items: ScheduleItem[] = [];
      let next: string | null = null, ready = state.modelReady;
      do {
        const answer = pageOf(await host.view.readData({ ...(next ? { input: { cursor: next } } : {}), signal }));
        if (!answer) throw new Error(uiText.text("schedule.error.load"));
        items.push(...answer.items); next = answer.next_cursor; ready = answer.model_ready;
        if (turn !== reads || signal.aborted) return;
      } while (next && items.length < want);
      const detail = open ? await read(open) : null;
      if (turn !== reads || signal.aborted) return;
      for (const [id, held] of said) if (held.asked < asked) said.delete(id);
      Object.assign(state, { load: "ready", error: null, items: items.flatMap(item => (said.has(item.id) ? said.get(item.id)!.item : item) ?? []), next, modelReady: ready });
      if (open && state.open === open) { state.detail = detail; if (!detail) state.open = null; }
    } catch (error) {
      if (turn !== reads || signal.aborted || isAbort(error)) return;
      if (state.load === "ready") { fail(error); return; }
      Object.assign(state, { load: "failed", error });
    }
    paint();
  }
  /** The others' rows. One that cannot be read runs all the same, so what is known of the rest stands and the page says whose is missing. */
  async function loadOthers(): Promise<void> {
    const turn = ++otherReads, opened = otherOf(state.open);
    try {
      const { items, issues, held_until } = await call<AutomaticReadResult>("schedule.others.read", {});
      if (turn !== otherReads) return;
      Object.assign(state, { othersRead: true, others: items, heldUntil: held_until, unread: issues.length ? [...new Set(issues.map(issue => issue.title))] : null });
    } catch (error) {
      if (turn !== otherReads || isAbort(error)) return;
      state.unread = [];
    }
    if (opened && state.open === rowKey(opened) && !otherOf(state.open)) state.open = null;
    paint();
  }
  const read = async (id: string): Promise<ScheduleItem | null> => {
    const asked = ++asks;
    try { return newest(id, asked, (await call<{ item: ScheduleItem }>("schedule.tasks.get", { id })).item); }
    catch (error) { if ((error as Failure).code === "schedule.not_found") return newest(id, asked, null); throw error; }
  };

  // ---- What is open ------------------------------------------------------------------------------------------------------------

  function readForm(): void {
    const { draft, sentence } = state, form = panel.querySelector<HTMLFormElement>("form");
    if (!form) return;
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value;
    if (sentence && !draft) { sentence.text = unfinished = value("sentence") ?? sentence.text; return; }
    if (!draft) return;
    draft.title = value("title") ?? draft.title;
    draft.instructions = value("instructions") ?? draft.instructions;
    draft.date = value("date") || draft.date;
    draft.time = value("time") || draft.time;
    const repeat = editor?.value();
    if (repeat) draft.repeat = repeat;
  }
  /** While it is being saved the form stands still: what is sent is what is shown, and nothing typed meanwhile is lost with it. */
  function hold(draft: Draft, busy: boolean): void {
    draft.busy = busy;
    if (state.draft === draft) panel.inert = busy;
  }
  /** True when nothing written would be lost, or the person says it may be. A sentence is kept for the next time the line is opened. */
  async function leaveForm(): Promise<boolean> {
    if (state.draft?.busy) return false;
    readForm();
    if (!state.draft || written(state.draft) === state.draft.opened) return true;
    return host.confirm({ title: uiText.text("schedule.leave.title"), body: uiText.text("schedule.leave.body"), confirmLabel: uiText.text("schedule.leave.confirm"), cancelLabel: uiText.text("schedule.leave.stay"), tone: "danger" });
  }
  async function open(id: string | null, quiet = false): Promise<boolean> {
    if (!await leaveForm()) return true;
    // Drawn at once from what is known, then as it is read. The table can be older than what was read of the row since.
    const other = otherOf(id), found = id && !other ? said.get(id)?.item ?? state.items.find(item => item.id === id) ?? null : null;
    Object.assign(state, { draft: null, sentence: null, open: id, detail: found });
    paint();
    if (!id || other) return true;
    const detail = await read(id);
    if (state.open !== id || state.draft) return true;
    Object.assign(state, detail ? { detail } : { open: null, detail: null });
    paint();
    if (!detail && !quiet) await load();
    return detail !== null;
  }
  const inView = () => panel.closest("li")?.scrollIntoView({ block: "nearest" });
  async function write(item: ScheduleItem | null, draft = draftOf(item)): Promise<void> {
    if (item && !await leaveForm()) return;
    // Whether a sentence can be read decides if its line is drawn, so it is known before the form opens.
    readable = await host.actionAvailability({ capability_id: recurrenceReadAction.capability_id }).then(answer => answer.available, () => false);
    Object.assign(state, { draft, sentence: null }, item ? {} : { open: null, detail: null });
    paint();
    panel.querySelector<HTMLElement>("[name=instructions]")?.focus();
  }

  // ---- A new one ---------------------------------------------------------------------------------------------------------------

  /** One line to say it in, where a model can read it; the form otherwise. */
  async function begin(): Promise<void> {
    if (state.sentence) { panel.querySelector<HTMLElement>("[name=sentence]")?.focus(); return; }
    if (!await leaveForm()) return;
    if (!state.modelReady) return write(null);
    Object.assign(state, { draft: null, open: null, detail: null, sentence: { text: unfinished, read: null, busy: false, error: null } });
    paint();
    main.scrollTop = 0;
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
      const answer = await call<ScheduleSentence>("schedule.sentence.read", { text: sentence.text });
      if (state.sentence !== sentence) return;
      if (!answer.title || !answer.once && !answer.repeat) return await write(null, draftFrom(sentence.text, answer));
      Object.assign(sentence, { busy: false, read: answer });
    } catch (error) {
      if (isAbort(error)) return;
      Object.assign(sentence, { busy: false, error });
    }
    if (state.sentence !== sentence) return;
    paintPanel();
    panel.querySelector<HTMLElement>('[data-schedule-act="yes"]')?.focus({ preventScroll: true });
  }
  const byHand = async () => {
    const { sentence } = state, text = sentence?.text;
    readForm();
    if (sentence) await write(null, draftFrom(sentence.text, sentence.text === text ? sentence.read : null));
  };
  async function agree(): Promise<void> {
    const { sentence } = state, answer = sentence?.read;
    if (!sentence || !answer) return;
    // Changed since it was read: what is said yes to is read first.
    const { text } = sentence;
    readForm();
    if (sentence.text !== text) return readSentence();
    try { await added(await create({ title: answer.title, instructions: answer.instructions, ...(answer.repeat ? { repeat: answer.repeat } : { at: new Date(`${answer.once!.date}T${answer.once!.time}`).toISOString() }) })); }
    catch (error) { if (isAbort(error)) return; sentence.error = error; if (state.sentence === sentence) showError(panel.querySelector("[data-schedule-error]"), error, uiText.text("schedule.error.save"), () => run(agree)); }
  }
  const create = async (input: unknown): Promise<ScheduleItem> => (await call<{ item: ScheduleItem }>("schedule.tasks.create", input)).item;
  async function added(item: ScheduleItem): Promise<void> {
    newest(item.id, ++asks, item);
    unfinished = "";
    Object.assign(state, { draft: null, sentence: null, open: item.id, detail: item });
    host.showToast(uiText.text("schedule.new.done"), { undo: () => run(async () => {
      await call("schedule.tasks.delete", { id: item.id });
      newest(item.id, ++asks, null);
      await load();
    }) });
    await load();
    inView();
  }

  // ---- Changes -----------------------------------------------------------------------------------------------------------------

  async function save(): Promise<void> {
    const { draft } = state;
    if (!draft || draft.busy) return;
    readForm();
    const refuse = (message: string, field: string) => { draft.error = new Error(message); draft.invalid = field; paintPanel(); panel.querySelector<HTMLElement>(`[name="${field}"]`)?.focus(); };
    if (!draft.instructions.trim()) return refuse(uiText.text("schedule.error.instructions-missing"), "instructions");
    if (!draft.title.trim()) return refuse(uiText.text("schedule.error.title-missing"), "title");
    const at = new Date(`${draft.date}T${draft.time}`), { time } = draft.repeat;
    if (draft.mode === "once" && !(at.getTime() > Date.now())) return refuse(uiText.text("schedule.error.time-past"), "date");
    if (draft.mode === "repeat" && time === null) return;
    const before = draft.id ? JSON.parse(draft.opened) as unknown[] : null, now = JSON.parse(written(draft)) as unknown[];
    // An unchanged time is left out: sending it again would also turn a paused one on.
    const timed = !before || JSON.stringify(before.slice(2)) !== JSON.stringify(now.slice(2));
    const input = { title: draft.title, instructions: draft.instructions, ...(!timed ? {} : draft.mode === "once" ? { at: at.toISOString() } : { repeat: { ...draft.repeat, time } }) };
    hold(draft, true);
    try {
      if (!draft.id) { await added(await create(input)); return; }
      const { item } = await call<{ item: ScheduleItem }>("schedule.tasks.update", { task_id: draft.id, ...input });
      newest(item.id, ++asks, item);
      if (state.draft === draft) Object.assign(state, { draft: null, open: item.id, detail: item });
      await load();
    } catch (error) {
      hold(draft, false);
      if (isAbort(error)) return;
      draft.error = error;
      draft.invalid = undefined;
      if (state.draft === draft) paintPanel();
    }
  }
  /** What went wrong with a press on the open row stands under its buttons. */
  async function onOpen(task: () => Promise<void>): Promise<void> {
    const id = state.open;
    try { await task(); }
    catch (error) {
      if (isAbort(error)) return;
      if (state.open === id && !state.draft) showError(panel.querySelector("[data-schedule-error]"), error, uiText.text("schedule.error.action")); else fail(error);
    }
  }
  const change = (capability: ScheduleAction, input: unknown, done?: string) => onOpen(async () => {
    const id = state.open, { item } = await call<{ item?: ScheduleItem }>(capability, input);
    if (item) newest(item.id, ++asks, item);
    if (state.open === id) { if (item) state.detail = item; else Object.assign(state, { open: null, detail: null }); }
    if (done) host.showToast(done);
    await load();
  });
  /** Where another's is seen and changed: beside this page, or in the conversation it belongs to. */
  function goThere({ open: { surface, id, title } }: AutomaticRow): void {
    if (surface === "assistant") document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: id } }));
    else host.openBeside(surface, id ?? "", title);
  }
  const stopOther = (row: AutomaticRow) => onOpen(async () => {
    await call("schedule.others.stop", { source: row.source, id: row.id });
    host.showToast(uiText.text("schedule.other.stopped", { name: row.origin.title }));
    await loadOthers();
  });
  async function holdAll(until: string | null): Promise<void> {
    const { held_until } = await call<{ held_until: string | null }>("schedule.others.hold", { until });
    state.heldUntil = held_until;
    await Promise.all([load(), loadOthers()]);
  }
  async function chooseModel(): Promise<void> {
    const outcome = await host.returns.go({ kind: "model" }, {}, { signal: scope.signal }).catch(error => { if (isAbort(error)) return null; throw error; });
    if (!outcome) return;
    await load();
    if (outcome.status === "ready") host.showToast(uiText.text("schedule.no-model.ready"));
  }
  async function remove(item: ScheduleItem): Promise<void> {
    const ok = await host.confirm({ title: uiText.text("schedule.delete.title", { title: uiText.text("common.punctuation.quoted", { value: item.title }) }), body: uiText.text("schedule.delete.body"),
      confirmLabel: uiText.text("schedule.action.delete"), cancelLabel: uiText.text("schedule.action.cancel"), tone: "danger" });
    if (ok) await change("schedule.tasks.delete", { id: item.id }, uiText.text("schedule.delete.done"));
  }

  const ACTS: Record<string, (button: HTMLButtonElement) => Promise<unknown> | void> = {
    new: () => begin(), yes: button => work.press(button, agree), "by-hand": () => byHand(), edit: () => state.detail ? write(state.detail) : undefined, close: () => open(null), back: () => open(state.open), save: button => work.press(button, save),
    more: button => work.press(button, () => load(true)), model: () => chooseModel(), again: button => work.press(button, loadOthers),
    hold: button => work.press(button, () => holdAll(nextMorning())), release: button => work.press(button, () => holdAll(null)),
    there: () => { const row = otherOf(state.open); if (row) goThere(row); }, "stop-other": button => { const row = otherOf(state.open); return row && work.press(button, () => stopOther(row)); },
    run: button => {
      const item = state.detail!;
      if (!state.modelReady) { host.showToast(uiText.text("schedule.no-model.before-run")); return; }
      return work.press(button, () => change("schedule.tasks.run", { id: item.id }, uiText.text("schedule.run.started")));
    },
    on: button => work.press(button, () => change("schedule.tasks.enabled", { id: state.detail!.id, enabled: true })),
    off: button => work.press(button, () => change("schedule.tasks.enabled", { id: state.detail!.id, enabled: false }, uiText.text("schedule.state.turned-off"))),
    delete: () => remove(state.detail!),
  };
  page.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button) return;
    const { scheduleRow, scheduleAct, scheduleWork, scheduleMode } = button.dataset;
    if (scheduleRow) run(async () => { const opens = state.open !== scheduleRow; await open(opens ? scheduleRow : null); if (opens) inView(); });
    else if (scheduleAct) run(() => ACTS[scheduleAct]?.(button));
    else if (scheduleWork) document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: scheduleWork } }));
    else if (scheduleMode && state.draft) { readForm(); state.draft.mode = scheduleMode as Draft["mode"]; paintPanel(); }
  }, { signal: scope.signal });
  panel.addEventListener("submit", event => { event.preventDefault(); run(state.sentence ? readSentence : save); }, { signal: scope.signal });
  page.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || ime.isActive(event) || !(state.draft || state.sentence || state.open)) return;
    event.preventDefault();
    const id = state.open;
    run(async () => {
      await open(null);
      if (!state.draft) (id ? list.querySelector<HTMLElement>(`[data-schedule-row="${CSS.escape(id)}"]`) : page.querySelector<HTMLElement>('[data-schedule-act="new"]'))?.focus();
    });
  }, { signal: scope.signal });
  root.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | null>).detail, id = detail?.itemId;
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    run(async () => {
      if (!await open(id, detail?.quiet === true)) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } })); else inView();
    });
  }, { signal: scope.signal });

  scope.own(host.onRefresh(async (event: RefreshEvent) => { await Promise.all([load(false, event.signal), loadOthers()]); }));
  scope.own(() => editorLife?.abort());
  // The first page came with the frame; one that could not be read then is read now. What others run follows it.
  const first = pageOf(host.view.initial);
  if (first) Object.assign(state, { load: "ready", items: first.items, next: first.next_cursor, modelReady: first.model_ready });
  paint();
  if (!first) void load();
  void loadOthers();
}
