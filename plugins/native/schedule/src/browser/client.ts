import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { AutomaticReadResult, AutomaticRow } from "@molis-ai/molis-work-contracts/services/mainline";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { createFailureToast, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleItem, ScheduleTaker } from "../manifest.js";
import { createScheduleEditor, type Failure, type ScheduleAction, type ScheduleHost } from "./editor.js";
import { nextMorning, renderDetail, renderHead, renderList, renderOther, renderSentence, rowKey, takerOf, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;
const PAGE = 100;

type ListPage = Page<ScheduleItem> & { readonly model_ready: boolean };

const pageOf = (answer: UiPageData): ListPage | undefined => answer.data as unknown as ListPage | undefined;

function createScheduleCaller(host: ScheduleHost) {
  return async function call<O>(capability: ScheduleAction, input: unknown): Promise<O> {
    try { return await host.invokeAction<O>({ capability_id: capability }, input); }
    catch (error) {
      if (isAbort(error)) throw error;
      const failure = (error && typeof error === "object" ? error : new Error(uiText.text("schedule.error.action"))) as Failure;
      failure.message = host.readRefusal(failure.status ?? 0, failure.code) || failure.message || uiText.text("schedule.error.action");
      throw failure;
    }
  };
}

function createScheduleLoader(
  host: ScheduleHost,
  state: ScheduleState,
  call: <O>(capability: ScheduleAction, input: unknown) => Promise<O>,
  fail: (error: unknown) => void,
  paint: () => void,
) {
  let reads = 0, asks = 0, otherReads = 0;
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
  const recordLatest = (id: string, item: ScheduleItem | null) => { newest(id, ++asks, item); };
  const latestOf = (id: string): ScheduleItem | null | undefined => said.get(id)?.item;
  const otherOf = (id: string | null): AutomaticRow | undefined => id === null ? undefined : state.others.find(row => rowKey(row) === id);
  const read = async (id: string): Promise<ScheduleItem | null> => {
    const asked = ++asks;
    try { return newest(id, asked, (await call<{ item: ScheduleItem }>("schedule.tasks.get", { id })).item); }
    catch (error) { if ((error as Failure).code === "schedule.not_found") return newest(id, asked, null); throw error; }
  };
  /** Reads the table again, as far as it is shown, and the open row. A later read's answer is not drawn over by an earlier one's. */
  async function load(more = false, signal: AbortSignal = host.scope.signal): Promise<void> {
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
  return [recordLatest, latestOf, otherOf, read, load, loadOthers] as const;
}

function bindScheduleEvents(
  host: ScheduleHost,
  page: HTMLElement,
  list: HTMLElement,
  panel: HTMLElement,
  state: ScheduleState,
  work: ReturnType<typeof createPageWork>,
  ime: ReturnType<typeof createImeGuard>,
  run: (task: () => Promise<unknown> | unknown) => void,
  editor: ReturnType<typeof createScheduleEditor>,
  loader: ReturnType<typeof createScheduleLoader>,
  paintPanel: () => void,
  open: (id: string | null, quiet?: boolean) => Promise<boolean>,
  inView: () => void,
  change: (capability: ScheduleAction, input: unknown, done?: string) => Promise<void>,
  goThere: (row: AutomaticRow) => void,
  stopOther: (row: AutomaticRow) => Promise<void>,
  holdAll: (until: string | null) => Promise<void>,
  chooseModel: () => Promise<void>,
  remove: (item: ScheduleItem) => Promise<void>,
  letGo: (item: ScheduleItem) => Promise<void>,
): void {
  const { root, scope } = host;
  const [, clearEditor, readForm, , write, begin, readSentence, byHand, agree, save] = editor;
  const [, , otherOf, , load, loadOthers] = loader;
  const ACTS: Record<string, (button: HTMLButtonElement) => Promise<unknown> | void> = {
    new: () => begin(),
    yes: button => work.press(button, agree),
    "by-hand": () => byHand(),
    edit: () => state.detail ? write(state.detail) : undefined,
    close: () => open(null),
    back: () => open(state.open),
    save: button => work.press(button, save),
    more: button => work.press(button, () => load(true)),
    model: () => chooseModel(),
    again: button => work.press(button, loadOthers),
    hold: button => work.press(button, () => holdAll(nextMorning())),
    release: button => work.press(button, () => holdAll(null)),
    there: () => { const row = otherOf(state.open); if (row) goThere(row); },
    "stop-other": button => { const row = otherOf(state.open); return row && work.press(button, () => stopOther(row)); },
    run: button => {
      const item = state.detail!;
      if (!state.modelReady) { host.showToast(uiText.text("schedule.no-model.before-run")); return; }
      return work.press(button, () => change("schedule.tasks.run", { id: item.id }, uiText.text("schedule.run.started")));
    },
    on: button => work.press(button, () => change("schedule.tasks.enabled", { id: state.detail!.id, enabled: true })),
    off: button => work.press(button, () => change("schedule.tasks.enabled", { id: state.detail!.id, enabled: false }, uiText.text("schedule.state.turned-off"))),
    delete: () => remove(state.detail!),
    let: () => letGo(state.detail!),
  };
  // Another plugin has other folders, so the field for them is drawn again.
  panel.addEventListener("change", event => { if (state.draft && (event.target as Element).matches('[name="hand"]')) { readForm(); paintPanel(); } }, { signal: scope.signal });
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
      if (!await open(id, detail?.quiet === true)) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      else inView();
    });
  }, { signal: scope.signal });
  scope.own(host.onRefresh(async (event: RefreshEvent) => { await Promise.all([load(false, event.signal), loadOthers()]); }));
  scope.own(() => clearEditor());
}

/**
 * The Schedule page: one table of what the project does by itself, Schedule's own and everybody else's (`schedule.others.read`), and in it the row
 * that is open or being changed. Its own are read and written through its own actions; another's is stopped here and changed at its owner's.
 * What a run answered is the conversation's: the page opens it and shows none of it.
 */
export function scheduleClient(host: ScheduleHost): void {
  host.bindDirectoryPage?.({ capability_id: "schedule.directory.list", title: globalThis.t.text("schedule.directory.name") });
  const { root, scope } = host;
  root.dataset.stageCustomLayout = "";
  mountPluginStage(root, { dataset: "schedule", label: uiText.text("schedule.directory.name"), body: `<div class="sch" data-schedule-page><div class="sch-main" data-schedule-main><div data-schedule-head></div><section class="sch-new" data-schedule-new></section><div data-schedule-list></div></div></div>` });
  const page = root.querySelector<HTMLElement>("[data-schedule-page]")!, [main, head, fresh, list] = ["main", "head", "new", "list"].map(name => page.querySelector<HTMLElement>(`[data-schedule-${name}]`)!) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  // What is open is one element, put where it belongs: in its row of the table, or above the table for a new one.
  const panel = Object.assign(document.createElement("div"), { className: "sch-panel" });
  const state: ScheduleState = { load: "loading", error: null, items: [], next: null, modelReady: true, others: [], othersRead: false, unread: null, heldUntil: null, open: null, detail: null, draft: null, sentence: null, takers: null, takersUnread: false, asking: null };
  const work = createPageWork(root), ime = createImeGuard(), toastFailure = createFailureToast(root, scope);
  ime.bind(page, scope.signal);
  let shown: unknown = null;

  const fail = (error: unknown) => toastFailure(error, uiText.text("schedule.error.action"));
  const run = (task: () => Promise<unknown> | unknown) => { void Promise.resolve().then(task).catch(fail); };
  const call = createScheduleCaller(host);

  const drawn = new WeakMap<Element, string>();
  function place(): void {
    const at = state.sentence || state.draft && !state.draft.id ? fresh : list.querySelector<HTMLElement>("[data-schedule-slot]");
    if (!at) panel.remove();
    else if (panel.parentElement !== at) at.append(panel);
  }
  function draw(box: HTMLElement, html: string): boolean {
    if (drawn.get(box) === html) return false;
    const active = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? document.activeElement : null, inside = active && panel !== box && panel.contains(active);
    const key = active && ["data-schedule-row", "data-schedule-act", "data-schedule-work", "data-schedule-mode", "name"].map(name => active.hasAttribute(name) ? `[${name}="${CSS.escape(active.getAttribute(name)!)}"]` : "").find(Boolean);
    const { scrollTop } = main;
    box.innerHTML = html;
    drawn.set(box, html);
    window.molisEnhanceDateInputs?.(box);
    if (box === list) place();
    main.scrollTop = scrollTop;
    if (inside) active.focus({ preventScroll: true });
    else if (key) box.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
    return true;
  }
  function showError(slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void): void {
    if (!slot) return;
    slot.hidden = !error;
    if (error) molisWorkRequest.show(slot, error, fallback, retry ? { retry, retry_save: retry } : undefined);
  }
  const inView = () => panel.closest("li")?.scrollIntoView({ block: "nearest" });
  function paintPanel(): void {
    const { draft, detail, sentence } = state;
    place();
    if ((draft ?? sentence) !== shown) { drawn.delete(panel); shown = draft ?? sentence; panel.inert = false; }
    if (!draft) {
      clearEditor();
      const other = state.others.find(row => rowKey(row) === state.open);
      draw(panel, sentence ? renderSentence(sentence, state) : other ? renderOther(other) : detail ? renderDetail(detail, state) : "");
      if (sentence) showError(panel.querySelector("[data-schedule-error]"), sentence.error, uiText.text("schedule.sentence.failed"), () => run(readSentence));
      return;
    }
    paintDraft(draft);
  }
  function paint(): void {
    draw(head, renderHead(state));
    // The table stands still while a row of it is being written in.
    if (!state.draft?.id || state.draft !== shown) draw(list, renderList(state));
    if (state.load === "failed") showError(list.querySelector("[data-schedule-load-error]"), state.error, uiText.text("schedule.error.load"), () => run(load));
    paintPanel();
    const item = state.draft || state.sentence ? null : state.detail;
    root.setAttribute("data-assistant-context", JSON.stringify({
      plugin_id: host.pluginId, surface_title: uiText.text("schedule.directory.name"),
      ...(item ? { object: { kind: "schedule_task", id: item.id, version: item.updated_at, title: item.title } } : {}),
    }));
    // Whoever opened its tab may have known it by an older name.
    if (item) host.recordSelected?.(item.id, item.title);
  }

  const loader = createScheduleLoader(host, state, call, fail, paint);
  const [recordLatest, latestOf, otherOf, read, load, loadOthers] = loader;
  async function readTakers(): Promise<void> {
    try { Object.assign(state, { takers: (await call<{ takers: ScheduleTaker[] }>("schedule.takers.list", {})).takers, takersUnread: false }); }
    catch (error) { if (!isAbort(error)) state.takersUnread = true; }
  }
  /** The card stands at the head of the page, where the shell draws it, and the call waits for the answer. What it comes to is read anew, whatever that was. */
  async function letGo({ id }: ScheduleItem): Promise<void> {
    if (state.asking) return;
    state.asking = id;
    paintPanel();
    main.scrollTop = 0;
    try { await call("schedule.tasks.let", { id }); }
    finally {
      state.asking = null;
      await readTakers();
      paintPanel();
    }
  }
  const askToLet = (item: ScheduleItem) => run(async () => {
    if (!item.hand_to) return;
    await readTakers();
    paintPanel();
    const to = takerOf(state, item.hand_to.plugin_id);
    if (to && !to.lets && !to.problem) await letGo(item);
  });
  const editor = createScheduleEditor(host, main, panel, state, run, call, draw, showError, paint, paintPanel, load, recordLatest, inView, askToLet, readTakers);
  const [paintDraft, clearEditor, , leaveForm, , , readSentence] = editor;

  async function open(id: string | null, quiet = false): Promise<boolean> {
    if (!await leaveForm()) return true;
    // Drawn at once from what is known, then as it is read. The table can be older than what was read of the row since.
    const other = otherOf(id), found = id && !other ? latestOf(id) ?? state.items.find(item => item.id === id) ?? null : null;
    Object.assign(state, { draft: null, sentence: null, open: id, detail: found });
    paint();
    if (!id || other) return true;
    const detail = await read(id);
    if (state.open !== id || state.draft) return true;
    Object.assign(state, detail ? { detail } : { open: null, detail: null });
    paint();
    if (detail?.hand_to) run(async () => { await readTakers(); paintPanel(); });
    if (!detail && !quiet) await load();
    return detail !== null;
  }
  /** What went wrong with a press on the open row stands under its buttons. */
  async function onOpen(task: () => Promise<void>): Promise<void> {
    const id = state.open;
    try { await task(); }
    catch (error) {
      if (isAbort(error)) return;
      if (state.open === id && !state.draft) showError(panel.querySelector("[data-schedule-error]"), error, uiText.text("schedule.error.action"));
      else fail(error);
    }
  }
  const change = (capability: ScheduleAction, input: unknown, done?: string) => onOpen(async () => {
    const id = state.open, { item } = await call<{ item?: ScheduleItem }>(capability, input);
    if (item) recordLatest(item.id, item);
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
    const ok = await host.confirm({
      title: uiText.text("schedule.delete.title", { title: uiText.text("common.punctuation.quoted", { value: item.title }) }),
      body: uiText.text("schedule.delete.body"),
      confirmLabel: uiText.text("schedule.action.delete"),
      cancelLabel: uiText.text("schedule.action.cancel"),
      tone: "danger",
    });
    if (ok) await change("schedule.tasks.delete", { id: item.id }, uiText.text("schedule.delete.done"));
  }

  bindScheduleEvents(host, page, list, panel, state, work, ime, run, editor, loader, paintPanel, open, inView, change, goThere, stopOther, holdAll, chooseModel, remove, letGo);
  // The first page came with the frame; one that could not be read then is read now. What others run follows it.
  const first = pageOf(host.view.initial);
  if (first) Object.assign(state, { load: "ready", items: first.items, next: first.next_cursor, modelReady: first.model_ready });
  paint();
  if (!first) void load();
  void loadOthers();
}
