import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionClient, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRulePlace } from "@molis-ai/molis-work-contracts/modules/functions";
import { functionAuthoringActions, functionContextActions, functionNamesakeActions, ruleFunctionReference } from "@molis-ai/molis-work-module-judgment-rules";
import { feedContentActions } from "@molis-ai/molis-work-plugin-feed";
import { inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { judgeWith } from "./fixtures/judgment-provider.js";
import { openTestHome } from "./fixtures/test-home.js";

test("one list puts Home, Inbox and capture rules to use through each owner's own action, asks that owner's rights, and keeps the last save", { timeout: 60_000 }, async t => {
  let model = true;
  const home = await openTestHome(t, { host: { functions: { provider: { ...judgeWith(() => ({ choice: "inbox.done" })), available: () => model } } } });
  const project = await home.createProject("判断用在哪", ["feed", "inbox"].map(builtinPluginUuid)), host = home.host;
  const person = await host.localPersonContext(project.reference), client = host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: person.actor_id, project_id: person.project_id, audience: "user", principal: person.principal, permissions: person.permissions };
  const actions = bindActionClient(client, () => caller);
  await client.discover(caller);
  const feed = await host.withProject(project.reference, runtime => createLocalFeedApplication(runtime.store.db));
  const rule = (key: string) => withFunctionsService(home.home, service => service.getByKey(key))!;
  const placesOf = async (key: string, use: string, who = caller) => ((await client.invoke(who, functionContextActions.places, { id: rule(key).id }) as { places: JudgmentRulePlace[] }).places).filter(place => place.use_id === use);
  assert.deepEqual(await placesOf("system_admit_inbox", "feed.capture"), [], "asking where a rule can be used cannot invent a capture rule");
  const capture = feed.outRules.create(project.project_id, { name: "原来的项目规则", match: { contains: "真实材料" }, admission: "inbox" });
  const without = (...permissions: string[]) => ({ ...caller, permissions: caller.permissions.filter(permission => !permissions.includes(permission)) });
  const cases = [["home.dock", "system_pick_home_dock", "home:write"], ["inbox.next", "system_pick_inbox_next", "inbox:write"], ["feed.capture", "system_admit_inbox", "feed:write"]] as const;
  for (const [use_id, key, write] of cases) {
    const id = rule(key).id, place = async () => (await placesOf(key, use_id))[0]!, first = await place();
    assert.partialDeepStrictEqual(first, { state: "none", availability: { available: true } }, use_id);
    const change = { id, use_id, provider_id: first.provider_id, slot_id: first.slot_id };
    const configure = (enabled: boolean, who: ActionCallContext = caller) => client.invoke(who, functionContextActions.configure, { ...change, enabled });
    await assert.rejects(async () => await configure(true, without(write)), (error: { code?: string }) => ["actions.forbidden", "actions.binding_missing"].includes(error.code ?? ""), `${use_id}: managing rules is not the right to change this page`);
    await assert.rejects(actions.invoke(functionContextActions.configure, { ...change, provider_id: "replacement", enabled: true }), { code: "actions.binding_missing" });
    assert.equal((await place()).state, "none");
    await configure(true); assert.equal((await place()).state, "on");
    await configure(false); assert.equal((await place()).state, "off");
    await configure(true);
    // Without a model a rule can still be chosen, paused and used again: the choice waits for one.
    model = false;
    await configure(false); await configure(true); assert.equal((await place()).state, "on");
    model = true;
    // The management right withdrawn while the owner's action was being reached: nothing is saved.
    let checks = 0;
    await assert.rejects(async () => await configure(false, { ...caller, validate_authority: (action: ActionReference) => {
      if (action.capability_id === functionContextActions.configure.capability_id && ++checks > 1) throw new ActionError("fixture.revoked", "管理授权已撤销", { text_key: "" });
    } }), { code: "fixture.revoked" });
    assert.equal((await place()).state, "on");
  }
  // Automatic admission is Inbox's: turning such a rule on asks for it, turning it off does not.
  const [slot] = await placesOf("system_admit_inbox", "feed.capture", without("inbox:write"));
  // A page that still shows this rule here cannot turn off the one that replaced it.
  await assert.rejects(actions.invoke(functionContextActions.configure, { id: rule("system_pick_inbox_next").id, use_id: "feed.capture", provider_id: slot!.provider_id, slot_id: capture.rule_id, enabled: false }), { code: "actions.binding_changed" });
  assert.equal((await placesOf("system_admit_inbox", "feed.capture"))[0]!.state, "on");
  assert.equal(slot!.availability.available, false);
  const change = { id: rule("system_admit_inbox").id, use_id: "feed.capture", provider_id: slot!.provider_id, slot_id: capture.rule_id };
  await client.invoke(without("inbox:write"), functionContextActions.configure, { ...change, enabled: false });
  await assert.rejects(async () => await client.invoke(without("inbox:write"), functionContextActions.configure, { ...change, enabled: true }), { code: "actions.forbidden" });
  assert.partialDeepStrictEqual(feed.outRules.list(project.project_id).find(row => row.rule_id === capture.rule_id), { enabled: false, judgment: ruleFunctionReference(rule("system_admit_inbox")) });
  assert.deepEqual((await actions.invoke(inboxActions.judgmentSlots, {})).slots[0]!.rule, ruleFunctionReference(rule("system_pick_inbox_next")), "Inbox keeps its own choice");
});

test("124-3a a rule of the person's own with the declared rule's name can stand in for it with one press, wherever that rule is used, and be switched back", { timeout: 60_000 }, async t => {
  const asked: string[] = [];
  const home = await openTestHome(t, { host: { functions: { provider: judgeWith(record => { asked.push(record.instructions); return { choice: "feed.open" }; }) } } });
  const project = await home.createProject("同名规则", ["feed", "inbox"].map(builtinPluginUuid));
  const person = await home.host.localPersonContext(project.reference), actions = bindActionClient(home.host.actionClient(project.reference), () => person);
  await actions.discover();
  const namesakes = () => home.web.get<{ rules: { function_key: string; name: string; own_id: string; choice: string }[] }>("/api/functions/namesakes").then(body => body.rules);
  assert.deepEqual(await namesakes(), []);
  const declared = withFunctionsService(home.home, service => service.getByKey("system_admit_inbox"))!, saved = structuredClone(declared);
  let mine = withFunctionsService(home.home, service => {
    // The name the person reads for the shipped rule in their language, not the English one it is stored with.
    const own = service.createChoice({ name: "是否加入收件箱", function_key: "my_admit" });
    return service.update(own.id, { instructions: "只有要我本人做的才进", subject_kinds: ["feed_item"], use_id: "feed.capture", use_owner: builtinPluginUuid("feed"),
      criteria: [{ key: "inbox.admit", description: "要我做" }, { key: "feed.open", description: "其余" }] });
  });
  assert.deepEqual(await namesakes(), [{ function_key: "system_admit_inbox", name: "是否加入收件箱", own_id: mine.id, choice: "undecided" }]);
  const ask = async () => { await actions.invoke({ capability_id: "functions.rule.system_admit_inbox", provider_id: "system.functions" } as never, { content: "一条消息" } as never); return asked.at(-1); };
  assert.equal(await ask(), declared.instructions, "nothing changes until the person says so");
  const choose = (use_own: boolean) => home.web.post("/api/functions/namesakes", { function_key: "system_admit_inbox", own_id: mine.id, use_own });
  await choose(true);
  assert.equal((await namesakes())[0]!.choice, "own");
  assert.equal(await ask(), mine.instructions);
  assert.equal((await actions.discover()).find(view => view.capability_id === "functions.rule.system_admit_inbox")?.action.title, mine.name, "and it goes by their name");
  withFunctionsService(home.home, service => service.update(mine.id, { name: "换了个名字" }));
  assert.equal((await namesakes())[0]?.choice, "own", "it can be switched back whatever it is called now");
  // While it stands in, an edit that would end that is refused; deleted and taken back, it stands in again; its key may change.
  await assert.rejects(home.web.post(`/api/functions/${mine.id}`, { criteria: [{ key: "a", description: "甲" }, { key: "b", description: "乙" }] }), { code: "actions.judgment_incompatible" });
  const removed = (await actions.invoke(functionAuthoringActions.delete, { id: mine.id })).function;
  assert.equal(await ask(), declared.instructions);
  const { function_key, primitive, instructions, criteria, use_id, use_owner, subject_kinds, option_map, action_map } = removed;
  mine = (await actions.invoke(functionAuthoringActions.create, { definition: { name: removed.name, function_key, primitive, instructions, criteria, use_id, use_owner, subject_kinds, option_map, action_map } } as never)).function as typeof mine;
  assert.equal(await ask(), instructions);
  withFunctionsService(home.home, service => service.update(mine.id, { function_key: "my_admit_renamed" }));
  assert.equal(await ask(), instructions);
  const switched = await actions.invoke(functionNamesakeActions.choose, { function_key: "system_admit_inbox", own_id: mine.id, use_own: false });
  await actions.invoke(functionNamesakeActions.restore, { change: switched.change });
  assert.equal(await ask(), instructions, "the choice is undone");
  await choose(false);
  assert.deepEqual(await namesakes(), []);
  withFunctionsService(home.home, service => service.update(mine.id, { name: "是否加入收件箱" }));
  assert.equal((await namesakes())[0]!.choice, "declared");
  assert.equal(await ask(), declared.instructions);
  assert.deepEqual(withFunctionsService(home.home, service => service.getByKey("system_admit_inbox")), saved, "the shipped rule itself was never touched");
});

test("S-89 C-09 124-3a a person's rule edited or deleted while the model answers gives no answer: nothing is recorded and nothing is filed in Inbox", { timeout: 60_000 }, async t => {
  let during: (() => Promise<unknown>) | undefined;
  const asked: string[] = [];
  const home = await openTestHome(t, { host: { functions: { provider: judgeWith(async record => { asked.push(record.instructions); await during?.(); return { choice: record.criteria && Array.isArray(record.criteria) ? (record.criteria[0] as { key: string }).key : null }; }) } } });
  const project = await home.createProject("答到一半改规则", ["feed", "inbox"].map(builtinPluginUuid)), feedId = builtinPluginUuid("feed");
  const person = await home.host.localPersonContext(project.reference), caller: ActionCallContext = { actor_id: person.actor_id, project_id: person.project_id, audience: "user", principal: person.principal, permissions: person.permissions };
  const actions = bindActionClient(home.host.actionClient(project.reference), () => caller);
  await actions.discover();
  const feed = await home.host.withProject(project.reference, runtime => createLocalFeedApplication(runtime.store.db));
  const library = <T>(run: Parameters<typeof withFunctionsService<T>>[1]) => withFunctionsService(home.home, run);
  const { id } = (await actions.invoke(functionAuthoringActions.create, { primitive: "choice", name: "进不进", function_key: "own_admit" } as never)).function;
  const own = (await actions.invoke(functionAuthoringActions.update, { id, patch: { instructions: "第一版", subject_kinds: ["feed_item"], use_id: "feed.capture", use_owner: feedId,
    criteria: [{ key: "feed.open", description: "留着" }, { key: "inbox.admit", description: "要办" }] } } as never)).function;
  await actions.discover();
  feed.outRules.create(project.project_id, { name: "自动进", match: { contains: "合同" }, admission: "inbox", judgment: ruleFunctionReference(own) as never });
  const judged = () => library(service => service.listJudgments()).filter(row => row.use_id === "feed.capture");
  const entries = () => feed.listInboxEntries(project.project_id).length;
  const receive = (request_id: string) => actions.invoke(feedContentActions.receive, { request_id, title: "合同", body: "请看合同" });
  during = async () => { during = undefined; await actions.invoke(functionAuthoringActions.update, { id: own.id, patch: { instructions: "第二版" } }); };
  await receive("edited");
  assert.deepEqual([asked.splice(0), judged().length, entries()], [["第一版"], 0, 0]);
  // The next message is asked with the rule as it is now; the first waits for a pull.
  await receive("next");
  assert.deepEqual([asked.splice(0), judged().map(row => row.outcome), entries()], [["第二版"], ["ok"], 0]);
  during = async () => { during = undefined; await actions.invoke(functionAuthoringActions.delete, { id: own.id }); };
  await receive("deleted");
  assert.deepEqual([asked.splice(0), judged().length, entries()], [["第二版"], 1, 0], "a rule deleted while it answered files nothing either");
});
