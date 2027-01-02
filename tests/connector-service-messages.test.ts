/** What is pulled of one account and one kind of message, once for all that take it (S-97, 120-4). */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ConnectorPollResult } from "@molis-ai/molis-work-contracts/services/connector-host";
import { takeMessages } from "../horizontal/connectors/dist/service-messages.js";

/** A service that tells `e1`, `e2`… in order, `e1@open` of an item that stands so; a cursor says how many were told. */
async function service(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-04T01:00:00.000Z") });
  const home = await mkdtemp(join(tmpdir(), "service-messages-")), stream = { home, connection_id: randomUUID(), integration_id: "tracker", marker: "as signed in" }, asked: unknown[] = [];
  t.after(() => rm(home, { recursive: true, force: true }));
  const s = { events: [] as string[], fails: undefined as Extract<ConnectorPollResult, { ok: false }> | undefined, page: 100, /** What came before this many is not kept by the service any more. */ kept: 0 };
  const take = async (by: string, cursor: unknown, options: { own?: boolean; marker?: string } = {}) => {
    const { result } = await takeMessages({ ...stream, ...(options.marker ? { marker: options.marker } : {}) }, { cursor, by, ...(options.own ? { own: true } : {}) }, async from => {
      const at = (from as { told?: number } | null)?.told ?? 0, upto = Math.min(at + s.page, s.events.length);
      asked.push(at);
      await new Promise(resolve => setImmediate(resolve));
      return { receipt_id: randomUUID(), driver_id: "tracker", started_at: "", completed_at: "", result: s.fails ?? (at < s.kept ? { ok: false, mode: "live", failure: "stale_history", message: "not kept" } : undefined) ?? { ok: true, mode: "live", cursor_after: { told: upto }, ...(upto < s.events.length ? { more: true } : {}),
        events: s.events.slice(at, upto).map(one => ({ raw_event_id: one.split("@")[0]!, provider_dedupe_id: one, occurred_at: null, observed_at: "", payload: {}, ...(one.includes("@") ? { message: { kind: "item", id: one.split("@")[0]!, state: one.split("@")[1]! } } : {}) })) } };
    });
    return result.ok ? { told: result.events.map(one => one.raw_event_id + (one.message ? `@${one.message.state}` : "")), cursor: result.cursor_after } : { failed: result.failure };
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
  // The same item, told of twice, is told twice where it stands otherwise by then.
  s.events.push("e4@open"); await take("feed", { told: 3 });
  later(2);
  s.events.push("e4@open", "e4@done"); await take("feed", { told: 4 });
  assert.deepEqual(await take("wait", { told: 3 }), { told: ["e4@open", "e4@done"], cursor: { told: 6 } });
});

test("S-97 120-4 one that was away, or begins later, is asked for from where it is once, misses nothing and holds nobody back", async t => {
  const { s, asked, take, later } = await service(t);
  s.events.push("e1", "e2", "e3");
  assert.deepEqual(await take("feed", { told: 2 }), { told: ["e3"], cursor: { told: 3 } });
  s.events.push("e4");
  // From before anything that is held here: it reads for itself up to now.
  assert.deepEqual([await take("wait", { told: 1 }), asked], [{ told: ["e2", "e3", "e4"], cursor: { told: 4 } }, [2, 1]]);
  // How far the other had got is known, and nothing is asked twice for it.
  assert.deepEqual([await take("feed", { told: 3 }), asked.length], [{ told: ["e4"], cursor: { told: 4 } }, 3]);
  later(2);
  // A first read is for who makes it alone.
  assert.deepEqual([await take("other", null, { own: true }), asked.at(-1)], [{ told: ["e1", "e2", "e3", "e4"], cursor: { told: 4 } }, 0]);
  s.page = 1;
  // As long as there is more for it, it reads on by itself.
  assert.deepEqual(await take("last", { told: 0 }), { told: ["e1"], cursor: { told: 1 } });
});

test("S-97 120-4 a first read keeps nobody waiting, and what the others took while it ran is still told to it", async t => {
  await service(t);
  const home = await mkdtemp(join(tmpdir(), "service-messages-")), stream = { home, connection_id: randomUUID(), integration_id: "tracker", marker: "as signed in" };
  t.after(() => rm(home, { recursive: true, force: true }));
  let upto = 1, answer = () => {};
  const held = new Promise<void>(resolve => { answer = resolve; }), take = async (by: string, from: number | null, wait?: Promise<void>) => {
    const { result } = await takeMessages(stream, { cursor: from === null ? null : { told: from }, by, ...(from === null ? { own: true } : {}) }, async cursor => {
      const at = (cursor as { told: number } | null)?.told ?? 0, seen = upto;
      await wait;
      return { receipt_id: randomUUID(), driver_id: "tracker", started_at: "", completed_at: "", result: { ok: true, mode: "live", cursor_after: { told: seen }, events: Array.from({ length: seen - at }, (_, n) => ({ raw_event_id: `e${at + n + 1}`, provider_dedupe_id: "", occurred_at: null, observed_at: "", payload: {} })) } };
    });
    assert.ok(result.ok);
    return { told: result.events.map(one => one.raw_event_id), cursor: result.cursor_after };
  };
  const first = take("wait", null, held);
  await new Promise(resolve => setImmediate(resolve));
  upto = 2;
  assert.deepEqual(await take("feed", 1), { told: ["e2"], cursor: { told: 2 } });
  answer();
  assert.deepEqual(await first, { told: ["e1"], cursor: { told: 1 } });
  t.mock.timers.tick(120_000);
  assert.deepEqual([await take("wait", 1), await take("feed", 2)], [{ told: ["e2"], cursor: { told: 2 } }, { told: [], cursor: { told: 2 } }]);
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
  later(11);
  s.fails = { ok: false, mode: "live", failure: "network", message: "no connection" };
  assert.deepEqual([await take("wait", { told: 0 }), await take("wait", { told: 1 })], [{ told: ["e1"], cursor: { told: 1 } }, { failed: "network" }]);
  s.fails = { ok: false, mode: "live", failure: "rate_limited", message: "slow down", retry_after_at: new Date(Date.now() + 600_000).toISOString() };
  later(2);
  await take("feed", { told: 1 });
  const { length } = asked;
  assert.deepEqual([await take("feed", { told: 1 }), asked.length], [{ failed: "rate_limited" }, length]);
  assert.deepEqual([await take("feed", { told: 1 }, { marker: "signed in anew" }), asked.length], [{ failed: "rate_limited" }, length + 1]);
});

test("S-97 120-4 a limit that was over soon takes nothing from the one that met it: it is told all since its own place", async t => {
  const { s, take } = await service(t);
  s.events.push("e1", "e2", "e3");
  await take("feed", { told: 2 });
  s.fails = { ok: false, mode: "live", failure: "rate_limited", message: "slow down", retry_after_at: new Date(Date.now() + 5_000).toISOString() };
  assert.deepEqual(await take("other", { told: 0 }), { failed: "rate_limited" });
  s.fails = undefined;
  t.mock.timers.tick(8_000);
  assert.deepEqual(await take("other", { told: 0 }), { told: ["e1", "e2", "e3"], cursor: { told: 3 } });
});

test("S-97 120-4 what came while nobody took it is told to those it is new to, and not to one that begins after it", async t => {
  const { s, asked, take, later } = await service(t);
  s.events.push("e1");
  await take("feed", { told: 0 });
  later(600);
  s.events.push("e2");
  // It begins: what it finds there is no news to it.
  assert.deepEqual(await take("wait", null, { own: true }), { told: ["e1", "e2"], cursor: { told: 2 } });
  later(2);
  assert.deepEqual(await take("wait", { told: 2 }), { told: [], cursor: { told: 2 } });
  s.events.push("e3");
  later(2);
  const { length } = asked;
  assert.deepEqual([await take("wait", { told: 2 }), asked.length], [{ told: ["e3"], cursor: { told: 3 } }, length + 1], "from then on one request does");
  assert.deepEqual([await take("feed", { told: 1 }), asked.length], [{ told: ["e2", "e3"], cursor: { told: 3 } }, length + 1]);
});

test("S-97 120-4 a place the service does not keep any more is given up for all once, and no request is made from it again", async t => {
  const { s, asked, take, later } = await service(t);
  s.events.push("e1", "e2");
  await take("feed", { told: 0 });
  later(600);
  s.events.push("e3", "e4");
  s.kept = 3;
  assert.deepEqual(await take("feed", { told: 2 }), { failed: "stale_history" });
  assert.deepEqual(await take("feed", { told: 3 }), { told: ["e4"], cursor: { told: 4 } });
  const { length } = asked;
  for (const n of [1, 2, 3]) { later(2); assert.deepEqual([await take("feed", { told: 4 }), asked.length], [{ told: [], cursor: { told: 4 } }, length + n]); }
  // Found out by one that begins meanwhile.
  later(600); s.kept = 5; s.events.push("e5", "e6");
  assert.deepEqual(await take("wait", { told: 5 }), { told: ["e6"], cursor: { told: 6 } });
  later(2);
  // Where the others were is asked for once more, and then by nobody.
  assert.deepEqual([await take("wait", { told: 6 }), asked.slice(-2)], [{ told: [], cursor: { told: 6 } }, [4, 6]]);
  const before = asked.length;
  later(2);
  assert.deepEqual([await take("wait", { told: 6 }), asked.length], [{ told: [], cursor: { told: 6 } }, before + 1]);
});

test("S-97 120-4 a thing that is back where it was is told once more and not again and again, and who takes it says nothing of what an earlier sign-in saw", async t => {
  await service(t);
  const home = await mkdtemp(join(tmpdir(), "service-messages-")), connection_id = randomUUID();
  t.after(() => rm(home, { recursive: true, force: true }));
  let state = "open";
  const ticket = async (by: string, cursor: unknown, marker = "first") => {
    const { result } = await takeMessages({ home, connection_id, integration_id: "ticket", marker }, { cursor, by }, async from => ({ receipt_id: randomUUID(), driver_id: "ticket", started_at: "", completed_at: "", result: { ok: true, mode: "live", cursor_after: { state },
      events: (from as { state: string }).state === state ? [] : [{ raw_event_id: `${state}-${Date.now()}`, provider_dedupe_id: state, occurred_at: null, observed_at: "", payload: { state } }] } }));
    assert.ok(result.ok);
    return result.events.map(one => one.payload.state);
  };
  await ticket("wait", { state }); await ticket("other", { state });
  state = "closed"; t.mock.timers.tick(120_000);
  assert.deepEqual(await ticket("wait", { state: "open" }), ["closed"]);
  state = "open"; t.mock.timers.tick(120_000);
  assert.deepEqual(await ticket("wait", { state: "closed" }), ["open"]);
  for (let n = 0; n < 3; n += 1) { t.mock.timers.tick(120_000); assert.deepEqual(await ticket("wait", { state: "open" }), []); }
  // Signed in anew, maybe by somebody else: what was held is not theirs.
  state = "closed"; t.mock.timers.tick(120_000);
  await ticket("wait", { state: "open" }); state = "open";
  assert.deepEqual(await ticket("other", { state: "open" }, "second"), []);
});

test("S-97 120-4 one that is in the middle of what it reads from the latest back is told what the others got meanwhile, also where nobody knows any more that it is", async t => {
  await service(t);
  for (const restarted of [false, true]) {
    const stream = { home: await mkdtemp(join(tmpdir(), "service-messages-")), connection_id: randomUUID(), integration_id: "channel", marker: "as signed in" }, said = [1, 2, 3, 4, 5];
    t.after(() => rm(stream.home, { recursive: true, force: true }));
    const take = async (by: string, cursor: unknown) => {
      const { result } = await takeMessages(stream, { cursor, by }, async from => {
        const { at, left, latest = at } = from as { at: number; left?: number; latest?: number }, rows = said.filter(one => one > at && (left === undefined || one < left)).reverse(), page = rows.slice(0, 2), top = Math.max(latest, ...page);
        return { receipt_id: randomUUID(), driver_id: "channel", started_at: "", completed_at: "", result: { ok: true, mode: "live", ...(rows.length > 2 ? { more: true, cursor_after: { at, left: page.at(-1), latest: top } } : { cursor_after: { at: top } }),
          events: page.map(one => ({ raw_event_id: String(one), provider_dedupe_id: String(one), occurred_at: null, observed_at: "", payload: {} })) } };
      });
      assert.ok(result.ok);
      return { told: result.events.map(one => one.raw_event_id), cursor: result.cursor_after };
    };
    await take("feed", { at: 5 });
    let wait = await take(restarted ? "before" : "wait", { at: 0 });
    said.push(6); t.mock.timers.tick(120_000);
    await take("feed", { at: 5 });
    const told = [...wait.told];
    for (let n = 0; n < 4; n += 1) { wait = await take("wait", wait.cursor); told.push(...wait.told); }
    assert.deepEqual([told, wait.cursor], [["5", "4", "3", "2", "1", "6"], { at: 6 }]);
  }
});

test("S-97 120-4 no more is held than so many, and whose place is not held any more is asked for from there", async t => {
  const { s, asked, take, later } = await service(t);
  await take("away", { told: 0 }); await take("feed", { told: 0 });
  for (let n = 0; n < 5; n += 1) { s.page = 600; s.events.push(...Array.from({ length: 600 }, (_, at) => `e${n}-${at}`)); later(5); await take("feed", { told: n * 600 }); }
  const before = asked.length, caught_up = await take("away", { told: 600 });
  assert.deepEqual([(caught_up as { told: string[] }).told.length, asked.slice(before)], [600, [600]], "one page of its own");
});
