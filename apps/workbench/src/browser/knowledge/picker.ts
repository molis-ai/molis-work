import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { KnowledgeCard, KnowledgeCardsResponse, KnowledgeGlobResponse, KnowledgeSearchResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { isSkippedFolder, materialTypeOf } from "@molis-ai/molis-work-contracts/services/materials";
import type { ArtifactDocumentSourceOffer, ArtifactImportResult as Imported } from "@molis-ai/molis-work-module-artifacts";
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
  query.type = "search"; query.placeholder = uiText.text("workbench.picker.find-title-content"); query.setAttribute("aria-label", uiText.text("workbench.picker.find-knowledge")); query.dataset.knowledgePickerQuery = "";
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
  confirm.addEventListener("click", () => { on.confirm(); box.close(); });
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
function rowItem(row: Row, checked: boolean, change: (box: HTMLInputElement) => void, open: (() => void) | null): HTMLLIElement {
  const uiText = globalThis.t;
  const item = el("li", "knowledge-picker-row"), label = el("label"), box = el("input", "mw-check"), copy = el("span", "knowledge-picker-copy");
  box.type = "checkbox"; box.checked = checked;
  box.addEventListener("change", () => change(box));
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

async function fetchPickerRows(base: string, files: boolean, text: string): Promise<{ rows: Row[]; notice: SearchNotice | null }> {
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
  const listed = await request()<KnowledgeCardsResponse>(base + "/overview?view=cards");
  return {
    rows: listed.cards.filter(card => !card.excluded && card.state !== "missing")
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "")).map(card => rowOf(card, card.brief)),
    notice: listed.listing ? knowledgeSearchNotice("indexing")
      : listed.total > listed.cards.length ? { text: globalThis.t.text("workbench.picker.first-page") } : null,
  };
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
  let rows: Row[] = [], complete = false, lastQueryKey = "";
  const chosen = new Map<string, Picked>();
  /** The live reference a listed folder file was taken as, by its id. */
  const fileRefs = new Map<string, string>();
  /** Ticked files still being read for this request: the choice is whole only once each is in it or refused. */
  let reading = 0;
  const prefix = () => document.body.dataset.routePrefix || "";
  const $ = <T extends HTMLElement>(name: string) => dialog!.querySelector<T>(`[data-knowledge-picker-${name}]`)!;
  const answer = (outcome: Outcome, items: Picked[] = []) => {
    if (!asked) return;
    const id = asked.request_id;
    asked = null;
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", { detail: { request_id: id, outcome, items } }));
  };
  const hidePreview = () => { viewing = ""; reader?.close(); dialog?.classList.remove("has-preview"); const pane = dialog?.querySelector<HTMLElement>("[data-knowledge-picker-preview]"); if (pane) pane.hidden = true; };
  const feedback = (text: string) => {
    $("feedback").setAttribute("role", "status");
    $("feedback").textContent = text;
  };
  const choose = (item: Picked): boolean => {
    const max = asked?.max, key = keyOf(item.ref);
    if (!chosen.has(key) && max !== undefined && chosen.size >= max) { feedback(uiText.text("workbench.picker.up-count-count-time", { count: max })); return false; }
    feedback(""); chosen.set(key, item); paintChosen(); return true;
  };
  const isChosen = (row: Row) => row.ref ? chosen.has(keyOf(row.ref)) : chosen.has(fileRefs.get(row.file!) ?? "");

  async function show(row: Row): Promise<void> {
    const kit = globalThis.molisWorkMaterials;
    if (!kit || !row.file || !dialog) return;
    const pane = $("preview"), body = $("preview-body"), id = row.file, ticket = viewing = id;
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
      if (viewing !== ticket) return;
      if (!await reader.open({ item: { subject: { kind: FILE, id }, title: row.title }, file, isCurrent: () => viewing === ticket })) body.replaceChildren(el("p", "side-files-note", uiText.text("workbench.picker.file-cant-previewed")));
      body.focus();
    } catch (error) { if (viewing === ticket) { body.replaceChildren(); request().show(body, error); } }
  }

  function reloadButton(label: string) {
    const btn = button(label, "mw-btn--secondary");
    btn.addEventListener("click", () => void load());
    $("status").append(" ", btn);
  }

  async function load(): Promise<void> {
    clearTimeout(timer);
    const ticket = ++seq, text = $<HTMLInputElement>("query").value.trim(), files = $<HTMLSelectElement>("kind").value === "files";
    const queryKey = `${files ? "files" : "pieces"}:${text}`, status = $("status");
    complete = false; feedback("");
    if (queryKey !== lastQueryKey) rows = [];
    status.setAttribute("role", "status");
    status.textContent = uiText.text("workbench.picker.searching");
    draw(rows);
    try {
      const { rows: nextRows, notice } = await fetchPickerRows(prefix() + "/api/knowledge", files, text);
      if (ticket !== seq) return;
      complete = !notice; lastQueryKey = queryKey; rows = nextRows;
      status.textContent = notice?.text ?? "";
      if (notice?.refresh) reloadButton(uiText.text("workbench.side-panel-files.refresh-list"));
      const source = $<HTMLSelectElement>("source"), was = source.value;
      source.replaceChildren(new Option(uiText.text("workbench.picker.all-sources"), ""), ...[...new Set(rows.map(row => row.plugin_title))].sort().map(title => new Option(title, title)));
      source.value = [...source.options].some(option => option.value === was) ? was : "";
      draw(rows);
    } catch (error) {
      if (ticket !== seq) return;
      status.setAttribute("role", "alert");
      request().show(status, error, uiText.text("common.request-client.can-t-do-that-right-now-try-again"), { retry: () => void load() });
      if (!stepOf(error)) reloadButton(uiText.text("common.control.retry"));
    }
  }

  async function takeFile(row: Row, box: HTMLInputElement): Promise<void> {
    const owner = asked;
    box.disabled = true; reading += 1; paintChosen();
    try {
      const read = await request()<{ read_revision: string; title: string }>(prefix() + "/api/materials/read",
        { body: { ref: { subject: { kind: FILE, id: row.file }, pin: { mode: "current", read_revision: "size:0" } }, mode: "head" }, fallback: uiText.text("workbench.side-panel-files.file-could-not-be-read") });
      if (!owner || asked !== owner) return;
      const ref: MaterialRef = { subject: { kind: FILE, id: row.file! }, pin: { mode: "current", read_revision: read.read_revision } };
      if (choose({ ref, title: row.title })) fileRefs.set(row.file!, keyOf(ref)); else box.checked = false;
    } catch (error) { if (owner && asked === owner) { box.checked = false; $("feedback").setAttribute("role", "alert"); request().show($("feedback"), error); } }
    finally { box.disabled = false; if (asked === owner) { reading -= 1; paintChosen(); } }
  }

  const tick = (row: Row, box: HTMLInputElement) => {
    if (!box.checked) { feedback(""); chosen.delete(row.ref ? keyOf(row.ref) : fileRefs.get(row.file!) ?? ""); paintChosen(); return; }
    if (row.ref) { if (!choose({ ref: row.ref, title: row.title })) box.checked = false; return; }
    void takeFile(row, box);
  };
  function draw(all: Row[]): void {
    const source = $<HTMLSelectElement>("source").value, kit = globalThis.molisWorkMaterials;
    const shown = all.filter(row => !source || row.plugin_title === source);
    $("list").replaceChildren(...shown.map(row => rowItem(row, isChosen(row), box => tick(row, box), row.file && kit ? () => void show(row) : null)));
    if (complete && !shown.length) $("list").append(el("li", "knowledge-picker-empty", uiText.text("workbench.picker.nothing-found")));
    paintChosen();
  }
  function paintChosen(): void {
    $("chosen").replaceChildren(...[...chosen].map(([key, item]) => chosenItem(item, () => {
      feedback(""); chosen.delete(key); for (const [file, ref] of fileRefs) if (ref === key) fileRefs.delete(file); draw(rows);
    })));
    $("count").textContent = chosen.size ? uiText.text("workbench.picker.count-selected", { count: chosen.size }) : "";
    $<HTMLButtonElement>("confirm").disabled = reading > 0 || (!chosen.size && !asked?.selected?.length) || (asked?.max !== undefined && chosen.size > asked.max);
  }

  document.addEventListener("molis-work:knowledge-pick", event => {
    const detail = (event as CustomEvent<PickRequest>).detail;
    if (!detail?.request_id || detail.signal?.aborted) return;
    answer("cancelled");
    if (!prefix()) { asked = detail; answer("unavailable"); return; }
    dialog ??= buildDialog({
      confirm: () => {
        const first = dialog?.querySelector<HTMLElement>("[data-knowledge-picker-chosen] li"), box = first?.getBoundingClientRect(), picked = [...chosen.values()];
        lastPicked = box && picked.length ? { rect: { x: box.left, y: box.top, width: box.width, height: box.height }, layout: "chip", title: picked[0]!.title, icon: "file" } : null;
        answer("confirmed", picked);
      },
      closed: () => { clearTimeout(timer); answer("cancelled"); seq++; hidePreview(); },
      typed: () => { seq++; clearTimeout(timer); timer = window.setTimeout(() => void load(), 250); },
      kind: () => void load(), source: () => draw(rows),
      back: () => { const was = viewing; hidePreview(); dialog?.querySelector<HTMLElement>(`[data-knowledge-picker-open="${CSS.escape(was)}"]`)?.focus(); },
    });
    asked = detail; rows = []; lastQueryKey = ""; reading = 0;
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
interface ImportSources { sources?: Record<string, boolean>; offered: ArtifactDocumentSourceOffer[]; connections: Array<{ connection_id: string; service_id: string; display_name: string; state: string }> }
type ImportBatch = { kind: "files" | "online"; phase: "running" | "stopping" };

const wanted = (path: string) => !path.split("/").some((segment, index, all) => index < all.length - 1 ? isSkippedFolder(segment) : segment.startsWith("."));

async function dropped(items: DataTransferItemList): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (!wanted(prefix + entry.name + (entry.isDirectory ? "/" : ""))) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      out.push({ file, path: prefix + file.name });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, prefix + entry.name + "/");
    }
  };
  const roots = [...items].map(item => item.webkitGetAsEntry()).filter((entry): entry is FileSystemEntry => entry !== null);
  for (const entry of roots) await walk(entry, "");
  return out;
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
const importWarning = (saved: Imported) => saved.warnings[0] === undefined ? undefined : globalThis.say.text(saved.warnings[0]);
function offerProblemText(problem: NonNullable<ArtifactDocumentSourceOffer["problem"]>): string {
  if (problem.text_key) return globalThis.t.text(problem.text_key);
  return globalThis.t.text("common.error.unavailable");
}

function bindFileSelection(root: HTMLElement, dialog: HTMLDialogElement, take: (items: PickedFile[]) => void, open: () => void): void {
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
      void dropped(event.dataTransfer.items).then(take).catch(() => undefined);
    });
  };
  accept($("[data-knowledge-import-drop]"), false);
  const browse = root.querySelector<HTMLElement>("[data-side-files-browse]");
  if (browse) accept(browse, true);
}

function showChoices(field: HTMLSelectElement, options: HTMLOptionElement[], selected: string | undefined, prompt: string): void {
  // Only undefined allows the browser to choose the first option. A missing choice must be made again.
  const kept = options.find(option => option.value === selected);
  if (!kept && options.length && selected !== undefined) options.unshift(new Option(prompt, ""));
  field.replaceChildren(...options);
  if (kept) field.value = kept.value;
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
  const failedText = () => uiText.text("workbench.import.import-failed-check-file-link-document-permissions-connector");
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
      note(mark, saved.reused ? uiText.text("workbench.import.unchanged") : importWarning(saved) ?? uiText.text("workbench.import.imported"));
    } catch (error) {
      failed += 1;
      rows[index]?.classList.add("is-failed");
      note(mark, request().text(error));
    }
  }
  const latest = getPicked();
  // Keep the unattempted tail ahead of failures, so a rejected batch cannot block later files forever.
  const remainingAll = [...queue.slice(attempted), ...latest.slice(queue.length), ...queue.slice(0, attempted).filter(item => !imported.has(item))];
  setPicked(remainingAll);
  const result = failed ? uiText.text("workbench.import.done-imported-failed-not-imported-reasons-above", { done, failed }) : uiText.text("workbench.import.done-imported-organizing-now", { done });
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
  const source = $<HTMLSelectElement>("[data-knowledge-import-source]"), account = $<HTMLSelectElement>("[data-knowledge-import-connection]");
  const address = $<HTMLInputElement>("[data-knowledge-import-url]"), note = $("[data-knowledge-import-connection-note]");
  let picked: PickedFile[] = [], active: ImportBatch | null = null, sources: ImportSources | undefined, reading = 0;
  let sourceDisabled = true, accountDisabled = true;
  const kind = () => (dialog.querySelector<HTMLInputElement>("input[name=kind]:checked")?.value ?? "files");
  const controls = () => {
    const busy = active !== null;
    source.disabled = busy || sourceDisabled;
    account.disabled = busy || accountDisabled;
    address.disabled = busy;
    dialog.querySelectorAll<HTMLInputElement>("input[name=kind]").forEach(input => { input.disabled = busy; });
    const retry = note.querySelector?.<HTMLButtonElement>("[data-molis-failure-step='retry'], [data-knowledge-import-retry]");
    if (retry) retry.disabled = busy;
    submit.disabled = busy || (kind() === "online" ? accountDisabled || !account.value : !picked.length);
    cancel.disabled = active?.phase === "stopping";
    cancel.textContent = uiText.text(active ? active.kind === "online" ? "workbench.import.hide" : "workbench.import.stop-remaining" : "common.control.cancel");
    if (active) dialog.setAttribute("aria-busy", "true"); else dialog.removeAttribute("aria-busy");
  };
  async function exclusive(batchKind: ImportBatch["kind"], run: (batch: ImportBatch) => Promise<void>) {
    if (active) return;
    const batch: ImportBatch = { kind: batchKind, phase: "running" };
    active = batch; controls();
    try { await run(batch); }
    finally { active = null; controls(); root.querySelector<HTMLButtonElement>("[data-side-files-action=refresh]")?.click(); }
  }
  const drawPicked = () => {
    const selection = document.createDocumentFragment();
    for (const item of picked) { const row = el("li"); row.append(el("span", "", item.path), el("small")); selection.append(row); }
    pickedList.replaceChildren(selection);
    if (kind() !== "online") submit.disabled = !!active || !picked.length;
    status.textContent = picked.length ? uiText.text("workbench.import.count-count-chosen", { count: picked.length }) : "";
  };
  const take = (items: PickedFile[]) => { picked = [...picked, ...items.filter(item => wanted(item.path))]; if (!active) drawPicked(); };
  const switchKind = () => {
    const online = kind() === "online";
    $("[data-knowledge-import-local]").hidden = online;
    $("[data-knowledge-import-online]").hidden = !online;
    if (online && active?.kind !== "online") void connections();
    if (!online && !active) drawPicked();
  };
  function showAccounts(previous?: string) {
    const offer = sources?.offered.find(item => item.source === source.value), problem = offer?.problem;
    const rows = !sources || !offer || problem ? [] : sources.connections.filter(row => row.service_id === offer.service_id && row.state === "connected");
    showChoices(account, rows.map(row => new Option(row.display_name, row.connection_id)),
      previous ?? (rows.length > 1 ? "" : undefined), uiText.text("common.connection-slot.choose-account-connection"));
    accountDisabled = !offer || !rows.length || sources?.sources?.[offer.source] === false;
    note.textContent = problem ? offerProblemText(problem)
      : !offer && sources?.offered.length ? ""
      : !offer || (rows.length && accountDisabled) ? uiText.text("common.error.unavailable")
      : rows.length ? uiText.text("workbench.import.document-read-account-needs-read-access")
      : uiText.text("workbench.import.document-tool-not-connected-yet-connect-capabilities-connections");
    controls();
  }
  async function connections() {
    const turn = ++reading;
    sourceDisabled = accountDisabled = true; note.textContent = ""; controls();
    try {
      const next = await request()<ImportSources>(base + "/import/sources");
      if (turn !== reading) return;
      const prior = sources?.offered.find(item => item.source === source.value);
      const same = prior && next.offered.find(item => item.source === prior.source && item.plugin_id === prior.plugin_id && item.service_id === prior.service_id);
      showChoices(source, next.offered.map(item => new Option(globalThis.say.text(item.label_ref), item.source)),
        sources ? same?.source ?? "" : undefined, uiText.text("workbench.artifacts.error.source-required"));
      sources = next;
      sourceDisabled = !next.offered.length;
      showAccounts(same ? account.value : undefined);
    } catch (error) {
      if (turn !== reading) return;
      const fallback = uiText.text("workbench.import.connection-state-cannot-be-loaded");
      if (typeof request().show === "function") request().show(note, error, fallback, { retry: () => void connections() });
      else note.textContent = request().text(error, fallback);
      if (!note.querySelector?.("[data-molis-failure-step='retry']")) {
        const retry = button(uiText.text("common.control.retry"), "mw-btn--secondary");
        retry.dataset.knowledgeImportRetry = "";
        retry.addEventListener("click", () => void connections());
        note.append?.(" ", retry);
      }
      controls();
    }
  }
  async function importOnline() {
    const url = address.value.trim();
    if (!/^https:\/\//u.test(url)) { status.textContent = uiText.text("workbench.import.enter-document-s-https-url"); return; }
    status.textContent = uiText.text("workbench.import.reading-saving");
    try {
      const saved = await request()<Imported>(base + "/import", {
        body: { source: source.value, url, connection_id: account.value },
        fallback: uiText.text("workbench.import.import-failed-check-file-link-document-permissions-connector"),
      });
      status.textContent = uiText.text("workbench.import.imported-title-organizing-now", { title: saved.title });
    } catch (error) { status.textContent = request().text(error); await connections(); }
  }

  submit.addEventListener("click", () => void (kind() === "online"
    ? exclusive("online", importOnline)
    : exclusive("files", batch => runFileImportBatch(base, batch, picked, () => picked, next => { picked = next; }, pickedList, status, drawPicked))));
  cancel.addEventListener("click", () => {
    if (!active) { picked = []; drawPicked(); dialog.close(); return; }
    if (active.kind === "online") { dialog.close(); return; }
    active.phase = "stopping"; controls();
    status.textContent = uiText.text("workbench.import.stopping");
  });
  const clearResult = () => { if (!active) status.textContent = ""; };
  dialog.querySelectorAll<HTMLInputElement>("input[name=kind]").forEach(input => input.addEventListener("change", () => { clearResult(); switchKind(); }));
  source.addEventListener("change", () => { clearResult(); showAccounts(); });
  account.addEventListener("change", () => { clearResult(); controls(); });
  address.addEventListener("input", clearResult);
  dialog.querySelectorAll("header [data-knowledge-import-close]").forEach(control => control.addEventListener("click", () => dialog.close()));
  const open = () => { dialog.showModal(); switchKind(); };
  bindFileSelection(root, dialog, take, open);
  root.querySelector("[data-knowledge-import-open]")?.addEventListener("click", open);
}
