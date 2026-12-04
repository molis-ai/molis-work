// 资源池第一步（第 113 批 A 线）：一轮卸出的大输出在窗口过后归还、删项目时对话存下的内容按字节归还。
// 用真实的 Prologue 资源存储量字节；时间用 SDK 的假时钟与 node:test 的假定时器推进，不睡。

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRoundResourceExpiry, createSessionIndexStore, purgeConversation, ROUND_RESOURCE_WINDOW_MS, type SessionIndex } from "@molis-ai/molis-work-service-agent-host/testing";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
const { createMemoryHost } = await import(requireSdk.resolve("@prologue/sdk/testing"));
const app = { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" };

interface ResourceRef { kind: "resource"; id: string }
interface Resources {
  readonly publishedBytes: number;
  stage(input: { mediaKind: "text"; byteLength: number; label: string }): { ref: ResourceRef; write(bytes: Uint8Array): void; publish(): unknown; publishDurable(): Promise<unknown> };
  read(ref: ResourceRef, offset: number): unknown;
  readChunk(ref: ResourceRef, offset: number, length: number): Promise<{ bytes: Uint8Array }>;
  inspect(ref: ResourceRef): unknown;
  revoke(ref: ResourceRef): Promise<unknown>;
}
interface TestRuntime { resources: Resources; collectResources(): Promise<unknown>; readClock(): Promise<{ wallTimeMs: number }>; shutdown(): Promise<void> }

const inMemory = (runtime: TestRuntime, bytes: number): ResourceRef => {
  const stage = runtime.resources.stage({ mediaKind: "text", byteLength: bytes, label: "large tool output" });
  stage.write(new Uint8Array(bytes)); stage.publish(); return stage.ref;
};
const stored = async (runtime: TestRuntime, bytes: number): Promise<ResourceRef> => {
  const stage = runtime.resources.stage({ mediaKind: "text", byteLength: bytes, label: "stored" });
  stage.write(new Uint8Array(bytes)); await stage.publishDurable(); return stage.ref;
};
const turns = () => new Promise<void>(resolve => setImmediate(resolve));

test("a round's large output stays readable through the window, then one collection returns its bytes; a stored receipt stays", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createMemoryHost({ startWallTimeMs: 1_000_000 });
  const runtime: TestRuntime = await createRuntime({ app, host, preset: "local-agent" });
  try {
    const base = runtime.resources.publishedBytes;
    const output = inMemory(runtime, 1000), receipt = await stored(runtime, 500);
    let collecting: Promise<unknown> | undefined;
    const expiry = createRoundResourceExpiry({ resources: runtime.resources, readClock: () => runtime.readClock(), collectResources: () => (collecting = runtime.collectResources()) } as never);
    const pass = async (ms: number) => { host.clock.advance(ms); t.mock.timers.tick(ms); await collecting; await turns(); };
    // The round ended: only its own working output is handed over, as the round's end does.
    await expiry.expire([output] as never);

    await pass(ROUND_RESOURCE_WINDOW_MS / 2);
    assert.equal(collecting, undefined, "nothing is collected while the window is open");
    assert.equal(runtime.resources.publishedBytes, base + 1500);
    assert.ok(runtime.resources.read(output, 0), "someone opening the large output right after the round can still read it");

    await pass(ROUND_RESOURCE_WINDOW_MS / 2 + 1);
    assert.ok(collecting, "one collection follows the window");
    assert.equal(runtime.resources.publishedBytes, base + 500, "the output's bytes went back to the pool");
    assert.throws(() => runtime.resources.read(output, 0), { code: "RESOURCE_NOT_PUBLISHED" });
    assert.equal((await runtime.resources.readChunk(receipt, 0, 10)).bytes.length, 10, "the stored receipt is still there after the window");
    expiry.close();
  } finally { await runtime.shutdown(); }
});

test("a collection that fails is tried once more a window later, then nothing stays armed until the next round ends", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const tries: number[] = [];
  let collecting: Promise<unknown> | undefined;
  const expiry = createRoundResourceExpiry({ resources: { expireAt() {} }, readClock: async () => ({ wallTimeMs: now }),
    collectResources: () => { tries.push(now); return (collecting = Promise.reject(new Error("store unavailable"))); } } as never);
  const pass = async (ms: number) => { now += ms; t.mock.timers.tick(ms); await collecting?.catch(() => undefined); await turns(); };
  await expiry.expire([{ kind: "resource", id: "r" }] as never);
  await pass(ROUND_RESOURCE_WINDOW_MS);
  assert.deepEqual(tries, [ROUND_RESOURCE_WINDOW_MS]);
  await pass(ROUND_RESOURCE_WINDOW_MS);
  assert.deepEqual(tries, [ROUND_RESOURCE_WINDOW_MS, 2 * ROUND_RESOURCE_WINDOW_MS], "one more try a window after the failure");
  await pass(5 * ROUND_RESOURCE_WINDOW_MS);
  assert.equal(tries.length, 2, "a store that keeps failing does not keep a timer going");
  // The next round's end arms it again.
  await expiry.expire([{ kind: "resource", id: "s" }] as never);
  await pass(ROUND_RESOURCE_WINDOW_MS);
  assert.equal(tries.length, 3);
  expiry.close();
});

/** A conversation as the purge sees it: one finished run whose events name what it stored. */
const session = (id: string, events: unknown[], purge: () => Promise<void>) => {
  const value = { ref: { kind: "session", id }, state: "active", terminalRuns: async () => [{ kind: "run", id: `${id}-run` }], replay: async () => events,
    previewPurge: async () => ({ session: id }), purge: async () => { await purge(); value.state = "purged"; } };
  return value;
};

test("deleting a project's conversation returns what it and its sub-task stored, byte for byte, finishes after a crash and leaves another project's alone", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-resource-return-"));
  let runtime: TestRuntime = await createRuntime({ app, host: createNodeHost({ storageRoot }), preset: "local-agent" });
  try {
    const base = runtime.resources.publishedBytes;
    const parentReceipt = await stored(runtime, 700), parentOutput = await stored(runtime, 300), childReceipt = await stored(runtime, 200), review = await stored(runtime, 100);
    // Another project's conversation (a fork's copy would be the same: it is a different session with its own refs).
    const otherReceipt = await stored(runtime, 60), otherReview = await stored(runtime, 40);
    assert.equal(runtime.resources.publishedBytes, base + 1400);

    let crash = true;
    const sessions = new Map(Object.entries({
      parent: session("parent", [{ type: "command-receipt", receiptRef: parentReceipt }, { type: "tool-result", resourceRef: parentOutput }, { type: "tool-result" }],
        async () => { if (crash) { crash = false; throw new Error("the host stopped here"); } }),
      child: session("child", [{ type: "command-receipt", receiptRef: childReceipt }], async () => {}),
      other: session("other", [{ type: "command-receipt", receiptRef: otherReceipt }], async () => {}),
    }));
    const removed: string[] = [];
    const deps = () => ({ index: { remove: async (id: string) => { removed.push(id); } }, runtime: {
      resources: runtime.resources, sessions: { open: async (ref: { id: string }) => sessions.get(ref.id) },
      effects: { readRecovery: async () => ({ effects: [{ proposal: { reviewRef: review, origin: { session: "child" } } }, { proposal: { reviewRef: otherReview, origin: { session: "other" } } }] }) },
    } }) as never;
    const index: SessionIndex = { ref: { kind: "session", id: "parent" }, attempts: [{ child_openings: [{ session: { kind: "session", id: "child" } }] }] } as never;

    // The Host stops after the bytes went back but before the session was purged: its index stays, so the next deletion finds it.
    await assert.rejects(purgeConversation(deps(), index), /the host stopped here/);
    assert.equal(runtime.resources.publishedBytes, base + 100, "the conversation's receipt and output, its sub-task's receipt and its review are returned");
    assert.deepEqual(removed, []);
    // The next deletion finishes it; refs already returned are not counted twice.
    await purgeConversation(deps(), index);
    assert.equal(runtime.resources.publishedBytes, base + 100);
    assert.equal(sessions.get("parent")?.state, "purged");
    assert.deepEqual(removed, ["parent"]);
    for (const ref of [otherReceipt, otherReview]) assert.ok(runtime.resources.inspect(ref), "another project's conversation keeps what it stored");

    // After a restart the store counts only what is still there.
    await runtime.shutdown();
    runtime = await createRuntime({ app, host: createNodeHost({ storageRoot }), preset: "local-agent" });
    assert.equal(runtime.resources.publishedBytes, base + 100);
    for (const ref of [parentReceipt, parentOutput, childReceipt, review]) assert.equal(runtime.resources.inspect(ref), undefined);
    assert.equal((await runtime.resources.readChunk(otherReceipt, 0, 10)).bytes.length, 10);
  } finally { await runtime.shutdown(); await rm(storageRoot, { recursive: true, force: true }); }
});

test("a session record that cannot be read holds a project's deletion unless it plainly names another project", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-index-unreadable-"));
  try {
    const host = createNodeHost({ storageRoot });
    const owner = (project_id: string) => ({ project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" });
    const unreadable = (id: string, extra: object): SessionIndex => ({ schema: 1, ref: { kind: "session", id }, title: 5, attempts: [], ...extra }) as never;
    await createSessionIndexStore(host, app.appId).save(unreadable("elsewhere", { owner: owner("other") }));
    // A record naming another project is not this one's: the deletion goes on.
    assert.deepEqual(await createSessionIndexStore(host, app.appId).ownedBy("gone"), []);

    await createSessionIndexStore(host, app.appId).save(unreadable("mine", { owner: owner("gone") }));
    await assert.rejects(createSessionIndexStore(host, app.appId).ownedBy("gone"), /读不出来/);
    assert.deepEqual(await createSessionIndexStore(host, app.appId).ownedBy("kept"), []);

    // One that names no project at all might be any project's.
    await createSessionIndexStore(host, app.appId).save(unreadable("nameless", {}));
    await assert.rejects(createSessionIndexStore(host, app.appId).ownedBy("kept"), /读不出来/);
  } finally { await rm(storageRoot, { recursive: true, force: true }); }
});
