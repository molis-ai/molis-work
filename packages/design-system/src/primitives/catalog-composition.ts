// The board's 组装 chapter: how parts are put together into a page (DESIGN「Composition」). The same content is drawn twice,
// the way the language asks and the way pages used to be assembled, each with the reading the board takes of it; then the
// four levels, a settings page, and the budget a screen keeps. Drawn by the SDK's renderers; the styles below are scaffolding.
import {
  escapeHtml, renderAlert, renderBadge, renderButton, renderMenu, renderMenuItem, renderPageHead, renderRails, renderWell,
  type RailGroup,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";

const K = "workbench.catalog-board.cp.";
type T = (key: string, values?: Record<string, string | number>) => string;
const reader = (say: CatalogSay): T => (key, values) => say(K + key, values);

/** What one screen may hold before it reads as noise (user 2026-12-04: written into the spec and shown on the board; it does not block a merge). */
export const COMPOSITION_BUDGET = { boxes: 4, shadows: 10, buttons: 12, chars: 420, colors: 5, sizes: 4 } as const;
const BUDGET_KEYS = Object.keys(COMPOSITION_BUDGET) as Array<keyof typeof COMPOSITION_BUDGET>;

/** A stage the board measures, with its reading above it: the counts are filled in by the board's client. */
function measured(t: T, body: string, className = ""): string {
  const labels = Object.fromEntries(BUDGET_KEYS.map(key => [key, t(`b-${key}`)]));
  return `<div class="mw-comp-measured">
      <p class="mw-comp-reading" data-budget-readout data-budget-limits="${escapeHtml(JSON.stringify(COMPOSITION_BUDGET))}" data-budget-labels="${escapeHtml(JSON.stringify(labels))}" aria-label="${escapeHtml(t("budget-readout-label"))}"></p>
      <div class="mw-comp-stage ${className}" data-budget-stage>${body}</div>
    </div>`;
}

function groups(t: T): RailGroup[] {
  return [
    { label: t("g-you"), count: 1, tone: "waiting", rows: [{ state: "answer", name: t("r-confirm"), lead: { note: t("r-confirm-note"), action: renderButton({ label: t("r-confirm-go"), variant: "primary", size: "sm" }) } }] },
    { label: t("g-doing"), count: 3, rows: [
      { state: "running", name: t("r-notes"), agent: "working", fact: t("r-notes-fact"), progress: 0.52, end: t("d-fri") },
      { state: "running", name: t("r-copy"), end: t("d-9") },
      { state: "waiting", name: t("r-quote"), agent: "holding", fact: t("r-quote-fact"), end: t("d-10") },
    ] },
    { label: t("g-next"), count: 2, rows: [{ state: "idle", name: t("r-review"), end: t("d-11") }, { state: "idle", name: t("r-faq"), end: t("d-12") }] },
  ];
}

/**
 * One page, twice. The first is the language: the page's name is the largest thing, the row that waits on the person is
 * the lead, every other row sits on the same four rails, and nothing has a frame. The second holds the same six things
 * the way pages were assembled before: a card a row, states and owners as words in pills, three buttons on every row, a
 * sentence under the heading and a banner that repeats what the rows say.
 */
export function compositionSection(say: CatalogSay): string {
  const t = reader(say);
  const tools = `${renderButton({ label: t("tool-filter"), icon: "filter", iconOnly: true, variant: "ghost", size: "sm" })}${renderButton({ label: t("tool-view"), icon: "columns", iconOnly: true, variant: "ghost", size: "sm" })}${renderButton({ label: t("new"), icon: "plus", variant: "secondary", size: "sm" })}`;
  const good = measured(t, `${renderPageHead({ title: t("page-title"), count: t("page-count", { n: 6 }), actions: tools })}${renderRails({ label: t("page-title"), groups: groups(t) })}`);
  const card = (name: string, description: string, state: [string, "warning" | "info"], owner: string, due: string) => `<article class="mw-card mw-comp-was__card"><div><strong>${escapeHtml(name)}</strong><p>${escapeHtml(description)}</p>
      <div class="mw-catalog__row">${renderBadge({ label: state[0], tone: state[1] })}${renderBadge({ label: owner, tone: "neutral" })}${renderBadge({ label: due, tone: "neutral" })}</div></div>
      <div class="mw-catalog__row">${renderButton({ label: t("dont-open"), variant: "secondary", size: "sm" })}${renderButton({ label: t("dont-hand"), variant: "secondary", size: "sm" })}${renderButton({ label: t("dont-more"), icon: "more", variant: "ghost", size: "sm" })}</div></article>`;
  const bad = measured(t, `<header class="mw-comp-was__head"><div><h3>${escapeHtml(t("page-title"))}</h3><p>${escapeHtml(t("dont-lede"))}</p></div>
        <div class="mw-catalog__row">${renderButton({ label: t("dont-help"), icon: "question", variant: "ghost", size: "sm" })}${renderButton({ label: t("tool-filter"), icon: "filter", variant: "secondary", size: "sm" })}${renderButton({ label: t("dont-sort"), icon: "rows", variant: "secondary", size: "sm" })}${renderButton({ label: t("dont-new"), icon: "plus", variant: "primary", size: "sm" })}</div></header>
      ${renderAlert({ tone: "info", title: t("dont-banner"), actions: [{ label: t("dont-open"), variant: "secondary", size: "sm" }] })}
      ${card(t("r-confirm"), t("dont-desc-1"), [t("dont-state-wait"), "warning"], t("dont-owner-agent"), t("dont-due", { d: t("d-today") }))}
      ${card(t("r-notes"), t("dont-desc-2"), [t("dont-state-doing"), "info"], t("dont-owner-agent"), t("dont-due", { d: t("d-fri") }))}
      ${card(t("r-copy"), t("dont-desc-3"), [t("dont-state-doing"), "info"], t("dont-owner-me"), t("dont-due", { d: t("d-9") }))}`, "mw-comp-was");
  const rules = `<ol class="mw-comp-rules">${["sheet", "lead", "rails", "words", "colour", "actions", "flow", "flat"].map(id => `<li><strong>${escapeHtml(t(`rule-${id}`))}</strong><span>${escapeHtml(t(`rule-${id}-body`))}</span></li>`).join("")}</ol>`;
  return section("composition", escapeHtml(t("title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(t("do-spec")), good)}
      ${specimen(escapeHtml(t("dont-spec")), bad)}
      ${specimen(escapeHtml(t("rules-spec")), rules)}
    </div>`);
}

/** Four levels, told apart by tone: a well sits below the paper, the current thing is a step of tone, and only what floats for a moment casts a shadow. */
export function compositionLevelsSection(say: CatalogSay): string {
  const t = reader(say);
  const row = renderRails({ label: t("lv-paper"), groups: [{ label: t("g-next"), rows: [{ state: "idle", name: t("r-review"), end: t("d-11") }, { state: "idle", name: t("r-faq"), end: t("d-12") }] }] });
  const current = renderRails({ label: t("lv-current"), groups: [{ label: t("g-doing"), rows: [{ state: "running", name: t("r-copy"), end: t("d-9"), current: true }, { state: "waiting", name: t("r-quote"), end: t("d-10") }] }] });
  const level = (id: string, body: string) => `<div class="mw-comp-level"><p><strong>${escapeHtml(t(`lv-${id}`))}</strong><span>${escapeHtml(t(`lv-${id}-body`))}</span></p><div class="mw-comp-level__body">${body}</div></div>`;
  return section("composition-levels", escapeHtml(t("levels-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(t("levels-spec")), `<div class="mw-comp-levels">
      ${level("well", renderWell({ label: t("set-text"), rows: [{ name: t("set-font"), value: t("v-skin") }, { name: t("set-density"), value: t("v-standard") }] }))}
      ${level("paper", row)}
      ${level("current", current)}
      ${level("float", `<div class="mw-comp-float">${renderMenu({ items: renderMenuItem({ label: t("dont-open"), iconName: "arrow" }) + renderMenuItem({ label: t("dont-hand"), iconName: "sparkles" }) })}</div>`)}
    </div>`)}</div>`);
}

/** A settings page in the language: a row a setting, its name on the left and what it is now on the right, rows of one kind in one flat well, no sentence a row. */
export function compositionSettingsSection(say: CatalogSay): string {
  const t = reader(say);
  const well = (label: string, rows: Array<[string, string]>) => `<p class="mw-rails__label">${escapeHtml(label)}</p>${renderWell({ label, rows: rows.map(([name, value]) => ({ name, value })) })}`;
  const page = measured(t, `${renderPageHead({ title: t("set-title") })}<div class="mw-comp-settings">
      ${well(t("set-text"), [[t("set-font"), t("v-skin")], [t("set-mono"), "JetBrains Mono"], [t("set-density"), t("v-standard")]])}
      ${well(t("set-display"), [[t("set-theme"), t("v-system")], [t("set-lang"), t("v-lang")]])}</div>`, "mw-comp-stage--narrow");
  return section("composition-settings", escapeHtml(t("wells-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(t("wells-spec")), page)}</div>`);
}

/** The budget of one screen: six counts the board can take of any stage, and what each stands for. */
export function compositionBudgetSection(say: CatalogSay): string {
  const t = reader(say);
  const rows = BUDGET_KEYS.map(key => `<tr><th scope="row">${escapeHtml(t(`b-${key}`))}</th><td>≤ ${COMPOSITION_BUDGET[key]}</td><td>${escapeHtml(t(`b-${key}-why`))}</td></tr>`).join("");
  return section("composition-budget", escapeHtml(t("budget-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(t("budget-spec")), `<table class="mw-comp-budget"><tbody>${rows}</tbody></table><p class="mw-comp-note">${escapeHtml(t("budget-note"))}</p>`)}</div>`);
}

export const COMPOSITION_BOARD_STYLES = `
  .mw-comp-measured { display: grid; gap: 8px; box-sizing: border-box; inline-size: 100%; }
  .mw-comp-reading { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; min-height: 18px; color: var(--muted); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
  .mw-comp-reading b { margin-inline-start: 4px; color: var(--ink); font-weight: var(--weight-title, 600); }
  .mw-comp-reading [data-over] b { color: var(--red); }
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
  .mw-comp-levels { box-sizing: border-box; width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 32px 48px; max-width: 880px; padding: 32px 40px; border-radius: var(--r-sheet, 14px); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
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
