import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryActions, MEMORY_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/memory";
import { MemoryService, type MemoryCaller, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openAccess, memoryServiceHome, observeMemoryBackend, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { changeMemoryPrefs, prefsOf, readMemoryPrefs, savePrefs } from "./fixtures/memory-prefs.js";

const projectId = "project-onboarding-00000000-0000-4000-8000-000000000001";
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, consumer: "ui", person: true };
const worker: MemoryCaller = { ...person, person: false, consumer: "assistant", work: { work_id: "work-a", title: "周报" } };
const proposal = { text: "周报先写风险", kind: "preference" as const, basis: "repeated" as const, why: "本人在两项工作提出", from: "extraction" as const };

/** Actual Home startup, SDK Node storage and ledger; reopening exercises the persisted choice. */
async function memoryHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-presets-"));
  let storageOwner: StorageOwner | undefined;
  const ensure = MolisWorkLocalHost.prototype.ensureAgentService;
  // Observe the public composition seam; the real Host still creates and owns the service.
  t.mock.method(MolisWorkLocalHost.prototype, "ensureAgentService", function(this: MolisWorkLocalHost,
    directory: string, create: Parameters<MolisWorkLocalHost["ensureAgentService"]>[1], beforeAcquire?: (home: string) => void) {
    return ensure.call(this, directory, owner => { storageOwner = owner; return create(owner); }, beforeAcquire);
  });
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try { await catalog.createProject({ project_id: projectId, display_name: "Memory presets", actor_id: LOCAL_PERSON_ACTOR_ID }); } finally { catalog.close(); }
  const open = async () => {
    const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    const agents = ensureSystemAgentService(host, home, withCatalog); await agents.ready;
    assert.ok(storageOwner, "the production Host supplies the actual Home owner");
    const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
    const backend = prologueMemoryBackend(async () => agents.agentHost.adapter("prologue").memory!).withCaller(person);
    const service = new MemoryService({ access: openAccess, ledger, backend });
    const actions = bindActionClient(host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
    return { host, ledger, backend, service, actions, close: async () => { ledger.close(); await host.close(); } };
  };
  let current = await open();
  t.after(async () => { await current.close(); await rm(home, { recursive: true, force: true }); });
  return { get current() { return current; }, async reopen() { await current.close(); current = await open(); return current; } };
}

/** Real Prologue Node storage + SQLite ledger + MemoryService without booting MolisWorkLocalHost. */
async function memoryPresetService(t: TestContext) {
  const env = await memoryServiceHome(t, { projects: [projectId], access: openAccess });
  const open = async () => ({ service: await env.open(), ledger: env.ledger(), backend: env.raw(person) });
  let current = await open();
  return { get current() { return current; }, async reopen() { await env.close(); current = await open(); return current; } };
}

// MEM-24: one switch moved leaves the others as they were, also after a restart.
test("a memory switch the person moves changes only itself and is kept after restart", async t => {
  const env = await memoryHome(t), { actions, ledger } = env.current;
  assert.equal((await readMemoryPrefs(actions, { scope: "personal" })).prefs.auto, true);
  await changeMemoryPrefs(actions, { scope: "personal", prefs: { learn_from_work: false, learn_from_ui: false } });
  const { prefs } = await changeMemoryPrefs(actions, { scope: "personal", prefs: { auto: false } });
  assert.deepEqual([prefs.enabled, prefs.form, prefs.auto, prefs.task_recall, prefs.learn_from_work, prefs.learn_from_ui], [true, true, false, true, false, false]);
  const prior = ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal");
  assert.deepEqual(prior, prefs);
  assert.deepEqual((await env.reopen()).ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal"), prior);
});

// MEM-24: all old write branches remain under off, while the person can still inspect and clear data.
test("off blocks saving accepting restoring changing where used and importing but keeps history export and deletion", async t => {
  const env = await memoryPresetService(t), { service, ledger, backend } = env.current;
  const kept = (await service.write(person, { spaces: ["*"], text: "周报先写风险" })).memory!;
  await service.change(person, { memory_id: kept.memory_id, action: "update", text: "周报先写结论" });
  await service.change(worker, { memory_id: kept.memory_id, action: "disable" });
  const undo = (await service.changes(person, { spaces: ["*"] })).find(item => item.undoable)!;
  const candidate = await service.propose({ ...worker, project_id: null }, { ...proposal, text: "周报使用短段落" });
  const pack = await service.exportPackage(person, ["*", "personal"]);
  const historyBeforeOff = await service.history(person, kept.memory_id);
  savePrefs(service, person, "personal", "off");
  const changes = ledger.changes(person.actor_id, 100).length;
  for (const action of [
    () => service.write(person, { spaces: ["*"], text: "新增" }),
    () => service.offer({ ...worker, project_id: null }, proposal),
    () => service.propose({ ...worker, project_id: null }, { ...proposal, text: "另一个建议" }),
    () => service.accept(person, candidate.candidate_id),
    () => service.change(person, { memory_id: kept.memory_id, action: "update", text: "不能改写" }),
    () => service.change(person, { memory_id: kept.memory_id, action: "enable" }),
    () => service.change(person, { memory_id: kept.memory_id, action: "disable" }),
    () => service.change(person, { memory_id: kept.memory_id, action: "restore", version: 1 }),
    () => service.change(person, { memory_id: kept.memory_id, action: "spaces", spaces: [projectId] }),
    () => service.undo(person, undo.change_id),
    () => service.importPackage(person, ["*"], pack),
  ]) await assert.rejects(action, { code: "memory.off" });
  assert.equal(ledger.changes(person.actor_id, 100).length, changes, "refusals add no memory history/change record");
  assert.equal((await backend.list()).length, 1);
  assert.equal((await service.candidates(person)).length, 1);
  assert.equal((await service.signal(person, { event_id: "off-signal-1", signal: "accepted", subject: { capability_id: "notes.write", label: "做笔记" } })).state, "off");
  assert.equal((await service.list(worker, { spaces: ["*"] })).items.length, 0);
  assert.equal((await service.recall({ ...person, project_id: null }, {}, { readMode: "explicit" })).state, "off");
  const history = await service.history(person, kept.memory_id);
  assert.deepEqual(history, historyBeforeOff);
  assert.deepEqual(history.revisions.map(row => [row.version, row.by, row.text]), [
    [kept.version, "person", kept.text],
    [kept.version + 1, "person", "周报先写结论"],
    [kept.version + 2, "assistant", "周报先写结论"],
  ]);
  assert.equal((await service.exportPackage(person, ["*", "personal"])).entries.length, 1);
  await service.discard(person, candidate.candidate_id);
  await service.change(person, { memory_id: kept.memory_id, action: "remove" });
  assert.equal((await backend.list()).length, 0);
  assert.equal((await service.list(person, { spaces: ["*"] })).items.length, 0);
});

// MEM-24: manual is not off, and the former formation switch is not reinterpreted as off/manual.
test("manual allows personal saving and acceptance while task reads and learning stop; form false alone still reads", async t => {
  const env = await memoryPresetService(t); let { service } = env.current;
  // Both work in the personal space, so what they keep and read is under the person's own switches.
  const own = { ...worker, project_id: null }, me = { ...person, project_id: null };
  const candidate = await service.propose(own, proposal);
  savePrefs(service, person, "personal", "manual");
  const accepted = await service.accept(person, candidate.candidate_id);
  assert.ok(accepted.memory);
  const saved = await service.write(person, { spaces: ["*"], text: "周报用短句" }); assert.equal(saved.outcome, "written");
  assert.equal((await service.forRun(own, {}))?.directory, undefined);
  assert.equal(service.worthLearning(own, ["以后都写短句"]), false);
  const learning = await service.learnFromWork(own, { said: ["以后都写短句"] });
  assert.deepEqual(learning.learned, []);
  assert.equal(learning.formation.outcome, "skipped");
  assert.equal(learning.formation.extraction.calls, 0);
  assert.equal((await service.learningContext(own)).existing.length, 0);
  // Only the Host-bound person can explicitly bypass task_recall; a worker cannot claim that intent.
  assert.equal((await service.recall(own, { card_id: "unfiled" }, { readMode: "explicit" })).items.length, 0);
  assert.equal((await service.recall(me, { card_id: "unfiled" }, { readMode: "explicit" })).items.length, 2);
  service = (await env.reopen()).service;
  assert.equal((await service.history(person, accepted.memory!.memory_id)).revisions.length, 1);
  savePrefs(service, person, "personal", "reviewed"); savePrefs(service, person, "personal", { form: false });
  assert.equal((await service.recall(own, { card_id: "unfiled" })).items.length, 2);
  assert.equal(prefsOf(service, person, "personal").prefs.enabled, true);
});

// MEM-24: actual UI route provides explicit intent, while ordinary Action/MCP contexts cannot get it from model input.
// MEM-32: with task recall off and only the person's explicit entry reads.
test("manual recall is explicit only at the protected memory HTTP entry and not from action arguments or MCP identity", async t => {
  const web = await serveHomeRuntime(t);
  const actions = bindActionClient(web.host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  await actions.invoke(memoryActions.write, { spaces: ["*"], text: "周报先写风险" });
  await changeMemoryPrefs(actions, { scope: "personal", preset: "manual" });
  const task = await actions.invoke(memoryActions.recall, { card_id: "unfiled" });
  assert.equal(task.state, "off"); assert.equal(task.items.length, 0);
  // A read mode is the preset's, never the caller's: one named in the input is dropped (W1-b), and the recall stays off.
  for (const extra of [{ readMode: "explicit" }, { memory_read_mode: "explicit" }]) {
    const recalled = await actions.invoke(memoryActions.recall, { card_id: "unfiled", ...extra } as never);
    assert.deepEqual([recalled.state, recalled.items.length], ["off", 0], JSON.stringify(extra));
  }
  await actions.invoke(memoryActions.saveReader, { scope: "personal", reader: "mcp_clients", allowed: true });
  const mcp = bindActionClient(web.host.homeActionClient(), () => ({ actor_id: "runtime:codex", project_id: null, audience: "mcp" as const, principal: { kind: "mcp_client" as const, client_id: "runtime:codex" }, permissions: [...MEMORY_PERMISSIONS] }));
  assert.equal((await mcp.invoke(memoryActions.recall, { card_id: "unfiled" })).state, "off");
  const response = await web.request("/api/memory/recall", { method: "POST", body: { card_id: "unfiled" } });
  assert.equal(response.status, 200); assert.equal((await response.json()).items[0].text, "周报先写风险");
  const untrusted = await web.request("/api/memory/recall", { method: "POST", authorized: false, body: { card_id: "unfiled" } });
  assert.equal(untrusted.ok, false);
});

// MEM-24: task off is checked before storage and a switch change during an awaited read cannot leak a result/receipt.
test("disabled task reads do no backend scan and a closing switch rejects an in-flight read before receipts", async t => {
  const env = await memoryPresetService(t), { service, ledger, backend } = env.current;
  await service.write(person, { spaces: ["*"], text: "周报先写风险" });
  let scans = 0;
  const own = { ...worker, project_id: null };
  const checked = new MemoryService({ access: openAccess, ledger, backend: observeMemoryBackend(backend, bound => ({ ...bound, list: async (...args) => { scans += 1; return bound.list(...args); } })) });
  savePrefs(service, person, "personal", "manual");
  assert.equal((await checked.recall(own)).state, "off"); assert.equal(scans, 0);
  savePrefs(service, person, "personal", "reviewed");
  let release!: () => void, entered!: () => void;
  const ready = new Promise<void>(done => { entered = done; }), blocked = new Promise<void>(done => { release = done; });
  const waiting = new MemoryService({ access: openAccess, ledger, backend: observeMemoryBackend(backend, bound => ({ ...bound, list: async (...args) => { const rows = await bound.list(...args); entered(); await blocked; return rows; } })) });
  const pending = waiting.recall(own, { card_id: "unfiled" });
  await ready; savePrefs(service, person, "personal", "off"); release();
  await assert.rejects(pending, { code: "memory.forbidden", text_key: "workbench.memory.error.access-changed" });
});

// MEM-24: a Character's memory has no switches of its own: it is under those of the project it is used in.
test("a Character's memory is under its project's switches, which survive restart, and is cleared with the project", async t => {
  const env = await memoryPresetService(t); let { service } = env.current;
  const character = { ...person, character: { id: "writer", title: "写作顾问" } }, carrying = { ...character, person: false };
  const held = (await service.write(character, { for_character: true, text: "周报先写决定" })).memory!;
  assert.deepEqual([held.character_id, held.spaces], ["writer", [projectId]]);
  assert.equal((await service.recall(carrying, { card_id: "unfiled" })).items.length, 1);
  const saved = savePrefs(service, character, "project", "manual");
  assert.equal(saved.project_id, person.project_id); assert.equal(saved.prefs.task_recall, false);
  assert.equal(prefsOf(service, person, "project").prefs.task_recall, false);
  ({ service } = await env.reopen());
  assert.equal(prefsOf(service, character, "project").prefs.task_recall, false);
  assert.equal((await service.recall(carrying, { card_id: "unfiled" })).items.length, 0);
  savePrefs(service, character, "project", "off");
  const memories = await service.list(person, { spaces: [projectId] });
  assert.deepEqual(memories.items.map(item => item.memory_id), [held.memory_id]);
  assert.deepEqual(await service.clear(person, [projectId]), {
    removed: 1, complete: true, items: [{ memory_id: held.memory_id, outcome: "completed" }],
  });
});

// MEM-24: switching off never traps an automatic addition; undo may still remove it, but may not recreate it.
test("off preserves removal undo and prevents upkeep from changing disabled scopes", async t => {
  const sources = originalMemorySources([projectId]), extraction = scriptedMemoryExtraction();
  const env = await memoryServiceHome(t, { projects: [projectId], sources: sources.port, generate: extraction.generate });
  const service = await env.open(), backend = env.raw(person);
  savePrefs(service, person, "personal", "assisted");
  const text = "以后周报先写风险";
  const originals = [sources.add("independent-input-a", text), sources.add("independent-input-b", text)];
  extraction.set([{ ...proposal, text, basis: "explicit", quote: text }]);
  const kept = await service.learnFromWork({ ...worker, project_id: null, operation_id: "learn-before-off" }, { said: [text, text], sources: originals });
  assert.equal(kept.formation.outcome, "completed");
  assert.equal(kept.learned[0]?.outcome, "written", "only two real independent originals authorize automatic retention");
  const auto = (await service.changes(person)).find(item => item.undoable)!;
  savePrefs(service, person, "personal", "off"); savePrefs(service, person, "project", "off");
  const before = await backend.list();
  const report = await service.upkeep(person, { objectState: async () => { throw new Error("closed scope must not be inspected"); } });
  assert.deepEqual([report.expired, report.merged, report.basis_gone, report.resumed], [0, 0, 0, 0]);
  assert.deepEqual(await backend.list(), before);
  await service.undo(person, auto.change_id);
  assert.equal((await backend.list()).length, 0);
});
