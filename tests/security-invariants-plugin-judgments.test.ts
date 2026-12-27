import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ActionError, JUDGMENT_RESULT_TYPE, type ActionCallContext, type ActionDefinition, type ExactActionReference, type JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseDeclaration, PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginPlatform, DEMO_PROJECT_ID, HOME_DATABASE_TABLES, LocalProjectDatabase, partitionPluginScope, seedDemoBoard, withFunctionsService } from "@molis-ai/molis-work-app-local-host/testing";
import { ensureStorageSpace, forgetHomeProject } from "@molis-ai/molis-work-storage";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { askForRecord } from "@molis-ai/molis-work-plugin-sdk";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

// S-89: a plugin asks a judgment only for the uses its own Manifest declares, from inside its own running action, as that action's
// original caller; a stopped, revoked, cancelled or borrowed service answers nothing, and every check of the rule stays.
// S-90 (PG-032 P2): it reads and records the judgments of those uses only, in the project of the call, from a call that may write; the
// function key is the platform's; a cancelled, revoked or stopped call records nothing. The ledger is the Home's Functions library, so a
// row stays when the plugin's own project transaction rolls back.

const JU = "judgments:use", JR = "judgments:read", JW = "judgments:write";
const OTHER_PROJECT = "another-project";
const input = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] };
const answers = (keys: readonly string[]) => ({ type: "object", required: ["status", "suggested_behavior_ids"], properties: { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: keys } } } });
const judge = (capability_id: string, keys = ["keep", "skip"], over: Partial<ActionDefinition["action"]> = {}): ActionDefinition => ({ capability_id, operation: "command",
  action: { title: "判断", description: "判断一段文字", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp", "agent"], permissions: [], scheduling: "concurrent",
    subject_kinds: ["feedback", "feed_item"], input_schema: input, output_schema: answers(keys), output_type: JUDGMENT_RESULT_TYPE, ...over } });
const judgment = judge("judgments.ledger"), failing = judge("judgments.failing"), wider = judge("judgments.wider", ["keep", "delete-everything"]);
const guarded = judge("judgments.guarded", undefined, { permissions: ["judge:run"] }), otherAudience = judge("judgments.not-for-this-audience", undefined, { audiences: ["mcp"] });
const refTo = (definition: ActionDefinition): ExactActionReference => ({ capability_id: definition.capability_id, provider_id: "system-judgments" });
const judgmentRef = refTo(judgment);

type Step = "latest" | "record" | "revoked" | "cancelled" | "borrow" | "late" | "rollback" | "rules" | "describe" | "check" | "judge" | "judge-borrowed" | "ask-revoked";
interface StepInput { readonly step: Step; readonly use?: string; readonly kind?: string; readonly project?: string; readonly subject?: string; readonly forged?: string; readonly rule?: string }
interface ProbeOptions { readonly grants?: readonly string[]; readonly uses?: boolean; readonly useId?: string }

/** A plugin of the test: actions that make the call `step` names on its judgments, and a table of its own. */
function probe(short: string, options: ProbeOptions = {}) {
  const id = testPluginUuid(`com.example.${short}`), grants = options.grants ?? [JU, JR, JW], write = grants.includes(JW);
  const use: JudgmentUse = { use_id: options.useId ?? `${id}.arrived`, title: "到达", description: "处理到达的文字", trigger: "arrived", subject_kinds: ["feedback", "feed_item"],
    options: [{ key: "keep", title: "留下" }, { key: "skip", title: "跳过" }] };
  const state = { services: undefined as PluginHostServices | undefined, value: undefined as unknown, error: undefined as unknown, hook: () => {}, late: undefined as unknown };
  const define = (name: string, operation: "command" | "query", permissions: readonly string[], scheduling?: "concurrent"): ActionDefinition<StepInput, boolean> => ({
    capability_id: `${id}.${name}`, operation,
    action: { scope: "project", audiences: ["user"], permissions: [...permissions], subject_kinds: [], title: name, description: name, kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write",
      ...(scheduling ? { scheduling } : {}),
      input_schema: { type: "object", required: ["step"], properties: Object.fromEntries(["step", "use", "kind", "project", "subject", "forged", "rule"].map(name => [name, { type: "string" }])) },
      output_schema: { type: "boolean" } } });
  // `wait` declares the write permission, `bare` is concurrent without it, `serial` declares it but does not wait, `look` is a query.
  const wait = define("wait", "command", write ? [JW] : [], "concurrent"), bare = define("bare", "command", [], "concurrent");
  const serial = define("serial", "command", write ? [JW] : []), look = define("look", "query", []);
  const manifest: PluginManifest = { plugin_uuid: id, name: id,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", `${short}:read`, `${short}:write`, ...grants].map(permission => ({ permission, reason: "用自己声明的判断" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [wait, bare, serial, look],
    ...(options.uses ?? true ? { judgment_uses: [use] } : {}),
    databases: { partition: { version: 1, read_permission: `${short}:read`, write_permission: `${short}:write`,
      schema: `CREATE TABLE ${short}_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);` } satisfies PluginDatabaseDeclaration },
  };
  const record = (given: Pick<StepInput, "use" | "kind" | "project" | "subject" | "forged"> = {}) =>
    state.services!.judgments!.record({ function: judgmentRef, subject: { kind: given.kind ?? "feedback", id: given.subject ?? "subject-1", project_id: given.project ?? DEMO_PROJECT_ID },
      use_id: given.use ?? use.use_id, provenance: { slot_id: "slot", slot_revision: "r1", function: judgmentRef, subject_revision: "s1" },
      outcome: "ok", suggested_behavior_ids: [], error_code: null, ...(given.forged ? { function_key: given.forged } : {}) } as Parameters<NonNullable<PluginHostServices["judgments"]>["record"]>[0]);
  const attempt = (given: StepInput): unknown => {
    const judgments = state.services!.judgments!, use_id = given.use ?? use.use_id, rule = { capability_id: given.rule ?? judgment.capability_id, provider_id: "system-judgments" };
    switch (given.step) {
      case "latest": return judgments.latest(use_id);
      case "record": case "borrow": return record(given);
      case "revoked": case "cancelled": state.hook(); return record(given);
      // Past the end of this action, in the same asynchronous chain: the action's authority is gone.
      case "late": setTimeout(() => { try { record(given); state.late = "recorded"; } catch (error) { state.late = error; } }, 20); return "scheduled";
      case "rollback": return (async () => {
        const row = record(given);
        await state.services!.database!.transaction(tx => { tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, [given.subject!]); throw new Error("the plugin's own rows did not follow"); }).catch(() => {});
        return row;
      })();
      case "rules": return judgments.rules(use_id);
      case "describe": return judgments.describe(use_id, rule);
      case "check": return judgments.check(use_id, rule);
      case "judge": case "judge-borrowed": return judgments.judge({ use_id, rule, content: "hello" });
      case "ask-revoked": state.hook(); return judgments.rules(use_id);
    }
  };
  const handler = (definition: ActionDefinition<StepInput, boolean>) => ({ ...definition, handle: async (_caller: ActionCallContext, raw: unknown) => {
    try { state.value = await attempt(raw as StepInput); state.error = undefined; } catch (error) { state.value = undefined; state.error = error; }
    return true;
  } });
  const definition: PluginDefinition = { manifest, async start(context) {
    state.services = context.services;
    return { views: [], actions: [handler(wait), handler(bare), handler(serial), handler(look)] };
  } };
  return { id, short, use, definition, state, wait, bare, serial, look };
}

async function platform(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "plugin-judgments-")), file = partitionDatabasePath(home, DEMO_PROJECT_ID);
  mkdirSync(dirname(file), { recursive: true });
  ensureStorageSpace(home);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const artifacts = new ArtifactsModule(ports), processItems = new ProcessItemsModule(ports), ui = new UiHost();
  const platforms = new Map<string, ReturnType<typeof createPluginPlatform>>();
  const makePlatform = (item: Probe) => {
    const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
      artifacts, processItems, ui,
      privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
      home: testPluginPlatformHome(home, () => null),
      partitionScope: partitionPluginScope(home, DEMO_PROJECT_ID, item.id, item.id) });
    platforms.set(item.id, running);
    return running;
  };
  t.after(async () => {
    try {
      for (const running of platforms.values()) {
        await running.closeCoordination();
        for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
      }
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const main = probe("judgemain"), other = probe("judgeother"), readonly = probe("judgeread", { grants: [JR] });
  const ungranted = probe("judgeungranted", { grants: [] }), useless = probe("judgeuseless", { uses: false });
  const all = [main, other, readonly, ungranted, useless];
  for (const item of all) {
    const started = await makePlatform(item).start([{ definition: preinstalled(item.definition) }]);
    assert.deepEqual([...started.running], [item.id], JSON.stringify(started));
  }
  const evaluated: Array<{ caller: ActionCallContext; content: string }> = [];
  const gate = { hold: undefined as Promise<void> | undefined, entered: undefined as (() => void) | undefined };
  const definitions = [judgment, failing, wider, guarded, otherAudience];
  const removeJudgments = actions.registry.registerProvider({ provider: { provider_id: "system-judgments", title: "判断", kind: "system" }, definitions,
    handlers: definitions.map(definition => ({ ...definition, handle: async (caller: ActionCallContext, raw: unknown) => {
      if (definition === failing) throw new ActionError("actions.service_unavailable", "the judgment is down", { text_key: "" });
      evaluated.push({ caller, content: (raw as { content: string }).content });
      gate.entered?.(); await gate.hold;
      return { status: "ok", suggested_behavior_ids: ["keep"] };
    } })) });
  const ledger = () => withFunctionsService(home, service => service.listJudgments());
  // A row as some installation (or the Host, with none) left it in the ledger.
  const seed = (use: string, subject: string, project: string, outcome: "ok" | "needs_review" = "ok", install?: string) => withFunctionsService(home, service => service.recordUseJudgment({
    function_key: "seeded", subject: { kind: "feedback", id: subject, project_id: project }, use_id: use, outcome,
    suggested_behavior_ids: [], error_code: null, ...(install ? { install_id: install } : {}) }));
  const runtimeOf = (item: Probe) => platforms.get(item.id)!.runtime;
  const installOf = (item: Probe) => runtimeOf(item).list().find(entry => entry.plugin_id === item.id)!.install_id;
  const add = async (item: Probe) => {
    const running = makePlatform(item);
    const { install } = running.runtime.install({ definition: preinstalled(item.definition), deployment: "local", grants: item.definition.manifest.permissions.map(entry => entry.permission) });
    await running.runtime.start(install.install_id);
    return install.install_id;
  };
  const noted = (item: Probe, name: string) => {
    const path = partitionPluginScope(home, DEMO_PROJECT_ID, item.id, item.id).libraryPath();
    if (!existsSync(path)) return false;
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(`SELECT 1 FROM ${item.short}_notes WHERE text = ?`).get(name) !== undefined; } finally { db.close(); }
  };
  return { home, runtimeOf, registry: actions.registry, client: actions.client, main, other, readonly, ungranted, useless, evaluated, gate, removeJudgments, ledger, seed, noted, installOf, add };
}

type Env = Awaited<ReturnType<typeof platform>>;
type Probe = ReturnType<typeof probe>;

/** The original caller; `revoke` makes its last authority check fail from then on, `cancel` aborts its signal. */
function caller() {
  let refusal: ActionError | undefined;
  const controller = new AbortController();
  const context: ActionCallContext = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [JW, JR], signal: controller.signal,
    assert_authority_current: () => { controller.signal.throwIfAborted(); if (refusal) throw refusal; } };
  return { context, revoke: () => { refusal = new ActionError("actions.forbidden", "the caller was revoked", { text_key: "" }); }, cancel: () => controller.abort() };
}

/** Runs `step` inside an action of `item`, and gives what the ledger call returned or threw. */
async function inAction(env: Env, item: Probe, given: StepInput, which: "wait" | "bare" | "serial" | "look" = "wait", who = caller()) {
  item.state.hook = given.step === "cancelled" ? who.cancel : who.revoke; item.state.value = undefined; item.state.error = undefined;
  await env.client.invoke(who.context, item[which], given).catch(() => undefined);
  return { value: item.state.value, error: item.state.error as { code?: string; message?: string } | undefined };
}

const refused = (error: { code?: string; message?: string } | undefined, code: string, why?: RegExp) => error?.code === code && (why === undefined || why.test(error.message ?? ""));
function writeRefused(error: unknown, why: string) {
  assert.ok(error instanceof ActionError, why);
  assert.equal(error.code, "actions.forbidden", why);
  assert.equal(error.text_key, "common.error.forbidden", why);
}
const subjects = (env: Env, use: string) => env.ledger().filter(row => row.use_id === use).map(row => `${row.subject.project_id}/${row.subject.id}`).toSorted();

test("RAC-830 RAC-840 S-89 S-90 the service exists only for a plugin that declares a judgments permission and has uses of its own, and each part needs its own permission", async t => {
  const env = await platform(t);
  assert.ok(env.main.state.services!.judgments, "a plugin with the permissions and a use has it");
  assert.ok(env.readonly.state.services!.judgments, "judgments:read alone is enough to have it");
  assert.equal(env.ungranted.state.services!.judgments, undefined, "a use without any judgments permission has none");
  assert.equal(env.useless.state.services!.judgments, undefined, "judgments permissions without a use of its own give none");
  for (const step of ["record", "rules", "judge"] as const) assert.ok((await inAction(env, env.readonly, { step })).error, `a plugin that holds only judgments:read: ${step}`);
  assert.deepEqual([env.ledger(), env.evaluated], [[], []]);
});

test("RAC-831 S-89 a plugin lists, checks and asks the rules of its own use as the caller of its concurrent action, never as itself", async t => {
  const env = await platform(t), who = caller();
  const rules = (await inAction(env, env.main, { step: "rules" }, "wait", who)).value as Array<{ reference: ExactActionReference; fits: boolean }>;
  const fits = Object.fromEntries(rules.map(rule => [rule.reference.capability_id, rule.fits]));
  assert.equal(fits[judgment.capability_id], true); assert.equal(fits[wider.capability_id], false, "a judgment that may answer what the use never listed does not fit it");
  assert.equal(fits[otherAudience.capability_id], undefined, "one the caller cannot see is not listed");
  const asked = await inAction(env, env.main, { step: "judge" }, "wait", who);
  assert.deepEqual([asked.error, asked.value], [undefined, { status: "ok", suggested_behavior_ids: ["keep"] }]);
  const [{ caller: seen, content }] = env.evaluated as [typeof env.evaluated[number]];
  assert.equal(content, "hello"); assert.equal(seen.actor_id, "owner"); assert.equal(seen.delegated_by, env.main.id, "the call says which plugin asked");
  assert.deepEqual(seen.judgment_use, { use_id: env.main.use.use_id }, "and that it is a judgment, not the person's direct act");
  assert.deepEqual((await inAction(env, env.main, { step: "describe" })).value, { title: "判断", availability: { available: true } });
});

test("RAC-831 RAC-832 S-89 a use of another plugin, of the platform, or never declared is refused for every call", async t => {
  const env = await platform(t);
  for (const foreign of [env.other.use.use_id, "home.dock", `${env.main.id}.never-declared`]) for (const step of ["rules", "describe", "check", "judge", "latest", "record"] as const) {
    const { error, value } = await inAction(env, env.main, { step, use: foreign });
    assert.ok(refused(error, "plugin.judgment_use_not_declared"), `${step} ${foreign}: ${error?.code} ${error?.message}`); assert.equal(value, undefined);
  }
  assert.deepEqual([env.evaluated, env.ledger()], [[], []]);
});

test("RAC-833 S-89 outside an action, after a stop, or once the caller was revoked, nothing is answered", async t => {
  const env = await platform(t), kept = env.main.state.services!.judgments!, use_id = env.main.use.use_id;
  await assert.rejects(kept.rules(use_id), { code: "actions.forbidden" }, "outside every action there is no caller to act for");
  await assert.rejects(kept.judge({ use_id, rule: judgmentRef, content: "hello" }), { code: "actions.forbidden" });
  const revoked = await inAction(env, env.main, { step: "ask-revoked" });
  assert.ok(refused(revoked.error, "actions.forbidden", /the caller was revoked/u), `${revoked.error?.code} ${revoked.error?.message}`);
  await env.runtimeOf(env.main).stop(env.installOf(env.main));
  // A stopped activation's services do nothing for code it left running (BL-411).
  const after = await Promise.race([kept.rules(use_id).then(value => ({ value }), (error: unknown) => ({ error })), new Promise<"pending">(resolve => setTimeout(() => resolve("pending"), 200))]);
  assert.ok(after === "pending" || (after as { error?: ActionError }).error?.code === "actions.forbidden", JSON.stringify(after));
  assert.deepEqual(env.evaluated, []);
});

for (const change of ["revoke", "cancel", "stop", "withdraw"] as const) {
  test(`RAC-833 S-89 a caller, a plugin or a rule gone while the model answered (${change}) gets no answer and records nothing`, async t => {
    const env = await platform(t), who = caller(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    env.gate.hold = release.promise; env.gate.entered = () => entered.resolve();
    const pending = inAction(env, env.main, { step: "judge" }, "wait", who);
    await entered.promise;
    let stopping: Promise<unknown> | undefined;
    if (change === "revoke") who.revoke(); else if (change === "cancel") who.cancel(); else if (change === "withdraw") env.removeJudgments();
    else stopping = env.runtimeOf(env.main).stop(env.installOf(env.main));
    release.resolve();
    const outcome = await Promise.race([pending, new Promise<{ value: undefined }>(resolve => setTimeout(() => resolve({ value: undefined }), 500))]);
    await stopping;
    assert.equal(outcome.value, undefined);
    assert.deepEqual(env.ledger(), []);
  });
}

test("RAC-834 S-89 S-90 a service reached through one installation is refused inside another installation's action", async t => {
  const env = await platform(t);
  env.other.state.services = { ...env.other.state.services, judgments: env.main.state.services!.judgments } as PluginHostServices;
  for (const step of ["rules", "judge-borrowed", "borrow"] as const) {
    const borrowed = await inAction(env, env.other, { step, use: env.main.use.use_id, subject: "borrowed" });
    writeRefused(borrowed.error, step); assert.equal(borrowed.value, undefined);
  }
  assert.deepEqual([env.evaluated, env.ledger()], [[], []]);
  assert.equal((await inAction(env, env.main, { step: "judge" })).error, undefined, "the same service still works in its own installation");
});

test("RAC-835 S-89 the checks of the rule are the ones that apply to any caller: unknown, not fitting, not permitted and failed ones are refused as such", async t => {
  const env = await platform(t);
  const codeOf = async (step: Step, rule: ActionDefinition) => (await inAction(env, env.main, { step, rule: rule.capability_id })).error?.code;
  assert.equal(await codeOf("check", judge("judgments.nope")), "actions.judgment_incompatible");
  assert.equal(await codeOf("check", wider), "actions.judgment_incompatible");
  assert.equal(await codeOf("judge", wider), "actions.binding_invalid");
  assert.equal(await codeOf("check", otherAudience), "actions.judgment_incompatible", "the original caller's audience decides");
  assert.ok(await codeOf("judge", guarded), "a permission the original caller lacks is not lent by the plugin");
  assert.equal(await codeOf("judge", failing), "actions.service_unavailable");
  assert.deepEqual(env.evaluated, []);
});

test("RAC-836 S-89 asking waits for a model, so only a concurrent command may ask; a query may only read", async t => {
  const env = await platform(t);
  writeRefused((await inAction(env, env.main, { step: "judge" }, "serial")).error, "a serial action");
  writeRefused((await inAction(env, env.main, { step: "judge" }, "look")).error, "a query action");
  assert.deepEqual(env.evaluated, []);
  assert.equal((await inAction(env, env.main, { step: "rules" }, "look")).error, undefined, "a query may list the rules");
});

test("RAC-838 S-89 plugins may declare the same use id, and each reads and records only its own", async t => {
  const env = await platform(t);
  const twin = probe("judgetwin", { useId: env.main.use.use_id }); await env.add(twin);
  assert.equal((await inAction(env, twin, { step: "judge" })).error, undefined);
  assert.equal((await inAction(env, env.main, { step: "record", subject: "mine" })).error, undefined);
  assert.equal((await inAction(env, twin, { step: "record", subject: "theirs" })).error, undefined);
  const read = async (item: Probe) => ((await inAction(env, item, { step: "latest" })).value as Array<{ subject: { id: string } }>).map(row => row.subject.id);
  assert.deepEqual([await read(env.main), await read(twin)], [["mine"], ["theirs"]]);
});

test("askForRecord keeps a failed answer for a person to look at, and throws when the rule was never asked", async () => {
  const input = { use_id: "u", rule: judgmentRef, content: "hello" };
  const client = (over: Partial<NonNullable<PluginHostServices["judgments"]>>) => ({ availability: () => ({ available: true }), check: async () => {}, ...over }) as NonNullable<PluginHostServices["judgments"]>;
  const failure = (code: string) => async () => { throw new ActionError(code, "x", { text_key: "" }); };
  assert.deepEqual(await askForRecord(client({ judge: async () => ({ status: "ok", suggested_behavior_ids: ["keep"] }) }), input), { outcome: "ok", suggested_behavior_ids: ["keep"], error_code: null });
  assert.deepEqual(await askForRecord(client({ judge: failure("actions.service_unavailable") }), input), { outcome: "needs_review", suggested_behavior_ids: [], error_code: "actions.service_unavailable" });
  for (const code of ["actions.model_required", "actions.binding_invalid", "actions.judgment_deleted", "actions.cancelled"]) await assert.rejects(askForRecord(client({ judge: failure(code) }), input), { code });
  await assert.rejects(askForRecord(client({ availability: () => ({ available: false, code: "actions.model_required", reason: "none", text_key: "common.error.model-required" }), check: async () => assert.fail("no model is asked") }), input), { code: "actions.model_required" });
  await assert.rejects(askForRecord(client({ check: failure("actions.judgment_incompatible"), judge: async () => assert.fail("a rule that does not fit is not asked") }), input), { code: "actions.judgment_incompatible" });
});

test("RAC-841 S-90 latest returns only the newest judgment per subject of the plugin's own use in this project", async t => {
  const env = await platform(t);
  const use = env.main.use.use_id;
  const mine = env.installOf(env.main), theirs = env.installOf(env.other);
  env.seed(use, "a", DEMO_PROJECT_ID, "needs_review", mine); env.seed(use, "a", DEMO_PROJECT_ID, "ok", mine); env.seed(use, "b", DEMO_PROJECT_ID, "ok", mine);
  env.seed(use, "elsewhere", OTHER_PROJECT, "ok", mine); env.seed(env.other.use.use_id, "theirs", DEMO_PROJECT_ID, "ok", theirs);
  // The same use id and project, recorded by the Host and by another installation: not this plugin's rows.
  env.seed(use, "host-row", DEMO_PROJECT_ID); env.seed(use, "other-install", DEMO_PROJECT_ID, "ok", theirs);
  for (const which of ["wait", "bare", "serial", "look"] as const) {
    const { value, error } = await inAction(env, env.main, { step: "latest" }, which);
    assert.equal(error, undefined, `${which}: ${error?.message}`);
    const rows = value as { subject: { id: string }; outcome: string }[];
    assert.deepEqual(rows.map(row => row.subject.id).toSorted(), ["a", "b"], `${which}: no row of another project, of another plugin's use, of the Host or of another installation`);
    assert.equal(rows.find(row => row.subject.id === "a")!.outcome, "ok", `${which}: the newest of a subject`);
  }
  assert.deepEqual(env.main.state.services!.judgments!.latest(use).map(row => row.subject.id).toSorted(), ["a", "b"], "a read needs no running action");
  for (const foreign of [env.other.use.use_id, "home.dock", `${env.main.id}.never-declared`]) {
    const refusal = await inAction(env, env.main, { step: "latest", use: foreign });
    assert.ok(refused(refusal.error, "plugin.judgment_use_not_declared"), `${foreign}: ${refusal.error?.code} ${refusal.error?.message}`);
  }
});

test("RAC-842 S-90 record works from a concurrent action that declares judgments:write", async t => {
  const env = await platform(t);
  const { error } = await inAction(env, env.main, { step: "record", subject: "from-action" });
  assert.equal(error, undefined, String(error?.message));
  assert.deepEqual(subjects(env, env.main.use.use_id), [`${DEMO_PROJECT_ID}/from-action`]);
});

test("RAC-842 S-90 record is refused from a query, a serial or undeclaring action, a stray call and another installation's action", async t => {
  const env = await platform(t);
  for (const [which, subject, why] of [
    ["look", "q", "a query action"], ["serial", "s", "a serial action"], ["bare", "b", "a concurrent action that does not declare judgments:write"],
  ] as const) {
    const { error, value } = await inAction(env, env.main, { step: "record", subject }, which);
    writeRefused(error, why);
    assert.equal(value, undefined, why);
  }
  assert.throws(() => env.main.state.services!.judgments!.record({ function: judgmentRef, subject: { kind: "feedback", id: "stray", project_id: DEMO_PROJECT_ID }, use_id: env.main.use.use_id,
    provenance: { slot_id: "b", slot_revision: "r", function: judgmentRef, subject_revision: "s" }, outcome: "ok", suggested_behavior_ids: [], error_code: null }),
  { code: "actions.forbidden", text_key: "common.error.forbidden" }, "outside every call");
  env.other.state.services = { ...env.other.state.services, judgments: env.main.state.services!.judgments } as PluginHostServices;
  const borrowed = await inAction(env, env.other, { step: "borrow", use: env.main.use.use_id, subject: "borrowed" });
  assert.notEqual(env.main.id, env.other.id);
  assert.ok(borrowed.error instanceof ActionError);
  assert.equal(borrowed.error.code, "actions.forbidden");
  assert.equal(borrowed.error.text_key, "common.error.forbidden");
  assert.equal(borrowed.value, undefined);
  assert.deepEqual(env.ledger(), [], "none of them wrote a row");
  // A concurrent command with the grant can still record the same subject in this installation.
  assert.equal((await inAction(env, env.main, { step: "record", subject: "b" }, "wait")).error, undefined);
  assert.deepEqual(subjects(env, env.main.use.use_id), [`${DEMO_PROJECT_ID}/b`]);
});

test("RAC-843 S-90 record refuses a subject of another project, a kind the use does not declare and a use that is not the plugin's; the function key is the platform's", async t => {
  const env = await platform(t);
  const project = await inAction(env, env.main, { step: "record", project: OTHER_PROJECT });
  assert.ok(refused(project.error, "actions.scope_mismatch"), `${project.error?.code} ${project.error?.message}`);
  const kind = await inAction(env, env.main, { step: "record", kind: "goal" });
  writeRefused(kind.error, "the use does not declare this subject kind");
  for (const foreign of [env.other.use.use_id, "home.dock"]) {
    const undeclared = await inAction(env, env.main, { step: "record", use: foreign });
    assert.ok(refused(undeclared.error, "plugin.judgment_use_not_declared"), `${foreign}: ${undeclared.error?.code} ${undeclared.error?.message}`);
  }
  assert.deepEqual(env.ledger(), [], "each refusal wrote nothing");
  const accepted = await inAction(env, env.main, { step: "record", forged: "forged-key" });
  assert.equal(accepted.error, undefined, String(accepted.error?.message));
  const [row] = env.ledger();
  assert.equal(row!.function_key, judgment.capability_id, "the key comes from the function the plugin names, not from the input");
  assert.equal(row!.function_config_hash, null, "a judgment action that is not a rule of this Home names no rule content");
  assert.equal(row!.subject.project_id, DEMO_PROJECT_ID);
});

test("RAC-844 S-90 a revoked or cancelled caller records nothing, and neither does a stopped installation or an action that already ended", async t => {
  const env = await platform(t);
  const revoked = await inAction(env, env.main, { step: "revoked", subject: "revoked" });
  assert.ok(refused(revoked.error, "actions.forbidden", /the caller was revoked/), `${revoked.error?.code} ${revoked.error?.message}`);
  const cancelled = await inAction(env, env.main, { step: "cancelled", subject: "cancelled" });
  assert.ok(cancelled.error, "a cancelled call is refused");
  await inAction(env, env.main, { step: "late", subject: "late" });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.ok(env.main.state.late instanceof ActionError, `a write after the action ended: ${String((env.main.state.late as Error)?.message)}`);
  const kept = env.main.state.services!.judgments!;
  const install = env.runtimeOf(env.main).list().find(item => item.plugin_id === env.main.id)!;
  await env.runtimeOf(env.main).stop(install.install_id);
  // Code a stopped activation left running outside every call is refused without a throw (BL-411): a synchronous method gives nothing back.
  assert.equal(kept.record({ function: judgmentRef, subject: { kind: "feedback", id: "after-stop", project_id: DEMO_PROJECT_ID }, use_id: env.main.use.use_id,
    provenance: { slot_id: "b", slot_revision: "r", function: judgmentRef, subject_revision: "s" }, outcome: "ok", suggested_behavior_ids: [], error_code: null }), undefined);
  assert.equal(kept.latest(env.main.use.use_id), undefined);
  assert.deepEqual(env.ledger(), [], "no row, and no failure row either");
});

test("RAC-845 S-90 the ledger row is in the Home's Functions library and stays when the plugin's own project transaction rolls back", async t => {
  const env = await platform(t);
  const { value } = await inAction(env, env.main, { step: "rollback", subject: "rolled-back" });
  assert.ok((value as { judgment_id: string }).judgment_id, "the record call returned its row");
  assert.deepEqual(subjects(env, env.main.use.use_id), [`${DEMO_PROJECT_ID}/rolled-back`], "the ledger row is committed on its own");
  // The orphan is not harmless (R-60): Feed adopts one while the slot, the rule and the message still hold (tests/feed-runtime-plugin.test.ts), so
  // `latest()` is no evidence that a plugin's own rows landed.
  assert.equal(env.noted(env.main, "rolled-back"), false, "the plugin's own row did not land: the two are not one transaction");
  assert.deepEqual(env.ledger()[0]!.provenance, { slot_id: "slot", slot_revision: "r1", function: judgmentRef, subject_revision: "s1" }, "the row carries the provenance a later adoption rechecks");
});

test("RAC-850 S-90 a plugin that later declares the same use id reads none of the earlier plugin's judgments", async t => {
  const env = await platform(t);
  const use = env.main.use.use_id;
  const recorded = await inAction(env, env.main, { step: "record", subject: "mine" });
  assert.equal(recorded.error, undefined, String(recorded.error?.message));
  const before = env.installOf(env.main);
  await env.runtimeOf(env.main).stop(before);
  await env.runtimeOf(env.main).uninstall(before, { retain_private_data: true });
  const squatter = probe("judgesquat", { useId: use });
  await env.add(squatter);
  assert.equal(squatter.use.use_id, use, "the new plugin declares the very same use id");
  const look = await inAction(env, squatter, { step: "latest", use });
  assert.equal(look.error, undefined, String(look.error?.message));
  assert.deepEqual(look.value, [], "it reads none of the earlier plugin's rows");
  assert.deepEqual(subjects(env, use), [`${DEMO_PROJECT_ID}/mine`], "the earlier plugin's row is still in the ledger, kept with its data");
  const own = await inAction(env, squatter, { step: "record", subject: "squat" });
  assert.equal(own.error, undefined, String(own.error?.message));
  const again = await inAction(env, squatter, { step: "latest", use });
  assert.deepEqual((again.value as { subject: { id: string } }[]).map(row => row.subject.id), ["squat"], "it reads only what it recorded itself");
});

test("RAC-851 S-90 uninstalling the plugin deletes its judgments with its data, and keeping the data keeps them until the kept data is discarded", async t => {
  const env = await platform(t);
  const use = env.main.use.use_id, mine = env.installOf(env.main), theirs = env.installOf(env.other);
  await inAction(env, env.main, { step: "record", subject: "mine" });
  await inAction(env, env.other, { step: "record", subject: "theirs", use: env.other.use.use_id });
  env.seed(use, "host-row", DEMO_PROJECT_ID); env.seed(use, "elsewhere", OTHER_PROJECT, "ok", mine);
  const remaining = () => env.ledger().map(row => `${(row.use_id ?? "").split(".").pop()}/${row.subject.project_id}/${row.subject.id}`).toSorted();
  const all = [`arrived/${DEMO_PROJECT_ID}/host-row`, `arrived/${DEMO_PROJECT_ID}/mine`, `arrived/${DEMO_PROJECT_ID}/theirs`, `arrived/${OTHER_PROJECT}/elsewhere`].toSorted();
  assert.deepEqual(remaining(), all, "the ledger holds both plugins' rows, the Host's, and a row of the same installation in another project");
  // An uninstall that keeps the plugin's data keeps its judgments, and reinstalling the same UUID adopts them (decision 70; discard_kept_data removed in 60785c9499 / user 12-06 §5.4).
  await env.runtimeOf(env.main).stop(mine);
  await env.runtimeOf(env.main).uninstall(mine, { retain_private_data: true });
  assert.deepEqual(remaining(), all, "kept data keeps the rows");
  env.runtimeOf(env.main).install({ definition: preinstalled(env.main.definition), deployment: "local" });
  assert.deepEqual(remaining(), all, "reinstalling the same UUID adopts its retained judgments");
  // An uninstall that does not keep the data deletes this project's rows of that installation, not another project's, the Host's or another plugin's.
  await env.runtimeOf(env.other).stop(theirs);
  await env.runtimeOf(env.other).uninstall(theirs, { retain_private_data: false });
  assert.deepEqual(remaining(), all.filter(row => !row.endsWith("/theirs")), "the plugin's rows are deleted with its data");
});

test("RAC-846 S-90 deleting the project clears its judgments from the ledger and leaves other projects' alone", async t => {
  const env = await platform(t);
  await inAction(env, env.main, { step: "record", subject: "gone" });
  env.seed(env.main.use.use_id, "stays", OTHER_PROJECT);
  assert.equal(env.main.state.services!.judgments!.latest(env.main.use.use_id).length, 1);
  const tables = HOME_DATABASE_TABLES.find(item => item.owner === "modules/judgment-rules");
  assert.ok(tables?.forgetProject, "the Host lists the judgment tables with their project deletion");
  forgetHomeProject(env.home, tables, DEMO_PROJECT_ID);
  assert.deepEqual(env.main.state.services!.judgments!.latest(env.main.use.use_id), []);
  assert.deepEqual(subjects(env, env.main.use.use_id), [`${OTHER_PROJECT}/stays`]);
});
