import type { PresentationBlockAnswer, PresentationBlockAnswers, PresentationBlockGives, PresentationBlockLook, PresentationBlockMedia, PresentationBlockPoint,
  PresentationBlockSeries, PresentationBlockValue } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { ownerFormatLocale, say } from "#ui-text";
import { presentationBlockLooks } from "../presentation.js";
import { renderProgress } from "./feedback.js";
import { cx, escapeHtml } from "./html.js";
import { renderColumnChart, renderFigure, renderShareBar, renderTrendChart } from "./interaction.js";
import { formatDate, formatNumber } from "./message-format.js";
import { presentationUnavailableMark } from "./presentation-form.js";
import { PLATFORM_TEXT_OWNER, sentTextOwner, tryOwnedTextRef } from "./text-lookup.js";

/** A block's answer with whose words are in it: `owner` and `owner_prefix` as on `OwnedPresentationObject`, from the owner's Manifest. */
export type OwnedPresentationBlock = { [G in PresentationBlockGives]: { readonly owner: string; readonly owner_prefix: string; readonly gives: G; readonly answer: PresentationBlockAnswers[G] } }[PresentationBlockGives];
export type PresentationBlockRead = OwnedPresentationBlock | { readonly state: "forbidden" | "deleted" | "unreadable" };

export interface PresentationBlockOptions {
  readonly locale: string | null;
  /** What the block is called where it stands: the owner's title, or the one the person gave it. */
  readonly title: string;
  /** The page already shows the title above the block, so here it is only said to a screen reader. */
  readonly titled?: boolean;
  /** Turns a picture's `path` into an address this page may load, through the owner's own routes. */
  readonly media: (path: string) => string;
}

interface Drawing extends PresentationBlockOptions {
  readonly format: string | null;
  readonly word: (key: string, args?: Readonly<Record<string, number>>) => string;
  readonly owned: (ref: TextRef | undefined) => string;
}

const WORDS = { empty: "common.presentation.block.empty", missing: "common.presentation.block.missing", rest: "common.presentation.block.rest", total: "common.presentation.block.total" } as const;

/**
 * Draw one block in one look. The looks to choose from are `presentationBlockLooks`'; one this answer cannot take is drawn in the first
 * it can, so a place set to a chart still shows the figures on the day there is no line to draw. Something that can be opened carries
 * `data-presentation-open` with its place in the answer; what it opens is the caller's, which holds the subject.
 */
export function renderPresentationBlock(read: PresentationBlockRead, look: PresentationBlockLook | undefined, options: PresentationBlockOptions): string {
  if ("state" in read) return shell("unavailable", presentationUnavailableMark(read.state, options.locale));
  const words = sentTextOwner(read.owner, read.owner_prefix), format = ownerFormatLocale(read.owner, options.locale);
  const drawing: Drawing = { ...options, format,
    word: (key, args) => say.text({ owner: PLATFORM_TEXT_OWNER, key, ...(args ? { args: Object.entries(args).map(([name, number]) => ({ name, kind: "number" as const, number })) } : {}) }, { locale: options.locale }),
    owned: ref => { const bound = ref && words && tryOwnedTextRef(ref, words); return bound ? say.text(bound, { locale: options.locale }) : ""; } };
  const looks = presentationBlockLooks(read.gives, read.answer), chosen = look && looks.includes(look) ? look : looks[0]!;
  return shell(chosen, read.gives === "value" ? drawValue(read.answer, chosen, drawing) : read.gives === "series" ? drawSeries(read.answer, chosen, drawing) : drawMedia(read.answer, chosen, drawing), options.titled);
}

const shell = (look: string, body: string, titled = false) => `<div class="${cx("mw-block", titled && "mw-block--titled")}" data-look="${escapeHtml(look)}">${body}</div>`;
const figure = (value: number | null, draw: Drawing) => value === null ? draw.word(WORDS.missing) : formatNumber(value, draw.format ?? undefined);
const withUnit = (value: number | null, unit: TextRef | undefined, draw: Drawing) => value === null ? figure(value, draw) : [figure(value, draw), draw.owned(unit)].filter(Boolean).join(" ");
const caption = (draw: Drawing) => `<p class="mw-block__title">${escapeHtml(draw.title)}</p>`;
const empty = (draw: Drawing) => `${caption(draw)}<p class="mw-block__empty">${escapeHtml(draw.word(WORDS.empty))}</p>`;
const more = (rest: number | undefined, draw: Drawing) => rest ? `<p class="mw-block__rest">${escapeHtml(draw.word(WORDS.rest, { count: rest }))}</p>` : "";

function drawValue(answer: PresentationBlockValue, look: PresentationBlockLook, draw: Drawing): string {
  const { previous, value } = answer;
  if (value !== null && typeof value === "object") {
    return caption(draw) + renderFigure({ className: "mw-figure--block", value: value.decimal, unit: draw.owned(answer.unit) });
  }
  if (look === "progress" && value !== null && answer.max !== undefined) {
    const label = `${figure(value, draw)} / ${withUnit(answer.max, answer.unit, draw)}`;
    return `${caption(draw)}<p class="mw-block__progress mw-num">${escapeHtml(label)}</p>${renderProgress({ value: Math.min(100, value / answer.max * 100), label: `${draw.title} ${label}` })}`;
  }
  const moved = previous && value !== null ? value - previous.value : 0;
  const direction = moved > 0 ? "up" : "down";
  const change = previous && moved !== 0 ? { direction, ...(previous.better ? { good: previous.better === direction } : {}),
    label: `${figure(Math.abs(moved), draw)} ${draw.owned(previous.label)}`.trim() } as const : undefined;
  return caption(draw) + renderFigure({ className: "mw-figure--block", value: figure(value, draw), ...(value === null ? {} : { unit: draw.owned(answer.unit) }), ...(change ? { change } : {}) });
}

function drawSeries(answer: PresentationBlockSeries, look: PresentationBlockLook, draw: Drawing): string {
  const { points, unit, total } = answer;
  if (look === "total") return caption(draw) + renderFigure({ className: "mw-figure--block", value: figure(total ?? null, draw), unit: draw.owned(unit) });
  if (!points.length) return empty(draw);
  const name = (point: PresentationBlockPoint) => draw.owned(point.name) || draw.word(WORDS.missing);
  if (look === "columns") return renderColumnChart({ caption: draw.title, columns: points.map(point => ({ label: name(point), value: point.value, valueLabel: withUnit(point.value, unit, draw) })) }) + more(answer.rest, draw);
  if (look === "trend") {
    // The year is said only when the line crosses into another one.
    const style = points[0]?.at?.slice(0, 4) === points.at(-1)?.at?.slice(0, 4) ? "month-day" : "date";
    const day = (point: PresentationBlockPoint | undefined) => point?.at ? formatDate(point.at, style, draw.format ?? undefined) : "", last = points.filter(point => point.value !== null).at(-1);
    // Days stand where they are in time: two months between two of them is not the width of one day.
    const when = points.map(point => Date.parse(point.at ?? "")), first = when[0]!, span = when.at(-1)! - first;
    return renderTrendChart({ caption: draw.title, start: day(points[0]), end: day(points.at(-1)), ...(span > 0 ? { positions: when.map(at => (at - first) / span) } : {}),
      series: [{ name: day(last), values: points.map(point => point.value), summary: withUnit(last?.value ?? null, unit, draw) }],
      ...(answer.reference ? { reference: { value: answer.reference.value, label: `${draw.owned(answer.reference.label)} ${withUnit(answer.reference.value, unit, draw)}`.trim() } } : {}) });
  }
  if (look === "share" && total) {
    return renderShareBar({ caption: draw.title, total: `${draw.word(WORDS.total)} ${withUnit(total, unit, draw)}`, parts: points.map(point => {
      const share = (point.value ?? 0) / total;
      return { name: name(point), value: figure(point.value, draw), share, shareLabel: formatNumber(share, draw.format ?? undefined, "percent") };
    }) }) + more(answer.rest, draw);
  }
  const rows = points.map((point, index) => {
    const text = `<span>${escapeHtml(name(point))}</span><strong class="mw-num"${point.value === null ? ' data-missing="true"' : ""}>${escapeHtml(withUnit(point.value, unit, draw))}</strong>`;
    return `<li>${point.subject ? `<button type="button" class="mw-block__row" data-presentation-open="${index}">${text}</button>` : `<span class="mw-block__row">${text}</span>`}</li>`;
  }).join("");
  return `${caption(draw)}<ul class="mw-block__rows">${rows}</ul>${more(answer.rest, draw)}`;
}

function drawMedia(answer: PresentationBlockMedia, look: PresentationBlockLook, draw: Drawing): string {
  if (!answer.items.length) return empty(draw);
  const shown = look === "single" ? answer.items.slice(0, 1) : answer.items;
  const pictures = shown.map((item, index) => {
    const image = `<img src="${escapeHtml(draw.media(item.path))}" alt="${escapeHtml(draw.owned(item.alt))}" loading="lazy" decoding="async" draggable="false">`;
    return `<li>${item.subject ? `<button type="button" class="mw-block__picture" data-presentation-open="${index}">${image}</button>` : `<span class="mw-block__picture">${image}</span>`}</li>`;
  }).join("");
  // One picture is a choice to show one: the others are not missing from it.
  return `${caption(draw)}<ul class="mw-block__pictures">${pictures}</ul>${look === "single" ? "" : more(answer.rest, draw)}`;
}

/** The object a click on `data-presentation-open` names, by its place in the answer. */
export function presentationBlockSubject(gives: PresentationBlockGives, answer: PresentationBlockAnswer, place: number) {
  return (gives === "series" ? (answer as PresentationBlockSeries).points[place] : gives === "media" ? (answer as PresentationBlockMedia).items[place] : undefined)?.subject;
}
