// 资源池（第 113 批 A 线）：一轮卸出的大输出在窗口过后归还内存池；存盘内容另计、不占池（用户第 91 条）。
// 删项目时全部对话一批交给 SDK 清除（没有自己索引的只读子任务随父对话一起清），清除决定先存进索引，半途停下的下次照同一份决定清完；按字节撤回由上游 DOP-05/06 守。
// 这里的「半途停下」停在 SDK 已清完之后，测到的是交回同一份决定仍被接受；SDK 在清理中途失败、下次接着清完由上游 session-purge-recovery 恢复测试守。
// 用真实的 Prologue 资源存储量字节；时间用 SDK 的假时钟与 node:test 的假定时器推进，不睡。

import assert from "node:assert/strict";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { roundGateway } from "../horizontal/agent-host/dist/adapters/prologue-round-gateway.js";
import { createRoundState } from "../horizontal/agent-host/dist/adapters/prologue-node-kit.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRoundResourceExpiry, createSessionIndexStore, parentsFirst, purgeConversations, ROUND_RESOURCE_KEPT_BYTES, ROUND_RESOURCE_WINDOW_MS, type SessionIndex } from "@molis-ai/molis-work-service-agent-host/testing";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
const { createMemoryHost } = await import(requireSdk.resolve("@prologue/sdk/testing"));
const app = { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" };

interface ResourceRef { kind: "resource"; id: string }
interface Resources {
  readonly publishedBytes: number;
  readonly storedBytes: number;
  stage(input: { mediaKind: "text"; byteLength: number; label: string }): { ref: ResourceRef; write(bytes: Uint8Array): void; publish(): unknown; publishDurable(): Promise<unknown> };
  read(ref: ResourceRef, offset: number): unknown;
  readChunk(ref: ResourceRef, offset: number, length: number): Promise<{ bytes: Uint8Array }>;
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
    const base = runtime.resources.publishedBytes, storedBase = runtime.resources.storedBytes;
    const output = inMemory(runtime, 1000), receipt = await stored(runtime, 500);
    let collecting: Promise<unknown> | undefined;
    const expiry = createRoundResourceExpiry({ resources: runtime.resources, readClock: () => runtime.readClock(), collectResources: () => (collecting = runtime.collectResources()) } as never);
    const pass = async (ms: number) => { host.clock.advance(ms); t.mock.timers.tick(ms); await collecting; await turns(); };
    // The round ended: only its own working output is handed over, as the round's end does.
    await expiry.expire([output] as never);

    await pass(ROUND_RESOURCE_WINDOW_MS / 2);
    assert.equal(collecting, undefined, "nothing is collected while the window is open");
    assert.equal(runtime.resources.publishedBytes, base + 1000, "the pool counts what is held in memory");
    assert.equal(runtime.resources.storedBytes, storedBase + 500, "stored content is counted apart and takes no room in the pool");
    assert.ok(runtime.resources.read(output, 0), "someone opening the large output right after the round can still read it");

    await pass(ROUND_RESOURCE_WINDOW_MS / 2 + 1);
    assert.ok(collecting, "one collection follows the window");
    assert.equal(runtime.resources.publishedBytes, base, "the output's bytes went back to the pool");
    assert.equal(runtime.resources.storedBytes, storedBase + 500);
    assert.throws(() => runtime.resources.read(output, 0), { code: "RESOURCE_NOT_PUBLISHED" });
    assert.equal((await runtime.resources.readChunk(receipt, 0, 10)).bytes.length, 10, "the stored receipt is still there after the window");
    expiry.close();
  } finally { await runtime.shutdown(); }
});

test("rounds' outputs together hold only so much of the runtime's memory: past it the oldest go back, the newest stay readable", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = createMemoryHost({ startWallTimeMs: 1_000_000 });
  const runtime: TestRuntime = await createRuntime({ app, host, preset: "local-agent" });
  try {
    let collecting: Promise<unknown> | undefined;
    const expiry = createRoundResourceExpiry({ resources: runtime.resources, readClock: () => runtime.readClock(), collectResources: () => (collecting = runtime.collectResources()) } as never);
    const size = ROUND_RESOURCE_KEPT_BYTES * 3 / 8, refs = [inMemory(runtime, size), inMemory(runtime, size), inMemory(runtime, size)];
    for (const ref of refs) { await expiry.expire([ref] as never); host.clock.advance(1); }
    t.mock.timers.tick(1); await turns(); await collecting; await turns();
    assert.throws(() => runtime.resources.read(refs[0]!, 0), { code: "RESOURCE_NOT_PUBLISHED" });
    for (const ref of refs.slice(1)) assert.ok(runtime.resources.read(ref, 0));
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

test("deleting a project purges its conversations in one batch, takes a read-only sub-task without its own index along with its parent, keeps every decision so a purge cut short is finished, and leaves another project's alone", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-resource-return-"));
  const host = createNodeHost({ storageRoot });
  const runtime = await createRuntime({ app, host, preset: "local-agent" });
  try {
    const store = createSessionIndexStore(host, app.appId);
    const owner = (project_id: string) => ({ project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" });
    // `readOnly` is a sub-task the Host keeps no index for (read-only, main workspace): only the parent's openings name it.
    const [parent, child, readOnly, other] = [await runtime.sessions.create(), await runtime.sessions.create(), await runtime.sessions.create(), await runtime.sessions.create()];
    const index = (ref: { kind: "session"; id: string }, project: string, children: Array<{ kind: "session"; id: string }> = []): SessionIndex =>
      ({ schema: 1, ref, title: "t", owner: owner(project), attempts: [{ task: "t", child_openings: children.map(session => ({ session })) }] }) as never;
    // A round of the parent's took a picture for the person (prologue-pictures.ts), and so did one of the other project's. The parent's was also pointed to a text too long to be said.
    const base = runtime.resources.storedBytes, [taken, others, whole] = [await stored(runtime, 700), await stored(runtime, 300), await stored(runtime, 500)];
    const pictured = (value: SessionIndex, ref: ResourceRef): SessionIndex => { value.attempts[0]!.pictures = [{ picture_id: ref.id, call_id: "c", media_type: "image/png", at: "2026-12-24T00:00:00.000Z", ref: ref as never }]; return value; };
    const pointed = (value: SessionIndex): SessionIndex => { value.attempts[0]!.told = [{ name: "given:goal", digest: "", ref: whole as never, whole: { id: "goal", header: 0, ref: whole as never } }]; return value; };
    // The sub-task's index is listed first: the order comes from who opened whom, not from the list.
    for (const value of [index(child.ref, "gone"), pointed(pictured(index(parent.ref, "gone", [child.ref, readOnly.ref]), taken)), pictured(index(other.ref, "kept"), others)]) await store.save(value);
    const owned = parentsFirst(await store.ownedBy("gone"));
    assert.deepEqual(owned.map(one => one.ref.id), [parent.ref.id, child.ref.id]);

    // The SDK takes the decisions and the Host stops before the batch purge returns: the sessions are purged, the indexes are
    // still there with the decisions they were given, and the next deletion hands the same ones back.
    const given: unknown[][] = [];
    let stop: "before" | "after" | undefined = "after";
    const sessions = {
      open: (ref: never) => runtime.sessions.open(ref),
      previewPurgeMany: (refs: never) => runtime.sessions.previewPurgeMany(refs),
      purgeMany: async (previews: never) => {
        given.push([...previews as unknown[]]);
        if (stop === "before") { stop = undefined; throw new Error("the host stopped before the purge"); }
        const receipts = await runtime.sessions.purgeMany(previews);
        if (stop === "after") { stop = undefined; throw new Error("the host stopped after the purge"); }
        return receipts;
      },
    };
    const deps = { runtime: { sessions, resources: runtime.resources }, index: store } as never;
    await assert.rejects(purgeConversations(deps, owned), /stopped after the purge/);
    const kept = await store.read(parent.ref.id);
    assert.deepEqual([kept?.purge_preview, kept?.purge_previews?.[readOnly.ref.id], (await store.read(child.ref.id))?.purge_preview], given[0],
      "every decision is in an index before the SDK has any; the read-only sub-task's is kept in its parent's");
    for (const ref of [parent.ref, child.ref, readOnly.ref]) assert.equal(await runtime.sessions.open(ref), undefined, "purged");
    assert.deepEqual((await purgeConversations(deps, parentsFirst(await store.ownedBy("gone")))).sort(), [parent.ref.id, child.ref.id, readOnly.ref.id].sort());
    assert.deepEqual(given[1], given[0], "the purge is finished with the same decisions");
    assert.deepEqual(await store.ownedBy("gone"), [], "the indexes go last");
    assert.equal(runtime.resources.storedBytes, base + 300, "the picture and the long text went with their conversation, and the other project's stays");

    assert.equal((await runtime.sessions.open(other.ref))?.state, "active", "another project's conversation is untouched");
    assert.ok(await store.read(other.ref.id));
  } finally { await runtime.shutdown(); await rm(storageRoot, { recursive: true, force: true }); }
});

test("a purge refused before the SDK took it leaves the sessions as they were, and a kept decision naming another session is refused before anything is handed over", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-resource-return-"));
  const host = createNodeHost({ storageRoot });
  const runtime = await createRuntime({ app, host, preset: "local-agent" });
  try {
    const store = createSessionIndexStore(host, app.appId);
    const owner = { project_id: "gone", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const [parent, readOnly, other] = [await runtime.sessions.create(), await runtime.sessions.create(), await runtime.sessions.create()];
    await store.save({ schema: 1, ref: parent.ref, title: "t", owner, attempts: [{ task: "t", child_openings: [{ session: readOnly.ref }] }] } as never);
    let refuse = true;
    const handed: unknown[] = [];
    const sessions = {
      open: (ref: never) => runtime.sessions.open(ref),
      previewPurgeMany: (refs: never) => runtime.sessions.previewPurgeMany(refs),
      purgeMany: async (previews: never) => {
        handed.push(previews);
        if (refuse) { refuse = false; throw new Error("the host stopped before the purge"); }
        return runtime.sessions.purgeMany(previews);
      },
    };
    const deps = { runtime: { sessions }, index: store } as never;
    await assert.rejects(purgeConversations(deps, await store.ownedBy("gone")), /stopped before the purge/);
    for (const ref of [parent.ref, readOnly.ref]) assert.equal((await runtime.sessions.open(ref))?.state, "active", "nothing was purged");

    // The parent is purged elsewhere; the sub-task's kept decision is swapped for another session's. Nothing is handed over.
    const [stray] = await runtime.sessions.previewPurgeMany([other.ref]);
    await store.update(parent.ref.id, saved => { saved.purge_previews = { [readOnly.ref.id]: stray! }; });
    await runtime.sessions.purge(await parent.previewPurge());
    const kept = (await store.read(parent.ref.id))!;
    const before = handed.length;
    await assert.rejects(purgeConversations({ runtime: { sessions: { ...sessions, open: async (ref: { id: string }) => ref.id === readOnly.ref.id ? undefined : runtime.sessions.open(ref as never) } }, index: store } as never, [kept]),
      { code: "agent.history_invalid", text_key: "common.error.invalid" });
    assert.equal(handed.length, before, "the SDK was not handed anything");
    assert.equal((await runtime.sessions.open(other.ref))?.state, "active", "the session the stray decision names stays");
    assert.ok(await store.read(parent.ref.id), "the index stays for the next try");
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
    await assert.rejects(createSessionIndexStore(host, app.appId).ownedBy("gone"), { code: "agent.history_invalid", text_key: "workbench.prologue.error.purge-unreadable" });
    assert.deepEqual(await createSessionIndexStore(host, app.appId).ownedBy("kept"), []);

    // One that names no project at all might be any project's.
    await createSessionIndexStore(host, app.appId).save(unreadable("nameless", { owner: owner("") }));
    await assert.rejects(createSessionIndexStore(host, app.appId).ownedBy("kept"), { code: "agent.history_invalid", text_key: "workbench.prologue.error.purge-unreadable" });
  } finally { await rm(storageRoot, { recursive: true, force: true }); }
});

test("a queued Skill receipt rechecks the tool, round and original authority under the session lock", { timeout: 30_000 }, async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-paged-receipt-"));
  const host = createNodeHost({ storageRoot });
  const runtime = await createRuntime({ app, host, preset: "local-agent" });
  t.after(async () => { await runtime.shutdown(); await rm(storageRoot, { recursive: true, force: true }); });
  const store = createSessionIndexStore(host, app.appId);
  const ref = { source: { kind: "plugin", plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, install_id: "install", skill_id: "local" };
  const view = { provider: { kind: "system", provider_id: SKILLS_PROVIDER_ID }, ...skillCatalogActions.readResource, availability: { available: true } };
  const client = { discover: async () => [view], invoke: async (...args: Parameters<import("@molis-ai/molis-work-contracts/services/agent-host").AgentActionClient["invoke"]>) => {
    args[5]!(() => {});
    return { ref, name: "Private", content: "sensitive".repeat(1000) };
  } };
  for (const change of ["tool", "round", "revoked", "ended", "valid"]) {
    const session = await runtime.sessions.create();
    const run = "read-" + change;
    await store.save({ schema: 1, ref: session.ref, title: "t", owner: { project_id: "p", plugin_id: "test", install_id: "i", actor_id: "u" },
      attempts: [{ run_id: run, task: "t", frozen: {} }] } as never);
    const state = createRoundState();
    let allowed = true;
    state.activeRuns.set(run, { assertAuthority() { if (!allowed) throw new Error("Withdrawn"); } } as never);
    state.sessionRuns.add(run);
    const writing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const index = { ...store, update: async (...args: Parameters<typeof store.update>) => {
      writing.resolve();
      await release.promise;
      await store.update(...args);
    } };
    let hook!: (input: unknown) => Promise<{ kind: string }>;
    const gateway = roundGateway({ state, index, network: { open: () => true } as never, heldByGroup: async () => false, runtime: { tools: runtime.tools, hooks: {
      register: ({ handler }: { handler: typeof hook }) => { hook = handler; } } } as never,
      options: { budgets: { observationBytes: 400 } } as never },
      { character: { tools: [] }, session_id: session.ref.id, actions: { tools: [view], client } } as never, false, () => false, undefined, undefined);
    const name = gateway.actionTools!.names[0]!;
    const callId = "resource-" + change, cancel = new AbortController(), args = { ref, path: "readme.md" };
    const verdict = await hook({ toolName: name, input: args, origin: { session: session.ref.id, run, toolCall: callId } });
    assert.equal(verdict.kind, "allow");
    const response = Promise.resolve(gateway.actionTools!.executors[name]!({ callId, args, signal: cancel.signal } as never));
    await Promise.race([writing.promise, response.then(() => assert.fail("expected a paged result"))]);
    if (change === "tool") cancel.abort();
    if (change === "round") gateway.actionController.abort();
    if (change === "revoked") allowed = false;
    if (change === "ended") state.activeRuns.delete(run);
    release.resolve();
    if (change === "valid") await response;
    else if (change === "tool" || change === "round") await assert.rejects(response, { code: "CANCELLED" }, change);
    else await assert.rejects(response, change === "revoked" ? /Withdrawn/ : /original catalog read ended/, change);
    // A cancelled runner can return while the owner's old write is draining.
    await store.update(session.ref.id, () => {});
    const restored = await createSessionIndexStore(host, app.appId).read(session.ref.id);
    const kept = Object.values(restored!.attempts[0]!.skill_read_pages ?? {});
    assert.deepEqual(kept.map(page => page.call_id), change === "valid" ? [callId] : [], change);
    assert.ok(!JSON.stringify(kept).includes("sensitive"));
    gateway.actionController.abort();
  }
});

const indexOwner = { project_id: "work", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "owner" };
const sessionEntry = (id: string, owner = indexOwner): SessionIndex =>
  ({ schema: 1, ref: { kind: "session", id, revision: 1 }, title: "Title of " + id, owner, attempts: [] });
type SessionStorage = Parameters<typeof createSessionIndexStore>[0]["storage"];

/** Read the real sealed records through a fresh store, changing only the page returned by the list port. */
function viewWithList(host: Parameters<typeof createSessionIndexStore>[0], list: SessionStorage["list"]) {
  const storage = { ...host.storage, list, get: host.storage.get.bind(host.storage), readSecure: host.storage.readSecure.bind(host.storage) };
  return createSessionIndexStore({ ...host, storage }, app.appId);
}

test("session index: the public listing cannot attribute another installation's session to this one", async () => {
  const host = createMemoryHost();
  const index = createSessionIndexStore(host, app.appId);
  await index.save(sessionEntry("mine"));
  await index.save(sessionEntry("other", { ...indexOwner, install_id: "different" }));
  await index.save(sessionEntry("theirs", { ...indexOwner, actor_id: "elsewhere" }));
  const storage: SessionStorage = host.storage;
  const reading = viewWithList(host, async query => {
    const page = await storage.list(query);
    const metadata = page.records.find(r => r.id === "mine")!.metadata;
    return { ...page, records: page.records.map(record => ({ ...record, metadata })) };
  });
  const { found, damaged } = await reading.listOf([indexOwner]);
  assert.deepEqual(found.map(one => one.id), ["mine"]);
  assert.equal(damaged, 2);
  assert.equal((await index.read("other"))?.owner.install_id, "different");
});

test("session index: a damaged record on a later page blocks deletion without hiding readable conversations", async () => {
  const host = createMemoryHost();
  const index = createSessionIndexStore(host, app.appId);
  await index.save(sessionEntry("mine"));
  const storage: SessionStorage = host.storage;
  const reading = viewWithList(host, async query => query.cursor === "last" ? { records: [], damaged: ["unreadable"] }
    : { ...await storage.list(query), cursor: "last" });
  const { found, damaged } = await reading.listOf([indexOwner]);
  assert.deepEqual(found.map(one => one.id), ["mine"]);
  assert.equal(damaged, 1);
  await assert.rejects(reading.ownedBy(indexOwner.project_id), { code: "agent.history_invalid", text_key: "workbench.prologue.error.purge-unreadable" });
  assert.equal((await index.read("mine"))?.title, "Title of mine");
});

test("session index: deleting an offline source must not skip an unreadable receiver", async () => {
  const host = createMemoryHost();
  const reading = viewWithList(host, async () => ({ records: [], damaged: ["unknown"] }));
  await assert.rejects(reading.takenFrom("board"), { code: "agent.history_invalid" });
});

test("session index: removing a conversation cannot reclaim another owner's resources or follow a broken chain", async () => {
  const { sessionsPort } = await import("../horizontal/agent-host/dist/adapters/prologue-sessions-port.js");
  for (const condition of ["foreign", "cycle", "unrelated", "valid"]) {
    const state = createRoundState(), head = sessionEntry("head"), previous = sessionEntry("previous");
    head.continues = previous.ref.id;
    head.conversation = previous.ref.id;
    previous.continued_by = condition === "unrelated" ? "someone-else" : head.ref.id;
    if (condition === "foreign") previous.owner = { ...indexOwner, actor_id: "different" };
    if (condition === "cycle") previous.continues = head.ref.id;
    for (const entry of [head, previous]) {
      state.sourceLinks.set(entry.ref.id, {} as never);
      entry.attempts.push({ pictures: [{ ref: { id: entry.ref.id } }] } as never);
    }
    const revoked: string[] = [];
    let reads = 0, ended = 0;
    const closed: string[][] = [];
    const lifecycle = sessionsPort({
      surfaces: () => ({ over: async (project: string, id: string) => { closed.push([project, id]); } }),
      state, index: { read: async (id: string) => {
        assert.ok(++reads <= 8, "bounded traversal");
        return id === head.ref.id ? head : previous;
      } },
      conversationBoards: { end: async (_: string, stop: () => Promise<void>) => { ++ended; await stop(); return { cancelled: [] }; },
        open: async () => ({ id: "board" }), remove: async () => {} },
      network: { handDown: async () => {} },
      runtime: { sessions: { open: async () => ({ state: "archived" }) }, subagents: { list: () => [] }, waits: { list: () => [] },
        resources: { inspect: () => true, revoke: async ({ id }: { id: string }) => { revoked.push(id); } } },
    } as never).lifecycle!;
    const removing = lifecycle.remove({ runtime_id: "prologue", session_id: head.ref.id });
    if (condition === "valid") {
      await removing;
      assert.deepEqual(revoked, ["head", "previous"]);
      assert.equal(state.sourceLinks.size, 0);
      assert.equal(ended, 1);
      assert.deepEqual(closed, [[indexOwner.project_id, previous.ref.id]]);
    } else {
      await assert.rejects(removing, { code: "agent.history_invalid" }, condition);
      assert.deepEqual(revoked, []);
      assert.equal(state.sourceLinks.size, 2);
      assert.equal(ended, 0);
      assert.deepEqual(closed, []);
    }
  }
});
