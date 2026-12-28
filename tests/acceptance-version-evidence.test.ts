import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ACCEPTANCE_SCHEMA_SQL, openAcceptance, acceptanceReplica } from "@molis-ai/molis-work-module-acceptance";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";

test("a withdrawal must refer to the exact evidence originally attached, even when the other version exists", async t => {
  const caller = { project_id: "p", actor_id: "owner", person: true, session: null };
  const subject = { provider_id: "test", subject: { kind: "task", id: "work" } };
  const device = () => {
    const db = openSqliteConnection(":memory:");
    t.after(() => db.close());
    db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p')");
    db.exec(ACCEPTANCE_SCHEMA_SQL);
    return { service: openAcceptance(db, "p"), replica: acceptanceReplica(db, "p", "space", () => {}) };
  };
  const source = device(), ports = { artifactReadable: async () => true, stopped: () => false, checkRun: async () => "none" as const };
  const evidence_id = randomUUID(), version_uuid = randomUUID();
  const list = (statement: string) => source.service.set(caller, { subject, requirements: [
    { id: "one", statement, requires_person: true }, { id: "two", statement: "Two", requires_person: false },
  ] });
  list("Original");
  await source.service.deliver(caller, { subject, version: "v1" }, ports);
  source.service.attach(caller, { subject, evidence_id, version_uuid, title: "Proof", requirement: { id: "one", version: 1 } });
  list("Updated");
  await source.service.deliver(caller, { subject, version: "v2", touches: ["one"] }, ports);
  source.service.withdraw(caller, { subject, evidence_id });
  source.service.decide(caller, { subject, version: "v2", accepts: [{ id: "two", version: 1 }], returns: [] }, "approve");
  const change = source.replica.next()!;
  for (const patch of [{ requirement_id: "two" }, { requirement_version: 2 }, { round: 2 }, { version_uuid: randomUUID() }, { title: "Other" }]) {
    const receiver = device();
    const value = structuredClone(change.value as { evidence: Record<string, unknown>[] });
    Object.assign(value.evidence.find(row => row.withdrawn === 1)!, patch);
    receiver.replica.receive({ ...change, value, revision: 1 });
    assert.deepEqual(receiver.replica.conflicts().map(conflict => conflict.key), [change.key], JSON.stringify(patch));
    assert.throws(() => receiver.replica.resolve(change.key, "remote"), { code: "actions.input_invalid" });
    assert.equal(receiver.service.read(caller, { subjects: [subject] }).views[0]!.round, 0);
  }
  for (const patch of [{ stands_round: 2 }, { version: "v2" }, { origin_ref: "another" }]) {
    const receiver = device();
    const value = structuredClone(change.value as { decisions: Record<string, unknown>[] });
    Object.assign(value.decisions[0]!, patch);
    receiver.replica.receive({ ...change, value, revision: 1 });
    assert.deepEqual(receiver.replica.conflicts().map(conflict => conflict.key), [change.key], JSON.stringify(patch));
    assert.throws(() => receiver.replica.resolve(change.key, "remote"), { code: "actions.input_invalid" });
    assert.equal(receiver.service.read(caller, { subjects: [subject] }).views[0]!.round, 0);
  }
  const other = device();
  other.replica.receive({ ...change, revision: 1 });
  assert.deepEqual(other.replica.conflicts(), [], "withdrawing a matching old attachment remains valid");
});

test("one report resolves each distinct version UUID once and replicates the same evidence and gaps", async t => {
  const caller = { project_id: "p", actor_id: "owner", person: true, session: null };
  const subject = { provider_id: "test", subject: { kind: "task", id: "work" } };
  const device = () => {
    const db = openSqliteConnection(":memory:");
    t.after(() => db.close());
    db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p')");
    db.exec(ACCEPTANCE_SCHEMA_SQL);
    return { service: openAcceptance(db, "p"), replica: acceptanceReplica(db, "p", "space", () => {}) };
  };
  const source = device(), receiver = device();
  const readable = randomUUID(), missing = randomUUID(), lookups: string[] = [];
  const ports = {
    artifactReadable: async ({ version_uuid }: { version_uuid: string }) => { lookups.push(version_uuid); return version_uuid === readable; },
    stopped: () => false, checkRun: async () => "none" as const,
  };
  const requirements = ["first", "again", "missing"].map(id => ({ id, statement: id, requires_person: false }));
  source.service.set(caller, { subject, requirements });
  await source.service.deliver(caller, { subject, version: "delivery" }, ports);
  const reports = requirements.map(({ id }) => ({
    requirement_id: id, checked: { version: "delivery" }, method: "open", observed: "lookup", verdict: "supports" as const,
    evidence: [{ kind: "artifact_version" as const, version_uuid: id === "missing" ? missing : readable }],
  }));
  const withRecordMetadata = reports.map(report => ({ ...report, evidence: report.evidence.map(ref => ({ ...ref, artifact_id: "line", version: 2 })) }));
  const view = await source.service.report(caller, { subject, reports: withRecordMetadata }, ports);
  assert.deepEqual(lookups, [readable, missing]);
  assert.deepEqual(view.requirements.map(row => row.check?.gap), [null, null, "evidence_unreadable"]);
  const change = source.replica.next();
  assert.ok(change);
  receiver.replica.receive({ ...change, revision: 1 });
  const restored = receiver.service.read(caller, { subjects: [subject] }).views[0]!;
  assert.deepEqual(restored.requirements.map(row => row.check), view.requirements.map(row => row.check));
  assert.deepEqual(restored.requirements.map(row => row.check?.evidence), reports.map(report => report.evidence));
});
