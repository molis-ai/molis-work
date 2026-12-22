import { createElement, isAbort, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PptChart, PptChartState, PptImage } from "../contract.js";
import { chartSvg, slideBoxes, CANVAS, type Box, type ChartWords } from "../visuals.js";
import { deckUrl, type Ppt, type PptPage, type Slide } from "./page.js";

const uiText = globalThis.t;

export const chartWords = (): ChartWords => ({ locale: document.documentElement.lang || undefined, blank: uiText.text("ppt.chart.blank"), rows: uiText.text("ppt.chart.rows"),
  rest: count => uiText.text("ppt.chart.rest", { count }) });

const percent = (part: number, whole: number) => `${part / whole * 100}%`;
function placeAt(node: HTMLElement | SVGElement, box: Box): void {
  Object.assign(node.style, { left: percent(box.x, CANVAS.width), top: percent(box.y, CANVAS.height), width: percent(box.width, CANVAS.width), height: percent(box.height, CANVAS.height) });
}

export function chartNode(chart: PptChart, record: Ppt, box: { readonly width: number; readonly height: number }): HTMLElement {
  const node = createElement("div", "ppt-chart");
  node.innerHTML = chartSvg(chart, record, box, chartWords());
  return node;
}

function pictureNode(page: PptPage, record: Ppt, image: PptImage): HTMLImageElement {
  const node = document.createElement("img");
  node.className = "ppt-picture";
  node.alt = image.alt;
  node.width = image.width;
  node.height = image.height;
  const url = page.pictureUrl(record, image);
  if (url) node.src = url;
  return node;
}

/** What is seen on a slide, each thing where the PowerPoint file has it; the words get the room that is left. */
export function drawVisuals(page: PptPage, record: Ppt, slide: Slide, card: HTMLElement, words: HTMLElement | null): void {
  const boxes = slideBoxes(slide, Boolean(words));
  if (!boxes.image && !boxes.chart) return;
  card.classList.add("has-visuals");
  if (words) { words.classList.add("ppt-placed"); placeAt(words, boxes.words); }
  const add = (node: HTMLElement, box: Box) => { node.classList.add("ppt-placed"); placeAt(node, box); card.append(node); };
  if (slide.image && boxes.image) add(pictureNode(page, record, slide.image), boxes.image);
  if (slide.chart && boxes.chart) add(chartNode(slide.chart, record, boxes.chart), boxes.chart);
}

const button = (label: string, data: string, icon = "", look = "mw-btn--secondary"): HTMLButtonElement => {
  const node = document.createElement("button");
  node.type = "button";
  node.className = `mw-btn ${look}`;
  node.dataset[data] = "";
  node.innerHTML = icon ? svgIcon(icon) : "";
  node.append(createElement("span", "", label));
  return node;
};
const iconButton = (label: string, data: string, icon: string): HTMLButtonElement => {
  const node = button(label, data, icon, "mw-btn--ghost mw-btn--icon-only");
  node.querySelector("span")!.remove();
  node.setAttribute("aria-label", label);
  node.title = label;
  return node;
};
function field(label: string, data: string, value: string): HTMLInputElement {
  const node = document.createElement("input");
  node.className = "mw-input";
  node.autocomplete = "off";
  node.dataset[data] = "";
  node.value = value;
  node.setAttribute("aria-label", label);
  node.placeholder = label;
  return node;
}

function chartStatus(chart: PptChart, state: PptChartState | undefined): string {
  const table = chart.source.title || uiText.text("ppt.chart.untitled-table");
  switch (state) {
    case "current": return uiText.text("ppt.chart.current", { table });
    case "changed": return uiText.text("ppt.chart.changed", { table });
    case "missing": return uiText.text("ppt.chart.missing", { table });
    case "stopped": return uiText.text("ppt.chart.stopped", { table });
    case "unread": return uiText.text("ppt.chart.unread", { table });
    default: return uiText.text("ppt.chart.checking", { table });
  }
}

/** The figures on show: what they are of, and when they were read. */
const chartOrigin = ({ source, taken_at }: PptChart): string =>
  [source.group.title, source.value?.title ?? uiText.text("ppt.chart.rows"), uiText.text("ppt.chart.taken", { time: formatDirectoryDate(taken_at, uiText) })].filter(Boolean).join(" · ");

function imagePart(page: PptPage, slide: Slide): HTMLElement {
  const part = createElement("div", "ppt-visual");
  if (!slide.image) { part.append(button(uiText.text("ppt.image.insert"), "pptImagePick", "image")); return part; }
  const row = createElement("div", "ppt-visual-row"), picture = pictureNode(page, page.open(), slide.image);
  row.append(picture, field(uiText.text("ppt.image.alt"), "pptImageAlt", slide.image.alt),
    iconButton(uiText.text("ppt.image.replace"), "pptImagePick", "image"), iconButton(uiText.text("ppt.image.remove"), "pptImageRemove", "x"));
  part.append(row);
  return part;
}

function chartPart(page: PptPage, slide: Slide): HTMLElement {
  const part = createElement("div", "ppt-visual"), { chart } = slide;
  if (!chart) { part.append(button(uiText.text("ppt.chart.insert"), "pptChartPick", "database")); return part; }
  const state = page.s.chartStates.get(slide.id), row = createElement("div", "ppt-visual-row");
  row.append(field(uiText.text("ppt.chart.title"), "pptChartTitle", chart.title),
    iconButton(uiText.text("ppt.chart.replace"), "pptChartPick", "database"), iconButton(uiText.text("ppt.chart.remove"), "pptChartRemove", "x"));
  const line = createElement("div", "ppt-chart-status"), said = createElement("p", "", chartStatus(chart, state));
  line.dataset.pptChartState = state ?? "";
  said.setAttribute("role", "status");
  line.append(said);
  if (state === "changed") line.append(button(uiText.text("ppt.chart.refresh"), "pptChartRefresh", "refresh", "mw-btn--primary mw-btn--sm"));
  if (state === "unread") line.append(button(uiText.text("ppt.chart.check"), "pptChartCheck", "refresh", "mw-btn--secondary mw-btn--sm"));
  part.append(row, createElement("p", "ppt-chart-origin", chartOrigin(chart)), line);
  return part;
}

/** The picture and chart of a slide: what the person sees of them while writing, their bytes, and whether the figures are still the table's. */
export function installVisuals(page: PptPage): void {
  const { el, s } = page;
  /** The open deck's, by picture id: a picture never changes under its id. */
  const urls = new Map<string, string>(), reading = new Map<string, Promise<void>>();
  let deck = "";

  const read = (record: Ppt, image: PptImage): Promise<void> => {
    if (deck !== record.id) { deck = record.id; urls.clear(); reading.clear(); }
    if (urls.has(image.id)) return Promise.resolve();
    const running = reading.get(image.id);
    if (running) return running;
    const run = page.request<{ media_type: string; data_base64: string }>("GET", deckUrl(page, record.id, `/images/${encodeURIComponent(image.id)}`))
      .then(({ media_type, data_base64 }) => { if (deck === record.id) urls.set(image.id, `data:${media_type};base64,${data_base64}`); })
      .finally(() => { if (reading.get(image.id) === run) reading.delete(image.id); });
    reading.set(image.id, run);
    return run;
  };

  page.pictureUrl = (record, image) => {
    const url = deck === record.id ? urls.get(image.id) : undefined;
    if (!url) void read(record, image).then(() => {
      if (s.selected?.id !== record.id) return;
      page.paintView(page.liveRecord());
      el.visualsEl.querySelectorAll<HTMLImageElement>("img.ppt-picture").forEach(node => { if (page.currentSlide()?.image?.id === image.id) node.src = urls.get(image.id)!; });
    }, (error: unknown) => { if (!isAbort(error) && s.selected?.id === record.id) page.showFailure(error, uiText.text("ppt.image.unreadable")); });
    return url ?? "";
  };

  page.picturesReady = async (record) => { await Promise.all(record.slides.flatMap(({ image }) => image ? [read(record, image)] : [])); };

  page.paintVisuals = (slide) => {
    if (!slide) { el.visualsEl.replaceChildren(); return; }
    // Drawn again, the control in use keeps the focus.
    const held = document.activeElement?.closest<HTMLElement>("[data-ppt-visuals] :is(button, input)"), key = held && Object.keys(held.dataset).find(name => name.startsWith("ppt"));
    el.visualsEl.replaceChildren(imagePart(page, slide), chartPart(page, slide));
    if (key) [...el.visualsEl.querySelectorAll<HTMLElement>("button, input")].find(node => key in node.dataset)?.focus({ preventScroll: true });
  };

  let asking = 0;
  page.checkCharts = async () => {
    const asked = s.read, turn = ++asking;
    if (!asked?.slides.some(slide => slide.chart)) return;
    let states: Map<string, PptChartState>;
    try {
      const { charts } = await page.request<{ charts: { slide_id: string; state: PptChartState }[] }>("GET", deckUrl(page, asked.id, "/charts"), undefined, page.host.scope.signal);
      states = new Map(charts.map(({ slide_id, state }) => [slide_id, state]));
    } catch (error) {
      if (isAbort(error)) return;
      states = new Map(asked.slides.flatMap(slide => slide.chart ? [[slide.id, "unread" as const]] : []));
    }
    // Asked again, or changed, while the answer was on its way: the later one says it.
    if (turn !== asking || s.read !== asked) return;
    const before = s.chartStates;
    s.chartStates = states;
    if (JSON.stringify([...before]) === JSON.stringify([...states]) || !s.selected) return;
    page.renderSlideList(s.selected);
    const slide = page.currentSlide();
    if (slide?.chart && before.get(slide.id) !== states.get(slide.id)) page.paintVisuals(page.slidesFromEditor().find(({ id }) => id === slide.id));
  };
  // The table is often beside the deck: coming back to it asks whether the figures still agree.
  const back = () => { if (s.selected && !document.hidden) void page.checkCharts(); };
  el.bench.addEventListener("pointerenter", back);
  window.addEventListener("focus", back, { signal: page.host.scope.signal });
}
