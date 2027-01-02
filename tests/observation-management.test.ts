import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { CLEANUP_BATCH_ROWS, enforceDiskCap, measureStoredBytes } from "../horizontal/observation/dist/cleanup.js";
import { readStoredSettings } from "../horizontal/observation/dist/management-state.js";
import { RECORD_ROW_BYTES_SQL } from "../horizontal/observation/dist/queries.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationCleanupPreview, type ObservationCleanupResult, type ObservationCleanupScopeInput } from "@molis-ai/molis-work-contracts/services/observation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { TODO_PLUGIN_ID, todoActions } from "@molis-ai/molis-work-plugin-todo";
import {
  ObservationLayer,
  observationKeys,
  readCoverageGaps,
  readRecords,
  RETENTION_KEY, retentionActions,
  withObservationSource,
  type ExitAction,
  type ExitObservation,
  type ObservationEnvironment,
} from "@molis-ai/molis-work-service-observation";
import { openTestHome } from "./fixtures/test-home.js";
import { observationBlock, withHoldTables } from "./fixtures/observation-block.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

function memorySecrets() {
  const values = new Map<string, string>();
  return {
    values,
    get: (key: string) => values.get(key) ?? null,
    createIfAbsent: (key: string, value: string) => {
      if (values.has(key)) return false;
      values.set(key, value);
      return true;
    },
  };
}

function createFixture(
  t: test.TestContext,
  options: { flushDelayMs?: number; now?: () => Date; platformVersion?: string; demoProjects?: readonly string[]; readableProjects?: () => Promise<string[]>; resolveSubject?: ObservationEnvironment["resolveSubject"] } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "observation-mgmt-"));
  const secrets = memorySecrets();
  let currentNow = options.now ?? (() => new Date("2026-11-14T12:00:00.000Z"));
  let currentVersion = options.platformVersion ?? "0.29.0";
  const projects = new Set(["p1", "p2"]);
  const demoProjects = new Set(options.demoProjects ?? []);
  const env: ObservationEnvironment = {
    get platformVersion() { return currentVersion; },
    now: () => currentNow(),
    projectClass: id => (demoProjects.has(id) || projects.has(id) ? "user" : undefined),
    readableProjects: options.readableProjects ?? (async () => [...projects, ...demoProjects]),
    ...(options.resolveSubject ? { resolveSubject: options.resolveSubject } : {}),
  } as ObservationEnvironment;

  let layer: ObservationLayer | undefined;
  // the Host's permission service as it answers inside one space (113 P 0a PW-6)
  let service = typedActionClient(new ActionService(undefined, { pluginPermits: permitsInOneSpace, observed: (caller, action, value) => layer?.observed(caller, action, value) }));
  const mount = () => {
    layer = new ObservationLayer({ home, env, keys: has => observationKeys(secrets, has), flushDelayMs: options.flushDelayMs ?? 5 });
    const bound = layer.actions(() => {});
    service = typedActionClient(new ActionService(undefined, { pluginPermits: permitsInOneSpace, observed: (caller, action, value) => layer?.observed(caller, action, value) }));
    service.registerProvider({
      provider: { provider_id: "system.observation", title: "工作记录", kind: "system" },
      definitions: bound.definitions,
      handlers: bound.handlers,
    });
    return layer;
  };
  mount();
  t.after(() => {
    layer?.close();
    rmSync(home, { recursive: true, force: true });
  });

  async function changePreference(key: string, value: string | number) {
    const caller = person(), { values: [current] } = await service.invoke(caller, retentionActions.read, { keys: [key] });
    assert.ok(current);
    await service.invoke(caller, retentionActions.write, { key, layer: "personal", change: { set: typeof value === "number" ? { bytes: value } : value },
      expected_revision: current.revision, request_id: crypto.randomUUID() });
    return service.invoke(caller, observationActions.settingsGet, {});
  }
  return {
    changePreference,
    home,
    secrets,
    projects,
    get layer() { return layer!; },
    get service() { return service; },
    setNow: (fn: () => Date) => { currentNow = fn; },
    setVersion: (version: string) => { currentVersion = version; },
    reopen: () => {
      layer?.close();
      return mount();
    },
    db: observationBlock(t, home, () => layer!),
  };
}

const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user", principal: { kind: "human", entry: "workbench" },
  project_id: "p1",
  permissions: [],
  ...extra,
});

const agent = (extra: Partial<ActionCallContext> = {}): ActionCallContext => person({
  actor_id: "agent:worker",
  audience: "agent", principal: { kind: "assistant" },
  ...extra,
});

const pluginCaller = (plugin_id: string, install_id: string, extra: Partial<ActionCallContext> = {}): ActionCallContext => person({
  actor_id: `plugin:${plugin_id}`,
  audience: "plugin", principal: { kind: "plugin", plugin_uuid: { plugin_id, install_id, actor_id: `plugin:${plugin_id}`, project_id: "p1", declaration: { manifest: {} as never }, assertActive: () => {} }.plugin_id },
  host_plugin: { plugin_id, install_id, actor_id: `plugin:${plugin_id}`, project_id: "p1", declaration: { manifest: {} as never }, assertActive: () => {} },
  ...extra,
});

const writeAction: ExitAction = { capability_id: "notes.save", provider_id: "notes-install", operation: "command" };
const systemWriteAction: ExitAction = { capability_id: "mcp.grant", provider_id: "system.mcp", operation: "command" };
const readAction: ExitAction = { capability_id: "notes.list", provider_id: "notes-install", operation: "query" };
const exitDone = (startedAt: number, endedAt: number, input: unknown, result: unknown, extra: Partial<ExitObservation> = {}): ExitObservation => ({
  invocation_id: `inv-${Math.random().toString(36).slice(2)}`,
  started_at: startedAt,
  ended_at: endedAt,
  handler_started: true,
  input,
  result,
  outcome: { ok: true },
  aborted: false,
  ...extra,
});

test("ARCV-09 record queries include queued work while preference reads leave the queue alone", async t => {
  const f = createFixture(t, { flushDelayMs: 60_000 });
  const clock = Date.parse("2026-11-14T12:00:00.000Z");
  const callId = "queued-for-query";
  f.layer.observed(agent({ call_id: callId }), writeAction, exitDone(clock - 5, clock, {}, {}));

  await f.service.invoke(person(), retentionActions.read, { keys: [RETENTION_KEY] });
  const stored = () => f.db().prepare("SELECT COUNT(*) AS n FROM records WHERE call_id = ?").get(callId)?.n;
  assert.equal(stored(), 0);

  const result = await bindActionClient(f.service, person).invoke(observationActions.recordsQuery, { call_id: callId });
  assert.deepEqual(result.records.map(record => record.work.call_id), [callId]);
  assert.equal(stored(), 1);
});

test("ARCV-09 record, management and hold actions report an unavailable observation store", async t => {
  const f = createFixture(t);
  writeFileSync(join(f.home, "observation"), "a file blocks the store directory");
  const unavailable = { code: "observation.store_unavailable", kind: "unavailable" };
  await assert.rejects(f.service.invoke(person(), observationActions.recordsQuery, {}), unavailable);
  await assert.rejects(f.service.invoke(person(), observationActions.settingsGet, {}), unavailable);
  await assert.rejects(f.service.invoke(person(), observationActions.holdsList, {}), unavailable);
  await assert.rejects(f.service.invoke(person(), retentionActions.read, { keys: [RETENTION_KEY] }), unavailable);
  assert.equal(f.layer.sweepRetention(), null);
});

test("ONB-22/30 OCL-12: adopting retention commits cleanup and receipt together, and undo preserves the actual remaining records", async t => {
  const f = createFixture(t);
  const user = () => bindActionClient(f.service, person);
  const read = async () => (await user().invoke(retentionActions.read, { keys: [RETENTION_KEY] })).values[0]!;
  // Retention and the space reminder have one way in, the versioned write: the recorder's own switches take neither.
  assert.deepEqual(Object.keys((observationActions.settingsSet.action.input_schema as { properties: object }).properties), ["paused", "uses"]);
  await f.service.invoke(person(), observationActions.settingsSet, { uses: { export: true }, space_reminder_bytes: 1000 } as never);
  assert.equal((await f.service.invoke(person(), observationActions.settingsGet, {})).space_reminder_bytes, null);
  await f.changePreference("observation.space_reminder", 1000);
  const initial = await read();
  assert.ok(initial.state === "ok" && initial.source === "provider_default");
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.older", outcome: "succeeded", occurred_at: "2026-10-01T12:00:00.000Z" }],
  });
  f.layer.flush();
  const write = { key: RETENTION_KEY, layer: "personal" as const, expected_revision: initial.revision, request_id: "scene-retention", change: { set: "30" } };
  f.db().exec("CREATE TRIGGER refuse_retention_receipt BEFORE INSERT ON writer_state WHEN NEW.key LIKE 'settings.receipt:%' BEGIN SELECT RAISE(ABORT,'simulated storage failure'); END");
  await assert.rejects(user().invoke(retentionActions.write, write), { code: "ERR_SQLITE_ERROR", errcode: 1811 });
  assert.deepEqual(await read(), initial);
  assert.ok(readRecords(f.db()).some(r => r.fact === "notes.older"), "cleanup rolled back with the unsuccessful receipt");
  f.db().exec("DROP TRIGGER refuse_retention_receipt");
  const saved = await user().invoke(retentionActions.write, write);
  assert.equal(readRecords(f.db()).some(r => r.fact === "notes.older"), false);
  f.reopen();
  assert.deepEqual(await f.service.invoke(person({ project_id: null }), retentionActions.write, write), saved);
  const restored = (await user().invoke(retentionActions.write, { ...write, request_id: "undo-retention",
    expected_revision: saved.values[0]!.revision, change: { inherit: true } })).values[0]!;
  assert.ok(restored.state === "ok" && restored.source === "provider_default" && restored.value === "90");
  assert.equal(readRecords(f.db()).some(r => r.fact === "notes.older"), false);
});

test("ONB-22/30 OCL-15: adopting a space reminder preserves records and an intervening manual choice", async t => {
  const f = createFixture(t);
  const key = "observation.space_reminder";
  const user = () => bindActionClient(f.service, person);
  const read = async () => (await user().invoke(retentionActions.read, { keys: [key] })).values[0]!;
  const before = await read();
  assert.ok(before.state === "ok" && before.source === "provider_default");
  await f.changePreference("observation.retention", "manual");
  assert.deepEqual(await read(), before, "retention has its own revision");
  const request = { key, layer: "personal" as const, expected_revision: before.revision, request_id: "warn-now",
    change: { set: { bytes: 0 } }, recovery: { previous: { inherit: true as const } } };
  const saved = await user().invoke(retentionActions.write, request);
  assert.deepEqual(saved.previous, { inherit: true });
  assert.equal((await user().invoke(observationActions.spaceGet, {})).reminder_status, "exceeded");
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.kept", outcome: "succeeded" }],
  });
  f.layer.flush();
  await f.changePreference("observation.space_reminder", 9999);
  f.reopen();
  assert.deepEqual(await user().invoke(retentionActions.write, request), saved);
  // Explicit adoption undo (`recovery.undo_of`) still refuses to overwrite an intervening manual choice.
  await assert.rejects(user().invoke(retentionActions.write, { ...request, request_id: "undo-space",
    expected_revision: saved.values[0]!.revision, change: { inherit: true }, recovery: { undo_of: "warn-now" } }), { kind: "conflict" });
  const manual = await read();
  assert.ok(manual.state === "ok" && manual.source === "personal");
  assert.deepEqual(manual.value, { bytes: 9999 });
  assert.ok(readRecords(f.db()).some(r => r.fact === "notes.kept"));
  // A direct user save (without recovery) commits last-write-wins even with a stale expected_revision and returns previous for undo.
  const cleared = await user().invoke(retentionActions.write, { key, layer: "personal" as const, request_id: "clear-space",
    expected_revision: saved.values[0]!.revision, change: { inherit: true } });
  assert.deepEqual(cleared.previous, { set: { bytes: 9999 } });
  assert.equal((await user().invoke(observationActions.spaceGet, {})).reminder_status, "none");
});

test("OCL-01 OCL-02 OCL-04 OCL-06 OCL-14: records.query filters by work, subject+version, platform_version, kinds and window, paginates cleanly and marks late, coalesced and clock_adjusted", async t => {
  let clockMs = Date.parse("2026-11-14T10:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(clockMs), platformVersion: "0.28.0" });

  // Coalesced reads under 0.28.0.
  f.layer.observed(agent({ call_id: "call-read" }), readAction, exitDone(clockMs - 10, clockMs, { q: "weekly" }, { items: [1] }));
  f.layer.observed(agent({ call_id: "call-read" }), readAction, exitDone(clockMs - 5, clockMs, { q: "weekly" }, { items: [1] }));
  f.layer.flush();

  // Switch platform version to 0.29.0 and write subject-versioned & AI records.
  f.setVersion("0.29.0");
  clockMs = Date.parse("2026-11-14T10:05:00.000Z");
  await f.service.invoke(
    pluginCaller("notes", "notes-install"),
    observationActions.report,
    {
      facts: [
        {
          fact: "notes.edited",
          outcome: "succeeded",
          occurred_at: "2026-11-14T10:05:00.000Z",
          work: { work_ref: "work-doc-1" },
          subjects: [{ kind: "page", id: "doc-1", version: 3 }],
          evidence: [{ role: "diff", ref: { kind: "owner", owner: "notes", id: "doc-1", version: 3 } }],
        },
        // Out-of-order / delayed arrival (>5s lag and earlier occurred_at than previous seq) + future-skewed clock adjusted by Host.
        {
          fact: "notes.synced",
          outcome: "succeeded",
          occurred_at: "2026-11-14T10:01:00.000Z",
          work: { work_ref: "work-doc-1" },
          subjects: [{ kind: "page", id: "doc-1", version: 4 }],
        },
        {
          fact: "notes.future_clock",
          outcome: "succeeded",
          occurred_at: "2099-01-01T00:00:00.000Z",
          work: { work_ref: "work-clock" },
        },
      ],
    },
  );
  const aiSink = f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", call_id: "call-ai-1" });
  aiSink.record({ fact: "agent.run", stage: "started", outcome: "succeeded", work: { run_id: "run-99" }, subjects: [{ kind: "agent_session", id: "sess-99" }] });

  // Filter by subject + version.
  const v3 = await f.service.invoke(person(), observationActions.recordsQuery, {
    use: "lookback",
    subject: { kind: "page", id: "doc-1", version: 3 },
  });
  assert.deepEqual(v3.records.map(r => r.fact), ["notes.edited"]);

  // Filter by work_ref and check `late` flag on the delayed / out-of-order record.
  const byWork = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", work_ref: "work-doc-1" });
  assert.deepEqual(byWork.records.map(r => [r.fact, r.late]), [
    ["notes.edited", false],
    ["notes.synced", true],
  ]);

  // Check `clock_adjusted` when reporter clock is far in the future.
  const clockAdjusted = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", work_ref: "work-clock" });
  assert.equal(clockAdjusted.records[0]?.clock_adjusted, true);

  // Filter by `kinds: ["ai"]` and `run_id`.
  const aiOnly = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", kinds: ["ai"], run_id: "run-99" });
  assert.deepEqual(aiOnly.records.map(r => [r.fact, r.kind]), [["agent.run", "ai"]]);

  // Filter by `platform_version` and check `coalesced`.
  const oldVer = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", platform_version: "0.28.0" });
  assert.equal(oldVer.records.length, 1);
  assert.equal(oldVer.records[0]?.coalesced?.count, 2);

  // Cursor pagination (`limit: 2`, `after_seq`) walks every matching record without duplicates or gaps.
  const allOnce = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", limit: 100 });
  const pagedIds: string[] = [];
  let afterSeq: number | undefined;
  for (let guard = 0; guard < 20; guard++) {
    const page = await f.service.invoke(person(), observationActions.recordsQuery, {
      use: "lookback",
      limit: 2,
      ...(afterSeq !== undefined ? { after_seq: afterSeq } : {}),
    });
    pagedIds.push(...page.records.map(r => r.record_id));
    if (!page.has_more) break;
    assert.equal(typeof page.next_seq, "number");
    afterSeq = page.next_seq ?? undefined;
  }
  assert.deepEqual(pagedIds, allOnce.records.map(r => r.record_id));
});

test("OCL-05: real Host resolves live, rewritten and deleted subjects on records.query and owner refs on evidence.get without copying plugin tables", { timeout: 120_000 }, async t => {
  const served = await openTestHome(t, { catalogPolicy: false });
  const project = await served.createProject("Subject resolution", [TODO_PLUGIN_ID]);
  const client = typedActionClient(served.host.actionClient(project.reference));
  const personCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: project.project_id,
    permissions: ["todo:read", "todo:write"],
  };
  const created = await client.invoke(personCaller, todoActions.create, { title: "核对工作记录对象引用" });
  const todoId = created.item.id;

  // Report a record carrying both a Todo subject (`todo_item`) and an `owner` evidence ref to that Todo (`owner: "todo_item"`).
  const layer = served.host.observation!.layer;
  layer.sink("assistant").bind({ kind: "background", entry: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id }).record({
    fact: "assistant.todo_linked",
    outcome: "succeeded",
    subjects: [{ kind: "todo_item", id: todoId, version: created.item.revision }],
    evidence: [{ role: "target", ref: { kind: "owner", owner: "todo_item", id: todoId, version: created.item.revision } }],
  });
  layer.flush();

  const resolvedBefore = await client.invoke(personCaller, observationActions.recordsQuery, {
    use: "lookback", fact: "assistant.todo_linked",
    subject: { kind: "todo_item", id: todoId },
    resolve_subjects: true,
  });
  assert.equal(resolvedBefore.records.length, 1);
  const ownerRecord = resolvedBefore.records[0]!;
  assert.equal(ownerRecord.subject_status?.find(item => item.kind === "todo_item" && item.id === todoId)?.status, "resolved");

  // An Agent caller without `todo:read` permission gets `unverified` (never fabricated `resolved` or `missing`).
  const unprivilegedAgent: ActionCallContext = {
    actor_id: "agent:no-todo-read",
    audience: "agent", principal: { kind: "assistant" },
    project_id: project.project_id,
    permissions: [],
  };
  const unverified = await client.invoke(unprivilegedAgent, observationActions.recordsQuery, {
    use: "assistant",
    subject: { kind: "todo_item", id: todoId },
    resolve_subjects: true,
  });
  assert.equal(unverified.records[0]?.subject_status?.find(item => item.kind === "todo_item" && item.id === todoId)?.status, "unverified");

  // `evidence.get` on the `owner` ref resolves `"resolved"` while the Todo exists.
  const ownerBefore = await client.invoke(personCaller, observationActions.evidenceGet, {
    use: "lookback",
    record_id: ownerRecord.record_id,
  });
  assert.equal(ownerBefore.items[0]?.status, "owner_ref");
  if (ownerBefore.items[0]?.status === "owner_ref") assert.equal(ownerBefore.items[0].owner_resolvable, "resolved");

  // Rewrite the Todo item: the recorded version is no longer the current revision. The owner reader cannot read the old version,
  // so neither call may report the current object as `"resolved"`; it must say it cannot verify it.
  const updated = await client.invoke(personCaller, todoActions.update, { id: todoId, expected_revision: created.item.revision, title: "改写后的标题" }) as { item: { revision: number } };
  assert.ok(updated.item.revision > created.item.revision, "the business object was rewritten");
  const resolvedAfterRewrite = await client.invoke(personCaller, observationActions.recordsQuery, {
    use: "lookback", fact: "assistant.todo_linked",
    subject: { kind: "todo_item", id: todoId },
    resolve_subjects: true,
  });
  assert.equal(resolvedAfterRewrite.records.length, 1, "rewriting the business object keeps the historical record");
  assert.equal(resolvedAfterRewrite.records[0]?.subject_status?.find(item => item.kind === "todo_item" && item.id === todoId)?.status, "unverified",
    "a rewritten object is not reported as the recorded version");

  const ownerAfterRewrite = await client.invoke(personCaller, observationActions.evidenceGet, {
    use: "lookback",
    record_id: ownerRecord.record_id,
  });
  assert.equal(ownerAfterRewrite.items[0]?.status, "owner_ref");
  if (ownerAfterRewrite.items[0]?.status === "owner_ref") assert.equal(ownerAfterRewrite.items[0].owner_resolvable, "unverified",
    "the recorded owner version is not replaced by the current revision");

  // Delete the Todo item; subsequent resolution reports `"missing"` on both `records.query` and `evidence.get`, while the history record itself remains!
  await client.invoke(personCaller, todoActions.remove, { id: todoId, expected_revision: updated.item.revision });
  const resolvedAfter = await client.invoke(personCaller, observationActions.recordsQuery, {
    use: "lookback", fact: "assistant.todo_linked",
    subject: { kind: "todo_item", id: todoId },
    resolve_subjects: true,
  });
  assert.equal(resolvedAfter.records.length, 1, "deleting the business object keeps the historical record");
  assert.equal(resolvedAfter.records[0]?.subject_status?.find(item => item.kind === "todo_item" && item.id === todoId)?.status, "missing");

  const ownerAfter = await client.invoke(personCaller, observationActions.evidenceGet, {
    use: "lookback",
    record_id: ownerRecord.record_id,
  });
  assert.equal(ownerAfter.items[0]?.status, "owner_ref");
  if (ownerAfter.items[0]?.status === "owner_ref") assert.equal(ownerAfter.items[0].owner_resolvable, "missing");
});

test("OCL-13: simulated, demo and replay records are excluded by default from assistant, evaluation and export, while lookback keeps them with their source class", async t => {
  const f = createFixture(t, { demoProjects: ["demo-p1"] });
  const at = Date.parse("2026-11-14T12:00:00.000Z");
  for (const sourceClass of ["trial", "replay", "system_check"] as const) {
    await withObservationSource(sourceClass, () => f.layer.observed(agent({ call_id: `call-${sourceClass}` }), writeAction, exitDone(at - 5, at, { body: sourceClass }, { ok: true })));
  }
  f.layer.observed(agent({ call_id: "call-real" }), writeAction, exitDone(at - 5, at, { body: "real" }, { ok: true }));
  await withObservationSource("demo" as never, () => f.layer.observed(agent({ call_id: "call-demo", project_id: "demo-p1" }), writeAction, exitDone(at - 5, at, { body: "demo" }, { ok: true })));
  f.layer.flush();
  await f.service.invoke(person(), observationActions.settingsSet, { uses: { export: true } });

  const assistant = await f.service.invoke(agent(), observationActions.recordsQuery, { use: "assistant" });
  assert.deepEqual(assistant.records.map(record => record.source_class), ["real"], "assistant sees only real work by default");

  const evaluation = await f.service.invoke(person(), observationActions.recordsQuery, { use: "evaluation" });
  assert.deepEqual(evaluation.records.map(record => record.source_class), ["real"], "evaluation sees only real work by default");

  const comparison = await f.service.invoke(person(), observationActions.recordsQuery, { use: "evaluation", source_classes: ["replay"] });
  assert.deepEqual(comparison.records.map(record => record.source_class), ["replay"], "an explicit source class still allows a replay comparison");

  const included = await f.service.invoke(person(), observationActions.recordsQuery, { use: "evaluation", include_simulated: true });
  assert.equal(included.records.length, 4, "an explicit include_simulated keeps every stored class");

  const exported = await f.service.invoke(person(), observationActions.recordsQuery, { use: "export" });
  assert.deepEqual(exported.records.map(record => record.source_class), ["real"], "export sees only real work by default");

  const lookback = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback" });
  assert.deepEqual(lookback.records.map(record => record.source_class).sort(), ["real", "replay", "system_check", "trial"],
    "the person's lookback keeps simulated records and their source class");

  const demoAssistant = await f.service.invoke(person({ project_id: "demo-p1" }), observationActions.recordsQuery, { use: "assistant", project_id: "demo-p1" });
  assert.deepEqual(demoAssistant.records, [], "a demo project's records are not assistant work by default");
  const demoLookback = await f.service.invoke(person({ project_id: "demo-p1" }), observationActions.recordsQuery, { use: "lookback", project_id: "demo-p1" });
  assert.deepEqual(demoLookback.records.map(record => record.source_class), ["demo"], "lookback keeps the demo class visible");
});

test("OCL-08: coverage.get merges declared plan with measured counts, scopes versions to project and distinguishes quiet windows from gaps", async t => {
  let clockMs = Date.parse("2026-11-14T08:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(clockMs), platformVersion: "0.28.0" });
  f.layer.observed(agent({ project_id: "p1" }), writeAction, exitDone(clockMs - 5, clockMs, { body: "p1-v28" }, { ok: true }));
  f.layer.flush();

  f.setVersion("0.29.0");
  clockMs = Date.parse("2026-11-14T09:00:00.000Z");
  f.layer.observed(agent({ project_id: "p2" }), writeAction, exitDone(clockMs - 5, clockMs, { body: "p2-v29" }, { ok: true }));
  await f.service.invoke(
    pluginCaller(PAGES_PLUGIN_ID, "pages-install", {
      project_id: "p2",
      host_plugin: { plugin_id: PAGES_PLUGIN_ID, install_id: "pages-install", actor_id: `plugin:${PAGES_PLUGIN_ID}`, project_id: "p2", declaration: { manifest: {} as never }, assertActive: () => {} },
    }),
    observationActions.report,
    { facts: [{ fact: `${PAGES_PLUGIN_ID}.saved`, outcome: "succeeded" }] },
  );
  f.layer.flush();

  const p1Coverage = await f.service.invoke(person({ project_id: "p1" }), observationActions.coverageGet, {
    use: "lookback",
    since: "2026-11-14T07:30:00.000Z",
    until: "2026-11-14T08:30:00.000Z",
  });
  assert.ok(p1Coverage.entries.some(entry => entry.fact === "action.call" && entry.state === "complete"));
  assert.deepEqual(p1Coverage.versions, ["0.28.0"], "project-scoped versions include only versions seen in p1");
  assert.equal(p1Coverage.activity_summary.has_records, true);
  assert.equal(p1Coverage.activity_summary.total_records >= 1, true);
  assert.equal(p1Coverage.activity_summary.has_gaps, false);

  // Quiet window with zero activity and zero gaps is distinguished cleanly.
  const quiet = await f.service.invoke(person({ project_id: "p1" }), observationActions.coverageGet, {
    use: "lookback",
    since: "2026-11-10T00:00:00.000Z",
    until: "2026-11-10T01:00:00.000Z",
  });
  assert.deepEqual(quiet.activity_summary, { has_records: false, total_records: 0, has_gaps: false });

  // `scope_filter` separates entry, plugin and flow groups, and plan entries carry complete / unavailable / not_applicable / by_rule states.
  const allCov = await f.service.invoke(person(), observationActions.coverageGet, { use: "lookback", all_projects: true });
  assert.ok(allCov.entries.some(entry => entry.state === "unavailable"), "declared unavailable entries included");
  assert.ok(allCov.entries.some(entry => entry.state === "not_applicable"), "declared not_applicable entries included");
  assert.ok(allCov.entries.some(entry => entry.state === "by_rule"), "declared by_rule entries included");
  assert.deepEqual([...allCov.versions].sort(), ["0.28.0", "0.29.0"], "all_projects includes both versions");

  for (const group of ["entry", "plugin", "flow"] as const) {
    const filtered = await f.service.invoke(person(), observationActions.coverageGet, { use: "lookback", all_projects: true, scope_filter: group });
    assert.ok(filtered.entries.length > 0 && filtered.entries.every(entry => entry.scope_group === group), `scope_filter=${group}`);
  }
});

test("OCL-09: pausing flushes prior records, drops new records without counting lost gaps, and resuming records a by_rule gap", async t => {
  let clockMs = Date.parse("2026-11-14T12:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(clockMs) });

  // Enqueue a record without manual flush right before pausing: pause must flush it first!
  f.layer.observed(agent(), writeAction, exitDone(clockMs - 5, clockMs, { step: "before-pause" }, { ok: true }));
  const pausedState = await f.service.invoke(person(), observationActions.settingsSet, { paused: true });
  assert.equal(pausedState.recording.state, "paused");
  assert.equal(pausedState.recording.paused_at, "2026-11-14T12:00:00.000Z");

  // Prior record survived; `recording.paused_at` is visible on `records.query` and `coverage.get`.
  const duringPauseQuery = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback" });
  assert.equal(duringPauseQuery.recording.state, "paused");
  assert.equal(duringPauseQuery.recording.paused_at, "2026-11-14T12:00:00.000Z");
  assert.ok(duringPauseQuery.records.some(r => r.fact === "action.call" && r.detail.action === "notes.save"));
  const duringPauseCov = await f.service.invoke(person(), observationActions.coverageGet, { use: "lookback" });
  assert.equal(duringPauseCov.recording.paused_at, "2026-11-14T12:00:00.000Z");

  // While paused: exit calls, service sink writes, AND plugin `observation.report@1` calls drop cleanly without recording `lost` gaps.
  clockMs = Date.parse("2026-11-14T12:10:00.000Z");
  f.layer.observed(agent(), writeAction, exitDone(clockMs - 5, clockMs, { step: "while-paused" }, { ok: true }));
  f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
    .record({ fact: "agent.run", stage: "started", outcome: "succeeded" });
  const reportWhilePaused = await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.while_paused", outcome: "succeeded" }],
  });
  assert.deepEqual(reportWhilePaused, { accepted: 0, rejected: [] });
  f.layer.flush();

  assert.ok(!readRecords(f.db(), { include_synthetic: true } as never).some(r => r.fact === "notes.while_paused" || r.fact === "agent.run"));
  assert.ok(!readCoverageGaps(f.db()).some(gap => gap.state === "lost"), "paused period never counts as lost");

  // Resume 30 minutes later: writes a single `by_rule` (`recording_paused`) gap and re-opens recording.
  clockMs = Date.parse("2026-11-14T12:30:00.000Z");
  const resumed = await f.service.invoke(person(), observationActions.settingsSet, { paused: false });
  assert.equal(resumed.recording.state, "recording");
  assert.equal(resumed.recording.paused_at, undefined);

  const gaps = readCoverageGaps(f.db()).filter(gap => gap.reason === "recording_paused");
  assert.equal(gaps.length, 1);
  assert.deepEqual([gaps[0]!.state, gaps[0]!.started_at, gaps[0]!.ended_at], ["by_rule", "2026-11-14T12:00:00.000Z", "2026-11-14T12:30:00.000Z"]);

  // Subsequent report works immediately.
  const afterResume = await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.after_resume", outcome: "succeeded" }],
  });
  assert.deepEqual(afterResume, { accepted: 1, rejected: [] });
  f.layer.flush();
  assert.ok(readRecords(f.db()).some(r => r.fact === "notes.after_resume"));
});

test("OCL-12 PWA-111 PWA-112: retention shortfalls are reported without silent extension, and manual/automatic cleanup deletes snapshots, records expired gap and keeps business objects", { timeout: 120_000 }, async t => {
  const clockMs = Date.parse("2026-11-14T12:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(clockMs) });

  const initial = await f.service.invoke(person(), observationActions.settingsGet, {});
  assert.equal(initial.retention.mode, "90");
  assert.equal(initial.retention.shortfall, true);
  assert.deepEqual(initial.retention.requirements.map(r => [r.consumer, r.need_days, r.kept]), [
    ["weekly_report", 7, true],
    ["cross_period_compare", 60, true],
    ["evaluation_samples", 120, false],
  ]);

  // Setting 30 days reports shortfalls (`kept: false`) for 60d and 120d without silently extending retention!
  const set30 = await f.changePreference("observation.retention", "30");
  assert.equal(set30.retention.mode, "30", "user's choice is kept verbatim, never silently lengthened");
  assert.equal(set30.retention.shortfall, true);
  assert.deepEqual(set30.retention.requirements.map(r => [r.consumer, r.kept]), [
    ["weekly_report", true],
    ["cross_period_compare", false],
    ["evaluation_samples", false],
  ]);
  const set90 = await f.changePreference("observation.retention", "90");
  assert.equal(set90.retention.shortfall, true);
  assert.deepEqual(set90.retention.requirements.map(r => [r.consumer, r.kept]), [
    ["weekly_report", true],
    ["cross_period_compare", true],
    ["evaluation_samples", false],
  ]);
  const setKeep = await f.changePreference("observation.retention", "keep");
  assert.equal(setKeep.retention.mode, "keep");
  assert.equal(setKeep.retention.shortfall, false);
  assert.deepEqual(setKeep.retention.requirements.map(r => [r.consumer, r.kept]), [
    ["weekly_report", true],
    ["cross_period_compare", true],
    ["evaluation_samples", true],
  ]);

  // Seed old (45 days ago) and recent (2 days ago) records, sharing one common snapshot and holding one old-only snapshot.
  const oldIso = "2026-09-30T12:00:00.000Z";
  const recentIso = "2026-11-12T12:00:00.000Z";
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [
      {
        fact: "notes.old_entry",
        outcome: "succeeded",
        occurred_at: oldIso,
        evidence: [
          { role: "unique_old", ref: { kind: "content", media_type: "text/plain", text: "ONLY_IN_OLD_RECORD" } },
          { role: "shared", ref: { kind: "content", media_type: "text/plain", text: "SHARED_ACROSS_RECORDS" } },
        ],
      },
      {
        fact: "notes.recent_entry",
        outcome: "succeeded",
        occurred_at: recentIso,
        evidence: [
          { role: "shared", ref: { kind: "content", media_type: "text/plain", text: "SHARED_ACROSS_RECORDS" } },
        ],
      },
    ],
  });
  f.layer.flush();
  const blobsBefore = (f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n;
  assert.equal(blobsBefore, 2, "unique_old + shared");

  // Preview manual cleanup before 2026-10-15.
  const cutoff = "2026-10-15T00:00:00.000Z";
  const preview = await f.service.invoke(person({ project_id: null }), observationActions.cleanupPreview, { time_range: "custom", before: cutoff });
  assert.ok(preview.matching_records >= 1);
  assert.equal(preview.unreferenced_snapshots, 1, "only the unreferenced unique_old blob will be freed; shared blob stays");
  assert.equal(preview.preserved.business_objects, true);
  assert.equal("pages_versions" in preview.preserved, false);
  assert.equal("saved_briefs" in preview.preserved, false);
  assert.equal(preview.impacts.some(item => item.impact === "timeline_expired_gap" && item.affected), true);

  // Apply manual cleanup.
  const applied = await f.service.invoke(person({ project_id: null }), observationActions.cleanupApply, { time_range: "custom", before: cutoff });
  assert.equal(applied.deleted_records, preview.matching_records);
  assert.equal(applied.deleted_snapshots, 1);
  assert.equal(applied.gap_recorded, true);

  const blobsAfter = (f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n;
  assert.equal(blobsAfter, 1, "unique_old blob deleted, shared blob preserved");
  assert.ok(!readRecords(f.db()).some(r => r.fact === "notes.old_entry"));
  assert.ok(readRecords(f.db()).some(r => r.fact === "notes.recent_entry"));
  const expiredGaps = readCoverageGaps(f.db()).filter(g => g.state === "expired");
  assert.equal(expiredGaps.length, 1);

  // Automatic retention sweep: setting `retention_mode: "30"` sweeps any record older than 30 days automatically!
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.auto_swept", outcome: "succeeded", occurred_at: "2026-10-01T12:00:00.000Z" }],
  });
  f.layer.flush();
  assert.ok(readRecords(f.db()).some(r => r.fact === "notes.auto_swept"));
  const sweptSettings = await f.changePreference("observation.retention", "30");
  assert.ok(!readRecords(f.db()).some(r => r.fact === "notes.auto_swept"), "automatic retention sweep removes records past cutoff");
  assert.equal(typeof sweptSettings.retention.last_cleanup_at, "string");

  // Real Host verification: cleaning up all work records in a project leaves the Todo business item intact!
  const served = await openTestHome(t, { catalogPolicy: false });
  const project = await served.createProject("Cleanup keeps business", [TODO_PLUGIN_ID]);
  const client = typedActionClient(served.host.actionClient(project.reference));
  const caller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: project.project_id, permissions: ["todo:read", "todo:write"],
  };
  const todo = await client.invoke(caller, todoActions.create, { title: "不能被清掉的业务待办" });
  served.host.observation!.layer.flush();
  const wiped = await client.invoke(caller, observationActions.cleanupApply, {
    time_range: "custom",
    before: new Date(Date.now() + 60_000).toISOString(),
    project_id: project.project_id,
  });
  assert.ok(wiped.deleted_records >= 1);
  const stillThere = await client.invoke(caller, todoActions.get, { id: todo.item.id });
  assert.equal(stillThere.item.title, "不能被清掉的业务待办", "cleaning work records never touches business data");
});

test("OCL-12 OCL-15: space.get breaks down 5 record kinds, files and projects, and space_reminder_bytes warns without blocking writes", async t => {
  const clock = Date.parse("2026-11-14T12:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(clock) });

  // Seed records across all 5 display kinds + snapshots across p1 and p2:
  // 1) `user`: system command (`system.mcp`)
  f.layer.observed(person({ project_id: "p1" }), systemWriteAction, exitDone(clock - 20, clock - 15, { grant: "mcp-1" }, { ok: true }));
  // 2) `content`: plugin write command (`notes.save`) + plugin fact (`pages.saved`)
  f.layer.observed(person({ project_id: "p1" }), writeAction, exitDone(clock - 10, clock - 5, { text: "content-write-payload" }, { ok: true }));
  await f.service.invoke(pluginCaller(PAGES_PLUGIN_ID, "pages-install", { project_id: "p1" }), observationActions.report, {
    facts: [{ fact: `${PAGES_PLUGIN_ID}.saved`, outcome: "succeeded" }],
  });
  // 3) `ai`: Agent round fact
  f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
    .record({ fact: "agent.run", stage: "started", outcome: "succeeded" });
  // 4) `flow`: workflow step fact
  await f.service.invoke(pluginCaller("738c293f-f4f6-4752-9526-2580d65c2ae4", "wf-install", { project_id: "p2" }), observationActions.report, {
    facts: [{ fact: "738c293f-f4f6-4752-9526-2580d65c2ae4.step", outcome: "succeeded" }],
  });
  // 5) `present`: assistant feedback fact
  f.layer.sink("assistant").bind({ kind: "background", entry: "host", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
    .record({ fact: "assistant.feedback", outcome: "succeeded" });
  f.layer.flush();

  const spaceNone = await f.service.invoke(person(), observationActions.spaceGet, {});
  assert.equal(spaceNone.reminder_status, "none");
  assert.deepEqual(spaceNone.by_kind.map(row => row.kind), ["user", "ai", "content", "flow", "present", "files"]);
  for (const kind of ["user", "ai", "content", "flow", "present", "files"] as const) {
    const row = spaceNone.by_kind.find(item => item.kind === kind)!;
    assert.ok(row.count >= 1, `${kind} has count >= 1`);
  }
  assert.ok(spaceNone.by_project.some(row => row.project_id === "p1") && spaceNone.by_project.some(row => row.project_id === "p2"));

  // Configure `space_reminder_bytes` above, near, and below `total_bytes`, and confirm reopen + writes still work when exceeded!
  await f.changePreference("observation.space_reminder", spaceNone.total_bytes * 10);
  assert.equal((await f.service.invoke(person(), observationActions.spaceGet, {})).reminder_status, "ok");

  await f.changePreference("observation.space_reminder", Math.ceil(spaceNone.total_bytes * 1.1));
  assert.equal((await f.service.invoke(person(), observationActions.spaceGet, {})).reminder_status, "near");

  await f.changePreference("observation.space_reminder", Math.max(1, Math.floor(spaceNone.total_bytes / 2)));
  f.reopen();
  const spaceExceeded = await f.service.invoke(person(), observationActions.spaceGet, {});
  assert.equal(spaceExceeded.reminder_status, "exceeded");

  // Even when `exceeded`, new records continue to write without deletion or refusal!
  f.layer.observed(person({ project_id: "p1" }), systemWriteAction, exitDone(clock + 10, clock + 20, { text: "still-writes-past-reminder" }, { ok: true }));
  const afterExceeded = await f.service.invoke(person({ project_id: "p1" }), observationActions.recordsQuery, { use: "lookback" });
  assert.ok(afterExceeded.records.length >= 6, "space reminder never deletes records or blocks new writes");
});

test("OCL-03 EC-09: interleaved concurrent tasks stay separated by work_ref, call_id and run_id, and distinguish person-initiated stop from failure", async t => {
  const f = createFixture(t);

  // Interleave events from Task A (stopped mid-way by person) and Task B (succeeds cleanly) on the same project.
  const sinkA = f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", call_id: "call-task-A" });
  const sinkB = f.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", call_id: "call-task-B" });

  sinkA.record({ fact: "agent.run", stage: "started", outcome: "succeeded", work: { work_ref: "task-A", run_id: "run-A" }, subjects: [{ kind: "agent_session", id: "sess-A" }] });
  sinkB.record({ fact: "agent.run", stage: "started", outcome: "succeeded", work: { work_ref: "task-B", run_id: "run-B" }, subjects: [{ kind: "agent_session", id: "sess-B" }] });
  f.layer.observed(agent({ call_id: "call-task-B", runtime_session_id: "sess-B" }), writeAction, exitDone(10, 20, { note: "B-step" }, { ok: true }));
  // Person cancels Task A (`aborted: true` -> `outcome: "cancelled"`), while an independent call C fails (`outcome: "failed"`).
  f.layer.observed(person({ call_id: "call-task-A" }), writeAction, exitDone(15, 25, { note: "A-aborted" }, undefined, { outcome: { ok: false, code: "agent.cancelled" }, aborted: true }));
  sinkA.record({ fact: "agent.run", stage: "ended", outcome: "cancelled", work: { work_ref: "task-A", run_id: "run-A" }, detail: { stopped_by: LOCAL_PERSON_ACTOR_ID }, subjects: [{ kind: "agent_session", id: "sess-A" }] });
  f.layer.observed(agent({ call_id: "call-task-C" }), writeAction, exitDone(30, 40, { note: "C-boom" }, undefined, { outcome: { ok: false, code: "notes.broken" }, aborted: false }));
  sinkB.record({ fact: "agent.run", stage: "ended", outcome: "succeeded", work: { work_ref: "task-B", run_id: "run-B" }, subjects: [{ kind: "agent_session", id: "sess-B" }] });

  const chainA = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", call_id: "call-task-A" });
  const chainB = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", call_id: "call-task-B" });
  const chainC = await f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", call_id: "call-task-C" });

  assert.ok(chainA.records.every(r => r.work.call_id === "call-task-A"), "Task A chain contains no records from B or C");
  assert.ok(chainB.records.every(r => r.work.call_id === "call-task-B"), "Task B chain contains no records from A or C");
  assert.deepEqual(chainA.records.map(r => [r.fact, r.outcome, r.actor.actor_id]), [
    ["agent.run", "succeeded", LOCAL_PERSON_ACTOR_ID],
    ["action.call", "cancelled", LOCAL_PERSON_ACTOR_ID],
    ["agent.run", "cancelled", LOCAL_PERSON_ACTOR_ID],
  ]);
  assert.equal(chainC.records[0]?.outcome, "failed", "system failure is failed, distinct from person-initiated cancelled");
  assert.deepEqual(chainB.records.map(r => [r.fact, r.outcome]), [
    ["agent.run", "succeeded"],
    ["action.call", "succeeded"],
    ["agent.run", "succeeded"],
  ]);
});

for (const input of [
  { time_range: "before_30d", since: "2026-11-01" },
  { time_range: "before_7d", before: "2026-10-01" },
  { time_range: "custom", before: "2026-10-01", until: "2026-11-01" },
  { time_range: "custom", before: "2027-02-29T12:00:00+08:00" },
  { time_range: "custom", before: "2027" },
  { time_range: "custom", since: "2026-09", until: "2026-11-01" },
  { time_range: "custom", until: "2026-11-31T15:00:00Z" },
  { time_range: "before_90d", until: "2026-11-01" },
] as const) {
  test(`manual cleanup never ignores or normalizes invalid dates: ${JSON.stringify(input)}`, async t => {
    const f = createFixture(t), at = Date.parse("2026-10-10T12:00:00Z");
    f.layer.observed(agent(), writeAction, exitDone(at, at, { text: "keep" }, { ok: true }));
    f.layer.flush();
    const initial = readRecords(f.db());
    assert.equal(initial.length, 1);
    const args = { ...input, project_id: "p1" };
    const snapshot = () => f.service.invoke(person(), observationActions.evidenceGet, { record_id: initial[0]!.record_id });
    const original = await snapshot();
    assert.ok(original.items.some(item => item.status === "available" && item.text === JSON.stringify({ text: "keep" })));
    const invalid = { code: "observation.invalid_query" };
    await assert.rejects(f.service.invoke(person(), observationActions.cleanupPreview, args), invalid);
    await assert.rejects(f.service.invoke(person(), observationActions.cleanupApply, args), invalid);
    assert.deepEqual(readRecords(f.db()), initial);
    assert.deepEqual(await snapshot(), original);
    assert.equal(readStoredSettings(f.db()).last_cleanup, undefined);
  });
}

for (const mode of ["query", "all", "get", "list"] as const) {
  test(`OCL-12: a pending ${mode} rechecks live projects after the subject owner responds`, async t => {
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let closing = false, hold = false;
    const f = createFixture(t, {
      readableProjects: async () => closing ? ["p2"] : ["p1", "p2"],
      resolveSubject: async () => {
        if (hold) { entered.resolve(); await resume.promise; }
        return "resolved" as const;
      },
    });
    const caller = person({ project_id: null });
    const sink = (project_id: string) => f.layer.sink("assistant").bind({ kind: "background", entry: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id });
    for (const project of ["p1", "p2"]) sink(project).record({
      fact: "assistant.todo_linked", outcome: "succeeded", subjects: [{ kind: "todo_item", id: project }],
      evidence: [
        { role: "target", ref: { kind: "owner", owner: "todo_item", id: project, version: 1 } },
        { role: "body", ref: { kind: "content", media_type: "text/plain", text: project } },
      ],
    });
    f.layer.flush();
    const [a, b] = readRecords(f.db());
    assert.ok(a && b);
    const read = () => mode === "query" || mode === "all"
      ? f.service.invoke(caller, observationActions.recordsQuery, {
        ...(mode === "all" ? { all_projects: true } : { project_id: "p1" }), resolve_subjects: true,
      })
      : mode === "list" ? f.service.invoke(caller, observationActions.evidenceList, { record_ids: [a.record_id, b.record_id] })
        : f.service.invoke(caller, observationActions.evidenceGet, { record_id: a.record_id });
    await read();
    hold = true;
    const pending = read();
    await entered.promise;
    closing = true;
    resume.resolve();
    await assert.rejects(pending, { code: "observation.forbidden" });
    assert.deepEqual(readRecords(f.db()), [a, b], "the project is closing but its records have not been removed");
    const fresh = await f.service.invoke(caller, observationActions.recordsQuery, { all_projects: true, resolve_subjects: true });
    assert.deepEqual(fresh.records.map(record => record.project_id), ["p2"]);
    const other = await f.service.invoke(caller, observationActions.evidenceGet, { record_id: b.record_id });
    assert.ok(other.items.some(item => item.status === "available" && item.text === "p2"));
  });
}

for (const mode of ["get", "list", "query"] as const) {
  test(`OCL-12: a pending ${mode} cannot use a removed record's shared snapshot after cleanup`, async t => {
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let wait = false;
    const pause = async () => { if (wait) { wait = false; entered.resolve(); await resume.promise; } };
    const f = createFixture(t, {
      readableProjects: async () => { if (mode !== "query") await pause(); return ["p1", "p2"]; },
      resolveSubject: async () => { await pause(); return "resolved" as const; },
    });
    const at = Date.parse("2026-10-10T12:00:00Z"), input = { text: "same material" };
    for (const project_id of ["p1", "p2"]) {
      f.layer.observed(agent({ project_id }), writeAction, exitDone(at, at + 1, input, { id: "n1" }, { noted_objects: [{ kind: "note", id: "n1" }] }));
    }
    f.layer.flush();
    const [a, b] = readRecords(f.db());
    assert.ok(a && b);
    const read = () => mode === "query"
      ? f.service.invoke(agent(), observationActions.recordsQuery, { record_ids: [a.record_id], resolve_subjects: true })
      : mode === "list" ? f.service.invoke(agent(), observationActions.evidenceList, { record_ids: [a.record_id] })
        : f.service.invoke(agent(), observationActions.evidenceGet, { record_id: a.record_id });
    await read();
    wait = true;
    const pending = read();
    await entered.promise;
    try {
      if (mode === "list") {
        const result = await f.service.invoke(person(), observationActions.cleanupApply, { project_id: "p1", time_range: "before_30d" });
        assert.equal(result.deleted_records, 1);
      } else {
        f.layer.purgePlugin({ plugin_id: "notes", install_ids: ["notes-install"], provider_ids: ["notes-install"], project_id: "p1" });
      }
    } finally { resume.resolve(); }
    await assert.rejects(pending, { code: mode === "list" ? "observation.not_found" : "observation.forbidden" });
    const other = await f.service.invoke(agent({ project_id: "p2" }), observationActions.evidenceGet, { record_id: b.record_id });
    assert.ok(other.items.some(item => item.status === "available" && item.text === JSON.stringify(input)));
    if (mode !== "list") {
      const cleared = await f.service.invoke(agent(), observationActions.evidenceGet, { record_id: a.record_id });
      assert.ok(cleared.items.length > 0 && cleared.items.every(item => item.status === "missing" && item.reason === "purged"));
      const current = await f.service.invoke(agent(), observationActions.recordsQuery, { record_ids: [a.record_id], resolve_subjects: true });
      assert.deepEqual(current.records[0]?.subjects, [{ kind: "action", id: "notes.save" }]);
    }
  });
}

test("manual cleanup honors an ISO cutoff and its offset without deleting the cutoff itself", async t => {
  const f = createFixture(t), at = Date.parse("2026-11-01T10:00:00Z");
  for (const offset of [-1, 0, 1]) f.layer.observed(agent(), writeAction, exitDone(at + offset, at + offset, { offset }, { ok: true }));
  f.layer.flush();
  const kept = at - 2;
  f.layer.observed(agent(), writeAction, exitDone(kept, kept, { text: "held" }, { ok: true }));
  f.layer.flush();
  const record_id = readRecords(f.db()).find(row => row.occurred_at === new Date(kept).toISOString())!.record_id;
  await f.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "kept", sample_id: "kept", project_id: "p1", record_ids: [record_id], expires_at: null,
  });
  const args: ObservationCleanupScopeInput = { time_range: "custom", before: "2026-11-01T05:00:00-05:00", project_id: "p1" };
  const preview = await f.service.invoke(person(), observationActions.cleanupPreview, args);
  assert.deepEqual([preview.scope.resolved_until, preview.matching_records], [new Date(at).toISOString(), 1]);
  const result = await f.service.invoke(person(), observationActions.cleanupApply, args);
  assert.equal(result.deleted_records, 1);
  assert.equal(preview.preserved.evaluation_samples_count, 1);
  assert.deepEqual(readRecords(f.db()).map(row => row.occurred_at), [at, at + 1, kept].map(time => new Date(time).toISOString()));
  const snapshot = await f.service.invoke(person(), observationActions.evidenceGet, { record_id });
  assert.ok(snapshot.items.some(item => item.status === "available" && item.text === JSON.stringify({ text: "held" })));
});

test("F-horiz-runtime-21: manual cleanup invalidates read fold cache so an immediate identical read is recorded", async t => {
  const f = createFixture(t);
  f.layer.observed(agent(), readAction, exitDone(10, 20, { q: "fold-cleanup" }, { items: ["a"] }));
  f.layer.flush();
  assert.equal(readRecords(f.db()).length, 1);

  const cleaned = await f.service.invoke(person(), observationActions.cleanupApply, {
    project_id: "p1",
    time_range: "custom",
    before: "2026-11-15T00:00:00.000Z",
  }) as { deleted_records: number };
  assert.equal(cleaned.deleted_records, 1);
  assert.equal(readRecords(f.db()).length, 0);

  f.layer.observed(agent(), readAction, exitDone(30, 40, { q: "fold-cleanup" }, { items: ["a"] }));
  f.layer.flush();
  assert.equal(readRecords(f.db()).length, 1);
});

test("manual cleanup cannot remove records when the project closes during final authorization", async t => {
  let seen = false, open = true;
  const f = createFixture(t, { readableProjects: async () => { seen = true; return open ? ["p1"] : []; } });
  const at = Date.parse("2026-10-10T12:00:00Z");
  f.layer.observed(agent(), writeAction, exitDone(at, at, {}, { ok: true }));
  f.layer.flush();
  const initial = readRecords(f.db());
  assert.equal(initial.length, 1);
  seen = false;
  const caller = person({ validate_authority: () => { if (seen) open = false; } });
  await assert.rejects(f.service.invoke(caller, observationActions.cleanupApply, {
    time_range: "before_30d", project_id: "p1",
  }), { code: "observation.forbidden" });
  assert.deepEqual(readRecords(f.db()), initial);
});

test("F-horiz-runtime-22: cleanup.apply re-checks beforeEffect and cancellation after awaiting readableProjects", async t => {
  for (const mode of ["abort", "revoke"] as const) {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let gate = false;
    const f = createFixture(t, {
      readableProjects: async () => {
        if (gate) {
          entered.resolve();
          await release.promise;
        }
        return ["p1", "p2"];
      },
    });
    f.layer.observed(agent(), writeAction, exitDone(10, 20, { keep: mode }, { ok: true }));
    f.layer.flush();
    assert.equal(readRecords(f.db()).length, 1);

    gate = true;
    const ac = new AbortController();
    let revoked = false;
    const pending = f.service.invoke(
      person({
        project_id: "p1",
        signal: ac.signal,
        validate_authority: () => { if (revoked) throw new Error("cleanup authority revoked"); },
      }),
      observationActions.cleanupApply,
      { project_id: "p1", time_range: "custom", before: "2026-11-15T00:00:00.000Z" },
    );
    await entered.promise;
    if (mode === "abort") ac.abort();
    else revoked = true;
    release.resolve();
    await assert.rejects(pending, mode === "abort" ? /abort|cancel|取消/i : /cleanup authority revoked/);
    assert.equal(readRecords(f.db()).length, 1, `records must remain intact after ${mode} during readableProjects`);
  }
});

test("L5-15 (P1-23 / A4-1): default 90-day rolling retention automatically sweeps >90-day unheld records on day rollover while preserving recent and held records", async t => {
  const dayMs = 86_400_000;
  let nowMs = Date.parse("2026-08-01T12:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(nowMs) });

  const initial = await f.service.invoke(person(), observationActions.settingsGet, {});
  assert.equal(initial.retention.mode, "90", "fresh observation store defaults to 90-day rolling retention");
  const pref = (await bindActionClient(f.service, person).invoke(retentionActions.read, { keys: [RETENTION_KEY] })).values[0]!;
  assert.ok(pref.state === "ok" && pref.source === "provider_default" && pref.value === "90");

  // Seed two records at day 0 with unique evidence blobs: one unheld, one protected by an active evaluation hold.
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [
      {
        fact: "notes.day0_unheld",
        outcome: "succeeded",
        evidence: [{ role: "body", ref: { kind: "content", media_type: "text/plain", text: "UNHELD_DAY0_PAYLOAD" } }],
      },
      {
        fact: "notes.day0_held",
        outcome: "succeeded",
        evidence: [{ role: "body", ref: { kind: "content", media_type: "text/plain", text: "HELD_DAY0_PAYLOAD" } }],
      },
    ],
  });
  f.layer.flush();
  const heldRecord = readRecords(f.db()).find(r => r.fact === "notes.day0_held")!;
  assert.ok(heldRecord);
  await f.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-l5-15",
    sample_id: "sample-l5-15",
    project_id: "p1",
    record_ids: [heldRecord.record_id],
    expires_at: null,
  });

  // Day 50: write a mid-window record (will be 45 days old at day 95, well inside 90d).
  nowMs += 50 * dayMs;
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.day50", outcome: "succeeded" }],
  });
  f.layer.flush();
  assert.equal((f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n, 2);

  // Day 95: flushing a new record on a new UTC day automatically runs the 90-day rolling sweep without needing a restart or manual trigger.
  nowMs += 45 * dayMs;
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: [{ fact: "notes.day95", outcome: "succeeded" }],
  });
  f.layer.flush();

  const factsAfter = readRecords(f.db()).map(r => r.fact);
  assert.equal(factsAfter.includes("notes.day0_unheld"), false, ">90-day unheld record is automatically swept");
  assert.equal(factsAfter.includes("notes.day0_held"), true, "active evaluation hold exempts held record from 90-day sweep");
  assert.equal(factsAfter.includes("notes.day50"), true, "record within 90 days stays intact");
  assert.equal(factsAfter.includes("notes.day95"), true, "freshly written record stays intact");
  assert.equal((f.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n, 1, "unreferenced blob from expired record is reclaimed");
  assert.ok(readCoverageGaps(f.db()).some(gap => gap.state === "expired" && gap.reason === "retention_expired"));
});

test("Japanese UI date filters preview and delete the same local civil day across the DST change", async t => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const f = createFixture(t, { now: () => new Date("2026-11-04T12:00:00Z") });
  const records = [
    ["prior", "2026-11-01T06:59:59.999Z"],
    ["first", "2026-11-01T07:00:00.000Z"],
    ["last", "2026-11-02T07:59:59.999Z"],
    ["next", "2026-11-02T08:00:00.000Z"],
  ] as const;
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, {
    facts: records.map(([name, occurred_at]) => ({ fact: "notes." + name, outcome: "succeeded", occurred_at })),
  });
  f.layer.flush();
  const caller = person({ locale: "ja", project_id: null });
  const range = { time_range: "custom" as const, since: "2026-11-01", until: "2026-11-01" };
  const preview = await f.service.invoke(caller, observationActions.cleanupPreview, range) as ObservationCleanupPreview;
  assert.equal(preview.matching_records, 2);
  const applied = await f.service.invoke(caller, observationActions.cleanupApply, range) as ObservationCleanupResult;
  assert.equal(applied.deleted_records, preview.matching_records);
  assert.deepEqual(readRecords(f.db()).map(row => row.fact).filter(fact => fact.startsWith("notes.")).sort(), ["notes.next", "notes.prior"]);
});

test("M11-05: the rolling retention sweep takes a long backlog in bounded batches, one per flush, each with its own stretch", async t => {
  const dayMs = 86_400_000;
  let nowMs = Date.parse("2026-08-01T12:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(nowMs) });
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, { facts: [{ fact: "notes.old", outcome: "succeeded" }] });
  f.layer.flush();
  // 1,201 day-0 records: far more than one batch.
  const db = f.db();
  const columns = (db.prepare("PRAGMA table_info(records)").all() as { name: string }[]).map(column => column.name).filter(name => name !== "seq");
  const copied = columns.map(name => name === "record_id" ? "record_id || '-' || n" : name).join(", ");
  db.exec(`WITH RECURSIVE k(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM k WHERE n < 1200)
    INSERT INTO records (${columns.join(", ")}) SELECT ${copied} FROM records, k`);
  const old = () => (f.db().prepare("SELECT COUNT(*) AS n FROM records WHERE fact = 'notes.old'").get() as { n: number }).n;
  assert.equal(old(), 1201);

  nowMs += 95 * dayMs;
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, { facts: [{ fact: "notes.fresh", outcome: "succeeded" }] });
  f.layer.flush();
  const afterOne = old();
  assert.ok(afterOne > 0 && afterOne < 1201, `one flush takes one batch, not the whole backlog (left ${afterOne})`);
  for (let flushes = 0; flushes < 5 && old() > 0; flushes += 1) f.layer.flush();
  assert.equal(old(), 0, "later flushes finish the backlog without another report");
  assert.ok(readRecords(f.db()).some(record => record.fact === "notes.fresh"), "the record this flush brought stays");
  const stretches = readCoverageGaps(f.db()).filter(gap => gap.state === "expired" && gap.reason === "retention_expired");
  assert.ok(stretches.length >= 3, `each batch records its own expired stretch (${stretches.length})`);
});

test("M11-05: changing the period sweeps after the setting commits, one batch at a time, and the preview only reads", async t => {
  const dayMs = 86_400_000;
  let nowMs = Date.parse("2026-08-01T12:00:00.000Z");
  const f = createFixture(t, { now: () => new Date(nowMs) });
  await f.changePreference("observation.retention", "keep");
  await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, { facts: [{ fact: "notes.old", outcome: "succeeded" }] });
  f.layer.flush();
  const db = f.db();
  const columns = (db.prepare("PRAGMA table_info(records)").all() as { name: string }[]).map(column => column.name).filter(name => name !== "seq");
  const copied = columns.map(name => name === "record_id" ? "record_id || '-' || n" : name).join(", ");
  db.exec(`WITH RECURSIVE k(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM k WHERE n < 1200)
    INSERT INTO records (${columns.join(", ")}) SELECT ${copied} FROM records, k`);
  const old = () => (f.db().prepare("SELECT COUNT(*) AS n FROM records WHERE fact = 'notes.old'").get() as { n: number }).n;
  nowMs += 95 * dayMs;
  f.layer.flush();
  assert.equal(old(), 1201, "keep sweeps nothing");

  // Another connection holds the write lock: a preview that only reads still answers at once.
  db.exec("BEGIN IMMEDIATE");
  const started = Date.now();
  const preview = await f.service.invoke(person({ project_id: null }), observationActions.cleanupPreview, { time_range: "before_30d" });
  db.exec("COMMIT");
  assert.ok(Date.now() - started < 2_000, "the preview never waits for the write lock");
  assert.equal(preview.matching_records, 1201);
  let byKind = 0;
  for (const kind of ["user", "ai", "content", "flow", "present"] as const) {
    byKind += (await f.service.invoke(person({ project_id: null }), observationActions.cleanupPreview, { time_range: "before_30d", kinds: [kind] })).matching_records;
  }
  assert.equal(byKind, 1201, "a kind subset is classified on the same read-only path, each record in one kind");

  await f.changePreference("observation.retention", "30");
  const left = old();
  assert.ok(left > 0 && left < 1201, `the setting takes one batch after it commits, not the whole backlog in its transaction (left ${left})`);
  for (let flushes = 0; flushes < 5 && old() > 0; flushes += 1) f.layer.flush();
  assert.equal(old(), 0, "the writer's flushes finish the backlog");
  const stretches = readCoverageGaps(f.db()).filter(gap => gap.state === "expired" && gap.reason === "retention_expired");
  assert.ok(stretches.length >= 3, `each batch commits with its own expired stretch (${stretches.length})`);
});

for (const reason of ["manual_cleanup", "disk_cap"] as const) {
  test(`M11-05 ${reason} crosses a full batch, keeps held data and charges shared evidence once`, async t => {
    const f = createFixture(t);
    await f.service.invoke(pluginCaller("notes", "notes-install"), observationActions.report, { facts: [{
      fact: "notes.old_entry", outcome: "succeeded", evidence: [{ role: "body", ref: { kind: "content", media_type: "text/plain", text: "Shared across both batches" } }],
    }] });
    f.layer.flush();
    const db = f.db();
    const seed = db.prepare("SELECT seq, record_id FROM records WHERE fact = 'notes.old_entry'").get()!;
    const columns = db.prepare("PRAGMA table_info(records)").all().map(row => String(row.name)).filter(name => name !== "seq");
    const copy = columns.map(name => name === "record_id" ? "record_id || '-' || n" : name).join(", ");
    const count = CLEANUP_BATCH_ROWS + 3;
    db.prepare(`WITH RECURSIVE k(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM k WHERE n < ?)
      INSERT INTO records (${columns.join(", ")}) SELECT ${copy} FROM records, k WHERE seq = ? ORDER BY n`).run(count, seed.seq!);
    const id = (n: number) => seed.record_id + "-" + n;
    const seqOf = (n: number) => db.prepare("SELECT seq FROM records WHERE record_id = ?").get(id(n))!.seq!;
    db.prepare("INSERT INTO record_evidence SELECT ?, digest FROM record_evidence WHERE seq = ?").run(seqOf(count - 1), seed.seq!);
    withHoldTables(db).exec("INSERT INTO evaluation_holds (hold_id, owner, sample_id, project_id, created_at, updated_at) VALUES ('h','evaluation','sample','p1','now','now')");
    db.prepare("INSERT INTO evaluation_hold_records (hold_id, record_id, seq) VALUES ('h', ?, ?)").run(id(1), seqOf(1));
    // The last row is a different kind. Keep it in the manual filter and just inside the disk budget.
    db.prepare("UPDATE records SET fact = 'present.latest' WHERE seq = ?").run(seqOf(count));
    const before = measureStoredBytes(db);
    const now = new Date("2026-11-15T00:00:00Z");
    const cap = Number(db.prepare(`SELECT sum(${RECORD_ROW_BYTES_SQL}) AS bytes FROM records WHERE seq IN (?, ?)`).get(seqOf(1), seqOf(count))!.bytes);
    const result = reason === "disk_cap" ? enforceDiskCap(db, cap, now).result
      : await f.service.invoke(person(), observationActions.cleanupApply, { time_range: "custom", before: now.toISOString(), kinds: ["content"] });
    assert.ok(result);
    assert.equal(result.deleted_records, count - 1);
    assert.equal(result.deleted_snapshots, 1);
    assert.equal(result.freed_bytes, before - measureStoredBytes(db));
    assert.equal(measureStoredBytes(db), cap);
    assert.deepEqual(db.prepare("SELECT record_id FROM records ORDER BY seq").all().map(row => row.record_id), [id(1), id(count)]);
    assert.deepEqual(db.prepare("SELECT count FROM coverage_gaps WHERE reason = ? ORDER BY rowid").all(reason).map(row => row.count),
      [CLEANUP_BATCH_ROWS, count - 1 - CLEANUP_BATCH_ROWS]);
    assert.equal(readStoredSettings(db).last_cleanup?.deleted_records, result.deleted_records);
  });
}

test("clearing the latest project does not hide later writes from an issued records cursor", async t => {
  const f = createFixture(t);
  const at = Date.parse("2026-11-14T10:00:00Z");
  const log = (project_id: string, call_id: string) => {
    f.layer.observed(agent({ project_id, call_id }), writeAction, exitDone(at - 1, at, {}, {}));
    f.layer.flush();
  };
  log("p2", "first");
  log("p1", "removed");
  const query = (after_seq?: number) => f.service.invoke(person(), observationActions.recordsQuery, { use: "lookback", after_seq });
  const before = await query();
  assert.deepEqual(before.records.map(r => r.work.call_id), ["removed"]);
  f.layer.clearProject("p1");
  log("p1", "later");
  const after = await query(before.next_seq!);
  assert.deepEqual(after.records.map(r => r.work.call_id), ["later"]);
  assert.deepEqual((await query(after.next_seq!)).records, []);
});
