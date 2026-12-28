import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PptChart, PptChartPoint, PptSlide } from "./contract.js";

/**
 * Where a slide's words, picture and chart stand, and what a chart is made of. The preview, the presenting stage, the printed page and the
 * PowerPoint file all draw from here, so a file shows what the person saw.
 */
export const CANVAS = { width: 960, height: 540 } as const;

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
const BODY: Box = { x: 66, y: 144, width: 828, height: 342 };
const GAP = 32, WORDS_WIDTH = 340;

export interface SlideBoxes { readonly words: Box; readonly image: Box | null; readonly chart: Box | null }

/** The body of a slide under its title: words on the left when there are any, what is seen beside them or across the whole width. */
export function slideBoxes(slide: Pick<PptSlide, "chart"> & { readonly image?: { readonly width: number; readonly height: number } }, hasWords: boolean): SlideBoxes {
  if (!slide.image && !slide.chart) return { words: BODY, image: null, chart: null };
  const left = hasWords ? WORDS_WIDTH + GAP : 0, seen: Box = { ...BODY, x: BODY.x + left, width: BODY.width - left };
  const words = { ...BODY, width: hasWords ? WORDS_WIDTH : BODY.width };
  if (!slide.image) return { words, image: null, chart: seen };
  if (!slide.chart) return { words, image: within(seen, slide.image), chart: null };
  if (hasWords) {
    const top = Math.round((seen.height - GAP / 2) * .42), below = top + GAP / 2;
    return { words, image: within({ ...seen, height: top }, slide.image), chart: { ...seen, y: seen.y + below, height: seen.height - below } };
  }
  const half = (seen.width - GAP) / 2;
  return { words, image: within({ ...seen, width: half }, slide.image), chart: { ...seen, x: seen.x + half + GAP, width: half } };
}

/** The largest size a picture has inside a box without being cut or stretched, in its middle. */
function within(box: Box, { width, height }: { readonly width: number; readonly height: number }): Box {
  const scale = Math.min(box.width / width, box.height / height), w = width * scale, h = height * scale;
  return { x: box.x + (box.width - w) / 2, y: box.y + (box.height - h) / 2, width: w, height: h };
}

export type Tone = "strong" | "soft" | "text" | "quiet";
export type ChartMark = Box & ({ readonly kind: "bar"; readonly tone: Tone }
  | { readonly kind: "text"; readonly tone: Tone; readonly text: string; readonly size: number; readonly bold?: boolean; readonly align: "start" | "middle" | "end" });

/** What a chart says in the reader's language. */
export interface ChartWords {
  readonly locale: string | undefined;
  /** The bar that stands for several further values. */
  rest(count: number): string;
  /** A group whose cell is empty. */
  readonly blank: string;
  /** What is counted when no column is added up. */
  readonly rows: string;
}

/** A valid table decimal compared as written, even beyond what a floating-point number can distinguish. */
export function chartNumber(value: string | null) {
  if (value === null) return null;
  const [mantissa, power] = value.toLowerCase().split("e"), [whole, fraction = ""] = mantissa!.replace(/^[+-]/u, "").split(".");
  const all = (whole ?? "") + fraction, digits = all.replace(/^0+/u, "");
  const exponent = digits.length - fraction.length + Number(power ?? 0);
  return { sign: !digits ? 0 : value.startsWith("-") ? -1 : 1, digits: digits.replace(/0+$/u, ""), exponent };
}
type Figure = ReturnType<typeof chartNumber>;
export function compareFigures(a: Figure, b: Figure): number {
  if (!a || !b) return a ? 1 : b ? -1 : 0;
  if (a.sign !== b.sign) return a.sign - b.sign;
  return a.sign * (a.exponent - b.exponent || (a.digits > b.digits ? 1 : a.digits < b.digits ? -1 : 0));
}

export function chartFigure(value: string | null, { locale }: ChartWords): string {
  const figure = chartNumber(value);
  if (value === null || !figure) return "—";
  // Preserve the source digits if formatting would show infinity or round a real value to zero.
  if (!Number.isFinite(Number(value)) || figure.digits.length - figure.exponent > 20) return value;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(value as unknown as number);
}
export const chartLabel = (point: PptChartPoint, words: ChartWords): string => point.rest ? words.rest(point.rest) : point.label.trim() || words.blank;
/** What the bars measure and what they come to: 「人数 · 206」. */
export const chartMeasure = (chart: PptChart, words: ChartWords): string => [chart.source.value?.title ?? words.rows, chartFigure(chart.total, words)].filter(Boolean).join(" · ");
/** The whole chart in words, for a reader who does not see it. */
export const chartSentence = (chart: PptChart, words: ChartWords): string =>
  `${chart.title.trim() ? `${chart.title}: ` : ""}${chart.points.map(point => `${chartLabel(point, words)} ${chartFigure(point.value, words)}`).join(", ")}`;

/** About how wide a text is: a full-width character takes one em, any other a little over half. */
const widthOf = (text: string, size: number): number => [...text].reduce((sum, character) => sum + (character.codePointAt(0)! >= 0x2e80 ? 1 : .58), 0) * size;

/** The start of a text that fits, marked where it goes on; the whole of it is in the chart's sentence. */
function fitted(text: string, size: number, width: number): string {
  if (widthOf(text, size) <= width) return text;
  let used = widthOf("…", size), prefix = "";
  for (const character of text) {
    used += widthOf(character, size);
    if (used > width) break;
    prefix += character;
  }
  return prefix.trimEnd() + "…";
}

const SIZE = { title: 22, measure: 16, label: 16 } as const;

/** A chart as rectangles and lines of text in a box that starts at 0, 0. A few short names stand under columns; more or longer ones beside rows. */
export function chartMarks(chart: PptChart, box: { readonly width: number; readonly height: number }, words: ChartWords): ChartMark[] {
  const { width, height } = box, head = 62, area = height - head;
  const text = (value: string, at: Box, more: { tone?: Tone; size?: number; bold?: boolean; align?: "start" | "middle" | "end" } = {}): ChartMark => {
    const size = more.size ?? SIZE.label;
    return { kind: "text", ...at, tone: more.tone ?? "text", text: fitted(value, size, at.width), size, bold: more.bold, align: more.align ?? "start" };
  };
  const marks = [...(chart.title.trim() ? [text(chart.title, { x: 0, y: 0, width, height: 30 }, { size: SIZE.title, bold: true })] : []),
    text(chartMeasure(chart, words), { x: 0, y: 30, width, height: 22 }, { size: SIZE.measure, tone: "quiet" })];
  // Scale all the bars by one power of ten before conversion so even very large totals have finite coordinates.
  const values = chart.points.map(point => chartNumber(point.value));
  const scale = values.reduce((largest, value) => value?.sign ? Math.max(largest, value.exponent) : largest, -Infinity);
  const bars = chart.points.map((point, index) => {
    const exact = values[index] ?? null;
    const value = exact?.sign ? exact.sign * Number("0." + exact.digits.slice(0, 17)) * 10 ** (exact.exponent - scale) : 0;
    return { label: chartLabel(point, words), figure: chartFigure(point.value, words), value, exact, single: !point.rest };
  });
  if (!bars.length) return marks;
  const low = Math.min(0, ...bars.map(bar => bar.value)), high = Math.max(0, ...bars.map(bar => bar.value)), span = high - low || 1;
  // The largest single value stands out; several values together are no value of their own.
  const most = bars.reduce<Figure>((peak, bar) => bar.single && compareFigures(bar.exact, peak) > 0 ? bar.exact : peak, null);
  const tone = (bar: typeof bars[number]): Tone => bar.single && bar.exact && compareFigures(bar.exact, most) === 0 ? "strong" : "soft";
  const slot = width / bars.length;
  if (bars.length <= 6 && bars.every(bar => Math.max(widthOf(bar.label, SIZE.label), widthOf(bar.figure, SIZE.label)) <= slot - 8)) {
    const line = 26, room = area - line * (low < 0 ? 3 : 2), zero = head + line + room * (high / span), bar = Math.min(slot * .62, 84);
    for (const [index, item] of bars.entries()) {
      const { label, figure, value } = item;
      const tall = room * Math.abs(value) / span, top = value < 0 ? zero : zero - tall, x = slot * index;
      marks.push({ kind: "bar", x: x + (slot - bar) / 2, y: top, width: bar, height: Math.max(tall, 1), tone: tone(item) },
        text(figure, { x, y: value < 0 ? top + tall : top - line, width: slot, height: line }, { align: "middle", bold: true }),
        text(label, { x, y: height - line, width: slot, height: line }, { align: "middle", tone: "quiet" }));
    }
    return marks;
  }
  const row = Math.min(area / bars.length, 44), thick = Math.min(row * .62, 24);
  const names = Math.min(width * .42, Math.max(...bars.map(bar => widthOf(bar.label, SIZE.label))) + 2), figures = Math.min(width * .42, Math.max(...bars.map(bar => widthOf(bar.figure, SIZE.label))) + 2);
  const from = names + 12, room = Math.max(width - from - figures - 12, 8), zero = from + room * (-low / span);
  for (const [index, item] of bars.entries()) {
    const { label, figure, value } = item;
    const y = head + row * index, long = room * Math.abs(value) / span;
    marks.push(text(label, { x: 0, y, width: names, height: row }, { align: "end", tone: "quiet" }),
      { kind: "bar", x: value < 0 ? zero - long : zero, y: y + (row - thick) / 2, width: Math.max(long, 1), height: thick, tone: tone(item) },
      text(figure, { x: width - figures, y, width: figures, height: row }, { align: "end", bold: true }));
  }
  return marks;
}

interface DeckColors { readonly color_primary: string; readonly color_background: string; readonly color_text: string }

/** `share` of one color over another, both `#rrggbb`. */
function mixed(color: string, ground: string, share: number): string {
  const part = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return "#" + [1, 3, 5].map(at => Math.round(part(color, at) * share + part(ground, at) * (1 - share)).toString(16).padStart(2, "0")).join("");
}

export function chartColors(deck: DeckColors): Readonly<Record<Tone, string>> {
  return { strong: deck.color_primary, soft: mixed(deck.color_primary, deck.color_background, .45), text: deck.color_text, quiet: mixed(deck.color_text, deck.color_background, .68) };
}

const n = (value: number): string => String(Math.round(value * 100) / 100);

/** The chart as an SVG picture, filling the element it is put in. */
export function chartSvg(chart: PptChart, deck: DeckColors, box: { readonly width: number; readonly height: number }, words: ChartWords): string {
  const colors = chartColors(deck);
  const body = chartMarks(chart, box, words).map(mark => {
    if (mark.kind === "bar") return `<rect x="${n(mark.x)}" y="${n(mark.y)}" width="${n(mark.width)}" height="${n(mark.height)}" rx="2" fill="${colors[mark.tone]}"/>`;
    const x = mark.align === "start" ? mark.x : mark.align === "end" ? mark.x + mark.width : mark.x + mark.width / 2;
    return `<text x="${n(x)}" y="${n(mark.y + mark.height / 2 + mark.size * .36)}" font-size="${mark.size}"${mark.bold ? ' font-weight="600"' : ""} text-anchor="${mark.align}" fill="${colors[mark.tone]}">${escapeHtml(mark.text)}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(box.width)} ${n(box.height)}" style="stroke:none" role="img" aria-label="${escapeHtml(chartSentence(chart, words))}">${body}</svg>`;
}
