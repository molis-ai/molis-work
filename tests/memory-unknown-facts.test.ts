import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryEvidenceInput } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { memoryServiceHome, STORE } from "./fixtures/memory-service-home.js";
import { appStore, memoryRowId } from "./fixtures/sdk-app-store.js";

const caller = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a",
  consumer: "ui", person: true, current_scene: "common", purpose: "management", operation_id });
const classification = { scenes: ["common"], lifecycle: "long-term" };
const evidence = [{ kind: "external-note", text: "A historical observation", ref: "external:note-7" },
  { kind: "object", ref: '{ "kind": "document", "id": "doc-1" }' }];

/** RAC-2375: a current SDK shape 2 record with absent facts, written through its public storage owner. */
async function historical(f: Awaited<ReturnType<typeof memoryServiceHome>>) {
  await f.close();
  // The runtime writes an escaped character of the owner in lower case.
  const row = `${STORE.scope}-${encodeURIComponent(STORE.owner).replace(/%(..)/g, (_, hex: string) => `_${hex.toLowerCase()}`)}`;
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const storageOwner = acquireStorageOwner(join(f.home, "agent-runtime"));
  let host: ReturnType<typeof createNodeHost> | undefined;
  try {
    host = createNodeHost({ storageRoot: join(f.home, "agent-runtime") });
    await appStore(host, "io.molis.work").commit({ kind: "memories", id: memoryRowId(row, "historical"), expectedVersion: 0,
      metadata: { scope: `owner.${row}`, rowId: "historical", version: 1, state: "active", shape: 2 },
      secureBody: new TextEncoder().encode(JSON.stringify({ id: "historical", ...STORE, version: 1, status: "active",
        text: "Historical publication convention", origin: "Imported record", tags: [], tombstoned: false,
        meta: { kind: "convention", source: "auto", classification, evidence, appliesWhen: { tags: { space: ["project-a"] } } }, createdAtMs: 0, updatedAtMs: 0 })) });
  } finally { await host?.closeStorage(); storageOwner.release(); }
  return f.open();
}

test("old unknown facts stay unknown through state edits, history and restart; reworded by the person, only whose words they are is known", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] });
  let service = await historical(f);
  const [before] = await f.raw().list(); assert.ok(before);
  const [item] = (await service.list(caller("read"), { spaces: ["project-a"] })).items; assert.ok(item);
  assert.deepEqual([item.basis, item.approved_by, item.created_at, item.updated_at], [null, null, null, null]);
  assert.deepEqual(item.evidence[0], { ...evidence[0], at: null });
  assert.equal(item.evidence[1]!.at, null);
  assert.deepEqual((await f.raw().list())[0], before, "projection does not rewrite the SDK row");
  assert.deepEqual(f.ledger().revisions(item.memory_id), []);
  const disabled = await service.change(caller("disable"), { memory_id: item.memory_id, action: "disable", expected_version: item.version });
  assert.equal(disabled.memory!.version, item.version + 1, "state-only change does not normalize metadata first");
  const saved = (await f.raw().list())[0]!;
  assert.deepEqual(saved.meta, before.meta, "unknown kind and opaque or formatted references remain exact");
  await service.change(caller("enable"), { memory_id: item.memory_id, action: "enable", expected_version: saved.version });
  const enabled = (await f.raw().list())[0]!;
  const edited = await service.change(caller("edit"), { memory_id: item.memory_id, action: "update", text: "Edited publication convention", expected_version: enabled.version });
  const reworded = ["manual", "explicit", { by: "person" }, null];
  assert.deepEqual([edited.memory!.source, edited.memory!.basis, edited.memory!.approved_by, edited.memory!.created_at], reworded);
  assert.deepEqual((await f.raw().list())[0]!.meta, { ...before.meta, source: "manual", basis: "explicit", approved_by: { by: "person" } });
  await f.close(); service = await f.open();
  const reopened = (await service.list(caller("reopen"))).items[0]!;
  assert.deepEqual([reopened.source, reopened.basis, reopened.approved_by, reopened.created_at, reopened.evidence], [...reworded, item.evidence]);
  // A2-M2: all three edits have a known executor, while the imported revision's provenance stays unknown.
  assert.deepEqual(f.ledger().revisions(item.memory_id).map(({ version, by }) => [version, by]), [
    [disabled.memory!.version, "person"], [enabled.version, "person"], [edited.memory!.version, "person"],
  ]);
  const { revisions } = await f.raw().history({ memory_id: item.memory_id });
  assert.deepEqual(revisions.find(one => one.version === enabled.version)!.meta, before.meta, "and what it was before is kept as it was");
});

test("unknown basis export and import stay unknown and do not become inferred candidates", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] });
  const service = await historical(f), pack = await service.exportPackage(caller("export"), ["project-a"]);
  assert.equal(pack.entries[0]!.basis, null);
  assert.equal("evidence" in pack.entries[0]!, false, "export still excludes source quotations");
  const target = { ...caller("import"), project_id: "project-b" };
  assert.deepEqual(await service.importPackage(target, ["project-b"], pack), { written: 1, skipped: 0, refused: 0 });
  const imported = (await service.list(target, { spaces: ["project-b"] })).items[0]!;
  assert.deepEqual([imported.basis, imported.approved_by, imported.source], [null, null, "auto"]);
  assert.deepEqual(await service.candidates(target), []);
  const row = (await f.raw(target).list()).find(one => one.memory_id === imported.memory_id)!;
  assert.equal(row.meta.basis, undefined); assert.equal(row.meta.approved_by, undefined);
});

test("unknown timestamps stay unknown during search and cannot establish ninety days of disuse", async t => {
  const now = () => new Date("2026-10-19T08:00:00Z");
  const f = await memoryServiceHome(t, { projects: ["project-a"], now }), service = await historical(f);
  const known = await f.raw().write({ operation_id: "known", text: "Historical publication convention current",
    origin: "Known current record", meta: { kind: "convention", source: "auto", classification, basis: "repeated", approved_by: { by: "person" }, applies_when: { spaces: ["project-a"] } } });
  const listed = await service.list(caller("list"), { spaces: ["project-a"] });
  assert.equal(listed.items[0]!.memory_id, known.memory_id);
  const old = listed.items.find(item => item.memory_id === "historical")!;
  assert.equal(old.created_at, null);
  // No use is on record, so none can mask a fabricated timestamp.
  const report = await service.upkeep(caller("upkeep"), {
    tidy: async () => ({ duplicates: [[old.memory_id, known.memory_id]], conflicts: [] }) });
  assert.equal(report.pairs, 1, "the duplicate is offered for review");
  assert.equal(report.unused, 0); assert.equal(report.merged, 0, "unknown creation order is not invented for automatic merge");
  assert.equal((await service.list(caller("after"))).items.find(item => item.memory_id === old.memory_id)!.state, "active");
  const recall = await service.recall(caller("recall"), { query: "publication convention current" }, { readMode: "explicit" });
  assert.equal(recall.method, "full-text");
  assert.equal(recall.items[0]!.memory_id, known.memory_id);
  assert.deepEqual(recall.items.map(item => item.memory_id).sort(), [old.memory_id, known.memory_id].sort());
});

test("merge undo keeps the unknown basis, approval and evidence rather than approving old content", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  const meta = { kind: "convention" as const, source: "auto" as const, classification, evidence, applies_when: { spaces: ["project-a"] } };
  const first = await f.raw().write({ operation_id: "first", text: "Published release notes have a concise final summary", origin: "First record", meta });
  const second = await f.raw().write({ operation_id: "second", text: "Published release notes have concise final summary", origin: "Second record", meta });
  // Record the safe history through the public edit path without inventing missing approval or basis.
  for (const entry of [first, second]) {
    const confirmed = await service.change(caller(`confirm-${entry.memory_id}`), {
      memory_id: entry.memory_id, action: "update", expected_version: entry.version, text: entry.text,
    });
    const current = (await f.raw().list()).find(item => item.memory_id === entry.memory_id)!;
    assert.equal(current.version, confirmed.memory!.version);
    assert.deepEqual(current.meta, entry.meta); assert.equal(current.origin, entry.origin);
  }
  const report = await service.upkeep(caller("merge"), {
    tidy: async () => ({ duplicates: [[first.memory_id, second.memory_id]], conflicts: [] }) });
  assert.equal(report.merged, 1);
  const change = (await service.changes(caller("changes"))).find(item => item.kind === "merged")!; assert.ok(change);
  const keep = (await f.raw().list()).find(item => !item.disabled)!;
  const removed = keep.memory_id === first.memory_id ? second : first;
  await service.undo(caller("undo"), change.change_id);
  const restored = (await f.raw().list()).find(item => item.text === removed.text)!; assert.ok(restored);
  assert.equal(restored.meta.basis, undefined); assert.equal(restored.meta.approved_by, undefined);
  assert.deepEqual(restored.meta.evidence, removed.meta.evidence);
  assert.equal(f.ledger().change(change.change_id)!.state, "undone");
});

test("new formation rejects unknown basis, evidence kinds and missing times without candidates", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  const input = { kind: "convention" as const, text: "Publication changes need a summary", basis: "repeated" as const,
    why: "Observed publication convention", from: "extraction" as const };
  for (const [index, change] of [ { basis: null }, { evidence: [{ kind: "external-note", at: new Date().toISOString() }] },
    { evidence: [{ kind: "said", at: null }] } ].entries()) {
    const invalid = { ...input, ...change } as Parameters<typeof service.offer>[1];
    await assert.rejects(service.offer(caller(`offer-${index}`), invalid), { code: "memory.invalid" });
    await assert.rejects(service.propose(caller(`propose-${index}`), invalid), { code: "memory.invalid" });
  }
  assert.deepEqual(await f.raw().list(), []);
  assert.deepEqual(await f.raw().candidates.list(), []);
  const fresh: MemoryEvidenceInput = { kind: "said", text: input.text, at: new Date().toISOString() };
  const proposal = await service.propose(caller("valid"), { ...input, basis: "explicit", evidence: [fresh] });
  assert.equal(proposal.basis, "explicit"); assert.equal(proposal.state, "pending");
});
