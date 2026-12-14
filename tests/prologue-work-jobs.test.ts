import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { LocalHost } from "@molis-ai/molis-work-app-local-host";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { reply } from "./fixtures/fixture-replies.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// specs/prologue-adoption §6.0o: a job a work follows is a step under the work's root that no session holds. The Host's
// wait on the owner's status query ends it the way the job ended; nothing goes on from it, the work's wait for its parts
// does not wait for it, and no round stands on it. Each look is checked against the work's authority as it is then.

const until = async (what: string, check: () => boolean | Promise<boolean>, ms = 20_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 25)); }
};
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const status: ActionDefinition = { capability_id: "fixture.jobs.status", operation: "query", action: { title: "Job status", description: "Read a job's status", kind: "query", effect: "read", scope: "project",
  audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  output_schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] } } };

/** A work's graph on the real Node adapter, a status query behind the Host's action service, and the work's authority as the Host gives it. */
async function world(t: TestContext, script: (hold: () => PromiseWithResolvers<void>) => Array<() => Response | Promise<Response>> = () => []) {
  const root = await mkdtemp(join(tmpdir(), "molis-work-jobs-"));
  const held: Array<() => void> = [], hold = () => { const one = Promise.withResolvers<void>(); held.push(one.resolve); return one; };
  const answers = script(hold);
  let calls = 0;
  const modelEndpoint = await loopbackModel(t, async () => (answers[calls++] ?? (() => reply(undefined, "好的。")))());
  const job = { state: "running", looks: 0, inputs: [] as unknown[] };
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  const project = { project_id: "project", storage_key: "memory:project" };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", kind: "plugin", title: "Jobs" }, definitions: [status],
    handlers: [{ ...status, handle(_context, input) { job.looks++; job.inputs.push(input); return { status: job.state }; } }] });
  const caller = { actor_id: "agent:assistant", audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: project.project_id, permissions: [] };
  /** The work's authority: none once the work is gone; asked at every look, with where the look is. */
  const work = { gone: false, asked: [] as Array<{ taskboard_id: string; node_id: string }> };
  const workAuthority = async (at: { taskboard_id: string; node_id: string }) => {
    work.asked.push(at);
    if (work.gone) return undefined;
    const client = local.actionClient(project);
    return { actions: { client: { discover: async () => client.discover(caller), invoke: (reference: never, input: unknown) => client.invoke(caller, reference, input) } } };
  };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work-jobs", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only",
    checks: { workAuthority } });
  let adapter = await open();
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  t.after(async () => { for (const go of held) go(); await adapter.close(); await local.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "person" };
  const directory = { canonical_path: root, realpath_verified: true };
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const session = await adapter.createSession({ ...owner, directory, title: "Work" });
  const part = await adapter.createSession({ ...owner, directory, title: "Part" });
  const works = () => adapter.collaboration!.boards!;
  const { taskboard_id } = await works().open({ session_id: session.session_id, title: "Work" });
  const read = () => works().read(taskboard_id);
  const step = async (id: string) => (await read()).find(node => node.node_id === id);
  const follow = (key = "k1", job_id = "job-1", deadline_ms?: number) => works().follow({ taskboard_id, key, job_id, title: "Jobs · Start research", ...(deadline_ms === undefined ? {} : { deadline_ms }), every: { first_ms: 1000, max_ms: 1000 },
    query: { action: { capability_id: "fixture.jobs.status", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278" }, input: { id: job_id }, path: ["status"], done: ["completed"], failed: ["failed"] } });
  const start = (task: string) => host.start("prologue", { ...owner, directory, session, role_id: "builder", task }, authority);
  const ended = async (ref: AgentRunRef) => {
    await until("the round ends", async () => {
      for (const review of queue.list("project", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
      return ["completed", "failed", "stopped", "cancelled", "reconcile-required"].includes((await adapter.read(ref)).phase);
    });
    return adapter.read(ref);
  };
  /** The Host stops and starts again on the same storage, with the same authority behind its checks. */
  const restart = async (meanwhile?: () => void) => { await adapter.close(); meanwhile?.(); adapter = await open(); };
  return { works, taskboard_id, session, part, job, work, read, step, follow, start, ended, restart, models: () => calls, adapter: () => adapter };
}

test("W2-18-JOB-STEP-01: a followed job is a step under the root no session holds; its owner's query ends it once, and following it again changes nothing", { timeout: 60_000 }, async t => {
  const w = await world(t);
  const heard: string[] = [];
  const off = w.works().onJobEnded(ended => heard.push(ended.node_id));
  t.after(off);
  assert.deepEqual(await w.follow(), { node_id: "job.k1" });
  const following = await w.step("job.k1");
  assert.deepEqual([following?.parent, following?.session_id, following?.state, following?.job?.job_id, following?.job?.ended], ["work", undefined, "running", "job-1", undefined]);
  assert.deepEqual(following?.job?.action, { provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", capability_id: "fixture.jobs.status" });
  const before = await w.read();
  assert.deepEqual(await w.follow(), { node_id: "job.k1" }, "the same key is the same step");
  assert.deepEqual(await w.read(), before, "following it again changes nothing");
  // Asked with the input that names the job.
  await until("the owner is asked", () => w.job.looks > 0);
  assert.deepEqual(w.job.inputs[0], { id: "job-1" });
  w.job.state = "completed";
  await until("the job's step ends", async () => (await w.step("job.k1"))?.state === "succeeded");
  const done = await w.step("job.k1");
  assert.deepEqual([done?.job?.ended, typeof done?.job?.ended_at, done?.job?.started_at === following?.job?.started_at], ["done", "string", true]);
  const looks = w.job.looks;
  await pause(2500);
  assert.equal(w.job.looks, looks, "nothing is asked once the job ended");
  assert.deepEqual(heard, ["job.k1"], "its end is heard once");
  assert.equal(w.models(), 0, "no model was asked");
  assert.ok(w.work.asked.every(at => at.taskboard_id === w.taskboard_id && at.node_id === "job.k1"), "each look asked for the authority of the work on that step");
});

test("W2-18-JOB-STEP-02: the work's wait for its parts does not wait for a job, and no round of the work stands on the job's step", { timeout: 60_000 }, async t => {
  let go!: PromiseWithResolvers<void>, holding!: PromiseWithResolvers<void>;
  const w = await world(t, hold => {
    go = hold(); holding = hold();
    return [async () => { holding.resolve(); await go.promise; return reply(undefined, "交出去了。"); }, () => reply(undefined, "接着做完了。")];
  });
  await w.follow();
  const round = await w.start("交出 p-1。");
  await holding.promise;
  await w.works().add({ taskboard_id: w.taskboard_id, node_id: "p-1", session_id: w.part.session_id, title: "p-1", wait_reason: "等交出去的子任务都结束" });
  // A job followed after that hangs its own wait on its own step: the session's wait is still the root's.
  await w.follow("k2", "job-2");
  const [view] = await w.adapter().collaboration!.read("project", w.session.session_id);
  assert.ok(view?.wait && !("deadline_at" in view.wait), "the root waits for its part without a deadline");
  assert.deepEqual(view?.wait?.conditions.map(condition => [condition.kind, condition.ref]), [["node", `${w.taskboard_id}/p-1`]], "the root waits for the part only, and that is the session's wait");
  go.resolve();
  assert.equal((await w.ended(round.ref)).phase, "completed");
  await w.works().end({ taskboard_id: w.taskboard_id, node_id: "p-1", note: "做完了" });
  await until("the work may go on with the job still running", async () => (await w.step("work"))?.continuation?.state === "eligible");
  assert.equal((await w.step("job.k1"))?.state, "running");
  // The next round stands on the root: the job's step is not ended with it.
  const next = await w.start("接着做。");
  assert.equal((await w.ended(next.ref)).phase, "completed");
  const job = await w.step("job.k1");
  assert.deepEqual([job?.state, job?.session_id], ["running", undefined], "no round took the job's step");
});

test("W2-18-JOB-STEP-03: after a restart the job is still looked at, with the work's authority, and its end ends the step", { timeout: 60_000 }, async t => {
  const w = await world(t);
  await w.follow();
  await until("the owner is asked", () => w.job.looks > 0);
  await w.restart();
  const looks = w.job.looks;
  await until("asked again after the restart", () => w.job.looks > looks);
  w.job.state = "completed";
  await until("the job's step ends", async () => (await w.step("job.k1"))?.state === "succeeded");
  assert.equal((await w.step("job.k1"))?.job?.ended, "done");
});

test("W2-18-JOB-STEP-04: a job that ended while the Host was down ends its step once when it starts again, and is heard at once", { timeout: 60_000 }, async t => {
  const w = await world(t);
  await w.follow();
  await until("the owner is asked", () => w.job.looks > 0);
  await w.restart(() => { w.job.state = "failed"; });
  await until("the job's step ends", async () => (await w.step("job.k1"))?.state === "failed");
  const heard: string[] = [];
  t.after(w.works().onJobEnded(ended => heard.push(ended.node_id)));
  await until("an end that came before the listener is heard at once", () => heard.length > 0);
  const after = await w.read(), looks = w.job.looks;
  await pause(2500);
  assert.deepEqual(await w.read(), after, "ended once: nothing changes after");
  assert.equal(w.job.looks, looks);
  assert.deepEqual(heard, ["job.k1"]);
  const job = after.find(node => node.node_id === "job.k1")?.job;
  assert.equal(job?.ended, "failed");
});

test("W2-18-JOB-STEP-05: a job whose work is gone is not asked about; its step is held, as no longer checkable", { timeout: 60_000 }, async t => {
  const w = await world(t);
  w.work.gone = true;
  await w.follow();
  await until("held for a person", async () => (await w.step("job.k1"))?.state === "needs-reconciliation");
  const job = (await w.step("job.k1"))?.job;
  assert.deepEqual([job?.ended, typeof job?.ended_at, w.job.looks], ["unchecked", "string", 0], "refused before anything was asked");
});

test("W2-18-JOB-STEP-06: a step whose wait could not be armed is taken back and is not a job: no made-up start, and its end is not heard", { timeout: 60_000 }, async t => {
  const w = await world(t);
  const heard: string[] = [];
  t.after(w.works().onJobEnded(ended => heard.push(ended.node_id)));
  // A deadline that is already over: the SDK refuses the wait before it is armed.
  await assert.rejects(w.follow("k9", "job-9", 0), { code: "WAIT_CONDITION_INVALID" });
  const step = await w.step("job.k9");
  assert.deepEqual([step?.state, step?.job], ["cancelled", undefined], "taken back, and not shown as a job followed since some made-up time");
  t.after(w.works().onJobEnded(ended => heard.push(ended.node_id)));
  await pause(300);
  assert.deepEqual([heard, w.job.looks], [[], 0], "nothing was asked, and no job's end is heard");
});
