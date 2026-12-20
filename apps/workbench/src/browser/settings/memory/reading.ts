import type {
  MemoryPageFilter,
  MemoryPageRequest,
  MemorySource,
  MemoryFormalKind,
  MemoryState as ItemState,
} from "@molis-ai/molis-work-contracts/services/memory";
import { paintNavigation, unread } from "./navigation.js";
import { el, type MemoryPage } from "./page.js";
import { restoreCommands } from "./pending.js";
import type { Cursor, MemoryState } from "./state.js";

function pageInput({ filters, scope }: MemoryState, cursor?: string): MemoryPageRequest & { filter: MemoryPageFilter } {
  const filter: MemoryPageFilter = {};
  if (filters.kind) filter.kinds = [filters.kind as MemoryFormalKind];
  if (filters.source) filter.sources = [filters.source as MemorySource];
  if (filters.state) filter.states = [filters.state as ItemState];
  if (filters.lifecycle) filter.lifecycles = [filters.lifecycle];
  if (filters.scene === "unclassified") filter.unclassified = true;
  else if (filters.scene) filter.scenes = [filters.scene];
  if (filters.expired) filter.expired = filters.expired === "true";
  return {
    scope,
    filter,
    ...(filters.query.trim() ? { query: filters.query.trim() } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

export function invalidateRead(page: MemoryPage) {
  const { state, part, paintRetries, paint } = page;
  state.reader?.abort();
  state.reader = undefined;
  state.reading = false;
  state.readFailed = true;
  for (const [id, command] of state.pendingCommands) {
    if (command.shortTitle) state.pendingCommands.set(id, { ...command, title: command.shortTitle });
  }
  paintRetries();
  if (state.data) {
    state.data = {
      ...state.data,
      items: [],
      candidates: [],
      changes: [],
      pairs: [],
      cursor: undefined,
      exhausted: false,
      total: { kind: "unknown" },
    };
    paint();
  }
  part("list").replaceChildren(el("li", "memory-empty settings-muted", unread()));
  paintNavigation(page);
}

export async function readPage(page: MemoryPage, cursor?: string, trail: Cursor[] = [], overview = false) {
  const { state, api, part, root, paint, fail } = page;
  state.reader?.abort();
  const active = (state.reader = new AbortController()),
    input = pageInput(state, cursor);
  state.reading = true;
  state.readFailed = false;
  part("error").hidden = true;
  paintNavigation(page);
  try {
    const first = overview ? await api.overview(state.scope, active.signal) : undefined;
    const result =
      first && !Object.keys(input.filter).length && !input.query && !cursor
        ? first
        : await api.page(input, active.signal);
    const operations = await api.operations(state.scope, undefined, active.signal);
    if (state.reader !== active || !root.isConnected) return;
    restoreCommands(page, operations, true, first?.plugin_titles || state.data?.plugin_titles);
    if (state.removing) {
      invalidateRead(page);
      return;
    }
    state.data = { ...state.data, ...first, ...result };
    state.currentCursor = cursor;
    state.previous = trail;
    paint();
  } catch (failure) {
    if (state.reader === active && root.isConnected) {
      state.readFailed = true;
      fail(failure);
      part("list").replaceChildren(el("li", "memory-empty settings-muted", unread()));
    }
  } finally {
    if (state.reader === active) {
      state.reading = false;
      paintNavigation(page);
    }
  }
}

export async function readPairs({ state, api, root, paintPairs }: MemoryPage) {
  if (state.session) return;
  const active = state.reader;
  const result = await api.pairs(state.scope);
  if (state.reader !== active || !root.isConnected || state.removing) return;
  if (state.data) state.data.pairs = result.pairs;
  state.pairsOpened = true;
  paintPairs(result.pairs);
}

export async function load(page: MemoryPage) {
  await readPage(page, undefined, [], true);
  if (page.state.pairsOpened) await readPairs(page);
}
