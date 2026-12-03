// SECURITY-INVARIANTS S-18 (C-09): once a round's start is refused (its authority withdrawn, the Host away), the one write
// that still lands is the SDK's own bookkeeping of that refusal on the step's board — the attempt settled `refused`, the
// step left waiting, the continuation it claimed given back `eligible`. Any other write in that start, a board write
// carrying anything more included, meets the refusal again and writes nothing.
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
const node = { id: "n1", title: "写周报", state: "running", dependsOn: [], changedAt: 5,
  attempts: [{ id: "a0", state: "settled", settledAtMs: 1 }, { id: "a1", state: "dispatching", requestKey: "start:req-1" }], continuation };
const head = { kind: "board", id: "b1", key: "k", version: 5, cells: [0], nextCell: 1 };
const cell = { kind: "cell", board: "b1", cell: 0, node };

function seeded() {
  const fake = fakeHost();
  fake.seed(BOARDS, "b1", 7, head);
  fake.seed(BOARDS, "b1.0", 4, cell);
  return fake;
}
const row = (id: string, expectedVersion: number, body: Body) => ({ kind: BOARDS, id, expectedVersion, metadata: META, secureBody: new TextEncoder().encode(JSON.stringify(body)) });
/** The board batch the SDK writes for one changed step: the head one version on and that step's cell. */
const batch = (changed: Body, headChange: Body = {}) => [row("b1", 7, { ...head, version: 6, ...headChange }), row("b1.0", 4, { ...cell, node: { ...changed, changedAt: 6 } })];
const { claim: _claim, ...unclaimed } = continuation;
const givenBack = { ...node, continuation: { ...unclaimed, revision: 4, state: "eligible" } };
const settled = { ...node, attempts: [node.attempts[0], { ...node.attempts[1], state: "refused", settledAtMs: 9, reason: { code: "ACTION_REVOKED" } }] };

async function refusedStart(fake: ReturnType<typeof fakeHost>, work: (storage: NodeHost["storage"]) => Promise<void>) {
  const effects = prologueEffects(fake.host);
  await effects.start({ beforeStart: async () => { throw new Error("授权已撤回"); }, assertBeforeStart: () => undefined }, async () => {
    await assert.rejects(effects.beforeEffect(), /授权已撤回/);
    await work(effects.host.storage);
  });
}

test("S-18 C-09 a refused start still gives back the continuation it claimed, and settles its attempt refused", async () => {
  const fake = seeded();
  await refusedStart(fake, async storage => {
    await storage.commitBatch(batch(settled));
    fake.seed(BOARDS, "b1", 7, head); fake.seed(BOARDS, "b1.0", 4, cell);
    await storage.commitBatch(batch({ ...node, state: "waiting" }));
    fake.seed(BOARDS, "b1", 7, head); fake.seed(BOARDS, "b1.0", 4, cell);
    await storage.commitBatch(batch(givenBack));
  });
  assert.deepEqual(fake.writes, ["app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0", "app~taskboards/b1", "app~taskboards/b1.0"]);
  assert.equal((fake.rows.get("app~taskboards/b1.0")!.body.node as Body & { continuation: Body }).continuation.state, "eligible");
});

test("S-18 C-09 after a refused start, a board write carrying anything more than the refusal's bookkeeping is refused and writes nothing", async () => {
  const fake = seeded();
  const refusing = [
    ["the step's text changed", batch({ ...givenBack, title: "把周报发给全组" })],
    ["a new step's cell added", [...batch(givenBack, { cells: [0, 1], nextCell: 2 }), row("b1.1", 0, { kind: "cell", board: "b1", cell: 1, node: { id: "n2", title: "发邮件", state: "ready" } })]],
    ["the head changed beyond its version", batch(givenBack, { keepFinished: 3 })],
    ["the continuation started instead of given back", batch({ ...node, continuation: { ...unclaimed, revision: 4, state: "started", run: { kind: "run", id: "r9" } } })],
    ["the step marked done", batch({ ...givenBack, state: "succeeded" })],
    ["an attempt settled other than refused", batch({ ...node, attempts: [node.attempts[0], { ...node.attempts[1], state: "settled", settledAtMs: 9 }] })],
    ["a refusal reason carrying text", batch({ ...node, attempts: [node.attempts[0], { ...node.attempts[1], state: "refused", settledAtMs: 9, reason: { code: "X", detail: "正文" } }] })],
    ["only the version moved on", batch(node)],
    ["a row over a version not the stored one", batch(givenBack).map(input => ({ ...input, expectedVersion: input.expectedVersion + 1 }))],
  ] as const;
  await refusedStart(fake, async storage => {
    for (const [what, inputs] of refusing) await assert.rejects(storage.commitBatch(inputs), /授权已撤回/, what);
    await assert.rejects(storage.commit(row("b1", 7, { ...head, version: 6 })), /授权已撤回/, "a single board row");
    await assert.rejects(storage.commit({ kind: "app~sessions", id: "s1", expectedVersion: 0, metadata: META, secureBody: new TextEncoder().encode("{}") }), /授权已撤回/, "another kind");
    await assert.rejects(storage.purge({ kind: BOARDS, id: "b1.0" }), /授权已撤回/, "a removal");
  });
  assert.deepEqual(fake.writes, []);
});

test("S-18 C-09 the refusal's bookkeeping is no pass outside a refused start: a start still allowed asks its authority for every write", async () => {
  const fake = seeded();
  let asked = 0;
  const effects = prologueEffects(fake.host);
  await effects.start({ beforeStart: async () => { asked++; }, assertBeforeStart: () => undefined }, async () => {
    await effects.host.storage.commitBatch(batch(givenBack));
  });
  assert.equal(asked, 1);
});
