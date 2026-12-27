// 115-2A step 2A-2 (decision 118): a Coding round uses what the space has on without anyone ticking it, asks the person where it must, stays
// inside its Character's actions, and may suggest any of them. The real Host, HTTP routes, permissions and SDK; only the model is scripted.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capabilityStepName, type AgentReviewRequest, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { allowClientActions } from "./fixtures/mcp-client-grants.js";
import { mcpToolsHttp } from "./fixtures/mcp-tools-http.js";

const CODING = builtinPluginUuid("coding"), TODO = builtinPluginUuid("todo"), base = `/api/plugins/${CODING}`;
const CREATE: ExactActionReference = { capability_id: "todo.items.create", provider_id: TODO };
const LIST: ExactActionReference = { capability_id: "todo.items.list", provider_id: TODO };

type Step = { name: string; input: unknown };
type Card = { card_id: string; status: string; revision: number };
type SessionRead = { runs: Array<{ ref: AgentRunRef; cards: Card[] }> };

/** What came back to the model for the call it made just before this request. */
const lastResult = (request: CodingProviderRequest): string => JSON.stringify(request.messages.at(-1)?.content ?? "");
const wholeRequest = (request: CodingProviderRequest): string => JSON.stringify(request.messages);

async function gatewayRounds(t: TestContext) {
  const script: Step[] = [], answers: string[] = [];
  const f = await codingProductHost(t, request => {
    // Only a round's own requests carry tools; everything else (memory, titles) is answered in words.
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    answers.push(lastResult(request));
    return cogniaScriptedResponse(script.shift(), "好的。");
  }, { plugins: [CODING, TODO], memoryExtractAside: true });
  const projectId = f.project.project_id;
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "todo:write"] };
  const start = async (steps: Step[], extra: object = {}) => {
    script.splice(0, script.length, ...steps); answers.length = 0;
    const session = await f.call<{ session: { session_id: string } }>(projectId, base + "/sessions", {});
    const url = `${base}/sessions/${session.body.session.session_id}`, from = f.requests.length;
    const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, url + "/runs", { task: "把退款校验补上，再记一条待办", intent: "execute", workspace_id: f.workspaceId,
      provider_id: "fixture", model_id: "fixture-model", ...extra });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return { url, ref: started.body.run.ref, requests: () => f.requests.slice(from).filter(request => request.tools?.length) };
  };
  const pending = async () => (await f.call<{ reviews: Array<{ request: AgentReviewRequest }> }>(projectId, "/api/agent/reviews?status=pending")).body.reviews.map(row => row.request);
  return { f, projectId, answers, start, pending,
    ended: async (ref: AgentRunRef): Promise<AgentRunView> => { const run = await f.ended(ref); assert.equal(run.phase, "completed", run.stop_reason); return run; },
    titles: async () => (await client.invoke(person, { capability_id: LIST.capability_id }, { view: "all" }) as { items: Array<{ title: string }> }).items.map(item => item.title),
    decide: (review: AgentReviewRequest, decision: "approve" | "reject") => f.call(projectId, "/api/agent/reviews/decide", { review_id: review.review_id, version: review.reference.version, decision }),
    waitForReview: async () => {
      for (const until = Date.now() + 15_000; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 50))) {
        const [review] = await pending();
        if (review) return review;
      }
      return assert.fail("no review was asked for");
    } };
}

test("2A-2 a Coding round finds an action nobody ticked and uses it, with no turn limit of its own", { timeout: 120_000 }, async t => {
  const h = await gatewayRounds(t);
  const round = await h.start([
    { name: "find-capabilities", input: { provider_id: TODO } },
    { name: "change-capability", input: { ...CREATE, input: { title: "补上退款金额校验" } } },
    { name: "read-capability", input: { ...LIST, input: { view: "all" } } },
    { name: "find-capabilities", input: { provider_id: "system.connectors" } },
  ]);
  const review = await h.waitForReview();
  assert.deepEqual(await h.titles(), [], "a change waits for the person's approval");
  assert.equal((await h.decide(review, "approve")).status, 200);
  const run = await h.ended(round.ref);
  assert.deepEqual([run.frozen.action_gateway, run.frozen.action_tools], [true, undefined]);
  assert.equal(run.frozen.budget, null);
  assert.match(wholeRequest(round.requests()[0]!), new RegExp(TODO), "the round opens with what the space has");
  assert.match(h.answers[1]!, /todo\.items\.create/, "looked up by the plugin's id");
  assert.match(h.answers[3]!, /补上退款金额校验/, "the change it made is read back");
  assert.match(h.answers[4]!, /connectors\.web_search\.query/, "web search, which uses the person's connected accounts, is there too");
  assert.deepEqual(await h.titles(), ["补上退款金额校验"]);
  assert.deepEqual(run.activity.filter(item => item.name.endsWith("-capability")).map(item => [item.name, item.target, item.state]),
    [["change-capability", CREATE.capability_id, "completed"], ["read-capability", LIST.capability_id, "completed"]]);
  // The person reads what was used by its name, in the language they have now, and a page already open gets the same.
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = { zh: ["待办", "新建待办"], en: ["Todo", "Create to-do"], ja: ["ToDo", "ToDo を作成"] }[locale];
    const read = await h.f.call<{ runs: Array<{ activity: AgentRunView["activity"] }> }>(h.projectId, round.url, undefined, locale);
    const step = read.body.runs[0]!.activity.find(item => item.name === "change-capability");
    assert.equal(step && capabilityStepName(step), words.join(" · "), locale);
  }
});

test("2A-2 a project's MCP tool is there without ticking; one that sends out runs only once the person approved that call", { timeout: 120_000 }, async t => {
  const h = await gatewayRounds(t);
  const mcp = await mcpToolsHttp(t, [{ name: "send", description: "Send the notice", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, inputSchema: { type: "object", properties: {} } }]);
  const saved = await h.f.call<{ server: { id: string } }>(h.projectId, base + "/mcp", { expected_version: 0, label: "Notices", transport: "http", enabled: true,
    connect_timeout_ms: 5000, idle_timeout_ms: 5000, endpoint: mcp.endpoint, auth: { kind: "none" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const connected = await h.f.call(h.projectId, `${base}/mcp/${saved.body.server.id}/control`, { action: "connect" });
  assert.equal(connected.status, 200, JSON.stringify(connected.body));
  const provider_id = `${CODING}#mcp:${saved.body.server.id}`, send = { capability_id: `mcp.external.${saved.body.server.id}.send`, provider_id, input: {} };
  for (const decision of ["reject", "approve"] as const) {
    const round = await h.start([{ name: "find-capabilities", input: { provider_id } }, { name: "change-capability", input: send }]);
    const review = await h.waitForReview();
    assert.equal(review.kind, "tool-operation");
    assert.match(h.answers[1]!, new RegExp(send.capability_id.replaceAll(".", "\\.")), "found in the round's directory");
    assert.deepEqual(mcp.calls, [], "nothing left while the person had not answered");
    assert.equal((await h.decide(review, decision)).status, 200);
    const run = await h.ended(round.ref), step = run.activity.find(item => item.name === "change-capability");
    assert.equal(step?.state, decision === "approve" ? "completed" : "failed");
    assert.deepEqual(mcp.calls, decision === "approve" ? ["send"] : []);
  }
});

test("2A-2 a Character that names its actions narrows Coding's gateway to them", { timeout: 120_000 }, async t => {
  const h = await gatewayRounds(t), characters = openCharacters(h.f.home, "web-user");
  let member_id: string;
  try {
    const role = characters.service.create({ title: "只看待办", instructions: "Look at the to-dos.", host_tools: null, action_tools: [LIST] });
    member_id = characters.service.roles.addMember(h.projectId, role.character_id).current.member_id;
  } finally { characters.close(); }
  const round = await h.start([
    { name: "find-capabilities", input: {} },
    { name: "change-capability", input: { ...CREATE, input: { title: "不该出现" } } },
    { name: "suggest-action", input: { ...CREATE, title: "新建待办", summary: "记一条", input: { title: "也不该出现" } } },
  ], { character: { kind: "project", member_id } });
  const run = await h.ended(round.ref);
  assert.match(h.answers[1]!, /todo\.items\.list/);
  assert.doesNotMatch(h.answers[1]!, /todo\.items\.create|knowledge\.list/, "what the Character leaves out is not found");
  assert.deepEqual(run.activity.filter(item => ["change-capability", "suggest-action"].includes(item.name)).map(item => item.state), ["failed", "failed"]);
  assert.equal(run.offers, undefined);
  assert.deepEqual(await h.titles(), []);
  assert.ok(!run.frozen.text_materials.some(item => item.material_id === "knowledge-catalog"), "a round that may not list knowledge is not given its catalog");
});

test("2A-2 a round that only reads is told so and is not shown the changes it would be refused", { timeout: 120_000 }, async t => {
  const h = await gatewayRounds(t);
  const round = await h.start([{ name: "read-round-text", input: { id: "capabilities", offset: 0 } }], { intent: "discuss" });
  assert.equal((await h.ended(round.ref)).phase, "completed");
  assert.match(wholeRequest(round.requests()[0]!), /only_reads\W+true/);
  assert.match(h.answers[1]!, /todo\.items\.list/);
  assert.doesNotMatch(h.answers[1]!, /todo\.items\.create/);
});

test("2A-2 a suggestion of an action nobody ticked lands as a card and runs when the person clicks it", { timeout: 120_000 }, async t => {
  const h = await gatewayRounds(t);
  const round = await h.start([{ name: "suggest-action", input: { ...CREATE, title: "新建待办", summary: "把验收记成待办", input: { title: "验收退款校验" }, editable: ["title"] } }]);
  const run = await h.ended(round.ref);
  assert.equal(run.offers?.length, 1, JSON.stringify(run.activity));
  assert.deepEqual(await h.titles(), [], "suggesting changes nothing");
  // Nor is project knowledge the person turned off for the built-in AI handed over beside it.
  const listed = (view: AgentRunView) => view.frozen.text_materials.some(item => item.material_id === "knowledge-catalog");
  assert.equal(listed(run), false, "a conversation nobody had spoken in yet is no material");
  assert.equal(listed(await h.ended((await h.start([])).ref)), true, "the project's materials are listed while the AI may list them");
  await allowClientActions(h.f.host, "agent:prologue", h.projectId, [{ capability_id: "knowledge.list", provider_id: "system.knowledge" }], false);
  assert.equal(listed(await h.ended((await h.start([])).ref)), false);
  const cards = async () => (await h.f.call<SessionRead>(h.projectId, round.url)).body.runs[0]!.cards;
  const [card] = await cards();
  assert.equal(card?.status, "ready");
  const ran = await h.f.call<{ card: Card }>(h.projectId, `${round.url}/cards/${card!.card_id}/run`, { revision: card!.revision, values: { title: "验收退款校验（今天）" } });
  assert.deepEqual([ran.status, ran.body.card?.status], [200, "done"], JSON.stringify(ran.body));
  assert.deepEqual(await h.titles(), ["验收退款校验（今天）"], "it ran once, with the person's own change");
});
