import assert from "node:assert/strict";
import test from "node:test";
import { ActionService, SYSTEM_JUDGMENT_USE_REASON } from "@molis-ai/molis-work-kernel";
import { bindActionHandler, defineJudgmentSlotActions, JUDGMENT_RESULT_TYPE, sameSlotRule, type ActionCallContext, type ActionDefinition, type ExactActionReference, type JudgmentSlot, type JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
import { createProjectJudgments, judgmentMismatch } from "../apps/local-host/dist/judgment-uses.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// A judgment use is a declaration; which rule a place uses is its owner's row, reached through the owner's two ordinary actions (124-3a).

const NOTES = testPluginUuid("com.example.notes"), TASKS = testPluginUuid("com.example.tasks"), RULES = "system-judgments";
const caller: ActionCallContext = { actor_id: "owner", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "notes:write"] };
const use: JudgmentUse = { use_id: "notes.next", title: "笔记下一步", description: "推荐下一步", trigger: "写完时", subject_kinds: ["note"], options: [{ key: "keep", title: "留下" }, { key: "file", title: "归档" }] };
const declared = { use, owner: NOTES };
const input = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] };
const rule = (id: string, over: Partial<ActionDefinition["action"]> = {}, keys = ["keep", "file"]): ActionDefinition => ({ capability_id: `rules.${id}`, operation: "command", action: { title: id, description: id, kind: "judgment", effect: "local_write",
  scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: ["note"], input_schema: input, output_type: JUDGMENT_RESULT_TYPE,
  output_schema: { type: "object", required: ["status", "suggested_behavior_ids"], properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: keys } } } }, ...over } });
const refOf = (definition: ActionDefinition): ExactActionReference => ({ capability_id: definition.capability_id, provider_id: RULES });

function fixture(rules: readonly ActionDefinition[], answer: () => unknown = () => ({ status: "ok", suggested_behavior_ids: ["keep"] })) {
  const service = new ActionService(), client = typedActionClient(service);
  const stop = service.registerProvider({ provider: { provider_id: RULES, title: "判断规则", kind: "system" }, definitions: [...rules], handlers: rules.map(definition => ({ ...definition, handle: async () => await answer() })) });
  let model = true;
  return { service, client, stop, judgments: createProjectJudgments({ actions: client, modelAvailable: () => model }), withoutModel: () => { model = false; } };
}

/** A plugin that judges in one place and keeps which rule it uses itself. */
function owner(service: ActionService, plugin = NOTES, title = "笔记") {
  let row: Omit<JudgmentSlot, "slot_id" | "title"> = { rule: null, enabled: false, revision: null }, saves = 0;
  const actions = defineJudgmentSlotActions(use, { capability_id: `${plugin}.slots`, title: "位置", description: "list", permissions: ["notes:read"] },
    { capability_id: `${plugin}.slots.change`, title: "改", description: "change", permissions: ["notes:write"], scheduling: "concurrent" });
  const list = () => ({ use_id: use.use_id, slots: [{ slot_id: "page", title: "笔记页", ...row }] });
  const stop = service.registerProvider({ provider: { provider_id: plugin, plugin_id: plugin, title, kind: "plugin", project_id: "p" }, definitions: [actions.slots, actions.change], judgment_uses: [use], handlers: [
    bindActionHandler(actions.slots, () => list()),
    bindActionHandler(actions.change, change => { row = { rule: change.rule ?? row.rule, enabled: change.enabled, revision: String(++saves) }; return list(); }),
  ] });
  return { slot: () => row, stop };
}

test("why a rule cannot serve a use is one code each, and a fitting one has none", () => {
  const good = rule("good"), view = (definition: ActionDefinition) => definition;
  assert.equal(judgmentMismatch(declared, view(good)), undefined);
  assert.equal(judgmentMismatch(declared, view(rule("written-here", { result_use: { use_id: use.use_id, owner: NOTES } }))), undefined);
  for (const [definition, code] of [[undefined, "judgment_missing"], [rule("op", { kind: "operation" }), "not_judgment"],
    [rule("elsewhere", { result_use: { use_id: "tasks.next", owner: TASKS } }), "other_use"], [rule("same-id-other-plugin", { result_use: { use_id: use.use_id, owner: TASKS } }), "other_use"],
    [rule("kinds", { subject_kinds: ["task"] }), "subject_kinds"], [rule("reads", { input_schema: { ...input, required: ["content", "mood"] } }), "input"],
    [rule("answers", {}, ["keep", "burn"]), "result"], [rule("untyped", { output_type: undefined }), "result"]] as const) {
    assert.equal(judgmentMismatch(declared, definition)?.code, code, definition?.capability_id);
  }
});

test("plugins may declare the same use, each its own; one the platform holds is refused to every plugin, and nothing of that plugin is registered", () => {
  const { service } = fixture([]);
  service.reserveJudgmentUses(["home.dock"]);
  const first = owner(service, NOTES), second = owner(service, TASKS, "任务");
  assert.deepEqual(service.judgmentUses("p").map(({ provider }) => provider.provider_id).toSorted(), [NOTES, TASKS].toSorted());
  assert.deepEqual(service.judgmentUses("elsewhere"), [], "a project sees only its own plugins' uses");
  const squat = () => service.registerProvider({ provider: { provider_id: "squatter", plugin_id: "squatter", title: "x", kind: "plugin" }, definitions: [], handlers: [], judgment_uses: [{ ...use, use_id: "home.dock" }] });
  assert.throws(squat, { code: "actions.judgment_use_reserved", message: new RegExp(SYSTEM_JUDGMENT_USE_REASON, "u") });
  assert.equal(service.judgmentUses("p").length, 2);
  first.stop(); second.stop();
  assert.deepEqual(service.judgmentUses("p"), []);
  assert.throws(() => service.registerProvider({ provider: { provider_id: "broken", title: "x", kind: "plugin" }, definitions: [], handlers: [], judgment_uses: [{ ...use, options: [] }] }), { code: "actions.definition_invalid" });
});

test("a rule is put to use, replaced and taken out through its owner's own actions, found by what they declare; the owner's rights are the ones asked", async () => {
  const good = rule("good"), better = rule("better"), wrong = rule("wrong", { subject_kinds: ["task"] });
  const f = fixture([good, better, wrong]), notes = owner(f.service);
  const place = async (definition: ActionDefinition, who = caller) => (await f.judgments.places(who, f.service.judgmentUses("p"), refOf(definition)))[0];
  assert.partialDeepStrictEqual(await place(good), { use_id: use.use_id, use_title: use.title, provider_id: NOTES, provider_title: "笔记", slot_id: "page", state: "none", availability: { available: true } });
  const refused = (await place(wrong))!.availability;
  assert.equal(!refused.available && refused.code, "actions.judgment_incompatible", "a place says why this rule cannot be used there");
  const change = { use_id: use.use_id, provider_id: NOTES, slot_id: "page", enabled: true }, uses = () => f.service.judgmentUses("p");
  await assert.rejects(f.judgments.configure(caller, uses(), change, refOf(wrong)), { code: "actions.judgment_incompatible" }, "an unfitting rule is refused whatever its owner checks");
  await assert.rejects(f.judgments.configure({ ...caller, permissions: ["notes:read"] }, uses(), change, refOf(good)), { code: "actions.binding_missing" }, "who may not change the place is not shown it as one to change");
  await assert.rejects(f.judgments.configure(caller, uses(), { ...change, slot_id: "gone" }, refOf(good)), { code: "actions.binding_missing" });
  await assert.rejects(f.judgments.configure(caller, uses(), { ...change, provider_id: TASKS }, refOf(good)), { code: "actions.binding_missing" }, "another plugin's place is not reached under this one's name");
  assert.equal(notes.slot().rule, null);
  await f.judgments.configure(caller, uses(), change, refOf(good));
  assert.deepEqual([(await place(good))!.state, (await place(better))!.state], ["on", "other"]);
  await f.judgments.configure(caller, uses(), change, refOf(better));
  assert.deepEqual([(await place(good))!.state, (await place(better))!.state], ["other", "on"]);
  await f.judgments.configure(caller, uses(), { ...change, enabled: false }, refOf(better));
  assert.equal((await place(better))!.state, "off");
  assert.deepEqual(await place(good, { ...caller, permissions: [] }), undefined, "a caller who may not read the owner's places is shown none");
});

test("asking passes the text and takes back only listed options; an answer outside them, a rule gone while it answered, and a model that is missing are each refused", async () => {
  let answer: unknown = { status: "ok", suggested_behavior_ids: ["keep"] };
  let during = () => {};
  const good = rule("good"), f = fixture([good], () => { during(); return answer; });
  assert.deepEqual(await f.judgments.judge(caller, declared, refOf(good), "hello"), { status: "ok", suggested_behavior_ids: ["keep"] });
  answer = { status: "needs_review", suggested_behavior_ids: ["keep"] };
  assert.deepEqual(await f.judgments.judge(caller, declared, refOf(good), "hello"), { status: "needs_review", suggested_behavior_ids: [] }, "an unsure answer suggests nothing");
  answer = { status: "ok", suggested_behavior_ids: ["burn"] };
  await assert.rejects(f.judgments.judge(caller, declared, refOf(good), "hello"), { code: "actions.output_invalid" });
  answer = { status: "ok", suggested_behavior_ids: ["keep"] }; during = f.stop;
  await assert.rejects(f.judgments.judge(caller, declared, refOf(good), "hello"), (error: { code?: string }) => ["actions.binding_invalid", "actions.provider_changed"].includes(error.code ?? ""), "withdrawn while it answered: the answer is nobody's (C-09)");
  const library = { capability_id: "functions.rule.mine", provider_id: "system.functions" };
  assert.deepEqual(f.judgments.available(library), { available: true }); f.withoutModel();
  assert.partialDeepStrictEqual(f.judgments.available(library), { available: false, code: "actions.model_required" });
  assert.deepEqual(f.judgments.available(refOf(good)), { available: true }, "a judgment another plugin provides brings what answers it");
});

test("an answer belongs to a place only while it is on and uses that rule", () => {
  const rule = { capability_id: "rules.a", provider_id: RULES }, other = { ...rule, capability_id: "rules.b" };
  assert.equal(sameSlotRule({ rule, enabled: true }, rule), true);
  for (const slot of [{ rule, enabled: false }, { rule: other, enabled: true }, { rule: { ...rule, provider_id: "elsewhere" }, enabled: true }, { rule: null, enabled: true }, null, undefined]) assert.equal(sameSlotRule(slot, rule), false);
});
