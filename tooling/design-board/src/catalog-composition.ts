// Compare two arrangements of the same tasks. The measurements describe the sample at its current width.
import {
  escapeHtml, renderAlert, renderBadge, renderButton, renderMenu, renderMenuItem, renderPageHead, renderRails, renderWell,
  type RailGroup, type RailRow,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";


/** Reference values for design review (2026-12-04). Counts do not gate delivery. */
export const COMPOSITION_BUDGET = { boxes: 4, shadows: 10, buttons: 12, chars: 420, colors: 5, sizes: 4 } as const;
const BUDGET_LABELS = {
  boxes: "workbench.catalog-board.cp.b-boxes",
  shadows: "workbench.catalog-board.cp.b-shadows",
  buttons: "workbench.catalog-board.cp.b-buttons",
  chars: "workbench.catalog-board.cp.b-chars",
  colors: "workbench.catalog-board.cp.b-colors",
  sizes: "workbench.catalog-board.cp.b-sizes",
} as const;
const BUDGET_REASONS = {
  boxes: "workbench.catalog-board.cp.b-boxes-why",
  shadows: "workbench.catalog-board.cp.b-shadows-why",
  buttons: "workbench.catalog-board.cp.b-buttons-why",
  chars: "workbench.catalog-board.cp.b-chars-why",
  colors: "workbench.catalog-board.cp.b-colors-why",
  sizes: "workbench.catalog-board.cp.b-sizes-why",
} as const;
const BUDGET_KEYS = Object.keys(COMPOSITION_BUDGET) as Array<keyof typeof COMPOSITION_BUDGET>;

/** A stage the board measures, with its reading above it: the counts are filled in by the board's client. */
function measured(say: CatalogSay, body: string, className = ""): string {
  const labels = Object.fromEntries(BUDGET_KEYS.map(key => [key, say(BUDGET_LABELS[key])]));
  return `<div class="mw-comp-measured">
      <p class="mw-comp-reading" data-budget-readout data-budget-limits="${escapeHtml(JSON.stringify(COMPOSITION_BUDGET))}" data-budget-labels="${escapeHtml(JSON.stringify(labels))}" aria-label="${escapeHtml(say("workbench.catalog-board.cp.budget-readout-label"))}"></p>
      <div class="mw-comp-stage ${className}" data-budget-stage>${body}</div>
    </div>`;
}

type SampleRow = RailRow & { description?: string };
type SampleGroup = Omit<RailGroup, "rows"> & { rows: SampleRow[] };

function groups(say: CatalogSay): SampleGroup[] {
  return [
    { label: say("workbench.catalog-board.cp.g-you"), count: 1, tone: "waiting", rows: [{ state: "answer", name: say("workbench.catalog-board.cp.r-confirm"), description: say("workbench.catalog-board.cp.dont-desc-1"), lead: { note: say("workbench.catalog-board.cp.r-confirm-note"), action: renderButton({ label: say("workbench.catalog-board.cp.r-confirm-go"), variant: "primary", size: "sm" }) } }] },
    { label: say("workbench.catalog-board.cp.g-doing"), count: 3, rows: [
      { state: "running", name: say("workbench.catalog-board.cp.r-notes"), description: say("workbench.catalog-board.cp.dont-desc-2"), agent: "working", fact: say("workbench.catalog-board.cp.r-notes-fact"), progress: 0.52, end: say("workbench.catalog-board.cp.d-fri") },
      { state: "running", name: say("workbench.catalog-board.cp.r-copy"), description: say("workbench.catalog-board.cp.dont-desc-3"), end: say("workbench.catalog-board.cp.d-9") },
      { state: "waiting", name: say("workbench.catalog-board.cp.r-quote"), agent: "holding", fact: say("workbench.catalog-board.cp.r-quote-fact"), end: say("workbench.catalog-board.cp.d-10") },
    ] },
    { label: say("workbench.catalog-board.cp.g-next"), count: 2, rows: [{ state: "idle", name: say("workbench.catalog-board.cp.r-review"), end: say("workbench.catalog-board.cp.d-11") }, { state: "idle", name: say("workbench.catalog-board.cp.r-faq"), end: say("workbench.catalog-board.cp.d-12") }] },
  ];
}

/**
 * One page, twice. The first is the language: the page's name is the largest thing, the row that waits on the person is
 * the lead, every other row sits on the same four rails, and nothing has a frame. The second holds the same six things
 * the way pages were assembled before: a card a row, states and owners as words in pills, three buttons on every row, a
 * sentence under the heading and a banner that repeats what the rows say.
 */
export function compositionSection(say: CatalogSay): string {
  const tools = `${renderButton({ label: say("workbench.catalog-board.cp.tool-filter"), icon: "filter", iconOnly: true, variant: "ghost", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.tool-view"), icon: "columns", iconOnly: true, variant: "ghost", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.new"), icon: "plus", variant: "secondary", size: "sm" })}`;
  const pageGroups = groups(say);
  const good = measured(say, `${renderPageHead({ title: say("workbench.catalog-board.cp.page-title"), count: say("workbench.catalog-board.cp.page-count", { n: 6 }), actions: tools })}${renderRails({ label: say("workbench.catalog-board.cp.page-title"), groups: pageGroups })}`);
  const card = (name: string, description: string, state: [string, "warning" | "info"], owner: string, due: string) => `<article class="mw-card mw-comp-was__card"><div><strong>${escapeHtml(name)}</strong>${description ? `<p>${escapeHtml(description)}</p>` : ""}
      <div class="mw-catalog__row">${renderBadge({ label: state[0], tone: state[1] })}${renderBadge({ label: owner, tone: "neutral" })}${renderBadge({ label: due, tone: "neutral" })}</div></div>
      <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.cp.dont-open"), variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-hand"), variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-more"), icon: "more", variant: "ghost", size: "sm" })}</div></article>`;
  const cards = pageGroups.flatMap(group => group.rows.map(row => {
    const status = row.lead ? say("workbench.catalog-board.cp.dont-state-wait")
      : row.state === "running" ? say("workbench.catalog-board.cp.dont-state-doing") : row.fact ?? group.label;
    const owner = row.agent || row.lead ? say("workbench.catalog-board.cp.dont-owner-agent") : say("workbench.catalog-board.cp.dont-owner-me");
    const due = say("workbench.catalog-board.cp.dont-due", { d: row.end ?? say("workbench.catalog-board.cp.d-today") });
    return card(row.name, row.description ?? row.fact ?? "", [status, row.lead ? "warning" : "info"], owner, due);
  })).join("");
  const bad = measured(say, `<header class="mw-comp-was__head"><div><h3>${escapeHtml(say("workbench.catalog-board.cp.page-title"))}</h3><p>${escapeHtml(say("workbench.catalog-board.cp.dont-lede"))}</p></div>
        <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.cp.dont-help"), icon: "question", variant: "ghost", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.tool-filter"), icon: "filter", variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-sort"), icon: "rows", variant: "secondary", size: "sm" })}${renderButton({ label: say("workbench.catalog-board.cp.dont-new"), icon: "plus", variant: "primary", size: "sm" })}</div></header>
      ${renderAlert({ tone: "info", title: say("workbench.catalog-board.cp.dont-banner"), actions: [{ label: say("workbench.catalog-board.cp.dont-open"), variant: "secondary", size: "sm" }] })}
      ${cards}`, "mw-comp-was");
  const rules = `<ol class="mw-comp-rules">${([
    [say("workbench.catalog-board.cp.rule-sheet"), say("workbench.catalog-board.cp.rule-sheet-body")],
    [say("workbench.catalog-board.cp.rule-lead"), say("workbench.catalog-board.cp.rule-lead-body")],
    [say("workbench.catalog-board.cp.rule-rails"), say("workbench.catalog-board.cp.rule-rails-body")],
    [say("workbench.catalog-board.cp.rule-words"), say("workbench.catalog-board.cp.rule-words-body")],
    [say("workbench.catalog-board.cp.rule-colour"), say("workbench.catalog-board.cp.rule-colour-body")],
    [say("workbench.catalog-board.cp.rule-actions"), say("workbench.catalog-board.cp.rule-actions-body")],
    [say("workbench.catalog-board.cp.rule-flow"), say("workbench.catalog-board.cp.rule-flow-body")],
    [say("workbench.catalog-board.cp.rule-flat"), say("workbench.catalog-board.cp.rule-flat-body")],
  ] as const).map(([title, body]) => `<li><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span></li>`).join("")}</ol>`;
  return section("composition", escapeHtml(say("workbench.catalog-board.cp.title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.cp.do-spec")), good)}
      ${specimen(escapeHtml(say("workbench.catalog-board.cp.dont-spec")), bad)}
      ${specimen(escapeHtml(say("workbench.catalog-board.cp.rules-spec")), rules)}
    </div>`);
}

/** This sample distinguishes related rows, the current item and floating controls. */
export function compositionLevelsSection(say: CatalogSay): string {
  const row = renderRails({ label: say("workbench.catalog-board.cp.lv-paper"), groups: [{ label: say("workbench.catalog-board.cp.g-next"), rows: [{ state: "idle", name: say("workbench.catalog-board.cp.r-review"), end: say("workbench.catalog-board.cp.d-11") }, { state: "idle", name: say("workbench.catalog-board.cp.r-faq"), end: say("workbench.catalog-board.cp.d-12") }] }] });
  const current = renderRails({ label: say("workbench.catalog-board.cp.lv-current"), groups: [{ label: say("workbench.catalog-board.cp.g-doing"), rows: [{ state: "running", name: say("workbench.catalog-board.cp.r-copy"), end: say("workbench.catalog-board.cp.d-9"), current: true }, { state: "waiting", name: say("workbench.catalog-board.cp.r-quote"), end: say("workbench.catalog-board.cp.d-10") }] }] });
  const level = (title: string, description: string, body: string) => `<div class="mw-comp-level"><p><strong>${escapeHtml(title)}</strong><span>${escapeHtml(description)}</span></p><div class="mw-comp-level__body">${body}</div></div>`;
  return section("composition-levels", escapeHtml(say("workbench.catalog-board.cp.levels-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.cp.levels-spec")), `<div class="mw-comp-levels">
      ${level(say("workbench.catalog-board.cp.lv-well"), say("workbench.catalog-board.cp.lv-well-body"), renderWell({ label: say("workbench.catalog-board.cp.set-text"), rows: [{ name: say("workbench.catalog-board.cp.set-font"), value: say("workbench.catalog-board.cp.v-skin") }, { name: say("workbench.catalog-board.cp.set-density"), value: say("workbench.catalog-board.cp.v-standard") }] }))}
      ${level(say("workbench.catalog-board.cp.lv-paper"), say("workbench.catalog-board.cp.lv-paper-body"), row)}
      ${level(say("workbench.catalog-board.cp.lv-current"), say("workbench.catalog-board.cp.lv-current-body"), current)}
      ${level(say("workbench.catalog-board.cp.lv-float"), say("workbench.catalog-board.cp.lv-float-body"), `<div class="mw-comp-float">${renderMenu({ items: renderMenuItem({ label: say("workbench.catalog-board.cp.dont-open"), iconName: "arrow" }) + renderMenuItem({ label: say("workbench.catalog-board.cp.dont-hand"), iconName: "sparkles" }) })}</div>`)}
    </div>`)}</div>`);
}

/** One option for settings with short values. */
export function compositionSettingsSection(say: CatalogSay): string {
  const well = (label: string, rows: Array<[string, string]>) => `<p class="mw-rails__label">${escapeHtml(label)}</p>${renderWell({ label, rows: rows.map(([name, value]) => ({ name, value })) })}`;
  const page = measured(say, `${renderPageHead({ title: say("workbench.catalog-board.cp.set-title") })}<div class="mw-comp-settings">
      ${well(say("workbench.catalog-board.cp.set-text"), [[say("workbench.catalog-board.cp.set-font"), say("workbench.catalog-board.cp.v-skin")], [say("workbench.catalog-board.cp.set-mono"), "JetBrains Mono"], [say("workbench.catalog-board.cp.set-density"), say("workbench.catalog-board.cp.v-standard")]])}
      ${well(say("workbench.catalog-board.cp.set-display"), [[say("workbench.catalog-board.cp.set-theme"), say("workbench.catalog-board.cp.v-system")], [say("workbench.catalog-board.cp.set-lang"), say("workbench.catalog-board.cp.v-lang")]])}</div>`, "mw-comp-stage--narrow");
  return section("composition-settings", escapeHtml(say("workbench.catalog-board.cp.wells-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.cp.wells-spec")), page)}</div>`);
}

/** How to interpret the sample measurements. */
export function compositionBudgetSection(say: CatalogSay): string {
  const rows = BUDGET_KEYS.map(key => `<tr><th scope="row">${escapeHtml(say(BUDGET_LABELS[key]))}</th><td>≤ ${COMPOSITION_BUDGET[key]}</td><td>${escapeHtml(say(BUDGET_REASONS[key]))}</td></tr>`).join("");
  return section("composition-budget", escapeHtml(say("workbench.catalog-board.cp.budget-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.cp.budget-spec")), `<table class="mw-comp-budget"><tbody>${rows}</tbody></table><p class="mw-comp-note">${escapeHtml(say("workbench.catalog-board.cp.budget-note"))}</p>`)}</div>`);
}

export const COMPOSITION_BOARD_STYLES = `
  .mw-comp-measured { display: grid; gap: 8px; box-sizing: border-box; inline-size: 100%; }
  .mw-comp-reading { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; min-height: 18px; color: var(--muted); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
  .mw-comp-reading b { margin-inline-start: 4px; color: var(--ink); font-weight: var(--weight-title, 600); }
  .mw-comp-reading [data-over] b { text-decoration: underline dotted; text-underline-offset: 3px; }
  .mw-comp-stage { display: grid; gap: 28px; box-sizing: border-box; width: 100%; max-width: 760px; padding: 36px 40px 40px 68px; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
  .mw-comp-stage--narrow { max-width: 560px; }
  .mw-comp-settings { display: grid; gap: 4px; }
  .mw-comp-settings .mw-well { margin-block-end: 24px; }
  .mw-comp-was { gap: 12px; padding: 24px; }
  .mw-comp-was__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
  .mw-comp-was__head h3 { margin: 0; font-size: 20px; font-weight: var(--weight-title, 600); }
  .mw-comp-was__head p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
  .mw-catalog .mw-comp-was__card { width: auto; }
  .mw-comp-was__card { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px; box-shadow: var(--lift-1, var(--shadow-soft)); }
  .mw-comp-was__card strong { font-size: 15px; font-weight: var(--weight-title, 600); }
  .mw-comp-was__card p { margin: 2px 0 8px; color: var(--muted); font-size: 12px; }
  .mw-comp-rules { display: grid; margin: 0; padding: 0; max-width: 760px; list-style: none; counter-reset: rule; }
  .mw-comp-rules li { display: grid; grid-template-columns: 20px 116px minmax(0, 1fr); gap: 12px; align-items: baseline; min-height: 40px; padding: 9px 0; font-size: 13px; line-height: 22px; counter-increment: rule; }
  .mw-comp-rules li::before { content: counter(rule); color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; }
  .mw-comp-rules li + li { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  .mw-comp-rules strong { color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-comp-rules span { color: var(--ink-soft); }
  .mw-comp-levels { box-sizing: border-box; width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 32px 48px; max-width: 880px; padding: 32px 40px; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
  .mw-comp-level { display: grid; gap: 12px; align-content: start; min-width: 0; }
  .mw-comp-level > p { display: grid; gap: 2px; margin: 0; font-size: 13px; }
  .mw-comp-level > p strong { color: var(--ink); font-weight: var(--weight-title, 600); }
  .mw-comp-level > p span { color: var(--muted); font-size: 12px; }
  .mw-comp-level__body { padding-inline-start: 28px; }
  .mw-comp-level__body > .mw-well { margin-inline-start: -28px; }
  .mw-comp-float { margin-inline-start: -28px; }
  .mw-comp-float .mw-menu { position: static; display: grid; width: 200px; }
  .mw-comp-budget { max-width: 760px; border-collapse: collapse; font-size: 13px; line-height: 22px; }
  .mw-comp-budget th, .mw-comp-budget td { padding: 9px 24px 9px 0; text-align: start; vertical-align: baseline; }
  .mw-comp-budget tr + tr { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  .mw-comp-budget th { color: var(--ink); font-weight: var(--weight-control, 500); white-space: nowrap; }
  .mw-comp-budget td:nth-child(2) { color: var(--ink); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .mw-comp-budget td:last-child { color: var(--ink-soft); }
  .mw-comp-note { margin: 12px 0 0; color: var(--muted); font-size: 12px; }
  @media (max-width: 560px) { .mw-comp-stage { padding: 24px 16px 24px 44px; } .mw-comp-was { padding: 16px; } .mw-comp-rules li { grid-template-columns: 20px minmax(0, 1fr); } .mw-comp-rules span { grid-column: 2; } }
`;
