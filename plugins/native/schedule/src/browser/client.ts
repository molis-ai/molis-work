import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { AutomaticReadResult, AutomaticRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { UI_ITEM_TITLE_LIMIT, type UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { createFailureToast, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { mountPluginStage, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ScheduleItem, ScheduleTaker } from "../manifest.js";
import { createScheduleEditor, handOf, reviewOf, type Failure, type ScheduleAction, type ScheduleHost } from "./editor.js";
import { renderDetail, reviewFolder } from "./detail.js";
import { linesOf, nextMorning, renderHead, renderList, renderNoModel, renderSentence, rowKey, takerOf, type Draft, type ScheduleState } from "./views.js";

const uiText = globalThis.t;
const PAGE = 100;
const stillChosen = (current: ScheduleItem | null, item: ScheduleItem) => current?.id === item.id &&
  current.revision === item.revision && handOf(current.hand_to) === handOf(item.hand_to);

type ListPage = Page<ScheduleItem> & { readonly model_ready: boolean };

const pageOf = (answer: UiPageData): ListPage | undefined => answer.data as unknown as ListPage | undefined;

function createScheduleCaller(host: ScheduleHost) {
  return async function call<O>(capability: ScheduleAction, input: unknown): Promise<O> {
    try { return await host.invokeAction<O>({ capability_id: capability }, input); }
    catch (error) {
      if (isAbort(error)) throw error;
      const failure = (error && typeof error === "object" ? error : new Error(uiText.text("schedule.error.action"))) as Failure;
      if (capability === "schedule.tasks.delete" && failure.code === "actions.conflict") failure.message = uiText.text("schedule.error.delete-changed");
      else if (capability === "schedule.tasks.revert" && failure.code === "schedule.conflict") failure.message = uiText.text("schedule.error.changed-since");
      else failure.message = host.readRefusal(failure.status ?? 0, failure.code) || failure.message || uiText.text("schedule.error.action");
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
  readTakers: () => Promise<void>,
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
  // A successful write stands even if the following list read fails or is cancelled.
  function recordLatest(id: string, item: ScheduleItem | null): void {
    newest(id, ++asks, item);
    state.items = state.items.filter(row => row.id !== id);
    if (item) state.items.push(item);
    if (state.open === id && !state.draft) {
      state.detail = item;
      if (!item) state.open = null;
    }
    paint();
  }
  const latestOf = (id: string): ScheduleItem | null | undefined => said.get(id)?.item;
  const otherOf = (id: string | null): AutomaticRow | undefined => id === null ? undefined : state.others.find(row => rowKey(row) === id);
  const read = async (id: string): Promise<ScheduleItem | null> => {
    const asked = ++asks;
    try {
      const { item } = await call<{ item: ScheduleItem }>("schedule.tasks.get", { id });
      if (item.hand_to && state.open === id && !state.draft) await readTakers();
      return newest(id, asked, item);
    }
    catch (error) { if ((error as Failure).code === "schedule.not_found") return newest(id, asked, null); throw error; }
  };
  /** Reads the table again, as far as it is shown, and the open row. A later read's answer is not drawn over by an earlier one's. */
  async function load(more = false, signal: AbortSignal = host.scope.signal): Promise<void> {
    const turn = ++reads, asked = ++asks, want = state.items.length + (more ? PAGE : 0), open = otherOf(state.open) ? null : state.open;
    try {
      const items = new Map<string, ScheduleItem>();
      let next: string | null = null, ready = state.modelReady;
      do {
        const answer = pageOf(await host.view.readData({ ...(next ? { input: { cursor: next } } : {}), signal }));
        if (!answer) throw new Error(uiText.text("schedule.error.load"));
        for (const item of answer.items) items.set(item.id, item);
        next = answer.next_cursor; ready = answer.model_ready;
        if (turn !== reads || signal.aborted) return;
      } while (next && items.size < want);
      const detail = open ? await read(open) : null;
      if (turn !== reads || signal.aborted) return;
      // A save may have added a row after this list was requested. Keep it, but do not pull in a detail from another page.
      for (const [id, held] of said) {
        if (held.asked < asked) said.delete(id);
        else if (!held.item) items.delete(id);
        else if (items.has(id) || state.items.some(row => row.id === id)) items.set(id, held.item);
      }
      Object.assign(state, { load: "ready", error: null, items: [...items.values()], next, modelReady: ready });
      if (open && state.open === open) { state.readError = null; state.detail = detail; if (!detail) state.open = null; }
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
      state.others = [];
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
  main: HTMLElement,
  panel: HTMLElement,
  state: ScheduleState,
  work: ReturnType<typeof createPageWork>,
  ime: ReturnType<typeof createImeGuard>,
  run: (task: () => Promise<unknown> | unknown) => void,
  editor: ReturnType<typeof createScheduleEditor>,
  loader: ReturnType<typeof createScheduleLoader>,
  paint: () => void,
  paintPanel: () => void,
  open: (id: string | null, quiet?: boolean) => Promise<boolean>,
  change: (capability: ScheduleAction, input: unknown, done?: string) => Promise<void>,
  goThere: (row: AutomaticRow) => void,
  stopOther: (row: AutomaticRow) => Promise<void>,
  holdAll: (until: string | null) => Promise<void>,
  chooseModel: () => Promise<void>,
  remove: (item: ScheduleItem) => Promise<void>,
  letGo: (item: ScheduleItem) => Promise<void>,
): void {
  const { root, scope } = host;
  const [, clearEditor, readForm, , write, begin, readSentence, agree, save] = editor;
  const [, , otherOf, read, load, loadOthers] = loader;
  // A refresh or a switch from history can replace the pressed button before the run is acknowledged.
  const starting = new Set<string>();
  const switchRuns = (history: boolean) => {
    state.history = history;
    state.expanded = null;
    paintPanel();
  };
  const ask = (title: string, body: string, confirmLabel: string) =>
    host.confirm({ title, body, confirmLabel, cancelLabel: uiText.text("schedule.action.cancel") });
  // A different window may have changed the task or the chosen plugin since the person saw it.
  async function confirmed(item: ScheduleItem) {
    const shown = state.shownFolder;
    const current = await read(item.id);
    if (state.open !== item.id || state.draft) return false;
    if (current && stillChosen(current, item) && shown !== undefined && reviewFolder(state, current) === shown) return true;
    host.showToast(uiText.text(item.needs_review ? "schedule.setup.changed" : "schedule.run.changed"));
    if (!current || !item.needs_review) await load();
    else { state.detail = current; paint(); }
    return false;
  }
  const ACTS: Record<string, (button: HTMLButtonElement) => Promise<unknown> | void> = {
    new: () => begin(),
    manual: () => write(null),
    search: () => {
      const field = main.querySelector<HTMLInputElement>("[data-schedule-search]")!;
      if (main.toggleAttribute("data-search")) field.focus();
      else { field.value = ""; state.query = ""; paint(); }
    },
    latest: () => switchRuns(false),
    history: () => switchRuns(true),
    yes: button => work.press(button, agree),
    "by-hand": () => state.sentence && !state.sentence.busy ? write(null) : undefined,
    edit: () => state.detail ? write(state.detail) : undefined,
    close: () => open(null),
    back: () => open(state.open),
    save: button => work.press(button, save),
    more: button => work.press(button, () => load(true)),
    model: () => chooseModel(),
    again: button => work.press(button, loadOthers),
    hold: async () => {
      const until = nextMorning();
      if (await ask(uiText.text("schedule.hold.confirm"), uiText.text("schedule.hold.body"), uiText.text("schedule.hold.pause"))) await holdAll(until);
    },
    release: button => work.press(button, () => holdAll(null)),
    there: () => { const row = otherOf(state.open); if (row) goThere(row); },
    "stop-other": async () => {
      const row = otherOf(state.open);
      if (!row?.stop) return;
      const words = "awaits" in row.when ? [uiText.text("schedule.stop.wait-title", { title: row.title }), uiText.text("schedule.stop.wait-body")] as const
        : [uiText.text("schedule.stop.title", { title: row.title }), uiText.text("schedule.stop.body", { name: row.origin.title })] as const;
      if (await ask(...words, uiText.text("schedule.other.stop"))) await stopOther(row);
    },
    run: button => {
      const item = state.detail!;
      if (starting.has(item.id)) return;
      return work.press(button, async () => {
        if (!await ask(uiText.text("schedule.run.confirm", { title: item.title }), uiText.text(item.hand_to ? "schedule.detail.after-handed" : "schedule.run.once"), uiText.text("schedule.action.run-now")) || state.open !== item.id) return;
        starting.add(item.id);
        try {
          if (!await confirmed(item)) return;
          switchRuns(false);
          await change("schedule.tasks.run", { id: item.id });
        } finally { starting.delete(item.id); }
      });
    },
    reread: button => work.press(button, async () => { await open(state.open); }),
    on: button => work.press(button, async () => {
      const item = state.detail;
      if (!item || item.needs_review && !await confirmed(item)) return;
      await change("schedule.tasks.enabled", { id: item.id, enabled: true, ...(item.needs_review ? reviewOf(item) : {}) });
    }),
    off: async () => {
      const item = state.detail!;
      if (await ask(uiText.text("schedule.stop.title", { title: item.title }), uiText.text("schedule.stop.own"), uiText.text("schedule.action.turn-off")) && state.open === item.id)
        await change("schedule.tasks.enabled", { id: item.id, enabled: false }, uiText.text("schedule.state.turned-off"));
    },
    delete: () => remove(state.detail!),
    let: () => letGo(state.detail!),
  };
  panel.addEventListener("change", event => {
    if (state.draft && (event.target as Element).matches('[name="hand"]')) { readForm(); paintPanel(); }
  }, { signal: scope.signal });
  page.addEventListener("input", event => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.hasAttribute("data-schedule-search")) return;
    state.query = event.target.value;
    paint();
    main.scrollTop = 0;
  }, { signal: scope.signal });
  page.querySelector("dialog")!.addEventListener("cancel", event => {
    event.preventDefault();
    run(() => open(state.open));
  }, { signal: scope.signal });
  page.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button) return;
    const { scheduleRow, schedulePick, scheduleStep, scheduleFilter, scheduleExpand, scheduleAct, scheduleWork, scheduleMode } = button.dataset;
    const menu = button.closest<HTMLElement>(":popover-open");
    if (menu) menu.hidePopover();
    if (scheduleRow || schedulePick) run(() => open(scheduleRow || schedulePick!));
    else if (scheduleStep) {
      const rows = linesOf(state), index = rows.findIndex(line => line.key === state.open), next = rows[index + Number(scheduleStep)];
      if (index !== -1 && next) run(() => open(next.key));
    }
    else if (scheduleFilter) { state.filter = scheduleFilter as ScheduleState["filter"]; paint(); main.scrollTop = 0; }
    else if (scheduleExpand) { state.expanded = state.expanded === scheduleExpand ? null : scheduleExpand; paintPanel(); }
    else if (scheduleAct) run(() => ACTS[scheduleAct]?.(button));
    else if (scheduleWork) document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: scheduleWork } }));
    else if (scheduleMode && state.draft) { readForm(); state.draft.mode = scheduleMode as Draft["mode"]; paintPanel(); }
  }, { signal: scope.signal });
  panel.addEventListener("submit", event => { event.preventDefault(); run(state.sentence ? readSentence : save); }, { signal: scope.signal });
  page.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || ime.isActive(event) || !state.open || state.draft || state.sentence || page.querySelector(":popover-open")) return;
    event.preventDefault();
    run(() => open(null));
  }, { signal: scope.signal });
  root.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | null>).detail, id = detail?.itemId;
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    run(async () => {
      if (!await open(id, detail?.quiet === true)) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    });
  }, { signal: scope.signal });
  scope.own(host.onRefresh(async (event: RefreshEvent) => { await Promise.all([load(false, event.signal), loadOthers()]); }));
  scope.own(() => clearEditor());
}

/** One scroll position for the task list, another for the active task. The editor stays mounted through refreshes. */
export function scheduleClient(host: ScheduleHost): void {
  host.bindDirectoryPage?.({ capability_id: "schedule.directory.list", title: globalThis.t.text("schedule.directory.name") });
  const { root, scope } = host;
  root.dataset.stageCustomLayout = "";
  mountPluginStage(root, { dataset: "schedule", label: uiText.text("schedule.directory.name"), body: `<div class="sch" data-schedule-page>
    <div class="sch-main" data-schedule-main><div data-schedule-head></div><div data-schedule-list></div></div>
    <article class="sch-open" data-schedule-slot hidden></article>
    <dialog class="mw-dialog sch-box" aria-labelledby="sch-editor-title"><header><h2 id="sch-editor-title"></h2>${renderButton({ label: uiText.text("schedule.sentence.close"), variant: "ghost", iconOnly: true, icon: "x", attrs: { "data-schedule-act": "back" } })}</header><div class="sch-model"></div><div class="sch-panel"></div></dialog>
  </div>` });
  const page = root.querySelector<HTMLElement>("[data-schedule-page]")!;
  const main = page.querySelector<HTMLElement>("[data-schedule-main]")!, head = page.querySelector<HTMLElement>("[data-schedule-head]")!;
  const list = page.querySelector<HTMLElement>("[data-schedule-list]")!, article = page.querySelector<HTMLElement>("[data-schedule-slot]")!;
  const dialog = page.querySelector("dialog")!, panel = dialog.querySelector<HTMLElement>(".sch-panel")!;
  const state: ScheduleState = {
    load: "loading", error: null, items: [], next: null, modelReady: true, others: [], othersRead: false, unread: null, heldUntil: null,
    takers: null, takersUnread: false, asking: null, shownFolder: undefined,
    filter: "all", query: "", history: false, expanded: null, selected: null, open: null, detail: null, draft: null, sentence: null,
  };
  const work = createPageWork(root), ime = createImeGuard(), toastFailure = createFailureToast(root, scope);
  ime.bind(page, scope.signal);
  let shown: unknown = null, listTop = 0;

  const fail = (error: unknown) => toastFailure(error, uiText.text("schedule.error.action"));
  const run = (task: () => Promise<unknown> | unknown) => { void Promise.resolve().then(task).catch(fail); };
  const call = createScheduleCaller(host);

  const drawn = new WeakMap<Element, string>();
  function draw(box: HTMLElement, html: string, revision = html): boolean {
    if (drawn.get(box) === revision) return false;
    const active = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? document.activeElement : null;
    const key = active && Array.from(active.attributes).find(attr => attr.name === "name" || attr.name.startsWith("data-schedule-"));
    const scroller = box === article ? article : main;
    const { scrollTop } = scroller;
    const selection = active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] : null;
    box.innerHTML = html;
    drawn.set(box, revision);
    window.molisEnhanceDateInputs?.(box);
    scroller.scrollTop = scrollTop;
    if (box === head) {
      const input = box.querySelector<HTMLInputElement>("[data-schedule-search]");
      if (input) input.value = state.query;
    }
    if (key) {
      const next = box.querySelector<HTMLElement>(`[${key.name}="${CSS.escape(key.value)}"]`);
      next?.focus({ preventScroll: true });
      if (selection && next instanceof HTMLInputElement && next.type === "search") next.setSelectionRange(selection[0] ?? 0, selection[1] ?? 0);
    }
    return true;
  }
  function showError(slot: HTMLElement | null, error: unknown, fallback: string, retry?: () => void): void {
    if (!slot) return;
    slot.hidden = !error;
    if (error) molisWorkRequest.show(slot, error, fallback, retry ? { retry, retry_save: retry } : undefined);
  }
  const inView = () => { article.scrollTop = 0; };
  function paintPanel(): void {
    const { draft, sentence } = state;
    if ((draft ?? sentence) !== shown) { drawn.delete(panel); shown = draft ?? sentence; panel.inert = false; }
    if (!draft) clearEditor();
    if (draft || sentence) {
      dialog.querySelector("h2")!.textContent = uiText.text(draft?.source ? "schedule.form.edit" : "schedule.action.new");
      draw(dialog.querySelector<HTMLElement>(".sch-model")!, draft ? renderNoModel(state) : "");
      if (draft) paintDraft(draft);
      else if (sentence) {
        draw(panel, renderSentence(sentence, state));
        showError(panel.querySelector("[data-schedule-error]"), sentence.error, uiText.text(sentence.read ? "schedule.error.save" : "schedule.sentence.failed"), () => run(sentence.read ? agree : readSentence));
      }
      if (!dialog.open) dialog.showModal();
      return;
    }
    if (dialog.open) { dialog.close(); draw(panel, ""); draw(dialog.querySelector<HTMLElement>(".sch-model")!, ""); }
    state.shownFolder = state.detail ? reviewFolder(state, state.detail) : undefined;
    draw(article, state.open ? renderDetail(state, otherOf(state.open)) : "");
    if (state.open) showError(article.querySelector("[data-schedule-error]"), state.readError, uiText.text("schedule.error.load"), () => run(() => open(state.open)));
  }
  function paint(): void {
    if (!state.items.length && !state.others.length && !state.next && state.load === "ready" && !state.unread) { state.query = ""; state.filter = "all"; }
    if (state.open && !main.hidden) listTop = main.scrollTop;
    main.hidden = !!state.open;
    article.hidden = !state.open;
    draw(head, renderHead(state));
    draw(list, renderList(state));
    if (state.load === "failed") showError(list.querySelector("[data-schedule-load-error]"), state.error, uiText.text("schedule.error.load"), () => run(load));
    paintPanel();
    const item = state.draft || state.sentence ? null : state.detail;
    root.setAttribute("data-assistant-context", JSON.stringify({
      plugin_id: host.pluginId, surface_title: uiText.text("schedule.directory.name"),
      ...(item ? { object: { kind: "schedule_task", id: item.id, version: item.updated_at, title: item.title } } : {}),
    }));
    // Whoever opened its tab may have known it by an older name.
    if (item) host.recordSelected?.(item.id, item.title.length <= UI_ITEM_TITLE_LIMIT ? item.title : uiText.text("schedule.search.task-kind"));
  }

  const loader = createScheduleLoader(host, state, call, fail, paint, readTakers);
  const [recordLatest, latestOf, otherOf, read, load, loadOthers] = loader;
  async function readTakers(): Promise<void> {
    try { Object.assign(state, { takers: (await call<{ takers: ScheduleTaker[] }>("schedule.takers.list", {})).takers, takersUnread: false }); }
    catch (error) { if (!isAbort(error)) Object.assign(state, { takers: null, takersUnread: true }); }
  }
  let approvalsAsked = 0;
  /** The card stands at the head of the page, where the shell draws it, and the call waits for the answer. What it comes to is read anew, whatever that was. */
  async function letGo({ id }: ScheduleItem): Promise<void> {
    if (state.asking) return;
    approvalsAsked++;
    state.asking = id;
    paintPanel();
    inView();
    try { await call("schedule.tasks.let", { id }); }
    finally {
      state.asking = null;
      await readTakers();
      paintPanel();
    }
  }
  const askToLet = (item: ScheduleItem) => run(async () => {
    if (!item.hand_to || item.needs_review || state.asking) return;
    const before = approvalsAsked;
    await readTakers();
    paintPanel();
    // The person may have asked by hand, edited the task or switched it while the choices were being read.
    if (before !== approvalsAsked || state.draft || state.sentence || !stillChosen(state.detail, item)) return;
    const to = takerOf(state, item.hand_to.plugin_id);
    if (item.id === state.open && to && !to.problem) await letGo(item);
  });
  const editor = createScheduleEditor(host, panel, state, run, call, draw, showError, paint, paintPanel, load, recordLatest, inView, askToLet, readTakers);
  const [paintDraft, clearEditor, , leaveForm, , , readSentence, agree] = editor;

  let navigation = 0;
  async function open(id: string | null, quiet = false): Promise<boolean> {
    const turn = ++navigation, previous = state.open, keyboard = document.activeElement?.matches(":focus-visible");
    if (!await leaveForm() || turn !== navigation) return true;
    const other = otherOf(id), latest = id && !other ? latestOf(id) : null;
    const found = latest === undefined ? state.items.find(item => item.id === id) ?? null : latest;
    if (id !== previous) { state.history = false; state.expanded = null; }
    Object.assign(state, { draft: null, sentence: null, readError: null, open: id, detail: found?.needs_review ? null : found, selected: id ?? state.selected });
    paint();
    if (!id) {
      if (previous) main.scrollTop = listTop;
      const row = previous ? list.querySelector<HTMLElement>(`[data-schedule-row="${CSS.escape(previous)}"]`) : null;
      (row ?? main.querySelector<HTMLElement>('[data-schedule-act="new"]'))?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
      return true;
    }
    if (previous !== id) {
      inView();
      if (keyboard) article.querySelector<HTMLElement>('[data-schedule-act="close"]')?.focus({ preventScroll: true });
    }
    if (other) return true;
    try {
      const detail = await read(id);
      if (turn !== navigation || state.open !== id || state.draft) return true;
      Object.assign(state, detail ? { detail } : { open: null, detail: null });
      paint();
      if (!detail && !quiet) await load();
      return detail !== null;
    } catch (error) {
      if (state.open === id && turn === navigation && !isAbort(error)) { state.readError = error; paintPanel(); }
      return true;
    }
  }
  /** What went wrong with a press on the open row stands under its buttons. */
  async function onOpen(task: () => Promise<void>): Promise<void> {
    const id = state.open;
    try { await task(); }
    catch (error) {
      if (isAbort(error)) return;
      if (state.open === id && !state.draft) showError(article.querySelector("[data-schedule-error]"), error, uiText.text("schedule.error.action"));
      else fail(error);
    }
  }
  const change = (capability: ScheduleAction, input: unknown, done?: string) => onOpen(async () => {
    const id = state.open, { item, reviewed } = await call<{ item?: ScheduleItem; reviewed?: true }>(capability, input).catch(async error => {
      if (capability === "schedule.tasks.delete" && (error as Failure).code === "actions.conflict") await load();
      throw error;
    });
    if (item) recordLatest(item.id, item);
    else if (id && capability === "schedule.tasks.delete") recordLatest(id, null);
    if (reviewed && item?.state === "on" && state.open === id) askToLet(item);
    if (capability === "schedule.tasks.run") {
      const last = item?.runs[0];
      if (last?.state === "failed") host.showToast(uiText.text("schedule.run.failed"));
      else if (last?.work_id && last.state !== "gone") host.showToast(uiText.text("schedule.run.started"));
    } else if (done) host.showToast(done);
    await load();
  });
  /** Where another's is seen and changed: beside this page, or in the conversation it belongs to. */
  function goThere({ open: { surface, id, title } }: AutomaticRow): void {
    if (surface === "assistant") document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: id } }));
    else host.openBeside(surface, id ?? "", title.length <= UI_ITEM_TITLE_LIMIT ? title : undefined);
  }
  const stopOther = (row: AutomaticRow) => onOpen(async () => {
    await call("schedule.others.stop", { source: row.source, id: row.id });
    host.showToast("awaits" in row.when ? uiText.text("schedule.stop.wait-stopped") : uiText.text("schedule.other.stopped", { name: row.origin.title }));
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
    if (ok && state.open === item.id && !state.draft)
      await change("schedule.tasks.delete", { id: item.id, expected_revision: item.revision }, uiText.text("schedule.delete.done"));
  }

  bindScheduleEvents(host, page, main, panel, state, work, ime, run, editor, loader, paint, paintPanel, open, change, goThere, stopOther, holdAll, chooseModel, remove, letGo);
  // The first page came with the frame; one that could not be read then is read now. What others run follows it.
  const first = pageOf(host.view.initial);
  if (first) Object.assign(state, { load: "ready", items: first.items, next: first.next_cursor, modelReady: first.model_ready });
  paint();
  if (!first) void load();
  void loadOthers();
}
