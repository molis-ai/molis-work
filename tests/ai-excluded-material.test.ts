import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ActionError, isSearchEntriesSource, isSubjectReader, SUBJECT_STATE_TYPE, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { knowledgeActions, knowledgeManageActions, type KnowledgeReceiptsResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { grantPartitionFixture, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { CALLERS_READ, callerPlugin } from "./fixtures/plugin-callers.js";

// What the person keeps from AI is kept however the AI goes for it: the project's knowledge, the system search, the owner's own reading
// actions, and what the Assistant gathers beside a message with the person's own access. The person still reads it everywhere.

const SECRET = "年终奖按三个月发放";
const body = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const kept = (error: unknown): boolean => error instanceof ActionError && error.code === "knowledge.excluded" && error.text_key === "workbench.knowledge.error.excluded";

/** A plugin whose own action reads a document on the way, as itself (`dependencies`) or by handing the call on (`directory`). */
function goBetween(road: "dependencies" | "directory") {
  const base = callerPlugin(`aireads${road}`, { "pages:read": true, [road === "directory" ? "actions:delegate" : "actions:invoke"]: true });
  const relay: ActionDefinition<{ document: string }, { text: string }> = { capability_id: `${base.id}.relay`, operation: "query",
    action: { title: "转读", description: "Read a document for the caller.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "agent", "mcp"], permissions: [CALLERS_READ],
      subject_kinds: [], input_schema: { type: "object", properties: { document: { type: "string" } }, required: ["document"] }, output_schema: { type: "object" } } };
  const definition: PluginDefinition = { ...base.definition, manifest: { ...base.definition.manifest, actions: [relay] }, async start(context: PluginStartContext) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: async (_caller: ActionExecutionContext, input: unknown) => {
      const read = { ...pagesActions.subject, provider_id: builtinPluginUuid("pages") }, asked = { subject_id: (input as { document: string }).document };
      const answer = await context.services!.actions![road]!.invoke(read, asked) as ActionSubjectContext;
      return { text: answer.content };
    } }] };
  } };
  return { ...base, definition, relay };
}

async function world(t: TestContext, fixtures: readonly ReturnType<typeof goBetween>[] = []) {
  const f = await serveHomeRuntime(t, fixtures.length ? { pluginFixtures: { project: fixtures.map(item => item.definition) } } : {});
  const project = await f.project("薪酬", [builtinPluginUuid("pages")]);
  for (const fixture of fixtures) await grantPartitionFixture(f.host, project, fixture.id, fixture.held);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const as = (caller: ActionCallContext) => async <I, O>(definition: ActionDefinition<I, O>, input: I) => await client.invoke(caller, definition, input) as O;
  const me = as(person);
  const agent = as({ ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } });
  const outside = as({ ...person, actor_id: "mcp:client", audience: "mcp", principal: { kind: "mcp_client", client_id: "client" } });
  const secret = (await me(pagesActions.create, { title: "薪酬方案", body: body(SECRET) })).document;
  const open = (await me(pagesActions.create, { title: "发放日历", body: body("奖金发放日是一月二十日") })).document;
  const subject = { kind: "pages_document", id: secret.id }, other = { kind: "pages_document", id: open.id };
  // Listed first, so that there is a card to set.
  await untilSetup(async () => {
    const { cards } = await me(knowledgeManageActions.cards, { subjects: [subject, other] });
    return cards.length === 2 ? cards : undefined;
  }, "both documents are listed");
  const exclude = (excluded: boolean) => me(knowledgeManageActions.exclude, { subject, excluded });
  const receipts = async (of = subject): Promise<KnowledgeReceiptsResponse> => me(knowledgeManageActions.receipts, { subject: of });
  return { f, project, person, me, agent, outside, secret, open, subject, other, exclude, receipts };
}

test("a document kept from AI is neither found nor read by an agent or an MCP client, whichever action it uses", { timeout: 90_000 }, async t => {
  const { me, agent, outside, secret, open, subject, exclude, receipts } = await world(t);
  const found = async (call: typeof agent) => (await call(searchActions.query, { query: "发放", scope: "project" })).hits.map(hit => hit.subject.id).sort();
  const listed = async (call: typeof agent) => (await call(pagesActions.list, {})).items.map(item => item.id).sort();
  const both = [secret.id, open.id].sort();
  for (const call of [agent, outside]) {
    assert.deepEqual(await found(call), both, "before it is kept back, AI finds it");
    assert.equal((await call(pagesActions.get, { id: secret.id })).document.id, secret.id);
  }
  await exclude(true);
  for (const call of [agent, outside]) {
    await assert.rejects(call(knowledgeActions.read, { subject }), kept);
    await assert.rejects(call(pagesActions.subject, { subject_id: secret.id }), kept, "the owner's object reading");
    await assert.rejects(call(pagesActions.get, { id: secret.id }), kept, "the owner's own reading of the whole piece");
    await assert.rejects(call(pagesActions.versions, { id: secret.id }), kept);
    assert.deepEqual(await found(call), [open.id], "search leaves it out");
    assert.deepEqual(await listed(call), [open.id], "so does the owner's list");
  }
  // The person's own work with it is as before.
  assert.deepEqual(await found(me), both);
  assert.deepEqual(await listed(me), both);
  assert.equal((await me(pagesActions.get, { id: secret.id })).document.id, secret.id);
  await exclude(false);
  const before = (await receipts()).total;
  assert.ok((await agent(pagesActions.subject, { subject_id: secret.id })).content.includes(SECRET), "given back, it is read again");
  const after = await receipts();
  assert.equal(after.total, before + 1, "and the reading is on the record, whichever action it was");
  assert.deepEqual([after.receipts[0]!.subject, after.receipts[0]!.audience, after.receipts[0]!.via], [subject, "agent", "read"]);
  assert.ok(after.receipts[0]!.chars >= SECRET.length);
  await agent(knowledgeActions.read, { subject });
  assert.equal((await receipts()).total, before + 2, "one reading through project knowledge is one record");
});

for (const road of ["dependencies", "directory"] as const) test(`a plugin asked by AI does not read a document kept from AI for it (${road})`, { timeout: 90_000 }, async t => {
  const between = goBetween(road);
  const { me, agent, secret, exclude } = await world(t, [between]);
  const relay = { ...between.relay, provider_id: between.id };
  assert.ok((await agent(relay, { document: secret.id })).text.includes(SECRET));
  await exclude(true);
  await assert.rejects(agent(relay, { document: secret.id }), kept);
  assert.ok((await me(relay, { document: secret.id })).text.includes(SECRET), "for the person it reads as before");
});

test("every shipped reading action open to AI says which object it reads, so that one kept from AI is refused by it", () => {
  const actions = [...PAGE_REGISTRATIONS.flatMap(({ manifest }) => manifest.actions ?? []), ...ARTIFACT_ACTIONS];
  const listed = new Set(actions.filter(({ action }) => isSearchEntriesSource(action)).flatMap(({ action }) => action.subject_kinds));
  /** Named by something else than the object: another owner's table, a file path in the project's folder. */
  const elsewhere = new Set(["ppt.charts.read", "artifacts.references.open", "artifacts.subject.embeds", "feed.rules.preview"]);
  const silent = actions.filter(({ capability_id, operation, action }) => {
    if (operation !== "query" || elsewhere.has(capability_id) || !action.audiences.some(one => one === "agent" || one === "mcp") || !action.subject_kinds.some(kind => listed.has(kind))) return false;
    const required = ((action.input_schema as { required?: readonly string[] }).required ?? []).filter(field => field !== "request_id" && /(^|_)id$|^reference$/.test(field));
    if (!required.length || isSubjectReader(action) || action.output_type === SUBJECT_STATE_TYPE) return false;
    return !action.input_subject && !(required.includes("id") && action.subject_kinds.length === 1);
  }).map(item => item.capability_id);
  assert.deepEqual(silent, []);
});

test("the Assistant is not given a document kept from AI, neither as the one open beside it nor as one picked with @", { timeout: 90_000 }, async t => {
  const { f, project, me, secret, open, subject, other, exclude, receipts } = await world(t);
  const model = await connectorAssistantModel(t, f.home, () => "好的。", f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const said = () => JSON.stringify(model.allRequests);
  const send = async (more: Record<string, unknown>) => {
    const response = await f.request(`/projects/${project.project_id}/api/assistant/send`, { method: "POST", body: { request_id: randomUUID(), text: "总结一下", ...more } });
    return { status: response.status, body: await response.json() as { work?: { work_id: string }; error?: string } };
  };
  const done = (workId: string) => untilSetup(async () => {
    const response = await f.request(`/projects/${project.project_id}/api/assistant/works/${workId}`);
    const view = await response.json() as { work: { state: string } };
    return view.work.state === "completed" ? view : undefined;
  }, "the round ends");
  const beside = (of: typeof subject, title: string) => ({ context: { source: { surface: builtinPluginUuid("pages"), plugin_id: builtinPluginUuid("pages"), title: "文档" }, object: { ...of, title }, captured_at: new Date().toISOString(),
    // What the page sends by itself with the document open: the words around the cursor.
    landing: { plugin_id: builtinPluginUuid("pages"), object: { ...of, title }, position: "cursor", heading_path: [], before: of.id === subject.id ? SECRET : "奖金发放日", after: "" } } });
  const hit = async (id: string) => {
    const found = (await me(searchActions.query, { query: "发放", scope: "project" })).hits.find(one => one.subject.id === id);
    assert.ok(found);
    return { material_id: "ref-1", kind: "object", title: found.title, explicit: true, reference: { hit_id: found.hit_id }, object: found.subject,
      source: { surface: found.plugin_id, plugin_id: found.plugin_id, title: found.plugin_title }, text: found.snippet };
  };
  // What is not kept back goes with the message, and the reading is on the record.
  const plain = await send(beside(other, "发放日历"));
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  await done(plain.body.work!.work_id);
  assert.ok(said().includes("一月二十日"));

  await exclude(true);
  const picked = await send({ materials: [await hit(secret.id)] });
  assert.equal(picked.status, 400, JSON.stringify(picked.body));
  assert.ok(picked.body.error?.includes("薪酬方案") && picked.body.error.includes("不允许 AI"), `the person is told which one and why: ${JSON.stringify(picked.body)}`);
  const opened = await send(beside(subject, "薪酬方案"));
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  await done(opened.body.work!.work_id);
  assert.ok(!said().includes("三个月"), "no request to the model carries a word of it");
  assert.ok(said().includes("The person keeps this from AI."), "the round is told that it is kept back, not that it is empty");
  assert.equal((await receipts()).total, 0);
  assert.ok((await receipts(other)).total > 0, "what the Assistant did read beside the message is on the record");
  assert.equal((await me(pagesActions.get, { id: open.id })).document.id, open.id);
});
