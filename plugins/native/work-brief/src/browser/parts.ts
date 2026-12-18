import { escapeHtml as esc, icon, renderButton, renderStatusMark, renderToggle, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { NextMark, SourceRow } from "./types.js";

const TURN_WORD = { blocked: "work-brief.turn.blocked", idle: "work-brief.turn.idle", moving: "work-brief.turn.moving", waiting: "work-brief.turn.waiting" } as const;
const NEXT_WORD = {
  done: "work-brief.next.state.done",
  failed: "work-brief.next.state.failed",
  handed: "work-brief.next.state.handed",
  later: "work-brief.next.state.later",
  running: "work-brief.next.state.running",
  stale: "work-brief.next.state.stale",
  unknown: "work-brief.next.state.unknown",
} as const;
const SECTION_WORD = {
  attention: "work-brief.sec.attention",
  changes: "work-brief.sec.changes",
  next: "work-brief.sec.next",
  now: "work-brief.sec.now",
  sources: "work-brief.sec.sources",
} as const;

/** A stored text reference (a source's name, a card's outcome) in the language shown: the page's own reader, so the page bundles none of its own. */
export const said = globalThis.say;
export const when = (iso: string | null | undefined) => (iso ? globalThis.format.date(iso, "datetime") : "");

/** The platform's waiting line: it shows only past a short wait, so a quick read never flashes it. */
export const loadingLine = () => `<p class="mw-loading" role="status">${esc(globalThis.t.text("work-brief.page.loading"))}</p>`;

/** A button that names what it does in `data-wb-act` (and `data-wb-value`). */
export function act(label: string, action: string, options: Omit<MwButtonOptions, "label"> & { value?: string } = {}) {
  return renderButton(actOptions(label, action, options));
}
export function actOptions(label: string, action: string, options: Omit<MwButtonOptions, "label"> & { value?: string } = {}): MwButtonOptions {
  const { value, attrs, ...rest } = options;
  return { variant: "secondary", size: "sm", ...rest, label, attrs: { ...attrs, "data-wb-act": action, ...(value === undefined ? {} : { "data-wb-value": value }) } };
}

/** A row of choices, one pressed. */
export function choices(label: string, action: string, items: readonly { value: string; label: string }[], current: string) {
  return `<div class="mw-toggle-group" role="group" aria-label="${esc(label)}">${items.map(item => renderToggle({ label: item.label, pressed: item.value === current,
    attrs: { "data-wb-act": action, "data-wb-value": item.value } })).join("")}</div>`;
}

export const section = (key: keyof typeof SECTION_WORD, body: string) =>
  `<section class="wb-sec" aria-labelledby="wb-${key}"><h3 class="wb-h" id="wb-${key}">${esc(globalThis.t.text(SECTION_WORD[key]))}</h3>${body}</section>`;

export const plainMark = (name: Parameters<typeof icon>[0]) => `<span class="mw-mark">${icon(name)}</span>`;

/**
 * Where an object of another plugin goes: the shell draws it there as its owner presents it (name, state, open), outside the page.
 * The page holds only the kind and the id.
 */
export const slot = (place: "cite" | "attention" | "changed" | "next", subject: { kind: string; id: string }) =>
  `<div class="wb-slot" data-wb-slot="${place}" data-kind="${esc(subject.kind)}" data-id="${esc(subject.id)}"></div>`;

// One meaning per colour: grey at rest, mist blue moving, amber the person's turn, red cannot go on. Nothing else on the page is warm.
const TURN = { idle: { tone: "idle", state: "ready" }, moving: { tone: "progress", state: "unread" }, waiting: { tone: "attention", state: "answer" }, blocked: { tone: "blocked", state: "blocked" } } as const;

/** How a source read, or whose turn it is at when it read well. Unreadable and unauthorized never show as "fine" or as zero. */
export function sourceMark(row: Pick<SourceRow, "read" | "turn">): string {
  if (row.read === "unreadable") return renderStatusMark({ label: globalThis.t.text("work-brief.read.unreadable"), tone: "blocked", state: "unavailable" });
  if (row.read === "unauthorized") return renderStatusMark({ label: globalThis.t.text("work-brief.read.unauthorized"), tone: "attention", state: "reauth" });
  if (row.read === "stale") return renderStatusMark({ label: globalThis.t.text("work-brief.read.stale"), tone: "quiet", state: "stale" });
  if (row.read === "none" && row.turn === "idle") return renderStatusMark({ label: globalThis.t.text("work-brief.read.none"), tone: "quiet", state: "idle" });
  return renderStatusMark({ label: globalThis.t.text(TURN_WORD[row.turn]), ...TURN[row.turn] });
}

const NEXT = { later: { tone: "quiet", state: "paused" }, handed: { tone: "progress", state: "generating" }, running: { tone: "progress", state: "running" },
  done: { tone: "done", state: "done" }, failed: { tone: "blocked", state: "failed" }, stale: { tone: "quiet", state: "stale" },
  unknown: { tone: "attention", state: "unavailable" } } as const;
export const nextMark = (state: NextMark["state"]) => renderStatusMark({ label: globalThis.t.text(NEXT_WORD[state]), ...NEXT[state] });
/** A step whose drafted action was not available when the brief was saved: kept and shown, never run (WBR-03). */
export const unavailableMark = () => renderStatusMark({ label: globalThis.t.text("work-brief.next.unavailable"), tone: "quiet", state: "unavailable" });
