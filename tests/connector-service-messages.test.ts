/** What is pulled of one account and one kind of message, once for all that take it (S-97, 120-4). */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ConnectorPollResult } from "@molis-ai/molis-work-contracts/services/connector-host";
import { takeMessages } from "../horizontal/connectors/dist/service-messages.js";

/** A service that tells `e1`, `e2`… in order; a cursor says how many were told. */
async function service(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-04T01:00:00.000Z") });
  const home = await mkdtemp(join(tmpdir(), "service-messages-")), stream = { home, connection_id: randomUUID(), integration_id: "tracker", marker: "as signed in" }, asked: unknown[] = [];
  t.after(() => rm(home, { recursive: true, force: true }));
  const s = { events: [] as string[], fails: undefined as Extract<ConnectorPollResult, { ok: false }> | undefined, page: 100 };
  const take = async (by: string, cursor: unknown, options: { own?: boolean; marker?: string } = {}) => {
    const { result } = await takeMessages({ ...stream, ...(options.marker ? { marker: options.marker } : {}) }, { cursor, by, ...(options.own ? { own: true } : {}) }, async from => {
      const at = (from as { told?: number } | null)?.told ?? 0, upto = Math.min(at + s.page, s.events.length);
      asked.push(at);
      await new Promise(resolve => setImmediate(resolve));
      return { receipt_id: randomUUID(), driver_id: "tracker", started_at: "", completed_at: "", result: s.fails ?? { ok: true, mode: "live", cursor_after: { told: upto }, ...(upto < s.events.length ? { more: true } : {}),
        events: s.events.slice(at, upto).map(id => ({ raw_event_id: id, provider_dedupe_id: id, occurred_at: null, observed_at: "", payload: {} })) } };
    });
    return result.ok ? { told: result.events.map(one => one.raw_event_id), cursor: result.cursor_after } : { failed: result.failure };
  };
  return { s, asked, take, later: (minutes: number) => t.mock.timers.tick(minutes * 60_000) };
}

test("S-97 120-4 two that take the same are told the same by one request, also where they ask at once, and each request tells each of them once", async t => {
  const { s, asked, take, later } = await service(t), from = { told: 0 };
  s.events.push("e1");
  const [feed, wait] = await Promise.all([take("feed", from), take("wait", from)]);
  assert.deepEqual([feed, wait, asked], [{ told: ["e1"], cursor: { told: 1 } }, { told: ["e1"], cursor: { told: 1 } }, [0]]);
  s.events.push("e2");
  // The one that asked last asks again when it likes; the other is told what that brought.
  assert.deepEqual(await take("feed", { told: 1 }), { told: ["e2"], cursor: { told: 2 } });
  s.events.push("e3");
  assert.deepEqual([await take("wait", { told: 1 }), asked], [{ told: ["e2"], cursor: { told: 2 } }, [0, 1]]);
  later(2);
  assert.deepEqual([await take("wait", { told: 2 }), asked], [{ told: ["e3"], cursor: { told: 3 } }, [0, 1, 2]]);
  later(2);
  assert.deepEqual([await take("feed", { told: 2 }), asked], [{ told: ["e3"], cursor: { told: 3 } }, [0, 1, 2, 3]]);
});

test("S-97 120-4 one that was away, or begins later, is asked for from where it is once, misses nothing and holds nobody back", async t => {
  const { s, asked, take, later } = await service(t);
  s.events.push("e1", "e2", "e3");
  assert.deepEqual(await take("feed", { told: 2 }), { told: ["e3"], cursor: { told: 3 } });
  s.events.push("e4");
  // From before anything that is held here; what both requests told is told once.
  assert.deepEqual([await take("wait", { told: 1 }), asked], [{ told: ["e2", "e3", "e4"], cursor: { told: 4 } }, [2, 1, 3]]);
  // How far the other had got is known, and nothing is asked twice for it.
  assert.deepEqual([await take("feed", { told: 3 }), asked.length], [{ told: ["e4"], cursor: { told: 4 } }, 3]);
  later(2);
  // A first read is for who makes it alone.
  assert.deepEqual([await take("other", null, { own: true }), asked.at(-1)], [{ told: ["e1", "e2", "e3", "e4"], cursor: { told: 4 } }, 0]);
  s.page = 1;
  // As long as there is more for it, it reads on by itself.
  assert.deepEqual(await take("last", { told: 0 }), { told: ["e1"], cursor: { told: 1 } });
});

test("S-97 120-4 nobody asks before the service said so, unless it is signed in anew; what is held is told while it does not answer", async t => {
  const { s, asked, take, later } = await service(t);
  s.events.push("e1");
  await take("feed", { told: 0 });
  s.fails = { ok: false, mode: "live", failure: "rate_limited", message: "slow down", retry_after_at: new Date(Date.now() + 600_000).toISOString() };
  later(2);
  assert.deepEqual(await take("feed", { told: 1 }), { failed: "rate_limited" });
  for (const by of ["wait", "feed"]) assert.deepEqual(await take(by, { told: 1 }), { failed: "rate_limited" });
  assert.equal(asked.length, 2);
  assert.deepEqual([await take("feed", { told: 1 }, { marker: "signed in anew" }), asked.length], [{ failed: "rate_limited" }, 3]);
  later(11);
  s.fails = { ok: false, mode: "live", failure: "network", message: "no connection" };
  assert.deepEqual([await take("wait", { told: 0 }), await take("wait", { told: 1 })], [{ told: ["e1"], cursor: { told: 1 } }, { failed: "network" }]);
});
