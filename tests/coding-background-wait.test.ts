import { boardReport } from "./fixtures/board-report.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { readyWithin } from "./fixtures/continuation-ready.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: any) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + Math.random(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};
const bodyOf = (init: RequestInit) => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
const opening = (message: any) => typeof message.content === "string" ? message.content : (message.content ?? []).map((block: any) => block.text ?? block.content ?? "").join("");
const until = async (what: string, check: () => Promise<boolean> | boolean, ms = 20_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

test("a cancellation that lost the step or its start race neither closes another part nor marks a later round", async () => {
  const { createPrologueWaits } = await import("../horizontal/agent-host/dist/adapters/prologue-wait-views.js");
  const session = { kind: "session", id: "s", revision: 1 };
  const scope = { kind: "board-step", board: "board", node: "step", generation: 2 };
  const wait = { session, scope, state: "satisfied", ref: { id: "wait" } };
  const continuation = { wait, state: "eligible", target: { session }, requestKey: "key" };
  const step = { id: scope.node, generation: 2, state: "waiting", continuation };
  const runtime = { waits: { get: () => wait }, boards: { get: () => ({ nodes: [step] }) }, readClock: async () => ({ wallTimeMs: 1234 }) };
  const effects: string[] = [];
  const starts = { starting: new Set<string>(), underWay: () => undefined };
  const sessions = {
    project: async () => "project",
    async givenUp(_id: string, _at: string, check: () => void) {
      effects.push("queued");
      continuation.state = "started";
      check();
      effects.push("marked");
    },
    async endParts(_session: string, _actor: unknown, _note: string, _on: unknown, before: () => Promise<void>) { await before(); effects.push("ended"); return true; },
  };
  const { collaboration } = createPrologueWaits(runtime as never, sessions as never, starts as never, {} as never);
  const cancel = () => collaboration.control("project", { kind: "cancel-wait", wait_id: "wait" }, "person");
  const ended = { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.wait-ended" };
  starts.starting.add("key");
  await assert.rejects(cancel(), { ...ended, text_key: "workbench.prologue.error.wait-starting" });
  starts.starting.clear();
  step.generation++;
  await assert.rejects(cancel(), ended);
  assert.deepEqual(effects, []);
  step.generation--;
  await assert.rejects(cancel(), ended);
  assert.deepEqual(effects, ["queued"]);
});

for (const race of ["after-mark", "new-assignee", "new-wait", "during-cancel", "report-conflict", "same-part", "same-wait", "new-pending"] as const)
test(`a cancellation remains tied to the selected part through settlement and retries: ${race}`, async () => {
  const { createPrologueWaits } = await import("../horizontal/agent-host/dist/adapters/prologue-wait-views.js");
  const { createConversationBoards } = await import("../horizontal/agent-host/dist/adapters/prologue-conversation-board.js");
  const session = { kind: "session", id: "part", revision: 1 };
  const ref = { kind: "task-board", id: "board", revision: 1 };
  const scope = { kind: "board-step", board: ref.id, node: "step", generation: 2 };
  const armed = race === "during-cancel" || race === "same-wait";
  const wait = { session, scope, state: armed ? "waiting" : "satisfied", ref: { id: "wait" } };
  const continuation = { wait, state: armed ? "armed" : "eligible", target: { session }, requestKey: "key" };
  const step = { id: scope.node, parent: "work", generation: 2, state: "waiting", assignee: session, attempts: [{ session }], continuation };
  const board = { ref, nodes: [step], version: 6 };
  let pending = { node_id: step.id, parent_session: "giver", generation: 2 };
  const cancelled: string[] = [], ended: number[] = [];
  let reports = 0, cleared = 0;
  const replace = () => {
    board.version++;
    if (race === "new-assignee") step.assignee = { ...session, id: "other" };
    else if (race === "new-wait") step.continuation = { ...continuation, wait: { ...wait, ref: { id: "another" } }, requestKey: "new" };
    else { step.generation++; step.state = "running"; }
  };
  const runtime = {
    readClock: async () => ({ wallTimeMs: 1234 }),
    waits: {
      get: () => wait,
      list: () => wait.state === "waiting" ? [wait] : [],
      async cancel(id: string) {
        cancelled.push(id);
        wait.state = continuation.state = "cancelled";
        step.state = "ready";
        board.version++;
        if (race === "during-cancel") replace();
      },
    },
    boards: {
      open: async ({ key }: { key: string }) => key.endsWith("giver") ? board : { ref: { ...ref, id: "own" } },
      assignedTo: () => [board],
      get: () => board,
      async report({ expectedVersion, to }: { expectedVersion: number; to: string }) {
        assert.equal(expectedVersion, board.version);
        assert.equal(to, "cancelled");
        if (++reports === 1 && (race === "report-conflict" || race === "same-part")) {
          if (race === "report-conflict") replace(); else board.version++;
          throw Object.assign(new Error("updated"), { code: "TASKBOARD_CONFLICT" });
        }
        ended.push(step.generation);
        step.state = to;
        step.generation++;
      },
    },
  };
  const handout = () => ({ part_id: session.id, pending });
  const index = {
    read: async (id: string) => ({ owner: { project_id: "project" }, ref: { ...session, id } }),
    handouts: {
      load: async () => {}, of: () => [handout()],
      async write(_giver: string, _part: string, update: (value: ReturnType<typeof handout>) => { pending?: unknown }) {
        if (race === "new-pending") pending = { ...pending, generation: 3 };
        if (!update(handout()).pending) cleared++;
      },
    },
  };
  const boards = createConversationBoards(runtime as never, index as never, {} as never, () => false);
  await boards.open("giver");
  await boards.open(session.id);
  const sessions = {
    project: async () => "project",
    async givenUp(_id: string, _at: string, check: () => void) {
      check();
      if (race === "after-mark" || race === "new-assignee" || race === "new-wait") replace();
    },
    endParts: async (...args: Parameters<typeof boards.endParts>) => await boards.endParts(...args) > 0,
  };
  const starts = { starting: new Set<string>(), underWay: () => undefined };
  const { collaboration } = createPrologueWaits(runtime as never, sessions as never, starts as never, {} as never);
  const press = collaboration.control("project", { kind: "cancel-wait", wait_id: wait.ref.id }, "person");
  if (race === "same-part" || race === "same-wait" || race === "new-pending") {
    assert.deepEqual(await press, { session_id: session.id });
    assert.deepEqual(ended, [scope.generation]);
    assert.equal(cleared, race === "new-pending" ? 0 : 1);
  } else {
    await assert.rejects(press, { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.wait-ended" });
    assert.deepEqual(ended, []);
    assert.equal(cleared, 0);
  }
  assert.deepEqual(cancelled, armed ? [wait.ref.id] : []);
});

test("a round leaves a long command running in the background and parks on it: nothing is spent while it runs, its end wakes the session, and a restart cuts it off rather than losing it", { timeout: 120_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-background-wait-"));
  await writeFile(join(root, "README.md"), "sandbox\n");
  const seen: Record<string, string[]> = {};
  let releaseLive!: () => void; const holdLive = new Promise<void>(resolve => { releaseLive = resolve; });
  const handleIn = (messages: string) => messages.match(/started (\S+) in the background/)?.[1] ?? "";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), messages = JSON.stringify(body.messages);
    const who = body.messages.filter((message: any) => message.role === "user").map(opening).reverse().map((text: string) => text.match(/^(PARK|QUICK|BLOCK|LIVE|CUT|HELD|CLOSE|LEAVE|STOP)_TASK/)?.[1]).find(Boolean);
    if (!who) return response("其他。");
    const turns = (seen[who] ??= []); turns.push(messages);
    const turn = turns.length;
    // A round waits with its run over only on a step it holds (SDK board-open): the rounds that park take one up first.
    const takeUp = (id: string) => response("", { name: "board-open", input: { id, title: id, onFailure: "block-for-human" } });
    const script: Record<string, (turn: number) => Response | Promise<Response>> = {
      // Starts the long check, parks on it and ends the round.
      PARK: n => n === 1 ? takeUp("check") : n === 2 ? response("", { name: "start-command", input: { executable: "sh", argv: ["-c", "sleep 1; echo tests-done"] } })
        : n === 3 ? response("", { name: "await-commands", input: { handles: [handleIn(messages)], park: true, reason: "等完整测试跑完再修" } })
        : response("在等完整测试。"),
      // The command has ended by the time it would park: it is told so and goes on.
      QUICK: n => n === 1 ? takeUp("quick") : n === 2 ? response("", { name: "start-command", input: { executable: "sh", argv: ["-c", "echo quick"] } })
        // It asks to wait only once the command has ended, however long the sandbox took to start it.
        : n === 3 ? until("the quick command ended", async () => (await adapter.background!.read("b")).some(task => task.task_id === handleIn(messages) && task.state !== "running"))
          .then(() => response("", { name: "await-commands", input: { handles: [handleIn(messages)], park: true, reason: "等它" } }))
        : response("接着做完了。"),
      // Waits in place, without a model call in between.
      BLOCK: n => n === 1 ? response("", { name: "start-command", input: { executable: "sh", argv: ["-c", "sleep 0.5; echo built"] } })
        : n === 2 ? response("", { name: "await-commands", input: { handles: [handleIn(messages)], timeoutMs: 10_000 } })
        : response("构建好了。"),
      // Parks, but is still in its round when the command ends: the round hears it with its next tool's result (the SDK
      // hands what a wait brought to a run under way that way).
      LIVE: async n => n === 1 ? takeUp("live") : n === 2 ? response("", { name: "start-command", input: { executable: "sh", argv: ["-c", "sleep 1; echo live-done"] } })
        : n === 3 ? response("", { name: "await-commands", input: { handles: [handleIn(messages)], park: true, reason: "等 live" } })
        : n === 4 ? (await holdLive, response("", { name: "list", input: {} }))
        : response("收到结果，接着做。"),
      // One round leaves a long command running; a later round of the same session stops it.
      LEAVE: n => n === 1 ? response("", { name: "start-command", input: { executable: "sh", argv: ["-c", "sleep 30"] } }) : response("留着它跑。"),
      STOP: n => n === 1 ? response("", { name: "command-stop", input: { handle: handleIn(messages) } }) : response("停掉了。"),
      // A command that would run for long; the service restarts under it.
      CUT: n => n === 1 ? takeUp("long") : n === 2 ? response("", { name: "start-command", input: { executable: "sh", argv: ["-c", "sleep 30"] } })
        : n === 3 ? response("", { name: "await-commands", input: { handles: [handleIn(messages)], park: true, reason: "等长任务" } })
        : response("挂起了。"),
      HELD: n => script.CUT!(n),
      // The round the person starts on what the restart left held: it takes the step up again and ends it.
      CLOSE: n => n === 1 ? response("", { name: "board-open", input: { node: "long" } }) : n === 2 ? response("", boardReport(messages, "long", "succeeded", "看过了，不用再跑")) : response("收尾了。"),
    };
    return script[who]!(turn);
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const reviews: any[] = [];
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "c1a0b6d8-33e8-4b16-a3c5-f3bc9184b287", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    return { adapter, host, queue };
  };
  let { adapter, host, queue } = await open();
  // The person approves each command; what the card says is kept to check.
  const approve = async () => { for (const review of queue.list("b", "pending")) { reviews.push(review.document); await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }); } };
  const run = async (title: string, task: string, hold?: () => Promise<boolean>, again?: Awaited<ReturnType<typeof adapter.createSession>>) => {
    const session = again ?? await adapter.createSession({ ...owner, title });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task, session_title: title } as never, authority);
    for (const deadline = Date.now() + 30_000; ;) {
      await approve();
      const view = await adapter.read(started.ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) return { session, view };
      if (hold && await hold()) return { session, view };
      if (Date.now() > deadline) throw new Error(`${title} timed out in ${view.phase}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  try {
    // Parked on a long check: the round ends, the session waits, the command runs on.
    const park = await run("跑测试", "PARK_TASK 跑完整测试，失败再修");
    assert.equal(park.view.phase, "completed");
    assert.deepEqual([reviews[0].kind, reviews[0].command, reviews[0].background, reviews[0].outlives_run], ["command", "sh", true, true]);
    // Parking is the SDK's wait on the session's step (specs/prologue-adoption §4.6.10): the step waits, the run is over.
    assert.match(seen.PARK![3]!, /the step waits \(wait /);
    const waits = await adapter.collaboration!.read("b", park.session.session_id);
    assert.ok(waits[0]?.wait && !("deadline_at" in waits[0].wait), "background wake-up has no implicit deadline");
    assert.deepEqual(waits.map(view => [view.wait?.by, view.wait?.state, view.wait?.reason, view.wait?.conditions.map(one => one.label), view.continuation?.state]),
      [["agent", "waiting", "等完整测试跑完再修", ["Background command sh -c sleep 1; echo tests-done finishes"], "armed"]]);
    assert.equal((await adapter.background!.read("b", park.session.session_id))[0]!.state, "running");
    assert.equal(seen.PARK!.length, 4, "no model call while it runs");
    // Its end ends the wait: the step's continuation may go on, and the App learns it without polling.
    const fired = await readyWithin(adapter.collaboration!, "b", 10_000);
    assert.deepEqual(fired.map(view => [view.session_id, view.wait?.state, view.wait?.conditions[0]?.last.status, view.continuation?.state]),
      [[park.session.session_id, "satisfied", "satisfied", "eligible"]]);
    assert.equal((await adapter.background!.read("b", park.session.session_id))[0]!.exit_code, 0);
    assert.equal(seen.PARK!.length, 4, "nothing starts by itself");
    // The session's next round takes it up, told what the wait came to.
    await run("跑测试", "PARK_TASK 测试跑完了，接着修", undefined, park.session);
    assert.match(seen.PARK![4]!, /the wait on your step is over; go on from here\.(?:\\+n)+You were waiting for: 等完整测试跑完再修/);
    assert.deepEqual(await adapter.collaboration!.read("b", park.session.session_id), [{ session_id: park.session.session_id }], "taken up, nothing is left to go on");
    // A stale press must not mark the *next* round as given up: it has already received the result.
    const rounds = (id: string) => adapter.collaboration!.boards!.handouts.session(id)!.rounds;
    const before = rounds(park.session.session_id);
    assert.equal(before.length, 2);
    assert.equal(before.at(-1)?.given_up, undefined);
    await assert.rejects(adapter.collaboration!.control("b", { kind: "cancel-wait", wait_id: waits[0].wait.wait_id }, "user"),
      { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.wait-ended" });
    assert.deepEqual(rounds(park.session.session_id), before);
    // Already ended when it would park: told so, nothing parked.
    const quick = await run("快速命令", "QUICK_TASK 跑一下");
    assert.match(seen.QUICK![3]!, /already decided, nothing to wait for; go on/);
    assert.deepEqual(await adapter.collaboration!.read("b", quick.session.session_id), [{ session_id: quick.session.session_id }]);
    // Waiting in place: one model call before and one after, none in between.
    await run("就地等", "BLOCK_TASK 构建一下");
    assert.match(seen.BLOCK![2]!, /succeeded exit 0/);
    assert.equal(seen.BLOCK!.length, 3);
    // Still in its round when the command ends: that round hears it, and nothing else is started for it.
    const live = await run("还在这一轮", "LIVE_TASK 等一下", async () => (await adapter.collaboration!.read("b")).some(view => view.wait?.reason === "等 live" && view.wait.state === "satisfied"));
    releaseLive();
    await until("the live round goes on", () => (seen.LIVE?.length ?? 0) >= 5);
    assert.match(seen.LIVE![4]!, /the wait on your step is over; go on from here\.(?:\\+n)+You were waiting for: 等 live/);
    assert.deepEqual(await adapter.collaboration!.read("b", live.session.session_id), [{ session_id: live.session.session_id }], "the round under way took it up");
    assert.deepEqual(await readyWithin(adapter.collaboration!, "b", 0), []);
    // A later round stops what an earlier one left running. Stopping is a read in the SDK's effect tiers (rc.4): no card, it just stops.
    const left = await run("留着跑", "LEAVE_TASK 起一条长命令");
    const stopping = await host.start("prologue", { ...owner, session: left.session, directory, role_id: "builder", task: "STOP_TASK 停掉上一轮留下的命令", session_title: "留着跑" } as never, authority);
    for (const deadline = Date.now() + 30_000; !["completed", "failed", "cancelled"].includes((await adapter.read(stopping.ref)).phase);) {
      await approve(); if (Date.now() > deadline) throw new Error("the stopping round timed out"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal((await adapter.read(stopping.ref)).phase, "completed");
    assert.equal(reviews.find(document => document.tool === "command-stop"), undefined, "stopping a background command asks no one");
    assert.equal((await adapter.background!.read("b", left.session.session_id))[0]!.state, "stopped");
    // A restart cuts the long command off; the session waiting on it learns it was cut off.
    const cut = await run("长任务", "CUT_TASK 跑很久"), held = await run("另一个长任务", "HELD_TASK 也跑很久");
    assert.equal((await adapter.background!.read("b", cut.session.session_id))[0]!.state, "running");
    await adapter.close();
    ({ adapter, host, queue } = await open());
    assert.deepEqual((await adapter.background!.read("b", cut.session.session_id)).map(task => task.state), ["interrupted"]);
    // An interrupted command will say nothing again: the wait is the person's to reconcile, not an outcome made up.
    const afterRestart = await readyWithin(adapter.collaboration!, "b", 5_000).then(views => views.filter(view => view.session_id !== held.session.session_id));
    assert.deepEqual(afterRestart.map(view => [view.session_id, view.wait?.reason, view.wait?.state, view.wait?.conditions[0]?.last.note]),
      [[cut.session.session_id, "等长任务", "needs-reconciliation", "interrupted"]]);
    // The person gives it up: the step is given back and nothing is left to go on; it cannot be given up twice.
    const reconcile = afterRestart[0]!.wait!.wait_id;
    assert.deepEqual(await adapter.collaboration!.control("b", { kind: "cancel-wait", wait_id: reconcile }, "user"), { session_id: cut.session.session_id });
    const givenUp = rounds(cut.session.session_id);
    assert.ok(givenUp.at(-1)?.given_up);
    await assert.rejects(adapter.collaboration!.control("b", { kind: "cancel-wait", wait_id: reconcile }, "user"), { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.wait-ended" });
    assert.deepEqual(rounds(cut.session.session_id), givenUp);
    // The person goes on instead: the step is given back the same way, so nothing of the old wait holds the conversation, and their round takes the step up and ends it.
    const [stuck] = await adapter.collaboration!.read("b", held.session.session_id);
    assert.equal(stuck!.continuation?.state, "needs-reconciliation");
    assert.deepEqual(await adapter.collaboration!.control("b", { kind: "continue-now", wait_id: stuck!.wait!.wait_id }, "user"), { session_id: held.session.session_id });
    assert.equal((await run("另一个长任务", "CLOSE_TASK 现在就接着做", undefined, held.session)).view.phase, "completed");
    assert.deepEqual((await adapter.conversationBoard!.read(held.session)).tasks.map(task => [task.id, task.state]), [["long", "done"]]);
    assert.deepEqual(await adapter.collaboration!.read("b", held.session.session_id), [{ session_id: held.session.session_id }]);
    // Every command and wait of the project is kept, and still known after the restart.
    assert.deepEqual((await adapter.background!.read("b")).map(task => task.state).sort(), ["interrupted", "interrupted", "stopped", "succeeded", "succeeded", "succeeded", "succeeded"]);
    assert.equal((await adapter.background!.read("another")).length, 0);
  } finally { releaseLive(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
