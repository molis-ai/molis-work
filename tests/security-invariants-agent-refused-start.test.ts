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
import { type NodeHost, prologueEffects } from "@molis-ai/molis-work-service-agent-host/testing";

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
    commitBatch: async (inputs: ReadonlyArray<Parameters<typeof commit>[0]>) => inputs.map(commit),
    remove: async (input: { kind: string; id: string }) => removed("remove", input),
    purge: async (input: { kind: string; id: string }) => { removed("purge", input); },
    discard: async (input: { kind: string; id: string }) => { removed("discard", input); },
  };
  const seed = (kind: string, id: string, version: number, body: Body) => rows.set(key({ kind, id }), { version, metadata: META, body });
  const host: NodeHost = { ...realHost, storage };
  return { host, rows, writes, seed };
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
function batch(fake: ReturnType<typeof fakeHost>, change: (node: Body) => Body, headChange: Body = {}) {
  const held = fake.rows.get(`${BOARDS}/b1`)!, cell = fake.rows.get(`${BOARDS}/b1.0`)!;
  const version = (held.body.version as number) + 1;
  return [row("b1", held.version, { ...held.body, version, ...headChange }),
    row("b1.0", cell.version, { ...cell.body, node: { ...change(cell.body.node as Body), changedAt: version } })];
}
const nodeOf = (fake: ReturnType<typeof fakeHost>) => fake.rows.get(`${BOARDS}/b1.0`)!.body.node as Body & { attempts: Body[]; continuation: Body };
const opened = (node: Body) => ({ ...node, attempts: [...(node.attempts as Body[]), a1] });
const settle = (id: string) => (node: Body) => ({ ...node, attempts: (node.attempts as Body[]).map(one => one.id === id ? { ...one, state: "refused", settledAtMs: 9, reason: { code: "ACTION_REVOKED" } } : one) });
const waiting = (node: Body) => ({ ...node, state: "waiting" });
const { claim: _claim, ...unclaimed } = continuation;
const givenBack = (node: Body) => ({ ...node, continuation: { ...unclaimed, revision: 4, state: "eligible" } });

/** A start that opens its attempt on the step while still allowed (the SDK's `openCollaborationAttempt`), then is refused. */
async function refusedStart(fake: ReturnType<typeof fakeHost>, work: (storage: NodeHost["storage"]) => Promise<void>, open = (node: Body) => opened(node)) {
  const effects = prologueEffects(fake.host);
  let revoked = false;
  await effects.start({ beforeStart: async () => { if (revoked) throw new Error("授权已撤回"); }, assertBeforeStart: () => undefined }, async () => {
    await effects.host.storage.commitBatch(batch(fake, open));
    revoked = true;
    await assert.rejects(effects.beforeEffect(), /授权已撤回/);
    fake.writes.length = 0;
    await work(effects.host.storage);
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
