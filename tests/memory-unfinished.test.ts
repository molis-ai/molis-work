import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { defaultPrefs, MemoryService, openMemoryLedger, type MemoryBackendPort, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { ensureSystemAgentService, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { memoryServiceHome, observeMemoryBackend, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";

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

for (const action of ["move", "erase"] as const) test(`a paused memory whose ${action} stopped before its copy was paused is one paused memory once it is asked for anew`, async t => {
  const f = await fixture(t), memory = (await f.write("Alpha secret", "write")).memory!, request = { memory_id: memory.memory_id, ...(action === "move" ? { action, to: "personal" as const } : { action, passage: "secret" }) };
  await f.service().change(person("pause"), { action: "disable", memory_id: memory.memory_id });
  await assert.rejects(f.stopping(() => ({ disable: stop })).change(person("stopped"), request), /stopped/);
  await f.service().change(person("anew"), request);
  const left = await Promise.all([f.raw().list(project.scope, project.owner), f.raw().list("personal", LOCAL_PERSON_ACTOR_ID)]), one = [action === "move" ? "Alpha secret" : "Alpha ••••", "person"];
  assert.deepEqual(left.map(entries => entries.map(entry => [entry.text, entry.disabled?.reason])), action === "move" ? [[], [one]] : [[one], []]);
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

test("a clear the person confirmed but nothing accepted is left for them; a started pause is finished", async t => {
  const f = await fixture(t), memory = (await f.write(TEXT, "write")).memory!, items = [{ memory_id: memory.memory_id, expected_version: memory.version }];
  const accept = t.mock.method(f.ledger().forgetting, "accept", () => { throw new Error("disk full"); });
  await assert.rejects(f.service().clearScope(person("clear"), "project"), { code: "memory.unavailable" });
  accept.mock.restore();
  await assert.rejects(f.stopping(() => cutShort).changeBatch(person("pause"), { scope: "project", action: "disable", items }), /stopped/);
  const service = await f.reopen();
  assert.deepEqual(await service.resumeUnfinished(person(), ["project-a"]), { finished: 1, waiting: 0, failures: [] });
  assert.deepEqual((await service.list(person(), { scope: "project" })).items.map(item => [item.text, item.state]), [[TEXT, "disabled"]]);
  assert.deepEqual((await f.waiting()).map(item => [item.kind, item.operation_id, item.forgetting]), [["scope-clear", "clear", "not-accepted"]]);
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
