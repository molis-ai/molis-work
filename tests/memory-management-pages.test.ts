import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryPageRequest, MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { MemoryService, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { openAccess, memoryServiceHome, observeMemoryBackend, STORE } from "./fixtures/memory-service-home.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true, purpose: "management" } satisfies MemoryCaller;
const meta = { kind: "convention", source: "manual", classification: { scenes: ["common"], lifecycle: "long-term" }, applies_when: { spaces: ["*"] } };
async function pages(service: MemoryService, request: MemoryPageRequest) {
  const result: MemoryPageResponse[] = [];
  let cursor: string | undefined;
  do {
    const page = await service.page(person, { ...request, ...(cursor ? { cursor } : {}) }); result.push(page);
    assert.ok(result.length < 20, "bounded continuation must make progress");
    assert.ok(page.exhausted || page.cursor, "an unfinished page must remain continuable");
    cursor = page.cursor;
  } while (cursor);
  return result;
}

test("a work's older changes survive unrelated activity and visibility filtering before the limit", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] });
  const service = await f.open();
  // Identical timestamps exercise the insertion-order tie break.
  const save = (id: string, workId: string, space = "project-a", actor: string = person.actor_id) => f.ledger().saveChange({
    actor_id: actor, spaces: [space], change_id: id, memory_id: "m-" + id, text: id,
    kind: "kept", by: "person", rule: null, reason: null, work: { work_id: workId, title: "Same title" },
    at: "2026-01-01T00:00:00.000Z", undoable: false, undo: null, state: "active",
  });
  const work = "work's id";
  save("first", work);
  save("second", work);
  save("third", work);
  save("foreign", work, "project-a", "another-actor");
  for (let i = 0; i < 85; i++) {
    save("hidden-" + i, work, "project-b");
    save("another-" + i, "other-work");
  }
  const recent = await service.changes(person, { work_id: work, limit: 20 });
  assert.deepEqual(recent.map(change => change.change_id), ["third", "second", "first"]);
  assert.deepEqual((await service.changes(person, { work_id: work, limit: 2 })).map(change => change.change_id), ["third", "second"]);
  assert.deepEqual(await service.changes(person, { spaces: ["*"], work_id: work }), []);
  assert.equal((await service.changes(person, { limit: 2 }))[1]?.change_id, "another-83");
});

test("SLIM-20-L1 a caller reads 105 saved memories using its requested page size", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] });
  await f.open();
  const expected = Array.from({ length: 105 }, (_, i) => "memory " + i + " " + "words ".repeat(100));
  for (const [i, text] of expected.entries()) {
    await f.raw().write({ operation_id: "long-" + i, text, origin: "person", meta });
  }
  const result = await pages(new MemoryService({ access: openAccess, ledger: f.ledger(), backend: f.raw() }), { spaces: ["*"], limit: 105 });
  assert.deepEqual(result.flatMap(page => page.items.map(item => item.text)).sort(), expected.sort());
});

test("formal management uses bounded SDK pages, resumes after reopen and never calls full list", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] }); await f.open();
  for (let index = 0; index < 5; index++) await f.raw().write({ operation_id: `page-${index}`, text: `Distinct convention ${index}`, origin: "person", meta });
  let scans = 0;
  const service = () => new MemoryService({ access: openAccess, ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound,
    list: async () => { assert.fail("management pages must not call full list"); },
    page: async input => { scans++; assert.equal(input.scan_limit, 2); return bound.page(input); },
  })), managementPages: { scanLimit: 2 } });
  const first = await service().page(person, { spaces: ["*"], limit: 2 });
  assert.equal(first.items.length, 2); assert.equal(scans, 1); assert.equal(first.exhausted, false);
  assert.ok(first.cursor);
  await assert.rejects(service().page(person, { spaces: ["*"], cursor: first.cursor + "x" }), { code: "memory.invalid" });
  assert.deepEqual(first.total, { kind: "unknown" });
  // The SDK counts the records it looked at and the bodies it read, and its records store reports what one bounded page cost
  // it: a bounded read of its rows, never a full traversal.
  assert.equal(first.scanned, 2); assert.equal(typeof first.cost.body_reads, "number");
  assert.equal(first.cost.directory_traversal, "bounded"); assert.equal(typeof first.cost.metadata_reads, "number");
  await f.close(); await f.open();
  const second = await service().page(person, { spaces: ["*"], limit: 2, cursor: first.cursor });
  const last = await service().page(person, { spaces: ["*"], limit: 2, cursor: second.cursor });
  assert.equal(scans, 3); assert.equal(last.exhausted, true); assert.deepEqual(last.total, { kind: "unknown" });
  assert.equal(new Set([...first.items, ...second.items, ...last.items].map(item => item.memory_id)).size, 5);
  const all = await f.memory().withCaller({ ...person, current_scene: "common" }).page(STORE);
  assert.deepEqual(all.total, { kind: "exact", value: 5 }, "one complete authorized SDK page has a precise total");
});

test("project pages include each Character's memory once; project and query changes invalidate continuation", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] }), service = await f.open();
  await service.write(person, { spaces: ["*"], text: "Personal only" });
  await service.write(person, { text: "Project only" });
  for (const id of ["writer", "reviewer"]) await service.write({ ...person, character: { id, title: id } }, { for_character: true, text: `Role ${id}` });
  const inProject = { spaces: ["project-a"], limit: 1 };
  const result = await pages(service, inProject);
  assert.deepEqual(result.flatMap(page => page.items.map(item => item.text)).sort(), ["Project only", "Role reviewer", "Role writer"]);
  assert.ok(result.every(page => page.items.length <= 1 && page.total.kind === "unknown"));
  assert.ok(result.flatMap(page => page.items).every(item => item.spaces.length === 1 && item.spaces[0] === "project-a"));
  assert.deepEqual(result.flatMap(page => page.items).flatMap(item => item.character_id ? [[item.character_id, item.character_title]] : []).sort(), [["reviewer", "reviewer"], ["writer", "writer"]]);
  const first = result[0]!;
  await assert.rejects(service.page(person, { ...inProject, cursor: first.cursor, query: "changed" }), { code: "memory.conflict" });
  await assert.rejects(service.page({ ...person, project_id: "project-b" }, { ...inProject, cursor: first.cursor }), { code: "memory.conflict" });
  const selected = await service.page(person, { character_id: "writer" });
  assert.deepEqual(selected.items.map(item => item.character_id), ["writer"]);
  assert.deepEqual((await service.page(person, { character_id: "not-owned" })).items, []);
});

test("search and classification filtering read past what does not match and total only what was read whole", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }); await f.open();
  for (const [index, text] of ["Alpha rule", "Beta rule", "Needle rule"].entries()) await f.raw().write({ operation_id: `search-${index}`, text, origin: "person", meta });
  const service = new MemoryService({ access: openAccess, ledger: f.ledger(), backend: f.raw(), managementPages: { scanLimit: 1 } });
  const all = await pages(service, { spaces: ["*"], query: "not-present", limit: 1 });
  // One request reads on through bounded store pages until it has something or the list ends.
  assert.equal(all.length, 1); assert.deepEqual(all[0]!.items, []); assert.equal(all[0]!.exhausted, true);
  assert.equal(all[0]!.scanned, 3); assert.deepEqual(all[0]!.total, { kind: "exact", value: 0 });
  const found = await pages(service, { spaces: ["*"], query: "needle", limit: 1 });
  assert.deepEqual(found.flatMap(page => page.items.map(item => item.text)), ["Needle rule"]);
  const filtered = await pages(service, { spaces: ["*"], filter: { scenes: ["coding"] }, limit: 1 });
  assert.deepEqual(filtered.flatMap(page => page.items), []);
});

test("MEM-15 off management preserves actual expired state and all six kinds without widening write classification", async t => {
  let now = Date.UTC(2026, 9, 23);
  const f = await memoryServiceHome(t, { projects: ["project-a"], now: () => new Date(now) }), service = await f.open();
  for (const kind of ["preference", "convention", "fact", "experience", "habit", "project-decision"]) await f.raw().write({ operation_id: kind, text: `Managed ${kind}`, origin: "person", meta: { ...meta, kind } });
  const expiring = await f.raw().write({ operation_id: "expiring", text: "Expiring active rule", origin: "person",
    meta: { ...meta, classification: { scenes: ["common"], lifecycle: "short-term" }, expires_at_ms: now + 1000 } });
  now += 2000; savePrefs(service, person, "personal", "off");
  const result = await service.page(person, { spaces: ["*"] });
  assert.equal(result.items.length, 7); assert.deepEqual(result.total, { kind: "exact", value: 7 });
  assert.deepEqual(new Set(result.items.map(item => item.kind)), new Set(["preference", "convention", "fact", "experience", "habit", "project-decision"]));
  const expired = result.items.find(item => item.memory_id === expiring.memory_id)!;
  assert.equal(expired.state, "active"); assert.equal(expired.expired, true); assert.equal(expired.state_reason, null);
  assert.deepEqual((await service.page(person, { spaces: ["*"], filter: { expired: true, states: ["active"] } })).items.map(item => item.memory_id), [expiring.memory_id]);
  await assert.rejects(service.page({ ...person, person: false }, { spaces: ["*"] }), { code: "memory.forbidden" });
  await assert.rejects(f.memory().withCaller({ ...person, project_id: "project-a", current_scene: "common" }).page({ ...STORE, owner: "foreign" }), { code: "MEMORY_SCOPE_DENIED" });
});


test("cancellation cannot return an already-read page", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), original = await f.open();
  await original.write(person, { text: "Project rule" });
  const controller = new AbortController();
  const service = new MemoryService({ access: openAccess, ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound,
    page: async input => { const result = await bound.page(input); controller.abort(); return result; },
  })) });
  await assert.rejects(service.page({ ...person, signal: controller.signal }, { spaces: ["project-a"] }), { name: "AbortError" });
  assert.equal((await original.page(person, { spaces: ["project-a"] })).items.length, 1, "failed queries do not mutate the formal entry");
});

test("non-product source metadata is not relabelled and is read past", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }); await f.open();
  await f.raw().write({ operation_id: "external-source", text: "External source rule", origin: "external",
    meta: { ...meta, source: "external-observation" } });
  await f.raw().write({ operation_id: "known-source", text: "Known source rule", origin: "person", meta });
  const seen: Array<Awaited<ReturnType<ReturnType<typeof f.raw>["page"]>>> = [];
  const service = new MemoryService({ access: openAccess, ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound,
    page: async input => { const result = await bound.page(input); seen.push(result); return result; },
  })) });
  const result = await pages(service, { spaces: ["*"], limit: 1 });
  assert.deepEqual(result.flatMap(page => page.items.map(item => item.text)), ["Known source rule"]);
  assert.ok(seen.some(page => page.items.some(item => item.meta.source === "external-observation")), "the store did hand it over");
  assert.equal(result.at(-1)!.exhausted, seen.at(-1)!.exhausted);
  assert.equal(result.at(-1)!.stopped, seen.at(-1)!.stopped);
  assert.equal(result.reduce((sum, page) => sum + page.scanned, 0), seen.reduce((sum, page) => sum + page.scanned, 0));
});

test("M25: changes pushes down spaces and work_id past >900 later changes without leaking another project's or forgotten memories, and preserves memory_session live-identity intersection", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] }), service = await f.open();
  const targetWork = { work_id: "work-earlier", title: "Earlier Architecture Review" };
  const inProjectA: MemoryCaller = { ...person, project_id: "project-a", work: targetWork };
  const inProjectB: MemoryCaller = { ...person, project_id: "project-b", work: targetWork };

  // 1. Authorized surviving memory in project-a under targetWork.
  const keptA = await service.write({ ...inProjectA, operation_id: "op-kept-a" }, { text: "Keep Postgres migration rule in project-a" });
  assert.ok(keptA.memory);

  // 2. Forgotten memory in project-a under targetWork (removed through service.change).
  const doomedA = await service.write({ ...inProjectA, operation_id: "op-doomed-a" }, { text: "DELETED_SECRET_DOOMED_A" });
  assert.ok(doomedA.memory);
  await service.change({ ...inProjectA, operation_id: "op-remove-doomed-a" }, {
    action: "remove",
    memory_id: doomedA.memory.memory_id,
    expected_version: doomedA.memory.version,
  });

  // 3. Accepted-pending forgotten memory in project-a under targetWork (forgetting accepted before physical ledger scrub).
  const pendingForgottenA = await service.write({ ...inProjectA, operation_id: "op-pending-forgotten-a" }, { text: "PENDING_FORGOTTEN_SECRET_TEXT" });
  assert.ok(pendingForgottenA.memory);
  f.ledger().forgetting.accept({
    selection_mode: "exact-identities",
    actor_id: person.actor_id,
    operation_id: "op-accept-pending-forget",
    memories: [{ memory_id: pendingForgottenA.memory.memory_id, version: pendingForgottenA.memory.version }],
    candidates: [],
    source_event_ids: [],
  });

  // 4. Unauthorized project-b memory under the exact same targetWork.work_id.
  const secretB = await service.write({ ...inProjectB, operation_id: "op-secret-b" }, { text: "UNAUTHORIZED_PROJECT_B_RULE" });
  assert.ok(secretB.memory);

  // 5. Session-bound memories (one kept, one removed) in project-a under targetWork to verify caller.memory_session intersection.
  const codingPluginId = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const session = await f.adapter().createSession({
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "project-a",
    plugin_id: codingPluginId,
    install_id: "coding",
    role_id: "coding",
    title: "Session bound to targetWork",
  });
  const sessionCaller: MemoryCaller = {
    ...inProjectA,
    session_id: session.session_id,
    current_scene: "coding",
    memory_session: {
      session: { session_id: session.session_id, runtime_id: "prologue" },
      current_scene: "coding",
      target: { kind: "coding", id: "cs-target", project_id: "project-a", plugin_id: codingPluginId, provider_id: codingPluginId },
    },
  };
  const sessionKept = await service.write(
    { ...sessionCaller, operation_id: "op-session-kept" },
    { text: "Live session-only rule", classification: { scenes: ["coding"], lifecycle: "session" } },
  );
  const sessionRemoved = await service.write(
    { ...sessionCaller, operation_id: "op-session-removed" },
    { text: "REMOVED_SESSION_SECRET", classification: { scenes: ["coding"], lifecycle: "session" } },
  );
  assert.ok(sessionKept.memory && sessionRemoved.memory);
  await service.change(
    { ...sessionCaller, operation_id: "op-remove-session-mem" },
    { action: "remove", memory_id: sessionRemoved.memory.memory_id, expected_version: sessionRemoved.memory.version },
  );

  // 6. Append >900 newer memory changes from other works in project-a (exceeding the previous 200 * 4 = 800 pre-filter cap).
  f.ledger().transaction(() => {
    for (let i = 0; i < 940; i++) {
      const ts = new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + i * 1000).toISOString();
      f.ledger().saveChange({
        change_id: `later-noise-${i}`,
        actor_id: person.actor_id,
        spaces: ["project-a"],
        kind: "kept",
        memory_id: `noise-mem-${i}`,
        text: `Later work memory ${i}`,
        by: "person",
        rule: null,
        reason: null,
        work: { work_id: `work-later-${i % 25}`, title: `Later Work ${i % 25}` },
        at: ts,
        undoable: false,
        undo: null,
        state: "active",
      });
    }
  });

  // Query targetWork changes in project-a without memory_session.
  const changesA = await service.changes(person, { work_id: targetWork.work_id });
  assert.ok(changesA.some(change => change.memory_id === keptA.memory!.memory_id && change.text === "Keep Postgres migration rule in project-a"),
    "earlier work's kept memory change is still returned past >900 newer changes");
  assert.ok(changesA.every(change => change.work?.work_id === targetWork.work_id), "only the requested work_id is returned");
  assert.ok(changesA.every(change => !change.spaces.includes("project-b") && !change.text.includes("UNAUTHORIZED_PROJECT_B_RULE")),
    "unauthorized project-b changes never leak");
  for (const forgottenId of [doomedA.memory.memory_id, pendingForgottenA.memory.memory_id, sessionRemoved.memory.memory_id]) {
    const rows = changesA.filter(change => change.memory_id === forgottenId);
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.equal(row.text, "", `forgotten memory ${forgottenId} text must be scrubbed`);
      assert.equal(row.reason, null, `forgotten memory ${forgottenId} reason must be scrubbed`);
      assert.equal(row.trigger_evidence, undefined, `forgotten memory ${forgottenId} trigger_evidence must be omitted`);
      assert.equal(row.undoable, false, `forgotten memory ${forgottenId} must not remain undoable`);
    }
  }

  // Query targetWork changes with caller.memory_session bound: only live canonical session identities survive intersection.
  const boundChanges = await service.changes(sessionCaller, { work_id: targetWork.work_id });
  assert.deepEqual(
    boundChanges.map(change => [change.memory_id, change.text]),
    [[sessionKept.memory.memory_id, "Live session-only rule"]],
    "memory_session intersection keeps only live session memories and excludes removed/non-session ones",
  );
});
