import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { KnowledgeCard, KnowledgeCardsResponse, KnowledgeGlobResponse, KnowledgeSearchResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { isSkippedFolder, materialTypeOf } from "@molis-ai/molis-work-contracts/services/materials";
import { bindImportAccounts } from "./import-accounts.js";
import type { ArtifactImportResult as Imported } from "@molis-ai/molis-work-module-artifacts";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DropMark } from "@molis-ai/molis-work-plugin-sdk/page-globals";

/** The page's one request helper (packages/ui-host request-client): control headers, one origin, plain Errors with `code`. */
export const request = (): UiRequest => molisWorkRequest;

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | null): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
};

export const button = (text: string, variant = "mw-btn--ghost", label?: string): HTMLButtonElement => {
  const node = el("button", "mw-btn " + variant + " mw-btn--sm", text);
  node.type = "button";
  if (label) node.setAttribute("aria-label", label);
  return node;
};

/** One editable string per keyword. Empty rows remove an item. The last row accepts another keyword.
 * Self-contained so the sidebar and the settings module use the same editor. */
export function keywordFields(create: () => {
  name: string; className: string; rows: number; value: string; dataset: Record<string, string | undefined>;
  setAttribute(name: string, value: string): void; addEventListener(type: "input", handler: () => void): void;
}, label: string, words: readonly string[], changed?: () => void) {
  const fields: ReturnType<typeof create>[] = [];
  const add = (word: string) => {
    const input = create();
    input.name = "keywords";
    input.className = "mw-textarea";
    input.rows = 1;
    input.value = word;
    input.dataset.knowledgeField = "keywords";
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => {
      if (input === fields.at(-1) && input.value.length) add("");
      changed?.();
    });
    fields.push(input);
  };
  for (const word of words) add(word);
  add("");
  return () => fields.map(input => input.value.trim()).filter(Boolean);
}

/* ───────── Project materials picker ───────── */

/** One piece the person confirmed, by its exact reference; `hint` says which part of it (a quote, a snapshot) when not the whole. */
interface Picked { ref: MaterialRef; title: string; hint?: string }
/** `signal`: the asker can end its request (a plugin frame's view went away); the dialog closes and the answer is cancelled. */
interface PickRequest { request_id: string; selected?: Array<{ ref: MaterialRef; title: string }>; max?: number; signal?: AbortSignal }
/** A listed piece: a reference already (a 成果 version, a piece of knowledge as indexed), or a folder file read for its revision when taken. */
interface Row { title: string; plugin_title: string; note: string; ref?: MaterialRef; file?: string }
type Outcome = "confirmed" | "cancelled" | "unavailable";

type MaterialsReader = ReturnType<import("../materials/reader.js").MaterialsKit["materialsReader"]>;
declare global {
  /** The page's reader of the project's folders (workbench initialization), shared with the side panel and the main area. */
  var molisWorkMaterials: import("../materials/reader.js").MaterialsKit | undefined;
}

const GLOB_CHARS = /[*?{}[\]]/u;
const FILE = "workspace_file";
const keyOf = (ref: MaterialRef) => JSON.stringify([ref.subject.kind, ref.subject.id, ref.pin, ref.range ?? null]);
/** A 成果 is its fixed version; any other piece is as its owner indexed it; a folder file is read when taken, for its exact revision. */
const rowOf = (card: Pick<KnowledgeCard, "subject" | "title" | "plugin_title" | "revision">, note: string): Row => {
  const fixed = card.subject.kind === "artifact" ? (isUuid(card.subject.id) ? { version_uuid: card.subject.id } : null) : null;
  const base = { title: card.title, plugin_title: card.plugin_title, note };
  if (card.subject.kind === FILE) return { ...base, file: card.subject.id };
  return { ...base, ref: fixed ? { subject: card.subject, pin: { mode: "fixed", version: fixed } } : { subject: card.subject, pin: { mode: "current", read_revision: card.revision } } };
};

interface DialogHandlers { confirm(): void; closed(): void; typed(): void; kind(): void; source(): void; back(): void }

/** The picker's frame: search, scope and source above, the list beside the reader, what is chosen, and 取消/添加. */
function buildDialog(on: DialogHandlers): HTMLDialogElement {
  const uiText = globalThis.t;
  const box = el("dialog", "mw-dialog mw-dialog--form knowledge-picker");
  box.setAttribute("aria-labelledby", "knowledge-picker-title");
  const head = el("header"), close = button(uiText.text("common.control.close")), heading = el("h2", "", uiText.text("workbench.picker.choose-project-knowledge"));
  close.addEventListener("click", () => box.close());
  heading.id = "knowledge-picker-title";
  head.append(heading, close);
  const tools = el("div", "knowledge-picker-tools"), query = el("input", "mw-input");
  query.type = "search"; query.dataset.knowledgePickerQuery = "";
  const kind = el("select", "mw-select");
  kind.setAttribute("aria-label", uiText.text("workbench.picker.scope")); kind.dataset.knowledgePickerKind = "";
  kind.append(new Option(uiText.text("workbench.picker.project-knowledge"), "pieces"), new Option(uiText.text("workbench.picker.workspace-files"), "files"));
  const source = el("select", "mw-select");
  source.setAttribute("aria-label", uiText.text("workbench.picker.source")); source.dataset.knowledgePickerSource = "";
  tools.append(query, kind, source);
  const list = el("ul", "knowledge-picker-list"), stage = el("div", "knowledge-picker-stage");
  list.dataset.knowledgePickerList = ""; list.setAttribute("aria-label", uiText.text("workbench.picker.pieces-choose"));
  stage.append(list, buildPreview(on.back));
  const picked = el("ul", "knowledge-picker-chosen");
  picked.dataset.knowledgePickerChosen = ""; picked.setAttribute("aria-label", uiText.text("workbench.picker.chosen-material"));
  const messages = el("div", "knowledge-picker-status"), status = el("div"), feedback = el("div");
  feedback.setAttribute("role", "status"); feedback.dataset.knowledgePickerFeedback = "";
  messages.append(status, feedback);
  status.setAttribute("role", "status"); status.dataset.knowledgePickerStatus = "";
  const foot = el("footer"), count = el("span", "knowledge-picker-count"), cancel = button(uiText.text("common.control.cancel"), "mw-btn--secondary"), confirm = button(uiText.text("workbench.picker.add"), "mw-btn--primary");
  count.dataset.knowledgePickerCount = ""; confirm.dataset.knowledgePickerConfirm = "";
  cancel.addEventListener("click", () => box.close());
  confirm.addEventListener("click", on.confirm);
  foot.append(count, cancel, confirm);
  box.append(head, tools, stage, picked, messages, foot);
  query.addEventListener("input", on.typed);
  kind.addEventListener("change", on.kind);
  source.addEventListener("change", on.source);
  // The event comes after the closing; when a new request has opened the dialog again by then, it belongs to the one before.
  box.addEventListener("close", () => { if (!box.open) on.closed(); });
  document.body.append(box);
  return box;
}

/** The reader beside the list: the same controls as the side panel's, its 「加入」 adding to this choice. */
function buildPreview(back: () => void): HTMLElement {
  const uiText = globalThis.t;
  const pane = el("section", "knowledge-picker-preview");
  pane.dataset.knowledgePickerPreview = ""; pane.hidden = true;
  const head = el("header", "knowledge-picker-preview-head"), toList = button(uiText.text("common.generated.back")), title = el("strong");
  toList.dataset.knowledgePickerBack = ""; toList.addEventListener("click", back);
  title.dataset.knowledgePickerPreviewTitle = "";
  head.append(toList, title);
  const tools = el("div", "side-materials-tools");
  tools.dataset.pickerMaterialsTools = ""; tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", uiText.text("workbench.picker.use-material")); tools.hidden = true;
  const control = (action: string, text: string, variant = "mw-btn--ghost") => { const node = button(text, variant); node.dataset.pickerMaterials = action; return node; };
  const held = el("span", "side-materials-held"); held.dataset.pickerMaterialsHeld = ""; held.hidden = true;
  const problem = el("p", "side-materials-problem"); problem.dataset.pickerMaterialsProblem = ""; problem.setAttribute("role", "status"); problem.hidden = true;
  tools.append(control("quote", uiText.text("workbench.picker.quote-selection")), control("pin", uiText.text("workbench.picker.pin-snapshot")), held, control("add", uiText.text("workbench.picker.add-choice"), "mw-btn--secondary"), problem);
  const body = el("div", "side-files-body knowledge-picker-preview-body");
  body.dataset.knowledgePickerPreviewBody = ""; body.tabIndex = 0;
  pane.append(head, tools, body);
  return pane;
}

/** One listed piece: its tick, its title and where it is from, and 预览 for a folder file when the page has a reader. */
function rowItem(row: Row, bind: (box: HTMLInputElement) => void, open: (() => void) | null): HTMLLIElement {
  const uiText = globalThis.t;
  const item = el("li", "knowledge-picker-row"), label = el("label"), box = el("input", "mw-check"), copy = el("span", "knowledge-picker-copy");
  box.type = "checkbox"; bind(box);
  copy.append(el("strong", "", row.title), el("small", "", row.plugin_title + (row.note ? " · " + row.note : "")));
  label.append(box, copy);
  item.append(label);
  if (open && row.file) {
    const preview = button(uiText.text("workbench.assistant-side-context.preview"), "mw-btn--ghost", uiText.text("workbench.picker.preview-title", { title: row.title }));
    preview.dataset.knowledgePickerOpen = row.file;
    preview.addEventListener("click", open);
    item.append(preview);
  }
  return item;
}

/** One chosen piece, quotes and snapshots included, with a way to take it out. */
function chosenItem(item: Picked, drop: () => void): HTMLLIElement {
  const row = el("li"), control = button("×", "mw-btn--ghost", globalThis.t.text("workbench.picker.remove-title", { title: item.title }));
  control.addEventListener("click", drop);
  row.append(el("span", "", item.title + (item.hint ? " · " + item.hint : "")), control);
  return row;
}

interface SearchNotice { text: string; refresh?: boolean }

export function knowledgeSearchNotice(status: KnowledgeSearchResponse["status"]): SearchNotice | null {
  if (status === "indexing") return { text: globalThis.t.text("workbench.picker.preparing"), refresh: true };
  if (status === "partial") return { text: globalThis.t.text("workbench.picker.incomplete"), refresh: true };
  return null;
}

interface PickerPage { rows: Row[]; notice: SearchNotice | null; next?: number }
async function fetchPickerRows(base: string, files: boolean, text: string, offset: number, current: () => boolean): Promise<PickerPage> {
  if (files) {
    const pattern = !text ? "**/*" : GLOB_CHARS.test(text) ? text : `**/*${text}*`;
    const found = await request()<KnowledgeGlobResponse>(base + "/glob?pattern=" + encodeURIComponent(pattern));
    return {
      rows: found.files.map(file => ({ title: file.path, plugin_title: file.workspace_name, note: "", file: file.subject.id })),
      notice: found.more ? { text: globalThis.t.text("workbench.picker.only-part-listed-type-file-name-narrow") } : null,
    };
  }
  if (text) {
    const found = await request()<KnowledgeSearchResponse>(base + "/search?q=" + encodeURIComponent(text));
    // Where the words were found says why a piece came up; its brief when there is no such passage.
    return {
      rows: found.cards.map(card => rowOf(card, card.hint || card.brief || "")),
      notice: knowledgeSearchNotice(found.status),
    };
  }
  // The offset counts all cards, including those that are not available for picking.
  while (current()) {
    const listed = await request()<KnowledgeCardsResponse>(base + "/overview?view=cards" + (offset ? "&offset=" + offset : ""));
    const rows = listed.cards.filter(card => !card.excluded && card.state !== "missing")
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "")).map(card => rowOf(card, card.brief));
    offset += listed.cards.length;
    const more = offset < listed.total;
    const notice = listed.listing ? knowledgeSearchNotice("indexing") : null;
    if (!more || !listed.cards.length) return { rows, notice: more ? { text: globalThis.t.text("workbench.picker.first-page") } : notice };
    if (rows.length) return { rows, notice, next: offset };
  }
  return { rows: [], notice: null };
}

let lastPicked: UiTransferVisualSnapshot | null = null;
/** Where the pieces of the last confirmed pick were in the picker, once; null when nothing was chosen or it was already taken. */
export function takePicked(): UiTransferVisualSnapshot | null {
  const picked = lastPicked;
  lastPicked = null;
  return picked;
}

/**
 * The one picker of project materials (specs/project-knowledge §8.2, PMAT-17; materials-ui-contract §3). An input that brings pieces
 * into a round asks for it with `molis-work:knowledge-pick` and hears `molis-work:knowledge-picked` once: `confirmed` with the
 * person's whole choice as exact references (an empty choice clears what the input had), `cancelled` when they closed it or another
 * request took its place, `unavailable` where there is no project to pick from. It lists what `knowledge.search` finds (the recent
 * pieces before anything is typed) and the linked folders' files by name; a file opens beside the list (one step at a time on a
 * narrow screen) in the same reader as the side panel, where a quote or a snapshot is added to the choice. Opening and reading only
 * read; a snapshot is fixed only when the person asks.
 */
export function bindKnowledgePicker(): void {
  if (document.documentElement.dataset.knowledgePicker === "1") return;
  document.documentElement.dataset.knowledgePicker = "1";
  const uiText = globalThis.t;
  let dialog: HTMLDialogElement | null = null, asked: PickRequest | null = null, seq = 0, timer = 0, reader: MaterialsReader | null = null, viewing = "";
  let rows: Row[] = [], phase: "loading" | "error" | "ready" = "loading", lastQueryKey = "";
  const chosen = new Map<string, Picked>();
  /** The live reference a listed folder file was taken as, by its id. */
  const fileRefs = new Map<string, string>();
  /** Ticked files still being read for this request: the choice is whole only once each is in it or refused. */
  const reading = new Map<string, symbol>();
  const boxes = new Map<HTMLInputElement, Row>();
  let preview = 0, partial = false, next: number | undefined;
  const resetSource = () => { $<HTMLSelectElement>("source").replaceChildren(new Option(uiText.text("workbench.picker.all-sources"), "")); };
  const prefix = () => document.body.dataset.routePrefix || "";
  const $ = <T extends HTMLElement>(name: string) => dialog!.querySelector<T>(`[data-knowledge-picker-${name}]`)!;
  const answer = (outcome: Outcome, items: Picked[] = []) => {
    if (!asked) return;
    const id = asked.request_id;
    asked = null;
    clearTimeout(timer); seq++;
    hidePreview();
    // Measure while visible, but close before the reply can open the next picker.
    if (outcome === "confirmed") dialog?.close();
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", { detail: { request_id: id, outcome, items } }));
  };
  const hidePreview = () => { preview++; viewing = ""; reader?.close(); dialog?.classList.remove("has-preview"); const pane = dialog?.querySelector<HTMLElement>("[data-knowledge-picker-preview]"); if (pane) pane.hidden = true; };
  const feedback = (text: string) => {
    $("feedback").setAttribute("role", "status");
    $("feedback").textContent = text;
  };
  const choose = (item: Picked): boolean => {
    const max = asked?.max, key = keyOf(item.ref);
    const file = item.ref.subject.kind === FILE && item.ref.pin.mode === "current" && !item.ref.range ? item.ref.subject.id : null;
    const previous = file ? fileRefs.get(file) : undefined;
    if (!chosen.has(key) && !previous && max !== undefined && chosen.size >= max) { feedback(uiText.text("workbench.picker.up-count-count-time", { count: max })); return false; }
    if (file) {
      // Choosing the whole preview settles this file. A pending tick cannot bring it back after removal.
      reading.delete(file);
      if (previous) chosen.delete(previous);
      fileRefs.set(file, key);
    }
    feedback(""); chosen.set(key, item); paintChosen(); return true;
  };
  const isChosen = (row: Row) => row.ref ? chosen.has(keyOf(row.ref)) : chosen.has(fileRefs.get(row.file!) ?? "");

  async function show(row: Row): Promise<void> {
    const kit = globalThis.molisWorkMaterials;
    if (!kit || !row.file || !dialog) return;
    const pane = $("preview"), body = $("preview-body"), id = viewing = row.file, ticket = ++preview;
    const current = () => preview === ticket && !!dialog?.open;
    reader ??= kit.materialsReader({ name: "picker-materials", esc: (value: unknown) => String(value ?? "").replace(/[&<>"]/gu, ch => `&#${ch.charCodeAt(0)};`), body,
      tools: pane.querySelector<HTMLElement>("[data-picker-materials-tools]")!, held: pane.querySelector<HTMLElement>("[data-picker-materials-held]")!, problem: pane.querySelector<HTMLElement>("[data-picker-materials-problem]")!,
      post: (path: string, value: unknown) => request()(prefix() + path, { body: value, fallback: uiText.text("workbench.settings-page.that-did-not-finish") }),
      renderFile: (file) => { body.replaceChildren(el("pre", "side-materials-text", file.data)); },
      take: (item: Picked) => { if (choose(item)) feedback(uiText.text("workbench.picker.added-title", { title: item.title })); } });
    reader.close();
    $("preview-title").textContent = row.title;
    body.replaceChildren(el("p", "side-files-note", uiText.text("workbench.assistant-tabs.loading")));
    pane.hidden = false; dialog.classList.add("has-preview");
    try {
      const file = await request()<FileContent>(prefix() + "/api/materials/content?id=" + encodeURIComponent(id), { fallback: uiText.text("workbench.side-panel-files.file-could-not-be-read") });
      if (!current()) return;
      const opened = await reader.open({ item: { subject: { kind: FILE, id }, title: row.title }, file, isCurrent: current });
      if (!current()) return;
      if (!opened) body.replaceChildren(el("p", "side-files-note", uiText.text("workbench.picker.file-cant-previewed")));
      body.focus();
    } catch (error) { if (current()) { body.replaceChildren(); request().show(body, error); } }
  }

  function reloadButton(label: string, offset = 0) {
    const btn = button(label, "mw-btn--secondary");
    btn.addEventListener("click", () => void load(offset));
    $("status").append(" ", btn);
  }

  async function load(offset = 0): Promise<void> {
    clearTimeout(timer);
    const ticket = ++seq, text = $<HTMLInputElement>("query").value.trim(), files = $<HTMLSelectElement>("kind").value === "files";
    const queryKey = `${files ? "files" : "pieces"}:${text}`, sameQuery = queryKey === lastQueryKey;
    phase = "loading"; feedback("");
    if (!sameQuery) { rows = []; next = undefined; partial = false; resetSource(); }
    const field = $<HTMLInputElement>("query");
    field.placeholder = files ? uiText.text("workbench.picker.find-file") : uiText.text("workbench.picker.find-title-content");
    field.setAttribute("aria-label", files ? field.placeholder : uiText.text("workbench.picker.find-knowledge"));
    $("status").setAttribute("role", "status");
    $("status").textContent = uiText.text("workbench.picker.searching");
    draw(rows);
    try {
      const page = await fetchPickerRows(prefix() + "/api/knowledge", files, text, offset, () => ticket === seq);
      if (ticket !== seq) return;
      phase = "ready"; lastQueryKey = queryKey; next = page.next; partial = !!page.notice;
      rows = offset ? [...rows, ...page.rows] : page.rows;
      $("status").textContent = page.notice?.text ?? "";
      if (page.notice?.refresh) reloadButton(uiText.text("workbench.side-panel-files.refresh-list"));
      const source = $<HTMLSelectElement>("source"), was = source.value;
      source.replaceChildren(new Option(uiText.text("workbench.picker.all-sources"), ""), ...[...new Set(rows.map(row => row.plugin_title))].sort().map(title => new Option(title, title)));
      source.value = [...source.options].some(option => option.value === was) ? was : "";
      draw(rows);
    } catch (error) {
      if (ticket !== seq) return;
      phase = "error";
      const status = $("status");
      status.setAttribute("role", "alert");
      request().show(status, error, uiText.text("common.request-client.can-t-do-that-right-now-try-again"), { retry: () => void load(offset) });
      if (!stepOf(error)) reloadButton(uiText.text("common.control.retry"), offset);
      draw(rows);
    }
  }

  async function takeFile(row: Row): Promise<void> {
    const file = row.file;
    if (!asked || !file || reading.has(file)) return;
    const ticket = Symbol(), current = () => !!asked && reading.get(file) === ticket;
    reading.set(file, ticket); paintChosen();
    try {
      const read = await request()<{ read_revision: string; title: string }>(prefix() + "/api/materials/read",
        { body: { ref: { subject: { kind: FILE, id: file }, pin: { mode: "current", read_revision: "size:0" } }, mode: "head" }, fallback: uiText.text("workbench.side-panel-files.file-could-not-be-read") });
      if (!current()) return;
      const ref: MaterialRef = { subject: { kind: FILE, id: file }, pin: { mode: "current", read_revision: read.read_revision } };
      choose({ ref, title: row.title });
    } catch (error) { if (current()) { $("feedback").setAttribute("role", "alert"); request().show($("feedback"), error); } }
    finally { if (current()) { reading.delete(file); paintChosen(); } }
  }

  const tick = (row: Row, box: HTMLInputElement) => {
    if (!box.checked) {
      feedback(""); chosen.delete(row.ref ? keyOf(row.ref) : fileRefs.get(row.file!) ?? "");
      if (row.file) fileRefs.delete(row.file);
      paintChosen(); return;
    }
    if (row.ref) { if (!choose({ ref: row.ref, title: row.title })) box.checked = false; return; }
    void takeFile(row);
  };
  function draw(all: Row[]): void {
    const source = $<HTMLSelectElement>("source").value, kit = globalThis.molisWorkMaterials;
    const shown = all.filter(row => !source || row.plugin_title === source);
    boxes.clear();
    const list = $("list");
    list.replaceChildren(...shown.map(row => rowItem(row, box => {
      boxes.set(box, row);
      box.addEventListener("change", () => tick(row, box));
    }, row.file && kit ? () => void show(row) : null)));
    if (phase === "ready" && next !== undefined) {
      const item = el("li"), more = button(uiText.text("workbench.picker.load-more"), "mw-btn--secondary");
      more.addEventListener("click", () => void load(next));
      item.append(more); list.append(item);
    } else if (phase === "ready" && !partial && !shown.length) list.append(el("li", "knowledge-picker-empty", uiText.text("workbench.picker.nothing-found")));
    paintChosen();
  }
  function paintChosen(): void {
    for (const [box, row] of boxes) {
      box.disabled = !!row.file && reading.has(row.file);
      box.checked = box.disabled || isChosen(row);
    }
    $("chosen").replaceChildren(...[...chosen].map(([key, item]) => chosenItem(item, () => {
      feedback(""); chosen.delete(key); for (const [file, ref] of fileRefs) if (ref === key) fileRefs.delete(file); draw(rows);
    })));
    $("count").textContent = chosen.size ? uiText.text("workbench.picker.count-selected", { count: chosen.size }) : "";
    const confirm = $<HTMLButtonElement>("confirm");
    confirm.textContent = !chosen.size && asked?.selected?.length ? uiText.text("workbench.picker.clear") : uiText.text("workbench.picker.add");
    confirm.disabled = reading.size > 0 || (!chosen.size && !asked?.selected?.length) || (asked?.max !== undefined && chosen.size > asked.max);
  }

  document.addEventListener("molis-work:knowledge-pick", event => {
    const detail = (event as CustomEvent<PickRequest>).detail;
    if (!detail?.request_id || detail.signal?.aborted) return;
    answer("cancelled");
    if (!prefix()) { asked = detail; answer("unavailable"); return; }
    dialog ??= buildDialog({
      confirm: () => {
        const first = dialog?.querySelector<HTMLElement>("[data-knowledge-picker-chosen] li"), box = first?.getBoundingClientRect(), picked = [...chosen.values()];
        lastPicked = box && box.width > 0 && box.height > 0 && picked.length ? { rect: { x: box.left, y: box.top, width: box.width, height: box.height }, layout: "chip", title: picked[0]!.title, icon: "file" } : null;
        answer("confirmed", picked);
      },
      closed: () => answer("cancelled"),
      typed: () => {
        clearTimeout(timer); seq++; lastQueryKey = ""; rows = []; phase = "loading";
        $("status").setAttribute("role", "status");
        $("status").textContent = uiText.text("workbench.picker.searching");
        draw(rows);
        timer = window.setTimeout(() => void load(), 250);
      },
      kind: () => { hidePreview(); void load(); }, source: () => draw(rows),
      back: () => { const was = viewing; hidePreview(); dialog?.querySelector<HTMLElement>(`[data-knowledge-picker-open="${CSS.escape(was)}"]`)?.focus(); },
    });
    asked = detail; rows = []; phase = "loading"; lastQueryKey = ""; reading.clear();
    chosen.clear(); fileRefs.clear(); hidePreview();
    for (const item of detail.selected ?? []) {
      chosen.set(keyOf(item.ref), { ref: item.ref, title: item.title });
      if (item.ref.subject.kind === FILE && item.ref.pin.mode === "current" && !item.ref.range) fileRefs.set(item.ref.subject.id, keyOf(item.ref));
    }
    $<HTMLInputElement>("query").value = "";
    $<HTMLSelectElement>("kind").value = "pieces";
    paintChosen();
    detail.signal?.addEventListener("abort", () => { if (asked === detail && dialog?.open) dialog.close(); }, { once: true });
    if (!dialog.open) dialog.showModal();
    $<HTMLInputElement>("query").focus();
    void load();
  });
}

/* ───────── Side-panel knowledge import ───────── */

const MAX_BYTES = ARTIFACT_ORIGINAL_INLINE_MAX_BYTES;
const textFile = (name: string) => { const type = materialTypeOf(name); return type === "text" || type === "html"; };
const slowFile = (name: string) => { const type = materialTypeOf(name); return type === "pdf" || type === "image"; };
interface PickedFile { file: File; path: string }
type ImportBatch = { kind: "files" | "online"; phase: "running" | "stopping" };

const wanted = (path: string) => !path.split("/").some((segment, index, all) => index < all.length - 1 ? isSkippedFolder(segment) : segment.startsWith("."));

async function dropped(items: DataTransferItemList) {
  const files: PickedFile[] = [], unreadable: string[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    const path = prefix + entry.name + (entry.isDirectory ? "/" : "");
    if (!wanted(path)) return;
    try {
      if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
        files.push({ file, path: prefix + file.name });
        return;
      }
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, path);
      }
    } catch {
      // A failed entry does not invalidate the files already read or its siblings.
      unreadable.push(path);
    }
  };
  // Collect every handle during the drop event, before the first asynchronous read.
  const roots: FileSystemEntry[] = [];
  let position = 0;
  for (const item of items) {
    if (item.kind === "string") continue;
    position++;
    let entry: FileSystemEntry | null;
    try { entry = item.webkitGetAsEntry(); }
    catch { entry = null; }
    if (entry) roots.push(entry);
    else unreadable.push(globalThis.t.text("workbench.import.dropped-item", { n: position }));
  }
  for (const entry of roots) await walk(entry, "");
  return { files, unreadable };
}

async function bodyOf(file: File): Promise<Record<string, unknown>> {
  const bytes = await file.arrayBuffer();
  if (textFile(file.name)) {
    const content = fileText(new Uint8Array(bytes));
    if (content === null) throw new Error(globalThis.t.text("workbench.import.file-cannot-be-read-save-text-files-utf"));
    return { source: "file", filename: file.name, content };
  }
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let index = 0; index < view.length; index += 0x8000) binary += String.fromCharCode(...view.subarray(index, index + 0x8000));
  return { source: "file", filename: file.name, original_file: { filename: file.name, mime: file.type || "application/octet-stream", data_base64: btoa(binary) } };
}

const note = (mark: HTMLElement | null | undefined, text: string) => { if (mark) { mark.textContent = text; mark.title = text; } };
const importReceipt = (saved: Imported, result: string) =>
  [result, ...saved.warnings.map(warning => globalThis.say.text(warning))].join("\n");
function bindFileSelection(
  root: HTMLElement,
  dialog: HTMLDialogElement,
  take: (items: PickedFile[], unreadable?: string[], overlapping?: boolean) => void,
  open: () => void,
  rejected: () => void,
): () => void {
  let generation = 0, completed = 0;
  const $ = <T extends Element = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  for (const selector of ["[data-knowledge-import-pick]", "[data-knowledge-import-folder]"]) {
    const input = $<HTMLInputElement>(selector);
    input.addEventListener("change", () => {
      take([...input.files ?? []].map(file => ({ file, path: file.webkitRelativePath || file.name })));
      input.value = "";
    });
  }
  const accept = (target: HTMLElement, opens: boolean) => {
    target.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
    const mark: DropMark = on => target.classList.toggle("is-over", on);
    window.molisDropZone?.(target, mark, undefined, globalThis.t.text("workbench.import.kind-content-can-t-be-dropped-here"));
    target.addEventListener("drop", event => {
      if (!event.dataTransfer?.items.length || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if (opens && !dialog.open) open();
      const ticket = generation, previous = completed;
      void dropped(event.dataTransfer.items).then(({ files, unreadable }) => {
        if (ticket !== generation) return;
        // Concurrent drops belong to the same selection. Keep both sets of unreadable entries.
        const overlapping = completed !== previous;
        completed++;
        take(files, unreadable, overlapping);
      }, () => { if (ticket === generation) rejected(); });
    });
  };
  accept($("[data-knowledge-import-drop]"), false);
  const browse = root.querySelector<HTMLElement>("[data-side-files-browse]");
  if (browse) accept(browse, true);
  return () => { generation++; };
}

function fileRows(items: PickedFile[]) {
  const rows = document.createDocumentFragment();
  for (const item of items) {
    const row = el("li");
    row.append(el("span", "", item.path), el("small"));
    rows.append(row);
  }
  return rows;
}

async function runFileImportBatch(
  base: string,
  batch: ImportBatch,
  queue: PickedFile[],
  getPicked: () => PickedFile[],
  setPicked: (next: PickedFile[]) => void,
  pickedList: HTMLElement,
  status: HTMLElement,
  drawPicked: () => void,
): Promise<void> {
  const uiText = globalThis.t;
  const failedText = () => uiText.text("workbench.import.file-failed");
  if (!queue.length) return;
  drawPicked();
  let done = 0, failed = 0, attempted = 0;
  const imported = new Set<PickedFile>();
  const rows = [...pickedList.children] as HTMLElement[];
  const isStopping = () => batch.phase === "stopping";
  for (const [index, item] of queue.entries()) {
    if (isStopping()) break;
    attempted++;
    const mark = rows[index]?.querySelector("small");
    status.textContent = slowFile(item.path)
      ? uiText.text("workbench.import.importing-count-name-recognizing-text-takes-moment", { at: index + 1, count: queue.length, name: item.path })
      : uiText.text("workbench.import.importing-count-name", { at: index + 1, count: queue.length, name: item.path });
    try {
      const raw = item.file.size > MAX_BYTES;
      const body = raw ? undefined : await bodyOf(item.file);
      if (isStopping()) { attempted--; break; }
      const saved = raw
        ? await request()<Imported>(base + "/import/original", { file: item.file, headers: { "x-molis-work-filename": encodeURIComponent(item.file.name) }, fallback: failedText() })
        : await request()<Imported>(base + "/import", { body: body!, fallback: failedText() });
      done += 1;
      imported.add(item);
      rows[index]?.classList.add("is-done");
      note(mark, importReceipt(saved, saved.reused ? uiText.text("workbench.import.unchanged") : uiText.text("workbench.import.imported")));
    } catch (error) {
      failed += 1;
      rows[index]?.classList.add("is-failed");
      note(mark, request().text(error));
    }
  }
  // Keep every receipt in place and show the next selection before the unreadable paths.
  const added = getPicked().slice(queue.length);
  if (added.length) pickedList.insertBefore(fileRows(added), pickedList.children[queue.length] ?? null);
  // Keep the unattempted tail ahead of failures, so a rejected batch cannot block later files forever.
  const remainingAll = [...queue.slice(attempted), ...added, ...queue.slice(0, attempted).filter(item => !imported.has(item))];
  setPicked(remainingAll);
  const result = failed ? uiText.text("workbench.import.done-imported-failed-not-imported-reasons-above", { done, failed }) : uiText.text("workbench.import.batch-saved", { done });
  const remaining = remainingAll.length - failed;
  status.textContent = isStopping()
    ? uiText.text("workbench.import.stopped", { done, failed, remaining })
    : result + (remaining ? " " + uiText.text("workbench.import.remaining-files", { count: remaining }) : "");
}

/**
 * The side panel's import (specs/project-knowledge PMAT-14): several files, a folder or files dropped on the list, and online
 * documents through a connected account. Each is saved by the 成果库's import, one at a time, and organized after.
 */
export function bindKnowledgeImport(root: HTMLElement): void {
  const found = root.querySelector<HTMLDialogElement>("[data-knowledge-import-dialog]");
  if (!found || found.dataset.bound === "1") return;
  const dialog: HTMLDialogElement = found;
  dialog.dataset.bound = "1";
  const uiText = globalThis.t;
  const $ = <T extends Element = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const base = (document.body.dataset.routePrefix || "") + "/api/artifacts";
  const status = $("[data-knowledge-import-status]"), pickedList = $("[data-knowledge-import-picked]");
  const submit = $<HTMLButtonElement>("[data-knowledge-import-submit]"), cancel = $<HTMLButtonElement>("footer [data-knowledge-import-close]");
  let picked: PickedFile[] = [], active: ImportBatch | null = null, onlineResult = "";
  let unreadable: string[] = [];
  const address = $<HTMLInputElement>("[data-knowledge-import-url]");
  const kind = () => (dialog.querySelector<HTMLInputElement>("input[name=kind]:checked")?.value ?? "files");
  function controls() {
    submit.disabled = !!active || (kind() === "online" ? !accounts.selection() : !picked.length);
    address.disabled = active?.kind === "online";
    // A local batch can keep importing while the person looks at the online sources.
    dialog.querySelectorAll<HTMLInputElement>("input[name=kind]").forEach(input => { input.disabled = address.disabled; });
    accounts.lock(address.disabled);
    cancel.disabled = active?.phase === "stopping";
    cancel.textContent = uiText.text(active ? active.kind === "online" ? "workbench.import.hide" : "workbench.import.stop-remaining" : "common.control.cancel");
    if (active) dialog.setAttribute("aria-busy", "true"); else dialog.removeAttribute("aria-busy");
  }
  const clearResult = () => { onlineResult = ""; if (kind() === "online" && !active) status.textContent = ""; };
  const accounts = bindImportAccounts(dialog, base + "/import/sources", request, clearResult, controls);
  address.addEventListener("input", clearResult);
  async function exclusive(batchKind: ImportBatch["kind"], run: (batch: ImportBatch) => Promise<void>) {
    if (active) return;
    const batch: ImportBatch = { kind: batchKind, phase: "running" };
    active = batch; controls();
    try { await run(batch); }
    finally {
      active = null;
      if (batchKind === "online" && kind() !== "online") drawPicked();
      if (kind() === "online") status.textContent = onlineResult;
      else if (batchKind === "files" && unreadable.length) status.textContent += "\n" + uiText.text("workbench.import.drop-incomplete");
      controls();
      root.querySelector<HTMLButtonElement>("[data-side-files-action=refresh]")?.click();
    }
  }
  // Keep failures after the selectable files. The running import owns one row per queued file.
  const showUnreadable = (into: HTMLElement | DocumentFragment, paths: string[]) => {
    for (const path of paths) {
      const row = el("li", "is-failed"), name = el("span", "", path);
      name.title = path;
      row.append(name, el("small", "", uiText.text("workbench.import.drop-unreadable")));
      into.append(row);
    }
  };
  const drawPicked = () => {
    const selection = fileRows(picked);
    showUnreadable(selection, unreadable);
    pickedList.replaceChildren(selection);
    if (kind() !== "online") submit.disabled = !!active || !picked.length;
    status.textContent = picked.length ? uiText.text("workbench.import.count-count-chosen", { count: picked.length }) : "";
    if (unreadable.length) status.textContent += picked.length
      ? "\n" + uiText.text("workbench.import.drop-incomplete")
      : uiText.text("workbench.import.drop-failed");
  };
  const take = (items: PickedFile[], failed: string[] = [], overlapping = false) => {
    const eligible = items.filter(item => wanted(item.path));
    picked = [...picked, ...eligible];
    if (active?.kind === "files") {
      unreadable = [...unreadable, ...failed];
      showUnreadable(pickedList, failed);
      return;
    }
    unreadable = overlapping ? [...unreadable, ...failed] : failed;
    if (active || kind() === "online") return;
    drawPicked();
    if (!eligible.length && !unreadable.length) status.textContent = uiText.text("workbench.import.no-files");
  };
  const switchKind = async () => {
    const online = kind() === "online";
    $("[data-knowledge-import-local]").hidden = online;
    $("[data-knowledge-import-online]").hidden = !online;
    if (online) {
      if (!active) status.textContent = onlineResult;
      if (active?.kind !== "online") await accounts.refresh();
    } else if (!active) drawPicked();
  };
  async function importOnline() {
    const account = accounts.selection();
    if (!account) return;
    const url = address.value.trim();
    const showResult = (value: string) => { onlineResult = value; status.textContent = value; };
    if (!/^https:\/\//u.test(url)) { showResult(uiText.text("workbench.import.enter-document-s-https-url")); return; }
    status.textContent = uiText.text("workbench.import.reading-saving");
    try {
      const saved = await request()<Imported>(base + "/import", {
        body: { ...account, url },
        fallback: uiText.text("workbench.import.online-failed"),
      });
      showResult(importReceipt(saved, saved.reused
        ? uiText.text("workbench.import.document-unchanged", { title: saved.title })
        : uiText.text("workbench.import.document-saved", { title: saved.title })));
    } catch (error) {
      showResult(request().text(error));
      await accounts.refresh();
    }
  }

  submit.addEventListener("click", () => void (kind() === "online"
    ? exclusive("online", importOnline)
    : exclusive("files", batch => runFileImportBatch(base, batch, picked, () => picked, next => { picked = next; }, pickedList, status, drawPicked))));
  cancel.addEventListener("click", () => {
    if (!active) { cancelDrops(); picked = []; unreadable = []; clearResult(); drawPicked(); dialog.close(); return; }
    if (active.kind === "online") { dialog.close(); return; }
    active.phase = "stopping"; controls();
    status.textContent = uiText.text("workbench.import.stopping");
  });
  dialog.querySelectorAll<HTMLInputElement>("input[name=kind]").forEach(input => input.addEventListener("change", () => void switchKind()));
  dialog.querySelectorAll("header [data-knowledge-import-close]").forEach(control => control.addEventListener("click", () => dialog.close()));
  const open = () => { if (!active) status.textContent = ""; dialog.showModal(); void switchKind(); };
  const cancelDrops = bindFileSelection(root, dialog, take, open, () => {
    if (!active && kind() !== "online") status.textContent = uiText.text("workbench.import.drop-failed");
  });
  root.querySelector("[data-knowledge-import-open]")?.addEventListener("click", open);
}
