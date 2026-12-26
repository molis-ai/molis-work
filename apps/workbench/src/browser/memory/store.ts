import type { MemoryBoard, MemoryBoardRow, MemoryCandidate, MemoryCardChange, MemoryCardChangeResult, MemoryChangeResult, MemoryForgetting } from "@molis-ai/molis-work-contracts/services/memory";

/** The 「记忆」 page and the block beside it look at the same memories, so they share one reading of them (116-3). */
export const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
const BASE = "/api/memory";
export const read = <T>(path: string): Promise<T> => molisWorkRequest<T>(BASE + path);
/** Each press is one request: sent again after a lost answer it is not done twice. */
export const send = <T>(path: string, body: object): Promise<T> => molisWorkRequest<T>(BASE + path, { body: { ...body, operation_id: crypto.randomUUID() } });

/** Memories the person just forgot: their rows stay where they were, with the way back, until the minute is over. */
interface Leaving { id: string; rows: MemoryBoardRow[]; until: number; timer: number; asked?: boolean }

type Listener = () => void;
const listeners = new Set<Listener>(), leaving = new Map<string, Leaving>();
let board: MemoryBoard | undefined, failure: unknown, reading: Promise<void> | undefined;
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
    const run: Promise<void> = read<MemoryBoard>("/board").then(next => { if (reading === run) { board = next; failure = undefined; } }, error => { if (reading === run) failure = error; })
      .finally(() => { if (reading === run) { reading = undefined; changed(); } });
    reading = run;
    changed();
    return run;
  },
  /** A change the page knows the outcome of already, shown before the next reading. */
  patch(id: string, next: Partial<MemoryBoardRow>): void {
    if (board) board = { ...board, rows: board.rows.map(row => row.memory_id === id ? { ...row, ...next } : row) };
    changed();
  },
  row: (id: string): MemoryBoardRow | undefined => board?.rows.find(row => row.memory_id === id) ?? [...leaving.values()].flatMap(one => one.rows).find(row => row.memory_id === id),
  leaving: (id: string): Leaving | undefined => [...leaving.values()].find(one => one.rows.some(row => row.memory_id === id)),
  /** Every row there is to draw, the ones just forgotten at their old places. */
  rows(): MemoryBoardRow[] {
    if (!board) return [];
    const gone = [...leaving.values()].flatMap(one => one.rows), order = new Map(places.map((id, at) => [id, at]));
    return [...board.rows, ...gone.filter(row => !board!.rows.some(one => one.memory_id === row.memory_id))]
      .sort((a, b) => (order.get(a.memory_id) ?? -1) - (order.get(b.memory_id) ?? -1));
  },
};
/** Where each row stood when something was last forgotten: the rest never moves up under the pointer. */
let places: string[] = [];

const failed = (error: unknown) => window.molisToast?.(molisWorkRequest.text(error), { tone: "error" });

/** Each is forgotten by itself, so that each row brings back its own memory; several at once can all be brought back in one press too. */
export async function forget(ids: readonly string[]): Promise<void> {
  const rows = ids.flatMap(id => store.row(id) ?? []), gone: string[] = [];
  if (!rows.length) return;
  places = store.rows().map(row => row.memory_id);
  for (const row of rows) try {
    const answer = await send<MemoryForgetting>("/forget", { memory_ids: [row.memory_id] }), until = Date.parse(answer.until);
    // The minute is the Host's: this page's clock only takes the row away with it.
    const timer = window.setTimeout(() => { leaving.delete(answer.forget_id); changed(); }, Math.max(0, until - Date.now()));
    leaving.set(answer.forget_id, { id: answer.forget_id, rows: [row], until, timer });
    // A read that started before this receipt can no longer speak for the board, even between two writes of a batch.
    reading = undefined;
    if (board) board = { ...board, rows: board.rows.filter(one => one.memory_id !== row.memory_id) };
    gone.push(row.memory_id);
    changed();
  } catch (error) { failed(error); break; }
  void store.load();
  if (!gone.length) return;
  tellElsewhere();
  const words = say("workbench.memory-page.forgotten-n", { count: gone.length });
  if (gone.length === 1) window.molisAnnounce?.(words);
  else window.molisToast?.(words, { undo: async () => { for (const id of gone) await takeBack(id); } });
}

export async function takeBack(id: string): Promise<void> {
  const one = store.leaving(id);
  if (!one || one.asked) return;
  one.asked = true;
  try {
    await send("/forget/" + encodeURIComponent(one.id) + "/undo", {});
    window.clearTimeout(one.timer);
    leaving.delete(one.id);
    if (board) {
      const present = new Set(board.rows.map(row => row.memory_id));
      board = { ...board, rows: [...board.rows, ...one.rows.filter(row => !present.has(row.memory_id))] };
    }
    void store.load();
    tellElsewhere();
    // Refused or unanswered, the row and its way back stay for the rest of the minute: the timer takes them away, as the Host does.
  } catch (error) { one.asked = false; failed(error); }
}

interface Change { memory_id: string; action: string; [field: string]: unknown }
/** One change of one memory; everything is read again behind it. Refused, it throws, for whoever still holds the person's words. */
export async function applyChange(body: Change, done?: string): Promise<MemoryChangeResult> {
  const result = await send<MemoryChangeResult>(body.action === "erase" ? "/erase" : "/change", body), undo = result.change.undoable ? result.change.change_id : undefined;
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
export async function settle(id: string, keep: boolean): Promise<void> {
  const candidate: MemoryCandidate | undefined = board?.waiting?.find(one => one.candidate_id === id);
  if (!candidate) return;
  try {
    await send(`/candidates/${encodeURIComponent(candidate.candidate_id)}/${keep ? "accept" : "discard"}`, { expected_version: candidate.version });
    if (board?.waiting) board = { ...board, waiting: board.waiting.filter(one => one.candidate_id !== candidate.candidate_id) };
    changed();
  } catch (error) { failed(error); }
  await store.load();
  document.dispatchEvent(new CustomEvent("molis-work:directory-invalidated", { detail: { surface: "memory" } }));
}
