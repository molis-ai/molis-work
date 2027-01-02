import type { WorkflowPictures, WorkflowSummaryColumn } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPages, createElement, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { OutlineDocument, PptChart } from "../contract.js";
import { DEFAULT_PAGE_SIZE, outlineDocumentKey } from "../outline-helpers.js";
import { slideBoxes } from "../visuals.js";
import { fieldText, pagePath, required, type Failure, type Ppt, type PptPage } from "./page.js";
import { chartNode } from "./visuals.js";

const uiText = globalThis.t;

/** What a picture may weigh as it is sent; a heavier one, or one in a format PowerPoint may not open, is drawn again smaller. */
const PICTURE_BYTES = 4_000_000, PICTURE_SIDE = 1920;
const KEPT_TYPES = new Set(["image/png", "image/jpeg", "image/gif"]);

type Reply = { presentation: Ppt };
type Reading = { readonly title: string; readonly columns: readonly WorkflowSummaryColumn[]; readonly chart: Omit<PptChart, "title"> | null };

interface Picker {
  readonly box: HTMLDialogElement;
  readonly part: <T extends HTMLElement>(selector: string) => T;
  readonly signal: AbortSignal;
  readonly submit: HTMLButtonElement;
  /** Runs what the button does, once at a time; a refusal is said in the window, and the window stays with what was chosen, as it does on "stay". */
  send(work: () => Promise<void | "stay">): Promise<void>;
  fail(error: unknown, words?: string): void;
  /** Says in the window what the page itself found wrong. */
  refuse(words: string): "stay";
  /** Takes back what was said to have gone wrong, when something else is tried. */
  clear(): void;
  settle(): void;
}

/** Opens one of the page's windows. What it reads stops when it closes. */
function openPicker(page: PptPage, name: string, ready: () => boolean): Picker | null {
  const box = page.el.bench.querySelector<HTMLDialogElement>(`[data-ppt-${name}-dialog]`);
  if (!box || box.open) return null;
  page.s.closePicker?.();
  const part = <T extends HTMLElement>(selector: string) => required<T>(box, selector), closing = new AbortController();
  const submit = part<HTMLButtonElement>("[type=submit]"), error = part("[data-ppt-dialog-error]");
  const close = () => {
    if (closing.signal.aborted) return;
    closing.abort();
    delete page.s.closePicker;
    if (box.open) box.close();
  };
  page.s.closePicker = close;
  let sending = false;
  const settle = () => { submit.disabled = sending || !ready(); submit.toggleAttribute("data-loading", sending); };
  const picker: Picker = { box, part, submit, settle, signal: AbortSignal.any([closing.signal, page.host.scope.signal]),
    fail(reason, words = uiText.text("ppt.error.request")) {
      if (picker.signal.aborted || isAbort(reason)) return;
      if (!box.open) { page.showFailure(reason, words); return; }
      error.hidden = false;
      molisWorkRequest.show(error, reason, words);
    },
    refuse(words) { if (!picker.signal.aborted) { error.hidden = false; error.textContent = words; } return "stay"; },
    clear() { error.hidden = true; },
    async send(work) {
      if (sending || !ready() || picker.signal.aborted) return;
      sending = true; error.hidden = true; settle();
      try { if (await work() !== "stay") close(); }
      catch (reason) { picker.fail(reason); }
      finally { sending = false; if (!picker.signal.aborted) settle(); }
    } };
  error.hidden = true;
  box.querySelectorAll<HTMLElement>("[data-ppt-dialog-close]").forEach(node => { node.onclick = close; });
  box.oncancel = close;
  box.onclose = () => { if (!box.open) close(); };
  settle();
  box.showModal();
  return picker;
}

type OfferedPage = Page<OutlineDocument> & { readonly unavailable_reason: string | null };

/** Everything other plugins offer for a choice, read to the end. */
async function offered(page: PptPage, path: string, signal: AbortSignal): Promise<{ readonly items: readonly OutlineDocument[]; readonly reason: string | null }> {
  let reason: string | null = null;
  const items = await collectPages<OutlineDocument, OfferedPage>(
    cursor => page.request("GET", pagePath(page.api + path, DEFAULT_PAGE_SIZE, cursor), undefined, signal),
    {
      signal,
      onPage: payload => {
        if (!payload.unavailable_reason) return;
        reason = payload.unavailable_reason;
        return false;
      },
    },
  );
  return reason ? { items: [], reason } : { items, reason: null };
}

const option = (value: string, text: string): HTMLOptionElement => { const node = document.createElement("option"); node.value = value; node.textContent = text; return node; };
const sourceName = (item: OutlineDocument) => uiText.text("ppt.outline.document-source", { title: item.title || uiText.text("ppt.outline.untitled-doc"), provider: item.provider_title });
const query = (fields: Record<string, string>) => "?" + new URLSearchParams(fields).toString();

// ── A picture ──

const base64Of = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/u, ""));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/**
 * Whether a JPEG is upright only because its EXIF data says to turn it (orientation 2 to 8), as a phone writes one held upright. A browser
 * turns it, a presentation app may not. The EXIF data comes before the picture itself.
 */
async function turned(blob: Blob): Promise<boolean> {
  if (blob.type !== "image/jpeg") return false;
  const view = new DataView(await blob.slice(0, 131_072).arrayBuffer());
  for (let at = 2; at + 4 <= view.byteLength && view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda; at += 2 + view.getUint16(at + 2)) {
    if (view.getUint8(at + 1) !== 0xe1 || at + 18 > view.byteLength || view.getUint32(at + 4) !== 0x45786966) continue;
    const start = at + 10, little = view.getUint16(start) === 0x4949, list = start + view.getUint32(start + 4, little);
    if (list + 2 > view.byteLength) return false;
    for (let entry = list + 2, left = view.getUint16(list, little); left > 0 && entry + 12 <= view.byteLength; entry += 12, left -= 1)
      if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) > 1;
    return false;
  }
  return false;
}

/** The picture as it goes into the deck: untouched when every app shows it alike and it is not too heavy, else drawn again to fit a slide. */
async function prepared(blob: Blob): Promise<string> {
  if (KEPT_TYPES.has(blob.type) && blob.size <= PICTURE_BYTES && !await turned(blob)) return base64Of(blob);
  const bitmap = await createImageBitmap(blob), scale = Math.min(1, PICTURE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("No 2D canvas");
  pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const drawn = (type: string) => new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error("The picture could not be drawn")), type, .9));
  if (blob.type === "image/jpeg") return base64Of(await drawn("image/jpeg"));
  const clear = await drawn("image/png");
  return base64Of(clear.size <= PICTURE_BYTES ? clear : await drawn("image/jpeg"));
}

const bytesOf = (data: string, type: string) => new Blob([Uint8Array.from(atob(data), character => character.charCodeAt(0))], { type });

/** A picture from this computer goes in as it is chosen; one of a document is chosen from what that document holds. */
export async function openPicturePicker(page: PptPage): Promise<void> {
  const slide_id = page.s.slideKey, chosen = { index: -1 }, documents = new Map<string, OutlineDocument>();
  let held: WorkflowPictures["pictures"] = [], reads = 0;
  const picker = openPicker(page, "picture", () => chosen.index >= 0);
  if (!picker) return;
  const { part, signal } = picker, select = part<HTMLSelectElement>("[data-ppt-picture-document]"), list = part("[data-ppt-picture-list]"), note = part("[data-ppt-picture-note]"), file = part<HTMLInputElement>("[data-ppt-picture-file]");
  const say = (text: string) => { note.textContent = text; note.hidden = !text; };
  const put = async (blob: Blob, alt: string): Promise<void | "stay"> => {
    let data_base64: string;
    try { data_base64 = await prepared(blob); } catch { return picker.refuse(uiText.text("ppt.image.file-unreadable")); }
    if (signal.aborted || !picker.box.open) return;
    await page.change(url => page.request<Reply>("POST", url + "/images", { slide_id, data_base64, alt }), signal);
    if (!signal.aborted) page.land(page.el.previewEl.querySelector(".is-current .ppt-picture"));
  };
  const choose = (index: number) => {
    chosen.index = index;
    list.querySelectorAll<HTMLElement>("[role=radio]").forEach((node, at) => { node.setAttribute("aria-checked", String(at === index)); node.tabIndex = at === Math.max(index, 0) ? 0 : -1; });
    picker.settle();
  };
  const show = (pictures: WorkflowPictures["pictures"], linked: number) => {
    held = pictures;
    list.replaceChildren(...pictures.map((picture, index) => {
      const node = document.createElement("button"), image = document.createElement("img"), name = picture.alt || uiText.text("ppt.image.number", { number: index + 1 });
      node.type = "button";
      node.className = "ppt-picture-choice";
      node.setAttribute("role", "radio");
      node.setAttribute("aria-label", name);
      node.title = name;
      image.alt = "";
      image.src = `data:${picture.media_type};base64,${picture.data}`;
      node.append(image);
      node.onclick = () => choose(index);
      return node;
    }));
    say([pictures.length ? "" : uiText.text("ppt.image.none"), linked ? uiText.text("ppt.image.linked", { count: linked }) : ""].filter(Boolean).join(" "));
    choose(pictures.length === 1 ? 0 : -1);
  };
  const readDocument = async () => {
    const document = documents.get(select.value), read = ++reads;
    picker.clear();
    show([], 0);
    if (!document) { say(""); return; }
    say(uiText.text("ppt.outline.loading"));
    try {
      const { pictures, linked } = await page.request<WorkflowPictures>("GET", page.api + "/document-pictures" + query({ page_id: document.id, provider_id: document.page_source.provider_id, capability_id: document.page_source.capability_id }), undefined, signal);
      if (read === reads && !signal.aborted) show(pictures, linked);
    } catch (error) { if (read === reads && !signal.aborted) { say(""); picker.fail(error); } }
  };
  file.value = "";
  part("[data-ppt-picture-computer]").onclick = () => file.click();
  file.onchange = () => {
    const blob = file.files?.[0];
    if (!blob) return;
    // The file is the choice itself: nothing else has to be picked for it.
    chosen.index = 0;
    void picker.send(() => put(blob, "")).finally(() => { if (!signal.aborted) { file.value = ""; choose(-1); } });
  };
  list.onkeydown = event => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step || !held.length) return;
    event.preventDefault();
    const next = (Math.max(chosen.index, 0) + step + held.length) % held.length;
    choose(next);
    list.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };
  part<HTMLFormElement>("form").onsubmit = event => {
    event.preventDefault();
    const picture = held[chosen.index];
    if (picture) void picker.send(() => put(bytesOf(picture.data, picture.media_type), picture.alt));
  };
  show([], 0);
  select.replaceChildren(); select.disabled = true;
  select.onchange = () => void readDocument();
  say(uiText.text("ppt.outline.loading"));
  try {
    const { items, reason } = await offered(page, "/picture-documents", signal);
    if (signal.aborted) return;
    for (const item of items) documents.set(outlineDocumentKey(item), item);
    select.append(option("", uiText.text("ppt.image.choose-document")), ...items.map(item => option(outlineDocumentKey(item), sourceName(item))));
    select.disabled = !items.length;
    say(reason ?? (items.length ? "" : uiText.text("ppt.outline.no-docs")));
  } catch (error) { if (signal.aborted) return; say(""); picker.fail(error, uiText.text("ppt.outline.docs-failed")); }
}

// ── A chart ──

export async function openChartPicker(page: PptPage): Promise<void> {
  const slide_id = page.s.slideKey, current = page.slidesFromEditor().find(({ id }) => id === slide_id)?.chart;
  let reading: Reading | null = null, reads = 0, named = Boolean(current);
  const picker = openPicker(page, "chart", () => Boolean(reading?.chart?.points.length));
  if (!picker) return;
  const { part, signal } = picker, tables = new Map<string, OutlineDocument>();
  const table = part<HTMLSelectElement>("[data-ppt-chart-table]"), group = part<HTMLSelectElement>("[data-ppt-chart-group]"), value = part<HTMLSelectElement>("[data-ppt-chart-value]");
  const name = part<HTMLTextAreaElement>("[data-ppt-chart-name]"), preview = part("[data-ppt-chart-preview]"), note = part("[data-ppt-chart-note]");
  const say = (text: string) => { note.textContent = text; note.hidden = !text; };
  const box = slideBoxes({ chart: current ?? ({} as PptChart) }, false).chart!;
  const draw = () => {
    window.molisFit?.(name);
    preview.replaceChildren();
    const chart = reading?.chart;
    const deck = page.liveRecord();
    // On the deck's own ground: its colors are chosen for each other, not for the window.
    preview.style.background = deck.color_background;
    if (chart?.points.length) preview.append(chartNode({ title: name.value, ...chart }, deck, box));
    picker.settle();
  };
  const columnChoices = (columns: readonly WorkflowSummaryColumn[], wanted: { group?: string; value?: string }) => {
    group.replaceChildren(...columns.map(column => option(column.key, column.title)));
    value.replaceChildren(option("", uiText.text("ppt.chart.rows")), ...columns.filter(column => column.numeric).map(column => option(column.key, uiText.text("ppt.chart.sum", { column: column.title }))));
    group.value = columns.some(({ key }) => key === wanted.group) ? wanted.group! : (columns.find(({ numeric }) => !numeric) ?? columns[0])?.key ?? "";
    value.value = columns.some(({ key, numeric }) => numeric && key === wanted.value) ? wanted.value! : wanted.value === undefined ? columns.find(({ numeric }) => numeric)?.key ?? "" : "";
    group.disabled = value.disabled = !columns.length;
  };
  /** `wanted` when the table is new to the window: its columns are read before one of them is chosen. */
  const read = async (wanted?: { group?: string; value?: string }) => {
    const item = tables.get(table.value), turn = ++reads;
    picker.clear();
    reading = null; draw(); say("");
    if (!item) { columnChoices([], {}); return; }
    const of = { provider_id: item.page_source.provider_id, item_id: item.id }, ask = (more: Record<string, string>) => page.request<Reading>("GET", page.api + "/chart-figures" + query({ ...of, ...more }), undefined, signal);
    say(uiText.text("ppt.chart.reading"));
    try {
      if (wanted) {
        const { columns } = await ask({});
        if (turn !== reads || signal.aborted) return;
        columnChoices(columns, wanted);
        if (!columns.length) { say(uiText.text("ppt.chart.no-columns")); return; }
      }
      const answer = await ask({ group_by: group.value, ...(value.value ? { value: value.value } : {}) });
      if (turn !== reads || signal.aborted) return;
      reading = answer;
      const chart = answer.chart!, rest = chart.points.at(-1)?.rest;
      if (!named) name.value = uiText.text("ppt.chart.default-title", { value: chart.source.value?.title ?? uiText.text("ppt.chart.rows"), group: chart.source.group.title });
      say(!chart.points.length ? uiText.text("ppt.chart.no-rows") : rest ? uiText.text("ppt.chart.rest-note", { count: rest, shown: chart.points.length - 1 }) : "");
      draw();
    } catch (error) { if (turn === reads && !signal.aborted) { say(""); picker.fail(error); } }
  };
  name.value = current?.title ?? "";
  name.oninput = () => { named = true; draw(); };
  table.onchange = () => { named = named && Boolean(name.value); void read({}); };
  group.onchange = value.onchange = () => void read();
  picker.submit.textContent = uiText.text(current ? "ppt.chart.replace-submit" : "ppt.chart.submit");
  part<HTMLFormElement>("form").onsubmit = event => {
    event.preventDefault();
    const chart = reading?.chart;
    if (!chart) return;
    const { source: { table: from, group: by, value: added } } = chart;
    if (!from) return;
    const title = fieldText(name, current?.title ?? "");
    void picker.send(async () => {
      await page.change(url => page.request<Reply>("POST", url + "/charts", { slide_id, provider_id: from.provider_id, item_id: from.item_id, group_by: by.key, value: added?.key ?? null, title }), signal);
      if (signal.aborted) return;
      page.land(page.el.previewEl.querySelector(".is-current .ppt-chart"));
      void page.checkCharts();
    });
  };
  columnChoices([], {});
  table.replaceChildren(); table.disabled = true;
  say(uiText.text("ppt.chart.loading"));
  draw();
  try {
    const { items, reason } = await offered(page, "/chart-tables", signal), keyOf = (provider: string, item: string) => JSON.stringify([provider, item]);
    if (signal.aborted) return;
    for (const item of items) tables.set(keyOf(item.page_source.provider_id, item.id), item);
    const from = current?.source.table, before = from && keyOf(from.provider_id, from.item_id);
    table.append(option("", uiText.text("ppt.chart.choose-table")), ...[...tables].map(([key, item]) => option(key, sourceName(item))));
    table.disabled = !items.length;
    say(reason ?? (items.length ? "" : uiText.text("ppt.chart.no-table")));
    if (current && before && tables.has(before)) { table.value = before; await read({ group: current.source.group.key, value: current.source.value?.key ?? "" }); }
    else if (items.length === 1) { table.selectedIndex = 1; await read({}); }
  } catch (error) { if (signal.aborted) return; say(""); picker.fail(error, uiText.text("ppt.chart.tables-unreadable")); }
}

// ── The final version ──

/**
 * Shows the figures a fixed version is about to keep, and says when a table has newer ones. `pin` keeps the deck only at the version shown:
 * when it changed elsewhere while the window was open, the window shows it as it is now and asks again.
 */
export function openFinal(page: PptPage, id: string, pin: (seen: number, signal: AbortSignal) => Promise<void>): void {
  const picker = openPicker(page, "final", () => true);
  if (!picker) return;
  const { part } = picker, note = part("[data-ppt-final-note]");
  let seen = 0;
  const show = (first: string) => {
    const deck = page.open(), charts = deck.slides.flatMap(({ id, chart }) => chart ? [{ id, chart }] : []), old = charts.filter(({ id }) => page.s.chartStates.get(id) === "changed").length;
    seen = page.s.read?.version ?? deck.version;
    // A deck that lost its charts meanwhile can still be finalized; there are just no figures to speak of.
    part("h2").textContent = uiText.text(charts.length ? "ppt.final.heading" : "ppt.fixed.save");
    note.textContent = [first, old ? uiText.text("ppt.final.old", { count: old }) : ""].filter(Boolean).join(" ");
    note.hidden = !note.textContent;
    part("[data-ppt-final-charts]").replaceChildren(...charts.map(({ chart }) => {
      const frame = createElement("div", "ppt-chart-preview");
      frame.style.background = deck.color_background;
      frame.append(chartNode(chart, deck, slideBoxes({ chart }, false).chart!));
      return frame;
    }));
  };
  show("");
  part<HTMLFormElement>("form").onsubmit = event => {
    event.preventDefault();
    void picker.send(async () => {
      // Another deck took this one's place behind the window: these figures are not that deck's.
      if (page.s.selected?.id !== id) return;
      try { await pin(seen, picker.signal); }
      catch (error) {
        if ((error as Failure).code !== "ppt.seen_changed") throw error;
        await page.refresh({ trigger: "manual", signal: picker.signal });
        if (picker.signal.aborted) return;
        if (page.s.selected?.id !== id) return picker.refuse(uiText.text("ppt.error.not-found"));
        show(uiText.text("ppt.final.changed"));
        return "stay";
      }
    });
  };
}
