import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { connectRealtimeRoom, type RealtimeBridge, type RealtimeEvent, type RealtimeMessage } from "@molis-ai/molis-work-plugin-sdk/realtime-room";

const actor = { id: "connection", userId: "user", kind: "human" as const };
type Operation = Extract<RealtimeEvent, { type: "op" }>;

function channel() {
  const links: Array<{
    after: number;
    send: RealtimeMessage[];
    receive(event: RealtimeEvent): void;
    closed: boolean;
  }> = [];
  const bridge: RealtimeBridge = {
    open(room, after, receive) {
      assert.equal(room, "shared");
      const link = { after, send: [] as RealtimeMessage[], receive, closed: false };
      links.push(link);
      return { send(message) { link.send.push(message); }, close() { link.closed = true; } };
    },
  };
  return { realtime: bridge, links };
}

test("two room clients consume the same ordered operations; reconnect replays then submits only outstanding ids", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = channel(), b = channel();
  const logA: Operation[] = [], logB: Operation[] = [];
  const first = connectRealtimeRoom(a, "shared", e => { if (e.type === "op") logA.push(e); });
  const second = connectRealtimeRoom(b, "shared", e => { if (e.type === "op") logB.push(e); });
  t.after(() => { first.close(); second.close(); });
  await setImmediate();
  for (const link of [a.links[0]!, b.links[0]!]) link.receive({ type: "ready", readOnly: false });
  await setImmediate();
  const alpha = first.submit({ add: "alpha" }), beta = second.submit({ add: "beta" });
  const [opA, opB] = [alpha, beta].map((id, index): Operation => ({
    type: "op", id, seq: index + 1, value: (index === 0 ? a : b).links[0]!.send[0]!.value, participant: actor,
  }));
  a.links[0]!.receive(opA!);
  a.links[0]!.receive(opB!);
  b.links[0]!.receive(opA!);
  b.links[0]!.receive({ type: "disconnected" }); // acknowledgement lost after the server committed beta
  await setImmediate();
  const offline = second.submit("offline", true);
  second.presence({ cursor: 17 });
  t.mock.timers.tick(250);
  assert.equal(b.links[1]!.after, 1);
  b.links[0]!.receive({ type: "error", code: "TEAM_SEAT_REVOKED" }); // obsolete connection
  b.links[1]!.receive(opB!);
  b.links[1]!.receive({ type: "ready", readOnly: false });
  await setImmediate();
  assert.deepEqual(b.links[1]!.send, [
    { type: "op", id: offline, value: "offline", ai: true },
    { type: "presence", value: { cursor: 17 }, ai: false },
  ]);
  assert.deepEqual(logA, logB);
});

test("a sequence gap resumes at the last applied op; downgrade and revocation fence pending and new writes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = channel();
  const seen: RealtimeEvent[] = [];
  const room = connectRealtimeRoom(host, "shared", e => seen.push(e));
  t.after(() => room.close());
  const queued = room.submit("before connection");
  await setImmediate();
  host.links[0]!.receive({ type: "op", id: "gapped", seq: 2, participant: actor, value: 42 });
  await setImmediate();
  t.mock.timers.tick(250);
  assert.equal(host.links[1]!.after, 0);
  assert.equal(seen.some(e => e.type === "op"), false);
  host.links[1]!.receive({ type: "ready", readOnly: true });
  await setImmediate();
  assert.deepEqual(host.links[1]!.send, []);
  assert.throws(() => room.submit("new"), /TEAM_SYNC_READ_ONLY/);
  host.links[1]!.receive({ type: "ready", readOnly: false });
  await setImmediate();
  assert.deepEqual(host.links[1]!.send, [{ type: "op", id: queued, value: "before connection", ai: false }]);
  host.links[1]!.receive({ type: "error", code: "TEAM_SEAT_REVOKED" });
  host.links[1]!.receive({ type: "disconnected" });
  await setImmediate();
  assert.equal(host.links[1]!.closed, true);
  t.mock.timers.tick(10_000);
  assert.equal(host.links.length, 2);
  assert.throws(() => room.submit("late"), /REALTIME_CLOSED/);
});

for (const code of ["TEAM_ACCESS_CHANGED", "TEAM_PROJECT_DENIED"]) {
  test(code + " closes the old room without resending the queue on a new connection", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const host = channel();
    const room = connectRealtimeRoom(host, "shared", () => {});
    t.after(() => room.close());
    room.submit("queued");
    await setImmediate();
    host.links[0]!.receive({ type: "error", code });
    host.links[0]!.receive({ type: "disconnected" });
    await setImmediate();
    t.mock.timers.tick(10_000);
    assert.equal(host.links[0]!.closed, true);
    assert.equal(host.links.length, 1);
    assert.throws(() => room.submit("late"), /REALTIME_CLOSED/);
  });
}

test("an AI-only denial settles the rejected chunk while an interrupted human commit retries with its original id", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = channel();
  const room = connectRealtimeRoom(host, "shared", () => {});
  t.after(() => room.close());
  await setImmediate();
  host.links[0]!.receive({ type: "ready", readOnly: false });
  await setImmediate();
  const ai = room.submit("agent", true);
  const human = room.submit("user");
  room.presence({ active: true }, true);
  host.links[0]!.receive({ type: "error", code: "TEAM_AI_DENIED", id: ai });
  host.links[0]!.receive({ type: "error", code: "TEAM_AUTH_UNAVAILABLE", id: human });
  host.links[0]!.receive({ type: "disconnected" });
  await setImmediate();
  t.mock.timers.tick(250);
  host.links[1]!.receive({ type: "ready", readOnly: false });
  await setImmediate();
  assert.deepEqual(host.links[1]!.send, [{ type: "op", id: human, ai: false, value: "user" }]);
});

test("TCO-RT-01: an expired access token reconnects at the applied cursor and retries outstanding edits until the session ends", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = channel();
  const seen: RealtimeEvent[] = [];
  const room = connectRealtimeRoom(host, "shared", event => seen.push(event));
  t.after(() => room.close());
  await setImmediate();
  const first = host.links[0]!;
  first.receive({ type: "ready", readOnly: false });
  first.receive({ type: "op", seq: 1, id: "from-peer", value: "earlier edit", participant: actor });
  await setImmediate();
  const id = room.submit("pending edit");
  first.receive({ type: "error", code: "UNAUTHORIZED", id });
  await setImmediate();
  assert.equal(first.closed, true);
  assert.deepEqual(seen.map(event => event.type), ["ready", "op", "disconnected"]);
  t.mock.timers.tick(250);
  const renewed = host.links[1]!;
  assert.equal(renewed.after, 1);
  renewed.receive({ type: "ready", readOnly: false });
  await setImmediate();
  assert.deepEqual(renewed.send, [{ type: "op", id, value: "pending edit", ai: false }]);
  renewed.receive({ type: "op", seq: 2, id, value: "pending edit", participant: actor });
  renewed.receive({ type: "error", code: "SESSION_EXPIRED" });
  await setImmediate();
  assert.equal(seen.at(-1)?.type, "error");
  assert.throws(() => room.submit("new"), /REALTIME_CLOSED/);
  t.mock.timers.tick(10_000);
  assert.equal(host.links.length, 2);
});

test("an op cannot leave before disk confirmation, and a failed draft is never reported saved", async t => {
  const channelHost = channel();
  const held = Promise.withResolvers<never[]>();
  const host = {...channelHost, drafts: {
    teamRecovery: true as const, async read() { return null; }, async write() {}, async compareAndSwap(){return false;},
    async room(_key: string, change?: unknown) { return change ? held.promise : []; },
  }};
  const seen: RealtimeEvent[] = [];
  const room = connectRealtimeRoom(host, "shared", e => seen.push(e));
  t.after(()=>room.close());
  await setImmediate();
  const link = host.links[0]!;
  link.receive({type:"ready", readOnly:false, participant:actor});
  await setImmediate();
  room.submit("pending");
  link.receive({type:"ready",readOnly:false,participant:actor});
  await setImmediate();
  assert.deepEqual(link.send,[]);
  held.reject(new Error("disk full"));
  await setImmediate();
  assert.equal(link.closed,true);
  assert.deepEqual(seen.at(-1),{type:"error",code:"REALTIME_DRAFT_FAILED"});
  assert.deepEqual(link.send,[]);
});
