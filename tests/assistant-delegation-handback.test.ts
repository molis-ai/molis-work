import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { reply } from "./fixtures/fixture-replies.js";
import { roundParts } from "./fixtures/round-parts.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/**
 * The Host attaches again (as after a restart) and has decided about this work: attaching hands each work's continuation to
 * `takeUp` in the background, so what it started (or not) is read only once that take-up and the sub-task reports it set
 * going have settled — not after a guessed wall-clock wait.
 */
async function attachedAgain(service: AssistantService, workId: string): Promise<void> {
  const continuations = service.continuations, takeUp = continuations.takeUp;
  const decided = Promise.withResolvers<void>();
  continuations.takeUp = async work => { try { return await takeUp.call(continuations, work); } finally { if (work.work_id === workId) decided.resolve(); } };
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    await decided.promise;
    await service.subtaskReports.idle();
  } finally { continuations.takeUp = takeUp; }
}
/**
 * One Home: a parent that delegates the given sub-tasks and ends its round, children held until released, and every
 * model request the parent's later rounds make. `authority` may refuse a start (a revoked scope, a Host gone away).
 */
async function fixture(t: TestContext, name: string, children: string[], options: { refuse?: () => string | undefined } = {}) {
  const home = await mkdtemp(join(tmpdir(), `molis-handback-${name}-`));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const releases = new Map(children.map(title => [title, Promise.withResolvers<void>()]));
  const later: string[] = [];
  let parentStep = 0;
  const parentScript = [...children.map(title => () => reply({ name: "delegate-work", input: { title, brief: `起草「${title}」。`, acceptance: "一段话" } })),
    () => reply(undefined, "已交给子任务，它们还在做，做完我再汇总。")];
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const body = JSON.parse(raw), said = JSON.stringify(body.messages);
    if (said.includes("委托的子任务")) {
      const title = children.find(item => said.includes(`起草「${item}」`))!;
      await Promise.race([releases.get(title)!.promise, new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))]);
      return reply(undefined, `「${title}」的草稿：三句话。`);
    }
    if (parentStep < parentScript.length) return parentScript[parentStep++]!();
    later.push(raw);
    return reply(undefined, "已核对子任务的结果，汇总好了。");
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: `be1771d4-198c-4b0a-ac9f-c3ce5688b8a1${name}`, appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const services: AssistantService[] = [];
  /** Runs before the parent's start is authorised (a sub-task's start is not held): a test holds a start here. */
  const hooks: { beforeAuthority?: () => Promise<void> } = {};
  // The work's root on its graph: what it waits for and what goes on after (specs/prologue-adoption §6.0n).
  const nodes = () => adapter.collaboration!.boards!.read(store.get("web-user", sent.work.work_id).taskboard_id!);
  const root = async () => (await nodes()).find(node => node.node_id === "work")!;
  const open = (): AssistantService => {
    const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
      authority: async work => {
        if (!work.delegated_by) await hooks.beforeAuthority?.();
        const refused = options.refuse?.(); if (refused) throw new Error(refused); return assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)); },
      projectTitle: async () => "项目" }, "web-user");
    services.push(service);
    return service;
  };
  const service = open();
  t.after(async () => { for (const opened of services) opened.continuations.close(); for (const release of releases.values()) release.resolve(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  const sent = await service.send({ text: "把这两段分给子任务起草，做完汇总", request_id: `req-${name}` }, { project_ref: project });
  const started = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "completed" && view.delegated?.length === children.length && view.delegated.every(child => child.state === "running") ? view : undefined; }, "parent ended, sub-tasks running");
  return { service, store, adapter, hooks, open, root, nodes, parentId: sent.work.work_id, children: started.delegated!, release: (title: string) => releases.get(title)!.resolve(), later, rounds: () => store.rounds(sent.work.work_id) };
}

// specs/prologue-adoption §4.6 (item 14), specs/work-line/contract-design.md §9 (PWA-156): each sub-task that finishes
// after its delegating work's round ended hands its result back once, and the work goes on by itself in one round the
// Host writes — with that result as material, started like any other round — while the others are still under way.
// PWA-133: each finished sub-task hands back once, to the work that sent it.
test("WLN-RETURN-02: each sub-task that finishes hands back once: the work goes on by itself in one Host-written round per result, without waiting for the rest", { timeout: 90_000 }, async t => {
  const { service, parentId, children, release, later, rounds, root } = await fixture(t, "once", ["开头", "结尾"]);
  assert.equal((await root()).state, "waiting", "the work's root waits for its parts");
  assert.equal((await root()).continuation?.state, "armed");
  // The first one back moves the work on at once; the other is still running and is not waited for.
  release("开头");
  await until(async () => { const view = await service.read(parentId); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the first hand-back round");
  const first = rounds()[1]!;
  assert.equal(first.written_by, "host", "the Host wrote it, not the person");
  assert.match(first.text, /^（子任务交回）「开头」有结果了，还有 1 个子任务在办/);
  assert.equal((await service.read(children[1]!.work_id)).work.state, "running", "the other sub-task was not touched");
  assert.match(roundParts(later[0]!).data, /子任务交回/, "the result comes as the round's material");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.doesNotMatch(later[0]!, /「结尾」的草稿/, "only what came back");
  // While that round ran, the work began to wait again, for the sub-task still under way only.
  await until(async () => (await root()).continuation?.state === "armed", "the work waits for the rest");
  const told = later.length;
  release("结尾");
  const done = await until(async () => { const view = await service.read(parentId); return view.rounds.length === 3 && view.work.state === "completed" ? view : undefined; }, "the second hand-back round");
  const handBack = rounds()[2]!;
  assert.equal(handBack.written_by, "host");
  assert.match(handBack.text, /^（子任务都已交回）请核对「结尾」的结果/);
  assert.match(later[told]!, /「结尾」的草稿：三句话/);
  assert.doesNotMatch(roundParts(later[told]!).data, /「开头」：已完成/, "what was handed back before is not told again");
  assert.match(done.rounds[2]!.turns.map(turn => turn.text).join("\n"), /汇总好了/);
  // The round took the root's continuation up, under its request key: the Host starting again (as after a restart) starts
  // nothing, and the work's next round is not told again.
  const taken = await root();
  assert.equal(taken.continuation?.state, "started");
  await attachedAgain(service, parentId);
  assert.equal(rounds().length, 3, "no further hand-back round");
  await service.send({ work_id: parentId, text: "谢谢", request_id: "req-once-thanks" }, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 4, "the person's round");
  // The role names the section too (what reaches a round is data); what counts is whether the data carries it.
  assert.doesNotMatch(roundParts(later.at(-1)!).data, /下面这些子任务结束了/, "what was handed back is not told again");
});

// PA-08 (specs/prologue-adoption §5.3): both sub-tasks' results and the person's own round arrive together. Both results
// land in the same tick; the hand-back they set going is held at its start (the barrier) while the person's round goes in.
// The parent Session gains one Run, the continuation is taken up once, and the Host coming back starts nothing.
// PWA-128 PWA-133: the person's own round runs while sub-tasks are out; results arriving together are one round, each named.
test("PA-08: two sub-task results and the person's own round arriving together start one parent Run; the continuation is taken up once and the Host coming back starts nothing", { timeout: 90_000 }, async t => {
  const { service, open, hooks, adapter, store, parentId, release, later, rounds, root, nodes } = await fixture(t, "together", ["开头", "结尾"]);
  const parentSession = { session_id: store.get("web-user", parentId).session_id!, runtime_id: adapter.descriptor.runtime_id };
  const runs = async () => (await adapter.readSession(parentSession)).runs.length;
  assert.equal(await runs(), 1);
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  // The parent's next start (the hand-back, once both are back) waits here until the person's round has gone in.
  hooks.beforeAuthority = async () => { hooks.beforeAuthority = undefined; entered.resolve(); await held.promise; };
  release("开头"); release("结尾");
  await entered.promise;
  // The first part to land sets the hand-back going (§6.0n: it does not wait for the rest); the other lands while that
  // start is held, so both are back before the person's round goes in.
  await until(async () => { const parts = (await nodes()).filter(node => node.parent === "work"); return parts.length === 2 && parts.every(node => ["succeeded", "failed", "cancelled"].includes(node.state)); }, "both parts back");
  assert.equal(rounds().length, 1, "the hand-back is held before it starts");
  await service.send({ work_id: parentId, text: "两段都交回了吧？我来接着核对", request_id: "req-together-person" }, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 2, "the person's round");
  held.resolve();
  await until(() => service.notices.notices(null).find(item => item.work_id === parentId && "original" in item.text && item.text.label?.key === "workbench.assistant-notice.handoff-blocked"), "the held hand-back refused");
  assert.equal(await runs(), 2, "the parent Session gained one Run: the person's");
  assert.equal(rounds().length, 2);
  assert.equal(rounds()[1]!.written_by, undefined, "the person's round, not one the Host wrote");
  assert.equal(later.length, 1, "one model request after the parent's own round");
  assert.match(roundParts(later[0]!).data, /子任务交回/, "the person's round took up what came back");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.match(later[0]!, /「结尾」的草稿：三句话/);
  assert.equal((await root()).continuation?.state, "started", "taken up by the person's round");
  // The Host comes back (a new service on the same store): nothing is started again.
  const reopened = open();
  await attachedAgain(reopened, parentId);
  assert.equal(await runs(), 2, "no Run after the Host comes back");
  assert.equal(rounds().length, 2);
  assert.equal(later.length, 1);
  // Taken up once: the person's next round is not told again.
  await reopened.send({ work_id: parentId, text: "谢谢", request_id: "req-together-thanks" }, {});
  await until(async () => (await reopened.read(parentId)).work.state === "completed" && rounds().length === 3, "the person's next round");
  assert.doesNotMatch(roundParts(later.at(-1)!).data, /子任务交回/, "what was handed back is not told again");
});

// A delegation the person closed does not come back by itself: the work they stopped, or a sub-task someone stopped,
// waits for their next round, which is told what happened.
test("APR-11: no automatic hand-back after stop; the next round with a renewed permission receives the sub-task results", { timeout: 90_000 }, async t => {
  const { service, adapter, parentId, children, release, later, rounds, root } = await fixture(t, "stopped", ["开头", "结尾"]);
  // The person stops the work: its wait ends before the sub-tasks still running stop with it, so their stop is not what
  // the work waited for, and nothing moves it on.
  await service.control(parentId, { kind: "stop" });
  assert.equal((await root()).continuation?.state, "cancelled", "the person's stop ends the work's wait");
  await until(async () => (await service.read(children[0]!.work_id)).work.state === "stopped" && (await service.read(children[1]!.work_id)).work.state === "stopped", "both sub-tasks stopped");
  release("开头"); release("结尾");
  await pause(600);
  assert.equal(rounds().length, 1, "nothing starts after the person stopped it");
  assert.equal(later.length, 0);
  assert.equal((await root()).continuation?.state, "cancelled");
  const next = { work_id: parentId, text: "子任务做得怎么样？", request_id: "req-stopped-ask" };
  await assert.rejects(service.send(next, {}), { code: "agent.delegation_ended" });
  assert.equal(rounds().length, 1);
  const ended = (await adapter.delegations.list()).find(row => row.subject.kind === "work" && row.subject.work.id === parentId);
  assert.ok(ended && ended.lifecycle === "ended");
  // This fixture holds the owner port. The protected person grant is exercised by APR-11's Pages journey.
  const renewed = await adapter.delegations.reopen(ended.subject, { expected_version: ended.storage_version, mode: "confirm", scopes: [], expires_at: null },
    { async beforeEffect() {}, assertCurrent() {} });
  assert.notEqual(renewed.epoch, ended.epoch);
  await service.send(next, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 2, "the person's round");
  assert.match(later[0]!, /子任务交回/);
  assert.match(later[0]!, /「开头」：被停止了/);
  assert.match(later[0]!, /「结尾」：被停止了/);
});

// PWA-134: stopping a sub-task does not move or stop the work that sent it.
test("a sub-task someone stopped is not news enough to move its delegating work on", { timeout: 90_000 }, async t => {
  const { service, parentId, children, rounds, later, root } = await fixture(t, "child-stopped", ["开头"]);
  await service.control(children[0]!.work_id, { kind: "stop" });
  await until(async () => (await service.read(children[0]!.work_id)).work.state === "stopped", "sub-task stopped");
  await pause(600);
  assert.equal(rounds().length, 1);
  assert.equal(later.length, 0);
  assert.equal((await service.read(parentId)).work.state, "completed");
  // What it waited for is over; the continuation waits for the work's next round, which takes it up.
  assert.equal((await root()).continuation?.state, "eligible");
  await service.send({ work_id: parentId, text: "子任务停了，接着做吧", request_id: "req-child-stopped-ask" }, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 2, "the person's round");
  assert.equal((await root()).continuation?.state, "started", "the person's round took it up");
  assert.match(later[0]!, /「开头」：被停止了/);
});

// The hand-back round starts like any round: refused (the scope revoked, the Host away), it tells the person why and
// starts nothing; once the Host is back (a restart: a new service on the same store), it is taken up once.
test("a refused hand-back tells the person why; after a restart it is taken up once", { timeout: 90_000 }, async t => {
  let refusing: string | undefined;
  const { service, open, parentId, children, release, rounds, later, root } = await fixture(t, "refused", ["开头"], { refuse: () => refusing });
  refusing = "这个项目的授权已撤回";
  release("开头");
  await until(async () => (await service.read(children[0]!.work_id)).work.state === "completed", "sub-task done");
  const notice = await until(() => service.notices.notices(null).find(item => item.work_id === parentId && "original" in item.text
    && item.text.label?.key === "workbench.assistant-notice.handoff-blocked" && item.text.original === "这个项目的授权已撤回"), "the notice");
  assert.equal(notice.kind, "needs-decision");
  assert.equal(rounds().length, 1, "nothing started");
  assert.equal((await root()).continuation?.state, "eligible", "a refused start leaves the continuation where it was");
  // The Host comes back.
  refusing = undefined;
  const restarted = open();
  assert.equal(await restarted.notices.attachSchedule(), true);
  await until(async () => (await restarted.read(parentId)).work.state === "completed" && rounds().length === 2, "the hand-back round after the restart");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.equal((await root()).continuation?.state, "started");
  await attachedAgain(restarted, parentId);
  assert.equal(rounds().length, 2, "taken up once");
});

// A part's step end that could not be written is not swallowed: the diagnostics page shows it, and the step stays as
// the graph has it (its work still waits) until the Host's next start ends it (W2-18-HANDBACK-RESTART-01).
test("W2-18-HANDBACK-STEP-END-01: a part's step end that could not be written shows in the diagnostics", { timeout: 90_000 }, async t => {
  const { service, release, root, nodes, store, parentId } = await fixture(t, "unwritten", ["开头"]);
  const run = StatementSync.prototype.run, failures = async () => (await service.reads.diagnostics()).runtime?.ledger_failures ?? [];
  let failing = true;
  // The SDK keeps every record as a row of its own SQLite store (kind, id, envelope): from the part's answer on, no graph row lands.
  StatementSync.prototype.run = function (this: StatementSync, ...args: unknown[]) {
    if (failing && typeof args[0] === "string" && args[0].endsWith("~taskboards")) throw Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" });
    return Reflect.apply(run, this, args) as ReturnType<StatementSync["run"]>;
  };
  t.after(() => { StatementSync.prototype.run = run; });
  release("开头");
  const shown = await until(async () => (await failures()).find(entry => entry.kind === "work-graph-step-end-failed"), "the unwritten step end in the diagnostics");
  failing = false;
  assert.match(String(shown.detail), /step ".+" of work graph .+: /);
  assert.equal((await nodes()).find(node => node.parent === "work")?.state, "running", "the graph keeps the step as it was written");
  assert.equal((await root()).continuation?.state, "armed", "the work still waits for the part");
  assert.equal(store.rounds(parentId).length, 1);
});

// The Host stopped between a part's round ending and its step's end being written (the fixture Host is killed at that write).
// After the restart the step ends as the round did, so what its work waited for is over, and the work goes on once.
test("W2-18-HANDBACK-RESTART-01: a part's round that ended just before the Host stopped ends its step after the restart; its work goes on once", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-handback-restart-")), database = join(home, "assistant.db");
  t.after(() => rm(home, { recursive: true, force: true }));
  const killed = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/assistant-handback-host.ts", import.meta.url)), home, database], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let said: { parent?: string; survived?: boolean } = {}, stderr = "";
  killed.on("message", message => { said = { ...said, ...(message as object) }; });
  killed.stderr!.on("data", chunk => { stderr += String(chunk); });
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => killed.on("exit", (code, signal) => resolve({ code, signal })));
  assert.equal(exit.signal, "SIGKILL", `the Host was killed at the step's write: ${JSON.stringify({ exit, said })}\n${stderr.slice(-2000)}`);
  const later: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => { later.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)); return reply(undefined, "已核对子任务的结果，汇总好了。"); });
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "08cc60c4-83a1-4a7e-86f1-3f8418845fc1", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const db = new DatabaseSync(database), store = new AssistantStore(db);
  const service: AssistantService = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); db.close(); });
  const parent = store.get("web-user", said.parent!), graph = () => adapter.collaboration!.boards!.read(parent.taskboard_id!);
  const part = await until(async () => (await graph()).find(node => node.parent === "work" && node.state === "succeeded"), "the part's step ended after the restart");
  assert.ok(part.ended_at);
  assert.equal(store.rounds(parent.work_id).length, 1);
  assert.equal(await service.notices.attachSchedule(), true);
  await until(async () => (await service.read(parent.work_id)).work.state === "completed" && store.rounds(parent.work_id).length === 2, "the hand-back round after the restart");
  assert.equal(store.rounds(parent.work_id)[1]!.written_by, "host");
  assert.match(roundParts(later[0]!).data, /子任务交回/);
  assert.match(later[0]!, /「开头」：已完成/);
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.equal((await graph()).find(node => node.node_id === "work")?.continuation?.state, "started");
  await attachedAgain(service, parent.work_id);
  assert.equal(store.rounds(parent.work_id).length, 2, "taken up once");
});

// PWA-156 每步先问我 (user decision 2026-11-15): with it on, a part handed back does not start the work's next round by itself;
// the work asks 「接着做下一步？」 and the hand-back round starts on the person's yes, as it would have.
test("PWA-156: with 每步先问我 on, a part handed back waits for the person's yes before the work goes on", { timeout: 90_000 }, async t => {
  const { service, store, parentId, release, later, rounds } = await fixture(t, "ask-first", ["开头"]);
  await service.continuations.stepGate.set(parentId, true);
  release("开头");
  const asking = await until(async () => { const view = await service.read(parentId); return view.reviews.some(review => review.kind === "next-step") ? view : undefined; }, "the ask");
  assert.equal(asking.work.state, "waiting-review", "the work waits on the person");
  const ask = asking.reviews.find(review => review.kind === "next-step")!;
  assert.match(ask.fields[0]!.value, /子任务交回/, "it says why it asks");
  await pause(300);
  assert.equal(rounds().length, 1, "no hand-back round started by itself");
  assert.equal(later.length, 0, "no model request");
  await service.outcomes.decide(parentId, { review_id: ask.review_id, version: ask.version, decision: "approve" });
  await until(async () => rounds().length === 2 && (await service.read(parentId)).work.state === "completed", "the hand-back round after the yes");
  assert.equal(rounds()[1]!.written_by, "host");
  assert.match(rounds()[1]!.text, /^（子任务都已交回）请核对「开头」的结果/);
  assert.match(later[0]!, /「开头」的草稿：三句话/, "the result came as the round's material");
  assert.equal(store.get("web-user", parentId).step_gate, undefined);
});
