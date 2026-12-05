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
  const segments = options.parts.map((part, index) => `<i class="mw-share__seg mw-share__seg--${(index % 5) + 1}" style="flex-grow:${round(Math.max(part.share, 0) * 100)}"></i>`).join("");
  const rows = options.parts.map((part, index) =>
    `<li><i class="mw-share__key mw-share__seg--${(index % 5) + 1}" aria-hidden="true"></i><span>${escapeHtml(part.name)}</span><span class="mw-num">${escapeHtml(part.value)}</span><strong class="mw-num">${escapeHtml(part.shareLabel)}</strong></li>`).join("");
  return `<figure class="${cx("mw-chart", "mw-share", options.className)}"${renderAttrs(options.attrs)}>
    <figcaption>${escapeHtml(options.caption)}</figcaption>
    <p class="mw-share__total">${escapeHtml(options.total)}</p>
    <div class="mw-share__bar" aria-hidden="true">${segments}</div>
    <ul class="mw-share__rows">${rows}</ul>
  </figure>`;
}
