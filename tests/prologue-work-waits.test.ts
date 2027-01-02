import { systemTextOf } from "./fixtures/prompt-body.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { createPrologueConditionCheckers, createWorkGraphs, createWorkWaits } from "@molis-ai/molis-work-service-agent-host/testing";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reply } from "./fixtures/fixture-replies.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// specs/prologue-adoption §6.0n: one step has one continuation. The Host changes only the waits it armed on a work's root,
// and hands nothing out while the root waits on one its round armed; a round's own wait is refused while the Host's is open.

const until = async (what: string, check: () => boolean | Promise<boolean>, ms = 15_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

/** A session on a work's graph, with the builder role (it may wait with `board-wait`), and one part's session; `script` answers its model calls in turn. */
async function world(t: TestContext, script: (hold: () => PromiseWithResolvers<void>) => Array<(body: string) => Response | Promise<Response>>) {
  const root = await mkdtemp(join(tmpdir(), "molis-work-waits-"));
  const bodies: string[] = [], held: Array<() => void> = [];
  /** A point a model call stops at until the test lets it go; let go, too, when the test ends (failed or not). */
  const hold = () => { const one = Promise.withResolvers<void>(); held.push(one.resolve); return one; };
  const answers = script(hold);
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    bodies.push(body);
    return (answers[bodies.length - 1] ?? (() => reply(undefined, "好的。")))(body);
  });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "person" };
  const home = await mkdtemp(join(tmpdir(), "molis-board-prompts-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work-waits", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  t.after(async () => { for (const go of held) go(); await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const directory = { canonical_path: root, realpath_verified: true };
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const session = await adapter.createSession({ ...owner, title: "Work" });
  const newPart = (title: string) => adapter.createSession({ ...owner, title });
  const part = await newPart("Part");
  // Every continuation that may go on is asked for through the one starter; here the test starts each round itself.
  const asked: string[] = [];
  t.after(adapter.collaboration!.serveStarts(async request => { if (!asked.includes(request.request_key)) asked.push(request.request_key); return { later: { code: "test.starts_itself" } }; }));
  const works = adapter.collaboration!.boards!;
  const { taskboard_id } = await works.open({ session_id: session.session_id, title: "Work" });
  const read = () => works.read(taskboard_id);
  const rootStep = async () => (await read()).find(node => node.node_id === "work")!;
  const start = (task: string, here = session) => host.start("prologue", { ...owner, directory, session: here, role_id: "builder", task }, authority);
  /** The round ends; a step the round asks the person about is approved. */
  const ended = async (ref: AgentRunRef) => {
    await until("the round ends", async () => {
      for (const review of queue.list("project", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
      return ["completed", "failed", "stopped", "cancelled", "reconcile-required"].includes((await adapter.read(ref)).phase);
    });
    return adapter.read(ref);
  };
  const handOut = (node_id: string) => works.add({ taskboard_id, node_id, session_id: part.session_id, title: node_id, wait_reason: "等交出去的子任务都结束" });
  return { works, asked, taskboard_id, part, newPart, prompts, bodies, read, rootStep, start, ended, handOut };
}

const boardWait = (graph: string, node: string) => reply({ name: "board-wait", input: { on: [{ kind: "node", board: graph, node }], until: "settled", onFailure: "continue", reason: `等 ${node}` } }, "");

// Script the choices, not the transitions. Real SDK runs own the parent and each part.
// The scheduler that places a new round on an eligible continuation is tested by its owner.
for (const purpose of ["compare", "cancelled", "independent", "disproved"] as const) {
  test(`127-2 batch continuation – ${purpose}`, { timeout: 60_000 }, async t => {
    const cancelled = purpose === "cancelled", together = purpose === "compare" || cancelled, disproved = purpose === "disproved";
    const task = together ? "Compare both results." : disproved ? "Stop preparation if the input is missing." : "Use each result as it arrives.";
    let board = "";
    const w = await world(t, () => [
      () => reply({ name: "board-wait", input: {
        mode: together ? "all" : "any", until: "settled", onFailure: "continue", reason: task,
        on: ["source", "analysis"].map(node => ({ kind: "node", board, node })),
      } }, ""),
      () => reply(undefined, "Waiting for evidence."),
      () => reply(undefined, disproved ? "Source absent." : "Source ready."),
      () => reply(undefined, cancelled ? "Analysis cancelled, only the source is available." : together ? "Analysis ready." : "First result handled."),
      () => reply(undefined, together ? "Reviewed both results." : "Analysis ready."),
    ]);
    board = w.taskboard_id;
    const other = await w.newPart("Analysis");
    await w.works.add({ taskboard_id: board, node_id: "source", session_id: w.part.session_id, title: "Find source" });
    await w.works.add({ taskboard_id: board, node_id: "analysis", session_id: other.session_id, title: "Analyze" });
    const state = async (id: string) => (await w.read()).find(cell => cell.node_id === id)?.state;
    const run = async (request: string, where?: typeof other) => {
      const outcome = await w.ended((await w.start(request, where)).ref);
      assert.equal(outcome.phase, "completed", outcome.stop_reason);
      return outcome;
    };
    const first = await run(task);
    assert.deepEqual(first.activity.map(call => call.name), ["board-wait"]);
    const wait = (await w.rootStep()).continuation;
    assert.equal(wait?.state, "armed");
    const source = await run("Check input availability.", w.part);
    await until("the source run has settled", async () => await state("source") === "succeeded");
    assert.equal(await state("analysis"), "ready");
    const analyze = async () => {
      await run("Evaluate the sample.", other);
      await until("the second run has settled", async () => await state("analysis") === "succeeded");
    };
    if (together) {
      assert.deepEqual((await w.rootStep()).continuation, wait, "one success cannot release a comparison");
      assert.equal(w.bodies.length, 3);
      if (cancelled) {
        await w.works.end({ taskboard_id: board, node_id: "analysis", if_ready: true, actor_id: "person", note: "Stop the analysis." });
        assert.equal(await state("analysis"), "cancelled");
      } else await analyze();
    }
    await until("the parent can resume", async () => (await w.rootStep()).continuation?.state === "eligible");
    assert.equal((await w.rootStep()).continuation?.request_key, wait!.request_key);
    if (disproved) {
      assert.ok(source.turns.some(turn => turn.text === "Source absent."));
      await w.works.end({ taskboard_id: board, node_id: "analysis", if_ready: true, note: "The required input is missing." });
      assert.equal(await state("analysis"), "cancelled");
    }
    const resumed = await run("Continue the review.");
    const outcome = cancelled ? "Analysis cancelled, only the source is available." : together ? "Reviewed both results." : "First result handled.";
    assert.ok(resumed.turns.some(turn => turn.text === outcome));
    assert.notEqual((await w.rootStep()).continuation?.state, "eligible");
    if (purpose === "independent") {
      assert.equal(await state("analysis"), "ready");
      await analyze();
    }
    assert.equal(w.bodies.length, disproved || cancelled ? 4 : 5);
    const guidance = w.prompts.inForce("system:agent-host", "taskboard").body;
    for (const body of w.bodies) {
      const system = systemTextOf(JSON.parse(body));
      assert.equal(system.split(guidance).length, 2, "a single copy of the registered board instructions reaches each run and tool turn");
    }
    assert.equal(w.prompts.uses("system:agent-host/taskboard").length, w.bodies.length - 1, "the tool continuation uses the same receipt");
  });
}

test("W2-18-HANDBACK-ONE-CONTINUATION-01: while the root waits on a wait its round armed, a hand-out is refused and changes nothing; after that wait, it goes through", { timeout: 60_000 }, async t => {
  let graph = "", said!: PromiseWithResolvers<void>, saying!: PromiseWithResolvers<void>, second!: PromiseWithResolvers<void>, holding!: PromiseWithResolvers<void>;
  const w = await world(t, hold => {
    said = hold(); saying = hold(); second = hold(); holding = hold();
    return [() => boardWait(graph, "p-1"), async () => { saying.resolve(); await said.promise; return reply(undefined, "在等 p-1。"); },
      async () => { holding.resolve(); await second.promise; return reply(undefined, "接着做完了。"); }];
  });
  graph = w.taskboard_id;
  const refused = { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.work-waiting" };
  await w.works.add({ taskboard_id: w.taskboard_id, node_id: "p-1", session_id: w.part.session_id, title: "p-1" });
  const first = await w.start("等 p-1 做完再接着做。");
  // The round armed its own wait and is still saying what it waits for: the root runs, with the round's wait on it.
  await saying.promise;
  const before = await w.read();
  assert.deepEqual([before.find(node => node.node_id === "work")?.state, before.find(node => node.node_id === "work")?.continuation?.state], ["running", "armed"]);
  await assert.rejects(w.handOut("p-2"), refused);
  assert.deepEqual(await w.read(), before, "nothing was added and the round's wait was not touched");
  said.resolve();
  assert.equal((await w.ended(first.ref)).phase, "completed");
  const waiting = await w.read();
  assert.equal(waiting.find(node => node.node_id === "work")?.continuation?.state, "armed", "the round's own wait stays open on the root");
  await assert.rejects(w.handOut("p-2"), refused);
  // The person stops the work: the Host ends only a wait it armed, and holds only a continuation of one.
  await w.works.hold({ taskboard_id: w.taskboard_id, note: "用户停止了这项工作" });
  assert.deepEqual(await w.read(), waiting, "the round's wait is not the Host's to end");
  // The step the round waits on ends: its wait is over, and the work's next round takes the continuation up.
  await w.works.end({ taskboard_id: w.taskboard_id, node_id: "p-1", note: "做完了" });
  await until("the round's wait is over", async () => (await w.rootStep()).continuation?.state === "eligible");
  await w.works.hold({ taskboard_id: w.taskboard_id, note: "用户停止了这项工作" });
  assert.equal((await w.rootStep()).continuation?.state, "eligible", "nor its continuation the Host's to hold");
  const next = await w.start("接着做。");
  await holding.promise;
  await w.handOut("p-2");
  const after = await w.read();
  assert.equal(after.find(node => node.node_id === "p-2")?.state, "ready");
  assert.equal(after.find(node => node.node_id === "work")?.continuation?.state, "armed", "the work now waits for p-2");
  second.resolve();
  await w.ended(next.ref);
});

test("W2-18-HANDBACK-ONE-CONTINUATION-02: while the Host's wait is open on the root, the round's own board-wait is refused and the Host's wait stays", { timeout: 60_000 }, async t => {
  let graph = "", go!: PromiseWithResolvers<void>, holding!: PromiseWithResolvers<void>;
  const w = await world(t, hold => {
    go = hold(); holding = hold();
    return [async () => { holding.resolve(); await go.promise; return boardWait(graph, "p-1"); }, () => reply(undefined, "已经在等了。")];
  });
  graph = w.taskboard_id;
  const round = await w.start("交出 p-1，再等它。");
  await holding.promise;
  await w.handOut("p-1");
  const armed = (await w.rootStep()).continuation;
  assert.equal(armed?.state, "armed");
  go.resolve();
  assert.equal((await w.ended(round.ref)).phase, "completed");
  assert.match(w.bodies[1] ?? "", /WAIT_ALREADY_ARMED|already waits/, "the round is told the step already waits");
  assert.deepEqual((await w.rootStep()).continuation, armed, "the Host's wait is the one the root still waits on");
});

// BL-154: a round that did not start ends its step only while no round has started on it, checked and ended in one step.
test("W2-18-DELEGATION-PLACED-03: ending a step only while it is ready leaves one a round has started on, and ends one still ready", { timeout: 60_000 }, async t => {
  let go!: PromiseWithResolvers<void>, holding!: PromiseWithResolvers<void>;
  const w = await world(t, hold => {
    go = hold(); holding = hold();
    return [async () => { holding.resolve(); await go.promise; return reply(undefined, "做完了。"); }];
  });
  const round = await w.start("做这一步。");
  await holding.promise;
  const running = await w.read();
  assert.equal(running.find(node => node.node_id === "work")?.state, "running");
  await w.works.end({ taskboard_id: w.taskboard_id, node_id: "work", note: "这一轮没有开始", if_ready: true });
  assert.deepEqual(await w.read(), running, "a step a round has started on is that round's to end");
  await w.handOut("p-1");
  assert.equal((await w.read()).find(node => node.node_id === "p-1")?.state, "ready");
  await w.works.end({ taskboard_id: w.taskboard_id, node_id: "p-1", note: "这一轮没有开始", if_ready: true });
  assert.equal((await w.read()).find(node => node.node_id === "p-1")?.state, "cancelled", "a step no round has started on is ended");
  go.resolve();
  assert.equal((await w.ended(round.ref)).phase, "completed");
});

test("a work's step is named by the work's whole title, however long (decision 91)", { timeout: 60_000 }, async t => {
  const w = await world(t, () => []);
  const title = "整理本季度的客户反馈🟢\n" + "并按主题分组 ".repeat(9_000);
  const { taskboard_id } = await w.works.open({ session_id: w.part.session_id, title });
  assert.equal((await w.works.read(taskboard_id)).find(node => node.node_id === "work")?.title, title);
});

test("a work waits on every part handed out, however many: the SDK sets no count on a wait (decision 98)", { timeout: 60_000 }, async t => {
  let go!: PromiseWithResolvers<void>, holding!: PromiseWithResolvers<void>;
  const w = await world(t, hold => {
    go = hold(); holding = hold();
    return [async () => { holding.resolve(); await go.promise; return reply(undefined, "交出去了。"); }];
  });
  const round = await w.start("把这几段交出去。");
  await holding.promise;
  const parts = Array.from({ length: 9 }, (_, index) => `p-${index + 1}`);
  for (const part of parts) await w.handOut(part);
  const after = await w.read();
  assert.deepEqual(after.filter(node => node.node_id !== "work" && !["succeeded", "failed", "cancelled"].includes(node.state)).map(node => node.node_id), parts);
  assert.equal(after.find(node => node.node_id === "work")?.continuation?.state, "armed", "the work waits for all nine");
  go.resolve();
  assert.equal((await w.ended(round.ref)).phase, "completed");
  // One that did not get done lets the work go on (work-line §9); the others are still under way.
  await w.works.end({ taskboard_id: w.taskboard_id, node_id: parts[0]!, note: "没做成", failed: true });
  await until("the work may go on", async () => (await w.rootStep()).continuation?.state === "eligible");
  assert.deepEqual((await w.read()).filter(node => node.node_id !== "work" && node.state === "ready").map(node => node.node_id), parts.slice(1));
});

test("W2-18-HANDBACK-ARM-FAILED-01: a hand-out whose wait cannot be armed takes its step back, and the work waits again for what it waited for", async () => {
  const nodes: Array<{ id: string; state: string; generation?: number; assignee?: { kind: string; id: string } }> = [
    { id: "work", state: "running", generation: 3, assignee: { kind: "session", id: "s-work" } }];
  const waits: Array<{ ref: { id: string }; by: string; state: string; on: Array<{ kind: string; node?: string }>; reason: string }> = [];
  const armed: string[][] = [];
  const runtime = {
    readClock: async () => ({ wallTimeMs: 1 }),
    subagents: { subscribe: () => () => {} },
    effects: { pendings: { subscribe: () => () => {} } },
    boards: { get: () => ({ nodes }), subscribe: () => () => {} },
    waits: {
      subscribe: () => () => {}, list: () => waits.filter(wait => wait.state === "waiting"), get: () => undefined,
      cancel: async (id: string) => { const held = waits.find(wait => wait.ref.id === id); if (held) held.state = "cancelled"; return held; },
      // The SDK refuses this one (a conflict on the step, say) before it writes anything.
      arm: async ({ reason, arrangement }: { reason: string; arrangement: { on: Array<{ kind: string; node?: string }> } }) => {
        const on = arrangement.on.map(condition => condition.node!);
        if (on.includes("p-2")) throw Object.assign(new Error("refused"), { code: "WAIT_REFUSED" });
        const wait = { ref: { id: `w-${waits.length}` }, by: "app", state: "waiting", on: arrangement.on, reason };
        waits.push(wait); armed.push(on); return { wait, already: false };
      },
    },
  };
  const works = createWorkWaits(runtime as never, "work", () => {}, { read: async () => undefined }, { waitsForOthers: () => false, gathering: () => false });
  const part = (id: string) => ({ node: id, add: async () => { nodes.push({ id, state: "ready", assignee: { kind: "session", id: `s-${id}` } }); },
    remove: async () => { nodes.splice(nodes.findIndex(node => node.id === id), 1); } });
  await works.handOut("g", "work", part("p-1"), "等交出去的子任务都结束");
  await assert.rejects(works.handOut("g", "work", part("p-2"), "等交出去的子任务都结束"), /refused/);
  assert.equal(nodes.some(node => node.id === "p-2"), false, "the step nothing would wait for is taken back");
  assert.deepEqual(armed.at(-1), ["p-1"], "the work waits again for what it waited for");
  assert.equal(waits.filter(wait => wait.state === "waiting").length, 1);
});

// specs/work-line/contract-design.md §9: a work goes on each time one of its parts ends, not only when all have.
test("WLN-RETURN-01: the work may go on as soon as one part did not get done while another is still under way, and its next round waits again for the rest", { timeout: 60_000 }, async t => {
  let first!: PromiseWithResolvers<void>, firstHolding!: PromiseWithResolvers<void>, second!: PromiseWithResolvers<void>, secondHolding!: PromiseWithResolvers<void>;
  const w = await world(t, hold => {
    first = hold(); firstHolding = hold(); second = hold(); secondHolding = hold();
    // A round may ask the model more than once (a wait changed under it); each call answers by the round it belongs to.
    const answer = async (body: string) => {
      if (body.includes("（子任务交回）")) { secondHolding.resolve(); await second.promise; return reply(undefined, "看过第一个的结果了。"); }
      firstHolding.resolve(); await first.promise; return reply(undefined, "交出去了。");
    };
    return Array.from({ length: 8 }, () => answer);
  });
  const ready = w.asked;
  const round = await w.start("交出两个子任务。");
  await firstHolding.promise;
  await w.handOut("p-1");
  await w.handOut("p-2");
  first.resolve();
  assert.equal((await w.ended(round.ref)).phase, "completed");
  assert.equal((await w.rootStep()).continuation?.state, "armed");
  assert.deepEqual(ready, []);
  // One part did not get done, the other is still under way: the work may go on now.
  await w.works.end({ taskboard_id: w.taskboard_id, node_id: "p-1", note: "没做成", failed: true });
  await until("the work may go on after one part", async () => (await w.rootStep()).continuation?.state === "eligible");
  await until("the one starter is asked", () => ready.length === 1);
  assert.equal((await w.read()).find(node => node.node_id === "p-2")?.state, "ready", "the other part is untouched");
  // The next round takes that continuation up; while it runs, the root waits again, for the part still under way only.
  const next = await w.start("（子任务交回）接着做。");
  await secondHolding.promise;
  await until("the root waits for the rest", async () => (await w.rootStep()).continuation?.state === "armed");
  assert.notEqual((await w.rootStep()).continuation?.request_key, ready[0], "a new wait, not the one already taken up");
  second.resolve();
  assert.equal((await w.ended(next.ref)).phase, "completed");
  // The last part ends: the wait is over by itself, and the work may go on once more.
  await w.works.end({ taskboard_id: w.taskboard_id, node_id: "p-2", note: "做完了" });
  await until("the work may go on after the last part", async () => (await w.rootStep()).continuation?.state === "eligible");
  await until("the starter is asked for the second", () => ready.length === 2);
});

test("helpers that ask one after the other while the Host registers a wait for them: it is registered until it stands, and gone on from for the question the conversation may answer", async () => {
  const session = { kind: "session", id: "s" }, run = { kind: "run", id: "r" }, last = { state: "settled", run, session, startedAtMs: 1, reason: { code: "RUN_FAILED" } }, months = ["a", "b", "c"];
  const nodes = [{ id: "work", state: "running", generation: 1, assignee: session, attempts: [last] }, ...months.map(id => ({ id, parent: "work", state: "running", generation: 1, assignee: { kind: "session", id: `s-${id}` },
    attempts: [{ state: "running", run: { kind: "run", id: `r-${id}` }, session: { kind: "session", id: `s-${id}` }, startedAtMs: 1 }] }))];
  const helpers = months.map(id => ({ ref: { id }, state: "running", session: { id: `s-${id}` }, parentSession: session, run: { id: `r-${id}` }, parentRun: run, authority: { board: { id: "g" }, node: id, generation: 1, parentNode: "work", parentGeneration: 1 } }));
  const asking = new Map<string, "person" | "information">(), heard = new Set<string>(), waits: Array<{ ref: { id: string }; state: string; on: Array<{ node: string }>; observations: object[] } & Record<string, unknown>> = [], wentOn: string[] = [];
  let changed: (event: object) => void = () => {};
  const works = createWorkWaits({ readClock: async () => ({ wallTimeMs: 1 }), subagents: { subscribe: () => () => {}, list: () => helpers },
    effects: { pendings: { subscribe: () => () => {}, openOf: (id: string) => { const of = id.slice(2), purpose = asking.get(of); return purpose ? [{ ref: { id: `q-${of}` }, kind: "text", purpose, preparedAtMs: 1, origin: { run: `r-${of}` }, questionParent: { session: "s" } }] : []; } } },
    boards: { get: () => ({ nodes }), subscribe: (listen: typeof changed) => { changed = listen; return () => {}; }, transition: async () => {} }, sessions: { open: async () => ({ terminalRuns: async () => [], replay: async () => [] }) },
    waits: { subscribe: () => () => {}, get: () => undefined, list: ({ states }: { states?: string[] } = {}) => waits.filter(wait => !states || states.includes(wait.state)), continueEarly: async (id: string) => { wentOn.push(id); },
      // As the runtime does: a question it has not heard ends the wait at once, and each is heard once. Each time one more helper comes to ask.
      arm: async ({ arrangement: { on, scope } }: { arrangement: { on: Array<{ node: string }>; scope: object } }) => {
        asking.set(months[waits.length] ?? "a", waits.length === 1 ? "information" : "person");
        const news = [...asking.keys()].filter(id => !heard.has(id));
        for (const id of news) heard.add(id);
        const wait = { ref: { id: `w-${waits.length + 1}` }, by: "app", session, scope: { kind: "board-step", ...scope, board: "g", node: "work" }, on, state: news.length ? "satisfied" : "waiting",
          observations: on.map(({ node }) => news.includes(node) ? { status: "satisfied", fact: "node-asks", source: { ref: `q-${node}` } } : { status: "pending" }) };
        waits.push(wait);
        return { wait, already: news.length > 0 };
      } } } as never, "work", () => {}, { read: async () => undefined }, { waitsForOthers: () => true, gathering: () => false });
  changed({ type: "attempt", board: "g", nodeId: "work", state: "settled" });
  for (const end = Date.now() + 5_000; !wentOn.length && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([waits.map(wait => wait.state), wentOn], [["satisfied", "satisfied", "satisfied", "waiting"], ["w-4"]]);
  assert.ok(works);
});

test("a stop of the whole work holds what the Host waits for of its parts, and not a wait for helpers, whoever registered it", async () => {
  for (const [what, by, asks, held] of [["the Host's, for parts", "app", undefined, 1], ["the Host's in the runtime's place, for helpers", "app", {}, 0], ["the runtime's own, for helpers", "agent", {}, 0]] as const) {
    const session = { kind: "session", id: "s" }, wait = { ref: { id: "w" }, by, state: "satisfied", scope: { kind: "board-step", board: "g", node: "work" }, on: [{ kind: "node", board: "g", node: "part", ...(asks ? { asks } : {}) }], observations: [{ status: "satisfied" }] };
    const nodes = [{ id: "work", state: "waiting", generation: 1, assignee: session, attempts: [], continuation: { state: "eligible", wait: { ref: wait.ref }, target: { session }, requestKey: "g.w" } }];
    let handed = 0;
    const works = createWorkWaits({ readClock: async () => ({ wallTimeMs: 1 }), subagents: { subscribe: () => () => {}, list: () => [] }, effects: { pendings: { subscribe: () => () => {} } },
      boards: { get: () => ({ nodes }), subscribe: () => () => {}, handOver: async () => { handed++; } }, waits: { subscribe: () => () => {}, list: () => [], get: () => wait } } as never,
    "work", () => {}, { read: async () => undefined }, { waitsForOthers: () => false, gathering: () => false });
    await works.hold({ taskboard_id: "g", note: "Stopped" });
    assert.equal(handed, held, what);
  }
});

test("RT-2 restart reconciles the last settled round of a part for every terminal event and preserves the open work root", async () => {
  for (const [type, state] of [["completed", "succeeded"], ["failed", "failed"], ["cancelled", "cancelled"],
    ["tripped", "cancelled"], ["text-delta", "running"]] as const) {
    const session = { kind: "session", id: "s" }, board = { id: "board" }, run = { id: "run" };
    const root = { id: "work", state: "running", assignee: session, attempts: [] };
    const part = { id: "part", parent: "work", state: "running", generation: 2, assignee: session, attempts: [{ state: "settled", run, session }] };
    const reports: string[] = [];
    const runtime = {
      subagents: { subscribe: () => () => {}, list: () => [] },
      effects: { pendings: { subscribe: () => () => {} } }, waits: { subscribe: () => () => {}, list: () => [] },
      sessions: { open: async () => ({ terminalRuns: async () => [run], replay: async () => [{ type }] }) },
      boards: { subscribe: () => () => {}, refs: () => [board], get: () => ({ nodes: [root, part], version: 5 }),
        report: async (input: { nodeId: string; to: string; scope: { generation: number } }) => {
          assert.equal(input.nodeId, part.id); assert.equal(input.scope.generation, 2); reports.push(input.to); part.state = input.to;
        } },
    };
    const graphs = createWorkGraphs(runtime as never, {} as never, { owner: () => ({ kind: "conversation", session: "s" }) } as never, () => {});
    await graphs.reconcile(); await graphs.reconcile();
    assert.deepEqual([part.state, root.state, reports, graphs.failures()], [state, "running", type === "text-delta" ? [] : [state], []], type);
  }
});

test("RT-2 a terminal round keeps checker authority for a waiting call and releases it when that wait ends", async () => {
  for (const type of ["completed", "failed", "cancelled", "tripped"]) {
    let prune = () => {}, emit = (_event: { type: string }) => {};
    const scope = { kind: "board-step", board: "b", node: "n", generation: 1 };
    const wait = { state: "waiting", run: { id: "r" }, session: { id: "s" }, scope };
    const runtime = { hooks: { register() {} }, waits: { get: () => wait, list: () => [wait], subscribe(fn: () => void) { prune = fn; return () => {}; } } };
    const checks = createPrologueConditionCheckers({ runtime: () => runtime as never, online: () => true, project: async () => undefined, owner: async () => undefined, round: async () => undefined });
    checks.open();
    let authorized = 0;
    checks.remember("r", { session_id: "s", beforeDispatch: () => { authorized++; } }, { subscribe(fn) { emit = fn; return () => {}; } });
    emit({ type });
    const read = () => checks.checkers.check({ wait: { ref: { id: "w" } }, scope, check: { checker: { id: "molis.file-present" }, params: { path: "a" } } } as never, new AbortController().signal);
    await read(); assert.equal(authorized, 1, type);
    wait.state = "satisfied"; prune();
    // Another wait cannot borrow the old run's closed authority.
    wait.state = "waiting"; const denied = await read();
    assert.equal(authorized, 1);
    assert.deepEqual(denied, { status: "unknown", refused: { code: "agent.collaboration_check_refused" } }, type);
    checks.close();
  }
});

test("a wait a round asks for before its start has answered is judged once the round is known, not refused as a stranger's", async () => {
  type Hook = (context: unknown) => Promise<{ kind: string }>;
  let hook!: Hook;
  const runtime = { hooks: { register(entry: { handler: Hook }) { hook = entry.handler; } }, waits: { get: () => undefined, list: () => [], subscribe: () => () => {} } };
  const checks = createPrologueConditionCheckers({ runtime: () => runtime as never, online: () => true, project: async () => "p", owner: async () => undefined, round: async () => undefined, ports: { directoryAuthorized: async () => true } });
  checks.open();
  const asks = (run: string) => hook({ toolName: "board-wait", origin: { session: "s", run }, input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "a" } }] } });
  const known = Promise.withResolvers<void>();
  const start = checks.starting("s", async () => { await known.promise; checks.remember("r", { session_id: "s", root_path: "/work" }, { subscribe: () => () => {} }); });
  const early = asks("r");
  known.resolve(); await start;
  assert.equal((await early).kind, "allow");
  assert.equal((await asks("someone else's")).kind, "deny");
  // A start that failed leaves its round unknown: refused, and nothing waits on it.
  const failed = checks.starting("s", async () => { throw new Error("not started"); }), orphan = asks("never");
  await assert.rejects(failed, /not started/);
  assert.equal((await orphan).kind, "deny");
  checks.close();
});

test("P1-6: nativeBack uses delivery receipts rather than clock comparisons for settled children and open questions", async () => {
  const parentSession = { kind: "session" as const, id: "s-parent", revision: 1 };
  const childSession = { kind: "session" as const, id: "s-child", revision: 1 };
  const parentRun1 = { kind: "run" as const, id: "r-parent-1", revision: 1 };
  const parentRun2 = { kind: "run" as const, id: "r-parent-2", revision: 1 };
  const childRun = { kind: "run" as const, id: "r-child-1", revision: 1 };
  const childRef = { kind: "subagent" as const, id: "sub-1", revision: 1 };
  const injectRef = { kind: "envelope" as const, id: "env-1", revision: 1 };
  let childState: "running" | "completed" = "running";
  let deliveredToRun1 = false, unreadIn: string | undefined;
  let attempts: Array<{ run_id?: string; refused?: { code: string; at: string }; stop_intent?: "stopped" | "cancelled"; delivered_questions?: string[] }> = [];
  // Clock-skewed / equal timestamps: both settledAtMs and preparedAtMs are strictly earlier than last.startedAtMs.
  const rootNode = {
    id: "work",
    state: "running",
    generation: 1,
    assignee: parentSession,
    attempts: [
      { state: "settled", run: parentRun1, session: parentSession, startedAtMs: 1_000 },
      { state: "settled", run: parentRun2, session: parentSession, startedAtMs: 5_000 },
    ],
  };
  const childNode = {
    id: "n-child",
    parent: "work",
    state: "running",
    generation: 1,
    assignee: childSession,
    attempts: [{ state: "settled", run: childRun, session: childSession, startedAtMs: 1_000, settledAtMs: 2_000 }],
  };
  const pending = {
    ref: { kind: "pending" as const, id: "pend-1", revision: 1 },
    kind: "text",
    purpose: "information",
    questionParent: { session: parentSession.id },
    origin: { session: childSession.id, run: childRun.id },
    preparedAtMs: 1_500,
  };
  const envelope = {
    ref: injectRef,
    from: childSession,
    to: parentSession,
    kind: "inject",
    audience: "agents",
    body: "child report",
    attachments: [
      { kind: "subagent-child", id: childRef.id, version: 1 },
      { kind: "subagent-parent-run", id: parentRun1.id, version: 1 },
      { kind: "subagent-result", id: childRun.id, version: 1, summary: "done" },
    ],
  };
  const runtime = {
    readClock: async () => ({ wallTimeMs: 6_000 }),
    subagents: {
      subscribe: () => () => {},
      list: () => [{
        ref: childRef,
        parentSession,
        parentRun: parentRun1,
        session: childSession,
        run: childRun,
        attempts: [childRun],
        state: childState,
        authority: { board: { kind: "task-board" as const, id: "g", revision: 1 }, node: "n-child", generation: 1, parentNode: "work", parentGeneration: 1 },
      }],
    },
    effects: {
      pendings: {
        subscribe: () => () => {},
        openOf: (sessionId: string) => sessionId === childSession.id && childState === "running" ? [pending] : [],
      },
    },
    delivery: { get: () => envelope },
    sessions: {
      open: async () => ({
        terminalRuns: async () => [parentRun1, parentRun2],
        replay: async (run: { id: string }) => run.id === parentRun1.id && deliveredToRun1
          || run.id === unreadIn ? [{ type: "prompt", role: "user", source: "peer", text: "child report", injection: injectRef, ...(run.id === unreadIn ? { unread: true } : {}) }] : [],
        readRunProgress: async () => [],
      }),
    },
    boards: { get: () => ({ nodes: [rootNode, childNode] }), subscribe: () => () => {} },
    waits: { subscribe: () => () => {}, list: () => [], get: () => undefined },
  };
  const works = createWorkWaits(runtime as never, "work", () => {}, {
    read: async () => ({ attempts }) as never,
  }, { waitsForOthers: () => false, gathering: () => false });

  // 1. Open information question with preparedAtMs < last.startedAtMs is returned until durably receipted.
  assert.equal((await works.returned("g")).length, 1, "unreceipted question earlier than last.startedAtMs still wakes");
  // Refused or cancelled attempts do not count as delivery receipts.
  attempts = [
    { run_id: parentRun1.id, refused: { code: "AGENT_START_INVALID", at: "2026-12-24T00:00:00Z" }, delivered_questions: ["pend-1"] },
    { run_id: parentRun2.id, stop_intent: "cancelled", delivered_questions: ["pend-1"] },
  ];
  assert.equal((await works.returned("g")).length, 1, "refused/cancelled attempt does not suppress open question");
  attempts = [{ run_id: parentRun2.id, delivered_questions: ["pend-1"] }];
  assert.deepEqual(await works.returned("g"), [], "accepted delivery receipt suppresses duplicate wake");

  // 2. Settled child with settledAtMs < last.startedAtMs wakes until a verified peer notice appears in any session run.
  childState = "completed";
  assert.equal((await works.returned("g")).length, 1, "undelivered settled child earlier than last.startedAtMs still wakes");
  deliveredToRun1 = true;
  assert.deepEqual(await works.returned("g"), [], "verified peer notice in an earlier run suppresses duplicate wake even when last.run is newer");

  // 3. A letter the latest run had no room for was heard by nobody; the run after it reads it, so it wakes once.
  deliveredToRun1 = false; unreadIn = parentRun2.id;
  assert.equal((await works.returned("g")).length, 1, "a letter the latest run did not read still wakes");
  unreadIn = parentRun1.id;
  assert.deepEqual(await works.returned("g"), [], "one that was not read by the run before is read by the latest");
});

test("P1-7: delegated part receives its parent board as Conversation board and rewrites board-read, board-report, board-revise, and board-plan when naming its own board", { timeout: 60_000 }, async t => {
  let ownBoard = "", projectBoard = "", parentBoard = "", partNode = "";
  const seenPrompts: string[] = [];
  const versionOf = (body: string) => Number([...body.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? 0);
  let callIndex = 0;
  const w = await world(t, () => Array.from({ length: 10 }, () => (body: string) => {
    seenPrompts.push(body);
    callIndex++;
    // Round 1 runs directly on `part` before delegation so we learn its own empty conversation board ID.
    if (callIndex === 1) {
      ownBoard = /Conversation board: ([\w-]+)/u.exec(body)![1]!;
      projectBoard = /Project board: ([\w-]+)/u.exec(body)![1]!;
      return reply(undefined, "Ready.");
    }
    // Round 2 runs on the delegated part step on `parentBoard` and deliberately passes `ownBoard` to all 4 board tools.
    if (callIndex === 2) {
      assert.equal([...body.matchAll(/Conversation board: ([\w-]+)/gu)].at(-1)?.[1], parentBoard, "delegated part prompt names parent work board, below the one it was told before");
      return reply({ name: "board-plan", input: { board: ownBoard, nodes: [{ id: "step-a", title: "Step A" }] } });
    }
    if (callIndex === 3) return reply({ name: "board-read", input: { board: ownBoard } });
    if (callIndex === 4) {
      assert.ok(body.includes("step-a") && body.includes(partNode), "board-read on ownBoard was rewritten to parentBoard");
      return reply({ name: "board-report", input: { board: ownBoard, version: versionOf(body), node: "step-a", state: "running", note: "working" } });
    }
    if (callIndex === 5) return reply({ name: "board-report", input: { board: ownBoard, version: versionOf(body), node: "step-a", state: "failed", note: "failed once" } });
    if (callIndex === 6) return reply({ name: "board-revise", input: { board: ownBoard, version: versionOf(body), node: "step-a", change: "abandon", note: "skipping failed step" } });
    if (callIndex === 7) return reply({ name: "board-read", input: { board: projectBoard } });
    if (callIndex === 8) {
      const lastMsg = JSON.stringify(JSON.parse(body).messages.at(-1));
      assert.ok(!lastMsg.includes("step-a") && lastMsg.includes(parentBoard), "project board read is not rewritten to parentBoard");
      return reply(undefined, "Part finished.");
    }
    return reply(undefined, "Done.");
  }));
  parentBoard = w.taskboard_id;
  // Learn `part`'s own conversation board ID before handing it a delegated step on `parentBoard`.
  assert.equal((await w.ended((await w.start("Learn own board", w.part)).ref)).phase, "completed");
  assert.ok(ownBoard && ownBoard !== parentBoard, "part has its own distinct conversation board");
  partNode = "p-rewrite";
  await w.works.add({ taskboard_id: parentBoard, node_id: partNode, session_id: w.part.session_id, title: "Delegated part" });
  const outcome = await w.ended((await w.start("Run delegated part", w.part)).ref);
  assert.equal(outcome.phase, "completed", outcome.stop_reason);
  await until("delegated part step succeeds", async () => (await w.read()).find(cell => cell.node_id === partNode)?.state === "succeeded");
  const cells = await w.read();
  assert.equal(cells.find(cell => cell.node_id === "step-a")?.state, "failed");
  assert.equal(cells.find(cell => cell.node_id === partNode)?.state, "succeeded");
});
