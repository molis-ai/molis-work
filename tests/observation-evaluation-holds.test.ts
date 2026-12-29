import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { EVALUATION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/evaluation";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  RETENTION_KEY,
  retentionActions,
  ObservationLayer,
  observationKeys,
  readCoverageGaps,
  readRecords,
  type ObservationEnvironment,
} from "@molis-ai/molis-work-service-observation";
import { observationBlock, holdCount } from "./fixtures/observation-block.js";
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

const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user", principal: { kind: "human", entry: "workbench" },
  project_id: "p1",
  permissions: [],
  ...extra,
});

function createFixture(
  t: test.TestContext,
  initialNow = "2026-11-15T12:00:00.000Z",
  readableProjects?: () => Promise<string[]>,
  onSettingsChanged?: () => void,
) {
  const home = mkdtempSync(join(tmpdir(), "observation-eval-holds-"));
  const secrets = memorySecrets();
  let currentNow = new Date(initialNow);
  const projects = new Set(["p1", "p2"]);
  const env: ObservationEnvironment = {
    platformVersion: "0.30.0",
    now: () => currentNow,
    projectClass: id => (projects.has(id) ? "user" : undefined),
    readableProjects: readableProjects ?? (async () => [...projects]),
  };

  let layer: ObservationLayer | undefined;
  // the Host's permission service as it answers inside one space (113 P 0a PW-6)
  let service = typedActionClient(new ActionService(undefined, { pluginPermits: permitsInOneSpace, observed: (caller, action, value) => layer?.observed(caller, action, value) }));

  const mount = () => {
    layer = new ObservationLayer({
      home,
      env,
      keys: has => observationKeys(secrets, has),
      flushDelayMs: 5,
      ...(onSettingsChanged ? { onSettingsChanged } : {}),
    });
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

  return {
    home,
    secrets,
    projects,
    get layer() { return layer!; },
    get service() { return service; },
    setNow: (iso: string) => { currentNow = new Date(iso); },
    reopen: () => {
      layer?.close();
      return mount();
    },
    db: observationBlock(t, home, () => layer!),
  };
}

test("a date-only hold protects the local fall-back day, including its last evening after reopening", async t => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const fx = createFixture(t, "2026-11-01T10:00:00Z");
  fx.layer.sink("assistant").bind({ kind: "background", entry: "workbench" as never, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
    .record({ fact: "assistant.work", outcome: "succeeded", work: { work_ref: "local-expiry" } });
  fx.layer.flush();
  const { records } = await fx.service.invoke(person(), observationActions.recordsQuery, { use: "evaluation" });
  const record = records.find(row => row.work?.work_ref === "local-expiry")!;
  const put = (expires_at: string) => fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "local-day", sample_id: "local-day", project_id: "p1", record_ids: [record.record_id], expires_at,
  });
  assert.equal((await put("2026-11-01")).hold.expires_at, "2026-11-02T07:59:59.999Z");
  await assert.rejects(put("2026-11-31"), { code: "observation.invalid_query" });
  fx.setNow("2026-11-02T07:59:59.998Z");
  fx.reopen();
  const active = () => fx.service.invoke(person(), observationActions.holdsList, {});
  assert.deepEqual((await active()).holds.map(hold => hold.hold_id), ["local-day"]);
  fx.setNow("2026-11-02T08:00:00Z");
  assert.deepEqual((await active()).holds, []);
  assert.equal((await put("2026-11-02T17:30:00+08:00")).hold.expires_at, "2026-11-02T09:30:00.000Z");
});

test("OCL-12 EC-16: evaluation holds exempt records and encrypted snapshots from manual and automatic retention clean-up until released or expired", async t => {
  const fx = createFixture(t, "2026-11-15T12:00:00.000Z");

  const writeWorkRecord = (occurredAt: string, workRef: string, payloadText: string) => {
    fx.layer.sink("assistant")
      .bind({ kind: "background", entry: "workbench" as never, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
      .record({
        fact: "assistant.work",
        outcome: "succeeded",
        occurred_at: occurredAt,
        work: { work_ref: workRef },
        subjects: [{ kind: "goal", id: `goal-${workRef}` }],
        detail: { step: "deliver" },
        evidence: [{ role: "output", ref: { kind: "content", media_type: "text/plain", text: payloadText } }],
      });
  };

  // Three records 60 days old: one held indefinitely, one held with short expiry, one unheld (plus shared snapshot text on held + unheld)
  writeWorkRecord("2026-09-10T10:00:00.000Z", "w-held-regression", "regression-evidence-body");
  writeWorkRecord("2026-09-10T10:05:00.000Z", "w-held-expiring", "shared-evidence-body");
  writeWorkRecord("2026-09-10T10:10:00.000Z", "w-unheld", "shared-evidence-body");
  fx.layer.flush();

  const allBefore = await fx.service.invoke(person(), observationActions.recordsQuery, { use: "evaluation" });
  const recRegression = allBefore.records.find(r => r.work.work_ref === "w-held-regression")!;
  const recExpiring = allBefore.records.find(r => r.work.work_ref === "w-held-expiring")!;
  const recUnheld = allBefore.records.find(r => r.work.work_ref === "w-unheld")!;
  assert.ok(recRegression && recExpiring && recUnheld);

  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-reg",
    sample_id: "sample-regression-1",
    project_id: "p1",
    record_ids: [recRegression.record_id, "obs-missing-id"],
    expires_at: null,
    note: "Canonical regression sample",
  });
  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-exp",
    sample_id: "sample-expiring-2",
    project_id: "p1",
    record_ids: [recExpiring.record_id],
    expires_at: "2026-11-20T00:00:00.000Z",
  });

  const listed = await fx.service.invoke(person(), observationActions.holdsList, { project_id: "p1" });
  assert.equal(listed.holds.length, 2);
  assert.equal(listed.summary.count, 2);

  // Preview manual clean-up before_30d: only `recUnheld` is deletable, 2 samples preserved, 0 snapshots unreferenced (shared with recExpiring!)
  const preview = await fx.service.invoke(person(), observationActions.cleanupPreview, { time_range: "before_30d", project_id: "p1" });
  assert.equal(preview.matching_records, 1);
  assert.equal(preview.unreferenced_snapshots, 0);
  assert.equal(preview.preserved.evaluation_samples_count, 2);

  const cleaned = await fx.service.invoke(person(), observationActions.cleanupApply, { time_range: "before_30d", project_id: "p1" });
  assert.equal(cleaned.deleted_records, 1);
  assert.equal(cleaned.deleted_snapshots, 0);
  assert.equal(cleaned.gap_recorded, true);

  // Automatic retention sweep at 30d also leaves both held records and their snapshots untouched
  const { values: [retention] } = await fx.service.invoke(person(), retentionActions.read, { keys: [RETENTION_KEY] });
  assert.ok(retention);
  await fx.service.invoke(person(), retentionActions.write, { key: RETENTION_KEY, layer: "personal", expected_revision: retention.revision,
    request_id: "set-retention-30", change: { set: "30" } });
  assert.equal(fx.layer.sweepRetention(), null);

  const afterClean = await fx.service.invoke(person(), observationActions.recordsQuery, { use: "evaluation" });
  assert.deepEqual(afterClean.records.map(r => r.record_id).sort(), [recRegression.record_id, recExpiring.record_id].sort());

  const regEvidence = await fx.service.invoke(person(), observationActions.evidenceGet, { use: "evaluation", record_id: recRegression.record_id, role: "output" });
  const regItem = regEvidence.items[0]!;
  assert.equal(regItem.status === "available" ? regItem.text : undefined, "regression-evidence-body");
  const expEvidence = await fx.service.invoke(person(), observationActions.evidenceGet, { use: "evaluation", record_id: recExpiring.record_id, role: "output" });
  const expItem = expEvidence.items[0]!;
  assert.equal(expItem.status === "available" ? expItem.text : undefined, "shared-evidence-body");

  // Advance clock past `hold-exp`'s expiry: automatic retention sweep now deletes `recExpiring` and its snapshot, keeping `recRegression`
  fx.setNow("2026-11-25T00:00:00.000Z");
  const activeOnly = await fx.service.invoke(person(), observationActions.holdsList, {});
  assert.deepEqual(activeOnly.holds.map(h => h.hold_id), ["hold-reg"]);
  const withExpired = await fx.service.invoke(person(), observationActions.holdsList, { include_expired: true });
  assert.equal(withExpired.holds.find(h => h.hold_id === "hold-exp")?.expired, true);

  const sweptExpiredHold = fx.layer.sweepRetention();
  assert.ok(sweptExpiredHold);
  assert.equal(sweptExpiredHold.deleted_records, 1);
  assert.equal(sweptExpiredHold.deleted_snapshots, 1);

  // Release `hold-reg`: now `recRegression` returns to normal 30d retention and is swept too
  const released = await fx.service.invoke(person(), observationActions.holdsRelease, { sample_id: "sample-regression-1" });
  assert.deepEqual(released.released_hold_ids, ["hold-reg"]);
  const sweptReleased = fx.layer.sweepRetention();
  assert.ok(sweptReleased);
  assert.equal(sweptReleased.deleted_records, 1);
  assert.equal(sweptReleased.deleted_snapshots, 1);
  assert.equal(readRecords(fx.db()).length, 0);
  assert.ok(readCoverageGaps(fx.db()).some(gap => gap.state === "expired"));
});

test("OCL-12 OCL-17: project deletion and plugin purge override evaluation holds, and evaluation service calls skip exit recording", async t => {
  const fx = createFixture(t, "2026-11-15T12:00:00.000Z");

  // Plugin-owned record in p1 + assistant record in p2
  await fx.service.invoke(
    {
      actor_id: "plugin:3fa81c26-b3c3-4aa7-acca-772ed57b1d6c",
      audience: "plugin", principal: { kind: "plugin", plugin_uuid: {
        plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c",
        install_id: "notes-install-1",
        actor_id: "plugin:3fa81c26-b3c3-4aa7-acca-772ed57b1d6c",
        project_id: "p1",
        declaration: { manifest: {} as never },
        assertActive: () => {},
      }.plugin_id },
      project_id: "p1",
      permissions: [],
      host_plugin: {
        plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c",
        install_id: "notes-install-1",
        actor_id: "plugin:3fa81c26-b3c3-4aa7-acca-772ed57b1d6c",
        project_id: "p1",
        declaration: { manifest: {} as never },
        assertActive: () => {},
      },
    },
    observationActions.report,
    {
      facts: [{
        fact: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c.saved",
        outcome: "succeeded",
        subjects: [{ kind: "note", id: "n-1" }],
        evidence: [{ role: "body", ref: { kind: "content", media_type: "text/plain", text: "secret-note-body" } }],
      }],
    },
  );
  fx.layer.sink("assistant")
    .bind({ kind: "background", entry: "workbench" as never, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p2" })
    .record({
      fact: "assistant.work",
      outcome: "succeeded",
      subjects: [{ kind: "goal", id: "g-p2" }],
      evidence: [{ role: "output", ref: { kind: "content", media_type: "text/plain", text: "p2-held-output" } }],
    });

  // Meta-call answered by `system.evaluation` must be skipped by `observed` (OCL-17)
  fx.layer.observed(
    person(),
    { capability_id: "evaluation.runs.execute", provider_id: EVALUATION_PROVIDER_ID, operation: "command" },
    {
      invocation_id: "inv-eval-1",
      started_at: Date.parse("2026-11-15T12:00:00.000Z"),
      ended_at: Date.parse("2026-11-15T12:00:00.050Z"),
      handler_started: true,
      input: { suite_id: "canonical" },
      result: { ok: true },
      outcome: { ok: true },
      aborted: false,
    },
  );
  fx.layer.flush();

  const recordsBefore = readRecords(fx.db());
  assert.equal(recordsBefore.some(r => r.detail.action === "evaluation.runs.execute"), false, "system.evaluation meta-call not recorded as real work");
  const noteRec = recordsBefore.find(r => r.fact === "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c.saved")!;
  const p2Rec = recordsBefore.find(r => r.project_id === "p2")!;
  assert.ok(noteRec && p2Rec);

  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-note",
    sample_id: "sample-note",
    project_id: "p1",
    record_ids: [noteRec.record_id],
    expires_at: null,
  });
  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-p2",
    sample_id: "sample-p2",
    project_id: "p2",
    record_ids: [p2Rec.record_id],
    expires_at: null,
  });
  assert.equal((fx.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n, 2);

  // Plugin data purge overrides hold on `noteRec` and collects its encrypted blob
  fx.layer.purgePlugin({
    plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c",
    install_ids: ["notes-install-1"],
    provider_ids: ["3fa81c26-b3c3-4aa7-acca-772ed57b1d6c"],
    project_id: "p1",
  });
  assert.equal(readRecords(fx.db()).some(r => r.record_id === noteRec.record_id), false);
  assert.equal((fx.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n, 1);
  const holdNoteAfterPurge = (await fx.service.invoke(person(), observationActions.holdsList, { sample_id: "sample-note" })).holds[0]!;
  assert.equal(holdNoteAfterPurge.active_record_count, 0);

  // Project deletion overrides hold on `p2` and removes project holds + records + encrypted blobs
  fx.projects.delete("p2");
  fx.layer.clearProject("p2");
  assert.equal(readRecords(fx.db()).length, 0);
  assert.equal((fx.db().prepare("SELECT COUNT(*) AS n FROM evidence_blobs").get() as { n: number }).n, 0);
  assert.equal(holdCount(fx.db(), "project_id = 'p2'"), 0);
});

test("evaluation holds recheck both the chosen and the records’ projects after authorization", async t => {
  for (const explicit of [true, false]) {
    let seen = false, open = true;
    const fx = createFixture(t, "2026-11-15T12:00:00.000Z", async () => { seen = true; return open ? ["p1", "p2"] : ["p2"]; });
    fx.layer.sink("assistant").bind({ kind: "background", entry: "host", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
      .record({ fact: "assistant.work", outcome: "succeeded" });
    fx.layer.flush();
    const [record] = readRecords(fx.db());
    assert.ok(record);
    const hold = { hold_id: "kept", sample_id: "sample", record_ids: [record.record_id], expires_at: null };
    const before = await fx.service.invoke(person(), observationActions.holdsPut, { ...hold, project_id: "p1" });
    seen = false;
    const caller = person({ project_id: null, validate_authority: () => { if (seen) open = false; } });
    await assert.rejects(fx.service.invoke(caller, observationActions.holdsPut, {
      ...hold, ...(explicit ? { project_id: "p1" } : {}), note: "late change",
    }), { code: "observation.forbidden" });
    open = true;
    const after = await fx.service.invoke(person(), observationActions.holdsList, { project_id: "p1" });
    assert.deepEqual(after.holds, [before.hold]);
  }
});

test("F-horiz-runtime-22: holds.put and holds.release honor beforeEffect and revocation before mutating evaluation_holds", async t => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let gate = false;
  const fx = createFixture(t, "2026-11-15T12:00:00.000Z", async () => {
    if (gate) {
      entered.resolve();
      await release.promise;
    }
    return ["p1", "p2"];
  });

  fx.layer.sink("assistant")
    .bind({ kind: "background", entry: "host", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
    .record({ fact: "assistant.work", outcome: "succeeded", subjects: [{ kind: "goal", id: "g-hold" }] });
  fx.layer.flush();
  const [rec] = readRecords(fx.db());
  assert.ok(rec);

  gate = true;
  let revoked = false;
  const putPending = fx.service.invoke(
    person({ validate_authority: () => { if (revoked) throw new Error("hold put revoked"); } }),
    observationActions.holdsPut,
    { hold_id: "hold-aborted", sample_id: "sample-aborted", project_id: "p1", record_ids: [rec.record_id], expires_at: null },
  );
  await entered.promise;
  revoked = true;
  release.resolve();
  await assert.rejects(putPending, /hold put revoked/);
  assert.equal(holdCount(fx.db()), 0);

  gate = false;
  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-kept", sample_id: "sample-kept", project_id: "p1", record_ids: [rec.record_id], expires_at: null,
  });
  assert.equal(holdCount(fx.db()), 1);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    fx.service.invoke(person({ signal: ac.signal }), observationActions.holdsRelease, { hold_id: "hold-kept" }), { name: "AbortError" },
  );
  assert.equal(holdCount(fx.db(), "hold_id = 'hold-kept'"), 1);
});

test("P2-5a: holds.put and holds.release notify onSettingsChanged after commit and skip no-op or failed calls", async t => {
  const seenCounts: number[] = [];
  let dbReady = false;
  const fx = createFixture(t, "2026-11-15T12:00:00.000Z", undefined, () => {
    seenCounts.push(dbReady ? holdCount(fx.db()) : -1);
  });

  // Before the observation block or holds table exists, a no-op release must not notify.
  const beforeDb = await fx.service.invoke(person(), observationActions.holdsRelease, { hold_id: "hold-none" });
  assert.deepEqual(beforeDb, { released_hold_ids: [], released_record_count: 0 });
  assert.deepEqual(seenCounts, []);

  fx.layer.sink("assistant")
    .bind({ kind: "background", entry: "host", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1" })
    .record({ fact: "assistant.work", outcome: "succeeded", subjects: [{ kind: "goal", id: "g-sse" }] });
  fx.layer.flush();
  const db = fx.db();
  dbReady = true;
  const [rec] = readRecords(db);
  assert.ok(rec);

  // Block exists, holds table does not yet exist: no-op release must not notify.
  const beforeTable = await fx.service.invoke(person(), observationActions.holdsRelease, { hold_id: "hold-none" });
  assert.deepEqual(beforeTable, { released_hold_ids: [], released_record_count: 0 });
  assert.deepEqual(seenCounts, []);

  // Failed holds.put (record outside hold project scope) must not notify.
  await assert.rejects(
    fx.service.invoke(person(), observationActions.holdsPut, {
      hold_id: "hold-bad",
      sample_id: "sample-bad",
      project_id: "p2",
      record_ids: [rec.record_id],
      expires_at: null,
    }),
    { code: "observation.forbidden" },
  );
  assert.deepEqual(seenCounts, []);

  // Committed holds.put notifies after the transaction is visible to a separate connection.
  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-sse-1",
    sample_id: "sample-sse-1",
    project_id: "p1",
    record_ids: [rec.record_id],
    expires_at: null,
  });
  assert.deepEqual(seenCounts, [1]);
  assert.equal((await fx.service.invoke(person(), observationActions.settingsGet, {})).evaluation_holds.count, 1);

  // Updating an existing hold also notifies after commit.
  await fx.service.invoke(person(), observationActions.holdsPut, {
    hold_id: "hold-sse-1",
    sample_id: "sample-sse-1",
    project_id: "p1",
    record_ids: [rec.record_id],
    expires_at: null,
    note: "updated",
  });
  assert.deepEqual(seenCounts, [1, 1]);

  // No-op holds.release (non-matching hold_id) must not notify.
  const miss = await fx.service.invoke(person(), observationActions.holdsRelease, { hold_id: "hold-missing" });
  assert.deepEqual(miss, { released_hold_ids: [], released_record_count: 0 });
  assert.deepEqual(seenCounts, [1, 1]);

  // Real holds.release notifies after commit with the hold removed.
  const released = await fx.service.invoke(person(), observationActions.holdsRelease, { hold_id: "hold-sse-1" });
  assert.deepEqual(released, { released_hold_ids: ["hold-sse-1"], released_record_count: 1 });
  assert.deepEqual(seenCounts, [1, 1, 0]);
  assert.equal((await fx.service.invoke(person(), observationActions.settingsGet, {})).evaluation_holds.count, 0);

  // Releasing an already-released hold is a no-op and must not notify again.
  const repeat = await fx.service.invoke(person(), observationActions.holdsRelease, { hold_id: "hold-sse-1" });
  assert.deepEqual(repeat, { released_hold_ids: [], released_record_count: 0 });
  assert.deepEqual(seenCounts, [1, 1, 0]);
});
