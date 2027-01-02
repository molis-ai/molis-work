// What the editing actions of a judgment rule answer, for every kind of caller (D-16: one rule, live once saved; no version, draft or
// publication). Who can make a rule take effect is the same set of callers as before D-16; each refusal leaves the record as it was.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord, JudgmentProvider } from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { createFunctionsService, createJudgmentProvider, functionAuthoringActions as authoring, functionsActionProvider, functionsActions, ruleFunctionProvider, type FunctionsService } from "@molis-ai/molis-work-module-judgment-rules";

import { simulatedPrincipal, UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { undoInput } from "./fixtures/declared-undo.js";
import { hostPluginPermits } from "./fixtures/plugin-permits.js";
const criteria = { true_description: "Yes", false_description: "No" };
type Audience = ActionCallContext["audience"];
const GRANTED = ["functions:manage", "functions:invoke"];
const caller = (audience: Audience, actor = "owner", project: string | null = null, permissions = GRANTED): ActionCallContext => ({
  actor_id: actor, project_id: project, audience, principal: simulatedPrincipal(audience, actor), permissions,
});
const AI = ["agent", "mcp"] as const;

async function fixture(t: TestContext, name: string, evaluate?: (record: JudgmentRuleRecord) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), `functions-contract-${name}-`));
  let trials = 0;
  const provider: JudgmentProvider = { available: () => true, async evaluate(record) { trials++; await evaluate?.(record);
    return { primitive: record.primitive, holds: true, probability: .8, choice: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model" }; } };
  const rules: FunctionsService = createFunctionsService({ home, provider });
  // A plugin's call is answered by the Host's own chain (batch 113 P 0a): rule editing is the person's own, asked in the personal space
  // (`space: "personal"`, 统筹 12-05 ruling 2). A plugin the personal space enabled is answered by that space's default; any other is refused there.
  const permits = hostPluginPermits(UNNAMED_TEST_PLUGIN);
  const service = new ActionService(undefined, { pluginPermits: permits.pluginPermits });
  // Who may change a saved rule is the Host's permission service (`hostJudgmentRuleEditPermission`, tested in functions-authoring-actions);
  // these tests are about what each audience is offered, so every caller here is one the person allowed.
  service.registerProvider(functionsActionProvider({ read: operation => operation(rules), run: operation => operation(rules), modelAvailable: () => true, holdEdit: () => () => true }));
  t.after(async () => { rules.close(); await permits.close(); await rm(home, { recursive: true, force: true }); });
  const invoke = async (action: ActionDefinition, input: unknown, audience: Audience = "user", actor?: string, project?: string | null, permissions?: string[]) =>
    (await service.invoke(caller(audience, actor, project === undefined && audience === "plugin" ? PERSONAL_SPACE_PROJECT_ID : project, permissions), action, input) as { function: JudgmentRuleRecord }).function;
  const rule = (name = "Rule") => { const created = rules.create({ primitive: "noul", name }); return rules.update(created.id, { instructions: "Decide", criteria }); };
  return { rules, invoke, rule, service, trials: () => trials };
}

/** Each editing action of a rule, with an input it accepts. */
const editingActions = (record: JudgmentRuleRecord, sampleId = "absent") => [
  [authoring.update, { id: record.id, patch: { name: "Mine" } }],
  [authoring.preview, { id: record.id, input: "Example" }],
  [authoring.delete, { id: record.id }],
  [authoring.addSample, { id: record.id, input: "Example" }],
  [authoring.removeSample, { id: record.id, sample_id: sampleId }],
] as const;

// Coordinator ruling on D-16 (2026-12-04): removing publication does not change who can make a rule take effect. Saving a draft and
// publishing had the same callers and permissions; this table fixes them so a later change to who may edit rules is a visible one.
test("D-16 the callers of rule editing are the ones that could save and publish before: no plugin delete, no workflow delete, one permission", () => {
  const offered = Object.fromEntries(Object.values(authoring).map(action => [action.capability_id,
    [action.action.audiences.join(","), action.action.permissions.join(","), action.action.effect]]));
  assert.deepEqual(offered, {
    "functions.authoring.list": ["user,agent,workflow,mcp,plugin", "functions:manage", "read"],
    "functions.authoring.get": ["user,agent,workflow,mcp,plugin", "functions:manage", "read"],
    "functions.authoring.create": ["user,agent,workflow,mcp,plugin", "functions:manage", "local_write"],
    "functions.authoring.update": ["user,agent,workflow,mcp,plugin", "functions:manage", "local_write"],
    "functions.authoring.restore": ["user,agent,mcp", "functions:manage", "local_write"],
    "functions.authoring.preview": ["user,agent,workflow,mcp,plugin", "functions:manage,functions:invoke", "local_write"],
    "functions.authoring.delete": ["user,agent,mcp", "functions:manage", "local_write"],
    "functions.authoring.sample.add": ["user,agent,workflow,mcp", "functions:manage", "local_write"],
    "functions.authoring.sample.remove": ["user,agent,mcp", "functions:manage", "local_write"],
  });
});

// The other half of the same ruling: a caller that was not granted rule editing still cannot save, so dropping publication made no
// caller able to put a rule into effect. An assistant round is built with no permissions; an ungranted task, workflow or MCP client holds
// only what it was given. A plugin here works in no space, so the personal space's rule editing refuses it (batch 113 P3, ruling 2); one the
// personal space enabled is allowed by that space's default, and the person's refusal still stops it (functions-authoring-actions).
test("D-16 an assistant round and every ungranted caller are refused each editing action, and nothing changes or is tried", async t => {
  const { rules, invoke, rule, trials } = await fixture(t, "ungranted");
  const record = rules.addSample(rule().id, { input: "Kept" }), before = rules.get(record.id);
  const create = [authoring.create, { primitive: "noul", name: "New" }] as const;
  for (const audience of [...AI, "workflow", "plugin"] as const) for (const permissions of [[], ["functions:invoke"]]) {
    for (const [action, input] of [create, ...editingActions(record, record.samples[0]!.id)]) {
      if (!action.action.audiences.includes(audience)) continue;
      await assert.rejects(invoke(action, input, audience, "owner", null, permissions), { code: audience === "plugin" ? "actions.plugin_permission" : "actions.forbidden" }, `${action.capability_id} ${audience} ${permissions}`);
    }
  }
  assert.deepEqual(rules.list(), [before]);
  assert.equal(trials(), 0);
});

test("D-16 every caller allowed to edit saves without a version and the last save wins; a stray version field is not part of the contract", async t => {
  const { rules, invoke, rule, trials } = await fixture(t, "save");
  const record = rule();
  for (const audience of [...AI, "user", "workflow", "plugin"] as const) {
    const saved = await invoke(authoring.update, { id: record.id, patch: { name: `By ${audience}` } }, audience);
    assert.equal(saved.name, `By ${audience}`, audience);
    assert.deepEqual(rules.get(record.id), saved, audience);
  }
  // A caller still holding an old read does not hold up a save: the field is dropped and the save lands.
  const later = await invoke(authoring.update, { id: record.id, expected_updated_at: record.updated_at, patch: { name: "Last" } });
  assert.equal(later.name, "Last");
  assert.ok(later.updated_at > record.updated_at);
  assert.equal(trials(), 0);
});

test("D-16 update takes a patch, and null or empty fields are refused with nothing changed", async t => {
  const { rules, invoke, rule } = await fixture(t, "shape");
  const record = rule(), before = rules.get(record.id);
  await assert.rejects(invoke(authoring.update, { id: record.id }), { code: "actions.input_invalid" });
  for (const audience of [...AI, "user"] as const) for (const [action, input] of editingActions(record)) {
    await assert.rejects(invoke(action, { ...input, id: "" }, audience), { code: "actions.input_invalid" }, `${action.capability_id} ${audience}`);
    await assert.rejects(invoke(action, { ...input, id: null }, audience), { code: "actions.input_invalid" }, `${action.capability_id} ${audience}`);
  }
  assert.deepEqual(rules.get(record.id), before);
});

test("a rule's creation, save and sample are each undone by what the command declares, and refused once it was saved again", async t => {
  const { rules, service } = await fixture(t, "save-undo"), call = (action: ActionDefinition, input: unknown) => service.invoke(caller("user"), action, input) as Promise<{ function: JudgmentRuleRecord }>;
  const undo = (made: ActionDefinition, target: ActionDefinition, output: unknown) => call(target, undoInput(made, target, output));
  const created = await call(authoring.create, { primitive: "noul", name: "Fresh" }), id = created.function.id;
  const written = await call(authoring.update, { id, patch: { instructions: "Decide", criteria } });
  await assert.rejects(undo(authoring.create, authoring.delete, created), { code: "functions.conflict" });
  // Back to a rule that cannot evaluate yet: an edit may not do that, the undo of the save that completed it does.
  const undone = (await undo(authoring.update, authoring.restore, written)).function;
  assert.deepEqual([undone.instructions, undone.name, undone.config_hash], ["", "Fresh", created.function.config_hash]);
  const renamed = await call(authoring.update, { id, patch: { name: "Renamed" } });
  rules.update(id, { name: "Later" });
  await assert.rejects(undo(authoring.update, authoring.restore, renamed), { code: "functions.conflict" });
  assert.equal(rules.get(id).name, "Later");
  await undo(authoring.addSample, authoring.removeSample, await call(authoring.addSample, { id, input: "Example" }));
  assert.deepEqual(rules.get(id).samples, []);
  const other = await call(authoring.create, { primitive: "noul", name: "Other" });
  await undo(authoring.create, authoring.delete, other);
  assert.throws(() => rules.get(other.function.id), { code: "functions.not_found" });
});

test("D-16 a workflow does not reach delete or sample removal; a rule that is gone answers not_found to every action", async t => {
  const { rules, invoke, rule } = await fixture(t, "unreachable");
  const record = rules.addSample(rule().id, { input: "Kept" }), before = rules.get(record.id);
  for (const action of [authoring.delete, authoring.removeSample])
    await assert.rejects(invoke(action, { id: record.id, sample_id: record.samples[0]!.id }, "workflow"), { code: "actions.forbidden" }, action.capability_id);
  assert.deepEqual(rules.get(record.id), before);
  for (const [action, input] of editingActions({ ...record, id: "no-such-rule" }))
    await assert.rejects(invoke(action, input), { code: "functions.not_found" }, action.capability_id);
});

// Coordinator ruling on undo (2026-12-04): actions and the places a rule is used find a rule by its key, so undoing a delete is saving the same
// content again under the same key. Create takes no id from outside; judgment history links by key and content hash, not by rule id.
test("D-16 undo is create with the deleted rule's content: same key, new id, samples kept, no trial; a key in use is refused", async t => {
  const { rules, invoke, rule, service } = await fixture(t, "undo");
  const record = rules.addSample(rule().id, { input: "Kept" });
  const gone = await invoke(authoring.delete, { id: record.id });
  assert.deepEqual(gone, record, "the delete returns the whole rule");
  // The undo each command declares, read from its own answer, takes it back.
  const undone = await invoke(authoring.create, undoInput(authoring.delete, authoring.create, { function: gone }));
  assert.deepEqual([undone.function_key, undone.samples], [record.function_key, record.samples]);
  const sample = undone.samples[0]!, without = await service.invoke(caller("user"), authoring.removeSample, { id: undone.id, sample_id: sample.id }) as { function: JudgmentRuleRecord; removed: { input: string; label: string } };
  assert.deepEqual(without.function.samples, []);
  const kept = await invoke(authoring.addSample, undoInput(authoring.removeSample, authoring.addSample, without));
  assert.deepEqual(kept.samples.map(({ input, label }) => ({ input, label })), [{ input: sample.input, label: sample.label }]);
  rules.delete(undone.id);
  const { id: _id, config_hash: _hash, last_preview: _trial, updated_at: _at, created_at: _created, samples, ...definition } = gone;
  for (const audience of [...AI, "user"] as const) {
    const again = await invoke(authoring.create, { definition, samples }, audience);
    assert.equal(again.function_key, record.function_key);
    assert.notEqual(again.id, record.id);
    assert.equal(again.config_hash, record.config_hash, "the same content is the same rule to whatever judged with it");
    assert.deepEqual(again.samples, record.samples);
    assert.equal(again.last_preview, null);
    // While the key is in use, saving it again is refused and the rule stays as it is.
    const kept = rules.get(again.id);
    await assert.rejects(invoke(authoring.create, { definition, samples }, audience), { code: "functions.key_conflict" });
    assert.deepEqual(rules.get(again.id), kept);
    rules.delete(again.id);
  }
  // A definition carries its own name, key and kind; samples come only with one.
  await assert.rejects(invoke(authoring.create, { definition, name: "Other" }), { code: "actions.input_invalid" });
  await assert.rejects(invoke(authoring.create, { samples }), { code: "actions.input_invalid" });
  assert.equal(rules.list().length, 0);
});

test("D-16 a trial is optional, and an edit during the model call means its result is returned but not kept on the rule", async t => {
  let during: (() => void) | undefined;
  const { rules, invoke, rule, trials } = await fixture(t, "preview", async () => { during?.(); });
  const record = rule();
  const kept = await invoke(authoring.preview, { id: record.id, input: "Example" });
  assert.equal(kept.last_preview?.input, "Example");
  assert.equal(kept.updated_at, record.updated_at, "a trial does not move the version");
  let latest!: JudgmentRuleRecord;
  during = () => { during = undefined; latest = rules.update(record.id, { instructions: "Changed during the call" }); };
  const answered = await invoke(authoring.preview, { id: record.id, input: "Second" });
  assert.equal(trials(), 2);
  assert.deepEqual(answered, latest, "the call returns the rule as it now is");
  assert.equal(rules.get(record.id).last_preview, null, "a trial of what the rule no longer says is not kept");
  // A rename leaves what the rule decides as it was, so the trial stays.
  const renamed = await invoke(authoring.preview, { id: record.id, input: "Third" });
  assert.equal(rules.update(record.id, { name: "Renamed" }).last_preview?.input, renamed.last_preview?.input);
});

test("AIC-15: a sample that is gone is sample_not_found, not the rule being gone", async t => {
  const { rules, invoke, rule } = await fixture(t, "sample");
  const record = rule(), before = rules.get(record.id);
  await assert.rejects(invoke(authoring.removeSample, { id: record.id, sample_id: "absent" }), (error: unknown) => {
    assert.ok(error instanceof ActionError); assert.equal(error.code, "functions.sample_not_found"); assert.equal(actionHttpStatus(error), 404); return true;
  });
  assert.deepEqual(rules.get(record.id), before);
});

test("AIC-08: the latest record is offered to a plugin page, under the same permission as the list it can already read", async t => {
  const { invoke, rule } = await fixture(t, "plugin-get");
  assert.ok(authoring.get.action.audiences.includes("plugin"));
  assert.deepEqual(authoring.get.action.permissions, authoring.list.action.permissions);
  const record = rule();
  assert.equal((await invoke(authoring.get, { id: record.id }, "plugin")).updated_at, record.updated_at);
});

test("W2-18-FUNCTION-CHOICE-01 raw out-of-enum answers cannot save a preview or persist a successful judgment", async () => {
  const home = await mkdtemp(join(tmpdir(), "function-choice-"));
  let choice: string | null = "outside", calls = 0;
  const service = createFunctionsService({ home, provider: createJudgmentProvider({ available: () => true, ask: async request => {
    calls++; return { model: "fixture-model", answers: { [Object.keys(request.questions)[0]!]: { choice } } };
  } }) });
  const owner: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["functions:invoke", "functions:manage"] };
  const refused = (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "functions.provider_failed";
  try {
    const draft = service.createChoice({ name: "Choice" });
    service.update(draft.id, { instructions: "Choose", criteria: [{ key: "yes", description: "Yes" }, { key: "no", description: "No" }] });
    const before = service.get(draft.id);
    await assert.rejects(service.preview(draft.id, "input"), refused);
    assert.deepEqual(service.get(draft.id), before);
    assert.deepEqual(service.listJudgments(), []);
    assert.equal(calls, 1, "a refused raw answer is not retried");
    choice = "yes"; await service.preview(draft.id, "valid");
    const record = service.get(draft.id), exact = ruleFunctionProvider(record, {
      modelAvailable: () => true, run: op => op(service),
    });
    const general = functionsActionProvider({ modelAvailable: () => true, read: op => op(service), run: op => op(service), holdEdit: () => () => true });
    const actions = new ActionService();
    const dispose = actions.registerProvider({ ...general, definitions: [...general.definitions, ...exact.definitions], handlers: [...general.handlers, ...exact.handlers] });
    try {
      choice = "outside";
      for (const [reference, input] of [[functionsActions.invoke, { function_key: record.function_key, input: "input" }],
        [exact.definitions[0]!, { content: "input" }]] as const) {
        await assert.rejects(actions.invoke(owner, reference, input), refused);
        assert.deepEqual(service.listJudgments(), [], "schema rejection must happen before the ok judgment write");
      }
      choice = null;
      assert.equal((await service.invoke(record.function_key, "uncertain")).status, "needs_review");
      choice = "no";
      const valid = await service.invoke(record.function_key, "valid");
      assert.equal(valid.status, "ok"); assert.equal(valid.data.choice, "no");
      assert.deepEqual(service.listJudgments().map(row => row.outcome).sort(), ["needs_review", "ok"]);
    } finally { dispose(); }
  } finally { service.close(); await rm(home, { recursive: true, force: true }); }
});
