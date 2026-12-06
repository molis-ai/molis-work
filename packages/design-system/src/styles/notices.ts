/** The bell, the list it opens and one notice in it. */
export const NOTICE_STYLES = `
  .mw-notice-bell { position: relative; display: inline-grid; }
  .mw-notice-bell__count, .mw-notice-bell__dot { position: absolute; pointer-events: none; box-shadow: 0 0 0 2px var(--paper); }
  .mw-notice-bell__count {
    inset-block-start: -2px; inset-inline-start: calc(100% - 14px); min-inline-size: 16px; block-size: 16px; padding: 0 4px;
    border-radius: 8px; background: var(--action); color: var(--action-ink);
    font-size: 11px; line-height: 16px; font-weight: var(--weight-title, 600); font-variant-numeric: tabular-nums; text-align: center; white-space: nowrap;
  }
  .mw-notice-bell__dot { inset-block-start: 4px; inset-inline-end: 4px; inline-size: 7px; block-size: 7px; border-radius: 50%; background: var(--accent); }
  .mw-notices {
    display: flex; flex-direction: column; inline-size: min(100%, 380px); max-block-size: 480px; overflow: hidden;
    border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--popover, var(--paper)); box-shadow: var(--lift-2); color: var(--ink);
  }
  .mw-notices > header { display: flex; align-items: center; gap: 4px; flex: none; min-block-size: 44px; padding: 6px 8px 6px 16px; border-block-end: 1px solid var(--line); }
  .mw-notices > header h3 { flex: 1; min-inline-size: 0; margin: 0; font-size: 13px; line-height: 20px; font-weight: var(--weight-title, 600); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-notices > ul { display: grid; gap: 2px; margin: 0; padding: 4px; list-style: none; overflow: hidden auto; }
  .mw-notice {
    position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr); column-gap: 10px; align-items: start;
    padding: 10px 12px 10px 18px; border-radius: var(--r-row, 10px);
    &:hover, &:focus-within { background: var(--nav-hover); }
    &[data-unread]::before { content: ""; position: absolute; inset-inline-start: 6px; inset-block-start: 21px; inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--accent); }
    &[data-unread] strong { font-weight: var(--weight-title, 600); }
  }
  .mw-notice__mark { display: grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: 8px; background: var(--rail); color: var(--ink-soft); svg { inline-size: 16px; block-size: 16px; } }
  .mw-notice__copy {
    display: grid; gap: 2px; min-inline-size: 0;
    strong { color: var(--ink); font-size: 13px; line-height: 20px; font-weight: var(--weight-control, 500); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; color: var(--ink-soft); font-size: 12px; line-height: 18px; }
    small { color: var(--muted); font-size: 11px; line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  .mw-notice:focus-within .mw-notice__copy > * { display: block; overflow: visible; white-space: normal; overflow-wrap: anywhere; -webkit-line-clamp: unset; line-clamp: unset; }
  .mw-notice__actions { grid-column: 2; display: flex; flex-wrap: nowrap; gap: 8px; margin-block-start: 8px; min-inline-size: 0; }
`;
