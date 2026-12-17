const STORAGE_STYLES = `
  .storage-page { container: storage-page / inline-size; }
  .storage-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; min-height: 40px; margin-bottom: 20px; }
  .storage-head > p { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; }
  .storage-head strong { color: var(--ink); font-size: 28px; font-weight: var(--weight-title, 600); line-height: 1.2; font-variant-numeric: tabular-nums; }
  .storage-head strong:empty { display: none; }
  .storage-page > [data-storage-error] { margin-bottom: 12px; }
  .storage-page > [data-storage-retry] { margin-bottom: 20px; }
  /* One set of columns for every row, so the bars start and end together and can be compared. */
  .storage-rows { display: grid; grid-template-columns: minmax(0, 11em) minmax(0, 1fr) auto 14px; column-gap: 16px; margin: 0 0 16px; padding: 0; list-style: none; font-size: 13px; }
  .storage-waiting { grid-column: 1 / -1; padding: 18px 0; }
  .storage-row { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; border-top: 1px solid var(--line); }
  .storage-row > * { grid-column: 1 / -1; }
  .storage-row:last-child { border-bottom: 1px solid var(--line); }
  .storage-row__head { display: grid; grid-template-columns: subgrid; align-items: center; row-gap: 4px; min-height: 52px; padding: 8px 0; color: var(--ink); }
  .storage-page button.storage-row__head { border: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
  .storage-row__head > svg { width: 14px; height: 14px; color: var(--faint); transition: transform var(--dur-move) var(--ease-quint); }
  .storage-row__head[aria-expanded="true"] > svg { transform: rotate(90deg); }
  .storage-row__head:hover > svg { color: var(--ink-soft); }
  .storage-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; overflow-wrap: anywhere; }
  .storage-row__head > .storage-name { font-weight: var(--weight-control, 500); }
  .storage-size { grid-column: 3; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .storage-what { color: var(--muted); font-size: 12px; line-height: 1.5; }
  .storage-row__body { padding-bottom: 16px; }
  .storage-page .mw-table { table-layout: fixed; }
  .storage-page .mw-table :is(th, td) { padding: 8px 0 8px 12px; text-align: right; font-variant-numeric: tabular-nums; }
  .storage-page .mw-table :is(th, td):first-child { width: 34%; padding-left: 0; text-align: left; }
  .storage-page .mw-table td { white-space: nowrap; }
  .storage-page .mw-table tbody th { box-shadow: none; color: var(--ink); font-size: 13px; font-weight: 400; letter-spacing: 0; }
  .storage-page .mw-table tbody tr { border-top: 1px solid var(--line); }
  .storage-page .mw-table tbody tr > td { box-shadow: none; }
  .storage-unread { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0; padding: 12px 0 0; color: var(--muted); font-size: 12px; }
  .storage-unread [aria-disabled="true"] { opacity: var(--busy-dim, .65); }
  .storage-row[data-storage-row="shared"] > .storage-unread { padding: 0 0 16px; }
  .storage-note { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.8; }
  .storage-note a { display: inline-block; margin-left: 4px; }
  @container storage-page (max-width: 560px) {
    .storage-rows { grid-template-columns: minmax(0, 1fr) auto 14px; }
    .storage-row__head > .mw-progress { display: none; }
    .storage-size { grid-column: 2; }
    .storage-page .mw-table { table-layout: auto; }
    .storage-page .mw-table :is(th, td):first-child { width: auto; }
    .storage-what { grid-row: 2; grid-column: 1 / -1; }
  }
`;

export function addStorageStyles(): void {
  if (document.querySelector("style[data-storage-styles]")) return;
  const style = document.createElement("style");
  style.dataset.storageStyles = "";
  style.textContent = STORAGE_STYLES;
  document.head.append(style);
}
