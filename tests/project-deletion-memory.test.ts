import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { bindableSpaces, MemoryService, switchesOf, type MemoryCaller, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { memoryRuntimePolicy, prologueMemoryBackend, projectDeletedHooksFor, registerMemoryProjectDeletion, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { openAccess, observeMemoryBackend } from "./fixtures/memory-service-home.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

/** A real Prologue runtime (its Memory is the store) and the Host ledger, in a scratch Home. */
async function memoryHome(t: { after(fn: () => Promise<void> | void): void }, beforeCandidatePurge: (id: string) => void = () => {},
  afterCandidates?: () => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-purge-"));
  const storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
  const projects = new Set(["project-gone", "project-kept"]);
  let service!: MemoryService, alive = true;
  const owner: MemoryRuntimePolicyOwner = { skipped: () => [], alive: () => alive,
    authorizeSessionPurge: (caller, target) => service.sessionClear.authorizePurge(caller, target),
    forgettingPhase: () => service.forgettingPhase(),
    prefsIn: space => { const { scope, project_id } = switchesOf(space); return service.prefsFor(LOCAL_PERSON_ACTOR_ID, scope, project_id); },
    cards: () => ({ access: () => "usual", inFull: false }), lastKnown: () => ({ spaces: [] }), bindableSpaces: (caller, automatic) => bindableSpaces(caller, { prefsFor: (...of) => service.prefsFor(...of), access: openAccess, gives: () => true }, automatic),
    projectExists: async id => projects.has(id), deletingProject: () => undefined };
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
    memory: { ...memoryRuntimePolicy(() => owner), promotion: { policy: "memory.write-gate", version: 1,
      decide: (caller, request) => service.promotion.decide(caller, request) } },
    modelConfiguration: async () => { throw new Error("Project deletion must not call a model"); } });
  let adapter = await open();
  t.after(async () => { alive = false; await adapter.close(); ledger.close(); storageOwner.release(); await rm(home, { recursive: true, force: true }); });
  const removedMemories: string[] = [], purgedCandidates: string[] = [];
  const backend = observeMemoryBackend(prologueMemoryBackend(async () => adapter.memory!), bound => ({ ...bound,
    candidates: { ...bound.candidates, list: async () => { const found = await bound.candidates.list(); await afterCandidates?.(); return found; } },
    // One table: a suggestion is removed for good by the same removal as a memory, under its own id.
    remove: async input => {
      const candidate = input.operation_id.includes(":candidate-purge:");
      if (candidate) beforeCandidatePurge(input.memory_id);
      await bound.remove(input);
      (candidate ? purgedCandidates : removedMemories).push(input.memory_id);
    } }));
  service = new MemoryService({ access: openAccess, backend, ledger, timeZone: "Asia/Shanghai", projectTitle: async id => id });
  const deletion = registerMemoryProjectDeletion({ homeDirectory: home, backend, ledger, alive: owner.alive,
    executes: () => true, ready: async () => undefined, projectExists: owner.projectExists });
  owner.deletingProject = deletion.deletingProject;
  return { service, backend, ledger, purgedCandidates, reopen: async () => { await adapter.close(); adapter = await open(); },
    purge: async (projectId: string, deletionId?: string) => {
      const before = removedMemories.length;
      assert.equal(await projectDeletedHooksFor(home).clear("memory", projectId, deletionId ? { project_id: projectId, deletion_id: deletionId } : undefined), true);
      return { removed: removedMemories.length - before };
    } };
}

const writer = { id: "character:project-gone:writer", title: "写作顾问" };
/** A Character's own suggestion: it names the Character it is kept for. */
const characterSuggestion = (service: MemoryService, project: string, character: { id: string; title: string }, text: string, why: string) =>
  service.propose(work(project, character), { character_id: character.id, text, kind: "preference", basis: "inferred", why, from: "extraction" });
const work = (project: string, character: { id: string; title: string } | null = null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "assistant",
  work: { work_id: `work-${project}-${character?.id ?? "none"}`, title: "写周报" }, character });
const person = (project: string | null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "ui", person: true });
const texts = (items: ReadonlyArray<{ text: string }>) => items.map(item => item.text).sort();
/** A memory the person asked for in their own words: the Host hands the gate their message (here, the text itself), which is the only way a write is recorded as theirs. */
const keep = (service: MemoryService, caller: MemoryCaller, request: MemoryWriteRequest) => service.write(caller, request, { originals: request.said ? [request.said] : [] });

test("deleting a project clears its memories and its Characters' from the store and the ledger, and leaves the rest", { timeout: 90_000 }, async t => {
  const { service, ledger, purge, reopen } = await memoryHome(t);
  // Only the person can say a memory is used everywhere.
  await keep(service, person("project-gone"), { spaces: ["*"], text: "周报用要点列表", said: "周报用要点列表" });
  const projectMemory = await keep(service, work("project-gone"), { text: "周报先写风险", said: "周报先写风险" });
  const characterMemory = await keep(service, work("project-gone", writer), { for_character: true, text: "语气克制，不用感叹号", said: "语气克制，不用感叹号" });
  await keep(service, work("project-kept"), { text: "留下的项目约定：每周五发布", said: "留下的项目约定：每周五发布" });
  assert.equal(projectMemory.outcome, "written");
  assert.equal(characterMemory.outcome, "written");
  // An earlier text, a held suggestion, a switch of the project's, and a change in the history.
  await service.change(person("project-gone"), { memory_id: projectMemory.memory!.memory_id, expected_version: projectMemory.memory!.version, action: "update", text: "周报先写风险和决定" });
  const held = await service.offer(work("project-gone"), { text: "周报用表格", kind: "preference", basis: "inferred", why: "这次看起来喜欢表格", from: "extraction" });
  assert.equal(held.outcome, "candidate");
  savePrefs(service, person("project-gone"), "project", { learn_from_ui: false });
  assert.ok(ledger.revisions(projectMemory.memory!.memory_id).length > 0);
  assert.deepEqual(characterMemory.memory!.spaces, ["project-gone"]);
  assert.equal((await service.candidates(person("project-gone"), { spaces: ["project-gone"] })).length, 1);
  const changesOf = (project: string) => ledger.changes(LOCAL_PERSON_ACTOR_ID, 200).filter(change => change.spaces.includes(project));
  assert.notEqual(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project:project-gone"), null);
  assert.ok(changesOf("project-gone").length > 0);

  // Forgotten a moment ago, it could still be taken back: it goes with the project all the same.
  const leaving = await keep(service, person("project-gone"), { spaces: ["project-gone"], text: "周报用蓝色标题", said: "周报用蓝色标题" });
  await service.forget({ ...person("project-gone"), operation_id: "forget-just-now" }, [leaving.memory!.memory_id]);

  const purged = await purge("project-gone");

  assert.equal(purged.removed, 3, "the project's memory, the Character's, and the one just forgotten");
  await reopen();
  assert.deepEqual(texts((await service.list(person("project-gone"))).items), ["周报用要点列表"], "only the personal memory is left");
  assert.equal((await service.candidates(person("project-gone"), { spaces: ["project-gone"] })).length, 0, "the held suggestion is gone from the box and the ledger");
  assert.deepEqual(ledger.candidates(LOCAL_PERSON_ACTOR_ID), []);
  assert.deepEqual(ledger.revisions(projectMemory.memory!.memory_id), [], "earlier texts are forgotten");
  assert.equal(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project:project-gone"), null, "the project's switches are forgotten");
  assert.deepEqual(changesOf("project-gone"), [], "its change history goes entirely");
  assert.deepEqual(texts((await service.list(person("project-kept"))).items), ["留下的项目约定：每周五发布", "周报用要点列表"].sort(), "another project's memory is untouched");
  assert.ok(changesOf("project-kept").length > 0);

  // Again: nothing left, nothing fails.
  assert.deepEqual(await purge("project-gone"), { removed: 0 });
});

test("one also used elsewhere, forgotten a moment before the project is deleted, stops neither", { timeout: 90_000 }, async t => {
  const { service, purge } = await memoryHome(t), caller = { ...person("project-gone"), operation_id: "forget-just-now" };
  const input = { spaces: ["project-gone", "project-kept"], text: "两边都用要点列表", said: "两边都用要点列表" };
  await assert.rejects(keep(service, person("project-gone"), input), { code: "memory.scope" });
  for (const id of input.spaces) assert.deepEqual((await service.list(person(id))).items, [], "no partial write from a project");
  const both = (await keep(service, person(null), input)).memory!;
  assert.deepEqual(both.spaces, input.spaces);
  await service.forget(caller, [both.memory_id]);
  assert.deepEqual(await purge("project-gone"), { removed: 0 });
  service.takeBack(person("project-kept"), "forget-just-now");
  assert.deepEqual((await service.list(person("project-kept"))).items.map(item => [item.text, item.spaces]), [["两边都用要点列表", ["project-kept"]]], "taken back it names the deleted project no more");
});

test("all SDK candidates can be purged before final ledger cleanup fails, then the original receipt completes after reopen", async t => {
  const { service, ledger, purge, reopen, purgedCandidates } = await memoryHome(t);
  await service.offer(work("project-gone"), { text: "项目中待确认的建议", kind: "convention", basis: "inferred", why: "一次观察", from: "extraction" });
  await characterSuggestion(service, "project-gone", writer, "角色中待确认的建议", "角色观察");
  const originals = ledger.candidates(LOCAL_PERSON_ACTOR_ID).map(one => one.candidate_id).sort();
  savePrefs(service, person("project-gone"), "project", { learn_from_ui: false });
  let interrupted = false;
  const prepare = DatabaseSync.prototype.prepare;
  const fault = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    if (sql === "SELECT id FROM memory_pending WHERE kind='tidy'") {
      interrupted = true; throw new Error("final project ledger transaction interrupted");
    }
    return prepare.call(this, sql);
  });
  const receipt = "project-deletion-final-ledger";
  await assert.rejects(purge("project-gone", receipt), { message: "final project ledger transaction interrupted" });
  assert.equal(interrupted, true);
  assert.deepEqual([...new Set(purgedCandidates)].sort(), originals, "every original SDK purge returned before the final transaction failed");
  assert.notEqual(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project:project-gone"), null, "the whole final ledger transaction rolled back");
  const accepted = ledger.forgetting.read();
  assert.deepEqual(accepted.decisions.flatMap(one => one.candidates.map(item => item.candidate_id)).sort(), originals);
  fault.mock.restore(); await reopen(); await purge("project-gone", receipt);
  assert.deepEqual(ledger.forgetting.read(), accepted, "replay retains the first independent decisions");
  assert.equal(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project:project-gone"), null);
  assert.deepEqual(ledger.candidates(LOCAL_PERSON_ACTOR_ID), []);
});

test("a suggestion appearing during the last read is refused before acceptance and is never added on retry", async t => {
  let pauseAfter = 0, enter!: () => void, release!: () => void;
  const entered = new Promise<void>(done => { enter = done; }), gate = new Promise<void>(done => { release = done; });
  const { service, ledger, purge } = await memoryHome(t, undefined, async () => {
    if (pauseAfter && --pauseAfter === 0) { enter(); await gate; }
  });
  await characterSuggestion(service, "project-gone", writer, "原有角色候选", "原观察");
  // The deletion reads the suggestions to choose them, to fix them, and once more before accepting.
  pauseAfter = 3;
  const pending = purge("project-gone", "project-deletion-new-character"), rejected = assert.rejects(pending, { code: "agent.memory_read_changed" });
  await entered;
  const later = await characterSuggestion(service, "project-gone", { id: "new-reviewer", title: "新角色" }, "后来角色候选不得被旧操作选入", "后来观察");
  release(); await rejected;
  assert.deepEqual(ledger.forgetting.read().decisions, []);
  assert.equal(ledger.candidates(LOCAL_PERSON_ACTOR_ID).length, 2);
  await assert.rejects(purge("project-gone", "project-deletion-new-character"), { code: "memory.conflict" });
  const laterId = later.candidate_id;
  assert.equal(ledger.forgetting.read().decisions.flatMap(one => one.candidates).some(one => one.candidate_id === laterId), false);
  assert.equal(ledger.candidates(LOCAL_PERSON_ACTOR_ID).some(one => one.candidate_id === laterId), true);
});

test("deleting a project also purges the suggestions its Characters have waiting there", { timeout: 90_000 }, async t => {
  const { service, backend, ledger, purge, reopen } = await memoryHome(t);
  // Nothing of this Character was written: all it has in the project is a suggestion.
  await characterSuggestion(service, "project-gone", writer, "回复先给结论", "这次看起来喜欢先给结论");
  await characterSuggestion(service, "project-kept", writer, "回复要带出处", "这次看起来喜欢带出处");
  assert.deepEqual(ledger.candidates(LOCAL_PERSON_ACTOR_ID).map(note => note.character_id), [writer.id, writer.id]);
  const notes = () => ledger.candidates(LOCAL_PERSON_ACTOR_ID).map(note => note.spaces);
  const all = backend.withCaller(person(null));
  assert.equal((await all.candidates.list()).length, 2, "both suggestions are waiting in Prologue's box");

  await purge("project-gone");
  await reopen();

  assert.deepEqual((await all.candidates.list()).map(one => one.meta.applies_when?.spaces), [["project-kept"]], "the suggestion's text is gone from Prologue's box, another project's stays");
  assert.deepEqual(notes(), [["project-kept"]], "and from the ledger");
});

test("candidate-only Character suggestions survive a middle cleanup failure and the same completed receipt never clears later identities", { timeout: 90_000 }, async t => {
  let blocked: string | undefined;
  const { service, ledger, purge, reopen } = await memoryHome(t, id => { if (id === blocked) throw new Error("candidate cleanup interrupted"); });
  const otherCharacter = { id: "character:project-gone:reviewer", title: "审稿顾问" };
  await characterSuggestion(service, "project-gone", writer, "先列结论和风险", "写作待审");
  await characterSuggestion(service, "project-gone", otherCharacter, "先核对引文来源", "审稿待审");
  const notes = ledger.candidates(LOCAL_PERSON_ACTOR_ID), ordered = [...notes].sort((a, b) => a.candidate_id.localeCompare(b.candidate_id));
  blocked = ordered[1]!.candidate_id;
  const receipt = "project-deletion-candidate-only-fixed";
  await assert.rejects(purge("project-gone", receipt), (error: { details?: { forgetting?: string; cleanup?: string } }) =>
    error.details?.forgetting === "accepted" && error.details.cleanup === "pending");
  assert.deepEqual(ledger.forgetting.read().decisions.flatMap(one => one.candidates.map(item => item.candidate_id)).sort(), notes.map(one => one.candidate_id).sort(), "a physical purge does not erase the retry's original selection");
  await reopen(); blocked = undefined;
  await purge("project-gone", receipt);
  assert.deepEqual(ledger.candidates(LOCAL_PERSON_ACTOR_ID), []);
  const later = await keep(service, work("project-gone"), { text: "后来新建身份的约定保留", said: "后来新建身份的约定保留" });
  const held = await service.offer(work("project-gone"), { text: "后来新候选也保留", kind: "preference", basis: "inferred", why: "新的观察", from: "extraction" });
  assert.equal(held.outcome, "candidate");
  await purge("project-gone", receipt);
  assert.equal((await service.list(person("project-gone"), { spaces: ["project-gone"] })).items.some(one => one.memory_id === later.memory!.memory_id), true);
  assert.equal(ledger.candidates(LOCAL_PERSON_ACTOR_ID).length, 1, "the old completed request cannot clear a later candidate projection");
});
