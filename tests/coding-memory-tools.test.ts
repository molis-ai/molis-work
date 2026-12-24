import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { subagentExecution } from "@molis-ai/molis-work-service-agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

/**
 * 115-2A · 2A-2 (decision 118): a plugin's AI looks up what the person's memory keeps and asks to keep something, under the person's own switches
 * for AI work. What it asks for waits for the person; its subagents only look up.
 */
const MEMORY_TOOLS = ["remember", "list-memories", "forget-memory", "erase-from-memory", "suggest-memory"];
const offered = (request: CodingProviderRequest) => MEMORY_TOOLS.filter(name => request.tools?.some(tool => tool.name === name));
const said = (request: CodingProviderRequest) => JSON.stringify(request.messages.at(-1));

type Step = (request: CodingProviderRequest) => { name: string; input: unknown } | undefined;

/** Coding in one project, each round's model calls scripted in turn; `child` is what its subagent was sent, one per request: it looks up what is kept, then answers. */
async function coding(t: TestContext) {
  let script: Step[] = [];
  const child: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    // The parent hands the work out; only its subagent has the words without the tool that sent them.
    if (JSON.stringify(request.messages).includes("SUBAGENT_LOOKS") && !request.tools.some(tool => tool.name === "delegate-work")) return cogniaScriptedResponse(child.push(request) === 1 ? { name: "list-memories", input: {} } : undefined, "看过了。");
    return cogniaScriptedResponse(script.shift()?.(request), "好的。");
  }, { memoryExtractAside: true });
  const projectId = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...MEMORY_PERMISSIONS] };
  const memory = bindActionClient(f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId })), () => person);
  const round = async (intent: string, steps: Step[]) => {
    script = steps;
    const session = await f.call<{ session: { session_id: string } }>(projectId, sessions, {});
    const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `${sessions}/${session.body.session.session_id}/runs`,
      { task: "看看记着什么", intent, workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const run = await f.ended(started.body.run.ref);
    assert.equal(run.phase, "completed", run.stop_reason);
  };
  return { memory, round, child };
}

test("115-2A: a Coding round looks up what is kept and asks to keep something, which waits for the person", { timeout: 180_000 }, async t => {
  const KEPT = "回答先给结论", ASKED = "提交说明用中文写", { memory, round } = await coding(t);
  assert.equal((await memory.invoke(memoryActions.write, { scope: "personal", text: KEPT, said: KEPT })).outcome, "written");
  let tools: string[] = [], listed = "", asked = "", guide = "";
  await round("discuss", [request => { tools = offered(request); guide = request.tools!.find(tool => tool.name === "remember")!.description ?? ""; return { name: "list-memories", input: {} }; },
    request => { listed = said(request); return { name: "remember", input: { text: ASKED, scope: "project", said: ASKED } }; },
    request => { asked = said(request); return undefined; }]);
  assert.deepEqual(tools, ["remember", "list-memories"], "it neither switches off nor erases what is kept");
  assert.match(guide, /leaves a suggestion that waits for the person/);
  assert.ok(MEMORY_TOOLS.slice(2).every(name => !guide.includes(name)), "and is told of no tool it does not have");
  assert.match(listed, new RegExp(KEPT, "u"));
  assert.match(asked, /takes effect only after they accept it/);
  const kept = async () => (await memory.invoke(memoryActions.list, { scope: "all" })).items.map(item => item.text);
  assert.deepEqual(await kept(), [KEPT], "nothing was kept by the round");
  const { candidates } = await memory.invoke(memoryActions.candidates, { scope: "all" });
  assert.deepEqual(candidates.map(item => [item.text, item.scope]), [[ASKED, "project"]], "the person is asked");
  await memory.invoke(memoryActions.accept, { candidate_id: candidates[0]!.candidate_id });
  assert.deepEqual((await kept()).sort(), [KEPT, ASKED].sort());

  // The person's switch for AI work holds for the tools as for what a round is given.
  for (const scope of ["personal", "project"] as const) {
    const { prefs } = await memory.invoke(memoryActions.prefs, { scope });
    await memory.invoke(memoryActions.savePrefs, { scope, prefs: { consumers: { ...prefs.consumers, agent: false } } });
  }
  let refused = "";
  await round("discuss", [() => ({ name: "list-memories", input: {} }), request => { refused = said(request); return undefined; }]);
  assert.ok(refused && !refused.includes(KEPT) && !refused.includes(ASKED), refused);
});

test("115-2A: a subagent of a Coding round looks up what is kept and keeps nothing", { timeout: 180_000 }, async t => {
  const KEPT = "回答先给结论", { memory, round, child } = await coding(t);
  await memory.invoke(memoryActions.write, { scope: "personal", text: KEPT, said: KEPT });
  let answer = "";
  await round("collaborate", [request => ({ name: "delegate-work", input: { subagent: { instruction: "SUBAGENT_LOOKS: 看看记着什么", idempotencyKey: "looks",
    character: /molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u.exec(JSON.stringify(request.system))![0] } } }), request => { answer = said(request); return undefined; }]);
  assert.ok(child[0], answer);
  assert.deepEqual(offered(child[0]), ["list-memories"]);
  assert.ok(child[1] && said(child[1]).includes(KEPT), "its look-up brings what is kept");
});

test("115-2A: a helper of the Assistant looks up with the Assistant's own look-up and is given nothing else of its memory tools; gone, the look-up refuses", async () => {
  const execution = (memory: object | undefined) => subagentExecution({
    manifest: { roles: [{ role_id: "assistant", execution: "operate" }], subagents: { parent_role_ids: ["assistant"], roles: [{ role_id: "helper", execution: "read-only" }] } },
    actions: async () => ({ discover: async () => [], invoke: async () => assert.fail("not through its actions"), ...(memory ? { memory } : {}) }),
  } as never, "prologue", { role_id: "assistant", execution: "operate", host_tools: [] } as never, { actor_id: "person", project_id: "p1" });
  const given = async (memory: object | undefined) => (await execution(memory).subagentGateway!({ role_id: "helper", execution: "read-only", host_tools: [] } as never, { session_id: "child", runtime_id: "prologue" })).client.memory!;
  const kept = [{ memory_id: "m1", scope: "personal", text: "回答先给结论" }], call = { signal: new AbortController().signal, operation_id: "op" };
  const own = await given({ list: async () => kept, remember: async () => assert.fail("a helper keeps nothing"), forget: async () => assert.fail("nor forgets") });
  assert.deepEqual(Object.keys(own), ["list"]);
  assert.deepEqual(await own.list(call), kept);
  await assert.rejects((await given(undefined)).list(call), { code: "memory.unavailable" });
});
