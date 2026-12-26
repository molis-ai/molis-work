import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { UiPageData, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { createFailureToast, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { mountRecurrenceEditor, type RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { addLocalDays, localDate, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleItem } from "../manifest.js";
import { renderDetail, renderForm, renderHead, renderList, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;
const PAGE = 100;

type ScheduleHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "scope" | "pluginId" | "invokeAction" | "actionAvailability" | "showToast" | "readRefusal" | "onRefresh" | "confirm" | "returns" | "view" | "recordSelected">;
type ListPage = Page<ScheduleItem> & { readonly model_ready: boolean };
type ScheduleAction = "schedule.tasks.get" | "schedule.tasks.create" | "schedule.tasks.update" | "schedule.tasks.enabled" | "schedule.tasks.run" | "schedule.tasks.delete" | "schedule.operations.recover";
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

/**
 * The Schedule page (batch 125): the table, and beside it one row's detail or the form. Everything is read and written through Schedule's
 * own actions. What a run answered is the conversation's: the page opens it and shows none of it.
 */
export function scheduleClient(host: ScheduleHost): void {
  const { root, scope } = host;
  root.dataset.stageCustomLayout = "";
  mountPluginStage(root, { dataset: "schedule", label: uiText.text("schedule.directory.name"), body: `<div class="sch" data-schedule-page><div class="sch-main" data-schedule-main><header class="sch-head"><div class="sch-title" data-schedule-head></div><span data-help-slot></span></header><div data-schedule-list></div></div><aside class="sch-side" data-schedule-side></aside></div>` });
  const page = root.querySelector<HTMLElement>("[data-schedule-page]")!, main = page.querySelector<HTMLElement>("[data-schedule-main]")!, head = page.querySelector<HTMLElement>("[data-schedule-head]")!, list = page.querySelector<HTMLElement>("[data-schedule-list]")!, side = page.querySelector<HTMLElement>("[data-schedule-side]")!;
  const state: ScheduleState = { load: "loading", error: null, items: [], next: null, modelReady: true, open: null, detail: null, draft: null };
  const work = createPageWork(root), ime = createImeGuard(), toastFailure = createFailureToast(root, scope);
  ime.bind(page, scope.signal);
  let editor: RecurrenceEditor | undefined, editorLife: AbortController | undefined, readable = false, reads = 0, asks = 0, formOf: Draft | null = null;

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
    const active = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? document.activeElement : null;
    const key = active && ["data-schedule-row", "data-schedule-act", "data-schedule-mode", "name"].map(name => active.hasAttribute(name) ? `[${name}="${CSS.escape(active.getAttribute(name)!)}"]` : "").find(Boolean);
    const scroller = () => box === list ? main : box.querySelector<HTMLElement>(".sch-side-body"), top = scroller()?.scrollTop ?? 0;
    box.innerHTML = html;
    drawn.set(box, html);
    window.molisEnhanceDateInputs?.(box);
    if (scroller()) scroller()!.scrollTop = top;
    if (key) box.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
    return true;
  }
  function showError(slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void): void {
    if (!slot) return;
    slot.hidden = !error;
    if (error) molisWorkRequest.show(slot, error, fallback, retry ? { retry, retry_save: retry } : undefined);
  }
  function paint(): void {
    draw(head, renderHead(state));
    draw(list, renderList(state));
    if (state.load === "failed") showError(list.querySelector("[data-schedule-load-error]"), state.error, uiText.text("schedule.error.load"), () => run(load));
    paintSide();
    const item = state.draft ? null : state.detail;
    root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: host.pluginId, surface_title: uiText.text("schedule.directory.name"),
      ...(item?.kind === "task" ? { object: { kind: "schedule_task", id: item.id, version: item.updated_at, title: item.title } } : item ? { open_id: item.id } : {}) }));
    // Whoever opened its tab may have known it by an older name.
    if (item) host.recordSelected?.(item.id, item.title);
  }
  function paintSide(): void {
    const { draft, detail } = state;
    page.toggleAttribute("data-open", Boolean(draft || detail));
    if (draft !== formOf) { drawn.delete(side); formOf = draft; }
    if (!draft) {
      editorLife?.abort();
      editor = undefined;
      draw(side, detail ? renderDetail(detail, state) : "");
      return;
    }
    if (draw(side, renderForm(draft))) {
      const box = side.querySelector<HTMLElement>("[data-schedule-recurrence]");
      editorLife?.abort();
      editor = undefined;
      if (box) {
        const life = editorLife = new AbortController();
        editor = mountRecurrenceEditor(box, { value: draft.repeat, signal: AbortSignal.any([scope.signal, life.signal]),
          onChange: value => { draft.repeat = value; saveable(); },
          ...(readable ? { read: text => host.invokeAction<RecurrenceReading>({ capability_id: recurrenceReadAction.capability_id }, { text, start: draft.repeat.start }) } : {}) });
      }
    }
    for (const field of side.querySelectorAll("[name]")) field.toggleAttribute("aria-invalid", field.getAttribute("name") === draft.invalid);
    showError(side.querySelector("[data-schedule-error]"), draft.error, uiText.text("schedule.error.save"), () => run(save));
    saveable();
  }
  const saveable = () => {
    const button = side.querySelector<HTMLButtonElement>('[data-schedule-act="save"]');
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
  /** Reads the table again, as far as it is shown, and the open row. A later read's answer is not drawn over by an earlier one's. */
  async function load(more = false, signal: AbortSignal = scope.signal): Promise<void> {
    const turn = ++reads, asked = ++asks, want = state.items.length + (more ? PAGE : 0), open = state.open;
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
      if (state.open === open) { state.detail = detail; if (!detail) state.open = null; }
    } catch (error) {
      if (turn !== reads || signal.aborted || isAbort(error)) return;
      if (state.load === "ready") { fail(error); return; }
      Object.assign(state, { load: "failed", error });
    }
    paint();
  }
  const read = async (id: string): Promise<ScheduleItem | null> => {
    const asked = ++asks;
    try { return newest(id, asked, (await call<{ item: ScheduleItem }>("schedule.tasks.get", { id })).item); }
    catch (error) { if ((error as Failure).code === "schedule.not_found") return newest(id, asked, null); throw error; }
  };

  // ---- What is open ------------------------------------------------------------------------------------------------------------

  function readForm(): void {
    const { draft } = state, form = side.querySelector<HTMLFormElement>("[data-schedule-form]");
    if (!draft || !form) return;
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value;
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
    if (state.draft === draft) for (const part of side.querySelectorAll<HTMLElement>(".sch-side-body, .sch-side-foot, .sch-side-head")) part.inert = busy;
  }
  /** True when nothing written would be lost, or the person says it may be. */
  async function leaveForm(): Promise<boolean> {
    if (state.draft?.busy) return false;
    readForm();
    if (!state.draft || written(state.draft) === state.draft.opened) return true;
    return host.confirm({ title: uiText.text("schedule.leave.title"), body: uiText.text("schedule.leave.body"), confirmLabel: uiText.text("schedule.leave.confirm"), cancelLabel: uiText.text("schedule.leave.stay"), tone: "danger" });
  }
  async function open(id: string | null, quiet = false): Promise<boolean> {
    if (!await leaveForm()) return true;
    // Drawn at once from what is known, then as it is read. The table can be older than what was read of the row since.
    const found = id ? said.get(id)?.item ?? state.items.find(item => item.id === id) ?? null : null;
    Object.assign(state, { draft: null, open: id, detail: found });
    paint();
    if (!id) return true;
    const detail = await read(id);
    if (state.open !== id || state.draft) return true;
    Object.assign(state, detail ? { detail } : { open: null, detail: null });
    paint();
    if (!detail && !quiet) await load();
    return detail !== null;
  }
  async function write(item: ScheduleItem | null): Promise<void> {
    if (!await leaveForm()) return;
    // Whether a sentence can be read decides if its line is drawn, so it is known before the form opens.
    readable = await host.actionAvailability({ capability_id: recurrenceReadAction.capability_id }).then(answer => answer.available, () => false);
    state.draft = draftOf(item);
    if (!item) Object.assign(state, { open: null, detail: null });
    paint();
    side.querySelector<HTMLElement>("[name=instructions]")?.focus();
  }

  // ---- Changes -----------------------------------------------------------------------------------------------------------------

  async function save(): Promise<void> {
    const { draft } = state;
    if (!draft || draft.busy) return;
    readForm();
    const refuse = (message: string, field: string) => { draft.error = new Error(message); draft.invalid = field; paintSide(); side.querySelector<HTMLElement>(`[name="${field}"]`)?.focus(); };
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
      const { item } = await call<{ item: ScheduleItem }>(draft.id ? "schedule.tasks.update" : "schedule.tasks.create", draft.id ? { task_id: draft.id, ...input } : input);
      newest(item.id, ++asks, item);
      if (state.draft === draft) Object.assign(state, { draft: null, open: item.id, detail: item });
      await load();
    } catch (error) {
      hold(draft, false);
      if (isAbort(error)) return;
      draft.error = error;
      draft.invalid = undefined;
      if (state.draft === draft) paintSide();
    }
  }
  /** One press on the open row. What went wrong stands under its buttons. */
  async function change(capability: ScheduleAction, input: unknown, done?: string): Promise<void> {
    const id = state.open;
    try {
      const { item } = await call<{ item?: ScheduleItem }>(capability, input);
      if (item) newest(item.id, ++asks, item);
      if (state.open === id) { if (item) state.detail = item; else Object.assign(state, { open: null, detail: null }); }
      if (done) host.showToast(done);
      await load();
    } catch (error) {
      if (isAbort(error)) return;
      if (state.open === id && !state.draft) showError(side.querySelector("[data-schedule-error]"), error, uiText.text("schedule.error.action")); else fail(error);
    }
  }
  async function chooseModel(): Promise<void> {
    const outcome = await host.returns.go({ kind: "model" }, {}, { signal: scope.signal }).catch(error => { if (isAbort(error)) return null; throw error; });
    if (!outcome) return;
    await load();
    if (outcome.status === "ready") host.showToast(uiText.text("schedule.no-model.ready"));
  }
  async function remove(item: ScheduleItem): Promise<void> {
    const ok = await host.confirm({ title: uiText.text("schedule.delete.title", { title: uiText.text("common.punctuation.quoted", { value: item.title }) }), body: uiText.text(item.kind === "task" ? "schedule.delete.body" : "schedule.delete.body-operation"),
      confirmLabel: uiText.text("schedule.action.delete"), cancelLabel: uiText.text("schedule.action.cancel"), tone: "danger" });
    if (ok) await change("schedule.tasks.delete", { id: item.id }, uiText.text("schedule.delete.done"));
  }

  const ACTS: Record<string, (button: HTMLButtonElement) => Promise<unknown> | void> = {
    new: () => write(null), edit: () => state.detail ? write(state.detail) : undefined, close: () => open(null), back: () => open(state.open), save: button => work.press(button, save),
    more: button => work.press(button, () => load(true)), model: () => chooseModel(),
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
    const { scheduleRow, scheduleAct, scheduleWork, scheduleMode, scheduleRecover, due } = button.dataset;
    if (scheduleRow) run(() => open(state.open === scheduleRow && !state.draft ? null : scheduleRow));
    else if (scheduleAct) run(() => ACTS[scheduleAct]?.(button));
    else if (scheduleWork) document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: scheduleWork } }));
    else if (scheduleMode && state.draft) { readForm(); state.draft.mode = scheduleMode as Draft["mode"]; paintSide(); }
    else if (scheduleRecover) run(() => work.press(button, () => change("schedule.operations.recover", { operation_id: state.open, decision: scheduleRecover, due_at: due })));
  }, { signal: scope.signal });
  side.addEventListener("submit", event => { event.preventDefault(); run(save); }, { signal: scope.signal });
  page.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && !ime.isActive(event) && (state.draft || state.open)) {
      event.preventDefault();
      const id = state.open;
      run(async () => { await open(null); if (id) list.querySelector<HTMLElement>(`[data-schedule-row="${CSS.escape(id)}"]`)?.focus(); });
    }
  }, { signal: scope.signal });
  root.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | null>).detail, id = detail?.itemId;
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    run(async () => {
      if (!await open(id, detail?.quiet === true)) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    });
  }, { signal: scope.signal });

  scope.own(host.onRefresh((event: RefreshEvent) => load(false, event.signal)));
  scope.own(() => editorLife?.abort());
  // The first page came with the frame; one that could not be read then is read now.
  const first = pageOf(host.view.initial);
  if (first) Object.assign(state, { load: "ready", items: first.items, next: first.next_cursor, modelReady: first.model_ready });
  paint();
  if (!first) void load();
}
