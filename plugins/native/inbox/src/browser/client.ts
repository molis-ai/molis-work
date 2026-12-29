import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import { codeOf, collectPages, composing, createElement as makeEl, isAbortError, readStoredJson, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InboxActionEntry, InboxPagesResult, InboxStageData, InboxStageSubject } from "../actions.js";
import { FEED_PLUGIN_ID, INBOX_PLUGIN_ID, INBOX_ORIGIN_SLOT } from "../identity.js";
import { inboxStatusLabel, isActiveInboxStatus } from "../projection.js";
import { INBOX_VIEWS, inboxStageBody, inboxStageData, type InboxView } from "./workbench.js";
import { affectedEntryKeys, focusFallback, inView, installSelect, installViews, keyOf, patchInboxEntries, replaceInboxStage, titleOf, type InboxHost, type InboxPage } from "./page.js";
import { installHandle } from "./handle.js";
import { fitInboxToolbar, focusedMenuChoice } from "./toolbar.js";

export type { InboxHost } from "./page.js";

const uiText = globalThis.t;
const tabTitle = (title: string | undefined) => title && title.length <= UI_ITEM_TITLE_LIMIT ? title : undefined;
const entryTabTitle = (row: HTMLElement | null) => tabTitle(titleOf(row)) ?? uiText.text("inbox.directory.name");
const COMPOSE_CONTROLS = "input,textarea,button[type=submit],[data-inbox-drafts] button";

interface ComposeDraft {
  entry_keys: string[];
  title: string;
  instructions: string;
  mode?: InboxPagesResult["mode"];
  request_id: string;
}

interface ClientContext {
  readonly host: InboxHost;
  readonly root: HTMLElement;
  readonly page: InboxPage;
  readonly routePrefix: string;
  readonly q: InboxPage["q"];
  readonly all: InboxPage["all"];
  readonly rows: InboxPage["rows"];
  readonly rowOf: InboxPage["rowOf"];
  readonly draw: (data: InboxHost["view"]["initial"]) => string;
  readonly guard: () => () => void;
  readonly api: <T>(path: string, method?: "GET" | "POST", body?: unknown, signal?: AbortSignal) => Promise<T>;
  readonly error: (failure: unknown, node?: HTMLElement | null) => void;
  readonly change: () => void;
  readonly visibleSignal: () => AbortSignal;
}

function draftRequirements(draft: ComposeDraft): string {
  switch (draft.mode) {
    case "verify": return uiText.text("inbox.client.list-open-questions-available-evidence-missing-evidence-practica");
    case "compose": return uiText.text("inbox.client.write-concise-synthesis-selected-materials-separate-facts-author");
    case "synthesize": return uiText.text("inbox.client.combine-documents");
    default: return draft.instructions;
  }
}

function renderComposeResultRow(
  result: InboxPagesResult,
  titles: ReadonlyMap<string, string>,
  busy: boolean,
  actions: { openPage(id: string, title: string): void; resume(result: InboxPagesResult): void; openMaterial(id: string): void },
): HTMLDivElement {
  const row = makeEl("div", "inbox-compose-result");
  row.dataset.inboxComposeRequest = result.request_id;
  const action = result.mode === "verify" ? uiText.text("inbox.ui.verify-first")
    : result.mode === "compose" ? uiText.text("inbox.ui.create-document")
    : result.mode === "synthesize" ? uiText.text("inbox.ui.write-materials-pages") : uiText.text("inbox.client.custom-instructions");
  const label = result.document_id ? result.title || uiText.text("inbox.client.research-draft") : [result.title, action].filter(Boolean).join(" · ");
  const state = uiText.text(result.document_id ? "inbox.client.generated" : result.status === "failed" ? "inbox.client.generation-failed-retry-available" : "inbox.client.working");
  row.append(makeEl("span", "", [label, state, result.error].filter(Boolean).join(" · ")));
  // The platform's one sentence for an answer cut short at the model's output limit (104-1b).
  if (result.truncated) row.append(makeEl("p", "inbox-compose-note", uiText.text("common.model.answer-truncated")));
  const button = makeEl("button", "mw-btn mw-btn--secondary", uiText.text(result.document_id ? "inbox.client.open-pages" : "inbox.client.resume"));
  button.type = "button"; button.disabled = busy;
  button.onclick = () => { if (result.document_id) actions.openPage(result.document_id, result.title); else actions.resume(result); };
  row.append(button);
  for (const id of result.entry_keys) {
    const title = titles.get(id); if (title === undefined) continue;
    const back = makeEl("button", "mw-btn mw-btn--ghost", uiText.text("inbox.client.return-material", { title }));
    back.type = "button"; back.onclick = () => actions.openMaterial(id);
    row.append(back);
  }
  return row;
}

function createComposeController(ctx: ClientContext) {
  const { host, q, all, rows, guard, api, error } = ctx;
  const storageKey = "molis-inbox-compose:" + host.route("/");
  const otherKey = "molis-inbox-paused:" + host.route("/");
  let draft = readStoredJson<ComposeDraft>(storageKey, { entry_keys: [], title: "", instructions: "", request_id: "" }, "session");
  let others = readStoredJson<ComposeDraft[]>(otherKey, [], "session");
  let busy = false;
  const saveDraft = () => { writeStoredJson(storageKey, draft, "session"); };
  const setDisabled = (disabled: boolean, within: ParentNode = q("[data-inbox-compose]") ?? ctx.root) => {
    all<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(COMPOSE_CONTROLS, within).forEach(control => { control.disabled = disabled; });
  };
  const labelSubmit = (form: HTMLFormElement) => {
    q("[data-inbox-compose-submit]", form)!.textContent = uiText.text(draft.mode === "verify" ? "inbox.ui.verify-first" : "inbox.ui.generate-document");
  };
  // Textareas expose LF even for a request saved with CRLF. Only an edit should replace the saved words and start a new request.
  const fieldValue = (field: HTMLTextAreaElement, original: string) =>
    field.value === original.replaceAll("\r\n", "\n").replaceAll("\r", "\n") ? original : field.value;
  const remember = (editedRequirements = false) => {
    const form = q<HTMLFormElement>("[data-inbox-compose] form");
    if (!form) return;
    // Once the person has typed, even an exact copy of the displayed suggestion is theirs.
    const mode = editedRequirements ? undefined : draft.mode;
    const instructions = mode ? "" : fieldValue(q<HTMLTextAreaElement>('[name="instructions"]', form)!, draft.instructions);
    const title = fieldValue(q<HTMLTextAreaElement>('[name="title"]', form)!, draft.title);
    const entry_keys = all<HTMLInputElement>('input[name="entry_key"]:checked', form).map(input => input.value).sort();
    if (draft.mode !== mode || draft.instructions !== instructions || draft.title !== title ||
        draft.entry_keys.length !== entry_keys.length || entry_keys.some((key, index) => draft.entry_keys[index] !== key)) {
      draft = { mode, instructions, title, entry_keys, request_id: "" };
      if (editedRequirements) labelSubmit(form);
    }
    saveDraft();
  };
  const openPage = (id: string, title: string) => {
    const surface = host.surfaceFor("pages_document");
    if (!surface) {
      const status = q<HTMLDialogElement>("[data-inbox-compose]")?.open && q("[data-inbox-compose-status]");
      const message = uiText.text("inbox.client.document-unavailable");
      if (status) status.textContent = message;
      else host.showToast(message, { tone: "error" });
      return;
    }
    q<HTMLDialogElement>("[data-inbox-compose]")?.close();
    // The frame rejects the whole opening if the optional label is too long. Only the tab needs a shorter name.
    const label = title ? tabTitle(title) ?? tabTitle(host.pluginTitle?.(surface)) : undefined;
    host.openItem(surface, id, label ?? uiText.text("inbox.client.research-draft"));
  };
  const updateMaterials = () => {
    const materials = q("[data-inbox-compose-materials]");
    if (!materials) return;
    const existing = new Map(all<HTMLInputElement>('input[name="entry_key"]', materials).map(input => [input.value, input]));
    const choices = new Map(all("[data-inbox-row][data-inbox-material]")
      .filter(row => isActiveInboxStatus(row.dataset.inboxStatus)).map(row => [keyOf(row), titleOf(row)]));
    // New choices must still be open. A draft keeps its whole selection until the person removes a material.
    for (const key of draft.entry_keys) {
      if (choices.has(key)) continue;
      const row = ctx.rowOf(key), status = row?.dataset.inboxStatus;
      const note = status === "done" || status === "dismissed" ? inboxStatusLabel(status, uiText.text) : uiText.text("inbox.ui.original-object-unavailable");
      choices.set(key, [titleOf(row), note].filter(Boolean).join(" · "));
    }
    for (const [key, labelText] of choices) {
      let input = existing.get(key);
      if (!input) {
        const label = document.createElement("label");
        input = document.createElement("input");
        label.className = "mw-check-row"; input.className = "mw-check";
        input.type = "checkbox"; input.name = "entry_key"; input.value = key;
        label.append(input, document.createElement("span")); materials.append(label);
      }
      input.checked = draft.entry_keys.includes(key); input.disabled = busy;
      input.nextElementSibling!.textContent = labelText;
      existing.delete(key);
    }
    for (const input of existing.values()) input.closest("label")?.remove();
  };
  const receipts = new Map<string, InboxPagesResult>();
  const renderDrafts = () => {
    const area = q("[data-inbox-drafts]")!;
    area.replaceChildren(...others.map(other => {
      const row = makeEl("div", "inbox-compose-result");
      const count = other.entry_keys.length;
      const label = count > 1 && !other.title ? uiText.text("inbox.client.resume-materials", { count })
        : uiText.text("inbox.client.resume-draft", { title: other.title || titleOf(ctx.rowOf(other.entry_keys[0] ?? "")) || uiText.text("inbox.client.research-draft") });
      const resume = makeEl("button", "mw-btn mw-btn--secondary", label);
      resume.type = "button"; resume.disabled = busy;
      resume.onclick = () => showComposer(other);
      row.append(resume);
      return row;
    }));
  };
  const rowActions = {
    openPage,
    resume: (result: InboxPagesResult) => showComposer({ entry_keys: result.entry_keys.slice().sort(), title: result.title, mode: result.mode, instructions: result.instructions, request_id: result.request_id }),
    openMaterial: (id: string) => { q<HTMLDialogElement>("[data-inbox-compose]")?.close(); host.openItem(INBOX_PLUGIN_ID, id, entryTabTitle(ctx.rowOf(id))); },
  };
  let resultReads = Promise.resolve();
  const results = (affected?: readonly string[], signal?: AbortSignal) => {
    const check = guard();
    const load = async () => {
      signal?.throwIfAborted(); check();
      const selected = ctx.page.state.selected;
      const composer = q<HTMLDialogElement>("[data-inbox-compose]")?.open;
      const section = selected && q('[data-inbox-entry-results="' + CSS.escape(selected) + '"]');
      if (!composer && (!section || affected && !affected.includes(selected))) return;
      const keys = composer ? affected : [selected];
      const query = new URLSearchParams();
      for (const key of keys ?? []) query.append("entry_key", key);
      const found = await collectPages<InboxPagesResult>(
        async cursor => {
          if (cursor !== null) query.set("cursor", cursor);
          const page = await api<Page<InboxPagesResult>>("/pages" + (query.size ? "?" + query : ""), "GET", undefined, signal);
          signal?.throwIfAborted(); check();
          return page;
        },
        { signal },
      );
      const matches = (result: InboxPagesResult) => !keys || result.entry_keys.some(key => keys.includes(key));
      for (const [id, result] of receipts) if (matches(result)) receipts.delete(id);
      for (const result of found) receipts.set(result.request_id, result);
      // After a lost reply, the confirmed request takes over from its local copy.
      const local = others.filter(other => !receipts.has(other.request_id));
      if (local.length !== others.length) { others = local; writeStoredJson(otherKey, others, "session"); renderDrafts(); }
      const ordered = [...receipts.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.request_id.localeCompare(b.request_id));
      const titles = new Map(rows().map(row => [keyOf(row), row.dataset.frameAssetTitle ?? ""]));
      const paint = (area: HTMLElement, shown: InboxPagesResult[]) => {
        const existing = new Map(all("[data-inbox-compose-request]", area).map(row => [row.dataset.inboxComposeRequest!, row]));
        let next: ChildNode | null = area.firstChild;
        for (const result of shown) {
          const kept = !matches(result) && existing.get(result.request_id);
          const row = kept || renderComposeResultRow(result, titles, busy, rowActions);
          if (kept) kept.querySelector("button")!.disabled = busy;
          if (row !== next) area.insertBefore(row, next);
          next = row.nextSibling;
        }
        while (next) { const old = next; next = old.nextSibling; old.remove(); }
      };
      const area = composer && q("[data-inbox-compose-results]");
      if (area) paint(area, ordered);
      if (section && (!keys || keys.includes(selected))) paint(section, ordered.filter(result => result.entry_keys.includes(selected)));
    };
    const pending = resultReads.then(load);
    resultReads = pending.catch(() => {});
    return pending;
  };
  const loadResults = (target: () => HTMLElement | null) => {
    const check = guard();
    void results().catch(failure => { try { check(); error(failure, target()); } catch { /* A newer owner owns the UI. */ } });
  };
  const showComposer = (next?: ComposeDraft) => {
    const dialog = q<HTMLDialogElement>("[data-inbox-compose]"), form = dialog && q<HTMLFormElement>("form", dialog);
    if (!dialog || !form) return;
    if (next) {
      // A preset starts with this item only. Keep edits and unacknowledged requests separate from Pages' own history.
      const index = others.indexOf(next);
      if (index >= 0) others.splice(index, 1);
      const edited = draft.title || draft.instructions || draft.entry_keys.length > 1 || (!draft.mode && draft.entry_keys.length);
      const pending = !receipts.has(draft.request_id) && draft.request_id !== next.request_id;
      if (draft.request_id ? pending : edited) others.unshift(draft);
      writeStoredJson(otherKey, others, "session");
      draft = next;
      if (busy) { busy = false; setDisabled(false, form); }
    }
    updateMaterials(); renderDrafts(); labelSubmit(form);
    const title = q<HTMLTextAreaElement>('[name="title"]', form), instructions = q<HTMLTextAreaElement>('[name="instructions"]', form);
    if (title) title.value = draft.title;
    if (instructions) instructions.value = draftRequirements(draft);
    saveDraft();
    if (!busy) { const status = q("[data-inbox-compose-status]", form); if (status) status.textContent = ""; }
    if (!dialog.open) dialog.showModal();
    else instructions?.focus({ preventScroll: true });
    q(".mw-form__body", form)?.scrollTo(0, 0);
    loadResults(() => q("[data-inbox-compose-status]", form));
  };
  return {
    remember, updateMaterials, results, loadResults,
    openPreset: (id: string | undefined, mode: string | undefined) => {
      if (id && (mode === "compose" || mode === "verify")) showComposer({ entry_keys: [id], mode, title: "", instructions: "", request_id: "" });
      else showComposer();
    },
    submit: (form: HTMLFormElement) => {
      if (busy) return;
      remember();
      const status = q("[data-inbox-compose-status]", form);
      if (!draft.entry_keys.length) { if (status) status.textContent = uiText.text("inbox.client.select-least-one-material"); return; }
      if (!draft.request_id) { draft = { ...draft, request_id: "pages-" + crypto.randomUUID() }; saveDraft(); }
      // Edits replace the draft. A late reply can update history but must never open over a different draft.
      const check = guard(), request = draft;
      busy = true; setDisabled(true, form);
      if (status) status.textContent = uiText.text("inbox.client.writing-materials-can-continue-editing-pages-when-ready");
      void (async () => {
        try {
          const result = await api<{ document: { id: string; title: string } }>("/pages", "POST", request);
          check();
          if (draft !== request) return;
          if (status) status.textContent = uiText.text("inbox.client.saved-pages-original-inbox-items-still-await-review");
          if (q<HTMLDialogElement>("[data-inbox-compose]")?.open) openPage(result.document.id, result.document.title);
        }
        catch (failure) { try { check(); if (draft === request) error(failure, status); } catch { return; } }
        finally {
          try {
            check();
            if (draft === request) { busy = false; setDisabled(false, form); }
            await results(request.entry_keys);
          }
          catch { /* Keep the saved request and the original message if recovery cannot be read. */ }
        }
      })();
    },
    resetBusy: () => {
      if (!busy) return;
      busy = false; setDisabled(false);
      const status = q("[data-inbox-compose-status]");
      if (status) status.textContent = uiText.text("inbox.client.draft-saved-can-keep-editing-retry");
    },
  };
}

function createStageController(ctx: ClientContext, compose: ReturnType<typeof createComposeController>) {
  const { host, root, page, routePrefix, q, all, rows, rowOf, draw, guard, api, error, change, visibleSignal } = ctx;
  const { state } = page;
  const expand = (open: boolean) => { root.dataset.expanded = String(open); const area = q("[data-inbox-stage-workspace]"); if (area) area.hidden = !open; };
  const detailOf = (key: string) => q('[data-inbox-detail="' + CSS.escape(key) + '"]');
  let origin: { element: HTMLElement; dispose(): void } | undefined;
  const releaseOrigin = () => { origin?.dispose(); origin = undefined; };
  const showOrigin = (id: string) => {
    const element = q('[data-inbox-detail="' + CSS.escape(id) + '"] [data-inbox-origin-slot]');
    if (origin?.element === element) return;
    releaseOrigin();
    const kind = element?.dataset.originKind, subject = element?.dataset.originId;
    if (!element || !kind || !subject || !host.scope.visible) return;
    const mount = host.view.surfaceSlot(element, { slot_id: INBOX_ORIGIN_SLOT, subjects: [{ kind, id: subject }] });
    origin = { element, dispose: mount.dispose };
    void mount.ready.catch(failure => { if (origin?.element === element) error(failure, element); });
  };
  /** The open entry's row is marked current (not selected: in this list, selected means picked). */
  const paintCurrent = () => { for (const row of rows()) row.classList.toggle("is-current", keyOf(row) === state.selected); };
  let stopFitting: (() => void) | undefined;
  host.scope.own(() => stopFitting?.());
  const collapse = (focusRow = false) => {
    stopFitting?.(); stopFitting = undefined;
    releaseOrigin(); if (state.selected) change();
    const was = state.selected;
    state.selected = ""; expand(false);
    all("[data-inbox-detail]").forEach(node => { node.hidden = true; });
    paintCurrent(); page.applyView();
    if (!focusRow) return;
    const row = was ? rowOf(was) : null;
    if (row && !row.hidden) row.focus({ preventScroll: true }); else focusFallback(page);
  };
  const showSelection = (id: string) => {
    all("[data-inbox-detail]").forEach(detail => { detail.hidden = detail.dataset.inboxDetail !== id; });
    expand(true); paintCurrent(); page.applyView(); showOrigin(id);
    const current = '[data-inbox-detail="' + CSS.escape(id) + '"]';
    const label = q(current + " [data-inbox-open-label]");
    const plugin = host.pluginTitle?.(FEED_PLUGIN_ID);
    if (label && plugin) label.textContent = uiText.text("inbox.ui.open-in-plugin", { plugin });
    stopFitting?.();
    const bar = q(current + " .inbox-bar");
    stopFitting = bar ? fitInboxToolbar(bar) : undefined;
  };
  const open = (id: string, focus = false) => {
    if (!id || !detailOf(id)) return false;
    const switching = id !== state.selected;
    if (switching) change();
    state.selected = id; showSelection(id);
    if (switching) {
      const scroll = q('[data-inbox-detail="' + CSS.escape(id) + '"] .inbox-scroll');
      if (scroll) scroll.scrollTop = 0;
    }
    if (focus) {
      q("h1", detailOf(id)!)?.focus({ preventScroll: true });
      host.recordSelected?.(id, entryTabTitle(rowOf(id)));
    }
    compose.loadResults(() => q('[data-inbox-entry-results="' + CSS.escape(id) + '"]'));
    return true;
  };
  /** 「上一条」「下一条」 in the reading page: the rows the list shows, in its order. */
  const step = (by: number) => {
    const shown = page.shownRows(), at = shown.findIndex(row => keyOf(row) === state.selected);
    const next = at < 0 ? undefined : shown[at + by];
    if (next) open(keyOf(next), true);
  };
  // Keep the names already on this page. A status receipt can redraw the same version if reading the list fails.
  const subjects = new Map<string, InboxStageSubject>();
  const remember = (data: InboxStageData, keys?: readonly string[]) => {
    if (keys) for (const key of keys) subjects.delete(key);
    else subjects.clear();
    for (const subject of data.subjects) subjects.set(subject.entry_key, subject);
  };
  remember(inboxStageData(host.view.initial));
  let stageReads = Promise.resolve();
  const refresh = (event?: Pick<RefreshEvent, "signal" | "target">, saved?: readonly InboxActionEntry[]) => {
    const signal = event ? AbortSignal.any([event.signal, visibleSignal()]) : visibleSignal();
    const load = async () => {
      signal.throwIfAborted();
      let keys = event?.target?.subjects?.length ? affectedEntryKeys(root, event.target.subjects) : undefined;
      if (keys && !keys.length) return;
      let data: InboxStageData, html: string | undefined, failed: unknown;
      try {
        if (keys) data = await host.invokeAction<InboxStageData>({ capability_id: "inbox.stage.read" }, { entry_keys: keys });
        else {
          const result = await host.view.readData({ signal });
          html = draw(result);
          data = inboxStageData(result);
        }
      } catch (failure) {
        signal.throwIfAborted();
        if (isAbortError(failure) || codeOf(failure) === "actions.cancelled") throw failure;
        const entries = saved?.filter(entry => {
          const row = rowOf(entry.entry_key);
          return row && Number(row.dataset.inboxRevision) === entry.revision && row.dataset.inboxStatus === entry.status && subjects.has(entry.entry_key);
        });
        if (!entries?.length) {
          const reason = molisWorkRequest.text(failure);
          if (reason && failure instanceof Error) failure.message = uiText.text("inbox.client.list-refresh-failed-input-kept") + " " + reason;
          throw failure;
        }
        failed = failure;
        keys = entries.map(entry => entry.entry_key);
        data = { entries, subjects: keys.map(key => subjects.get(key)!), judgments: [] };
      }
      signal.throwIfAborted(); host.scope.assertCurrent(signal);
      const list = q("[data-inbox-list]"), scroll = list?.scrollTop ?? 0;
      const selected = state.selected, detailSelector = '[data-inbox-detail="' + CSS.escape(selected) + '"]';
      const history = q(detailSelector + " [data-inbox-entry-results]"), mountedOrigin = origin?.element;
      const readingScroll = detailOf(selected)?.scrollTop ?? 0;
      const detailScroll = q(detailSelector + " .inbox-scroll")?.scrollTop ?? 0;
      // The keyboard stays where it was: on the same row (or its mark), or in the open page, when they are drawn again.
      const active = document.activeElement;
      const focusRow = active?.closest<HTMLElement>("[data-inbox-rows] [data-inbox-row]"), focusMark = Boolean(active?.matches("[data-inbox-done]"));
      const focusAt = focusRow ? page.shownRows().indexOf(focusRow) : -1;
      const focusDetail = Boolean(active?.closest("[data-inbox-detail]"));
      const menuChoice = focusedMenuChoice(active);
      if (keys) patchInboxEntries(root, routePrefix, keys, data);
      else replaceInboxStage(root, html!);
      remember(data, keys);
      const notice = q("[data-inbox-refresh-error]");
      if (!failed && notice) notice.hidden = true;
      // The open entry stays open through a refresh, whatever happened to it: its page is drawn again around the same original.
      if (selected && (!keys || keys.includes(selected))) {
        const reading = detailOf(selected);
        if (reading) {
          if (history) q(detailSelector + " [data-inbox-entry-results]")?.replaceWith(history);
          const nextOrigin = q(detailSelector + " [data-inbox-origin-slot]");
          if (mountedOrigin && nextOrigin && mountedOrigin.dataset.originKind === nextOrigin.dataset.originKind && mountedOrigin.dataset.originId === nextOrigin.dataset.originId) {
            const disclosure = nextOrigin.closest("details");
            if (disclosure) disclosure.open = mountedOrigin.closest("details")?.open ?? false;
            nextOrigin.replaceWith(mountedOrigin);
          }
          showSelection(selected);
          reading.scrollTop = readingScroll;
          const scroller = q(detailSelector + " .inbox-scroll");
          if (scroller) scroller.scrollTop = detailScroll;
        } else collapse();
      } else {
        paintCurrent(); page.applyView();
      }
      page.paintPicks();
      if (list) list.scrollTop = scroll;
      if (active && (!active.isConnected || active.closest("[hidden]"))) {
        const row = focusRow && rowOf(keyOf(focusRow));
        if (row && !row.hidden) (focusMark ? q("[data-inbox-done]", row) : row)?.focus({ preventScroll: true });
        else if (focusDetail && state.selected) {
          const detail = detailOf(state.selected)!;
          const choice = menuChoice && q(`${menuChoice}:enabled`, detail);
          const menu = choice && choice.closest<HTMLElement>("[popover]");
          if (menu && choice) {
            // The shared anchored menu focuses its first item during the capture phase of toggle.
            menu.addEventListener("toggle", () => {
              if (menu.matches(":popover-open") && menu.contains(document.activeElement)) choice.focus({ preventScroll: true });
            }, { once: true });
            menu.showPopover();
          } else q("h1", detail)?.focus({ preventScroll: true });
        } else if (focusRow || focusDetail) focusFallback(page, focusAt);
      }
      if (q<HTMLDialogElement>("[data-inbox-compose]")?.open) compose.updateMaterials();
      if (failed) throw failed;
      try { await compose.results(keys, signal); }
      catch (failure) {
        signal.throwIfAborted();
        error(failure, q<HTMLDialogElement>("[data-inbox-compose]")?.open ? q("[data-inbox-compose-status]") : q(detailSelector + " [data-inbox-action-status]"));
      }
    };
    const pending = stageReads.then(load);
    stageReads = pending.catch(() => {});
    return pending;
  };
  /** The next-step rule's suggestions for the first 20 entries still waiting, from the 「···」 menu or again for one entry. */
  const evaluate = async (button: HTMLButtonElement) => {
    const check = guard(), one = button.dataset.inboxEvaluate;
    const keys = one ? [one] : rows().filter(row => inView(row.dataset.inboxStatus, "open")).slice(0, 20).map(keyOf);
    try {
      await window.molisBusy!(button, async () => { await api("/judgment/evaluate", "POST", { entry_keys: keys }); check(); await page.refreshEntries(keys); });
      check();
      if (!one) host.showToast(uiText.text("inbox.client.suggestions-updated-review-each-item-choose-its-next"));
    } catch (failure) { try { check(); error(failure, one ? q("[data-inbox-action-status]", button.closest("[data-inbox-detail]") ?? root) : null); } catch { /* A new entry or hidden mount owns the UI. */ } }
    finally { if (host.scope.alive) page.applyView(); }
  };
  return { open, collapse, step, refresh, evaluate, releaseOrigin };
}

/** Inbox draws only its own surface. Every late result is fenced by its mount and current selection. */
export function inboxClient(host: InboxHost): void {
  const { root, scope } = host;
  const routePrefix = host.route("/").replace(/\/$/u, "");
  const draw = (data: typeof host.view.initial) => inboxStageBody(data, routePrefix, root.ownerDocument.documentElement.lang);
  Object.assign(root.dataset, { inboxWorkbench: "", inboxDirectory: "", inboxStageShell: "", expanded: "false", inboxShowing: "open" });
  root.innerHTML = draw(host.view.initial);
  const q: InboxPage["q"] = (selector, within = root) => within.querySelector(selector);
  const all = <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => [...within.querySelectorAll<T>(selector)];
  const rows = () => all("[data-inbox-rows] [data-inbox-row]");
  const rowOf = (key: string) => q('[data-inbox-rows] [data-inbox-row][data-inbox-entry-key="' + CSS.escape(key) + '"]');
  const listen = (type: string, listener: EventListener) => { root.addEventListener(type, listener); scope.own(() => root.removeEventListener(type, listener)); };
  let epoch = 0, reads = new AbortController(), visibleSignal = scope.signal;
  const change = () => { epoch++; reads.abort(); reads = new AbortController(); compose.resetBusy(); };
  const guard = () => { const current = epoch; return () => { scope.assertCurrent(); if (!scope.visible || current !== epoch || !root.isConnected) throw new DOMException("View changed", "AbortError"); }; };
  const api = async <T>(path: string, method: "GET" | "POST" = "GET", body?: unknown, signal?: AbortSignal): Promise<T> => {
    const check = guard();
    const result = await molisWorkRequest<T>(host.pluginRoute(path), { scope, signal: signal ? AbortSignal.any([reads.signal, signal]) : reads.signal, method, body });
    signal?.throwIfAborted(); check(); return result;
  };
  const error = (failure: unknown, node?: HTMLElement | null) => { if (!scope.visible || !scope.alive || isAbortError(failure) || codeOf(failure) === "actions.cancelled") return; if (node?.isConnected) { node.hidden = false; molisWorkRequest.show(node, failure); } else host.showToast(molisWorkRequest.text(failure), { tone: "error" }); };
  const state: InboxPage["state"] = { view: "open", query: "", picked: new Set(), selected: "" };
  let itemTab = false;
  const page: InboxPage = {
    host, root, state, q, all, rows, rowOf, shownRows: () => rows().filter(row => !row.hidden),
    get selectionEpoch() { return epoch; },
    write: async (key: string, status: AttentionStatus, revision?: number) => {
      const { entry } = await molisWorkRequest<{ entry: InboxActionEntry }>(host.pluginRoute("/entries/" + encodeURIComponent(key) + "/status"),
        { scope, method: "POST", body: { status, ...(revision && revision > 0 ? { seen_revision: revision } : {}) } });
      return entry;
    },
    refreshEntries: (keys, saved) => stage.refresh({ signal: visibleSignal, target: { subjects: keys.map(id => ({ kind: "inbox_entry", id })) } }, saved),
    open: (key, focus) => { stage.open(key, focus); },
    collapse: focusRow => {
      // A directory entry owns an item tab. Let the workbench activate its list and persist that choice.
      if (itemTab && scope.visible) host.openPlugin(INBOX_PLUGIN_ID);
      else stage.collapse(focusRow);
    },
    applyView: () => {}, setView: () => {}, paintPicks: () => {}, toggleRow: async () => {}, handleDetail: async () => {}, batch: async () => {},
  };
  const ctx: ClientContext = { host, root, page, routePrefix, q, all, rows, rowOf, draw, guard, api, error, change, visibleSignal: () => visibleSignal };
  const compose = createComposeController(ctx);
  const stage = createStageController(ctx, compose);
  installViews(page); installSelect(page); installHandle(page); page.applyView(); page.paintPicks();
  // A background read can fail after the write's own refresh. Keep the workbench toast available for undo.
  const off = host.onRefresh?.(({ signal, target }) => stage.refresh({ signal, target }).catch(failure => {
    if (!signal.aborted) error(failure, q("[data-inbox-detail]:not([hidden]) [data-inbox-action-status]") ?? q("[data-inbox-refresh-error]"));
  }));
  if (off) scope.own(off);
  listen("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; directory?: DirectoryPageQuery }>).detail;
    if (typeof detail?.itemId === "string") {
      event.preventDefault();
      itemTab = true;
      if (!stage.open(detail.itemId)) root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: detail.itemId } }));
    } else if (detail?.itemId === null) {
      stage.collapse(itemTab);
      itemTab = false;
      if (detail.directory) {
        const { search = "", filters } = detail.directory;
        const view = filters?.find(choice => choice.id === "status")?.value;
        const field = q<HTMLInputElement>("[data-inbox-search]");
        if (field) field.value = search;
        state.query = search.trim();
        page.setView(INBOX_VIEWS.find(value => value === view) ?? "open");
        q("[data-inbox-list]")?.scrollTo(0, 0);
      }
    }
  });
  listen("input", event => { if (event.target instanceof Element && event.target.closest("[data-inbox-compose]")) compose.remember(event.target.matches('textarea[name="instructions"]')); });
  listen("cancel", () => compose.remember());
  // Esc in the reading page goes back to the list, with the keyboard on the row that was open; a layer over it closes first.
  listen("keydown", raw => {
    const event = raw as KeyboardEvent;
    if (event.defaultPrevented || composing(event) || !state.selected || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("[data-inbox-stage-workspace]") || target.closest("input, textarea, select, [contenteditable=true], dialog, :popover-open")) return;
    if (event.key === "Escape") { event.preventDefault(); page.collapse(true); }
    else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && target.closest("h1, .inbox-bar")) {
      event.preventDefault(); stage.step(event.key === "ArrowUp" ? -1 : 1);
    }
  });
  listen("click", event => {
    const target = event.target instanceof Element ? event.target : null; if (!target || target.closest("[data-inbox-rows], [data-inbox-batch]")) return;
    void (async () => {
      if (target.closest("[data-inbox-functions]")) { const link = document.createElement("a"); link.setAttribute("href", "/settings/judgment-rules?project=" + encodeURIComponent(document.body.dataset.projectId || "")); root.append(link); link.click(); link.remove(); return; }
      if (target.closest("[data-inbox-collapse]")) { page.collapse(true); return; }
      const stepper = target.closest<HTMLButtonElement>("[data-inbox-step]"); if (stepper) { stage.step(Number(stepper.dataset.inboxStep)); return; }
      const view = target.closest<HTMLElement>("[data-inbox-view], [data-inbox-empty-go]");
      if (view) { page.setView((view.dataset.inboxView ?? view.dataset.inboxGoView) as InboxView); if (view.matches("[data-inbox-empty-go]")) focusFallback(page); return; }
      const source = target.closest<HTMLElement>("[data-feed-task-config-open]"); if (source?.dataset.feedTaskConfigOpen) { host.openPlugin(FEED_PLUGIN_ID, source.dataset.feedTaskConfigOpen, "settings"); return; }
      const original = target.closest<HTMLElement>("[data-inbox-open-original]");
      if (original?.dataset.inboxOpenOriginal && original.dataset.originalId) { host.openItem(original.dataset.inboxOpenOriginal, original.dataset.originalId); return; }
      const feed = target.closest<HTMLElement>("[data-inbox-open-feed], [data-inbox-original-choice]")?.dataset;
      const item = feed?.inboxOpenFeed ?? feed?.inboxOriginalChoice;
      if (item) {
        const title = tabTitle(titleOf(rowOf(state.selected))) ?? tabTitle(host.pluginTitle?.(FEED_PLUGIN_ID)) ?? uiText.text("inbox.ui.view-original-message");
        host.openItem(FEED_PLUGIN_ID, item, title); return;
      }
      const trigger = target.closest<HTMLElement>("[data-inbox-compose-open]"); if (trigger) { compose.openPreset(trigger.dataset.inboxComposeOpen, trigger.dataset.inboxComposeMode); return; }
      if (target.closest("[data-inbox-compose-close]")) { compose.remember(); q<HTMLDialogElement>("[data-inbox-compose]")?.close(); return; }
      const evaluator = target.closest<HTMLButtonElement>("[data-inbox-evaluate]"); if (evaluator) { if (!evaluator.disabled) await stage.evaluate(evaluator); return; }
      const action = target.closest<HTMLButtonElement>("[data-inbox-action]"); if (action && !action.disabled) await page.handleDetail(action);
    })().catch(failure => error(failure));
  });
  listen("submit", event => {
    const form = event.target instanceof HTMLFormElement ? event.target : null; if (!form?.closest("[data-inbox-compose]")) return;
    event.preventDefault(); compose.submit(form);
  });
  scope.whenVisible(signal => {
    visibleSignal = signal; compose.resetBusy();
    return () => { change(); stage.releaseOrigin(); q<HTMLDialogElement>("[data-inbox-compose]")?.close(); };
  });
  scope.own(() => { reads.abort(); stage.releaseOrigin(); });
}
