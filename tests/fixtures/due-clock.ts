import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DueEntryRecord } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { PlatformDueOwner } from "../../apps/local-host/dist/partition-platform-services.js";
import { DueTimer, openDueRegistry } from "@molis-ai/molis-work-service-scheduler";

/** A running clock for a time kept by the minute: `toMinute` moves it to just before the next one, which it answers, so that a test need not wait up to a minute. */
export function minuteClock() {
  let ahead = 0;
  const now = () => new Date(Date.now() + ahead);
  return { now, toMinute(before = 1_200): Date { const minute = Math.ceil((now().getTime() + before) / 60_000) * 60_000; ahead = minute - before - Date.now(); return new Date(minute); } };
}

/**
 * The platform's due registry and timer for one platform owner, as the Host gives them to the Assistant, in a Home of the test's. `fire`
 * is one round of the timer; with `live` it runs by itself, as in the Host.
 */
export function dueClock(options: { now?: () => Date; ownerId?: string; live?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), "due-clock-")), now = options.now ?? (() => new Date()), ownerId = options.ownerId ?? "system.assistant";
  const registry = openDueRegistry(home, { now }), owner = (partition_id: string) => ({ install_id: ownerId, plugin_id: ownerId, partition_id });
  let attached: PlatformDueOwner | undefined;
  const failures: unknown[] = [];
  const timer = new DueTimer(registry, { now, failed: (_entry, error) => { failures.push(error); }, expired: entries => attached?.missed(entries),
    wake: async entry => { if (!attached) throw new Error("nobody takes it yet"); await attached.due(entry); } });
  const armed = <T>(value: T): T => { if (options.live) timer.arm(); return value; };
  return {
    registry, timer, failures,
    port: {
      register: (partition: string, entry: { entry_key: string; due_at: string; work?: true }) => armed(registry.register(owner(partition), entry).due_at),
      repeat: (partition: string, key: string, timing: Parameters<typeof registry.repeat>[2]) => armed(registry.repeat(owner(partition), key, timing)?.due_at ?? null),
      missedAt: (partition: string, key: string, dueAt: string) => registry.missedAt(owner(partition), key, dueAt), next: (partition: string, key: string) => registry.readyAt(owner(partition), key),
      cancel: (partition: string, key: string) => { registry.cancel(owner(partition), key); armed(null); },
      attach: (next: PlatformDueOwner) => { attached = next; armed(null); return () => { if (attached === next) attached = undefined; }; },
    },
    entries: (): DueEntryRecord[] => registry.entries().items as DueEntryRecord[],
    fire: () => timer.fire(now()),
    async close() { await timer.close(); registry.close(); rmSync(home, { recursive: true, force: true }); },
  };
}
