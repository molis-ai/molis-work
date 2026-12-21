import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { homeKey } from "@molis-ai/molis-work-storage";
import { hostLog } from "@molis-ai/molis-work-host-base";

/**
 * What this process keeps in memory for each Home it serves, in one place per Home (62-4B-2d). A table that belongs to a Home is a slot
 * here, not a module-level Map keyed by some spelling of the Home's path: every slot of a Home is found by one name, the Home's real path
 * in the disk's letter case (`homeKey`). A slot is made the first time it is asked for and lives as long as one of two things:
 *
 * - `host` (the default): the Home's Host in this process. When the Host lets the Home go (`releaseHomeTables`, the last step of its
 *   close), each such slot's `release` runs and the slot is dropped, so a Home opened again starts with none of the last Host's services,
 *   grants or connections. An owner that ends its own table earlier (a close step, the Home's stores being released) drops it then.
 * - `process`: the process. For what the other entries on this machine (the CLI, an MCP call, a catalog opened without a Host) share with
 *   a Host while it runs and after it closes: the owners a project deletion clears, the connector registry, folder grants, the membership
 *   epoch, the permission service used without a Host (user decision 2026-12-21). And for tables that empty themselves: subscriptions
 *   (`homeListeners`) and requests under way leave with their subscriber or request, never with a Host: one still listening must hear every
 *   revocation (C-09), and a request still running must stay where a change can abort it. Such a table goes when its last entry does.
 *
 * Other operations under way (a refresh, a lock, a held folder) keep their own markers where they run, for the same reason.
 */
export interface HomeSlot<T> {
  readonly name: string;
  readonly create: (home: string) => T;
  readonly release?: (value: T) => void;
  readonly lifetime: "host" | "process";
}

export function homeSlot<T>(name: string, create: (home: string) => T,
  options: { readonly release?: (value: T) => void; readonly lifetime?: "host" | "process" } = {}): HomeSlot<T> {
  return { name, create, lifetime: options.lifetime ?? "host", ...(options.release ? { release: options.release } : {}) };
}

const homes = new Map<string, Map<HomeSlot<unknown>, unknown>>();
/**
 * A path's real path, read once: a link to a Home is never moved while a Host holds it. The Host's release forgets every spelling of its
 * Home, so a Home opened again (a test's, a restore's, a link pointed elsewhere) is resolved afresh. One not made yet is asked again.
 */
const known = new Map<string, string>();

/** The one name of a Home in memory, however its path is spelled. */
export function homeTablesKey(home: string): string {
  const given = known.get(home);
  if (given !== undefined) return given;
  try {
    const real = realpathSync.native(resolve(home));
    known.set(home, real);
    return real;
  } catch { return homeKey(home); }
}

/** The slot's value for `home`, made the first time it is asked for. `create` is given the Home's path as this caller spelled it. */
export function homeTable<T>(home: string, slot: HomeSlot<T>): T {
  const key = homeTablesKey(home);
  let slots = homes.get(key);
  if (!slots) homes.set(key, slots = new Map());
  if (slots.has(slot as HomeSlot<unknown>)) return slots.get(slot as HomeSlot<unknown>) as T;
  const value = slot.create(home);
  slots.set(slot as HomeSlot<unknown>, value);
  return value;
}

/** The slot's value for `home` when it has one; never makes one. */
export function existingHomeTable<T>(home: string, slot: HomeSlot<T>): T | undefined {
  return homes.get(homeTablesKey(home))?.get(slot as HomeSlot<unknown>) as T | undefined;
}

/** Drops the slot of `home` (running its `release`), only while it still holds `value` when one is given. */
export function dropHomeTable<T>(home: string, slot: HomeSlot<T>, value?: T): void {
  const key = homeTablesKey(home), slots = homes.get(key);
  if (!slots?.has(slot as HomeSlot<unknown>)) return;
  const current = slots.get(slot as HomeSlot<unknown>) as T;
  if (value !== undefined && current !== value) return;
  slots.delete(slot as HomeSlot<unknown>);
  if (slots.size === 0) forgetHome(key);
  slot.release?.(current);
}

/** Drops `slot` in every Home `covers` takes in: for an owner whose table ends on a broader event (the Home's held stores released). */
export function dropHomeTablesWhere<T>(slot: HomeSlot<T>, covers: (home: string) => boolean): void {
  for (const [home, slots] of [...homes]) if (slots.has(slot as HomeSlot<unknown>) && covers(home)) dropHomeTable(home, slot);
}

/** One live value per Home (a running service, the owner it was bound to), kept in a slot of its own. */
export interface HomeBinding<T> {
  get(home: string): T | undefined;
  /** Makes `value` the Home's; answers how to step down, which leaves a later value of the same Home in place. */
  bind(home: string, value: T): () => void;
  /** Steps `value` down from `home`, when it is still the Home's. */
  drop(home: string, value: T): void;
}

export function homeBinding<T>(name: string, options: { readonly lifetime?: "host" | "process"; readonly release?: (value: T) => void } = {}): HomeBinding<T> {
  const { release } = options;
  const slot = homeSlot<{ value: T | undefined }>(name, () => ({ value: undefined }), {
    ...(options.lifetime ? { lifetime: options.lifetime } : {}),
    ...(release ? { release: (holder: { value: T | undefined }) => { if (holder.value !== undefined) release(holder.value); } } : {}),
  });
  return {
    get: home => existingHomeTable(home, slot)?.value,
    bind(home, value) {
      const holder = homeTable(home, slot);
      holder.value = value;
      return () => { if (holder.value === value) { holder.value = undefined; dropHomeTable(home, slot, holder); } };
    },
    drop(home, value) {
      const holder = existingHomeTable(home, slot);
      if (holder?.value === value) { holder.value = undefined; dropHomeTable(home, slot, holder); }
    },
  };
}

/**
 * Who listens to something of a Home. A subscription leaves with its subscriber (the table goes with the last one), never with a Host:
 * whoever still listens hears every event, whether or not a Host serves the Home.
 */
export interface HomeListeners<L> {
  add(home: string, listener: L): () => void;
  /** The Home's listeners now, as a copy: one may leave while the others are told. */
  of(home: string): readonly L[];
}

export function homeListeners<L>(name: string): HomeListeners<L> {
  const slot = homeSlot<Set<L>>(name, () => new Set(), { lifetime: "process" });
  return {
    add(home, listener) {
      const set = homeTable(home, slot);
      set.add(listener);
      return () => { set.delete(listener); if (set.size === 0) dropHomeTable(home, slot, set); };
    },
    of: home => [...existingHomeTable(home, slot) ?? []],
  };
}

/**
 * The end of a Host's hold on `home`, after its lock is given back: every `host` slot of the Home is released and dropped, each release
 * tried whatever another's does; `process` slots stay. A release that fails is written down: the Home is already let go.
 */
export function releaseHomeTables(home: string): void {
  const key = homeTablesKey(home), slots = homes.get(key);
  if (!slots) return;
  for (const [slot, value] of [...slots]) {
    if (slot.lifetime !== "host") continue;
    slots.delete(slot);
    try { slot.release?.(value); } catch (error) { hostLog.warn("host", "home_table_release_failed", error, { table: slot.name }); }
  }
  if (slots.size === 0) homes.delete(key);
  forgetSpellings(key);
}

function forgetHome(key: string): void {
  homes.delete(key);
  forgetSpellings(key);
}

function forgetSpellings(key: string): void {
  for (const [given, real] of known) if (real === key) known.delete(given);
}
