// What a plugin's AI may change without asking, and how the person takes it back (S-agent-undo). The real Host, HTTP routes, permissions and SDK; only the model is scripted.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewRequest, AgentRunRef, AgentRunView, AgentStepUndo } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { actionKey } from "../apps/local-host/dist/change-undos.js";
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

  // Another conversation, and another round, name nothing of this one.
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

  // What a deletion was can never run so: it has no undo to offer, and the tool for changes without asking refuses it.
  const gone = await here.start({ name: "change-reversible", input: { capability_id: "todo.items.delete", provider_id: TODO, input: { id: "none" } } });
  await h.ended(gone);
  assert.equal(h.answers.some(text => text.includes("change-capability")), true);
});
