// SECURITY-INVARIANTS S-18 (C-09, the third exception the user set on 2026-12-03): once a round's start is refused (its
// authority withdrawn, the Host away), what still lands is the SDK's own bookkeeping of that refusal on the step's board —
// the attempt this start opened settled `refused`, the step left waiting, the continuation it claimed given back
// `eligible` — on that one step and each move once. Any other write in that start, a board write carrying anything more,
// another attempt, another step or a move a second time included, meets the refusal again and writes nothing.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createNodeRuntime, type NodeHost, prologueEffects } from "@molis-ai/molis-work-service-agent-host/testing";

// A real Node Host whose storage the test replaces with an in-memory one, so each write the effects layer lets through is seen.
const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node")) as { createNodeHost: (options: { storageRoot: string }) => NodeHost };
const root = mkdtempSync(join(tmpdir(), "molis-refused-start-"));
after(() => rmSync(root, { recursive: true, force: true }));
const realHost = createNodeHost({ storageRoot: join(root, "runtime") });

type Body = Record<string, unknown>;
const BOARDS = "app~taskboards";
const META = { scope: "global", shape: 2, state: "active" };

function fakeHost() {
  const rows = new Map<string, { version: number; metadata: Body; body: Body }>();
  const writes: string[] = [];
  let conflicts = 0;
  const key = (input: { kind: string; id: string }) => `${input.kind}/${input.id}`;
  const record = (kind: string, id: string) => {
    const row = rows.get(key({ kind, id }));
    return row && { kind, id, version: row.version, updatedAtMs: 0, metadata: row.metadata, hasSecureBody: true, tombstoned: false };
  };
  const commit = (input: { kind: string; id: string; expectedVersion: number; metadata: Body; secureBody?: Uint8Array }) => {
    const held = rows.get(key(input));
    if ((held?.version ?? 0) !== input.expectedVersion) throw new Error("STORAGE_CONFLICT");
    rows.set(key(input), { version: input.expectedVersion + 1, metadata: input.metadata, body: JSON.parse(new TextDecoder().decode(input.secureBody)) as Body });
    writes.push(key(input));
    return record(input.kind, input.id)!;
  };
  const removed = (what: string, input: { kind: string; id: string }) => {
    writes.push(`${what} ${key(input)}`);
    return { kind: input.kind, id: input.id, version: 0, updatedAtMs: 0, metadata: {}, hasSecureBody: false, tombstoned: true };
  };
  const storage: NodeHost["storage"] = {
    get: async (input: { kind: string; id: string }) => record(input.kind, input.id),
    readSecure: async (input: { kind: string; id: string }) => new TextEncoder().encode(JSON.stringify(rows.get(key(input))!.body)),
    list: async () => ({ records: [] }),
    commit: async (input: Parameters<typeof commit>[0]) => commit(input),
    commitBatch: async (inputs: ReadonlyArray<Parameters<typeof commit>[0]>) => {
      if (conflicts > 0) {
        conflicts--;
        throw new Error("STORAGE_CONFLICT");
      }
      return inputs.map(commit);
    },
    remove: async (input: { kind: string; id: string }) => removed("remove", input),
    purge: async (input: { kind: string; id: string }) => { removed("purge", input); },
    discard: async (input: { kind: string; id: string }) => { removed("discard", input); },
  };
  const seed = (kind: string, id: string, version: number, body: Body) => rows.set(key({ kind, id }), { version, metadata: META, body });
  const host: NodeHost = { ...realHost, storage };
  /** The next batch write fails as if another writer moved its rows on first, and writes nothing. */
  const conflictOnce = () => { conflicts++; };
  return { host, rows, writes, seed, conflictOnce };
}

const continuation = { requestKey: "req-1", target: { session: { kind: "session", id: "s1" } }, revision: 3, state: "claimed", claim: { mode: "start" } };
const a0 = { id: "a0", state: "settled", settledAtMs: 1 };
const a1 = { id: "a1", state: "dispatching", requestKey: "start:req-1" };
/** The step before this start: running, with an earlier attempt settled and the continuation it took claimed. */
const before = { id: "n1", title: "写周报", state: "running", dependsOn: [], changedAt: 5, attempts: [a0], continuation };
const head = { kind: "board", id: "b1", key: "k", version: 5, cells: [0], nextCell: 1 };

function seeded(node: Body = before) {
  const fake = fakeHost();
  fake.seed(BOARDS, "b1", 7, head);
  fake.seed(BOARDS, "b1.0", 4, { kind: "cell", board: "b1", cell: 0, node });
  return fake;
}
const row = (id: string, expectedVersion: number, body: Body) => ({ kind: BOARDS, id, expectedVersion, metadata: META, secureBody: new TextEncoder().encode(JSON.stringify(body)) });
/** The board batch the SDK writes for one changed step, over the rows as stored now: the head one version on and that step's cell. */
function batch(fake: ReturnType<typeof fakeHost>, change: (node: Body) => Body, headChange: Body = {}, at = { board: "b1", cell: "b1.0" }) {
  const held = fake.rows.get(`${BOARDS}/${at.board}`)!, cell = fake.rows.get(`${BOARDS}/${at.cell}`)!;
  const version = (held.body.version as number) + 1;
  return [row(at.board, held.version, { ...held.body, version, ...headChange }),
    row(at.cell, cell.version, { ...cell.body, node: { ...change(cell.body.node as Body), changedAt: version } })];
}
const nodeOf = (fake: ReturnType<typeof fakeHost>) => fake.rows.get(`${BOARDS}/b1.0`)!.body.node as Body & { attempts: Body[]; continuation: Body };
const opened = (node: Body) => ({ ...node, attempts: [...(node.attempts as Body[]), a1] });
const settle = (id: string) => (node: Body) => ({ ...node, attempts: (node.attempts as Body[]).map(one => one.id === id ? { ...one, state: "refused", settledAtMs: 9, reason: { code: "ACTION_REVOKED" } } : one) });
const waiting = (node: Body) => ({ ...node, state: "waiting" });
const { claim: _claim, ...unclaimed } = continuation;
const givenBack = (node: Body) => ({ ...node, continuation: { ...unclaimed, revision: 4, state: "eligible" } });

/** A start that opens its attempt on the step while still allowed (the SDK's `openCollaborationAttempt`), then is refused. */
async function refusedStart(fake: ReturnType<typeof fakeHost>, work: (storage: NodeHost["storage"]) => Promise<void>,
  open = async (storage: NodeHost["storage"]) => { await storage.commitBatch(batch(fake, opened)); }, through: "host" | "runtimeHost" = "host") {
  const effects = prologueEffects(fake.host);
  let revoked = false;
  await effects.start({ beforeStart: async () => { if (revoked) throw new Error("授权已撤回"); }, assertBeforeStart: () => undefined }, async () => {
    await open(effects[through].storage);
    revoked = true;
    await assert.rejects(effects.beforeEffect(), /授权已撤回/);
    fake.writes.length = 0;
    await work(effects[through].storage);
  });
}

test("S-18 C-09 a refused start settles the attempt it opened refused, leaves its step waiting and gives back the continuation it claimed", async () => {
  const fake = seeded();
  await refusedStart(fake, async storage => {
    await storage.commitBatch(batch(fake, settle("a1")));
    await storage.commitBatch(batch(fake, waiting));
    await storage.commitBatch(batch(fake, givenBack));
  });
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0"]);
  const node = nodeOf(fake);
  assert.deepEqual([node.state, node.attempts.map(one => [one.id, one.state]), node.continuation.state], ["waiting", [["a0", "settled"], ["a1", "refused"]], "eligible"]);
});

test("S-18 C-09 the Runtime's board writes in a refused start (the host its storage guard writes through) land only as the refusal's bookkeeping, and no row holds any text past it", async () => {
  const fake = seeded();
  await refusedStart(fake, async storage => {
    await assert.rejects(storage.commitBatch(batch(fake, node => ({ ...settle("a1")(node), title: "把周报发给全组" }))), /授权已撤回/, "the refusal carrying new text");
    await storage.commitBatch(batch(fake, settle("a1")));
    await storage.commitBatch(batch(fake, waiting));
    await storage.commitBatch(batch(fake, givenBack));
    await assert.rejects(storage.commitBatch([...batch(fake, node => node, { cells: [0, 1], nextCell: 2 }), row("b1.1", 0, { kind: "cell", board: "b1", cell: 1, node: { id: "n2", title: "发邮件", state: "ready" } })]), /授权已撤回/, "a new step");
  }, undefined, "runtimeHost");
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0"]);
  const bodies = [...fake.rows.values()].map(held => JSON.stringify(held.body));
  assert.equal(bodies.length, 2, "no row was added");
  assert.ok(bodies.every(body => !body.includes("把周报发给全组") && !body.includes("发邮件")), "no row holds the refused writes' text");
  const node = nodeOf(fake);
  assert.deepEqual([node.title, node.state, node.attempts.map(one => [one.id, one.state, (one.reason as Body | undefined)?.code]), node.continuation.state],
    ["写周报", "waiting", [["a0", "settled", undefined], ["a1", "refused", "ACTION_REVOKED"]], "eligible"]);
});

test("S-18 C-09 after a refused start, a board write carrying anything more than the refusal's bookkeeping is refused and writes nothing", async () => {
  const fake = seeded();
  await refusedStart(fake, async storage => {
    const refused = (node: Body) => givenBack(waiting(settle("a1")(node)));
    const refusing = [
      ["the step's text changed", batch(fake, node => ({ ...refused(node), title: "把周报发给全组" }))],
      ["a new step's cell added", [...batch(fake, refused, { cells: [0, 1], nextCell: 2 }), row("b1.1", 0, { kind: "cell", board: "b1", cell: 1, node: { id: "n2", title: "发邮件", state: "ready" } })]],
      ["the head changed beyond its version", batch(fake, refused, { keepFinished: 3 })],
      ["the continuation started instead of given back", batch(fake, node => ({ ...settle("a1")(node), continuation: { ...unclaimed, revision: 4, state: "started", run: { kind: "run", id: "r9" } } }))],
      ["the step marked done", batch(fake, node => ({ ...refused(node), state: "succeeded" }))],
      ["an attempt settled other than refused", batch(fake, node => ({ ...node, attempts: [a0, { ...a1, state: "settled", settledAtMs: 9 }] }))],
      ["a refusal reason carrying text", batch(fake, node => ({ ...node, attempts: [a0, { ...a1, state: "refused", settledAtMs: 9, reason: { code: "X", detail: "正文" } }] }))],
      ["a refusal code that is text", batch(fake, node => ({ ...node, attempts: [a0, { ...a1, state: "refused", settledAtMs: 9, reason: { code: "授权已撤回" } }] }))],
      ["a refusal code past one error code's length", batch(fake, node => ({ ...node, attempts: [a0, { ...a1, state: "refused", settledAtMs: 9, reason: { code: "A".repeat(65) } }] }))],
      ["a refusal code that is no string", batch(fake, node => ({ ...node, attempts: [a0, { ...a1, state: "refused", settledAtMs: 9, reason: { code: ["ACTION_REVOKED"] } }] }))],
      ["the step back to waiting while the attempt this start opened is still live", batch(fake, waiting)],
      ["the continuation given back while the attempt this start opened is still live", batch(fake, givenBack)],
      ["only the version moved on", batch(fake, node => node)],
      ["a row over a version not the stored one", batch(fake, refused).map(input => ({ ...input, expectedVersion: input.expectedVersion + 1 }))],
    ] as const;
    for (const [what, inputs] of refusing) await assert.rejects(storage.commitBatch(inputs), /授权已撤回/, what);
    const [headRow] = batch(fake, refused);
    await assert.rejects(storage.commit(headRow!), /授权已撤回/, "a single board row");
    await assert.rejects(storage.commit({ kind: "app~sessions", id: "s1", expectedVersion: 0, metadata: META, secureBody: new TextEncoder().encode("{}") }), /授权已撤回/, "another kind");
    await assert.rejects(storage.purge({ kind: BOARDS, id: "b1.0" }), /授权已撤回/, "a removal");
  });
  assert.deepEqual(fake.writes, []);
});

test("S-18 C-09 a refused start settles only the attempt it opened itself: one opened before it stays as it was", async () => {
  const earlier = { id: "x1", state: "running", requestKey: "start:req-0" };
  const fake = seeded({ ...before, attempts: [a0, earlier] });
  await refusedStart(fake, async storage => {
    await assert.rejects(storage.commitBatch(batch(fake, settle("x1"))), /授权已撤回/, "an attempt this start did not open");
  });
  assert.deepEqual(fake.writes, []);
  assert.deepEqual(nodeOf(fake).attempts.map(one => [one.id, one.state]), [["a0", "settled"], ["x1", "running"], ["a1", "dispatching"]]);
});

test("S-18 C-09 a refused start's bookkeeping lands once: a move already written is not written a second time", async () => {
  const fake = seeded();
  const recoded = (node: Body) => ({ ...node, attempts: (node.attempts as Body[]).map(one => one.id === "a1" ? { ...one, reason: { code: "ACTION_DENIED" } } : one) });
  await refusedStart(fake, async storage => {
    await storage.commitBatch(batch(fake, settle("a1")));
    await assert.rejects(storage.commitBatch(batch(fake, recoded)), /授权已撤回/, "the attempt's refusal written a second time");
    await storage.commitBatch(batch(fake, waiting));
    await assert.rejects(storage.commitBatch(batch(fake, node => ({ ...givenBack(node), attempts: recoded(node).attempts }))), /授权已撤回/, "the give-back carrying the refusal again");
  });
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0"]);
  const node = nodeOf(fake);
  assert.deepEqual([node.state, node.attempts.map(one => [one.id, one.state, (one.reason as Body | undefined)?.code]), node.continuation.state], ["waiting", [["a0", "settled", undefined], ["a1", "refused", "ACTION_REVOKED"]], "claimed"]);
});

test("S-18 C-09 a refused start's bookkeeping lands on one step only: a step on the same board, or on another board, whose attempt the same start opened stays as it was", async () => {
  for (const [where, at] of [["the same board", { board: "b1", cell: "b1.1" }], ["another board", { board: "b2", cell: "b2.0" }]] as const) {
    const fake = seeded();
    // The start opened an attempt on a second step too, and settled that one refused itself while still allowed: that step
    // then holds nothing of this start's still live, and only its waiting and its continuation are left to move.
    const a2 = { id: "a2", state: "dispatching", requestKey: "start:req-2" };
    const second = { ...before, id: "n2", title: "发邮件", attempts: [], continuation: { ...continuation, requestKey: "req-2" } };
    if (at.board === "b2") fake.seed(BOARDS, "b2", 2, { ...head, id: "b2", key: "k2" });
    fake.seed(BOARDS, at.cell, 1, { kind: "cell", board: at.board, cell: Number(at.cell.split(".")[1]), node: second });
    const settledSecond = (node: Body) => ({ ...node, attempts: [{ ...a2, state: "refused", settledAtMs: 8, reason: { code: "ACTION_REVOKED" } }] });
    await refusedStart(fake, async storage => {
      await storage.commitBatch(batch(fake, settle("a1")));
      await assert.rejects(storage.commitBatch(batch(fake, waiting, {}, at)), /授权已撤回/, `the second step left waiting on ${where}`);
      await assert.rejects(storage.commitBatch(batch(fake, givenBack, {}, at)), /授权已撤回/, `the second step's continuation given back on ${where}`);
    }, async storage => {
      await storage.commitBatch(batch(fake, opened));
      await storage.commitBatch(batch(fake, node => ({ ...node, attempts: [a2] }), {}, at));
      await storage.commitBatch(batch(fake, settledSecond, {}, at));
    });
    assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0"], where);
    const other = fake.rows.get(`${BOARDS}/${at.cell}`)!.body.node as Body & { continuation: Body };
    assert.deepEqual([other.state, other.continuation.state], ["running", "claimed"], where);
  }
});

test("S-18 C-09 two of a refused start's batches carrying the same move at once: one lands, the other is refused and writes nothing", async () => {
  const fake = seeded();
  await refusedStart(fake, async storage => {
    const [first, second] = await Promise.allSettled([storage.commitBatch(batch(fake, settle("a1"))), storage.commitBatch(batch(fake, settle("a1")))]);
    assert.equal(first.status, "fulfilled");
    assert.equal(second.status, "rejected");
    assert.match(String((second as PromiseRejectedResult).reason), /授权已撤回/);
  });
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0"]);
  assert.deepEqual(nodeOf(fake).attempts.map(one => [one.id, one.state]), [["a0", "settled"], ["a1", "refused"]]);
});

test("S-18 C-09 a refused start's move whose write failed is not used up: written again over the rows as they stand, it lands", async () => {
  const fake = seeded();
  await refusedStart(fake, async storage => {
    fake.conflictOnce();
    await assert.rejects(storage.commitBatch(batch(fake, settle("a1"))), /STORAGE_CONFLICT/);
    await storage.commitBatch(batch(fake, settle("a1")));
    await storage.commitBatch(batch(fake, waiting));
    await storage.commitBatch(batch(fake, givenBack));
  });
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0"]);
  const node = nodeOf(fake);
  assert.deepEqual([node.state, node.attempts.map(one => [one.id, one.state]), node.continuation.state], ["waiting", [["a0", "settled"], ["a1", "refused"]], "eligible"]);
});

test("S-18 C-09 the first batch of a refused start's bookkeeping names its one step even when that write fails: another step's moves stay refused after it", async () => {
  const fake = seeded();
  const at = { board: "b1", cell: "b1.1" };
  const a2 = { id: "a2", state: "dispatching", requestKey: "start:req-2" };
  const second = { ...before, id: "n2", title: "发邮件", attempts: [], continuation: { ...continuation, requestKey: "req-2" } };
  fake.seed(BOARDS, at.cell, 1, { kind: "cell", board: "b1", cell: 1, node: second });
  const settledSecond = (node: Body) => ({ ...node, attempts: [{ ...a2, state: "refused", settledAtMs: 8, reason: { code: "ACTION_REVOKED" } }] });
  await refusedStart(fake, async storage => {
    fake.conflictOnce();
    await assert.rejects(storage.commitBatch(batch(fake, settle("a1"))), /STORAGE_CONFLICT/);
    await assert.rejects(storage.commitBatch(batch(fake, waiting, {}, at)), /授权已撤回/, "the second step left waiting after the first step's write failed");
    await storage.commitBatch(batch(fake, settle("a1")));
  }, async storage => {
    await storage.commitBatch(batch(fake, opened));
    await storage.commitBatch(batch(fake, node => ({ ...node, attempts: [a2] }), {}, at));
    await storage.commitBatch(batch(fake, settledSecond, {}, at));
  });
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0"]);
  assert.equal((fake.rows.get(`${BOARDS}/${at.cell}`)!.body.node as Body).state, "running");
});

test("S-18 C-09 the refusal's bookkeeping is no pass outside a refused start: a start still allowed asks its authority for every write", async () => {
  const fake = seeded();
  let asked = 0;
  const effects = prologueEffects(fake.host);
  await effects.start({ beforeStart: async () => { asked++; }, assertBeforeStart: () => undefined }, async () => {
    await effects.host.storage.commitBatch(batch(fake, opened));
    await effects.host.storage.commitBatch(batch(fake, settle("a1")));
  });
  assert.equal(asked, 2);
});

/** The slice of the SDK runtime the next test drives. */
interface TestRuntime {
  readonly boards: {
    open(input: { key: string; keepFinished: number }): Promise<{ ref: unknown; version: number }>;
    add(input: { ref: unknown; expectedVersion: number; nodes: readonly { id: string; title: string; dependsOn: readonly string[]; onFailure: string }[] }): Promise<{ ref: unknown; version: number }>;
    remove(ref: unknown): Promise<unknown>;
  };
  shutdown(): Promise<void>;
}

test("S-18 C-09 on the Runtime's own write path (the adapter's own Runtime, over the host it gives it), a refused start's board write carrying text, or taking a board away, is refused and changes none of it", { timeout: 15_000 }, async () => {
  const nodeHost = createNodeHost({ storageRoot: join(root, "runtime-path") });
  const app = { appId: "5b2f0f53-3d5e-4f0e-9c55-0d7b6a8e2c11", appVersion: "1.0.0" };
  const effects = prologueEffects(nodeHost);
  // The Runtime the adapter builds (`createNodeRuntime`, prologue-node.ts): given the effects, it runs on their `runtimeHost` and `storageGuard`.
  const none = () => undefined;
  const runtime: TestRuntime = await createNodeRuntime({ app } as never, effects, async () => {}, none, { forRun: none, onAdmitted: async () => {} } as never, {} as never, { authority: undefined } as never,
    new Set() as never, { current: none } as never, () => false, () => false, async () => ({ status: "met" as const }), none as never) as never;
  const stored = async () => {
    const records = (await nodeHost.storage.list({ kind: `${app.appId}~taskboards` })).records.filter((record: { tombstoned?: boolean; hasSecureBody?: boolean }) => !record.tombstoned && record.hasSecureBody);
    return (await Promise.all(records.map((record: { kind: string; id: string }) => nodeHost.storage.readSecure(record)))).map(bytes => new TextDecoder().decode(bytes));
  };
  try {
    const opened = await runtime.boards.open({ key: "refused-start", keepFinished: 5 });
    const board = await runtime.boards.add({ ref: opened.ref, expectedVersion: opened.version, nodes: [{ id: "n1", title: "写周报", dependsOn: [], onFailure: "block-for-human" }] });
    const before = await stored();
    assert.ok(before.some(body => body.includes("写周报")), "this reading sees a board's text, so the checks below are not empty");
    let revoked = false;
    await effects.start({ beforeStart: async () => { if (revoked) throw new Error("授权已撤回"); }, assertBeforeStart: () => undefined }, async () => {
      revoked = true;
      await assert.rejects(effects.beforeEffect(), /授权已撤回/);
      await assert.rejects(runtime.boards.add({ ref: board.ref, expectedVersion: board.version, nodes: [{ id: "n2", title: "把周报发给全组", dependsOn: [], onFailure: "block-for-human" }] }), /授权已撤回/);
      // Taking a board away carries no rows to judge: it meets the start's authority like any other write.
      await assert.rejects(runtime.boards.remove(board.ref), /授权已撤回/);
      for (const operation of ["remove", "purge", "discard"] as const) {
        await assert.rejects(Promise.resolve(effects.storageGuard.beforeWrite!({ operation, entries: [{ kind: "taskboards", id: "row" }] } as never)), /授权已撤回/, operation);
      }
    });
    const after = await stored();
    assert.deepEqual(after, before, "the refused write left the board's rows as they were");
    assert.ok(after.length > 0 && after.every(body => !body.includes("把周报发给全组")), "no row holds the refused write's text");
  } finally { await runtime.shutdown(); await nodeHost.closeStorage(); }
});

test("S-18 C-09 the Runtime is given only the effects' own host: the bare Node host, built by hand or spread over the effects, does not type-check", () => {
  const effects = prologueEffects(realHost);
  // Each `@ts-expect-error` is TS2322 (the bare storage carries no mark); were it accepted, the unused directive fails the test typecheck.
  type RuntimeEffects = Parameters<typeof createNodeRuntime>[1];
  // @ts-expect-error a hand-built pair carrying the bare host
  const byHand: RuntimeEffects = { runtimeHost: realHost, storageGuard: effects.storageGuard };
  // @ts-expect-error the effects spread with the bare host over their own
  const spread: RuntimeEffects = { ...effects, runtimeHost: realHost };
  // @ts-expect-error the effects' own host with the bare host's storage put back in
  const swapped: RuntimeEffects = { ...effects, runtimeHost: { ...effects.runtimeHost, storage: realHost.storage } };
  // A shallow copy keeps the compile-time symbol mark; the runtime WeakSet brand check still refuses it.
  const copied: RuntimeEffects = { ...effects, runtimeHost: { ...effects.runtimeHost, storage: { ...effects.runtimeHost.storage } } };
  // What the types keep apart is real: the effects' host judges its writes in its own storage, not the bare host's.
  assert.notEqual(effects.runtimeHost.storage, realHost.storage);
  for (const wrong of [byHand, spread, swapped]) assert.equal(wrong.runtimeHost.storage, realHost.storage);
  assert.notEqual(copied.runtimeHost.storage, effects.runtimeHost.storage);
  const none = () => undefined;
  const app = { appId: "5b2f0f53-3d5e-4f0e-9c55-0d7b6a8e2c11", appVersion: "1.0.0" };
  for (const wrong of [byHand, spread, swapped, copied]) {
    assert.throws(
      () => createNodeRuntime({ app } as never, wrong, async () => {}, none, { forRun: none, onAdmitted: async () => {} } as never, {} as never, { authority: undefined } as never,
        new Set() as never, { current: none } as never, () => false, () => false, async () => ({ status: "met" as const }), none as never),
      { code: "agent.delegation_invalid", message: /prologueEffects/ },
    );
  }
  effects.close();
});
