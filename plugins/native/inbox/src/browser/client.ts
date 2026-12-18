import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { InboxPagesResult, InboxStageData } from "../actions.js";
import { FEED_PLUGIN_ID, INBOX_PLUGIN_ID, INBOX_ORIGIN_SLOT } from "../identity.js";
import { inboxStageBody } from "./workbench.js";
import { affectedEntryKeys, patchInboxEntries, replaceInboxStage } from "./refresh.js";

const uiText = globalThis.t;

export type InboxHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "scope" | "pluginRoute" | "route" | "view" | "openItem" | "openPlugin" | "surfaceFor" | "showToast" | "invokeAction" | "onRefresh">;
interface ComposeDraft {
  entry_keys: string[];
  title: string;
  instructions: string;
  mode?: InboxPagesResult["mode"];
  request_id: string;
}

function draftRequirements(draft: ComposeDraft): string {
  switch (draft.mode) {
    case "verify": return uiText.text("inbox.client.list-open-questions-available-evidence-missing-evidence-practica");
    case "compose": return uiText.text("inbox.client.write-concise-synthesis-selected-materials-separate-facts-author");
    case "synthesize": return uiText.text("inbox.client.combine-documents");
    default: return draft.instructions;
  }
}

/** Inbox draws only its own surface. Every late result is fenced by its mount and current selection. */
export function inboxClient(host: InboxHost): void {
  const { root, scope } = host;
  const routePrefix = host.route("/").replace(/\/$/u, "");
  const draw = (page: typeof host.view.initial) => inboxStageBody(page, routePrefix, root.ownerDocument.documentElement.lang);
  Object.assign(root.dataset, { inboxWorkbench: "", inboxDirectory: "", inboxStageShell: "", expanded: "false", inboxCurrentFilter: "active" });
  root.innerHTML = draw(host.view.initial);
  const q = <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => within.querySelector<T>(selector);
  const all = <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => [...within.querySelectorAll<T>(selector)];
  const listen = (type: string, listener: EventListener) => { root.addEventListener(type, listener); scope.own(() => root.removeEventListener(type, listener)); };
  let epoch = 0, reads = new AbortController(), visibleSignal = scope.signal, selected = "", composeBusy = false;
  const change = () => { epoch++; reads.abort(); reads = new AbortController(); };
  const guard = () => { const current = epoch; return () => { scope.assertCurrent(); if (!scope.visible || current !== epoch || !root.isConnected) throw new DOMException("View changed", "AbortError"); }; };
  const api = async <T>(path: string, method: "GET" | "POST" = "GET", body?: unknown, signal?: AbortSignal): Promise<T> => {
    const check = guard();
    const result = await molisWorkRequest<T>(host.pluginRoute(path), { scope, signal: signal ? AbortSignal.any([reads.signal, signal]) : reads.signal, method, body });
    signal?.throwIfAborted(); check(); return result;
  };
  const error = (error: unknown, node?: HTMLElement | null) => { if (!scope.visible || !scope.alive || isAbort(error)) return; if (node?.isConnected) { node.hidden = false; molisWorkRequest.show(node, error); } else host.showToast(molisWorkRequest.text(error), true); };
  const storageKey = "molis-inbox-compose:" + host.route("/");
  let draft: ComposeDraft = { entry_keys: [], title: "", instructions: "", request_id: "" };
  try { draft = { ...draft, ...JSON.parse(sessionStorage.getItem(storageKey) || "{}") }; } catch { /* No saved compose draft. */ }
  const saveDraft = () => sessionStorage.setItem(storageKey, JSON.stringify(draft));
  const remember = (editedRequirements = false) => {
    const form = q<HTMLFormElement>("[data-inbox-compose] form");
    if (!form) return;
    // Once the person has typed, even an exact copy of the displayed suggestion is theirs.
    const mode = editedRequirements ? undefined : draft.mode;
    const instructions = mode ? "" : q<HTMLTextAreaElement>('[name="instructions"]', form)?.value ?? "";
    const title = q<HTMLInputElement>('[name="title"]', form)?.value ?? "";
    const entry_keys = all<HTMLInputElement>('input[name="entry_key"]:checked', form).map(input => input.value).sort();
    if (draft.mode !== mode || draft.instructions !== instructions || draft.title !== title ||
        draft.entry_keys.length !== entry_keys.length || entry_keys.some((key, index) => draft.entry_keys[index] !== key)) {
      draft = { mode, instructions, title, entry_keys, request_id: "" };
    }
    saveDraft();
  };
  const expand = (open: boolean) => { root.dataset.expanded = String(open); const area = q("[data-inbox-stage-workspace]"); if (area) area.hidden = !open; };
  let origin: { element: HTMLElement; dispose(): void } | undefined;
  const releaseOrigin = () => { origin?.dispose(); origin = undefined; };
  const showOrigin = (id: string) => {
    const element = q('[data-inbox-detail="' + CSS.escape(id) + '"] [data-inbox-origin-slot]');
    if (origin?.element === element) return;
    releaseOrigin();
    const kind = element?.dataset.originKind, subject = element?.dataset.originId;
    if (!element || !kind || !subject || !scope.visible) return;
    const mount = host.view.surfaceSlot(element, { slot_id: INBOX_ORIGIN_SLOT, subjects: [{ kind, id: subject }] });
    origin = { element, dispose: mount.dispose };
    void mount.ready.catch(() => { /* The existing source control remains available independently. */ });
  };
  const collapse = () => { releaseOrigin(); if (selected) change(); selected = ""; expand(false); all("[data-inbox-row]").forEach(row => { row.classList.remove("is-selected"); row.setAttribute("aria-selected", "false"); }); all("[data-inbox-detail],[data-inbox-detail-empty]").forEach(node => node.hidden = true); };
  const openPage = (id: string, title: string) => { q<HTMLDialogElement>("[data-inbox-compose]")?.close(); const surface = host.surfaceFor("pages_document"); if (surface) host.openItem(surface, id, title || uiText.text("inbox.client.research-draft")); };
  const resultRow = (result: InboxPagesResult, titles: ReadonlyMap<string, string>) => {
    const row = document.createElement("div"), text = document.createElement("span"), button = document.createElement("button"); row.className = "inbox-compose-result"; row.dataset.inboxComposeRequest = result.request_id;
    const action = result.mode === "verify" ? uiText.text("inbox.ui.verify-first")
      : result.mode === "compose" ? uiText.text("inbox.ui.create-document")
      : result.mode === "synthesize" ? uiText.text("inbox.ui.write-materials-pages") : uiText.text("inbox.client.custom-instructions");
    const label = result.document_id ? result.title || uiText.text("inbox.client.research-draft") : [result.title, action].filter(Boolean).join(" · ");
    const state = uiText.text(result.document_id ? "inbox.client.generated" : result.status === "failed" ? "inbox.client.generation-failed-retry-available" : "inbox.client.working");
    text.textContent = [label, state, result.error].filter(Boolean).join(" · ");
    button.type = "button"; button.className = "mw-btn mw-btn--secondary"; button.textContent = uiText.text(result.document_id ? "inbox.client.open-pages" : "inbox.client.resume"); button.disabled = composeBusy;
    button.onclick = () => { if (result.document_id) openPage(result.document_id, result.title); else if (!composeBusy) { draft = { entry_keys: result.entry_keys.slice().sort(), title: result.title, mode: result.mode, instructions: result.instructions, request_id: result.request_id }; showComposer(); } }; row.append(text);
    // The platform's one sentence for an answer cut short at the model's output limit (104-1b).
    if (result.truncated) { const note = document.createElement("p"); note.className = "inbox-compose-note"; note.textContent = uiText.text("common.model.answer-truncated"); row.append(note); }
    row.append(button);
    for (const id of result.entry_keys) {
      const title = titles.get(id); if (title === undefined) continue;
      const back = document.createElement("button"); back.type = "button"; back.className = "mw-btn mw-btn--ghost";
      back.textContent = uiText.text("inbox.client.return-material", { title });
      back.onclick = () => { q<HTMLDialogElement>("[data-inbox-compose]")?.close(); host.openItem(INBOX_PLUGIN_ID, id); }; row.append(back);
    }
    return row;
  };
  const receipts = new Map<string, InboxPagesResult>();
  let resultReads = Promise.resolve();
  const results = (affected?: readonly string[], signal?: AbortSignal) => {
    const check = guard();
    const load = async () => {
      signal?.throwIfAborted(); check();
      const composer = q<HTMLDialogElement>("[data-inbox-compose]")?.open;
      const section = selected && q('[data-inbox-entry-results="' + CSS.escape(selected) + '"]');
      if (!composer && (!section || affected && !affected.includes(selected))) return;
      const keys = composer ? affected : [selected];
      const query = new URLSearchParams();
      for (const key of keys ?? []) query.append("entry_key", key);
      const rows: InboxPagesResult[] = [];
      let cursor: string | null = null;
      do {
        if (cursor !== null) query.set("cursor", cursor);
        const page: Page<InboxPagesResult> = await api("/pages" + (query.size ? "?" + query : ""), "GET", undefined, signal);
        signal?.throwIfAborted(); check();
        for (const row of page.items) rows.push(row);
        cursor = page.next_cursor;
      } while (cursor !== null);
      const matches = (result: InboxPagesResult) => !keys || result.entry_keys.some(key => keys.includes(key));
      for (const [id, result] of receipts) if (matches(result)) receipts.delete(id);
      for (const result of rows) receipts.set(result.request_id, result);
      const ordered = [...receipts.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.request_id.localeCompare(b.request_id));
      const titles = new Map(all("[data-inbox-row]").map(row => [row.dataset.inboxEntryKey!, row.querySelector("strong")?.textContent ?? ""]));
      const draw = (area: HTMLElement, shown: InboxPagesResult[]) => {
        const existing = new Map(all("[data-inbox-compose-request]", area).map(row => [row.dataset.inboxComposeRequest!, row]));
        let next: ChildNode | null = area.firstChild;
        for (const result of shown) {
          const kept = !matches(result) && existing.get(result.request_id);
          const row = kept || resultRow(result, titles);
          if (kept) kept.querySelector("button")!.disabled = composeBusy;
          if (row !== next) area.insertBefore(row, next);
          next = row.nextSibling;
        }
        while (next) { const old = next; next = old.nextSibling; old.remove(); }
      };
      const area = composer && q("[data-inbox-compose-results]");
      if (area) draw(area, ordered);
      if (section && (!keys || keys.includes(selected))) draw(section, ordered.filter(result => result.entry_keys.includes(selected)));
    };
    const pending = resultReads.then(load);
    resultReads = pending.catch(() => {});
    return pending;
  };
  const showSelection = (id: string) => {
    all("[data-inbox-row]").forEach(row => { const active = row.dataset.inboxEntryKey === id; row.classList.toggle("is-selected", active); row.setAttribute("aria-selected", String(active)); });
    all("[data-inbox-detail]").forEach(detail => detail.hidden = detail.dataset.inboxDetail !== id); const empty = q("[data-inbox-detail-empty]"); if (empty) empty.hidden = true; expand(true);
    showOrigin(id);
  };
  const select = (id: string) => {
    if (id !== selected) change(); selected = id; showSelection(id);
    const check = guard(); void results().catch(failure => { try { check(); error(failure, q('[data-inbox-entry-results="' + CSS.escape(id) + '"]')); } catch { /* A newer entry owns the reader. */ } });
  };
  let stageReads = Promise.resolve();
  const refresh = (event?: Pick<RefreshEvent, "signal" | "target">) => {
    const signal = event ? AbortSignal.any([event.signal, visibleSignal]) : visibleSignal;
    const load = async () => {
      signal.throwIfAborted();
      const keys = event?.target?.subjects?.length ? affectedEntryKeys(root, event.target.subjects) : undefined;
      if (keys && !keys.length) return;
      let apply: () => void;
      try {
        if (keys) {
          const data = await host.invokeAction<InboxStageData>({ capability_id: "inbox.stage.read" }, { entry_keys: keys });
          apply = () => patchInboxEntries(root, routePrefix, keys, data);
        } else {
          const html = draw(await host.view.readData({ signal }));
          apply = () => replaceInboxStage(root, html);
        }
      } catch (failure) {
        signal.throwIfAborted();
        const reason = molisWorkRequest.text(failure);
        if (reason && failure instanceof Error) failure.message = uiText.text("inbox.client.list-refresh-failed-input-kept") + " " + reason;
        throw failure;
      }
      signal.throwIfAborted(); scope.assertCurrent(signal);
      const list = q("[data-inbox-list]"), scroll = list?.scrollTop ?? 0;
      const detailSelector = '[data-inbox-detail="' + CSS.escape(selected) + '"]';
      const history = q(detailSelector + " [data-inbox-entry-results]");
      const mountedOrigin = origin?.element;
      const detailScroll = q(detailSelector)?.scrollTop ?? 0, bodyScroll = q(detailSelector + " .mw-reference-body")?.scrollTop ?? 0;
      const groupOfSelection = () => selected && q('[data-inbox-row][data-inbox-entry-key="' + CSS.escape(selected) + '"]')?.closest<HTMLElement>("[data-inbox-stage-group]")?.dataset.inboxStageGroup;
      const group = groupOfSelection();
      apply();
      if (selected && (!keys || keys.includes(selected))) {
        if (group && groupOfSelection() === group) {
          if (history) q(detailSelector + " [data-inbox-entry-results]")?.replaceWith(history);
          const nextOrigin = q(detailSelector + " [data-inbox-origin-slot]");
          if (mountedOrigin && nextOrigin && mountedOrigin.dataset.originKind === nextOrigin.dataset.originKind && mountedOrigin.dataset.originId === nextOrigin.dataset.originId) {
            nextOrigin.replaceWith(mountedOrigin);
          }
          showSelection(selected);
          const detail = q(detailSelector), body = q(detailSelector + " .mw-reference-body");
          if (detail) detail.scrollTop = detailScroll;
          if (body) body.scrollTop = bodyScroll;
        } else collapse();
      }
      if (list) list.scrollTop = scroll;
      if (q<HTMLDialogElement>("[data-inbox-compose]")?.open) updateMaterials();
      try { await results(keys, signal); }
      catch (failure) {
        signal.throwIfAborted();
        error(failure, q<HTMLDialogElement>("[data-inbox-compose]")?.open ? q("[data-inbox-compose-status]") : q(detailSelector + " [data-inbox-action-status]"));
      }
    };
    const pending = stageReads.then(load);
    stageReads = pending.catch(() => {});
    return pending;
  };
  const updateMaterials = () => {
    const materials = q("[data-inbox-compose-materials]");
    if (!materials) return;
    const existing = new Map(all<HTMLInputElement>('input[name="entry_key"]', materials).map(input => [input.value, input]));
    for (const row of all('[data-inbox-row][data-inbox-material]')) {
      const key = row.dataset.inboxEntryKey!;
      let input = existing.get(key);
      if (!input) {
        const label = document.createElement("label");
        input = document.createElement("input");
        label.className = "mw-check-row"; input.className = "mw-check";
        input.type = "checkbox"; input.name = "entry_key"; input.value = key;
        label.append(input, document.createElement("span")); materials.append(label);
      }
      input.checked = draft.entry_keys.includes(key); input.disabled = composeBusy;
      input.nextElementSibling!.textContent = row.querySelector("strong")?.textContent || key;
      existing.delete(key);
    }
    for (const [key, input] of existing) if (!draft.entry_keys.includes(key)) input.closest("label")?.remove();
  };
  const showComposer = (entryKey?: string) => {
    const dialog = q<HTMLDialogElement>("[data-inbox-compose]"), form = dialog && q<HTMLFormElement>("form", dialog);
    if (!dialog || !form) return;
    if (entryKey && !composeBusy && !draft.entry_keys.includes(entryKey)) { draft.entry_keys.push(entryKey); draft.entry_keys.sort(); draft.request_id = ""; }
    updateMaterials();
    const title = q<HTMLInputElement>('[name="title"]', form), instructions = q<HTMLTextAreaElement>('[name="instructions"]', form); if (title) title.value = draft.title; if (instructions) instructions.value = draftRequirements(draft);
    saveDraft();
    if (!composeBusy) {
      const status = q("[data-inbox-compose-status]", form);
      if (status) status.textContent = "";
    }
    if (!dialog.open) {
      dialog.showModal();
      q(".mw-form__body", form)?.scrollTo(0, 0);
    }
    const check = guard(); void results().catch(failure => { try { check(); error(failure, q("[data-inbox-compose-status]", form)); } catch { /* The composer is no longer current. */ } });
  };
  const off = host.onRefresh?.(({ signal, target }) => refresh({ signal, target }).catch(failure => { if (!signal.aborted) error(failure); }));
  if (off) scope.own(off);
  listen("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null }>).detail;
    if (typeof detail?.itemId === "string") {
      event.preventDefault();
      if (detail.itemId && q('[data-inbox-detail="' + CSS.escape(detail.itemId) + '"]')) select(detail.itemId);
      else root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: detail.itemId } }));
    } else if (detail?.itemId === null) collapse();
  });
  listen("input", event => {
    if (event.target instanceof Element && event.target.closest("[data-inbox-compose]")) {
      remember(event.target.matches('textarea[name="instructions"]'));
    }
  });
  listen("cancel", () => remember());
  listen("click", event => {
    const target = event.target instanceof Element ? event.target : null; if (!target) return;
    void (async () => {
      const settings = target.closest("[data-inbox-functions]"); if (settings) { const link = document.createElement("a"); link.setAttribute("href", "/settings/judgment-rules?project=" + encodeURIComponent(document.body.dataset.projectId || "")); root.append(link); link.click(); link.remove(); return; }
      if (target.closest("[data-inbox-collapse]")) { collapse(); return; }
      const source = target.closest<HTMLElement>("[data-feed-task-config-open]"); if (source?.dataset.feedTaskConfigOpen) { host.openPlugin(FEED_PLUGIN_ID, source.dataset.feedTaskConfigOpen, "settings"); return; }
      const original = target.closest<HTMLElement>("[data-inbox-open-original]");
      if (original?.dataset.inboxOpenOriginal && original.dataset.originalId) { host.openItem(original.dataset.inboxOpenOriginal, original.dataset.originalId); return; }
      const feed = target.closest<HTMLElement>("[data-inbox-open-feed]"); if (feed?.dataset.inboxOpenFeed) { host.openItem(FEED_PLUGIN_ID, feed.dataset.inboxOpenFeed); return; }
      const compose = target.closest<HTMLElement>("[data-inbox-compose-open]");
      if (compose) {
        const id = compose.dataset.inboxComposeOpen, mode = compose.dataset.inboxComposeMode;
        const fresh = !draft.entry_keys.length && !draft.title && !draft.instructions;
        const otherPreset = draft.mode && draft.mode !== mode && draft.entry_keys.length === 1 && draft.entry_keys[0] === id;
        if ((mode === "compose" || mode === "verify") && id && !composeBusy && (fresh || otherPreset)) {
          draft = { ...draft, entry_keys: [id], request_id: "", mode, instructions: "" };
        }
        showComposer(id);
        return;
      }
      if (target.closest("[data-inbox-compose-close]")) { remember(); q<HTMLDialogElement>("[data-inbox-compose]")?.close(); return; }
      const action = target.closest<HTMLButtonElement>("[data-inbox-action],[data-inbox-evaluate]");
      if (action) {
        if (action.disabled) return;
        const check = guard(), evaluate = action.hasAttribute("data-inbox-evaluate");
        const status = evaluate ? q("[data-inbox-evaluate-status]") : q("[data-inbox-action-status]", action.closest("[data-inbox-detail]") || root);
        action.disabled = true; action.setAttribute("aria-busy", "true");
        try {
          let keys: string[];
          if (evaluate) {
            keys = action.dataset.inboxEvaluate ? [action.dataset.inboxEvaluate] : all('[data-inbox-row][data-inbox-status="open"],[data-inbox-row][data-inbox-status="in_progress"]').slice(0, 20).map(row => row.dataset.inboxEntryKey!);
            await api("/judgment/evaluate", "POST", { entry_keys: keys });
          } else {
            keys = [action.dataset.inboxEntryKey!];
            const revision = Number(action.dataset.inboxRevision);
            await api("/entries/" + encodeURIComponent(keys[0]!) + "/status", "POST", { status: action.dataset.inboxAction, ...(revision > 0 && { seen_revision: revision }) });
          }
          check();
          // The host omits the originating page from broadcast delivery. Update the rows this click addressed.
          await refresh({ signal: visibleSignal, target: { subjects: keys.map(id => ({ kind: "inbox_entry", id })) } });
          if (evaluate) {
            check();
            const notice = q("[data-inbox-evaluate-status]");
            if (notice) { notice.textContent = uiText.text("inbox.client.suggestions-updated-review-each-item-choose-its-next"); notice.closest("details")?.setAttribute("open", ""); }
          }
        } catch (failure) { try { check(); error(failure, status); } catch { /* A new entry or hidden mount owns the UI. */ } }
        finally {
          if (scope.alive && scope.visible && action.isConnected) {
            action.removeAttribute("aria-busy");
            action.disabled = action.hasAttribute("data-rule-available") && (action.dataset.ruleAvailable !== "true" || !q('[data-inbox-stage-group="active"] [data-inbox-row]'));
          }
        }
        return;
      }
      const row = target.closest<HTMLElement>("[data-inbox-row]"); if (row) select(row.dataset.inboxEntryKey!);
    })().catch(failure => error(failure));
  });
  listen("submit", event => {
    const form = event.target instanceof HTMLFormElement ? event.target : null; if (!form?.closest("[data-inbox-compose]")) return;
    event.preventDefault(); if (composeBusy) return; remember(); const status = q("[data-inbox-compose-status]", form); if (!draft.entry_keys.length) { if (status) status.textContent = uiText.text("inbox.client.select-least-one-material"); return; }
    draft.request_id ||= "pages-" + crypto.randomUUID(); saveDraft(); const check = guard(), request = { ...draft, entry_keys: [...draft.entry_keys] }; composeBusy = true;
    const controls = all<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input,textarea,button[type=submit]", form); controls.forEach(control => control.disabled = true);
    if (status) status.textContent = uiText.text("inbox.client.writing-materials-can-continue-editing-pages-when-ready");
    void (async () => {
      try { const result = await api<{ document: { id: string; title: string } }>("/pages", "POST", request); check(); if (status) status.textContent = uiText.text("inbox.client.saved-pages-original-inbox-items-still-await-review"); if (q<HTMLDialogElement>("[data-inbox-compose]")?.open) openPage(result.document.id, result.document.title); }
      catch (failure) {
        try { check(); error(failure, status); } catch { return; }
      } finally {
        try {
          check(); composeBusy = false;
          all<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input,textarea,button[type=submit]", form).forEach(control => control.disabled = false);
          await results(request.entry_keys);
        } catch { /* Keep the saved request and the original message if recovery cannot be read. */ }
      }
    })();
  });
  scope.whenVisible(signal => {
    visibleSignal = signal;
    if (composeBusy) {
      composeBusy = false;
      all<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("[data-inbox-compose] input,[data-inbox-compose] textarea,[data-inbox-compose] button[type=submit]").forEach(control => control.disabled = false);
      const status = q("[data-inbox-compose-status]");
      if (status) status.textContent = uiText.text("inbox.client.draft-saved-can-keep-editing-retry");
    }
    return () => { change(); releaseOrigin(); q<HTMLDialogElement>("[data-inbox-compose]")?.close(); };
  });
  scope.own(() => { reads.abort(); releaseOrigin(); });
}
