import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionClient, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRulePlace } from "@molis-ai/molis-work-contracts/modules/functions";
import { functionContextActions, ruleFunctionReference } from "@molis-ai/molis-work-module-judgment-rules";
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
  assert.equal(slot!.availability.available, false);
  const change = { id: rule("system_admit_inbox").id, use_id: "feed.capture", provider_id: slot!.provider_id, slot_id: capture.rule_id };
  await client.invoke(without("inbox:write"), functionContextActions.configure, { ...change, enabled: false });
  await assert.rejects(async () => await client.invoke(without("inbox:write"), functionContextActions.configure, { ...change, enabled: true }), { code: "actions.forbidden" });
  assert.partialDeepStrictEqual(feed.outRules.list(project.project_id).find(row => row.rule_id === capture.rule_id), { enabled: false, judgment: ruleFunctionReference(rule("system_admit_inbox")) });
  assert.deepEqual((await actions.invoke(inboxActions.judgmentSlots, {})).slots[0]!.rule, ruleFunctionReference(rule("system_pick_inbox_next")), "Inbox keeps its own choice");
});
