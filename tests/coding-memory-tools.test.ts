import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { subagentExecution } from "@molis-ai/molis-work-service-agent-host";
import { roundLookups } from "../horizontal/agent-host/dist/rounds/going-on.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";

/**
 * 115-2A · 2A-2 (decision 118): a plugin's AI looks up what the person's memory keeps and asks to keep something, under the person's own switches
 * for AI work. What it asks for waits for the person; its subagents only look up.
 */
const MEMORY_TOOLS = ["remember", "list-memories", "forget-memory", "erase-from-memory", "suggest-memory"];
const offered = (request: CodingProviderRequest) => MEMORY_TOOLS.filter(name => request.tools?.some(tool => tool.name === name));
const said = (request: CodingProviderRequest) => JSON.stringify(request.messages.at(-1));

interface Extracted { sources: { id: string; text: string }[]; existing?: { id: string; text: string }[]; destinations: { replacement?: string; slots: Record<string, string> }[] }
/** What a round's words are to be learned from, when that is what the request asks. */
const extracted = (request: CodingProviderRequest): Extracted | undefined => {
  const { content } = request.messages.at(-1)!, data = extractFencedMaterials(typeof content === "string" ? content : content.map(block => block.text ?? "").join("\n"))?.data as Partial<Extracted> | undefined;
  return data?.sources && data.destinations ? data as Extracted : undefined;
};
type Step = (request: CodingProviderRequest) => { name: string; input: unknown } | undefined;

/** Coding in one project, each round's model calls scripted in turn; `child` is what its subagent was sent, one per request: it looks up what is kept, then answers. */
async function coding(t: TestContext, learns?: (data: Extracted) => unknown) {
  let script: Step[] = [];
  const child: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, request => {
    const told = learns && extracted(request);
    if (told) return cogniaScriptedResponse(undefined, JSON.stringify(learns(told)));
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    // The parent hands the work out; only its subagent has the words without the tool that sent them.
    if (JSON.stringify(request.messages).includes("SUBAGENT_LOOKS") && !request.tools.some(tool => tool.name === "delegate-work")) return cogniaScriptedResponse(child.push(request) === 1 ? { name: "list-memories", input: { card_id: "unfiled" } } : undefined, "看过了。");
    return cogniaScriptedResponse(script.shift()?.(request), "好的。");
  }, { memoryExtractAside: !learns });
  const projectId = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...MEMORY_PERMISSIONS] };
  const memory = bindActionClient(f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId })), () => person);
  const round = async (intent: string, steps: Step[], task = "看看记着什么") => {
    script = steps;
    const session = await f.call<{ session: { session_id: string } }>(projectId, sessions, {});
    const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `${sessions}/${session.body.session.session_id}/runs`,
      { task, intent, workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...(learns ? { original_input: { input_id: randomUUID(), text: task } } : {}) });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const run = await f.ended(started.body.run.ref);
    assert.equal(run.phase, "completed", run.stop_reason);
  };
  return { memory, round, child, projectId };
}

test("115-2A: a Coding round looks up what is kept and asks to keep something, which waits for the person", { timeout: 180_000 }, async t => {
  const KEPT = "回答先给结论", ASKED = "提交说明用中文写", { memory, round, projectId } = await coding(t);
  assert.equal((await memory.invoke(memoryActions.write, { spaces: ["*"], text: KEPT, said: KEPT })).outcome, "written");
  let tools: string[] = [], listed = "", asked = "", guide = "";
  await round("discuss", [request => { tools = offered(request); guide = request.tools!.find(tool => tool.name === "remember")!.description ?? ""; return { name: "list-memories", input: { card_id: "unfiled" } }; },
    request => { listed = said(request); return { name: "remember", input: { text: ASKED, said: ASKED } }; },
    request => { asked = said(request); return undefined; }]);
  assert.deepEqual(tools, ["remember", "list-memories"], "it neither switches off nor erases what is kept");
  assert.match(guide, /plugin can only propose a memory for the person to accept/);
  assert.match(guide, /Do not claim a pending suggestion has taken effect/);
  assert.ok(MEMORY_TOOLS.slice(2).every(name => !guide.includes(name)), "and is told of no tool it does not have");
  assert.match(listed, new RegExp(KEPT, "u"));
  assert.match(asked, /takes effect only after they accept it/);
  const kept = async () => (await memory.invoke(memoryActions.list, {})).items.map(item => item.text);
  assert.deepEqual(await kept(), [KEPT], "nothing was kept by the round");
  const { candidates } = await memory.invoke(memoryActions.candidates, {});
  assert.deepEqual(candidates.map(item => [item.text, item.spaces]), [[ASKED, [projectId]]], "the person is asked");
  await memory.invoke(memoryActions.accept, { candidate_id: candidates[0]!.candidate_id });
  assert.deepEqual((await kept()).sort(), [KEPT, ASKED].sort());
  assert.deepEqual((await memory.invoke(memoryActions.candidates, {})).candidates, [], "the accepted suggestion no longer awaits review");

  // The person's switch for AI work holds for the tools as for what a round is given.
  for (const scope of ["personal", "project"] as const) await memory.invoke(memoryActions.saveReader, { scope, reader: "plugins", allowed: false });
  let refused = "";
  await round("discuss", [() => ({ name: "list-memories", input: { card_id: "unfiled" } }), request => { refused = said(request); return undefined; }]);
  assert.ok(refused && !refused.includes(KEPT) && !refused.includes(ASKED), refused);
});

test("115-2A: a subagent of a Coding round looks up what is kept and keeps nothing", { timeout: 180_000 }, async t => {
  const KEPT = "回答先给结论", { memory, round, child } = await coding(t);
  await memory.invoke(memoryActions.write, { spaces: ["*"], text: KEPT, said: KEPT });
  let answer = "";
  await round("execute", [() => ({ name: "delegate-work", input: { subagent: { instruction: "SUBAGENT_LOOKS: 看看记着什么", idempotencyKey: "looks" } } }), request => { answer = said(request); return undefined; }]);
  assert.ok(child[0], answer);
  assert.deepEqual(offered(child[0]), ["list-memories"]);
  assert.ok(child[1] && said(child[1]).includes(KEPT), "its look-up brings what is kept");
});

test("115-2A: a helper of the Assistant looks up with the Assistant's own look-up and is given nothing else of its memory tools; that round gone, or none there to answer for what it is shown, the look-up refuses", async () => {
  const execution = (memory: object | undefined, lookups?: ReturnType<typeof roundLookups>) => subagentExecution({
    manifest: { roles: [{ role_id: "assistant", execution: "operate", host_tools: ["dispatch-subagent"] }] },
    actions: async () => ({ discover: async () => [], invoke: async () => assert.fail("not through its actions"), ...(memory ? { memory } : {}) }),
  } as never, "prologue", { role_id: "assistant", execution: "operate", host_tools: ["dispatch-subagent"] } as never, { actor_id: "person", project_id: "p1" }, undefined, undefined, lookups);
  const given = async (memory: object | undefined, lookups?: ReturnType<typeof roundLookups>) => (await execution(memory, lookups).subagentGateway!({ role_id: "helper", execution: "operate", host_tools: [] } as never, { session_id: "child", runtime_id: "prologue" })).client.memory!;
  const kept = { items: [{ memory_id: "m1", used_in: "everywhere", text: "回答先给结论" }] }, call = { signal: new AbortController().signal, operation_id: "op" };
  const tools = { list: async () => kept, remember: async () => assert.fail("a helper keeps nothing"), forget: async () => assert.fail("nor forgets") }, lookups = roundLookups(() => {});
  const own = await given(tools, lookups);
  assert.deepEqual(Object.keys(own), ["list", "shown"]);
  assert.deepEqual(await own.list(call), kept);
  // The Assistant's helper that goes on by itself: the look-up of a round just starting there is not its, and nobody would ask whether what it was shown still stands.
  for (const gone of [await given(undefined, lookups), await given(tools)]) await assert.rejects(gone.list(call), { code: "memory.unavailable" });
});

test("what a Coding AI only suggested of the person's words is settled once a memory says it, also one put right by them; what the memory leaves out, and what it suggested of its own, goes on waiting", { timeout: 180_000 }, async t => {
  // Each round: what the person said, what the AI handed over of it, what is learned from it, and the memory that puts right.
  const ROUNDS: { said: string; handed: string; learned?: string; replaces?: string; waits?: true }[] = [
    { said: "看看记着什么", handed: "清掉 dist 再编一次能解决找不到模块", waits: true },
    { said: "以后这个项目装依赖统一用 pnpm", handed: "这个项目装依赖统一用 pnpm", learned: "这个项目装依赖统一用 pnpm。" },
    { said: "提交说明用中文写，以后都这样", handed: "提交说明用中文写。", learned: "提交说明都用中文写。" },
    { said: "以后接口统一返回 JSON，日志里不写手机号", handed: "日志里不写手机号", learned: "接口统一返回 JSON。", waits: true },
    { said: "看看有什么要注意的", handed: "提交前跑测试", waits: true },
    { said: "只改文档时，提交前不用跑测试", handed: "只改文档时不跑测试", learned: "只改文档时，提交前不用跑测试。", waits: true },
    { said: "以后截图都用浅色，发布说明要写日期", handed: "以后截图都用浅色，发布说明要写日期", learned: "截图都用浅色。", waits: true },
    { said: "这个项目装依赖改成用 yarn", handed: "装依赖改成用 yarn", learned: "这个项目装依赖改成用 yarn，不再用 pnpm。", replaces: "这个项目装依赖统一用 pnpm。" },
  ];
  const { memory, round } = await coding(t, ({ sources: [said], destinations, existing }) => {
    const one = ROUNDS.find(item => item.said === said!.text), old = one?.replaces && existing?.find(item => item.text === one.replaces)?.id;
    return { drafts: one?.learned ? [{ slot_id: destinations.find(item => old ? item.replacement === old : !item.replacement)!.slots.convention, text: one.learned, suggested_basis: "explicit", evidence: [{ source_id: said!.id, quote: said!.text }] }] : [] };
  });
  const kept = async () => (await memory.invoke(memoryActions.list, {})).items.map(item => item.text).sort(), asks = async () => (await memory.invoke(memoryActions.candidates, {})).candidates.map(item => item.text).sort();
  const stands: string[] = [], waits: string[] = [];
  for (const one of ROUNDS) {
    await round("discuss", [() => ({ name: "remember", input: { text: one.handed, said: one.said } })], one.said);
    if (one.replaces) stands.splice(stands.indexOf(one.replaces), 1);
    if (one.learned) stands.push(one.learned);
    if (one.waits) waits.push(one.handed);
    await untilSetup(async () => JSON.stringify([await kept(), await asks()]) === JSON.stringify([[...stands].sort(), [...waits].sort()]) || undefined, `after 「${one.said}」`, 15_000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify([await kept(), await asks()])}`); });
  }
});
