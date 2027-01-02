import { createElement, isAbort, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PptChart, PptChartState, PptImage } from "../contract.js";
import { chartSvg, slideBoxes, CANVAS, type Box, type ChartWords } from "../visuals.js";
import { deckUrl, type Ppt, type PptPage, type Slide } from "./page.js";

const uiText = globalThis.t;

export const chartWords = (): ChartWords => ({
  locale: document.documentElement.lang || undefined,
  blank: uiText.text("ppt.chart.blank"),
  rows: uiText.text("ppt.chart.rows"),
  rest: count => uiText.text("ppt.chart.rest", { count }),
  list: items => globalThis.format.list.text(items),
  summary: (title, items) => uiText.text("ppt.chart.summary", { title, items }),
});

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
  node.dataset.pptPicture = image.id;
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
  const table = chart.source.table?.title || uiText.text("ppt.chart.untitled-table");
  switch (state) {
    case "current": return uiText.text("ppt.chart.current", { table });
    case "changed": return uiText.text("ppt.chart.changed", { table });
    case "missing": return uiText.text("ppt.chart.missing", { table });
    case "stopped": return uiText.text("ppt.chart.stopped", { table });
    case "unread": return uiText.text("ppt.chart.unread", { table });
    case "detached": return uiText.text("ppt.chart.detached");
    default: return uiText.text("ppt.chart.checking", { table });
  }
}

/** The figures on show: what they are of, and when they were read. */
const chartOrigin = ({ source, taken_at }: PptChart): string =>
  [source.group.title, source.value?.title ?? uiText.text("ppt.chart.rows"), uiText.text("ppt.chart.taken", { time: formatDirectoryDate(taken_at, uiText) })].filter(Boolean).join(" · ");

function imagePart(page: PptPage, slide: Slide): HTMLElement {
  const part = createElement("div", "ppt-visual");
  if (!slide.image) return part;
  const row = createElement("div", "ppt-visual-row"), picture = pictureNode(page, page.open(), slide.image);
  row.append(picture, field(uiText.text("ppt.image.alt"), "pptImageAlt", slide.image.alt),
    iconButton(uiText.text("ppt.image.remove"), "pptImageRemove", "trash"), iconButton(uiText.text("ppt.dialog.done"), "pptImageDone", "check"));
  part.append(row);
  return part;
}

function chartPart(page: PptPage, slide: Slide): HTMLElement {
  const part = createElement("div", "ppt-visual"), { chart } = slide;
  if (!chart) return part;
  const row = createElement("div", "ppt-visual-row");
  row.append(field(uiText.text("ppt.chart.title"), "pptChartTitle", chart.title),
    iconButton(uiText.text("ppt.chart.remove"), "pptChartRemove", "trash"));
  part.append(row, createElement("p", "ppt-chart-origin", chartOrigin(chart)), chartLine(chart, page.s.chartStates.get(slide.id)));
  return part;
}

/** Whether the figures are still the table's, and what can be done when they are not. */
function chartLine(chart: PptChart, state: PptChartState | undefined): HTMLElement {
  const line = createElement("div", "ppt-chart-status"), said = createElement("p", "", chartStatus(chart, state));
  line.dataset.pptChartState = state ?? "";
  said.setAttribute("role", "status");
  line.append(said);
  if (state === "changed") line.append(button(uiText.text("ppt.chart.refresh"), "pptChartRefresh", "refresh", "mw-btn--primary mw-btn--sm"));
  if (state === "unread") line.append(button(uiText.text("ppt.chart.check"), "pptChartCheck", "refresh", "mw-btn--secondary mw-btn--sm"));
  return line;
}

/** The picture and chart of a slide: what the person sees of them while writing, their bytes, and whether the figures are still the table's. */
export function installVisuals(page: PptPage): void {
  const { el, s } = page;
  /** The open deck's, by picture id: a picture never changes under its id. */
  const urls = new Map<string, string>(), reading = new Map<string, Promise<void>>();
  /** Pictures that could not be read, by the opening of the deck they failed in: that one does not ask for them at every keystroke. */
  const failed = new Map<string, number>();
  let deck = "";

  /** Reads a picture's bytes once, however many places show it, and gives them to those places. Nothing else is drawn again. */
  const read = (record: Ppt, image: PptImage): Promise<void> => {
    if (deck !== record.id) { deck = record.id; urls.clear(); reading.clear(); failed.clear(); }
    if (urls.has(image.id)) return Promise.resolve();
    const running = reading.get(image.id);
    if (running) return running;
    const run = page.request<{ media_type: string; data_base64: string }>("GET", deckUrl(page, record.id, `/images/${encodeURIComponent(image.id)}`)).then(({ media_type, data_base64 }) => {
      if (deck !== record.id) return;
      const url = `data:${media_type};base64,${data_base64}`;
      urls.set(image.id, url);
      el.workspace.querySelectorAll<HTMLImageElement>(`img[data-ppt-picture="${CSS.escape(image.id)}"]`).forEach(node => { node.src = url; });
    }).finally(() => { if (reading.get(image.id) === run) reading.delete(image.id); });
    reading.set(image.id, run);
    return run;
  };

  /** A picture for the open deck. One that cannot be read says so, and reading again asks for all that could not be. */
  const fetchPicture = (record: Ppt, image: PptImage): void => {
    read(record, image).catch((error: unknown) => {
      if (isAbort(error) || s.selected?.id !== record.id) return;
      failed.set(image.id, s.editorSeq);
      page.showFailure(error, { retry: () => {
        const open = s.selected;
        if (open?.id !== record.id) return;
        const images = open.slides.flatMap(slide => slide.image && failed.has(slide.image.id) ? [slide.image] : []);
        failed.clear();
        page.showNote("");
        for (const one of images) fetchPicture(open, one);
      } });
    });
  };

  page.pictureUrl = (record, image) => {
    const url = deck === record.id ? urls.get(image.id) : undefined;
    const asked = deck === record.id && (reading.has(image.id) || failed.get(image.id) === s.editorSeq);
    if (!url && !asked) fetchPicture(record, image);
    return url ?? "";
  };

  page.picturesReady = async (record) => { await Promise.all(record.slides.flatMap(({ image }) => image ? [read(record, image)] : [])); };

  page.paintVisuals = (slide) => {
    if (!slide) { el.visualsEl.replaceChildren(); return; }
    // Drawn again, the control in use keeps the focus.
    const held = document.activeElement?.closest<HTMLElement>("[data-ppt-visuals] :is(button, input)"), key = held && Object.keys(held.dataset).find(name => name.startsWith("ppt"));
    const image = imagePart(page, slide);
    image.hidden = !held?.closest("[data-ppt-image-alt]");
    el.visualsEl.replaceChildren(image, chartPart(page, slide));
    el.workspace.querySelector<HTMLElement>("[data-ppt-image-pick]")!.title = slide.image ? uiText.text("ppt.image.replace") : uiText.text("ppt.image.insert");
    el.workspace.querySelector<HTMLElement>("[data-ppt-chart-pick]")!.title = slide.chart ? uiText.text("ppt.chart.replace") : uiText.text("ppt.chart.insert");
    if (key) [...el.visualsEl.querySelectorAll<HTMLElement>("button, input")].find(node => key in node.dataset)?.focus({ preventScroll: true });
  };

  const figures = (slide: Slide | undefined) => JSON.stringify(slide?.chart ? [slide.chart.points, slide.chart.total, slide.chart.source] : null);
  const chartsOf = (record: Ppt | null) => record?.slides.filter(slide => slide.chart) ?? [];
  /** Shows what is known of each chart; one that has gone takes its mark along. */
  const settle = (states: ReadonlyMap<string, PptChartState>) => {
    const before = s.chartStates;
    s.chartStates = states;
    if (JSON.stringify([...before]) === JSON.stringify([...states]) || !s.selected) return;
    page.renderSlideList(s.selected);
    const slide = page.currentSlide();
    // Only the line that says it: the title beside it may be being typed in.
    if (slide?.chart && before.get(slide.id) !== states.get(slide.id)) el.visualsEl.querySelector("[data-ppt-chart-state]")?.replaceWith(chartLine(slide.chart, states.get(slide.id)));
  };
  let running: { readonly of: Ppt; readonly done: Promise<void> } | null = null;
  const check = async (asked: Ppt): Promise<void> => {
    let states: Map<string, PptChartState>;
    try {
      const { charts } = await page.request<{ charts: { slide_id: string; state: PptChartState }[] }>("GET", deckUrl(page, asked.id, "/charts"), undefined, page.host.scope.signal);
      states = new Map(charts.map(({ slide_id, state }) => [slide_id, state]));
    } catch (error) {
      if (isAbort(error)) return;
      states = new Map(chartsOf(asked).map(slide => [slide.id, "unread" as const]));
    }
    const now = s.read;
    if (now?.id !== asked.id || running?.of !== asked) return;
    running = null;
    // A save that landed meanwhile changes the deck, not what was said of a chart it left alone. One it did change is asked about again.
    const still = chartsOf(now).filter(slide => states.has(slide.id) && figures(slide) === figures(asked.slides.find(({ id }) => id === slide.id)));
    settle(new Map(still.map(slide => [slide.id, states.get(slide.id)!])));
    if (now !== asked && still.length < chartsOf(now).length) await page.checkCharts();
  };
  page.checkCharts = () => {
    const asked = s.read;
    if (!asked || !chartsOf(asked).length) { running = null; settle(new Map()); return Promise.resolve(); }
    // The pointer comes and goes: one question about the same deck is out at a time.
    if (running?.of === asked) return running.done;
    const done = check(asked);
    running = { of: asked, done };
    return done;
  };
  // The table is often beside the deck: coming back to it asks whether the figures still agree.
  const back = () => { if (s.selected && !document.hidden) void page.checkCharts(); };
  el.bench.addEventListener("pointerenter", back);
  window.addEventListener("focus", back, { signal: page.host.scope.signal });
}
