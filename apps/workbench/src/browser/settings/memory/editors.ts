import type {
  MemoryApplies,
  MemoryBatchResult,
  MemoryChangeResult,
  MemoryClearResult,
  MemoryFormalKind,
  MemoryImportResult,
  MemoryKind,
  MemoryManagementItem,
  MemoryPageFilter,
  MemoryPageRequest,
  MemorySessionClearItem,
  MemorySessionClearResult,
  MemorySource,
  MemoryState as ItemState,
  MemoryWriteRequest,
  MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  actorText,
  button,
  day,
  el,
  expiryText,
  FORMAL_KIND,
  KIND,
  memoryLabels,
  newCommand,
  paintNavigation,
  pageSpaces,
  paintSelection,
  readText,
  restoreCommands,
  toast,
  unread,
  type Command,
  type Cursor,
  type Decision,
  type MemoryPage,
  type MemoryState,
} from "./model.js";
import { spacesControl } from "./spaces.js";

function pageInput(state: MemoryState, cursor?: string): MemoryPageRequest & { filter: MemoryPageFilter } {
  const { filters } = state, spaces = pageSpaces(state);
  const filter: MemoryPageFilter = {};
  if (filters.kind) filter.kinds = [filters.kind as MemoryFormalKind];
  if (filters.source) filter.sources = [filters.source as MemorySource];
  if (filters.state) filter.states = [filters.state as ItemState];
  if (filters.lifecycle) filter.lifecycles = [filters.lifecycle];
  if (filters.scene === "unclassified") filter.unclassified = true;
  else if (filters.scene) filter.scenes = [filters.scene];
  if (filters.expired) filter.expired = filters.expired === "true";
  return { ...(spaces ? { spaces } : {}), filter, ...(filters.query.trim() ? { query: filters.query.trim() } : {}), ...(cursor ? { cursor } : {}) };
}

/**
 * The rows of one list. A row whose editor is open is what the person is writing: it stays in the document as it is, with its focus,
 * and first when what was read no longer holds it. Everything else is replaced.
 */
export function placeRows(list: HTMLElement, rows: HTMLElement[]) {
  const id = (row: HTMLElement) => row.dataset.memoryId ?? row.dataset.memoryCandidateId;
  const open = [...list.querySelectorAll<HTMLElement>(":scope > [data-memory-editing]")];
  const placed = rows.map((row) => open.find((kept) => id(kept) === id(row)) ?? row);
  const next = [...open.filter((kept) => !placed.includes(kept)), ...placed];
  for (const child of [...list.children]) if (!next.includes(child as HTMLElement)) child.remove();
  let at = list.firstElementChild;
  for (const row of next) {
    if (row === at) at = at.nextElementSibling;
    else list.insertBefore(row, at);
  }
}

export interface OpenEditor {
  /** Lets the words go: the person cancelled. */
  cancel(): void;
  /** A Save of what the editor holds now; its answer closes the editor unless the words changed after it. */
  sending(): (saved: boolean) => void;
}
/** Opens an editor in its row, or in the slot for a new memory. Only its own cancel or save closes it (`placeRows`). */
export function openEditor(page: MemoryPage, host: HTMLElement, build: (editor: OpenEditor) => HTMLElement) {
  let edits = 0;
  const close = () => {
    delete host.dataset.memoryEditing;
    if (host !== page.part("new")) return;
    host.hidden = true;
    host.replaceChildren();
  };
  const form = build({
    cancel: () => { close(); page.paint(); },
    sending: () => {
      const sent = edits, fields = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input:not([readonly])")];
      const hold = (on: boolean) => { for (const field of fields) field.readOnly = on; };
      hold(true);
      return (saved) => { hold(false); if (saved && sent === edits && host.contains(form)) close(); };
    },
  });
  form.addEventListener("input", () => { edits += 1; });
  host.dataset.memoryEditing = "";
  host.hidden = false;
  host.replaceChildren(form);
  form.querySelector<HTMLElement>("textarea, input")!.focus();
}

const paintUnread = (page: MemoryPage) => placeRows(page.part("list"), [el("li", "memory-empty settings-muted", unread())]);

export function invalidateRead(page: MemoryPage) {
  const { state, paintRetries, paint } = page;
  state.reader?.abort();
  state.reader = undefined;
  state.reading = false;
  state.readFailed = true;
  for (const [id, command] of state.pendingCommands) {
    if (command.shortTitle) state.pendingCommands.set(id, { ...command, title: command.shortTitle });
  }
  paintRetries();
  if (state.data) {
    state.data = { ...state.data, items: [], candidates: [], changes: [], pairs: [], cursor: undefined, exhausted: false, total: { kind: "unknown" } };
    paint();
  }
  paintUnread(page);
  paintNavigation(page);
}

export async function readPage(page: MemoryPage, cursor?: string, trail: Cursor[] = [], overview = false) {
  const { state, api, part, root, paint, fail } = page;
  state.reader?.abort();
  const active = (state.reader = new AbortController());
  const input = pageInput(state, cursor);
  state.reading = true;
  state.readFailed = false;
  part("error").hidden = true;
  paintNavigation(page);
  try {
    const first = overview ? await api.overview(state.scope, active.signal) : undefined;
    const result = first && !Object.keys(input.filter).length && !input.query && !cursor ? first : await api.page(input, active.signal);
    const operations = await api.operations(undefined, active.signal);
    if (state.reader !== active || !root.isConnected) return;
    restoreCommands(page, operations, true, first?.plugin_titles || state.data?.plugin_titles);
    if (state.removing) return invalidateRead(page);
    state.data = { ...state.data, ...first, ...result };
    state.currentCursor = cursor;
    state.previous = trail;
    paint();
  } catch (failure) {
    if (state.reader === active && root.isConnected) {
      state.readFailed = true;
      fail(failure);
      paintUnread(page);
    }
  } finally {
    if (state.reader === active) {
      state.reading = false;
      paintNavigation(page);
      page.settled?.();
    }
  }
}

export async function readPairs({ state, api, root, paintPairs }: MemoryPage) {
  if (state.session) return;
  const active = state.reader;
  const result = await api.pairs(state.scope);
  if (state.reader !== active || !root.isConnected || state.removing) return;
  if (state.data) state.data.pairs = result.pairs;
  state.pairsOpened = true;
  paintPairs(result.pairs);
}

export async function load(page: MemoryPage) {
  await readPage(page, undefined, [], true);
  if (page.state.pairsOpened) await readPairs(page);
}

const BATCH_STATES = {
  completed: "workbench.settings-memory.done",
  "already-absent": "workbench.settings-memory.removed",
  conflict: "workbench.settings-memory.version-conflicts",
  "not-executed": "workbench.settings-memory.not-run-yet",
  unknown: "workbench.settings-memory.outcome-unknown",
};
function paintSessionResults({ part }: MemoryPage, items: MemorySessionClearItem[]) {
  const list = part("batch-results");
  list.replaceChildren();
  list.hidden = !items.length;
  for (const [index, item] of items.entries()) {
    const row = el(
      "li",
      "settings-muted",
      readText("workbench.settings-memory.batch-item-index", { n: index + 1 }) +
        " · " +
        readText(item.kind === "memory-candidate" ? "workbench.settings-memory.pending-candidate" : "workbench.settings-memory.saved-memory") +
        " · " +
        readText(BATCH_STATES[item.outcome]) +
        " · " +
        readText(item.forgetting === "accepted" ? "workbench.settings-memory.forgetting-accepted" : "workbench.settings-memory.forgetting-not-accepted") +
        " · " +
        readText(item.cleanup === "complete" ? "workbench.settings-memory.cleanup-complete" : item.cleanup === "pending" ? "workbench.settings-memory.cleanup-pending" : "workbench.settings-memory.needs-checking"),
    );
    row.dataset.memorySessionItem = item.kind + ":" + (item.kind === "memory-candidate" ? item.candidate_id : item.memory_id);
    list.append(row);
  }
}
function paintBatchResults({ part, state: { batchPositions } }: MemoryPage, items: MemoryBatchResult["items"]) {
  batchPositions.clear();
  items.forEach((item, index) => batchPositions.set(item.memory_id, index + 1));
  const list = part("batch-results");
  list.replaceChildren();
  list.hidden = !items.length;
  for (const [index, item] of items.entries())
    list.append(
      el(
        "li",
        "settings-muted",
        readText("workbench.settings-memory.batch-item-index", { n: index + 1 }) +
          " · " +
          readText(BATCH_STATES[item.outcome] ? BATCH_STATES[item.outcome] : "workbench.settings-memory.needs-checking") +
          (item.cleanup === "needs-reconcile" ? " · " + readText("workbench.settings-memory.needs-checking") : ""),
      ),
    );
}
function showClear({ part }: MemoryPage, message: string) {
  const status = part("clear-status");
  status.textContent = message;
  status.hidden = false;
}
function showClearResult(page: MemoryPage, done: MemoryClearResult) {
  if (done.complete) {
    showClear(page, readText("workbench.settings-memory.clear-done-count", { count: done.removed }));
    toast(page.part("clear-status").textContent!);
    return;
  }
  const count = (outcome: MemoryClearResult["items"][number]["outcome"]) => done.items.filter((item) => item.outcome === outcome).length;
  showClear(
    page,
    readText("workbench.settings-memory.clear-incomplete-retrying-only-handles-confirmed-memories") +
      " · " + readText("workbench.settings-memory.deleted-n", { n: done.removed }) +
      " · " + readText("workbench.settings-memory.version-conflicts-n", { n: count("conflict") }) +
      " · " + readText("workbench.settings-memory.outcome-unknown-n", { n: count("unknown") }) +
      " · " + readText("workbench.settings-memory.not-run-yet-n", { n: count("not-executed") }),
  );
}

const unfinished = () => readText("workbench.settings-memory.operation-unfinished-continue-original-operation");
/** What came of a decision, for the page to say. `notice`: the Host's own sentence, in place of the usual one. */
export interface Outcome { undo?: string[]; notice?: string }
/** `refused`: the Host's reason for writing nothing. */
async function deliver(page: MemoryPage, command: Command): Promise<Outcome & { complete: boolean; refused?: string }> {
  const { api, state } = page;
  switch (command.path) {
    case "/import": {
      const result = await api.send<MemoryImportResult>(command);
      toast(
        readText("workbench.settings-memory.imported-count", { count: result.written }) +
          (result.skipped ? " · " + readText("workbench.settings-memory.skipped-n", { n: result.skipped }) : "") +
          (result.refused ? " · " + readText("workbench.settings-memory.not-imported-n", { n: result.refused }) : ""),
      );
      break;
    }
    case "/batch": {
      const result = await api.send<MemoryBatchResult>(command);
      paintBatchResults(page, result.items);
      return { complete: result.complete, undo: result.items.flatMap((item) => (item.change_id ? [item.change_id] : [])) };
    }
    case "/clear": {
      showClear(page, unfinished());
      if (state.session || command.base) {
        const result = await api.send<MemorySessionClearResult>(command);
        paintSessionResults(page, result.items);
        showClear(
          page,
          readText(
            result.complete
              ? "workbench.settings-memory.session-memory-cleanup-complete"
              : "workbench.settings-memory.clear-incomplete-retrying-only-handles-confirmed-memories",
          ),
        );
        return { complete: result.complete };
      }
      const result = await api.send<MemoryClearResult>(command);
      showClearResult(page, result);
      return { complete: result.complete };
    }
    case "/items": {
      const result = await api.send<MemoryWriteResult>(command);
      if (result.outcome === "refused") return { complete: true, refused: result.reason };
      if (result.outcome !== "written" && result.outcome !== "replaced") return { complete: true, notice: result.reason };
      if (result.change_id && result.memory?.source === "manual") return { complete: true, undo: [result.change_id] };
      break;
    }
    default: {
      const { change } = await api.send<Partial<Pick<MemoryChangeResult, "change">>>(command);
      if (change?.undoable) return { complete: true, undo: [change.change_id] };
    }
  }
  return { complete: true };
}

/**
 * Whether a refusal ends this operation, so that the next Save is a decision of its own. Refused for its words: they were never
 * written, whatever became of an earlier delivery. A new memory refused because memory is off: that is checked before anything is
 * written, and this ID would only be refused again; but it says nothing about an earlier delivery whose outcome is not known.
 */
const ended = ({ path }: Command, failure: unknown, unsettled: boolean) => {
  const { code, body } = failure as Partial<UiRequestFailure>;
  return (body as { details?: { outcome?: unknown } } | null | undefined)?.details?.outcome === "refused" || (path === "/items" && code === "memory.off" && !unsettled);
};

export async function dispatch(page: MemoryPage, original: Command): Promise<Outcome> {
  const { state, paintRetries } = page;
  const unsettled = state.pendingCommands.has(original.id);
  const command = { ...(state.pendingCommands.get(original.id) || original), settled: original.settled };
  if (command.removal) {
    state.removing = true;
    state.pendingCommands.set(command.id, command);
    invalidateRead(page);
  }
  let refused: string | undefined;
  try {
    const result = await deliver(page, command);
    refused = result.refused;
    if (!result.complete) {
      state.pendingCommands.set(command.id, command);
      if (command.path === "/batch") page.fail(new Error(unfinished()));
    } else {
      state.pendingCommands.delete(command.id);
      state.discovered.delete(command.id);
      command.settled?.(refused === undefined);
    }
    paintRetries();
    if (refused === undefined) return result;
  } catch (failure) {
    command.settled?.(false);
    if (ended(command, failure, unsettled)) state.pendingCommands.delete(command.id);
    else state.pendingCommands.set(command.id, command);
    paintRetries();
    if (command.path === "/clear") showClear(page, unfinished());
    throw failure;
  } finally {
    if (command.removal) {
      state.removing = false;
      invalidateRead(page);
    }
  }
  throw new Error(refused);
}

export function mutation(page: MemoryPage, editor?: OpenEditor) {
  let previous: { input: string; command: Command } | undefined;
  return (...decision: Decision) => {
    const input = JSON.stringify(decision);
    if (!previous || previous.input !== input || !page.state.pendingCommands.has(previous.command.id))
      previous = { input, command: newCommand(page.state.data, decision) };
    return dispatch(page, { ...previous.command, settled: editor?.sending() });
  };
}

export async function run(page: MemoryPage, work: () => Promise<Outcome | void>, message?: string): Promise<void> {
  const { state, fail } = page;
  if (state.busy) return;
  state.busy = true;
  page.part("error").hidden = true;
  try {
    const done: Outcome = (await work()) ?? {};
    await load(page);
    const changes = done.undo, notice = done.notice ?? (message && readText(message));
    if (changes?.length && window.molisToast) {
      window.molisToast(notice || readText("workbench.settings-memory.operation-completed"), {
        tone: "success",
        undo: () =>
          run(page, async () => { for (const id of changes) await mutation(page)(`/changes/${encodeURIComponent(id)}/undo`, {}); }, "workbench.settings-memory.undo-done"),
      });
    } else if (notice) toast(notice);
  } catch (failure) {
    if ([...state.pendingCommands.values()].some((command) => command.removal)) await load(page).catch(fail);
    fail(failure);
  } finally {
    state.busy = false;
    paintSelection(page);
    page.settled?.();
  }
}

export function textEditor(page: MemoryPage, editor: OpenEditor, text: string, save: (value: string) => Promise<void>, done: string) {
  const form = el("form", "memory-editor");
  const area = el("textarea", "mw-input memory-editor-text", null, { value: text, rows: 2 });
  area.setAttribute("aria-label", readText("workbench.settings-memory.memory-2"));
  const row = el("div", "memory-editor-actions");
  const ok = button(readText("workbench.settings-memory.save"), "mw-btn--primary");
  ok.type = "submit";
  const cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  cancel.addEventListener("click", editor.cancel);
  row.append(cancel, ok);
  form.append(area, row);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (area.value.trim()) run(page, () => save(area.value.trim()), done);
  });
  return form;
}

type ClassificationInput = Pick<MemoryManagementItem, "classification" | "expires_at"> & { expired?: boolean };
function classificationFields(page: MemoryPage, item: ClassificationInput) {
  const sessionMode = Boolean(page.state.session);
  const { pluginScenes, classificationText, sceneText } = memoryLabels(page.state);
  const host = el("details", "memory-origin");
  const scenes = el("div", "memory-editor-fields");
  host.append(
    el("summary", "", readText("workbench.settings-memory.classification-expiry")),
    el("p", "settings-muted", readText("workbench.settings-memory.original-classification") + readText("common.punctuation.label-separator") + classificationText(item.classification)),
  );
  const sceneNames = [...new Set([...pluginScenes().map((row) => row.scene), ...(item.classification?.scenes || []).filter((scene) => scene !== "assistant" && scene !== "common"), "assistant", "common"])];
  const initialScenes = sceneNames.filter((scene) => item.classification?.scenes.includes(scene));
  scenes.setAttribute("role", "group");
  scenes.setAttribute("aria-label", readText("workbench.settings-memory.applies-2"));
  host.append(el("strong", "settings-muted", readText("workbench.settings-memory.applies-2")), scenes);
  for (const scene of sceneNames) {
    const label = el("label", "settings-check");
    const box = el("input", "", null, { type: "checkbox", value: scene, checked: Boolean(item.classification?.scenes.includes(scene)) });
    box.dataset.memoryScene = "";
    label.append(box, " " + sceneText(scene));
    scenes.append(label);
  }
  const fields = el("div", "memory-editor-fields");
  const lifecycle = el("select", "mw-select");
  lifecycle.setAttribute("aria-label", readText("workbench.settings-memory.retention"));
  lifecycle.dataset.memoryLifecycle = "";
  for (const [key, title] of [
    ["", readText("workbench.settings-memory.choose-retention-type")],
    ["long-term", readText("workbench.settings-memory.long-term")],
    ["short-term", readText("workbench.settings-memory.short-term")],
  ])
    lifecycle.append(el("option", "", title, { value: key }));
  if (sessionMode || item.classification?.lifecycle === "session")
    lifecycle.append(el("option", "", readText("workbench.settings-memory.within-session"), { value: "session", disabled: !sessionMode }));
  lifecycle.value = item.classification?.lifecycle || "";
  const initialLifecycle = lifecycle.value;
  const expiry = el("select", "mw-select");
  expiry.setAttribute("aria-label", readText("workbench.settings-memory.expiry-decision"));
  expiry.dataset.memoryExpiry = "";
  for (const [key, title] of [
    ["keep", readText("workbench.settings-memory.keep-original-expiry")],
    ["set", readText("workbench.settings-memory.set-expiry-time")],
    ["remove", readText("workbench.settings-memory.remove-fixed-expiry")],
  ])
    expiry.append(el("option", "", title, { value: key }));
  const date = el("input", "mw-input", null, { type: "datetime-local", step: "1", disabled: true, hidden: true });
  date.dataset.mwDate = "";
  date.dataset.mwDateClear = "false";
  date.setAttribute("aria-label", readText("workbench.settings-memory.expiry-time-local-time"));
  date.dataset.memoryExpiresAt = "";
  expiry.addEventListener("change", () => {
    date.disabled = date.hidden = expiry.value !== "set";
    date.required = expiry.value === "set";
  });
  fields.append(lifecycle, expiry, date);
  window.molisEnhanceDateInputs?.(fields);
  host.append(
    fields,
    el("p", "settings-muted", readText("workbench.settings-memory.original-expiry") + readText("common.punctuation.label-separator") + (item.expires_at === undefined ? readText("workbench.settings-memory.not-yet-decided") : expiryText(item.expires_at))),
    el("p", "settings-muted", readText("workbench.settings-memory.long-term-does-not-remove-existing-expiry-short")),
  );
  return {
    host,
    read(kindChanged: boolean) {
      const selected = Array.from(scenes.querySelectorAll<HTMLInputElement>("input:checked"), (box) => box.value);
      if (!kindChanged && selected.length === initialScenes.length && selected.every((scene) => initialScenes.includes(scene)) && lifecycle.value === initialLifecycle && expiry.value === "keep")
        return null;
      host.open = true;
      if (item.expired || (!sessionMode && item.classification?.lifecycle === "session"))
        throw new Error(readText(item.expired ? "workbench.settings-memory.memory-expired-classification-cannot-corrected-here-yet" : "workbench.settings-memory.session-memories-need-trusted-session-binding-classification-changes"));
      if (!lifecycle.value) throw new Error(readText("workbench.settings-memory.choose-retention-type"));
      if (!selected.length) throw new Error(readText("workbench.settings-memory.choose-least-one-applicable-scene"));
      if (!expiry.value) throw new Error(readText("workbench.settings-memory.choose-formal-retention"));
      const expires = expiry.value === "keep" ? item.expires_at : expiry.value === "remove" ? null : new Date(date.value).toISOString();
      if (lifecycle.value === "short-term" && (!expires || Date.parse(expires) <= Date.now()))
        throw new Error(readText("workbench.settings-memory.short-term-memories-need-future-expiry-time"));
      if (expiry.value === "set" && expires && Date.parse(expires) <= Date.now())
        throw new Error(readText("workbench.settings-memory.expiry-must-future"));
      return { classification: { scenes: selected, lifecycle: lifecycle.value as NonNullable<MemoryWriteRequest["classification"]>["lifecycle"] }, ...(expiry.value !== "keep" ? { expires_at: expires } : {}) };
    },
  };
}

export function renewalEditor(page: MemoryPage, editor: OpenEditor, item: MemoryManagementItem) {
  const { state, fail } = page;
  const submit = mutation(page, editor);
  const form = el("form", "memory-editor");
  const date = el("input", "mw-input", null, { type: "datetime-local", step: "1", required: true });
  date.dataset.mwDate = "";
  date.setAttribute("aria-label", readText("workbench.settings-memory.new-expiry-time-local-time"));
  date.dataset.memoryRenewExpiry = "";
  const row = el("div", "memory-editor-actions");
  const ok = button(readText("workbench.settings-memory.confirm-renewal"), "mw-btn--primary");
  ok.type = "submit";
  const cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  cancel.addEventListener("click", editor.cancel);
  row.append(cancel, ok);
  form.append(
    el("p", "settings-muted", readText("workbench.settings-memory.original-expiry") + readText("common.punctuation.label-separator") + expiryText(item.expires_at)),
    el("p", "settings-muted", readText("workbench.settings-memory.renewal-only-changes-expiry-time-disabled-paused-memories")),
    date,
    row,
  );
  window.molisEnhanceDateInputs?.(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.busy || ok.disabled) return;
    ok.disabled = true;
    try {
      const millis = date.value && date.validity.valid ? new Date(date.value).getTime() : NaN;
      if (!Number.isFinite(millis)) throw new Error(readText("workbench.settings-memory.choose-valid-expiry-time"));
      if (millis <= Date.now()) throw new Error(readText("workbench.settings-memory.expiry-must-future"));
      await run(page, () => submit("/change", { action: "renew", expires_at: new Date(millis).toISOString(), memory_id: item.memory_id, expected_version: item.version }), "workbench.settings-memory.expiry-updated");
    } catch (failure) {
      fail(failure);
    } finally {
      ok.disabled = false;
    }
  });
  return form;
}

export function itemEditor(page: MemoryPage, editor: OpenEditor, item: MemoryManagementItem | null) {
  const { state, fail } = page;
  const submit = mutation(page, editor);
  const form = el("form", "memory-editor");
  const area = el("textarea", "mw-input memory-editor-text", null, {
    value: item ? item.text : "",
    rows: 2,
    required: true,
    placeholder: readText("workbench.settings-memory.one-sentence-that-reads-its-own-e-g"),
  });
  area.setAttribute("aria-label", readText("workbench.settings-memory.memory-2"));
  const fields = el("div", "memory-editor-fields");
  const kind = el("select", "mw-select");
  kind.setAttribute("aria-label", readText("workbench.settings-memory.kind"));
  for (const key of Object.keys(item ? FORMAL_KIND : KIND) as MemoryFormalKind[]) kind.append(el("option", "", readText(FORMAL_KIND[key]), { value: key }));
  kind.value = item ? item.kind : state.scope === "project" ? "convention" : "preference";
  const task = el("input", "mw-input", null, {
    placeholder: readText("workbench.settings-memory.applies-when-optional-e-g-writing-weekly-reports"),
    value: item?.applies?.task || "",
  });
  task.setAttribute("aria-label", readText("workbench.settings-memory.applies-when"));
  fields.append(kind, task);
  const row = el("div", "memory-editor-actions");
  const ok = button(readText("workbench.settings-memory.save"), "mw-btn--primary");
  ok.type = "submit";
  const cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  cancel.addEventListener("click", editor.cancel);
  row.append(cancel, ok);
  const correction = item
    ? classificationFields(page, item)
    : state.session
      ? classificationFields(page, { classification: { scenes: [state.session.kind], lifecycle: "session" }, expires_at: null })
      : null;
  // One written here says where it is used. Changing that later is a decision of its own, beside the words.
  const where = item || state.session ? null : spacesControl(pageSpaces(state)!.slice(-1), state.projects);
  form.append(area, fields);
  if (where) form.append(el("strong", "settings-muted", readText("workbench.settings-memory.where-title")), where.node);
  if (correction) form.append(correction.host);
  form.append(row);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = area.value.trim();
    if (!text) return;
    const applies: MemoryApplies = { ...item?.applies };
    if (task.value.trim()) applies.task = task.value.trim();
    else delete applies.task;
    try {
      const correctionValue = correction?.read(!item || kind.value !== item.kind), spaces = where?.read();
      if (where && !spaces) throw new Error(readText("workbench.settings-memory.where-choose-project"));
      const message = item || correctionValue ? "workbench.settings-memory.saved" : "workbench.settings-memory.kept";
      await run(
        page,
        () =>
          item
            ? submit("/change", { action: correctionValue ? "reclassify" : "update", ...correctionValue, text, kind: kind.value as MemoryFormalKind, applies, memory_id: item.memory_id, expected_version: item.version })
            : submit("/items", { ...(spaces ? { spaces } : {}), text, kind: kind.value as MemoryKind, applies, ...correctionValue }),
        message,
      );
    } catch (failure) {
      fail(failure);
    }
  });
  return form;
}

export function historyPanel(page: MemoryPage, item: MemoryManagementItem, host: HTMLElement) {
  const { state, api } = page;
  const active = state.reader;
  const panel = el("div", "memory-history");
  panel.append(el("span", "settings-muted", readText("workbench.settings-memory.loading")));
  host.append(panel);
  api
    .history(item.memory_id)
    .then((body) => {
      if (state.reader !== active || !panel.isConnected || state.removing) return;
      panel.replaceChildren();
      const { classificationText, appliesText } = memoryLabels(state);
      if (state.session) panel.append(el("p", "settings-muted", readText("workbench.settings-memory.session-restore-keeps-current-classification-session-binding-expiry")));
      const list = el("ol", "memory-history-list");
      body.revisions.slice().reverse().forEach((revision) => {
        const entry = el("li");
        entry.dataset.memoryHistoryVersion = String(revision.version);
        entry.append(
          el("span", "memory-history-version", readText("workbench.settings-memory.version-number", { version: revision.version }) + " · " + day(revision.at) + " · " + actorText(revision.by)),
          el("span", "", revision.text),
          el("span", "settings-muted", [readText(FORMAL_KIND[revision.kind]), appliesText(revision.applies, revision.classification)].filter(Boolean).join(" · ")),
          el(
            "span",
            "settings-muted",
            revision.classification
              ? classificationText(revision.classification) + " · " + readText("workbench.settings-memory.valid-until") + readText("common.punctuation.label-separator") + expiryText(revision.expires_at)
              : readText("workbench.settings-memory.historical-classification-expiry-unknown"),
          ),
          el("span", "settings-muted", readText(revision.snapshot_available ? "workbench.settings-memory.complete-historical-snapshot" : "workbench.settings-memory.incomplete-history-only-text-can-adopted")),
        );
        if (revision.version !== item.version) {
          const complete = revision.snapshot_available;
          const back = button(readText(complete ? "workbench.settings-memory.go-back-version" : "workbench.settings-memory.use-old-text"), "mw-btn--link");
          const restore = mutation(page);
          back.addEventListener("click", async () => {
            if (state.busy || back.disabled) return;
            back.disabled = true;
            try {
              await run(
                page,
                () => restore("/change", { memory_id: item.memory_id, expected_version: item.version, ...(complete ? { action: "restore", version: revision.version } : { action: "update", text: revision.text }) }),
                complete ? "workbench.settings-memory.went-back-that-version" : "workbench.settings-memory.old-text-adopted",
              );
            } finally {
              back.disabled = false;
            }
          });
          entry.append(back);
        } else entry.append(el("span", "memory-tag", readText("workbench.settings-memory.current")));
        list.append(entry);
      });
      panel.append(list);
    })
    .catch((failure) => {
      if (state.reader !== active || !panel.isConnected) return;
      const note = el("span", "settings-form-error");
      molisWorkRequest.show(note, failure);
      panel.replaceChildren(note);
    });
}
