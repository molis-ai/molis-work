// What a plugin's AI may change without asking, and how the person takes it back (S-agent-undo). The real Host, HTTP routes, permissions and SDK; only the model is scripted.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewRequest, AgentRunRef, AgentRunView, AgentStepUndo } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { actionKey, directEligible } from "../horizontal/assistant/dist/change-undos.js";
import { RoundChanges, takeBack, undoneFor, undoReader } from "../apps/local-host/dist/plugin-changes.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

const CODING = builtinPluginUuid("coding"), TODO = builtinPluginUuid("todo"), base = `/api/plugins/${CODING}`;
const CREATE: ExactActionReference = { capability_id: "todo.items.create", provider_id: TODO }, LIST: ExactActionReference = { capability_id: "todo.items.list", provider_id: TODO };
type Step = { name: string; input: unknown };
const find: Step = { name: "find-capabilities", input: { provider_id: TODO } }, make = (title: string): Step => ({ name: "change-reversible", input: { ...CREATE, input: { title } } });

async function rounds(t: TestContext) {
  const script: Step[] = [], answers: string[] = [], asked: string[] = [];
  const f = await codingProductHost(t, request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    answers.push(JSON.stringify(request.messages.at(-1)?.content ?? "")); asked.push(JSON.stringify(request.messages));
    return cogniaScriptedResponse(script.shift(), "好的。");
  }, { plugins: [CODING, TODO], memoryExtractAside: true });
  const project_id = f.project.project_id, client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project_id }));
  const person: ActionCallContext = { actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "todo:write"] };
  const session = async () => {
    const { session: { session_id } } = (await f.call<{ session: { session_id: string } }>(project_id, base + "/sessions", {})).body, url = `${base}/sessions/${session_id}`;
    const start = async (...steps: Step[]) => {
      script.splice(0, script.length, ...steps); answers.length = 0; asked.length = 0;
      const started = await f.call<{ run: { ref: AgentRunRef } }>(project_id, url + "/runs", { task: "记一条待办", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      return started.body.run.ref;
    };
    const read = async () => (await f.call<{ runs: AgentRunView[] }>(project_id, url)).body.runs;
    const undos = async (run: AgentRunRef) => (await read()).find(one => one.ref.run_id === run.run_id)!.activity.flatMap(step => (step.undos ?? []).map(undo => ({ step: step.name, ...undo })));
    return { start, undos };
  };
  const takeBack = (run: AgentRunRef, undo_id: string) => f.onPage<{ undo?: AgentStepUndo; output?: { undo: AgentStepUndo }; code?: string }>(project_id, "/api/host/plugin-page-actions",
    { reference: { capability_id: agentConversationActions.undo.capability_id }, input: { session: { runtime_id: "prologue", session_id: run.session_id }, run, undo_id } });
  return { f, project_id, answers, asked, session, takeBack, client, person,
    pending: async () => (await f.call<{ reviews: Array<{ request: AgentReviewRequest }> }>(project_id, "/api/agent/reviews?status=pending")).body.reviews,
    ended: async (ref: AgentRunRef) => { const run = await f.ended(ref); assert.equal(run.phase, "completed", run.stop_reason); return run; },
    titles: async () => (await client.invoke(person, { capability_id: LIST.capability_id }, { view: "all" }) as { items: Array<{ title: string }> }).items.map(item => item.title) };
}

test("S-agent-undo a plugin's AI makes a change that can be taken back without asking; the person takes it back at its step, once, and the next round is told", { timeout: 120_000 }, async t => {
  const h = await rounds(t), here = await h.session(), run = await here.start(find, make("补上退款金额校验"));
  await h.ended(run);
  assert.match(h.answers[1]!, /change-reversible/u, "the directory says which ones need no asking");
  assert.deepEqual([await h.titles(), (await h.pending()).length], [["补上退款金额校验"], 0]);
  const [undo, ...more] = await here.undos(run);
  assert.deepEqual([undo?.step, undo?.title, undo?.what, undo?.state, more], ["change-reversible", "待办 · 新建待办", "补上退款金额校验", "available", []]);

  // Another conversation, and another round of this one, name nothing of this round's.
  const later = await here.start();
  await h.ended(later);
  const refused = await h.takeBack(later, undo!.undo_id);
  assert.deepEqual([refused.status, refused.body.code], [400, "assistant.invalid"]);
  const elsewhere = await h.session(), other = await elsewhere.start(make("别的会话"));
  await h.ended(other);
  assert.notEqual((await h.takeBack(other, undo!.undo_id)).status, 200);
  assert.deepEqual((await h.titles()).sort(), ["别的会话", "补上退款金额校验"].sort());

  const pressed = await Promise.all([h.takeBack(run, undo!.undo_id), h.takeBack(run, undo!.undo_id)]);
  assert.ok(pressed.some(({ status }) => status === 200), JSON.stringify(pressed));
  assert.deepEqual([await h.titles(), (await here.undos(run)).map(({ state }) => state)], [["别的会话"], ["undone"]]);
  assert.notEqual((await h.takeBack(run, undo!.undo_id)).status, 200, "it is taken back once");

  const next = await here.start();
  await h.ended(next);
  assert.match(h.asked[0]!, /Changes undone by the person/u);
  const last = await here.start();
  await h.ended(last);
  assert.equal((h.asked[0]!.match(/Changes undone by the person/gu) ?? []).length, 1, "it is told once");
});

test("S-agent-undo what the person wants to be asked each time is asked of every AI, and what cannot be undone always is", { timeout: 120_000 }, async t => {
  const h = await rounds(t), { policies } = h.f.host.assistantStore!(), key = actionKey(CREATE);
  policies.change("web-user", key, { expected: policies.read("web-user").forAction(key).expected, confirm_always: true }, () => {});
  const here = await h.session(), run = await here.start(find, make("先问我"));
  await h.ended(run);
  assert.deepEqual([await h.titles(), (await h.pending()).length], [[], 0], "it is not made without asking");
  assert.match(h.answers[2]!, /change-capability/u, "the round is told to ask");

  // One the person was asked for and said yes to can be taken back as well.
  const asked = here.start({ name: "change-capability", input: { ...CREATE, input: { title: "问过了" } } }), next = await asked;
  const card = await (async () => { for (const end = Date.now() + 15_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) { const [found] = await h.pending(); if (found) return found.request; } return assert.fail("no card"); })();
  assert.deepEqual(await h.titles(), []);
  await h.f.call(h.project_id, "/api/agent/reviews/decide", { review_id: card.review_id, version: card.reference.version, decision: "approve" });
  await h.ended(next);
  const [undo] = await here.undos(next);
  assert.deepEqual([await h.titles(), undo?.state], [["问过了"], "available"]);
  assert.equal((await h.takeBack(next, undo!.undo_id)).status, 200);
  assert.deepEqual(await h.titles(), []);

  // A deletion its plugin gives back goes the same way: without asking, and taken back at its step.
  const { items: [item] } = await h.client.invoke(h.person, { capability_id: CREATE.capability_id }, { title: "删了再还" }).then(() => h.client.invoke(h.person, { capability_id: LIST.capability_id }, { view: "all" })) as { items: Array<{ id: string }> };
  const gone = await here.start({ name: "change-reversible", input: { capability_id: "todo.items.delete", provider_id: TODO, input: { id: item!.id } } });
  await h.ended(gone);
  assert.deepEqual([await h.titles(), (await h.pending()).length], [[], 0]);
  const [back] = await here.undos(gone);
  assert.equal((await h.takeBack(gone, back!.undo_id)).status, 200);
  assert.deepEqual(await h.titles(), ["删了再还"]);
});

test("S-agent-undo what runs a program, sends out or deletes asks the person whatever undo it declares", () => {
  const view = (effect: string): ActionView => ({ capability_id: "sample.run", provider: { provider_id: "sample" }, operation: "command", availability: { available: true }, action: { effect, undo: { capability_id: "sample.undo", input: {} } } }) as unknown as ActionView;
  const undo = { ...view("local_write"), capability_id: "sample.undo" } as ActionView;
  assert.deepEqual(["local_write", "exec", "external_send", "destructive"].map(effect => directEligible(view(effect), [undo], () => true)), [true, false, false, false]);
  // The undo runs on a press alone, so it is held to the same: such a change is asked for.
  assert.deepEqual(["local_write", "exec", "external_send", "destructive"].map(effect => directEligible(view("local_write"), [{ ...view(effect), capability_id: "sample.undo" } as ActionView], () => true)), [true, false, false, false]);
});

test("what a sub-task changed is shown at the step that started it, taken back in the conversation above, which is told once, and a followed round sends only the steps that changed", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-undo-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const make = { capability_id: "sample.make", provider: { provider_id: "sample", title: "Sample" }, operation: "command", availability: { available: true },
    action: { title: "Make", effect: "local_write", subject_kinds: ["note"], result_subject: { id: "id" }, undo: { capability_id: "sample.unmake", input: { id: "id" } } } } as unknown as ActionView;
  // Its undo, first as one that sends something out: a change the person approved gets no undo that a press alone would then run.
  const offered = (effect: string) => { const changes = new RoundChanges(home, "p", "child", () => true); changes.all([make, { ...make, capability_id: "sample.unmake", action: { effect } } as unknown as ActionView]); return changes; };
  offered("external_send").made(make, {}, { id: "n0", title: "Sent already" }, { run_id: "c1", call_id: "x" });
  offered("local_write").made(make, {}, { id: "n1", title: "Buy paper" }, { run_id: "c1", call_id: "x" });
  const step = (call_id: string, more: object = {}) => ({ call_id, name: "find-capabilities", target: "", state: "completed", summary: "", at: null, ...more }), activity = [step("a"), step("b", { name: "subagent", child_run: { session_id: "child", run_id: "c1" } }), step("c", { name: "subagent", child_run: { session_id: "child", run_id: "c2" } })];
  const run = { ref: { session_id: "above", run_id: "r1" }, activity } as unknown as AgentRunView, read = undoReader(home), first = read(run), again = read({ ...run });
  assert.deepEqual(first.activity.map(one => one.undos?.map(({ what, state }) => [what, state])), [undefined, [["Buy paper", "available"]], undefined]);
  assert.ok(first.activity.every((one, at) => one === again.activity[at]) && first.activity[0] === activity[0], "a step that did not change is the same step");

  const { undo_id } = first.activity[1]!.undos![0]!, sent: unknown[] = [], person = async (action: ExactActionReference) => async (input: unknown) => { sent.push([action.capability_id, input]); };
  await assert.rejects(takeBack(home, "p", { ...run, activity: [activity[0]!] } as AgentRunView, undo_id, person, () => {}), { code: "assistant.invalid", text_key: "workbench.assistant.error.no-undo" }, "a round that does not show it");
  assert.equal((await takeBack(home, "p", run, undo_id, person, () => {})).state, "undone");
  assert.deepEqual([sent, read(run).activity[1]!.undos!.map(({ state }) => state)], [[["sample.unmake", { id: "n1" }]], ["undone"]]);
  const told = undoneFor(home, ["above"]);
  assert.match(told!.text, /sample\.make.*Buy paper/u);
  told!.told();
  assert.deepEqual([undoneFor(home, ["above"]), undoneFor(home, ["child"])?.text], [undefined, told!.text], "each of the two is told once");
});
