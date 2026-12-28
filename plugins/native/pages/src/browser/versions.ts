import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PagesFixedVersion, PagesVersionChoice, PagesVersionDiffResult } from "../operations.js";
import { required, statusOf, withCursor } from "./dom.js";
import type { PagesRecord } from "./dom.js";
import { placed, publishPage } from "./document.js";
import { pageTail } from "./page.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

export function renderVersionDiffDialog(): string {
  return `<dialog class="mw-dialog mw-dialog--form pages-version-diff" data-pages-version-diff aria-labelledby="pages-version-diff-title">
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2 id="pages-version-diff-title">${uiText("pages.version.compare")}</h2></header>
        <div class="mw-form__body">
          <div class="pages-version-pickers">
            <label>${uiText("pages.version.before")} <select class="mw-select" data-pages-version-before></select></label>
            <label>${uiText("pages.version.after")} <select class="mw-select" data-pages-version-after></select></label>
          </div>
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-version-more hidden>${uiText("pages.version.more")}</button>
          <p data-pages-version-status role="status"></p>
          <div data-pages-version-result></div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="submit">${uiText("pages.version.close")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-version-word disabled>${uiText("pages.export.word")}</button>
        </footer>
      </form>
    </dialog>`;
}

export function renderWordDialog(): string {
  return `<dialog class="mw-dialog mw-dialog--form pages-word" data-pages-word-dialog aria-labelledby="pages-word-title">
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><div><h2 id="pages-word-title">${uiText("pages.export.word")}</h2><p>${uiText("pages.word.lead")}</p></div></header>
        <div class="mw-form__body">
          <div class="pages-version-pickers" data-pages-word-picker>
            <label>${uiText("pages.word.version")} <select class="mw-select" data-pages-word-version></select></label>
            <button class="mw-btn mw-btn--ghost" type="button" data-pages-version-more hidden>${uiText("pages.version.more")}</button>
          </div>
          <p data-pages-word-status role="status"></p>
          <div class="pages-word-preview" data-pages-word-preview tabindex="0" role="region" aria-label="${uiText("pages.word.preview")}" hidden></div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="submit">${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-word-export disabled>${uiText("pages.word.export")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-word-pin hidden>${uiText("pages.version.save")}</button>
        </footer>
      </form>
    </dialog>`;
}

// ── Choosing among the fixed versions ──

interface VersionChooser {
  readonly page: PagesPage;
  readonly sel: PagesRecord;
  readonly dialog: HTMLDialogElement;
  readonly selects: readonly HTMLSelectElement[];
  readonly more: HTMLButtonElement;
  readonly status: HTMLElement;
  /** What each select starts on, from the versions read first (newest first). */
  initial(values: readonly PagesVersionChoice[]): readonly (string | undefined)[];
  /** The choice changed, or the list under it was read again. */
  changed(signal?: AbortSignal): Promise<void>;
  closed(): void;
}

/**
 * Fills the selects with the document's fixed versions, a page at a time, and keeps them current while the dialog is open. A choice is kept
 * by identity: a version that is gone leaves its select empty rather than standing for another one. Answers a way to read the list again.
 */
function chooseVersions({ page, sel, dialog, selects, more, status, initial, changed, closed }: VersionChooser): () => Promise<void> {
  const projectId = page.host.projectId(), epoch = page.editorEpoch, [first] = selects;
  // The close event may still be queued when the dialog reopens.
  const sessions = page.versionDialogs;
  sessions.get(dialog)?.();
  const active = () => dialog.open && sessions.get(dialog) === end && page.editorEpoch === epoch
    && !page.lifetime?.signal?.aborted && page.host.projectId() === projectId;
  for (const select of selects) select.replaceChildren();
  more.hidden = true;
  let cursor: string | null = null, loading = 0;
  let traversed = new Set<string>();
  const versions = async (append: boolean, signal?: AbortSignal) => {
    if (!active() || signal?.aborted) return;
    const seq = ++loading;
    const current = () => active() && seq === loading && !signal?.aborted;
    let next = append ? cursor : null;
    const values: PagesVersionChoice[] = [];
    const seen = new Set(append ? [...first!.options].map(option => option.value) : []);
    const visited = new Set(append ? traversed : []);
    more.disabled = true;
    try {
      const starting = !first!.options.length;
      let wanted: string[];
      // Restore the visible window and every selection by identity, even across a page boundary.
      do {
        const rows: Page<PagesVersionChoice> = await page.api("GET", withCursor(pageTail(sel.id, "/versions"), next), undefined, signal);
        if (!current()) return;
        for (const row of rows.items) {
          if (!seen.has(row.version_uuid)) values.push(row);
          seen.add(row.version_uuid);
        }
        next = rows.next_cursor;
        if (next !== null) {
          if (visited.has(next)) throw new Error(uiText.text("pages.error.request"));
          visited.add(next);
        }
        wanted = starting ? initial(values).map(value => value ?? "") : selects.map(select => select.value);
      } while (!append && next !== null && (values.length < first!.options.length || wanted.some(value => value && !seen.has(value))));
      for (const select of selects) {
        if (!append) select.replaceChildren();
        for (const { version_uuid, ordinal } of values) {
          const option = dialog.ownerDocument.createElement("option");
          option.value = version_uuid;
          option.textContent = uiText.text("pages.version.number", { version: ordinal });
          select.append(option);
        }
      }
      selects.forEach((select, index) => { select.value = wanted[index]!; });
      traversed = visited;
      cursor = next;
      more.hidden = cursor === null;
      if (!append || starting) await changed(signal);
    } catch (error) {
      if (current()) { status.hidden = false; molisWorkRequest.show(status, error, uiText.text("pages.error.request")); more.hidden = false; }
    } finally { if (active() && seq === loading) more.disabled = false; }
  };
  more.onclick = () => { void versions(cursor !== null); };
  for (const select of selects) select.onchange = () => { void changed(); };
  const off = page.host.onRefresh?.(({ target, signal }) => {
    if (target?.topics && !target.topics.some(t => t === "self" || t === "view:directory")) return;
    if (target?.subjects && !target.subjects.some(s => s.kind === "pages_document" && s.id === sel.id)) return;
    return versions(false, signal);
  });
  function end() {
    if (sessions.get(dialog) !== end) return;
    sessions.delete(dialog);
    page.lifetime?.signal?.removeEventListener("abort", end);
    off?.();
    loading++;
    closed();
  }
  sessions.set(dialog, end);
  page.lifetime?.signal?.addEventListener("abort", end, { once: true });
  dialog.onclose = () => { if (!dialog.open) end(); };
  dialog.dataset.pageId = sel.id;
  dialog.showModal();
  void versions(false);
  return () => versions(false);
}

// ── Comparing two ──

const changeLabel = {
  modified: "pages.version.modified", added: "pages.version.added", removed: "pages.version.removed",
} as const;

/** What changed, block by block: what went struck out, what came under it. Blocks that stayed are only counted, in the line above. */
function renderVersionDiff(container: HTMLElement, diff: PagesVersionDiffResult) {
  const doc = container.ownerDocument, list = doc.createElement("ul");
  const change = (label: string, before: string | null, after: string | null) => {
    const item = doc.createElement("li"), head = doc.createElement("small");
    item.className = "pages-version-block";
    head.textContent = label;
    item.append(head);
    for (const [tag, text] of [["del", before], ["ins", after]] as const) if (text !== null) item.append(Object.assign(doc.createElement(tag), { textContent: text }));
    list.append(item);
  };
  if (diff.title_changed) change(uiText.text("pages.version.title-change"), diff.before_title, diff.after_title);
  for (const row of diff.paragraphs) {
    if (row.kind === "equal") continue;
    const kind = uiText.text(changeLabel[row.kind]);
    change(row.after_index === null ? uiText.text("pages.version.block-gone", { index: row.before_index!, change: kind }) : uiText.text("pages.version.block", { index: row.after_index, change: kind }),
      row.before_text, row.after_text);
  }
  container.replaceChildren(list);
}

export function openVersionDiff(page: PagesPage) {
  const sel = page.sel;
  const dialog = page.el<HTMLDialogElement>("[data-pages-version-diff]");
  if (!sel || sel.fixed_ordinal < 2 || !dialog || dialog.open) return;
  const part = <T extends HTMLElement>(selector: string) => required<T>(dialog, selector);
  const before = part<HTMLSelectElement>("[data-pages-version-before]"), after = part<HTMLSelectElement>("[data-pages-version-after]");
  const status = part("[data-pages-version-status]"), result = part("[data-pages-version-result]"), word = part<HTMLButtonElement>("[data-pages-version-word]");
  let sequence = 0, ended = false;
  const update = async (signal?: AbortSignal) => {
    const requested = ++sequence;
    const current = () => !ended && dialog.open && requested === sequence && !signal?.aborted && !page.lifetime?.signal?.aborted;
    if (!current()) return;
    result.replaceChildren();
    // Only once the comparison stands: until then the button would move under the pointer, and what cannot be read here cannot be exported from here.
    word.disabled = true;
    const problem = !before.value || !after.value ? "pages.version.missing" : before.value === after.value ? "pages.version.different" : null;
    if (problem) { status.textContent = uiText.text(problem); return; }
    status.textContent = uiText.text("pages.version.loading");
    const query = new URLSearchParams({ before: before.value, after: after.value });
    try {
      const diff = await page.api<PagesVersionDiffResult>("GET", pageTail(sel.id, "/versions/diff?" + query), undefined, signal);
      if (!current()) return;
      status.textContent = uiText.text(diff.identical ? "pages.version.identical" : "pages.version.summary", { ...diff.summary });
      renderVersionDiff(result, diff);
      word.disabled = false;
    } catch (error) {
      if (current()) molisWorkRequest.show(status, error, statusOf(error) === 404 ? uiText.text("pages.version.missing") : uiText.text("pages.error.request"));
    }
  };
  word.onclick = () => { openWordExport(page, after.value); };
  word.disabled = true;
  result.replaceChildren();
  status.textContent = uiText.text("pages.version.loading");
  chooseVersions({ page, sel, dialog, selects: [before, after], more: part("[data-pages-version-more]"), status,
    initial: values => [(values[1] ?? values[0])?.version_uuid, values[0]?.version_uuid],
    changed: update,
    closed() { ended = true; sequence++; result.replaceChildren(); } });
}

// ── Exporting one ──

interface WordFile { readonly filename: string; readonly mime_type: string; readonly content_base64: string; readonly pictures_left_out: number }

/**
 * Exports a fixed version as a Word file. From the comparison `versionUuid` is the one it calls 「对比后」; from the menu it is the newest.
 * What is on show is what goes into the file, never the draft being edited.
 */
export function openWordExport(page: PagesPage, versionUuid?: string) {
  const sel = page.sel;
  const dialog = page.el<HTMLDialogElement>("[data-pages-word-dialog]");
  if (!sel || !dialog || dialog.open) return;
  const part = <T extends HTMLElement>(selector: string) => required<T>(dialog, selector);
  const select = part<HTMLSelectElement>("[data-pages-word-version]"), picker = part("[data-pages-word-picker]"), status = part("[data-pages-word-status]");
  const preview = part("[data-pages-word-preview]"), send = part<HTMLButtonElement>("[data-pages-word-export]"), pin = part<HTMLButtonElement>("[data-pages-word-pin]");
  let sequence = 0, ended = false, shown: PagesFixedVersion | null = null;
  const say = (key: Parameters<typeof uiText.text>[0] | null) => { status.textContent = key ? uiText.text(key) : ""; status.hidden = !key; };
  const update = async (signal?: AbortSignal) => {
    const requested = ++sequence, version = select.value;
    const current = () => !ended && dialog.open && requested === sequence && !signal?.aborted && !page.lifetime?.signal?.aborted;
    const none = !select.options.length;
    shown = null; send.disabled = true; preview.hidden = true; preview.replaceChildren();
    picker.hidden = send.hidden = none; pin.hidden = !none;
    if (none || !version) { say(none ? "pages.word.no-version" : "pages.version.missing"); return; }
    say("pages.word.loading");
    try {
      const found = await page.api<PagesFixedVersion>("GET", pageTail(sel.id, "/versions/content?" + new URLSearchParams({ version })), undefined, signal);
      if (!current()) return;
      const title = dialog.ownerDocument.createElement("h1");
      title.textContent = found.title || uiText.text("pages.doc.untitled");
      const words = dialog.ownerDocument.createElement("div");
      try { words.innerHTML = page.Editor.toHTML(found.body); }
      catch { say("pages.note.unsupported-op"); return; }
      preview.replaceChildren(title, words);
      preview.scrollTop = 0;
      preview.hidden = send.disabled = false;
      shown = found;
      say(null);
    } catch (error) {
      if (current()) { status.hidden = false; molisWorkRequest.show(status, error, statusOf(error) === 404 ? uiText.text("pages.version.missing") : uiText.text("pages.error.request")); }
    }
  };
  send.onclick = async () => {
    const version = select.value, requested = sequence, title = shown?.title || uiText.text("pages.doc.untitled");
    if (!shown || send.disabled) return;
    send.disabled = true;
    say("pages.word.writing");
    try {
      const file = await page.api<WordFile>("GET", pageTail(sel.id, "/versions/docx?" + new URLSearchParams({ version })));
      if (ended || !dialog.open || requested !== sequence) return;
      const bytes = Uint8Array.from(atob(file.content_base64), char => char.charCodeAt(0));
      if (!await page.host.download(new Blob([bytes], { type: file.mime_type }), file.filename)) {
        if (dialog.open && requested === sequence) { send.disabled = false; say(null); }
        return;
      }
      if (ended || !dialog.open || requested !== sequence || page.lifetime?.signal?.aborted) return;
      dialog.close();
      placed({ verb: "exported", title, file: { name: file.filename, format: "Word" },
        ...(file.pictures_left_out ? { note: uiText.text("pages.word.pictures-left-out", { count: file.pictures_left_out }) } : {}) });
    } catch (error) {
      if (dialog.open && requested === sequence) { send.disabled = false; molisWorkRequest.show(status, error, uiText.text("pages.word.failed")); }
    }
  };
  // The first fixed version is made here, so the way to a Word file does not end at an empty list.
  pin.onclick = async () => {
    pin.disabled = true;
    try {
      await publishPage(page, sel.id);
      if (!ended) await reload();
    } catch (error) {
      if (!ended && dialog.open) { status.hidden = false; molisWorkRequest.show(status, error, uiText.text("pages.error.save")); }
    } finally { if (!ended) pin.disabled = false; }
  };
  pin.disabled = false;
  preview.hidden = send.disabled = pin.hidden = true;
  picker.hidden = send.hidden = false;
  send.textContent = uiText.text("pages.word.export");
  say("pages.word.loading");
  const reload = chooseVersions({ page, sel, dialog, selects: [select], more: part("[data-pages-version-more]"), status,
    initial: values => [versionUuid ?? values[0]?.version_uuid],
    changed: update,
    closed() { ended = true; sequence++; preview.replaceChildren(); } });
}
