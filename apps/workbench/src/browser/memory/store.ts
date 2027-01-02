import { memoryBoardRow } from "@molis-ai/molis-work-contracts/services/memory-cards";
import type { MemoryBoard, MemoryBoardRow, MemoryCandidate, MemoryCardChange, MemoryCardChangeResult, MemoryChangeResult, MemoryForgetting, MemoryItem } from "@molis-ai/molis-work-contracts/services/memory";

/** The 「记忆」 page and the block beside it look at the same memories, so they share one reading of them (116-3). */
export const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
const BASE = "/api/memory";
export const read = <T>(path: string): Promise<T> => molisWorkRequest<T>(BASE + path);
/** Each press is one request: sent again after a lost answer it is not done twice. */
export const send = <T>(path: string, body: object): Promise<T> => molisWorkRequest<T>(BASE + path, { body: { ...body, operation_id: crypto.randomUUID() } });

/** Memories the person just forgot, with what went along: their rows stay where they were, with the way back, until the minute is over. One can be in two. */
interface Leaving { id: string; rows: MemoryBoardRow[]; until: number; timer: number; asked?: boolean; batch?: string }

type Listener = () => void;
const listeners = new Set<Listener>(), leaving = new Map<string, Leaving>();
let board: MemoryBoard | undefined, failure: unknown, reading: Map<string, MemoryBoardRow> | undefined;
/** Something changed the memories elsewhere: a conversation, the settings, or another window while this one was behind. */
export function watchElsewhere(): void {
  const again = () => { if (board) void store.load(); };
  document.addEventListener("molis-work:memory-changed", event => { if (!ours(event)) again(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) again(); });
}
const changed = () => { for (const listener of [...listeners]) listener(); };
/** Said to the conversations and the settings after a change made here, which is read again here already. */
const tellElsewhere = () => document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { from: "memory" } }));
export const ours = (event: Event): boolean => (event as CustomEvent<{ from?: string }>).detail?.from === "memory";

export const store = {
  get board() { return board; },
  get failure() { return failure; },
  get reading() { return !!reading; },
  watch(listener: Listener, signal?: AbortSignal): void {
    listeners.add(listener);
    signal?.addEventListener("abort", () => listeners.delete(listener), { once: true });
  },
  /** Reads everything again. What is on screen stays until the answer is here; only the latest answer counts. */
  load(): Promise<void> {
    // Even the first list can arrive after a newer detail. Keep only versions received during this read.
    const latest = new Map<string, MemoryBoardRow>();
    const run = read<MemoryBoard>("/board").then(next => {
      if (reading !== latest) return;
      if (latest.size) next.rows = next.rows.map(row => {
        const current = latest.get(row.memory_id);
        return current && current.version > row.version ? current : row;
      });
      board = next;
      failure = undefined;
    }, error => { if (reading === latest) failure = error; })
      .finally(() => { if (reading === latest) { reading = undefined; changed(); } });
    reading = latest;
    changed();
    return run;
  },
  /** The detail can arrive even when the list could not be read. Keep both on the latest known text. */
  receive(item: MemoryItem): void {
    const id = item.memory_id, row = store.row(id);
    if ((row && row.version >= item.version) || (!row && !reading)) return;
    const received = memoryBoardRow(item);
    if (reading && (reading.get(id)?.version ?? 0) < item.version) reading.set(id, received);
    if (row) store.patch(id, received);
  },
  /** A change the page knows the outcome of already, shown before the next reading. */
  patch(id: string, next: Partial<MemoryBoardRow>): void {
    if (board) board = { ...board, rows: board.rows.map(row => row.memory_id === id ? { ...row, ...next } : row) };
    changed();
  },
  row: (id: string): MemoryBoardRow | undefined => board?.rows.find(row => row.memory_id === id) ?? [...leaving.values()].flatMap(one => one.rows).find(row => row.memory_id === id),
  leaving: (id: string): Leaving | undefined => naming(id)[0],
  /** How many others left with it, and come back with it. */
  along: (id: string): number => memoriesIn(naming(id)) - 1,
  /** Group only the receipts of a single press, even if a row is restored and forgotten again. */
  undoBatches(): Map<string, number> {
    const there = [...leaving.values()].filter(one => one.batch && !one.asked && one.until > Date.now());
    return new Map([...new Set(there.map(one => one.batch!))].map(batch => [batch, memoriesIn(there.filter(one => one.batch === batch))]));
  },
  /** Every row there is to draw, the ones just forgotten at their old places. */
  rows(): MemoryBoardRow[] {
    if (!board) return [];
    const all = new Map([...[...leaving.values()].flatMap(one => one.rows), ...board.rows].map(row => [row.memory_id, row])), order = new Map(places.map((id, at) => [id, at]));
    return [...all.values()]
      .sort((a, b) => (order.get(a.memory_id) ?? -1) - (order.get(b.memory_id) ?? -1));
  },
};
/** Where each row stood when something was last forgotten: the rest never moves up under the pointer. */
let places: string[] = [];

/** The receipts this memory is in. */
const naming = (id: string): Leaving[] => [...leaving.values()].filter(one => one.rows.some(row => row.memory_id === id));
const memoriesIn = (all: readonly Leaving[]): number => new Set(all.flatMap(one => one.rows.map(row => row.memory_id))).size;
const failed = (error: unknown) => window.molisToast?.(molisWorkRequest.text(error), { tone: "error" });

/** `shown`: the rows as they were before it was asked for; the board may have been read again since. */
function putAway({ forget_id: id, memory_ids, until: over }: MemoryForgetting, shown: readonly MemoryBoardRow[]): Leaving {
  const until = Date.parse(over), ids = new Set(memory_ids), rows = shown.filter(row => ids.has(row.memory_id));
  // The minute is the Host's: this page's clock only takes the rows away with it, out of any later receipt too.
  const timer = window.setTimeout(() => { leaving.delete(id); for (const one of leaving.values()) one.rows = one.rows.filter(row => !ids.has(row.memory_id)); changed(); }, Math.max(0, until - Date.now()));
  const receipt: Leaving = { id, rows, until, timer };
  leaving.set(id, receipt);
  // A read that started before this receipt can no longer speak for the board, even between two writes of a batch.
  reading = undefined;
  if (board) board = { ...board, rows: board.rows.filter(one => !ids.has(one.memory_id)) };
  changed();
  return receipt;
}

/** Each is forgotten by itself, so that each row brings back its own memory; several at once can all be brought back in one press too. */
export async function forget(ids: readonly string[]): Promise<void> {
  const rows = ids.flatMap(id => store.row(id) ?? []), gone: Leaving[] = [], shown = store.rows();
  if (!rows.length) return;
  places = shown.map(row => row.memory_id);
  for (const row of rows) try {
    // One chosen here may have gone along with another of them.
    if (!gone.some(one => one.rows.some(({ memory_id }) => memory_id === row.memory_id))) gone.push(putAway(await send<MemoryForgetting>("/forget", { memory_ids: [row.memory_id] }), shown));
  } catch (error) { failed(error); break; }
  if (gone.length > 1) for (const receipt of gone) receipt.batch = gone[0]!.id;
  void store.load();
  if (!gone.length) return;
  tellElsewhere();
  const words = say("workbench.memory-page.forgotten-n", { count: memoriesIn(gone) });
  window.molisAnnounce?.(words);
}

/** One that went along with two others is back only when both are. */
export async function takeBack(id: string): Promise<void> { await takeBackAll(naming(id)); }
/** All of one receipt, for the notice that says what went: also what was not on this page when it did. */
export async function takeBackReceipt(receipt: string): Promise<void> {
  const one = leaving.get(receipt);
  await takeBackAll(one ? [...new Set([one, ...one.rows.flatMap(row => naming(row.memory_id))])] : []);
}
async function takeBackAll(all: readonly Leaving[]): Promise<void> {
  if (all.some(one => one.asked || one.until <= Date.now())) return;
  for (const one of all) one.asked = true;
  for (const [at, one] of all.entries()) if (!await restore(one)) { for (const rest of all.slice(at + 1)) rest.asked = false; return; }
}

async function restore(one: Leaving): Promise<boolean> {
  one.asked = true;
  try {
    await send("/forget/" + encodeURIComponent(one.id) + "/undo", {});
    window.clearTimeout(one.timer);
    leaving.delete(one.id);
    if (board) {
      const present = new Set([...board.rows, ...[...leaving.values()].flatMap(other => other.rows)].map(row => row.memory_id));
      board = { ...board, rows: [...board.rows, ...one.rows.filter(row => !present.has(row.memory_id))] };
    }
    void store.load();
    tellElsewhere();
    return true;
  } catch (error) {
    one.asked = false;
    failed(error);
    changed();
    return false;
  }
}

/** Claim the whole selection before the first await. The Host may end each window at a different time. */
export async function restoreBatch(batch: string): Promise<void> {
  const receipts = [...leaving.values()].filter(one => one.batch === batch && !one.asked);
  if (!receipts.length) return;
  for (const one of receipts) one.asked = true;
  changed();
  const ended = { restored: [] as Leaving[], expired: [] as Leaving[], unknown: [] as Leaving[] };
  for (const one of receipts) {
    if (one.until <= Date.now() || !leaving.has(one.id)) {
      leaving.delete(one.id);
      window.clearTimeout(one.timer);
      ended.expired.push(one);
    } else ended[await restore(one) ? "restored" : "unknown"].push(one);
  }
  const [restored, expired, unknown] = [ended.restored, ended.expired, ended.unknown].map(memoriesIn) as [number, number, number];
  if (expired) changed();
  const message = expired || unknown ? say("workbench.memory-page.restore-batch", { restored, expired, unknown })
    : say("workbench.memory-page.restored-count", { count: restored });
  window.molisToast?.(message, { tone: unknown || expired ? "warning" : "success" });
}

/** 移回列表: looked at now. */
export async function moveBack(id: string): Promise<void> {
  try { await send("/look", { memory_ids: [id] }); store.patch(id, { looked_at: new Date().toISOString() }); void store.load(); } catch (error) { failed(error); }
}

interface Change { memory_id: string; action: string; [field: string]: unknown }
/** One change of one memory; everything is read again behind it. Refused, it throws, for whoever still holds the person's words. */
export async function applyChange(body: Change, done?: string): Promise<MemoryChangeResult> {
  const shown = store.rows(), result = await send<MemoryChangeResult>(body.action === "erase" ? "/erase" : "/change", body), undo = result.change.undoable ? result.change.change_id : undefined, also = result.also_forgotten;
  const saved = result.memory;
  if (saved?.memory_id === body.memory_id) store.receive(saved);
  // What went with it stays at its place with the way back, as anything just forgotten does.
  if (also) { places = shown.map(row => row.memory_id); putAway(also, shown); }
  void store.load();
  tellElsewhere();
  if (done) window.molisToast?.(done, undo ? { undo: async () => { await undoChange(undo); } } : {});
  return result;
}
export const change = (body: Change, done?: string): Promise<MemoryChangeResult | undefined> => applyChange(body, done).catch(error => { failed(error); void store.load(); return undefined; });
export async function undoChange(id: string): Promise<boolean> {
  try { await send("/changes/" + encodeURIComponent(id) + "/undo", {}); void store.load(); tellElsewhere(); return true; } catch (error) { failed(error); return false; }
}

export async function applyCards(body: MemoryCardChange, done?: string, undo?: MemoryCardChange): Promise<MemoryCardChangeResult> {
  const result = await send<MemoryCardChangeResult>("/cards", body);
  if (board) board = { ...board, categories: result.categories };
  changed();
  void store.load();
  // The directory on the left names the categories.
  document.dispatchEvent(new CustomEvent("molis-work:directory-invalidated", { detail: { surface: "memory" } }));
  if (done) window.molisToast?.(done, undo ? { undo: async () => { await changeCards(undo); } } : {});
  return result;
}
export const changeCards = (body: MemoryCardChange, done?: string, undo?: MemoryCardChange): Promise<MemoryCardChangeResult | undefined> => applyCards(body, done, undo).catch(error => { failed(error); return undefined; });

/** Answers one of what waits: kept, or not wanted. */
export async function settle(id: string, keep: boolean, seen: DOMStringMap): Promise<void> {
  const candidate: MemoryCandidate | undefined = board?.waiting?.find(one => one.candidate_id === id);
  if (!candidate) return;
  // A newer board can arrive before the old button is replaced. Use only the comparison on that button.
  const expected_version = Number(seen.memoryVersion), expected_target_version = Number(seen.memoryTargetVersion);
  const correcting = keep && !!candidate.supersedes;
  if (!expected_version || correcting && !expected_target_version) return store.load();
  try {
    await send(`/candidates/${encodeURIComponent(candidate.candidate_id)}/${keep ? "accept" : "discard"}`, { expected_version, ...(correcting ? { expected_target_version } : {}) });
    if (board?.waiting) board = { ...board, waiting: board.waiting.filter(one => one.candidate_id !== candidate.candidate_id) };
    changed();
  } catch (error) { failed(error); }
  await store.load();
  document.dispatchEvent(new CustomEvent("molis-work:directory-invalidated", { detail: { surface: "memory" } }));
}
