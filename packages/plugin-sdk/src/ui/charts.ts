import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";

export type ChartSeries = {
  name: string;
  /** What was observed, in order; every series of one chart covers the same period. */
  values: readonly number[];
  /** The series' own figure, said with its unit and change: “128 次，比上周多 12%”. */
  summary: string;
};

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * How one or two series changed over a period, and where the first crossed a reference. The conclusion is said in words
 * above the plot, each series is named with its figure, the two lines differ by style as well as colour, and a reference
 * is a dotted line named in the legend, with the crossings marked. Nothing here depends on pointing at the chart.
 * A plugin that draws charts or figures declares `ui.style_features: ["charts"]` for their rules.
 */
export function renderTrendChart(options: {
  /** The conclusion, as a sentence: what the chart shows. */
  caption: string;
  series: readonly [ChartSeries] | readonly [ChartSeries, ChartSeries];
  /** The first and last moments of the period, as they are shown under the plot. */
  start: string;
  end: string;
  /** A value the first series is read against, with its name and figure: “预算 100 次”. */
  reference?: { value: number; label: string };
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const all = options.series.flatMap(series => [...series.values]).concat(options.reference ? [options.reference.value] : []);
  const low = Math.min(...all), high = Math.max(...all), span = high - low || 1;
  // The plot keeps a tenth of its height clear above and below, so a line at an extreme is not drawn on the frame.
  const y = (value: number) => round(90 - ((value - low) / span) * 80);
  const x = (at: number, count: number) => round(count > 1 ? (at / (count - 1)) * 100 : 50);
  const lines = options.series.map((series, index) =>
    `<polyline class="mw-chart__line mw-chart__line--${index + 1}" points="${series.values.map((value, at) => `${x(at, series.values.length)},${y(value)}`).join(" ")}"/>`).join("");
  const reference = options.reference;
  const first = options.series[0];
  const over = reference
    ? first.values.map((value, at) => value > reference.value ? `<i class="mw-chart__over" style="inset-inline-start:${x(at, first.values.length)}%;inset-block-start:${y(value)}%"></i>` : "").join("")
    : "";
  const key = (line: string) => `<svg class="mw-chart__key ${line}" viewBox="0 0 18 2" aria-hidden="true"><line x1="0" y1="1" x2="18" y2="1"/></svg>`;
  const legend = options.series.map((series, index) => `<li>${key(`mw-chart__line--${index + 1}`)}<span>${escapeHtml(series.name)}</span><strong>${escapeHtml(series.summary)}</strong></li>`).join("")
    + (reference ? `<li>${key("mw-chart__ref")}<span>${escapeHtml(reference.label)}</span></li>` : "");
  return `<figure class="${cx("mw-chart", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <ul class="mw-chart__legend">${legend}</ul>
    <div class="mw-chart__plot">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${reference ? `<line class="mw-chart__ref" x1="0" y1="${y(reference.value)}" x2="100" y2="${y(reference.value)}"/>` : ""}${lines}</svg>
      ${over}
    </div>
    <div class="mw-chart__axis"><span>${escapeHtml(options.start)}</span><span>${escapeHtml(options.end)}</span></div>
  </figure>`;
}

/**
 * How a whole is divided among a few kinds that do not overlap: one bar in segments, and under it every kind with its
 * count and its share of the named whole. The rows are in the bar's order, so the reading does not depend on colour.
 */
export function renderShareBar(options: {
  /** The conclusion, as a sentence. */
  caption: string;
  /** What the shares are of, with its figure: “共 240 份回答”. */
  total: string;
  parts: ReadonlyArray<{ name: string; value: string; /** 0–1 */ share: number; shareLabel: string }>;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const segments = options.parts.map((part, index) => part.share > 0 ? `<i class="mw-share__seg mw-share__seg--${(index % 5) + 1}" style="flex-grow:${round(part.share * 100)}"></i>` : "").join("");
  const rows = options.parts.map((part, index) =>
    `<li><i class="mw-share__key mw-share__seg--${(index % 5) + 1}" aria-hidden="true"></i><span>${escapeHtml(part.name)}</span><span class="mw-num">${escapeHtml(part.value)}</span><strong class="mw-num">${escapeHtml(part.shareLabel)}</strong></li>`).join("");
  return `<figure class="${cx("mw-chart", "mw-share", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <p class="mw-share__total">${escapeHtml(options.total)}</p>
    <div class="mw-share__bar" aria-hidden="true">${segments}</div>
    <ul class="mw-share__rows">${rows}</ul>
  </figure>`;
}

/**
 * The one figure a page leads with: a number in the largest size the product has, its unit beside it, and how it moved.
 * At most one on a screen; every other number on that screen is a step or more smaller.
 */
export function renderFigure(options: {
  value: string;
  unit: string;
  /** How it moved against a named period: the arrow says which way, the colour whether that is good. */
  change?: { direction: "up" | "down"; good: boolean; label: string };
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const change = options.change
    ? `<span class="mw-figure__change" data-good="${options.change.good}"><i aria-hidden="true">${options.change.direction === "up" ? "↑" : "↓"}</i>${escapeHtml(options.change.label)}</span>`
    : "";
  return `<p class="${cx("mw-figure", options.className)}"${renderAttrs(options.attrs)}><strong class="mw-num">${escapeHtml(options.value)}</strong><span>${escapeHtml(options.unit)}</span>${change}</p>`;
}

/**
 * A few counts side by side, each against the same moment of an earlier period: flat, thin columns with a rounded head,
 * the current one in ink, and the earlier value as a short line across its column. The highest column and the current
 * one carry their figures; the others show theirs on hover or focus. On touch all figures are visible and a tap shows
 * the comparison. Every column says both in its label.
 */
export function renderColumnChart(options: {
  /** The conclusion, as a sentence. */
  caption: string;
  /** What a column is, and what the short line is: “本周每天”, “上周同一天”. */
  series: string;
  compare?: string;
  columns: ReadonlyArray<{ label: string; value: number; valueLabel: string; compare?: number; compareLabel?: string; current?: boolean }>;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const high = Math.max(1, ...options.columns.flatMap(column => [column.value, column.compare ?? 0]));
  const peak = options.columns.reduce((best, column, at) => column.value > options.columns[best]!.value ? at : best, 0);
  const columns = options.columns.map((column, at) => {
    const said = [column.label, column.valueLabel, column.compareLabel].filter(Boolean).join(", ");
    const compare = column.compare === undefined ? "" : `<i class="mw-columns__compare" style="inset-block-end:${round((column.compare / high) * 100)}%"></i>`;
    return `<li tabindex="0" aria-label="${escapeHtml(said)}"${column.current ? ' data-current="true"' : ""}${at === peak ? ' data-peak="true"' : ""}>
      <span class="mw-columns__track"><i class="mw-columns__bar" style="block-size:${round((column.value / high) * 100)}%"><span class="mw-columns__value mw-num">${escapeHtml(column.valueLabel)}${column.compareLabel ? `<small>${escapeHtml(column.compareLabel)}</small>` : ""}</span></i>${compare}</span>
      <span class="mw-columns__label">${escapeHtml(column.label)}</span></li>`;
  }).join("");
  const legend = `<li><i class="mw-columns__key" aria-hidden="true"></i><span>${escapeHtml(options.series)}</span></li>${options.compare ? `<li><i class="mw-columns__key mw-columns__key--compare" aria-hidden="true"></i><span>${escapeHtml(options.compare)}</span></li>` : ""}`;
  return `<figure class="${cx("mw-chart", "mw-columns", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <ul class="mw-chart__legend">${legend}</ul>
    <ol class="mw-columns__plot">${columns}</ol>
  </figure>`;
}

/** A small line beside a figure that says which way it has been going: the observations joined as they are, the last one marked. */
export function renderSparkline(options: { values: readonly number[]; label: string; className?: string }): string {
  const low = Math.min(...options.values), span = (Math.max(...options.values) - low) || 1, last = options.values.length - 1;
  const point = (value: number, at: number) => `${round(last > 0 ? (at / last) * 80 : 40)},${round(21 - ((value - low) / span) * 18)}`;
  const points = options.values.map(point);
  const end = points.at(-1)?.split(",");
  const mark = end ? `<circle cx="${end[0]}" cy="${end[1]}" r="2.5"/>` : "";
  return `<svg class="${cx("mw-spark", options.className)}" viewBox="0 0 80 24" role="img" aria-label="${escapeHtml(options.label)}"><polyline points="${points.join(" ")}"/>${mark}</svg>`;
}

/**
 * How much happened on each day of several weeks: a grid of flat cells in five steps of one ink, a row a weekday and a
 * column a week. Each cell names its day and figure; the conclusion is the caption.
 */
export function renderHeatGrid(options: {
  caption: string;
  rows: ReadonlyArray<{ label: string; cells: ReadonlyArray<{ level: 0 | 1 | 2 | 3 | 4; label: string }> }>;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const width = Math.max(1, ...options.rows.map(row => row.cells.length));
  const rows = options.rows.map(row => `<span class="mw-heat__label">${escapeHtml(row.label)}</span>${row.cells.map(cell => `<i data-level="${cell.level}" role="img" aria-label="${escapeHtml(cell.label)}" title="${escapeHtml(cell.label)}"></i>`).join("")}`).join("");
  return `<figure class="${cx("mw-chart", "mw-heat", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <div class="mw-heat__grid" style="--mw-heat-columns:${width}">${rows}</div>
  </figure>`;
}
