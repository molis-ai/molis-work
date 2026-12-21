import { EXTERNAL_SESSION_LIST_DEFAULT, type ExternalSessionHistoryOutput, type ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { sessionsApi } from "./api.js";
import { type DetailViewState, renderDetailPane } from "./detail-view.js";

interface Reader {
  readonly detailEl: HTMLElement;
  detail: DetailViewState | null;
  detailSeq: number;
  rows: ExternalSessionRow[];
  pageCursors: Array<string | null>;
  total: number;
  droidRows: ExternalSessionRow[] | null;
}

export function paintReader(ctx: Reader, loading = false) {
  const rows = ctx.droidRows ?? ctx.rows;
  const index = rows.findIndex(row => row.session_key === ctx.detail?.row.session_key);
  const offset = ctx.droidRows ? 0 : (ctx.pageCursors.length - 1) * EXTERNAL_SESSION_LIST_DEFAULT;
  renderDetailPane(ctx.detailEl, ctx.detail, index < 0 ? -1 : offset + index, ctx.droidRows?.length ?? ctx.total, loading);
}

export async function readHistory(key: string, query: string, current: () => boolean) {
  const history = await sessionsApi.history({ session_key: key, ...(query ? { query } : {}) });
  const cursors = new Set<string>();
  while (current() && query && history.search?.next_cursor && !cursors.has(history.search.next_cursor)) {
    const after = history.search.next_cursor;
    cursors.add(after);
    const next = await sessionsApi.history({ session_key: key, query, from: { after } });
    history.matches.push(...next.matches);
    history.search = next.search;
    if (next.stopped) {
      history.stopped = next.stopped;
      history.read_state = "partial";
      break;
    }
  }
  return history;
}

function hitPosition(history: ExternalSessionHistoryOutput, index: number) {
  let n = index;
  for (const { position, ranges } of history.matches) {
    if (n < ranges.length) return position;
    n -= ranges.length;
  }
  return null;
}

export async function stepHit(ctx: Reader, direction: number) {
  const detail = ctx.detail, hist = detail?.history;
  if (!detail || !hist) return;
  const total = hist.matches.reduce((n, m) => n + m.ranges.length, 0);
  if (!total) return;
  const hit = ((detail.hit ?? 0) + direction + total) % total;
  const position = hitPosition(hist, hit);
  if (!position) return;
  const seq = ++ctx.detailSeq;
  const found = { ...detail, hit, loadingEarlier: false, error: null, retry: undefined };
  if (detail.entries.some(e => e.position === position)) ctx.detail = found;
  else {
    try {
      const next = await sessionsApi.history({ session_key: detail.row.session_key, from: { around: position } });
      if (seq !== ctx.detailSeq) return;
      ctx.detail = { ...found, entries: next.entries, olderCursor: next.older_cursor, history: { ...next, matches: hist.matches, search: hist.search } };
    } catch (error) {
      if (seq !== ctx.detailSeq) return;
      ctx.detail = { ...detail, loadingEarlier: false, error, retry: () => {
        if (seq === ctx.detailSeq) {
          ctx.detail = { ...detail, loadingEarlier: false, error: null };
          void stepHit(ctx, direction);
        }
      } };
    }
  }
  paintReader(ctx);
}

export function revealSearch(root: HTMLElement) {
  const bar = root.querySelector<HTMLElement>(".sessions-detail-search");
  if (!bar) return;
  bar.hidden = false;
  const field = bar.querySelector<HTMLInputElement>("[data-detail-query]")!;
  field.focus();
  field.select();
}

export function closeReaderLayer(root: HTMLElement): boolean {
  const origin = root.querySelector<HTMLElement>(".sessions-origin:not([hidden])");
  if (origin) {
    origin.hidden = true;
    root.querySelector<HTMLElement>(".sessions-detail-meta [data-detail-origin]")?.focus();
    return true;
  }
  const search = root.querySelector<HTMLElement>(".sessions-detail-search:not([hidden])");
  if (!search) return false;
  search.hidden = true;
  root.querySelector<HTMLElement>("[data-detail-find]")?.focus();
  return true;
}
