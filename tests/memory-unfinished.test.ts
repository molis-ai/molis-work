import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import { defaultPrefs, MemoryService, openMemoryLedger, purgeProjectMemories, type MemoryBackendPort, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { ensureSystemAgentService, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { memoryServiceHome, observeMemoryBackend, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { noteUse } from "./fixtures/memory-uses.js";

// What the person decided and a stop cut short is finished without them (specs/memory-redesign §4.3), and what they turned
// down does not come back by itself (MR-06).
const person = (operation_id?: string, project_id: string | null = "project-a"): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "ui", person: true,
  purpose: "management", ...(operation_id ? { operation_id } : {}) });
const project = { scope: "project", owner: "project-a" } as const;
const TEXT = "Deploys wait for the full smoke test";

async function fixture(t: TestContext) {
  const f = await memoryServiceHome(t, { projects: ["project-a"] });
  let service = await f.open();
  return { ...f, service: () => service, reopen: async () => { await f.close(); service = await f.open(); return service; },
    write: async (text: string, id: string) => (await service.write(person(id), { scope: "project", text, kind: "convention" })),
    left: async () => (await f.raw().list(project.scope, project.owner)).map(entry => entry.text),
    waiting: async () => (await service.listOperations(person(), { scope: "project" })).items,
    stopping: (part: (bound: MemoryBackendPort) => Partial<MemoryBackendPort>) => new MemoryService({ ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, ...part(bound) })) }) };
}
const stop = async (): Promise<never> => { throw new Error("stopped"); };
/** Every way Prologue is asked to take something away for good, after the decision. */
const cutShort = { tombstone: stop, remove: stop, applyBatch: stop, clearScope: stop, purgeSessionTarget: stop };

for (const how of ["remove", "erase", "move", "undo", "batch", "clear"] as const) test(`${how} cut short after the decision is finished at the next start, once`, async t => {
  const f = await fixture(t), saved = await f.write(TEXT, "write"), memory = saved.memory!, stopped = f.stopping(() => cutShort), target = { memory_id: memory.memory_id, expected_version: memory.version };
  const request = {
    remove: () => stopped.change(person("decided"), { action: "remove", ...target }),
    erase: () => stopped.change(person("decided"), { action: "erase", passage: "full smoke test", ...target }),
    move: () => stopped.change(person("decided"), { action: "move", to: "personal", ...target }),
    undo: () => stopped.undo(person("decided"), saved.change_id!),
    batch: () => stopped.changeBatch(person("decided"), { scope: "project", action: "remove", items: [target] }),
    clear: () => stopped.clearScope(person("decided"), "project"),
  }[how];
  await assert.rejects(request(), { code: "memory.unavailable" });
  assert.equal(f.ledger().forgetting.read().decisions.length, 1, "decided");
  assert.ok((await f.left()).includes(TEXT), "and nothing taken away yet");

  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual(await f.left(), how === "erase" ? ["Deploys wait for the ••••"] : []);
  if (how === "move") assert.deepEqual((await service.list(person(), { scope: "personal" })).items.map(item => item.text), [TEXT]);
  assert.deepEqual(await f.waiting(), [], "the person has nothing left to finish");
  const changes = await service.changes(person(), { scope: "all", limit: 50 });
  const row = { remove: "removed", erase: "edited", move: "moved", undo: "kept", batch: "removed", clear: "cleared" }[how];
  assert.ok(changes.some(change => change.kind === row), `recent changes says what happened: ${changes.map(change => change.kind)}`);
  assert.ok(changes.filter(change => change.memory_id === memory.memory_id).every(change => change.text === "" && !change.undoable));
  if (how === "undo") assert.equal(changes.find(change => change.change_id === saved.change_id)!.state, "undone");
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 0, waiting: 0, failures: [] });
  assert.deepEqual(await service.changes(person(), { scope: "all", limit: 50 }), changes);
  assert.deepEqual(await f.storedBodies(memory.memory_id), [], "no readable record of it remains in the encrypted store");
});

test("clearing a session cut short after the decision is finished at the next start", async t => {
  const f = await fixture(t), plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id, install_id: "coding", role_id: "coding", title: "Business" });
  const who: MemoryCaller = { ...person("decided"), session_id: session.session_id, current_scene: "coding",
    memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id, provider_id: plugin_id } } };
  await f.service().write({ ...who, operation_id: "write" }, { scope: "project", text: TEXT, kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" } });
  assert.equal((await f.stopping(() => cutShort).sessionClear.clear(who)).complete, false);
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await f.left(), (await service.sessionClear.clear(who)).complete], [[], true]);
});

test("a move or an erase that stopped before the original was given up is not finished behind the person's back: asked again, it is", async t => {
  const f = await fixture(t), all = async () => [...await f.left(), ...(await f.raw().list("personal", LOCAL_PERSON_ACTOR_ID)).map(entry => entry.text)].sort();
  // A cancel looks exactly like a stop here, and after a cancel nothing more is written (C-09).
  const halves = [["move", { action: "move", to: "personal" }, "Alpha"], ["erase", { action: "erase", passage: "secret" }, "Beta secret"], ["move", { action: "move", to: "personal" }, "Gamma"]] as const, asked: (() => Promise<unknown>)[] = [];
  for (const [id, request, text] of halves) {
    const memory_id = (await f.write(text, `write-${text}`)).memory!.memory_id, ask = (service: MemoryService, operation = `${id}-${text}`) => service.change(person(operation), { memory_id, ...request });
    const giving = t.mock.method(f.ledger().forgetting, "accept", () => { throw new Error("stopped before the original was given up"); });
    await assert.rejects(ask(f.service()), { code: "memory.unavailable" }); giving.mock.restore();
    // The same request again, or asked for anew, as a page opened again does.
    asked.push(() => ask(f.service(), text === "Gamma" ? undefined : `anew-${text}`));
  }
  const twice = ["Alpha", "Alpha", "Beta secret", "Beta ••••", "Gamma", "Gamma"];
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 0, waiting: 0, failures: [] });
  await service.upkeep(person(), { projects: ["project-a"] });
  assert.deepEqual([await all(), f.ledger().forgetting.read().decisions], [twice.sort(), []]);
  for (const again of asked) await again();
  assert.deepEqual(await all(), ["Alpha", "Beta ••••", "Gamma"]);
});

test("an erase finished later stays the Assistant's own, and leaves the copy as the person has it by then", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, work = { work_id: "work", title: "Release" };
  const stopped = new MemoryService({ ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, ...cutShort })), bindEditTargets() {} });
  await assert.rejects(stopped.change({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", by: "assistant", work, operation_id: "decided" },
    { action: "erase", passage: "full smoke test", memory_id: memory.memory_id, expected_version: memory.version }), { code: "memory.unavailable" });
  const copy = (await f.service().list(person(), { scope: "project" })).items[0]!;
  await f.service().change(person("edit"), { action: "update", memory_id: copy.memory_id, text: "Deploys wait for the tests" });
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await f.left(), await f.waiting()], [["Deploys wait for the tests"], []]);
  const erased = (await service.changes(person(), { scope: "project" })).find(change => change.memory_id === copy.memory_id && change.by === "assistant")!;
  assert.deepEqual([erased.kind, erased.text, erased.work], ["edited", "Deploys wait for the ••••", work]);
  assert.deepEqual(await f.storedBodies(memory.memory_id), []);
});

test("an erase whose cleanup stopped cannot be asked for again or deleted by hand; tidying now finishes it", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, target = { memory_id: memory.memory_id };
  const erase = (service: MemoryService, id: string) => service.change(person(id), { action: "erase", passage: "full smoke test", ...target });
  await assert.rejects(erase(f.stopping(() => cutShort), "decided"), { code: "memory.unavailable", text_key: "workbench.memory.error.erase-cleanup" });
  await assert.rejects(erase(f.service(), "again"), { code: "memory.not_found" });
  await assert.rejects(f.service().change(person("by-hand"), { action: "remove", ...target }), { code: "memory.not_found" });
  assert.ok((await f.left()).includes(TEXT), "still waiting to be cleaned up");
  await f.service().upkeep(person(), { projects: ["project-a"] });
  assert.deepEqual([await f.left(), await f.waiting()], [["Deploys wait for the ••••"], []]);
  assert.deepEqual(await f.storedBodies(memory.memory_id), []);
});

test("an erase is finished even when its copy has been forgotten too", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!;
  await assert.rejects(f.stopping(() => cutShort).change(person("decided"), { action: "erase", passage: "full smoke test", memory_id: memory.memory_id, expected_version: memory.version }), { code: "memory.unavailable" });
  await f.service().change(person("forget-copy"), { action: "remove", memory_id: (await f.service().list(person(), { scope: "project" })).items[0]!.memory_id });
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await f.left(), await f.waiting()], [[], []]);
  assert.equal((await service.changes(person(), { scope: "project" })).filter(change => change.memory_id === memory.memory_id && change.kind === "removed").length, 1);
});

test("the twin of an accepted suggestion was never turned down: it is forgotten with the memory", async t => {
  const f = await fixture(t), propose = (id: string, text: string) => f.service().propose({ ...person(id), work: { work_id: id, title: id } }, { scope: "project", text, kind: "convention", basis: "inferred", why: "Seen in the release work", from: "work" });
  const first = await propose("one", TEXT), hidden = t.mock.method(f.ledger(), "candidates", () => []), twin = await propose("two", TEXT);
  hidden.mock.restore();
  const memory = (await f.service().accept(person("yes"), first.candidate_id)).memory!;
  assert.equal(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).find(note => note.candidate_id === twin.candidate_id)!.state, "discarded");
  await f.service().change(person("forget"), { action: "remove", memory_id: memory.memory_id });
  assert.deepEqual(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID), []);
  assert.equal((await propose("three", TEXT)).state, "pending");
});

test("one damaged plan keeps nothing else waiting, and what was being cleared in a deleted project goes with it", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, at = new Date().toISOString();
  await assert.rejects(f.stopping(() => cutShort).change(person("decided"), { action: "remove", memory_id: memory.memory_id, expected_version: memory.version }), { code: "memory.unavailable" });
  f.ledger().saveTask("scope-clear", LOCAL_PERSON_ACTOR_ID, "no-parts", { ...project, started: true }, at);
  f.ledger().saveTask("batch", LOCAL_PERSON_ACTOR_ID, "no-binding", { ...project, groups: [], action: "disable", started: true, complete: false, binding: "{" }, at);
  const seen: unknown[] = [];
  await f.service().upkeep(person("tonight"), { projects: ["project-a"], onUnfinished: error => seen.push(error) });
  assert.deepEqual([await f.left(), seen.length], [[], 2]);
  f.ledger().forgetScopes({ scopes: [project], project_id: "project-a", prefs_keys: [], signal_prefixes: [] });
  assert.deepEqual(await f.service().resumeUnfinished(person("start", null), []), { finished: 0, waiting: 0, failures: [] });
});

test("an edit Prologue took just before the stop gets its line at the next start, and the same request sent again adds nothing", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, request = { action: "update" as const, memory_id: memory.memory_id, text: "Deploys wait for the tests" };
  const line = t.mock.method(f.ledger(), "saveChange", () => { throw new Error("stopped before the line was written"); });
  await assert.rejects(f.service().change(person("edit"), request), /stopped before the line/);
  line.mock.restore();
  const shown = async (service: MemoryService) => (await service.changes(person(), { scope: "project" })).map(change => [change.kind, change.text, change.by]);
  assert.deepEqual(await shown(f.service()), [["kept", TEXT, "person"]], "the edit is in effect and nothing says so");
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 0, waiting: 0, failures: [] });
  const lines = [["edited", request.text, "person"], ["kept", TEXT, "person"]];
  assert.deepEqual(await shown(service), lines);
  assert.deepEqual((await service.history(person(), memory.memory_id)).revisions.map(revision => [revision.version, revision.by]), [[1, "person"], [2, "person"]]);
  const again = await service.change(person("edit"), request);
  assert.deepEqual([again.memory!.version, again.change.undoable], [2, true]);
  assert.deepEqual(await shown(service), lines);
  // It is taken back like any other edit, and so is a pause.
  assert.equal((await service.undo(person("undo"), again.change.change_id)).change.state, "undone");
  assert.equal((await service.list(person(), { scope: "project" })).items[0]!.text, TEXT);
  const pause = t.mock.method(f.ledger(), "saveChange", () => { throw new Error("stopped before the line was written"); });
  await assert.rejects(service.change(person("pause"), { action: "disable", memory_id: memory.memory_id }), /stopped before the line/);
  pause.mock.restore();
  const later = await f.reopen(); await later.resumeUnfinished(person(), ["project-a"]);
  const paused = (await later.changes(person(), { scope: "project" })).find(change => change.kind === "disabled")!;
  assert.equal((await later.undo(person("undo-pause"), paused.change_id)).change.state, "undone");
  assert.equal((await later.list(person(), { scope: "project" })).items[0]!.state, "active");
});

test("a learned correction the person accepted just before the stop is theirs, and accepting it again answers", async t => {
  const sources = originalMemorySources(["project-a"]), extraction = scriptedMemoryExtraction(), said = "Release notes are a table now";
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port, generate: extraction.generate });
  let service = await f.open(); service.savePrefs(person(), "project", "assisted");
  const memory = (await service.write(person("seed"), { scope: "project", text: "Release notes are prose", kind: "fact" })).memory!;
  for (const text of ["Release notes are a page", "Release notes are a list"]) await service.change(person(text), { action: "update", memory_id: memory.memory_id, text });
  extraction.set([{ text: said, scope: "project", kind: "convention", basis: "explicit", quote: said, supersedes: memory.memory_id }]);
  const learned = await service.learnFromWork({ ...person("learn"), consumer: "assistant", current_scene: "assistant", source_use: "learning", person: false }, { said: [said], sources: [sources.add("said-once", said)] });
  const candidate = learned.learned[0]!.candidate_id!, line = t.mock.method(f.ledger(), "addRevision", () => { throw new Error("stopped before the line was written"); });
  await assert.rejects(service.accept(person("accept"), candidate), /stopped before the line/); line.mock.restore();
  await f.close(); service = await f.open(); await service.resumeUnfinished(person(), ["project-a"]); await service.upkeep(person(), { projects: ["project-a"] });
  assert.deepEqual(f.ledger().revisions(memory.memory_id).at(-1), { ...f.ledger().revisions(memory.memory_id).at(-1), version: 4, change: "replaced", by: "person" });
  assert.equal((await service.accept(person("accept"), candidate)).memory!.text, said);
});

test("a paused memory comes in paused by the person who imported it", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!;
  await f.service().change(person("pause"), { action: "disable", memory_id: memory.memory_id });
  const pack = await f.service().exportScope(person(), "project");
  await f.service().change(person("remove"), { action: "remove", memory_id: memory.memory_id });
  await f.service().importScope(person("import"), "project", pack);
  await f.service().upkeep(person(), { projects: ["project-a"] });
  const [came] = await f.raw().list(project.scope, project.owner);
  assert.deepEqual(f.ledger().revisions(came!.memory_id).map(revision => [revision.version, revision.change, revision.by]), [[1, "created", "person"], [2, "edited", "person"]]);
});

test("a save sent again never decides anew: what it would meet may have changed since", async t => {
  const f = await fixture(t), save = { scope: "project", kind: "convention" } as const;
  // It named the memory it replaces and stopped before reading it; the person has edited that memory since.
  const named = (await f.write(TEXT, "seed")).memory!, replacing = { ...save, text: "Deploys never wait", replaces: named.memory_id };
  await assert.rejects(f.stopping(() => ({ screen: stop })).write(person("replace"), replacing), /stopped/);
  await f.service().change(person("later"), { action: "update", memory_id: named.memory_id, text: "Deploys wait for both tests" });
  await assert.rejects(f.service().write(person("replace"), replacing), { code: "memory.conflict" });
  // It met a duplicate and stopped before saying so; the person has forgotten that memory since.
  const repeated = { ...save, text: "Releases need two reviews" }, met = (await f.service().write(person("seed-2"), repeated)).memory!;
  let effects = 0;
  const meeting = new MemoryService({ ledger: f.ledger(), backend: f.raw(), beforeEffect: () => { if (++effects === 2) throw new Error("stopped"); } });
  await assert.rejects(meeting.write(person("repeat"), repeated), /stopped/);
  await f.service().change(person("forget"), { action: "remove", memory_id: met.memory_id });
  await assert.rejects(f.service().write(person("repeat"), repeated), { code: "memory.conflict" });
  // Refused while saving was off; it stays refused once saving is on again.
  const assistant: MemoryCaller = { ...person("off"), consumer: "assistant", person: false, current_scene: "assistant" }, off = { ...save, text: "Never on Friday", said: "Never on Friday" };
  f.service().savePrefs(person(), "project", { form: false });
  assert.equal((await f.service().write(assistant, off, { originals: [off.said] })).outcome, "refused");
  f.service().savePrefs(person(), "project", { form: true });
  await assert.rejects(f.service().write(assistant, off, { originals: [off.said] }), { code: "memory.conflict" });
  assert.deepEqual(await f.left(), ["Deploys wait for both tests"]);
});

test("one save delivered twice at once is saved once, and asking again still gets its answer", async t => {
  const f = await fixture(t), request = { scope: "project", text: TEXT, kind: "convention", said: TEXT } as const;
  let at = Date.parse("2026-12-20T00:00:00Z");
  const deliver = () => new MemoryService({ ledger: f.ledger(), backend: f.raw(), now: () => new Date(at += 1000) }).write(person("save"), request);
  const [first, second] = await Promise.allSettled([deliver(), deliver()]), saved = (first as PromiseFulfilledResult<Awaited<ReturnType<typeof deliver>>>).value.memory!;
  assert.deepEqual([first!.status, second!.status], ["fulfilled", "rejected"], "the second cannot tell yet what became of the first");
  for (const answer of [await deliver(), await deliver()]) assert.deepEqual([answer.outcome, answer.memory!.memory_id], ["written", saved.memory_id]);
  assert.deepEqual(await f.left(), [TEXT]);
});

test("a missed version is credited to the request Prologue took it from, once that request can no longer say so itself", async t => {
  const f = await fixture(t), seed = async (text: string) => (await f.write(text, `seed-${text}`)).memory!, a = await seed("Alpha"), b = await seed("Beta");
  const by = async (service: MemoryService, id: string) => (await service.history(person(), id)).revisions.map(revision => [revision.version, revision.change, revision.by]);
  const cancelled = async (work: () => Promise<unknown>) => {
    const line = t.mock.method(f.ledger(), "addRevision", () => { throw new Error("stopped before the line was written"); });
    await assert.rejects(work(), /stopped before the line/); line.mock.restore();
  };
  // The Assistant's edit never reached Prologue; the person's own did.
  const assistant: MemoryCaller = { ...person("assistant-edit"), consumer: "assistant", person: false, current_scene: "assistant" };
  await assert.rejects(f.stopping(() => ({ update: stop })).change({ ...assistant, person: true }, { action: "restore", memory_id: a.memory_id, version: 9 }), { code: "memory.not_found" });
  await cancelled(() => f.service().change(person("edit"), { action: "update", memory_id: a.memory_id, text: "Alpha two" }));
  await cancelled(() => f.service().write(person("replace"), { scope: "project", text: "Beta two", kind: "convention", replaces: b.memory_id }));
  const now = Date.now(), upkeep = (after: number) => new MemoryService({ ledger: f.ledger(), backend: f.raw(), startedAt: new Date(now - 3_600_000).toISOString(), now: () => new Date(now + after) })
    .upkeep(person(), { projects: ["project-a"] });
  // Moments later the request may still be about to write its line.
  await upkeep(1000);
  assert.equal(f.ledger().revisions(a.memory_id).length, 1);
  // The next day it is not, whether or not the process has ended since.
  await upkeep(86_400_000);
  assert.deepEqual(await by(f.service(), a.memory_id), [[1, "created", "person"], [2, "edited", "person"]]);
  assert.deepEqual(await by(f.service(), b.memory_id), [[1, "created", "person"], [2, "replaced", "person"]]);
  assert.deepEqual((await f.service().changes(person(), { scope: "project" })).filter(change => change.memory_id === a.memory_id).map(change => [change.kind, change.by]), [["edited", "person"], ["kept", "person"]]);
  // A save does not say which memory it made until it is sent again.
  await cancelled(() => f.write("Delta", "save"));
  const service = await f.reopen(), made = (await service.list(person(), { scope: "project" })).items.find(item => item.text === "Delta")!;
  await service.resumeUnfinished(person(), ["project-a"]);
  await service.upkeep(person(), { projects: ["project-a"] });
  assert.deepEqual(await by(service, made.memory_id), [[1, "created", "unknown"]]);
  await f.write("Delta", "save");
  assert.deepEqual(await by(service, made.memory_id), [[1, "created", "person"]]);
});

test("a finished request keeps no row of its own; one that recorded no change is cleared a month later", async t => {
  const f = await fixture(t), rows = () => f.ledger().tasks("operation", LOCAL_PERSON_ACTOR_ID).map(row => row.id);
  const memory = (await f.write(TEXT, "write")).memory!;
  await f.service().change(person("edit"), { action: "update", memory_id: memory.memory_id, text: "Deploys wait for the tests" });
  await f.service().change(person("pause"), { action: "disable", memory_id: memory.memory_id });
  const other = (await f.write("Nobody deploys on a Friday", "other")).memory!;
  await f.service().change(person("forget"), { action: "remove", memory_id: other.memory_id });
  assert.deepEqual(rows(), []);
  assert.equal((await f.service().change(person("edit"), { action: "update", memory_id: memory.memory_id, text: "Deploys wait for the tests" }).catch(error => error)).code, "STORAGE_CONFLICT", "an old request still answers for the version it was about");
  assert.equal((await f.write("Deploys wait for the tests", "again")).outcome, "duplicate");
  assert.deepEqual(rows(), ["again"]);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: now + 29 * 86_400_000 });
  await f.service().upkeep(person("day-29"), { projects: ["project-a"] });
  assert.deepEqual(rows(), ["again"]);
  t.mock.timers.setTime(now + 31 * 86_400_000);
  await f.service().upkeep(person("day-31"), { projects: ["project-a"] });
  assert.deepEqual(rows(), []);
});

test("a clear the person confirmed but nothing accepted, and a pause that stopped halfway, are left for them", async t => {
  const f = await fixture(t), seed = async (text: string) => (await f.write(text, `seed-${text}`)).memory!, items = [await seed("One"), await seed("Two"), await seed("Three")].map(({ memory_id }) => ({ memory_id }));
  const states = async (service: MemoryService) => (await service.list(person(), { scope: "project" })).items.map(item => `${item.text} ${item.state}`).sort();
  const accept = t.mock.method(f.ledger().forgetting, "accept", () => { throw new Error("disk full"); });
  await assert.rejects(f.service().clearScope(person("clear"), "project"), { code: "memory.unavailable" });
  accept.mock.restore();
  // The page closed while Prologue had paused only the first: the call is cancelled, and that is all this Home ever sees of it.
  const cancel = new AbortController(), pause = { scope: "project", action: "disable", items } as const;
  const closing = f.stopping(bound => ({ applyBatch: async ({ preview }) => {
    const [{ expectedVersion, operationId, mutation, ref }] = preview.decision.items as [typeof preview.decision.items[number]];
    await bound.disable({ ...project, memory_id: ref.id, expected_version: expectedVersion, operation_id: operationId, reason: (mutation as { reason: string }).reason });
    cancel.abort(new Error("cancelled")); throw cancel.signal.reason;
  } }));
  await assert.rejects(closing.changeBatch({ ...person("pause"), signal: cancel.signal }, pause), /cancelled/);
  const halfway = ["One disabled", "Three active", "Two active"];
  await f.service().upkeep(person("tonight"), { projects: ["project-a"] });
  assert.deepEqual(await states(f.service()), halfway, "neither the same night");
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 0, waiting: 0, failures: [] });
  assert.deepEqual([await states(service), f.ledger().forgetting.read().decisions], [halfway, []], "nor at the next start");
  assert.deepEqual((await f.waiting()).map(item => [item.kind, item.operation_id, item.forgetting]), [["batch", "pause", "not-accepted"], ["scope-clear", "clear", "not-accepted"]]);
  // What was paused by then says who did it, and can be taken back.
  const paused = async () => (await service.changes(person(), { scope: "project" })).filter(change => change.kind === "disabled").map(change => [change.text, change.by, change.undoable]).sort();
  assert.deepEqual(await paused(), [["One", "person", true]]);
  assert.equal((await service.changeBatch(person("pause"), pause)).complete, true);
  assert.ok((await service.list(person(), { scope: "project" })).items.every(item => item.state_reason === "person"), "paused by the person, one by one or together");
  assert.deepEqual([await states(service), await paused()], [["One disabled", "Three disabled", "Two disabled"], [["One", "person", true], ["Three", "person", true], ["Two", "person", true]]]);
});

for (const how of ["clear", "batch", "session"] as const) test(`${how} cancelled after its first decision: only that one is finished, and asked again the rest goes too`, async t => {
  const f = await fixture(t), character = { id: "reviewer", title: "Reviewer" }, plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", cancel = new AbortController();
  const session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id, install_id: "coding", role_id: "coding", title: "Business" });
  const here: Partial<MemoryCaller> = how === "session" ? { session_id: session.session_id, current_scene: "coding",
    memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id, provider_id: plugin_id } } } : {};
  const second = how === "session" ? { scope: "personal" as const } : { scope: "character" as const, character };
  const save = async (id: string, scope: "project" | "personal" | "character", extra: Partial<MemoryCaller> = {}) => (await f.service().write({ ...person(id), ...here, ...extra }, { scope, text: id, kind: scope === "personal" ? "preference" : "convention",
    ...(how === "session" ? { classification: { scenes: ["coding"], lifecycle: "session" as const } } : {}) })).memory!;
  const ids = [await save("first", "project"), await save("second", second.scope, "character" in second ? { character } : {})].map(({ memory_id }) => ({ memory_id }));
  const ask = (service: MemoryService, signal?: AbortSignal): Promise<{ complete: boolean }> => {
    const caller = { ...person("decided"), ...here, ...(signal ? { signal } : {}) };
    return how === "clear" ? service.clearScope(caller, "project") : how === "batch" ? service.changeBatch(caller, { scope: "project", action: "remove", items: ids }) : service.sessionClear.clear(caller);
  };
  const accept = f.ledger().forgetting.accept.bind(f.ledger().forgetting);
  const deciding = t.mock.method(f.ledger().forgetting, "accept", (selection: Parameters<typeof accept>[0]) => { const decision = accept(selection); cancel.abort(new Error("cancelled")); return decision; });
  await assert.rejects(ask(f.service(), cancel.signal), /cancelled|Forgetting accepted/); deciding.mock.restore();
  const decided = f.ledger().forgetting.read().decisions, left = async () => (await Promise.all([f.raw().list("project", "project-a"), f.raw().list("personal", LOCAL_PERSON_ACTOR_ID),
    ...f.ledger().owners("project-a").filter(owner => owner.scope === "character").map(owner => f.raw().list("character", owner.owner))])).flat().map(entry => entry.memory_id);
  assert.equal(decided.length, 1);
  const service = await f.reopen(), gone = decided[0]!.memories[0]!.memory_id;
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 0, waiting: 0, failures: [] });
  assert.deepEqual([await left(), f.ledger().forgetting.read().decisions], [ids.map(one => one.memory_id).filter(id => id !== gone), decided], "nothing more is decided");
  assert.equal((await ask(service)).complete, true);
  assert.deepEqual([await left(), f.ledger().forgetting.read().decisions.length], [[], 2]);
  const lines = (await service.changes(person(), { scope: "all", limit: 50 })).filter(change => change.kind === "removed" || change.kind === "cleared");
  assert.deepEqual(lines.map(change => change.reason), how === "clear" ? ["Cleared 2 memories"] : how === "batch" ? [null, null] : []);
});

for (const how of ["batch", "session"] as const) test(`${how}: personal memories given up from a project that is gone since are still removed, and the others can be read again`, async t => {
  const projects = ["project-a", "project-b"], f = await memoryServiceHome(t, { projects }), service = await f.open(), plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const agent: MemoryCaller = { ...person(undefined, "project-b"), consumer: "agent", person: false, purpose: "task", current_scene: "common" };
  await service.write(person("keep", null), { scope: "personal", text: "Answer in short sentences", kind: "preference" });
  const stopped = new MemoryService({ ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, ...cutShort })) });
  if (how === "batch") {
    const memory = (await service.write(person("write"), { scope: "personal", text: "To be forgotten", kind: "preference" })).memory!;
    await assert.rejects(stopped.changeBatch(person("decided"), { scope: "personal", action: "remove", items: [{ memory_id: memory.memory_id }] }), { code: "memory.unavailable" });
  } else {
    const session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id, install_id: "coding", role_id: "coding", title: "Business" });
    const who: MemoryCaller = { ...person("decided"), session_id: session.session_id, current_scene: "coding",
      memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id, provider_id: plugin_id } } };
    await service.write({ ...who, operation_id: "write" }, { scope: "personal", text: "To be forgotten", kind: "preference", classification: { scenes: ["coding"], lifecycle: "session" } });
    assert.equal((await stopped.sessionClear.clear(who)).complete, false);
  }
  await purgeProjectMemories({ backend: f.raw(), ledger: f.ledger(), caller: person("delete-project") }, "project-a");
  await f.close();
  const later = await memoryServiceHome(t, { projects: ["project-b"], home: f.home }), next = await later.open();
  const read = async () => (await next.recall(agent, { scopes: ["personal"] })).items.map(item => item.text);
  assert.deepEqual(await read(), [], "nothing personal is read until it is gone");
  assert.deepEqual(await next.resumeUnfinished(person(undefined, null), ["project-b"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await read(), (await later.raw().list("personal", LOCAL_PERSON_ACTOR_ID)).map(entry => entry.text)], [["Answer in short sentences"], ["Answer in short sentences"]]);
  assert.deepEqual((await next.listOperations(person(undefined, null), { scope: "personal" })).items, [], "and nobody is asked to go back there");
  await later.close();
});

/** A session's own page in project-a. */
async function sessionCaller(f: Awaited<ReturnType<typeof memoryServiceHome>>): Promise<MemoryCaller> {
  const plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id, install_id: "coding", role_id: "coding", title: "Business" });
  return { ...person("decided"), session_id: session.session_id, current_scene: "coding",
    memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id, provider_id: plugin_id } } };
}
const inSession = { classification: { scenes: ["coding"], lifecycle: "session" } } satisfies Partial<MemoryWriteRequest>;

for (const accepted of [false, true]) test(`a session clear ${accepted ? "accepted whole" : "cancelled halfway"} while its project is in the trash: ${accepted ? "what is personal goes now, the rest once the project is back" : "it is still there to be asked again once the project is back"}`, async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] }), service = await f.open(), who = await sessionCaller(f), cancel = new AbortController();
  await service.write({ ...who, operation_id: "w-role", character: { id: "reviewer", title: "Reviewer" } }, { scope: "character", text: "Role words", kind: "convention", ...inSession });
  await service.write({ ...who, operation_id: "w-personal" }, { scope: "personal", text: "Personal words", kind: "preference", ...inSession });
  if (accepted) assert.equal((await new MemoryService({ ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, ...cutShort })) }).sessionClear.clear(who)).complete, false);
  else {
    const accept = f.ledger().forgetting.accept.bind(f.ledger().forgetting);
    const deciding = t.mock.method(f.ledger().forgetting, "accept", (selection: Parameters<typeof accept>[0]) => { const decision = accept(selection); cancel.abort(new Error("cancelled")); return decision; });
    await assert.rejects(service.sessionClear.clear({ ...who, signal: cancel.signal }), /cancelled|Forgetting accepted/); deciding.mock.restore();
  }
  const role = f.ledger().owners("project-a").find(owner => owner.scope === "character")!.owner; await f.close();
  const trash = await memoryServiceHome(t, { projects: ["project-b"], home: f.home }), meanwhile = await trash.open();
  await meanwhile.resumeUnfinished(person(undefined, null), ["project-b"]);
  assert.deepEqual((await trash.raw().list("personal", LOCAL_PERSON_ACTOR_ID)).map(entry => entry.text), accepted ? [] : ["Personal words"]);
  await trash.close();
  const back = await memoryServiceHome(t, { projects: ["project-a", "project-b"], home: f.home }), restored = await back.open();
  await restored.resumeUnfinished(person(undefined, null), ["project-a", "project-b"]);
  assert.deepEqual((await back.raw().list("character", role)).map(entry => entry.text), [], "accepted, so it goes");
  assert.deepEqual((await restored.listOperations({ ...who, operation_id: undefined }, {})).items.map(item => item.kind), accepted ? [] : ["session-clear"]);
  assert.equal((await restored.sessionClear.clear(who)).complete, true);
  assert.deepEqual((await back.raw().list("personal", LOCAL_PERSON_ACTOR_ID)).map(entry => entry.text), []);
  await back.close();
});

test("a clear accepted whole is finished as such though one role has nothing left, and says so once", async t => {
  const f = await fixture(t), character = { id: "reviewer", title: "Reviewer" };
  await f.write(TEXT, "write");
  const role = (await f.service().write({ ...person("role"), character }, { scope: "character", text: "Role rule", kind: "convention" })).memory!;
  await f.service().change(person("forget-role"), { action: "remove", memory_id: role.memory_id });
  await assert.rejects(f.stopping(() => cutShort).clearScope(person("clear"), "project"), { code: "memory.unavailable" });
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await f.left(), await f.waiting()], [[], []]);
  assert.deepEqual((await service.changes(person(), { scope: "all" })).filter(change => change.kind === "cleared").map(change => change.reason), ["Cleared 1 memories"]);
});

test("a session clear takes the suggestions it decided on, though the ledger has no note of them", async t => {
  const f = await fixture(t), who = await sessionCaller(f);
  await f.raw(who).candidates.propose({ ...project, text: "Unnoted words", origin: "Seen", expected_version: 0, operation_id: "raw",
    meta: { kind: "convention", source: "accepted", ...inSession, session_ref: { kind: "session", id: who.session_id!, revision: 1 } } });
  assert.equal((await f.stopping(() => cutShort).sessionClear.clear(who)).complete, false);
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await f.raw().candidates.list(project.scope, project.owner), (await service.sessionClear.clear(who)).complete], [[], true]);
});

test("suggestions a session clear decided on, and a pause, wait for a project in the trash; its deletion settles both", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open(), who = await sessionCaller(f);
  const memory = (await service.write(person("write"), { scope: "project", text: TEXT, kind: "convention" })).memory!, pause = { scope: "project", action: "disable", items: [{ memory_id: memory.memory_id }] } as const;
  const stopped = new MemoryService({ ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, ...cutShort })) });
  await f.raw(who).candidates.propose({ ...project, text: "Suggested words", origin: "Seen", expected_version: 0, operation_id: "raw",
    meta: { kind: "convention", source: "accepted", ...inSession, session_ref: { kind: "session", id: who.session_id!, revision: 1 } } });
  assert.equal((await stopped.sessionClear.clear(who)).complete, false);
  await assert.rejects(stopped.changeBatch(person("pause"), pause), /stopped/); await f.close();
  const open = (home: Awaited<ReturnType<typeof memoryServiceHome>>) => (["batch", "session-clear"] as const).filter(kind => home.ledger().tasks(kind, LOCAL_PERSON_ACTOR_ID).some(row => !(row.body as { complete: boolean }).complete));
  const trash = await memoryServiceHome(t, { projects: [], home: f.home });
  assert.deepEqual((await (await trash.open()).resumeUnfinished(person(undefined, null), [])).failures, []);
  assert.deepEqual(open(trash), ["batch", "session-clear"]); await trash.close();
  const back = await memoryServiceHome(t, { projects: ["project-a"], home: f.home });
  await purgeProjectMemories({ backend: (await back.open(), back.raw()), ledger: back.ledger(), caller: person("delete-project") }, "project-a"); await back.close();
  const gone = await memoryServiceHome(t, { projects: [], home: f.home });
  assert.deepEqual((await (await gone.open()).resumeUnfinished(person(undefined, null), [])).failures, []);
  assert.deepEqual(open(gone), []); await gone.close();
});

test("a personal memory moved into a project that is gone since is still given up", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b"] }), service = await f.open();
  await service.write(person("keep", null), { scope: "personal", text: "Answer in short sentences", kind: "preference" });
  const memory = (await service.write(person("write"), { scope: "personal", text: "Ports start at 4000", kind: "preference" })).memory!;
  // Stopped between the two steps in which Prologue lets go of it.
  await assert.rejects(new MemoryService({ ledger: f.ledger(), backend: observeMemoryBackend(f.raw(), bound => ({ ...bound, remove: stop })) }).change(person("move"), { action: "move", to: "project", memory_id: memory.memory_id }), { code: "memory.unavailable" });
  await purgeProjectMemories({ backend: f.raw(), ledger: f.ledger(), caller: person("delete-project") }, "project-a"); await f.close();
  const later = await memoryServiceHome(t, { projects: ["project-b"], home: f.home }), next = await later.open();
  assert.deepEqual(await next.resumeUnfinished(person(undefined, null), ["project-b"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual((await next.listOperations(person(undefined, null), { scope: "personal" })).items, []);
  assert.deepEqual((await next.recall({ ...person(undefined, "project-b"), consumer: "agent", person: false, purpose: "task", current_scene: "common" }, { scopes: ["personal"] })).items.map(item => item.text), ["Answer in short sentences"]);
  assert.deepEqual(await later.storedBodies(memory.memory_id), []);
  await later.close();
});

test("a pause that finishes while upkeep looks at it stays finished, and one the Assistant made is not the person's", async t => {
  const f = await fixture(t), items = [{ memory_id: (await f.write("One", "one")).memory!.memory_id }, { memory_id: (await f.write("Two", "two")).memory!.memory_id }], pause = { scope: "project", action: "disable", items } as const;
  let release!: () => void, reached!: () => void; const held = new Promise<void>(resolve => { release = resolve; }), asked = new Promise<void>(resolve => { reached = resolve; });
  const pausing = f.stopping(bound => ({ applyBatch: async input => {
    const one = input.preview.decision.items[0]!; await bound.disable({ ...project, memory_id: one.ref.id, expected_version: one.expectedVersion, operation_id: one.operationId, reason: (one.mutation as { reason: string }).reason });
    reached(); await held; return bound.applyBatch(input);
  } })).changeBatch(person("pause"), pause);
  await asked; let once = false;
  await new MemoryService({ ledger: f.ledger(), backend: f.raw(), beforeEffect: async () => { if (!once) { once = true; release(); await pausing; } } }).resumeUnfinished(person(), ["project-a"]);
  assert.deepEqual([(await pausing).complete, await f.waiting()], [true, []]);
  // Named by a pause that never began; the Assistant paused it on its own later and stopped before its line.
  const three = (await f.write("Three", "three")).memory!;
  await assert.rejects(f.stopping(() => cutShort).changeBatch(person("never"), { ...pause, items: [{ memory_id: three.memory_id }] }), /stopped/);
  const line = t.mock.method(f.ledger(), "addRevision", () => { throw new Error("stopped before the line was written"); });
  await assert.rejects(f.service().change({ ...person("assistant-off"), consumer: "assistant", person: false, by: "assistant", current_scene: "assistant" }, { action: "disable", memory_id: three.memory_id }), /before the line/); line.mock.restore();
  const service = await f.reopen(); await service.resumeUnfinished(person(), ["project-a"]);
  assert.deepEqual((await service.changes(person(), { scope: "project" })).filter(change => change.memory_id === three.memory_id).map(change => [change.kind, change.by]), [["disabled", "assistant"], ["kept", "person"]]);
});

test("an undo or an edit that stopped before its line leaves no undo behind that would be refused", async t => {
  const f = await fixture(t), changes = async (service: MemoryService) => (await service.changes(person(), { scope: "project" })).map(change => [change.kind, change.by, change.state, change.undoable]);
  const after = (name: "update" | "restore" | "disable") => f.stopping(bound => ({ [name]: async (input: never) => { await (bound[name] as (input: never) => Promise<unknown>)(input); throw new Error("stopped"); } }));
  const next = async () => { const service = await f.reopen(); await service.resumeUnfinished(person(), ["project-a"]); return service; };
  // Taking back an edit.
  const memory = (await f.write("First", "write")).memory!, edited = await f.service().change(person("edit"), { action: "update", memory_id: memory.memory_id, text: "Second" });
  await assert.rejects(after("restore").undo(person("undo"), edited.change.change_id), /stopped/);
  let service = await next();
  assert.deepEqual(await changes(service), [["restored", "person", "active", false], ["edited", "person", "undone", false], ["kept", "person", "active", false]]);
  assert.equal((await service.undo(person("undo"), edited.change.change_id)).change.state, "undone");
  await service.change(person("clean"), { action: "remove", memory_id: memory.memory_id });
  // Switching back off what upkeep had switched on.
  await service.write(person("resting"), { scope: "project", text: "See the release page", kind: "convention", rests_on: { kind: "page", id: "release" } });
  for (const state of ["missing", "ok"] as const) await service.upkeep(person(state), { projects: ["project-a"], objectState: async () => state });
  const resumed = (await service.changes(person(), { scope: "project" })).find(change => change.kind === "resumed")!;
  await assert.rejects(after("disable").undo(person("undo-resumed"), resumed.change_id), /stopped/);
  service = await next();
  assert.deepEqual((await changes(service)).slice(0, 2), [["disabled", "person", "active", false], ["resumed", "maintenance", "undone", false]]);
  // Editing what a plugin had saved by itself: what it did can no longer be taken back, as after any edit.
  const plugin: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "plugin", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", current_scene: "common", operation_id: "plugin" };
  const saved = (await service.write(plugin, { scope: "project", text: "Use the shared port", kind: "convention" })).memory!;
  await assert.rejects(after("update").change(person("edit-port"), { action: "update", memory_id: saved.memory_id, text: "Use the shared port, 4000" }), /stopped/);
  service = await next();
  assert.deepEqual((await changes(service)).slice(0, 2).map(([kind, , state, undoable]) => [kind, state, undoable]), [["edited", "active", true], ["auto_kept", "active", false]]);
});

test("what still cannot be finished says why and waits for the next upkeep, which finishes it before it tidies", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!;
  await assert.rejects(f.stopping(() => cutShort).change(person("decided"), { action: "remove", memory_id: memory.memory_id, expected_version: memory.version }), { code: "memory.unavailable" });
  const { failures, ...counts } = await f.stopping(() => cutShort).resumeUnfinished(person(), ["project-a"]);
  assert.deepEqual([counts, failures.length], [{ finished: 0, waiting: 1 }, 1]);
  assert.deepEqual((await f.waiting()).map(item => [item.operation_id, item.cleanup]), [["decided", "pending"]]);
  assert.deepEqual((await f.service().recall({ ...person(), person: false, consumer: "agent", purpose: "task", current_scene: "common" }, { scopes: ["project"] })).items, [], "never read meanwhile");
  await f.service().upkeep(person("tonight"), { projects: ["project-a"] });
  assert.deepEqual([await f.left(), await f.waiting()], [[], []]);
});

test("a Host finishes an interrupted deletion as soon as its memory store is there", { timeout: 60_000 }, async t => {
  const f = await fixture(t), memory = (await f.service().write(person("write", null), { scope: "personal", text: TEXT, kind: "preference" })).memory!;
  await assert.rejects(f.stopping(() => cutShort).change(person("decided", null), { action: "remove", memory_id: memory.memory_id, expected_version: memory.version }), { code: "memory.unavailable" });
  f.ledger().savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", defaultPrefs("personal", "reviewed"));
  f.ledger().savePrefs(LOCAL_PERSON_ACTOR_ID, "project-default", defaultPrefs("project", "reviewed"));
  await f.close();
  const host = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null }), ledger = openMemoryLedger({ homeDirectory: f.home });
  try {
    const agents = ensureSystemAgentService(host, f.home);
    assert.equal(ledger.removed(memory.memory_id), false);
    await agents.ready;
    await untilSetup(async () => ledger.removed(memory.memory_id) || undefined, "the deletion decided before the restart is finished");
    assert.deepEqual(ledger.changesOf(memory.memory_id).map(change => change.kind).sort(), ["kept", "removed"]);
  } finally { ledger.close(); await host.close(); }
});

test("a suggestion the person turned down comes back neither from the assistant nor from learning, and saying it themselves still saves it", async t => {
  const sources = originalMemorySources(["project-a"]), model = scriptedMemoryExtraction();
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port, generate: model.generate });
  let service = await f.open();
  const assistant = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant", operation_id });
  const suggestion = { scope: "project" as const, text: TEXT, kind: "convention" as const, basis: "inferred" as const, why: "Seen in the release work", from: "work" as const };
  const said = sources.add("said", TEXT);
  const first = await service.propose(assistant("propose"), suggestion, { sources: [{ event_id: said.event_id, version: said.version }] });
  await service.discard(person("no"), first.candidate_id);
  await f.close(); service = await f.open();
  await assert.rejects(service.propose(assistant("propose-again"), { ...suggestion, text: ` ${TEXT} ` }), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
  model.set([{ scope: "project", text: TEXT, kind: "convention", basis: "explicit", quote: TEXT }]);
  const learned = await service.learnFromWork({ ...assistant("learn"), work: { work_id: "work", title: "Release" } }, { said: [said.text], sources: [said] });
  assert.deepEqual(learned.learned.map(item => [item.outcome, item.candidate_id]), [["skipped", first.candidate_id]]);
  assert.deepEqual(await service.candidates(person()), []);
  // Forgetting something else that came from the same message does not make it new again.
  const other = await service.propose(assistant("propose-other"), { ...suggestion, text: "Nobody deploys on a Friday" }, { sources: [{ event_id: said.event_id, version: said.version }] });
  const kept = (await service.accept(person("yes"), other.candidate_id)).memory!;
  await service.change(person("forget-other"), { action: "remove", memory_id: kept.memory_id });
  await assert.rejects(service.propose(assistant("propose-once-more"), suggestion), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
  assert.equal((await service.write(person("say"), { scope: "project", text: TEXT, kind: "convention" })).outcome, "written");
});

test("the Home's database keeps no words of a suggestion or of a pair, and both still show them", async t => {
  const f = await fixture(t), other = "Nobody deploys on a Friday", why = "You said it twice while releasing";
  const candidate = await f.service().propose(person("propose"), { scope: "project", text: TEXT, kind: "convention", basis: "inferred", why, from: "work", applies: { task: "shipping a hotfix" } });
  const a = (await f.write(other, "a")).memory!, b = (await f.write("Friday is the day to deploy", "b")).memory!;
  await f.service().upkeep(person("tidy"), { projects: ["project-a"], tidy: async () => ({ duplicates: [], conflicts: [{ a: a.memory_id, b: b.memory_id, why: "They disagree" }] }) });
  const service = await f.reopen(), db = new DatabaseSync(join(f.home, "home", "home.db"), { readOnly: true });
  try {
    const stored = JSON.stringify(["memory_tasks", "memory_log"].map(table => db.prepare(`SELECT * FROM ${table}`).all()));
    for (const words of [TEXT, why, "shipping a hotfix", other, "Friday is the day to deploy"]) assert.ok(!stored.includes(words), words);
  } finally { db.close(); }
  assert.deepEqual((await service.candidates(person())).map(item => [item.candidate_id, item.text, item.why, item.applies]), [[candidate.candidate_id, TEXT, why, { task: "shipping a hotfix" }]]);
  assert.deepEqual((await service.pairs(person())).map(pair => [pair.a.text, pair.b.text, pair.why]), [[other, "Friday is the day to deploy", "They disagree"]]);
});

/** A session of a plugin whose memory page the person is on. */
async function onSessionPage(f: Awaited<ReturnType<typeof fixture>>, operation_id: string): Promise<MemoryCaller> {
  const plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id, install_id: "coding", role_id: "coding", title: "Business" });
  return { ...person(operation_id), session_id: session.session_id, current_scene: "coding",
    memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id, provider_id: plugin_id } } };
}

test("a batch given up on a session's page is finished though the plugin it was asked in is gone since", async t => {
  const f = await fixture(t), who = await onSessionPage(f, "decided"), agent: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "agent", purpose: "task", current_scene: "common" };
  await f.write("Keep me", "keep");
  const { memory_id } = (await f.service().write({ ...who, operation_id: "write" }, { scope: "project", text: TEXT, kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" } })).memory!;
  await assert.rejects(f.stopping(() => cutShort).changeBatch(who, { scope: "project", action: "remove", items: [{ memory_id }] }), { code: "memory.unavailable" });
  // An uninstalled plugin with a scene of its own leaves the plan naming a scene this Home no longer has.
  const row = f.ledger().task("batch", LOCAL_PERSON_ACTOR_ID, "decided")!;
  f.ledger().saveTask("batch", LOCAL_PERSON_ACTOR_ID, "decided", JSON.parse(JSON.stringify(row.body).replaceAll("coding", "plugin-gone")), row.at);
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual([await f.left(), await f.waiting()], [["Keep me"], []]);
  assert.deepEqual((await service.recall(agent, { scopes: ["project"] })).items.map(item => item.text), ["Keep me"], "the others can be read again");
});

for (const how of ["move", "erase"] as const) test(`${how} that stopped once the original was gone gets its line at the next start, once`, async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, save = f.ledger().saveChange.bind(f.ledger()), kind = how === "move" ? "moved" : "edited";
  const saving = t.mock.method(f.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => { if (record.kind === kind) throw new Error("stopped"); return save(record); });
  await assert.rejects(f.service().change(person("decided"), how === "move" ? { action: "move", memory_id: memory.memory_id, to: "personal" } : { action: "erase", memory_id: memory.memory_id, passage: "full smoke test" }), how === "move" ? /stopped/ : { code: "memory.unavailable" });
  saving.mock.restore();
  const service = await f.reopen(), lines = async () => (await service.changes(person(), { scope: "all" })).filter(change => change.kind === kind).map(change => [change.text, change.by]);
  assert.deepEqual([f.ledger().removed(memory.memory_id), await lines()], [true, []]);
  await service.resumeUnfinished(person(), ["project-a"]);
  assert.deepEqual(await lines(), [[how === "move" ? TEXT : "Deploys wait for the ••••", "person"]]);
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 0, waiting: 0, failures: [] });
  assert.equal((await lines()).length, 1);
});

for (const action of ["update", "disable", "enable"] as const) test(`an undo of ${action} that stopped while it was written down is not offered again after the next start`, async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, service = f.service();
  if (action === "enable") await service.change(person("off"), { action: "disable", memory_id: memory.memory_id });
  const done = (await service.change(person("asked"), { action, memory_id: memory.memory_id, ...(action === "update" ? { text: "Something else" } : {}) })).change;
  const ledger = f.ledger(), save = ledger.saveChange.bind(ledger);
  const saving = t.mock.method(ledger, "saveChange", (record: Parameters<typeof save>[0]) => { if (record.change_id === done.change_id && record.state === "undone") throw new Error("stopped"); return save(record); });
  await assert.rejects(service.undo(person("undo"), done.change_id), /stopped/); saving.mock.restore();
  const next = await f.reopen(); await next.resumeUnfinished(person(), ["project-a"]);
  const changes = await next.changes(person(), { scope: "project" });
  assert.deepEqual(changes.filter(change => change.change_id === done.change_id).map(change => [change.state, change.undoable]), [["undone", false]]);
  assert.equal(changes.length, action === "enable" ? 4 : 3, "and the undo has its own line, once");
});

for (const having of ["nothing more", "a message it came from", "a suggestion about it", "a pause it was imported with", "a version nothing recorded"] as const) test(`a deleted project's memories all go, though one it had named, with ${having}, was removed meanwhile`, async t => {
  const originals = originalMemorySources(["project-a"]), f = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port }), service = await f.open();
  let one = (await service.write(person("one"), { scope: having === "a pause it was imported with" ? "personal" : "project", text: "One", kind: "convention" }, having === "a message it came from" ? { sources: [originals.add("session:x:one", "One")] } : {})).memory!;
  if (having === "a pause it was imported with") {
    await service.change(person("off"), { action: "disable", memory_id: one.memory_id });
    await service.importScope(person("import"), "project", await service.exportScope(person(), "personal"));
    one = (await service.list(person(), { scope: "project" })).items[0]!;
  }
  if (having === "a version nothing recorded") await f.raw().setMeta({ scope: "project", owner: "project-a", memory_id: one.memory_id, expected_version: one.version, operation_id: "unrecorded", meta: (await f.raw().list("project", "project-a"))[0]!.meta });
  await service.write(person("two"), { scope: "project", text: "Two", kind: "convention" });
  if (having === "a suggestion about it") await service.propose(person("suggest"), { scope: "project", text: "One, but better", kind: "convention", basis: "inferred", why: "Seen", from: "work", supersedes: one.memory_id });
  const deletion = (backend: MemoryBackendPort) => purgeProjectMemories({ backend, ledger: f.ledger(), caller: person("delete-project") }, "project-a"), left = async () => (await f.raw().list("project", "project-a")).map(entry => entry.text);
  await assert.rejects(deletion(observeMemoryBackend(f.raw(), bound => ({ ...bound, previewMutation: stop }))), /stopped/);
  await service.change(person("removed"), { action: "remove", memory_id: one.memory_id });
  await deletion(f.raw());
  assert.deepEqual([await left(), await f.raw().candidates.list("project", "project-a")], [[], []]);
});

test("a memory saved after a project's deletion named what goes still stops it, before anything is decided", async t => {
  const f = await fixture(t), deletion = (backend: MemoryBackendPort) => purgeProjectMemories({ backend, ledger: f.ledger(), caller: person("delete-project") }, "project-a");
  await f.write("One", "one");
  await assert.rejects(deletion(observeMemoryBackend(f.raw(), bound => ({ ...bound, previewMutation: stop }))), /stopped/);
  await f.write("Two", "two");
  await assert.rejects(deletion(f.raw()), { code: "memory.conflict" });
  assert.deepEqual([(await f.left()).sort(), f.ledger().forgetting.read().decisions], [["One", "Two"], []]);
});

test("an accepted suggestion that clearing its session took away may be suggested again; one the person turned down may not", async t => {
  const sourceSession = (ref: { event_id: string }) => ref.event_id.startsWith("session:") ? ref.event_id.split(":")[1] : undefined, originals = originalMemorySources(["project-a"]);
  const f = { ...await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, sourceSession }) }, service = await f.open();
  const who = await onSessionPage({ ...f } as Awaited<ReturnType<typeof fixture>>, "clear"), suggest = (id: string, text: string, session: string) => service.propose(person(id),
    { scope: "personal", text, kind: "preference", basis: "inferred", why: "Said in this work", from: "extraction" }, { sources: [originals.add(`session:${session}:${id}`, text)] });
  // One waiting beside it with the same words is settled with it.
  const first = await suggest("first", "Reports start with the risks", who.session_id!);
  f.ledger().saveCandidate({ ...f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).find(note => note.candidate_id === first.candidate_id)!, candidate_id: "twin" });
  const accepted = await service.accept(person("accept"), first.candidate_id);
  f.ledger().saveCandidate({ ...f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).find(note => note.candidate_id === "twin")!, state: "discarded", memory_id: accepted.memory!.memory_id });
  await service.discard(person("no"), (await suggest("second", "Reports end with a joke", who.session_id!)).candidate_id);
  assert.equal((await service.sessionClear.clear(who)).complete, true);
  assert.equal((await suggest("again", "Reports start with the risks", "other")).state, "pending");
  await assert.rejects(suggest("again-no", "Reports end with a joke", "other"), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
});

test("a memory moved or partly erased still answers for the messages it came from: forgotten later, they do not bring it back", async t => {
  const originals = originalMemorySources(["project-a"]), f = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port }), service = await f.open();
  for (const [how, request, scope, owner] of [["move", { action: "move", to: "personal" }, "personal", LOCAL_PERSON_ACTOR_ID], ["erase", { action: "erase", passage: "short" }, "project", "project-a"]] as const) {
    const text = `Answer in short sentences (${how})`, said = originals.add(`session:x:${how}`, text), refs = [{ event_id: said.event_id, version: said.version }];
    const memory = (await service.write(person(`write-${how}`), { scope: "project", text, kind: "preference" }, { sources: [said] })).memory!;
    const copy = (await service.change(person(how), { memory_id: memory.memory_id, ...request })).memory!;
    assert.deepEqual(f.ledger().sources(LOCAL_PERSON_ACTOR_ID, copy.memory_id), refs);
    await service.change(person(`forget-${how}`), { action: "remove", memory_id: copy.memory_id });
    assert.equal(service.sourceAllowed(LOCAL_PERSON_ACTOR_ID, scope, owner, refs), false, how);
  }
});

test("a paused memory whose import stopped before the pause is paused when the same package is imported again; one the person switched on since stays on", async t => {
  const f = await fixture(t), service = f.service(), saved = (await f.write(TEXT, "write")).memory!;
  await service.change(person("off"), { action: "disable", memory_id: saved.memory_id });
  const pack = await service.exportScope(person(), "project"), states = async () => (await f.raw().list("personal", LOCAL_PERSON_ACTOR_ID)).map(entry => entry.disabled?.reason ?? "active");
  await assert.rejects(f.stopping(() => ({ disable: stop })).importScope(person("import"), "personal", pack), { code: "memory.conflict" });
  assert.deepEqual(await states(), ["active"]);
  assert.deepEqual([await service.importScope(person("again"), "personal", pack), await states()], [{ written: 0, skipped: 1, refused: 0 }, ["person"]]);
  await service.change(person("on"), { action: "enable", memory_id: (await f.raw().list("personal", LOCAL_PERSON_ACTOR_ID))[0]!.memory_id });
  assert.deepEqual([(await service.importScope(person("once-more"), "personal", pack)).skipped, await states()], [1, ["active"]]);
});

test("an import pauses nothing that is in use: not an active entry of the same package, nor one another package brought", async t => {
  const f = await fixture(t), service = f.service(), states = async () => (await f.raw().list("personal", LOCAL_PERSON_ACTOR_ID)).map(entry => entry.disabled?.reason ?? "active");
  const memory = (await f.write(TEXT, "write")).memory!, active = await service.exportScope(person(), "project");
  await service.change(person("off"), { action: "disable", memory_id: memory.memory_id });
  const paused = await service.exportScope(person(), "project"), both = { ...active, entries: [...active.entries, ...paused.entries] };
  assert.deepEqual([await service.importScope(person("both"), "personal", both), await states()], [{ written: 1, skipped: 1, refused: 0 }, ["active"]]);
  assert.deepEqual([(await service.importScope(person("both-again"), "personal", both)).skipped, (await service.importScope(person("paused"), "personal", paused)).skipped, await states()], [2, 1, ["active"]]);
});

test("an AI of one project is told neither what a memory was used for in another nor how many were kept where it may not read", async t => {
  const f = await fixture(t), service = f.service(), agent: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "agent", current_scene: "common" };
  const memory = (await service.write(person("write"), { scope: "personal", text: TEXT, kind: "preference" })).memory!;
  noteUse(f.ledger(), memory.memory_id, { work_id: "elsewhere", title: "Acquisition of Contoso" });
  assert.match((await service.list(person(), { scope: "personal" })).items[0]!.last_used!.title, /Contoso/);
  for (const answer of [await service.list(agent, { scope: "all" }), await service.write(agent, { scope: "personal", text: TEXT, kind: "preference", said: TEXT }, { originals: [TEXT] })]) {
    assert.ok(JSON.stringify(answer).includes(memory.memory_id)); assert.doesNotMatch(JSON.stringify(answer), /Contoso|elsewhere/);
  }
  f.ledger().saveChange({ ...f.ledger().changesOf(memory.memory_id)[0]!, change_id: "automatic", kind: "auto_kept" });
  const kept = async (caller: MemoryCaller) => (await service.list(caller, { scope: "all" })).counts.auto_this_week;
  assert.equal(await kept(agent), 1);
  service.savePrefs(person(), "personal", { consumers: { agent: false } });
  assert.deepEqual([await kept(agent), await kept(person())], [0, 1]);
});
