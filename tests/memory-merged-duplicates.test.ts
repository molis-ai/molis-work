import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MemoryService, type MemoryBackendPort, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome, observeMemoryBackend, originalMemorySources } from "./fixtures/memory-service-home.js";

// A duplicate that upkeep merges is switched off, not deleted: nothing shows it, undo brings it back as itself, and it is
// forgotten with the memory it was merged into (specs/memory-redesign §4.3).
const person = (operation_id?: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true, purpose: "management",
  ...(operation_id ? { operation_id } : {}) });
const project = { scope: "project", owner: "project-a" } as const;
const KEPT = "Release notes start with the breaking changes", TWIN = "Release notes begin with breaking changes", OLDEST = "Begin release notes with what breaks";

async function fixture(t: TestContext, sourceSession?: (ref: { event_id: string }) => string | undefined) {
  const originals = originalMemorySources(["project-a"]);
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, ...(sourceSession ? { sourceSession } : {}) });
  let service = await f.open(), at = Date.now() - 60_000;
  t.mock.timers.enable({ apis: ["Date"], now: at });
  /** An automatic memory with the attribution upkeep needs; what it says comes only from here. */
  const seed = async (text: string): Promise<string> => {
    t.mock.timers.setTime(at += 1_000);
    const entry = await f.raw().write({ ...project, operation_id: `seed-${at}`, text, origin: `Seen: ${text}`,
      meta: { kind: "convention", source: "auto", basis: "repeated", approved_by: { by: "person" }, classification: { scenes: ["common"], lifecycle: "long-term" },
        evidence: [{ kind: "said", text, at_ms: at }] } });
    await service.change(person(`confirm-${at}`), { action: "update", memory_id: entry.memory_id, expected_version: entry.version, text });
    return entry.memory_id;
  };
  const merge = (memory: MemoryService, ...duplicates: [string, string][]) => memory.upkeep(person(), { projects: ["project-a"], tidy: async () => ({ duplicates, conflicts: [] }) });
  return { ...f, seed, merge, service: () => service,
    reopen: async () => { await f.close(); service = await f.open(); return service; },
    entry: async (id: string) => (await f.raw().list(project.scope, project.owner)).find(one => one.memory_id === id),
    texts: async () => (await service.list(person(), { scope: "project" })).items.map(item => item.text).sort(),
    mergedChange: async () => (await service.changes(person(), { scope: "project" })).find(change => change.kind === "merged" && change.state === "active"),
    failing: (part: (bound: MemoryBackendPort) => Partial<MemoryBackendPort>) => new MemoryService({ ledger: f.ledger(),
      backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, ...part(bound) })) }) };
}

/** Every value the Home's own memory log and notes hold, as stored. */
function storedText(home: string, tables: readonly string[]): string {
  const db = new DatabaseSync(join(home, "home", "home.db"), { readOnly: true });
  try { return tables.map(table => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).join("\n"); } finally { db.close(); }
}

test("a merged duplicate is in no view, and undo after a restart brings it back exactly as it was", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN), before = (await f.entry(twin))!;
  assert.deepEqual((await f.service().page(person(), { scope: "project" })).total, { kind: "exact", value: 2 });
  assert.equal((await f.merge(f.service(), [kept, twin])).merged, 1);

  assert.ok((await f.storedBodies(twin)).some(body => body.includes(TWIN)), "its words stay in the encrypted store, which is where forgetting has to remove them");

  const service = await f.reopen(), away = (await f.entry(twin))!;
  assert.deepEqual([away.text, away.version, away.disabled?.reason, away.meta], [TWIN, before.version + 1, "merged", before.meta], "its own record keeps it whole");
  assert.deepEqual(await f.texts(), [KEPT]);
  const page = await service.page(person(), { scope: "project" });
  assert.deepEqual([page.items.map(item => item.memory_id), page.total], [[kept], { kind: "exact", value: 1 }]);
  const paused = await service.page(person(), { scope: "project", filter: { states: ["disabled"] } });
  assert.deepEqual([paused.items, paused.total], [[], { kind: "exact", value: 0 }], "nor among what is switched off");
  assert.deepEqual((await service.exportScope(person(), "project")).entries.map(entry => entry.text), [KEPT]);
  assert.deepEqual((await service.recall(person(), { scopes: ["project"] })).items.map(item => item.memory_id), [kept]);
  await assert.rejects(service.history(person(), twin), { code: "memory.not_found" });
  await assert.rejects(service.change(person("enable-twin"), { action: "enable", memory_id: twin }), { code: "memory.not_found" });
  assert.equal((await f.merge(service, [kept, twin])).merged, 0);

  const change = (await f.mergedChange())!;
  assert.deepEqual([change.memory_id, change.text, change.undoable], [kept, KEPT, true]);
  assert.match(change.reason!, new RegExp(TWIN), "the person can see what was merged before undoing it");
  assert.equal((await service.undo(person("undo-merge"), change.change_id)).change.state, "undone");
  const back = (await f.entry(twin))!;
  assert.deepEqual([back.text, back.version, back.disabled, back.meta, back.origin], [TWIN, before.version + 2, undefined, before.meta, before.origin]);
  assert.deepEqual(await f.texts(), [TWIN, KEPT].sort());
  assert.equal((await f.merge(service, [kept, twin])).merged, 0, "the person kept both: the same pair is not merged again");
  assert.deepEqual(await service.pairs(person(), { scope: "project" }), [], "nor asked about");
});

for (const how of ["remove", "erase", "assistant erase", "move", "batch", "clear"] as const) test(`${how} of a memory takes every duplicate merged into it, for good`, async t => {
  const f = await fixture(t), oldest = await f.seed(OLDEST), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  assert.equal((await f.merge(f.service(), [kept, twin], [oldest, kept])).merged, 2, "the one that took a duplicate in is itself merged next");
  const service = await f.reopen(), target = (await f.entry(oldest))!, merged = (await f.mergedChange())!;
  const versioned = { memory_id: oldest, expected_version: target.version };
  if (how === "remove") await service.change(person("forget"), { action: "remove", ...versioned });
  if (how === "erase") await service.change(person("forget"), { action: "erase", passage: "what breaks", ...versioned });
  // The Assistant may delete only what its erase names, so each duplicate the erase takes along has to be named too.
  if (how === "assistant erase") await new MemoryService({ ledger: f.ledger(), backend: f.raw(), bindEditTargets() {} }).change(
    { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", operation_id: "forget" }, { action: "erase", passage: "what breaks", ...versioned });
  if (how === "move") await service.change(person("forget"), { action: "move", to: "personal", ...versioned });
  if (how === "batch") assert.equal((await service.changeBatch(person("forget"), { scope: "project", action: "remove", items: [versioned] })).complete, true);
  if (how === "clear") {
    const cleared = await service.clearScope(person("forget"), "project");
    assert.deepEqual([cleared.complete, cleared.removed], [true, 1], "the person cleared the one memory they could see");
  }
  assert.deepEqual((await f.raw().list(project.scope, project.owner)).map(entry => entry.text), how.endsWith("erase") ? ["Begin release notes with ••••"] : []);
  assert.deepEqual((await service.listOperations(person(), { scope: "project" })).items, [], "nothing is left to finish");
  await assert.rejects(service.undo(person("undo-after"), merged.change_id), { code: "memory.invalid", text_key: "workbench.memory.error.undo-unavailable" });
  for (const id of [oldest, kept, twin]) assert.deepEqual(await f.storedBodies(id), [], "no readable record of it remains in the encrypted store");
  const rows = (await (await f.reopen()).changes(person(), { scope: "project", limit: 200 })).filter(change => [oldest, kept, twin].includes(change.memory_id!));
  assert.ok(rows.length > 3 && rows.every(change => change.text === "" && change.reason === null && !change.undoable));
});

test("a merge that stopped before it was recorded still leaves nothing behind when the kept memory is forgotten", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  const stopped = f.failing(bound => ({ disable: async input => { await bound.disable(input); throw new Error("stopped after the duplicate was switched off"); } }));
  await assert.rejects(f.merge(stopped, [kept, twin]), /stopped after/);
  assert.deepEqual([(await f.entry(twin))!.disabled?.reason, await f.mergedChange()], ["merged", undefined]);
  const service = await f.reopen();
  await service.change(person("forget"), { action: "remove", memory_id: kept });
  assert.deepEqual(await f.raw().list(project.scope, project.owner), []);
});

test("a merge cut short whose kept memory the person then edits is given up whole: the duplicate comes back, and is forgotten on its own", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN), before = (await f.entry(twin))!;
  const stopped = f.failing(bound => ({ disable: async input => { await bound.disable(input); throw new Error("stopped after the duplicate was switched off"); } }));
  await assert.rejects(f.merge(stopped, [kept, twin]), /stopped after/);
  const edited = "Release notes start with what changed for the reader";
  await f.service().change(person("edit"), { action: "update", memory_id: kept, text: edited });
  const service = await f.reopen();
  await assert.rejects(service.upkeep(person(), { projects: ["project-a"] }), { code: "STORAGE_CONFLICT" });
  assert.deepEqual(await f.texts(), [edited, TWIN].sort());
  const back = (await f.entry(twin))!;
  assert.deepEqual([back.text, back.disabled, back.meta], [TWIN, undefined, before.meta]);
  await service.upkeep(person(), { projects: ["project-a"] });
  await service.change(person("forget"), { action: "remove", memory_id: kept });
  assert.deepEqual(await f.texts(), [TWIN], "never merged, so not forgotten with it");
  await service.change(person("forget-twin"), { action: "remove", memory_id: twin });
  assert.deepEqual(await f.raw().list(project.scope, project.owner), []);
});

test("forgetting that stops while a merged duplicate is being removed keeps both out of use, and the same request finishes it", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  await f.merge(f.service(), [kept, twin]);
  const version = (await f.entry(kept))!.version, request = { action: "remove" as const, memory_id: kept, expected_version: version };
  const stopped = f.failing(bound => ({ tombstone: async input => { if (input.memory_id === twin) throw new Error("disk full"); return bound.tombstone(input); } }));
  await assert.rejects(stopped.change(person("forget"), request), { code: "memory.unavailable" });
  assert.deepEqual(f.ledger().forgetting.read().decisions.map(one => one.memories.map(item => item.memory_id)), [[kept, twin].sort()]);
  const service = await f.reopen();
  assert.deepEqual(await f.texts(), []);
  const [pending] = (await service.listOperations(person(), { scope: "project" })).items;
  assert.deepEqual([pending!.operation_id, pending!.cleanup, pending!.kind === "remove" && pending!.request], ["forget", "pending", request], "the list offers the person's own request again, for the one they named");
  await service.change(person("forget"), request);
  assert.deepEqual(await f.raw().list(project.scope, project.owner), []);
  assert.deepEqual((await service.listOperations(person(), { scope: "project" })).items, []);
});

const plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
async function businessSession(f: Awaited<ReturnType<typeof fixture>>): Promise<MemoryCaller> {
  const session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id, install_id: "coding", role_id: "coding", title: "Business" });
  return { ...person(), session_id: session.session_id, current_scene: "coding",
    memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id, provider_id: plugin_id } } };
}

test("clearing a session takes the duplicate merged into what was learned there, and names only what the person saw", async t => {
  const sourceSession = (ref: { event_id: string }) => ref.event_id.split("|")[1];
  const f = await fixture(t, sourceSession), kept = await f.seed(KEPT), twin = await f.seed(TWIN), other = await f.seed(OLDEST), who = await businessSession(f);
  f.ledger().addSources(LOCAL_PERSON_ACTOR_ID, kept, [{ event_id: `said|${who.session_id}`, version: "1" }], new Date().toISOString());
  await f.merge(f.service(), [kept, twin]);
  const learning = new MemoryService({ ledger: f.ledger(), backend: f.raw(), sourceSession });
  const cleared = await learning.sessionClear.clear({ ...who, operation_id: "clear-session" });
  assert.deepEqual([cleared.complete, cleared.items.map(item => item.kind === "memory" && item.memory_id)], [true, [kept]]);
  assert.deepEqual((await f.raw().list(project.scope, project.owner)).map(entry => entry.memory_id), [other]);
  const removed = (await f.service().changes(person(), { scope: "project" })).filter(change => change.kind === "removed");
  assert.deepEqual(removed.map(change => change.memory_id), [kept]);
});

for (const then of ["undo", "clear", "clear after an unfinished delete"] as const) test(`a memory kept to one session after its merge still answers for its duplicate: ${then}`, async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN), who = await businessSession(f);
  await f.merge(f.service(), [kept, twin]);
  await f.service().change({ ...who, operation_id: "keep-to-session" }, { action: "reclassify", memory_id: kept, expected_version: (await f.entry(kept))!.version,
    kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" } });
  assert.equal((await f.entry(kept))!.meta.session_ref?.id, who.session_id);
  if (then === "undo") {
    const merged = (await f.service().changes(who, { scope: "project" })).find(change => change.kind === "merged")!;
    assert.equal(merged.undoable, true);
    assert.equal((await f.service().undo({ ...who, operation_id: "undo-there" }, merged.change_id)).change.state, "undone");
    assert.equal((await f.entry(twin))!.disabled, undefined);
    return;
  }
  if (then !== "clear") {
    const stopped = f.failing(() => ({ tombstone: async () => { throw new Error("disk full"); } })), forget = { action: "remove" as const, memory_id: kept };
    await assert.rejects(stopped.change({ ...who, operation_id: "forget" }, forget), { code: "memory.unavailable" });
    assert.equal((await f.service().sessionClear.clear({ ...who, operation_id: "clear-session" })).complete, true);
    await f.service().change({ ...who, operation_id: "forget" }, forget);
    assert.deepEqual((await f.service().listOperations(person(), { scope: "project" })).items, []);
    assert.deepEqual(await f.raw().list(project.scope, project.owner), []);
    return;
  }
  // The duplicate has no session of its own, yet goes with the memory it was merged into.
  const cleared = await f.service().sessionClear.clear({ ...who, operation_id: "clear-session" });
  assert.deepEqual([cleared.complete, cleared.items.map(item => item.kind === "memory" && item.memory_id)], [true, [kept]]);
  assert.deepEqual(await f.raw().list(project.scope, project.owner), []);
  assert.deepEqual(await f.storedBodies(twin), []);
});

for (const cleanup of ["done", "pending"] as const) test(`a duplicate whose kept memory is forgotten while it is being switched off stays in view: cleanup ${cleanup}`, async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  const forget = { action: "remove" as const, memory_id: kept };
  const racing = f.failing(bound => ({ disable: async input => {
    if (cleanup === "done") await f.service().change(person("forget-meanwhile"), forget);
    else await assert.rejects(f.failing(() => ({ tombstone: async () => { throw new Error("disk full"); } })).change(person("forget-meanwhile"), forget), { code: "memory.unavailable" });
    return bound.disable(input);
  } }));
  await assert.rejects(f.merge(racing, [kept, twin]), { code: "memory.conflict" });
  if (cleanup === "pending") await f.service().change(person("forget-meanwhile"), forget);
  assert.deepEqual(await f.texts(), [TWIN], "that forgetting never named it, so it must not vanish with no way to reach it");
});

test("a merge finished while its kept memory is about to be forgotten is noticed before the decision", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  const stopped = f.failing(() => ({ disable: async () => { throw new Error("stopped before the duplicate was switched off"); } }));
  await assert.rejects(f.merge(stopped, [kept, twin]), /stopped before/);
  let finish = true;
  const forgetting = f.failing(bound => ({ candidates: { ...bound.candidates, list: async (scope, owner) => {
    if (finish) { finish = false; await f.merge(f.service()); }
    return bound.candidates.list(scope, owner);
  } } }));
  await assert.rejects(forgetting.change(person("forget"), { action: "remove", memory_id: kept }), { code: "memory.conflict", text_key: "workbench.memory.error.delete-changed" });
  assert.deepEqual(f.ledger().forgetting.read().decisions, [], "nothing was decided");
  await f.service().change(person("forget-again"), { action: "remove", memory_id: kept });
  assert.deepEqual(await f.raw().list(project.scope, project.owner), []);
});

test("words of a duplicate being forgotten are not quoted by the merge that once took it in", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  await f.merge(f.service(), [kept, twin]);
  const change = (await f.mergedChange())!;
  await f.service().undo(person("undo"), change.change_id);
  const stopped = f.failing(() => ({ tombstone: async () => { throw new Error("disk full"); } }));
  await assert.rejects(stopped.change(person("forget-twin"), { action: "remove", memory_id: twin }), { code: "memory.unavailable" });
  for (const row of [...await f.service().changes(person(), { scope: "project" }), (await f.service().undo(person("undo-again"), change.change_id)).change])
    assert.ok(!JSON.stringify(row).includes(TWIN), `${row.kind} still quotes it`);
});

test("an erase needs the right to edit every duplicate it takes along, before anything is changed", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  await f.merge(f.service(), [kept, twin]);
  const bound: string[][] = [], before = await f.raw().list(project.scope, project.owner);
  const guarded = new MemoryService({ ledger: f.ledger(), backend: f.raw(), bindEditTargets(ids, effect) {
    bound.push([...ids]); assert.equal(effect, "destructive");
    if (ids.includes(twin)) throw Object.assign(new Error("denied"), { code: "memory.forbidden" });
  } });
  await assert.rejects(guarded.change({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", operation_id: "erase" },
    { action: "erase", passage: "breaking", memory_id: kept, expected_version: (await f.entry(kept))!.version }), { code: "memory.forbidden" });
  assert.deepEqual(bound, [[kept, twin]]);
  assert.deepEqual(await f.raw().list(project.scope, project.owner), before);
});

test("an undo of a merge that stops halfway neither blocks upkeep nor lets it merge the pair again", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  await f.merge(f.service(), [kept, twin]);
  const change = (await f.mergedChange())!;
  const stopped = f.failing(bound => ({ resume: async input => { await bound.resume(input); throw new Error("stopped after the duplicate came back"); } }));
  await assert.rejects(stopped.undo(person("undo"), change.change_id), /stopped after/);
  const service = await f.reopen();
  assert.equal((await f.merge(service, [kept, twin])).merged, 0);
  assert.deepEqual(await f.texts(), [TWIN, KEPT].sort());
  assert.equal((await service.undo(person("undo-again"), change.change_id)).change.state, "undone");
});

test("a change older than the versions Prologue keeps says so, and is not taken for a deleted memory's", async t => {
  const f = await fixture(t), id = await f.seed(KEPT);
  for (let edit = 0; edit < 22; edit++) await f.service().change(person(`edit-${edit}`), { action: "update", memory_id: id, text: `Release notes, draft ${edit}` });
  const changes = (await f.service().changes(person(), { scope: "project", limit: 50 })).filter(change => change.memory_id === id);
  assert.deepEqual([changes[0]!.text, changes[0]!.text_expired], ["Release notes, draft 21", undefined]);
  assert.deepEqual([changes.at(-1)!.text, changes.at(-1)!.text_expired], ["", true]);
  await f.service().change(person("forget"), { action: "remove", memory_id: id });
  assert.ok((await f.service().changes(person(), { scope: "project", limit: 50 })).every(change => change.text === "" && change.text_expired === undefined));
});

test("one memory whose record cannot be read leaves the recent changes of the others whole", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), other = await f.seed(OLDEST);
  await f.close();
  const service = await f.damage("project", "project-a", kept), changes = await service.changes(person(), { scope: "project" });
  assert.deepEqual(changes.map(change => [change.memory_id, change.text, change.text_unreadable, change.undoable]).sort(), [[kept, "", true, false], [other, OLDEST, undefined, changes.find(change => change.memory_id === other)!.undoable]].sort());
  assert.deepEqual((await service.page(person(), { scope: "project" })).items.map(item => item.text), [OLDEST]);
});

test("a merge whose duplicate cannot be read any more is not offered to be undone", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  await f.merge(f.service(), [kept, twin]);
  const merge = (service: MemoryService) => service.changes(person(), { scope: "project" }).then(changes => changes.find(change => change.kind === "merged")!);
  assert.equal((await merge(f.service())).undoable, true);
  const change = await merge(await f.damage("project", "project-a", twin));
  assert.deepEqual([change.text, change.undoable], [KEPT, false]);
});

test("the memory log keeps no words of a memory; recent changes read them back from the version each one applied", async t => {
  const f = await fixture(t), first = "Deploys wait for the smoke test", second = "Deploys wait for the full smoke test";
  const said = "Please remember: deploys wait for the smoke test";
  const saved = await f.service().write({ ...person("say"), person: undefined, consumer: "assistant" }, { scope: "project", text: said, said }, { originals: [said] });
  const id = saved.memory!.memory_id;
  await f.service().change(person("edit-1"), { action: "update", memory_id: id, text: first });
  for (const attempt of ["first answer", "a retry of the same request"])
    assert.equal((await f.service().change(person("edit-2"), { action: "update", memory_id: id, text: second })).change.text, second, attempt);
  await f.service().change(person("pause"), { action: "disable", memory_id: id });
  const kept = await f.seed(KEPT), twin = await f.seed(TWIN);
  await f.merge(f.service(), [kept, twin]);

  const service = await f.reopen();
  const stored = storedText(f.home, ["memory_log", "memory_tasks"]);
  for (const words of [said, first, second, KEPT, TWIN]) assert.ok(!stored.includes(words), `the Home's own database must not hold "${words}"`);
  const changes = (await service.changes(person(), { scope: "project", limit: 50 })).filter(change => change.memory_id === id);
  assert.deepEqual(changes.map(change => [change.kind, change.text]), [["disabled", second], ["edited", second], ["edited", first], ["kept", said]]);
  assert.match(changes.at(-1)!.reason!, /You said: "Please remember: deploys wait for the smoke test"/);
  for (const change of changes) for (const field of ["content", "merged", "applied_version", "operation_id", "undo"]) assert.equal(field in change, false, `${field} stays inside the service`);
});

test("what the person took back out of a merge is asked about, not merged into something else the next night", async t => {
  const f = await fixture(t), oldest = await f.seed(OLDEST), kept = await f.seed(KEPT), twin = await f.seed(TWIN), service = f.service();
  assert.equal((await f.merge(service, [oldest, kept], [oldest, twin])).merged, 2);
  for (const change of (await service.changes(person(), { scope: "project" })).filter(one => one.kind === "merged")) await service.undo(person(), change.change_id);
  assert.deepEqual(await f.texts(), [OLDEST, KEPT, TWIN].sort());

  const report = await f.merge(service, [oldest, kept], [kept, twin]);
  assert.deepEqual([report.merged, report.pairs], [0, 1], "the pair it took apart is left alone, the new one is a question");
  assert.deepEqual(await f.texts(), [OLDEST, KEPT, TWIN].sort());
  assert.deepEqual((await service.pairs(person(), { scope: "project" })).map(pair => [pair.kind, [pair.a.memory_id, pair.b.memory_id].sort()]), [["duplicate", [kept, twin].sort()]]);
});

test("a contradiction with a duplicate merged the same night is asked about with the memory that stayed", async t => {
  const f = await fixture(t), kept = await f.seed(KEPT), twin = await f.seed(TWIN), other = await f.seed("Release notes start with the fixes"), service = f.service();
  const report = await service.upkeep(person(), { projects: ["project-a"], tidy: async () => ({ duplicates: [[kept, twin]], conflicts: [{ a: twin, b: other, why: "Which comes first" }, { a: kept, b: twin, why: "The same memory by now" }] }) });
  assert.deepEqual([report.merged, report.pairs], [1, 1]);
  assert.deepEqual((await service.pairs(person(), { scope: "project" })).map(pair => [pair.kind, pair.a.memory_id, pair.b.memory_id, pair.why]), [["conflict", kept, other, "Which comes first"]]);
});

test("P2-3c an erase re-checks bindEditTargets and beforeEffect for duplicates merged in after initial target binding", async t => {
  await t.test("non-person erase refuses late-merged twin via bindEditTargets before erase_target is minted", async sub => {
    const f = await fixture(sub), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
    const bound: Array<{ ids: string[]; effect: string | undefined }> = [];
    let mergedDuringCopy = false, sawTwinDelete = false;
    const racingBackend = observeMemoryBackend(f.raw(), boundBackend => ({
      ...boundBackend,
      write: async input => {
        const created = await boundBackend.write(input);
        if (!mergedDuringCopy) {
          mergedDuringCopy = true;
          await f.merge(f.service(), [kept, twin]);
        }
        return created;
      },
      previewMutation: async input => {
        if (input.memory_id === twin) sawTwinDelete = true;
        return boundBackend.previewMutation(input);
      },
      tombstone: async input => {
        if (input.memory_id === twin) sawTwinDelete = true;
        return boundBackend.tombstone(input);
      },
      remove: async input => {
        if (input.memory_id === twin) sawTwinDelete = true;
        return boundBackend.remove(input);
      },
    }));
    const guarded = new MemoryService({
      ledger: f.ledger(),
      backend: racingBackend,
      bindEditTargets(ids, effect) {
        bound.push({ ids: [...ids], effect });
        if (ids.includes(twin)) throw Object.assign(new Error("denied"), { code: "memory.forbidden" });
      },
    });
    const keptEntry = (await f.entry(kept))!;
    await assert.rejects(
      guarded.change(
        { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", operation_id: "erase-toctou" },
        { action: "erase", passage: "breaking", memory_id: kept, expected_version: keptEntry.version },
      ),
      (error: unknown) => {
        const e = error as { code?: unknown; details?: Record<string, unknown> };
        assert.equal(e.code, "memory.unavailable");
        assert.equal(e.details?.operation_id, "erase-toctou");
        assert.equal(e.details?.erase, "incomplete");
        assert.equal(e.details?.cause, "memory.forbidden");
        assert.equal(e.details?.original_memory_id, kept);
        return true;
      },
    );
    assert.deepEqual(bound, [
      { ids: [kept], effect: "destructive" },
      { ids: [kept, twin].sort(), effect: "destructive" },
    ]);
    assert.equal(sawTwinDelete, false, "denied late-merged twin must never reach previewMutation/tombstone/remove");
    assert.deepEqual(f.ledger().forgetting.read().decisions, [], "forgetting decision must not be accepted");
    assert.ok(await f.entry(kept), "original kept memory stays intact");
    assert.ok(await f.entry(twin), "late-merged twin stays intact");
  });

  await t.test("beforeEffect revocation after late-merged twin binding blocks minting erase_target", async sub => {
    const f = await fixture(sub), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
    let mergedDuringCopy = false, twinBound = false, sawTwinDelete = false;
    const racingBackend = observeMemoryBackend(f.raw(), boundBackend => ({
      ...boundBackend,
      write: async input => {
        const created = await boundBackend.write(input);
        if (!mergedDuringCopy) {
          mergedDuringCopy = true;
          await f.merge(f.service(), [kept, twin]);
        }
        return created;
      },
      previewMutation: async input => {
        if (input.memory_id === twin) sawTwinDelete = true;
        return boundBackend.previewMutation(input);
      },
    }));
    const guarded = new MemoryService({
      ledger: f.ledger(),
      backend: racingBackend,
      bindEditTargets(ids) {
        if (ids.includes(twin)) twinBound = true;
      },
      beforeEffect() {
        if (twinBound) throw Object.assign(new Error("revoked"), { code: "memory.forbidden" });
      },
    });
    const keptEntry = (await f.entry(kept))!;
    await assert.rejects(
      guarded.change(
        { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", operation_id: "erase-revoked" },
        { action: "erase", passage: "breaking", memory_id: kept, expected_version: keptEntry.version },
      ),
      (error: unknown) => {
        const e = error as { code?: unknown; details?: Record<string, unknown> };
        assert.equal(e.code, "memory.unavailable");
        assert.equal(e.details?.operation_id, "erase-revoked");
        assert.equal(e.details?.erase, "incomplete");
        assert.equal(e.details?.cause, "memory.forbidden");
        assert.equal(e.details?.original_memory_id, kept);
        return true;
      },
    );
    assert.equal(twinBound, true);
    assert.equal(sawTwinDelete, false);
    assert.deepEqual(f.ledger().forgetting.read().decisions, []);
  });

  await t.test("direct person caller re-binds late-merged twin with local_write and succeeds when permitted", async sub => {
    const f = await fixture(sub), kept = await f.seed(KEPT), twin = await f.seed(TWIN);
    const bound: Array<{ ids: string[]; effect: string | undefined }> = [];
    let mergedBeforeFind = false;
    const racingBackend = observeMemoryBackend(f.raw(), boundBackend => ({
      ...boundBackend,
      list: async (scope, owner) => {
        if (!mergedBeforeFind) {
          mergedBeforeFind = true;
          await f.merge(f.service(), [kept, twin]);
        }
        return boundBackend.list(scope, owner);
      },
    }));
    const guarded = new MemoryService({
      ledger: f.ledger(),
      backend: racingBackend,
      bindEditTargets(ids, effect) { bound.push({ ids: [...ids], effect }); },
    });
    await guarded.change(person("erase-person"), { action: "erase", passage: "breaking", memory_id: kept });
    assert.deepEqual(bound, [
      { ids: [kept], effect: "local_write" },
      { ids: [kept, twin].sort(), effect: "local_write" },
    ]);
    assert.deepEqual((await f.raw().list(project.scope, project.owner)).map(entry => entry.text), ["Release notes start with the •••• changes"]);
  });
});
