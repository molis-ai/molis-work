import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type ActionCallContext, type ActionDefinition, type ActionExecutionContext, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { relationActions } from "@molis-ai/molis-work-contracts/services/relations";
import { decideRelation, findRelations, undoRelation } from "@molis-ai/molis-work-service-mainline";
import { relationPorts } from "../apps/local-host/dist/relation-ports.js";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { observationHome, person } from "./fixtures/observation-home.js";
import { relationsRig } from "./fixtures/relations-rig.js";

/*
 * What the person had open says how they work (122-3 ⑦, user 2026-12-29: read to find what they use together, and told to nobody but them). Whoever
 * else asks how the work items are related gets the other relations as always, and nothing by which to tell that this one is there.
 */
const past = (count: number, minute: number): string[] => Array.from({ length: count }, (_, index) => { const day = new Date(); day.setDate(day.getDate() - (count - index) * 3); day.setHours(9, minute, 0, 0); return day.toISOString(); });
async function opened(t: TestContext) {
  const f = await relationsRig(t), show = await f.matter("准备周六放映"), rent = await f.matter("联系设备租赁");
  f.notes.state.opens = true;
  await f.put(f.note("plan", "场地平面图"), show); await f.put(f.note("list", "设备清单"), rent);
  await f.looked("plan", past(3, 0)); await f.looked("list", past(3, 20));
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  /** Everybody who is not the person, asking for themself. */
  const others: Record<string, ActionCallContext> = { "their Assistant": f.agent(), "a workflow": { ...f.person, audience: "workflow", principal: { kind: "system" } } as ActionCallContext, "an outside tool": { ...f.person, audience: "mcp", principal: { kind: "mcp_client", client_id: "c" } } as ActionCallContext,
    "the person, for a model": { ...f.person, for_model: true } as ActionCallContext, "someone else": { ...f.person, actor_id: "someone-else" } };
  return { ...f, show, rent, since, others };
}

test("S-observation-records 15: what the person had open is read by nobody but them, in their own project, and by nothing once they turn it off", { timeout: 90_000 }, async t => {
  const f = await opened(t);
  assert.deepEqual((await f.layer.objectViews(f.person, f.since)).map(({ id }) => id).sort(), ["list", "list", "list", "plan", "plan", "plan"]);
  const plugins = { "a plugin": { ...f.person, audience: "plugin", principal: { kind: "plugin", plugin_uuid: "p" } }, "a call a plugin handed on": { ...f.person, delegated_by: "p" }, "a call whose answer a plugin is given": { ...f.person, answers_plugins: ["p"] }, "a call made inside a plugin's": { ...f.person, enclosing_plugins: ["p"] } } as unknown as Record<string, ActionCallContext>;
  for (const [who, caller] of Object.entries({ ...f.others, ...plugins })) await assert.rejects(f.layer.objectViews(caller, f.since), { code: "observation.forbidden" }, who);
  assert.deepEqual(await f.layer.objectViews({ ...f.person, project_id: f.project("B").project_id }, f.since), [], "of another project it says nothing");
  await f.client.invoke(f.person, observationActions.settingsSet, { uses: { assistant: false } } as never);
  assert.deepEqual(await f.layer.objectViews(f.person, f.since), []);
  const { relations, missing } = await f.find();
  assert.deepEqual([relations, missing], [[], [{ code: "off" }]]);
});

test("S-observation-records 15: that the person opens two things together is told to them alone, and nobody else can answer it or take their answer back", { timeout: 90_000 }, async t => {
  const f = await opened(t), items = { homeDirectory: f.home, declarations: async () => [] }, asked: string[] = [], real = relationPorts({ observation: f.host.observation!, agents: async () => undefined, manifests: async () => [f.notes.definition.manifest] });
  const ports = { ...real, views: (caller: ActionCallContext, since: string) => { asked.push(caller.audience); return real.views(caller, since); } }, running = (caller: ActionCallContext) => ({ ...caller, beforeEffect: async () => {} }) as ActionExecutionContext;
  const find = (caller: ActionCallContext) => findRelations(running(caller), f.client, items, ports, {}), { relations: [mine] } = await find(f.person), { relation_id } = mine!;
  assert.equal(mine!.kind, "together");
  asked.length = 0;
  for (const [who, caller] of Object.entries(f.others).filter(([who]) => who !== "someone else")) {
    const { relations, missing } = await find(caller);
    assert.deepEqual([relations, missing], [[], []], who);
    assert.deepEqual((await findRelations(running(caller), f.client, items, ports, { also: [relation_id] })).also, [], `${who}, by its id`);
    await assert.rejects(decideRelation(running(caller), f.client, items, ports, { relation_id, choice: "join", into: f.show }), { code: "mainline.relation_changed" }, who);
  }
  assert.deepEqual(asked, [], "what they had open is not even read for it");
  await f.decide({ relation_id, choice: "join", into: f.show });
  for (const [who, caller] of Object.entries(f.others).filter(([who]) => who !== "someone else")) await assert.rejects(undoRelation(running(caller), items, { relation_id }), { code: "mainline.relation_changed", message: "The relation no longer stands as it was shown" }, who);
  await f.undo(relation_id);
  assert.equal((await find(f.person)).relations[0]?.relation_id, relation_id);
  // Asked and answered through the Host, as their page does: others may read the work records, and find nothing of it there.
  const before = new Set((await f.client.invoke(f.agent(), observationActions.recordsQuery, { use: "assistant", fact: "action.call", limit: 200 })).records.map(record => record.record_id));
  await f.client.invoke(f.person, relationActions.find, { also: [relation_id] });
  await f.client.invoke(f.person, relationActions.decide, { relation_id, choice: "join", into: f.show });
  await f.client.invoke(f.person, relationActions.undo, { relation_id });
  const { records } = await f.client.invoke(f.agent(), observationActions.recordsQuery, { use: "assistant", fact: "action.call", limit: 200 }), theirs = records.filter(record => !before.has(record.record_id) && !String(record.detail.action).startsWith("observation."));
  // The names of the two things are read inside them, by the actions of their plugin.
  assert.deepEqual(new Set(theirs.map(record => record.detail.action)), new Set(["relations.find", "relations.decide", "relations.undo", "notes.subject.read"]));
  for (const record of theirs) {
    assert.ok(![relation_id, "plan", "list"].some(word => JSON.stringify(record).includes(`"${word}"`)));
    const { items } = await f.client.invoke(f.agent(), observationActions.evidenceGet, { use: "assistant", record_id: record.record_id });
    assert.deepEqual(items.map(item => item.status === "missing" ? item.reason : item.status), ["by_rule", "by_rule"], String(record.detail.action));
  }
  // The Host's own directory, as an Assistant's round calls it.
  assert.deepEqual((await f.client.invoke(f.agent(), relationActions.find, {})).relations, []);
});

test("S-observation-records 15: that two things usually change together is told to the person alone, and is gone once they turn the use off", { timeout: 90_000 }, async t => {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次");
  await f.put(f.note("guide", "入场指引"), entry); await f.put(f.note("page", "报名页"), signup); f.note("other", "采购单");
  for (const week of [5, 4, 3, 2, 1]) {
    for (const day of [5, 3, 1]) { await f.edit(f.person, "other", "采购单"); f.ago((week * 7 + day) * 24); }
    await f.edit(f.person, "guide", "入场指引"); await f.edit(f.person, "page", "报名页"); f.ago(week * 7 * 24);
  }
  await f.edit(f.person, "guide", "入场指引"); f.ago(1);
  const { relations: [mine] } = await f.find(), relation_id = mine!.relation_id;
  assert.equal(mine!.reason.code, "goes_along");
  const items = { homeDirectory: f.home, declarations: async () => [] }, ports = relationPorts({ observation: f.host.observation!, agents: async () => undefined, manifests: async () => [f.notes.definition.manifest] }), running = (caller: ActionCallContext) => ({ ...caller, beforeEffect: async () => {} }) as ActionExecutionContext;
  const others: Record<string, ActionCallContext> = { "their Assistant": f.agent(), "a workflow": { ...f.person, audience: "workflow", principal: { kind: "system" } } as ActionCallContext, "the person, for a model": { ...f.person, for_model: true } as ActionCallContext };
  for (const [who, caller] of Object.entries(others)) {
    const { relations, also } = await findRelations(running(caller), f.client, items, ports, { also: [relation_id] });
    assert.deepEqual([relations, also], [[], []], who);
    await assert.rejects(decideRelation(running(caller), f.client, items, ports, { relation_id, choice: "dismiss" }), { code: "mainline.relation_changed" }, who);
  }
  await f.decide({ relation_id, choice: "dismiss" });
  for (const [who, caller] of Object.entries(others)) await assert.rejects(undoRelation(running(caller), items, { relation_id }), { code: "mainline.relation_changed" }, who);
  await f.undo(relation_id);
  assert.equal((await f.find()).relations.length, 1);
  await f.client.invoke(f.person, observationActions.settingsSet, { uses: { assistant: false } } as never);
  assert.deepEqual((await f.find()).relations, []);
});

test("S-observation-records 15: only an action of the platform's own leaves out what it and the calls inside it were about, and only when the person calls it", async t => {
  const f = observationHome(t), action = (capability_id: string, more: object = {}): ActionDefinition => ({ capability_id, operation: "query", action: { title: capability_id, description: capability_id, kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object", properties: {} }, ...more } }) as ActionDefinition;
  const read = action("inner.read"), asks = { system: action("mine.ask", { person_only: true }), plugin: action("theirs.ask", { person_only: true }) };
  f.service.registerProvider({ provider: { provider_id: "system.inner", title: "Inner", kind: "system" }, definitions: [read], handlers: [bindActionHandler(read, () => ({}))] });
  const calls = (ask: ActionDefinition) => bindActionHandler(ask, async (input, caller) => { await f.service.invoke(caller, { capability_id: "inner.read", provider_id: "system.inner" }, input); return {}; });
  f.service.registerProvider({ provider: { provider_id: "system.mine", title: "Mine", kind: "system" }, definitions: [asks.system], handlers: [calls(asks.system)] });
  f.service.registerProvider({ provider: { provider_id: "theirs", title: "Theirs", kind: "plugin", plugin_id: "theirs", plugin_install_id: "theirs", project_id: "p1" }, definitions: [asks.plugin], handlers: [calls(asks.plugin)] });
  assert.match(manifestProblems(declarationManifest({ actions: [asks.plugin] })), /cannot declare person_only/u);
  const agent = person({ audience: "agent", principal: { kind: "assistant" } });
  for (const [who, caller, provider_id, ask, keeps] of [["the person", person(), "system.mine", asks.system, false], ["an Assistant", agent, "system.mine", asks.system, true], ["the person, of a plugin", person(), "theirs", asks.plugin, true]] as const) {
    const before = new Set((await f.records({ fact: "action.call" })).map(({ record_id }) => record_id));
    await f.service.invoke(caller, { capability_id: ask.capability_id, provider_id }, { id: "the-thing" });
    const made = (await f.records({ fact: "action.call" })).filter(({ record_id, detail }) => !before.has(record_id) && !String(detail.action).startsWith("observation."));
    assert.deepEqual(made.map(({ detail }) => detail.action).sort(), [ask.capability_id, "inner.read"].sort(), who);
    for (const { record_id, detail } of made) {
      const { items } = await f.service.invoke(person(), observationActions.evidenceGet, { record_id }), input = items.find(({ role }) => role === "input")!;
      assert.equal(input.status === "available" ? input.text : input.status === "missing" ? input.reason : input.status, keeps ? JSON.stringify({ id: "the-thing" }) : "by_rule", `${who}: ${String(detail.action)}`);
    }
  }
});
