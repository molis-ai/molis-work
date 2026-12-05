/**
 * How parts are put together into a page (DESIGN「Composition」): one sheet with no boxes in it, one lead, rows on shared
 * rails, few words. Flat throughout: no gradient, no glow, no coloured shadow; structure comes from type, room and tone.
 * `.mw-rails` restyles the item row (`.mw-item`) it holds, so a row is the same part everywhere.
 */
export const COMPOSITION_STYLES = `
  .mw-page-head {
    display: flex; align-items: center; gap: 12px; min-inline-size: 0;
    h1 { flex: 1 1 auto; min-inline-size: 0; margin: 0; overflow: hidden; color: var(--ink); font-size: 30px; line-height: 40px; font-weight: var(--weight-title, 600); letter-spacing: -.03em; text-overflow: ellipsis; white-space: nowrap; }
    h1 small { margin-inline-start: 10px; color: var(--muted); font-size: 13px; font-weight: var(--weight-body, 400); letter-spacing: 0; }
  }
  .mw-page-head__actions { display: flex; flex: none; align-items: center; gap: 4px; }
  .mw-page-head__actions > .mw-btn--primary { margin-inline-start: 4px; }

  .mw-agent-dot { display: inline-block; flex: none; inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--accent); }
  .mw-agent-dot[data-working="true"] { animation: mw-agent-working 1.6s ease-in-out infinite; }
  @keyframes mw-agent-working { 50% { opacity: .3; } }

  .mw-rails { --mw-rails-lead: 28px; container: mw-rails / inline-size; display: grid; grid-template-columns: minmax(0, 1fr); gap: 36px; min-inline-size: 0; }
  .mw-rails__group { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; min-inline-size: 0; }
  .mw-rails__group > ul { display: grid; grid-template-columns: minmax(0, 1fr); margin: 0 -12px; padding: 0; list-style: none; }
  .mw-rails__label { display: flex; align-items: center; gap: 6px; block-size: 28px; margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; font-weight: var(--weight-control, 500); }
  .mw-rails__label small { font-size: 12px; font-weight: var(--weight-body, 400); }
  .mw-rails__group[data-tone="waiting"] .mw-rails__label { color: var(--amber); }
  /* The text axis: a row's ring hangs to the left of it, so labels, names and the page's head start on one line. */
  .mw-rails .mw-item { position: relative; gap: 0; min-height: 44px; margin-inline-start: calc(var(--mw-rails-lead) * -1); padding: 0 12px; border-radius: var(--r-control, 8px); cursor: default; }
  .mw-rails .mw-item > .mw-state-ring { flex: none; inline-size: 15px; block-size: 15px; margin-inline-end: calc(var(--mw-rails-lead) - 15px); }
  .mw-rails .mw-item + .mw-item::before { content: ""; position: absolute; inset: 0 12px auto calc(12px + var(--mw-rails-lead)); border-block-start: 1px solid var(--hairline, var(--line)); }
  .mw-rails .mw-item:is(:hover, :focus-within, [aria-current="true"])::before, .mw-rails .mw-item:is(:hover, :focus-within, [aria-current="true"]) + .mw-item::before { opacity: 0; }
  .mw-rails .mw-item[aria-current="true"] { background: var(--nav-active); }
  .mw-rails .mw-item[data-state="done"] strong { color: var(--muted); font-weight: var(--weight-body, 400); }
  .mw-rails .mw-item__end { gap: 16px; margin-inline-start: 16px; }
  .mw-rails__fact { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); white-space: nowrap; }
  .mw-rails__fact[data-agent="working"] { color: var(--accent); }
  .mw-rails__meter { inline-size: 72px; block-size: 2px; margin-inline-start: 2px; border-radius: 1px; background: var(--hairline, var(--line)); }
  .mw-rails__meter i { display: block; inline-size: var(--at, 0%); block-size: 100%; border-radius: 1px; background: var(--accent); }
  .mw-rails__end { min-inline-size: 56px; color: var(--muted); text-align: end; white-space: nowrap; }
  .mw-rails__end[data-soon="true"] { color: var(--ink); }

  .mw-lead-row {
    display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: start; gap: 0 10px; margin-inline-start: calc(var(--mw-rails-lead) * -1 - 4px); margin-inline-end: -4px; padding: 16px;
    border-radius: var(--r-card, 12px); background: var(--amber-soft); color: var(--ink);
    /* The ring centres on the name's line, not on the block of name and note. */
    > .mw-state-ring { inline-size: 17px; block-size: 17px; margin-block-start: 2.5px; }
    strong { display: block; overflow: hidden; font-size: 15px; line-height: 22px; font-weight: var(--weight-title, 600); letter-spacing: -.01em; text-overflow: ellipsis; white-space: nowrap; }
    small { display: block; margin-block-start: 2px; overflow: hidden; color: var(--muted); font-size: 12px; line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }
  }
  .mw-rails .mw-item:focus-within strong, .mw-lead-row:focus-within :is(strong, small) { overflow: visible; white-space: normal; overflow-wrap: anywhere; }
  .mw-lead-row__action { display: flex; align-self: center; gap: 8px; }
  /* Narrow: a row keeps its one line by letting the fact fall back to its dot; the lead's button drops under its words. */
  @container mw-rails (max-width: 520px) { .mw-rails__meter { display: none; } }
  @container mw-rails (max-width: 420px) {
    .mw-rails__words { display: none; }
    .mw-rails__fact:not([data-agent]) { display: none; }
    .mw-rails .mw-item__end { gap: 8px; margin-inline-start: 8px; }
    .mw-lead-row { grid-template-columns: 18px minmax(0, 1fr); row-gap: 12px; }
    .mw-lead-row :is(strong, small) { white-space: normal; }
    .mw-lead-row__action { grid-column: 2; }
  }

  .mw-well { display: grid; padding: 0 16px; border-radius: var(--r-card, 12px); background: var(--surface-soft); }
  .mw-well__row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto 14px; align-items: center; gap: 8px; inline-size: 100%; min-block-size: 48px; padding: 0; border: 0; background: none;
    color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    strong { overflow: hidden; font-weight: var(--weight-control, 500); text-overflow: ellipsis; white-space: nowrap; }
    span { color: var(--muted); white-space: nowrap; transition: color var(--dur-hover, 130ms) var(--ease-quint); }
    svg { inline-size: 14px; block-size: 14px; color: var(--muted); transition: transform var(--dur-hover, 130ms) var(--ease-quint); }
  }
  .mw-well__row + .mw-well__row { box-shadow: inset 0 1px 0 var(--hairline, var(--line)); }
  .mw-well__row:hover span { color: var(--ink); }
  .mw-well__row:hover svg { transform: translateX(2px); }
  .mw-well__row:focus-visible { outline: var(--focus-stroke, 2px solid var(--accent)); outline-offset: 2px; border-radius: 4px; }
  @media (prefers-reduced-motion: reduce) { .mw-agent-dot[data-working="true"] { animation: none; } }
`;
