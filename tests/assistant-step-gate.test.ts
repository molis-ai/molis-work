import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPrologueNodeAdapter, AgentHost, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantBackgroundTasks, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantReviewDisplay } from "../apps/local-host/dist/assistant/assistant-present.js";
import { assistantReviewHtml } from "@molis-ai/molis-work-app-workbench";
import { renderTaskDecision } from "../apps/workbench/dist/work-line-parts.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { answeringTitles } from "./fixtures/background-calls.js";
import { reply } from "./fixtures/fixture-replies.js";
import { pageText } from "./fixtures/page-text.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

// specs/proactive-assistant PWA-156 (user decision 2026-11-15): 「每步先问我」. The work's conversation keeps the switch, and its round asks
// before the next step, on its card and on its task: a yes goes on, a no ends the round with that step untouched.

async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

type Call = { name: string; input: Record<string, unknown> };

/** The Assistant with a model that answers from `script`, one entry per request. */
async function rig(t: TestContext, script: Array<(said: string) => Call | string>) {
  const home = await mkdtemp(join(tmpdir(), "assistant-step-gate-")), local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const requests: string[] = [];
  const endpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const said = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    requests.push(said);
    const answer = (script.shift() ?? (() => assert.fail("the model was asked more often than the script answers")))(said);
    return typeof answer === "string" ? reply(undefined, answer) : reply(answer);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.step-gate", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "user");
  t.after(async () => { service.close(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  const work = store.create({ actor_id: "user", title: "整理周报", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const state = (wanted: string) => until(async () => { const view = await service.read(work.work_id); return view.work.state === wanted ? view : undefined; }, wanted);
  const steps = async () => Object.fromEntries((await adapter.conversationBoard!.read({ session_id: store.get("user", work.work_id).session_id!, runtime_id: "prologue" })).tasks.map(task => [task.id, task.state]));
  let sent = 0;
  return { service, store, adapter, reviews: queue, work, requests, state, steps, say: (text: string) => service.send({ work_id: work.work_id, text, request_id: `req-step-gate-${++sent}` }, {}) };
}

/** The board as the model last read it: a report names it and its version. */
const report = (node: string, state: string) => (said: string): Call => ({ name: "board-report", input: { board: /Conversation board: ([\w-]+)/u.exec(said)![1]!,
  version: Number([...said.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? 0), node, state, note: "核对过" } });
const plan = (): Call => ({ name: "board-plan", input: { nodes: [{ id: "collect", title: "收集数据" }, { id: "write", title: "写成周报", dependsOn: ["collect"] }] } });

test("PWA-156 每步先问我: turned on before the first round, the work asks before its next step on its card and its task, and a yes goes on in the same round", { timeout: 60_000 }, async t => {
  const f = await rig(t, [plan, report("collect", "running"), report("collect", "succeeded"), report("write", "running"), report("write", "succeeded"), () => "周报写好了。"]);
  assert.equal((await f.service.read(f.work.work_id)).ask_each_step, false);
  await f.service.dispatcher.setAskEachStep(f.work.work_id, true);
  assert.equal((await f.service.read(f.work.work_id)).ask_each_step, true, "kept for the conversation it does not have yet");
  await f.say("写这周的周报");
  const asking = await f.state("waiting-review");
  assert.equal(asking.ask_each_step, true, "read back from the conversation");
  assert.equal(f.store.get("user", f.work.work_id).ask_each_step, undefined, "and no second copy is kept");
  assert.deepEqual(await f.steps(), { collect: "done", write: "queued" }, "nothing started while it asks");
  assert.deepEqual(asking.reviews.map(review => [review.kind, review.summary, review.fields.map(field => field.value)]), [["step-continuation", "写成周报", ["收集数据"]]]);
  const [review] = asking.reviews, card = assistantReviewHtml(review!, pageText("zh"), assistantReviewDisplay(review!));
  assert.match(card, /写成周报[\s\S]*data-assistant-decision="approve"[^>]*>[\s\S]*继续执行[\s\S]*data-assistant-decision="reject"[^>]*>[\s\S]*暂不执行/u);
  const [row] = assistantBackgroundTasks([{ work: f.store.get("user", f.work.work_id), state: asking.work.state, reviews: asking.reviews }]);
  assert.equal(row!.waiting, true);
  const [decision] = row!.decisions;
  assert.equal(decision!.ask, "下一步：写成周报");
  assert.deepEqual(decision!.answers.map(answer => [answer.role, answer.summary]), [["approve", "继续执行「整理周报」"], ["reject", "暂不执行「整理周报」"]]);
  assert.match(renderTaskDecision({ task: row!.title, id: decision!.id, ask: decision!.ask, changes: decision!.changes, answers: ["approve", "reject"], lead: true, revising: false, busy: false }), /下一步：写成周报/u);
  await f.service.outcomes.decide(f.work.work_id, { review_id: review!.review_id, version: review!.version, decision: "approve" });
  const done = await f.state("completed");
  assert.equal(done.rounds.length, 1);
  assert.deepEqual(await f.steps(), { collect: "done", write: "done" });
  assert.equal(done.reviews.length, 0);
});

test("PWA-156 每步先问我: a no ends the round with the step untouched, and the person's next word starts it without another question", { timeout: 60_000 }, async t => {
  const f = await rig(t, [plan, report("collect", "running"), report("collect", "succeeded"), report("write", "running"),
    // Held: reporting where the work stands is not starting a step.
    report("write", "blocked"), () => "先停在这里。",
    report("write", "ready"), report("write", "running"), report("write", "succeeded"), () => "写好了。"]);
  await f.service.dispatcher.setAskEachStep(f.work.work_id, true);
  await f.say("写这周的周报");
  const [review] = (await f.state("waiting-review")).reviews;
  await f.service.outcomes.decide(f.work.work_id, { review_id: review!.review_id, version: review!.version, decision: "reject" });
  await f.state("completed");
  assert.match(f.requests[4]!, /did not let the next step start/u);
  assert.equal((await f.steps()).collect, "done");
  assert.notEqual((await f.steps()).write, "running");
  await f.say("现在写吧");
  const done = await f.state("completed");
  assert.equal(done.rounds.length, 2);
  assert.deepEqual(await f.steps(), { collect: "done", write: "done" });
});

test("PWA-156 每步先问我: switched off while it asks, the question is taken back and the round goes on, with no answer written down as the person's", { timeout: 60_000 }, async t => {
  const f = await rig(t, [plan, report("collect", "running"), report("collect", "succeeded"), report("write", "running"), report("write", "succeeded"), () => "周报写好了。"]);
  await f.service.dispatcher.setAskEachStep(f.work.work_id, true);
  await f.say("写这周的周报");
  await f.state("waiting-review");
  const asked = f.reviews.list(personalPartition.project_id, "pending").find(review => review.kind === "step-continuation")!;
  await f.service.dispatcher.setAskEachStep(f.work.work_id, false);
  const done = await f.state("completed");
  assert.deepEqual([done.rounds.length, done.reviews.length, done.ask_each_step], [1, 0, false]);
  assert.equal(f.reviews.receipt(asked.review_id)?.status, "cancelled");
  assert.deepEqual(await f.steps(), { collect: "done", write: "done" });
});

test("PWA-156 每步先问我: a stop takes the question back, switched off nothing is asked, and a work a plugin carries has no such switch", { timeout: 60_000 }, async t => {
  const f = await rig(t, [plan, report("collect", "running"), report("collect", "succeeded"), report("write", "running"),
    report("write", "running"), report("write", "succeeded"), () => "写好了。"]);
  await f.service.dispatcher.setAskEachStep(f.work.work_id, true);
  const { run_id } = await f.say("写这周的周报");
  await f.state("waiting-review");
  await f.service.control(f.work.work_id, { kind: "stop", reply_run_id: run_id! });
  assert.equal((await f.state("stopped")).reviews.length, 0);
  await f.service.dispatcher.setAskEachStep(f.work.work_id, false);
  assert.equal((await f.service.read(f.work.work_id)).ask_each_step, false);
  await f.say("接着写");
  await f.state("completed");
  const plugin = f.store.create({ actor_id: "user", title: "Coding 会话", scope: personalPartition.project_id, project_ref: personalPartition, origin: null, executor: { kind: "plugin", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", title: "Coding", session_id: "s" } });
  await assert.rejects(f.service.dispatcher.setAskEachStep(plugin.work_id, true), { code: "assistant.invalid", text_key: "workbench.assistant.error.plugin-steps" });
  await assert.rejects(f.service.dispatcher.setAskEachStep(f.work.work_id, "yes"), { code: "assistant.invalid", text_key: "common.error.invalid" });
});

test("PWA-156 每步先问我: 「后面不用问了」 on the card goes on and asks no more in this conversation, and the switch can be turned on again", { timeout: 60_000 }, async t => {
  const three = (): Call => ({ name: "board-plan", input: { nodes: [{ id: "collect", title: "收集数据" }, { id: "write", title: "写成周报", dependsOn: ["collect"] }, { id: "check", title: "核对数字", dependsOn: ["write"] }] } });
  const step = (id: string) => [report(id, "running"), report(id, "succeeded")];
  const f = await rig(t, [three, ...step("collect"), ...step("write"), ...step("check"), () => "周报写好了。"]);
  await f.service.dispatcher.setAskEachStep(f.work.work_id, true);
  await f.say("写这周的周报");
  const [review] = (await f.state("waiting-review")).reviews;
  assert.deepEqual(review!.decisions.keep, ["conversation"]);
  assert.match(assistantReviewHtml(review!, pageText("zh"), assistantReviewDisplay(review!)), /继续执行[\s\S]*暂不执行[\s\S]*data-assistant-decision="approve" data-assistant-remember="conversation"[^>]*>[\s\S]*后面不用问了/u);
  // Nothing else a card can keep is offered here, and a no keeps nothing.
  await assert.rejects(f.service.outcomes.decide(f.work.work_id, { review_id: review!.review_id, version: review!.version, decision: "approve", remember: "permanent" }), { text_key: "workbench.agent-review.error.remember-unsupported" });
  await assert.rejects(f.service.outcomes.decide(f.work.work_id, { review_id: review!.review_id, version: review!.version, decision: "reject", remember: "conversation" }), { text_key: "workbench.agent-review.error.remember-unsupported" });
  const now = await f.service.outcomes.decide(f.work.work_id, { review_id: review!.review_id, version: review!.version, decision: "approve", remember: "conversation" });
  assert.equal(now.ask_each_step, false, "off as the answer comes back");
  const done = await f.state("completed");
  assert.deepEqual([done.rounds.length, done.reviews.length], [1, 0]);
  assert.deepEqual(await f.steps(), { collect: "done", write: "done", check: "done" }, "the step after the next was not asked about");
  await f.service.dispatcher.setAskEachStep(f.work.work_id, true);
  assert.equal((await f.service.read(f.work.work_id)).ask_each_step, true);
});
