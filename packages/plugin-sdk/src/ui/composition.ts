// How parts are put together into a page (DESIGN「Composition」): one sheet with no boxes inside it, one thing that is the
// page's lead, rows on shared rails, few words, and colour that means one thing each. These draw the pieces that language
// needs and that no single control owns: the page's head, a list in groups on rails, the one row that waits for the person,
// the mark that stands for the Assistant, and a flat well of settings.
// A plugin that draws these parts declares `ui.style_features: ["composition"]` for their rules.
import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { icon } from "./icon.js";
import { renderStateRing } from "./state-ring.js";
import { type StateRingState } from "./state-ring-states.js";

/**
 * The Assistant's mark beside words: a small solid dot in the progress colour, which fades in and out slowly while the
 * Assistant is working. Decorative beside words that already say who; give `label` where it stands alone.
 */
export function renderAgentDot(options: { working?: boolean; label?: string; className?: string } = {}): string {
  const said = options.label ? ` role="img" aria-label="${escapeHtml(options.label)}"` : ' aria-hidden="true"';
  return `<i class="${cx("mw-agent-dot", options.className)}"${options.working ? ' data-working="true"' : ""}${said}></i>`;
}

/**
 * A page's head: its name is the largest words on the screen, with a quiet count beside it and the page's tools on the
 * same line. No sentence under it; a page that needs explaining says so once, on demand.
 */
export function renderPageHead(options: {
  title: string;
  /** How many, as words: “8 件在办”. */
  count?: string;
  /** The page's tools as markup: icon buttons, then at most one primary button. */
  actions?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const count = options.count ? `<small class="mw-num">${escapeHtml(options.count)}</small>` : "";
  const actions = options.actions ? `<div class="mw-page-head__actions">${options.actions}</div>` : "";
  return `<header class="${cx("mw-page-head", options.className)}"${renderAttrs(options.attrs)}><h1>${escapeHtml(options.title)}${count}</h1>${actions}</header>`;
}

export type RailRow = {
  state: StateRingState;
  name: string;
  /** One short fact, said only when it is not the default: “等对方回信”, “第 3 步，共 5 步”. */
  fact?: string;
  /** The Assistant holds this row; `working` while it is doing something now. */
  agent?: "holding" | "working";
  /** A known completed fraction, 0..1, drawn as a thin line after the fact. */
  progress?: number;
  /** The row's last rail: a date or a time, in tabular figures. */
  end?: string;
  /** The end is near enough to read as ink. */
  soon?: boolean;
  current?: boolean;
  /**
   * This row is the page's lead (what waits on the person): a step taller, its name a step larger, on a flat amber
   * ground, with the page's one filled button on it. At most one on a screen.
   */
  lead?: { note: string; action: string };
  attrs?: Record<string, AttrValue>;
};

export type RailGroup = { label: string; count?: number; /** `waiting` colours the label amber: the group that waits on the person. */ tone?: "waiting"; rows: readonly RailRow[] };

function renderRailRow(row: RailRow): string {
  const ring = renderStateRing({ state: row.state });
  const current = row.current ? ' aria-current="true"' : "";
  if (row.lead) {
    return `<li class="mw-lead-row" data-state="${escapeHtml(row.state)}"${current}${renderAttrs({ tabindex: 0, ...row.attrs })}>${ring}<span><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.lead.note)}</small></span><span class="mw-lead-row__action">${row.lead.action}</span></li>`;
  }
  const meter = row.progress === undefined ? "" : `<span class="mw-rails__meter" style="--at:${Math.round(Math.min(Math.max(row.progress, 0), 1) * 100)}%" aria-hidden="true"><i></i></span>`;
  const fact = row.fact || row.agent
    ? `<span class="mw-rails__fact"${row.agent ? ` data-agent="${row.agent}"` : ""}>${row.agent ? renderAgentDot({ working: row.agent === "working" }) : ""}${row.fact ? `<span class="mw-rails__words">${escapeHtml(row.fact)}</span>` : ""}${meter}</span>`
    : "";
  const end = row.end ? `<span class="mw-rails__end mw-num"${row.soon ? ' data-soon="true"' : ""}>${escapeHtml(row.end)}</span>` : "";
  return `<li class="mw-item" data-state="${escapeHtml(row.state)}"${current}${renderAttrs({ tabindex: 0, ...row.attrs })}>${ring}<span><strong>${escapeHtml(row.name)}</strong></span><span class="mw-item__end">${fact}${end}</span></li>`;
}

/**
 * A list in groups on four rails: state, name, fact, end. Every name starts on the page's one text axis and every end
 * closes on its right rail, so the edges of a page are two straight lines. A group is a label and a count over its rows;
 * rows of one group are parted by a hairline that starts at the text axis. Nothing in it has a frame.
 */
export function renderRails(options: { label: string; groups: readonly RailGroup[]; className?: string; attrs?: Record<string, AttrValue> }): string {
  const groups = options.groups.filter(group => group.rows.length > 0).map(group =>
    `<section class="mw-rails__group"${group.tone ? ` data-tone="${group.tone}"` : ""}><h3 class="mw-rails__label">${escapeHtml(group.label)}${group.count === undefined ? "" : `<small class="mw-num">${group.count}</small>`}</h3><ul>${group.rows.map(renderRailRow).join("")}</ul></section>`).join("");
  return `<div class="${cx("mw-rails", options.className)}" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${groups}</div>`;
}

/**
 * Settings of one kind in a flat well: each row is the setting's name on the left and what it is now on the right, one
 * line, the whole row the control. The explanation is not on the row.
 */
export function renderWell(options: { label: string; rows: ReadonlyArray<{ name: string; value: string; attrs?: Record<string, AttrValue> }>; className?: string; attrs?: Record<string, AttrValue> }): string {
  const rows = options.rows.map(row => `<button type="button" class="mw-well__row"${renderAttrs(row.attrs)}><strong>${escapeHtml(row.name)}</strong><span>${escapeHtml(row.value)}</span>${icon("chevron-right")}</button>`).join("");
  return `<div class="${cx("mw-well", options.className)}" role="group" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${rows}</div>`;
}
