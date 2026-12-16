/** AP3 visual layer: directory-ledger. */
export const DIRECTORY_LEDGER_STYLES = `  /* Tree rows: chrome spacing, node grid, title tracking, relations, footer, compact density. */
  .tree-chrome,
  body[data-desktop-shell="true"] .tree-chrome { gap: 8px; }
  .tree-node { grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  .tree-copy strong { font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.35; letter-spacing: -.008em; }
  .tree-node.is-selected .tree-copy small { color: var(--muted); }
  .tree-relations > summary strong { font-size: 11px; }
  .tree-relations > summary em { min-height: 19px; padding: 1px 4px; border: 1px solid color-mix(in srgb, currentColor 24%, var(--line)); border-radius: 5px; background: color-mix(in srgb, currentColor 6%, var(--rail)); display: inline-flex; align-items: center; font-size: 11px; font-weight: 400; }
  @media (min-width: 761px) {
    html[data-density="compact"] body[data-board-view] .tree-chrome { padding-block: 4px 8px; }
    html[data-density="compact"] body[data-board-view] .tree-node { min-height: 32px; }
    html[data-density="compact"] body[data-board-view] .tree-node { padding-block: 4px; }
    html[data-density="compact"] body[data-board-view] .tree-progress > span { display: none; }
    html[data-density="compact"] body[data-board-view] .tree-progress > i { width: 24px; display: block; }
  }
  @media (max-width: 760px) {
    .tree-chrome,
    body[data-desktop-shell="true"] .tree-chrome { align-content: start; }
  }
  /* Directory rail: the tree pane, its resizer and heading. */
  @media (min-width: 761px) {
    body[data-desktop-shell="true"] .tree-resizer::after { width: 8px; }
    body[data-desktop-shell="true"] .desktop-directory-panel { grid-row: 2; overflow: hidden; }
    body[data-desktop-shell="true"] .tree-row { border-radius: 8px; }
    body[data-desktop-shell="true"] .tree-row:hover,
    body[data-desktop-shell="true"] .tree-row:has(.tree-node.is-selected) { background: var(--nav-active); }
  }

  /* Unified directory ledger: Goals establish the row grammar; Inbox, Feed,
     and Sources reuse the same interaction surface without sharing domain state. */
  body[data-desktop-shell="true"] .directory-list-row {
    min-width: 0;
    border: 0;
    border-radius: 8px;
    color: var(--ink-soft);
    background: transparent;
    transition: color 130ms var(--ease-quint), background 130ms var(--ease-quint), box-shadow 130ms var(--ease-quint);
  }
  body[data-desktop-shell="true"] .directory-row-state {
    min-width: 0;
    min-height: 20px;
    padding: 1px 8px;
    border: 1px solid color-mix(in srgb, currentColor 24%, var(--line));
    border-radius: 5px;
    color: var(--muted);
    background: color-mix(in srgb, currentColor 5%, var(--paper));
    display: inline-flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    font-size: 11px;
    font-style: normal;
    font-weight: 400;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

