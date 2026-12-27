import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryExtractionRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { MemoryService, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { openAccess, memoryServiceHome, observeMemoryBackend, originalMemorySources, purgeCandidate } from "./fixtures/memory-service-home.js";
import { appStore } from "./fixtures/sdk-app-store.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true };
const worker = (operation_id: string): MemoryCaller => ({ ...person, person: false, consumer: "assistant", current_scene: "assistant", source_use: "learning", operation_id });
const draft = (input: AgentMemoryExtractionRequest, text: string) => {
  const slot = input.slots.find(item => !item.replacement && item.meta.kind === "convention");
  assert.ok(slot, "the production formation planner supplies the authorized destination");
  return { drafts: [{ slot_id: slot.id, text, suggested_basis: "inferred" as const,
    evidence: [{ source: { event_id: input.sources[0]!.event_id, version: input.sources[0]!.version }, quote: text }] }] };
};

test("another operation cannot bring up again a suggestion that waits or was declined", async t => {
  const env = await memoryServiceHome(t, { projects: ["project-a"] }), memory = await env.open();
  const input = { text: "项目发布后检查告警", kind: "convention" as const,
    basis: "inferred" as const, why: "待本人核对", from: "gate" as const };
  const first = await memory.propose(worker("same-first"), input);
  await assert.rejects(memory.propose(worker("same-second"), input), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
  await memory.discard(person, first.candidate_id, first.version);
  await assert.rejects(memory.propose(worker("same-declined"), input), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
  assert.equal(env.ledger().candidates(person.actor_id).length, 1);
  // Declining leaves a bodiless tombstone, which no candidate list shows; the ledger keeps the declined note that deduplicates.
  assert.deepEqual(await env.raw({ ...person, current_scene: "common", purpose: "management" }).candidates.list(), []);
});

test("proposal intake preserves symbols and internal whitespace and replays the same operation across restart", async t => {
  const env = await memoryServiceHome(t, { projects: ["project-a"] });
  let memory = await env.open();
  const caller = { ...person, work: { work_id: "threshold", title: "Alerts" } };
  const propose = (operation_id: string, text: string) => memory.propose({ ...caller, operation_id }, {
    text, kind: "convention", basis: "inferred", why: "Review the alert", from: "gate",
  });
  await memory.write(person, { text: "Alert when x < 10." });
  await assert.rejects(propose("exactly-kept", "  Alert when x < 10.  "), { code: "memory.invalid" });
  const [first, replay] = await Promise.all([
    propose("lower", "  Alert when x < 10  "), propose("lower", "Alert when x < 10"),
  ]);
  assert.deepEqual(replay, first, "concurrent delivery of one operation returns the same candidate");
  const upper = await propose("upper", "Alert when x > 10");
  const spaced = await propose("spaced", "Alert when x  < 10");
  assert.equal(new Set([first, upper, spaced].map(one => one.candidate_id)).size, 3);
  await env.close();
  memory = await env.open();
  assert.deepEqual(await propose("lower", "Alert when x < 10"), first);
  await assert.rejects(propose("other-operation", "\tAlert when x < 10\n"), { code: "memory.invalid" });
  await memory.discard(person, first.candidate_id, first.version);
  await assert.rejects(propose("lower", "Alert when x < 10"), { code: "MEMORY_NOT_ACCEPTED" });
  assert.equal(env.ledger().candidates(person.actor_id).find(one => one.candidate_id === first.candidate_id)?.state, "discarded");
  assert.deepEqual((await memory.candidates(person)).map(one => one.text).sort(), ["Alert when x  < 10", "Alert when x > 10"].sort());
  assert.deepEqual(env.ledger().candidates(person.actor_id).map(one => one.text), ["", "", ""], "the notes of all three hold none of their words");
});

test("concurrent proposals with distinct operation IDs admit an exact text once", async t => {
  const env = await memoryServiceHome(t, { projects: ["project-a"] });
  const memory = await env.open();
  const other = new MemoryService({ access: openAccess, ledger: env.ledger(), backend: prologueMemoryBackend(async () => env.memory()) });
  const propose = (service: MemoryService, operation_id: string, text: string) => service.propose({ ...person, operation_id }, {
    text, kind: "convention", basis: "inferred", why: "Check threshold", from: "gate",
  });
  const outcomes = await Promise.allSettled([propose(memory, "source-a", " Allow x < 10"), propose(other, "source-b", "Allow x < 10\n")]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  const refused = outcomes.find(result => result.status === "rejected");
  assert.equal(refused?.reason.code, "memory.invalid");
  assert.deepEqual((await memory.candidates(person)).map(candidate => candidate.text), ["Allow x < 10"]);
});

// C-11: what waits in another project is neither shown to this one nor able to veto what it suggests.
test("deduplication and the three-suggestion limit count only this project's own, across restart", async t => {
  const env = await memoryServiceHome(t, { projects: ["project-a", "project-b"] });
  let memory = await env.open();
  const work = { work_id: "bounded-work", title: "项目工作" };
  const input = (text: string) => ({ text, kind: "convention" as const, basis: "inferred" as const, why: "待本人核对", from: "gate" as const });
  const elsewhere = [];
  for (const [index, text] of ["项目部署按阶段核验", "办公室位于河东", "采购窗口在周五"].entries())
    elsewhere.push(await memory.propose({ ...person, project_id: "project-b", work, operation_id: `elsewhere-${index}` }, input(text)));
  const recipe = await memory.forRun({ ...worker("recipe"), session_id: "proposal-session" }, { query: "核对约定" });
  assert.ok(recipe);
  const caller: MemoryCaller = { ...worker("allowed-one"), source_use: "explicit", purpose: "task", session_id: "proposal-session", spaces: recipe.spaces, work };
  const allowed = await memory.propose(caller, input(elsewhere[0]!.text));
  assert.notEqual(allowed.candidate_id, elsewhere[0]!.candidate_id, "the same words waiting in another project cannot veto it");
  assert.deepEqual([allowed.spaces, elsewhere[0]!.spaces], [["project-a"], ["project-b"]]);
  await assert.rejects(memory.propose({ ...caller, operation_id: "same" }, input(allowed.text)), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
  const similar = await memory.propose({ ...caller, operation_id: "similar" }, input(allowed.text + "结果"));
  assert.notEqual(similar.candidate_id, allowed.candidate_id);
  await memory.propose({ ...caller, operation_id: "allowed-three" }, input("账单采用季度汇总"));
  const limited = { code: "memory.limit", text_key: "workbench.memory.error.suggestion-limit", text_args: { count: 3 } };
  await assert.rejects(memory.propose({ ...caller, operation_id: "fourth" }, input("测试报告附性能数据")), limited);
  const before = env.ledger().candidates(person.actor_id);
  assert.equal(before.length, 6);
  const lookup = { candidate_id: elsewhere[0]!.candidate_id };
  await assert.rejects(env.raw({ ...caller, purpose: "management" }).candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal((await env.raw(person).candidates.get(lookup))?.candidate_id, lookup.candidate_id);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(env.raw(person).candidates.get({ ...lookup, signal: controller.signal }), { name: "AbortError" });
  savePrefs(memory, person, "project", { form: false });
  await assert.rejects(memory.propose({ ...caller, work: undefined, operation_id: "closed" }, input("发布先做安全核验")), { code: "memory.off" });
  savePrefs(memory, person, "project", { form: true });
  await env.close(); memory = await env.open();
  await assert.rejects(memory.propose({ ...caller, operation_id: "same-after-restart" }, input(allowed.text)), { code: "memory.invalid", text_key: "workbench.memory.error.already-suggested" });
  await assert.rejects(memory.propose({ ...caller, operation_id: "fourth-after-restart" }, input("测试报告附性能数据")), limited);
  assert.deepEqual(env.ledger().candidates(person.actor_id), before);
  assert.equal((await env.raw(person).candidates.list()).length, 6);
});

for (const boundary of ["formal-read", "candidate-read"] as const) test(`a suggestion is refused when forming is switched off during its ${boundary}`, { timeout: 30_000 }, async t => {
  const env = await memoryServiceHome(t, { projects: ["project-a"] }), memory = await env.open();
  const reached = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  let held = false;
  const hold = async <T>(rows: T, here: typeof boundary) => { if (boundary === here && !held) { held = true; reached.resolve(); await gate.promise; } return rows; };
  const backend = observeMemoryBackend(env.raw(), bound => ({ ...bound, list: async () => hold(await bound.list(), "formal-read"),
    candidates: { ...bound.candidates, list: async () => hold(await bound.candidates.list(), "candidate-read") } }));
  const service = new MemoryService({ access: openAccess, backend, ledger: env.ledger() });
  const pending = service.propose({ ...worker("closing"), source_use: "explicit" }, { text: "账单采用季度汇总", kind: "convention", basis: "inferred", why: "待本人核对", from: "gate" });
  await reached.promise;
  savePrefs(memory, person, "project", { form: false });
  gate.resolve();
  await assert.rejects(pending, { code: "memory.off" });
  assert.deepEqual([env.ledger().candidates(person.actor_id), await env.raw(person).candidates.list(), await env.raw(person).list()], [[], [], []]);
});

// D-64 bad-row isolation: a canonical suggestion that is gone or cannot be read is skipped alone. It never blocks the next
// proposal or the person's list, and reading never repairs the ledger, across restarts.
for (const damage of ["missing", "corrupt"] as const) test(`a ${damage} canonical candidate is isolated without ledger repair after restart`, async t => {
  const env = await memoryServiceHome(t, { projects: ["project-a"] });
  let memory = await env.open();
  const input = { text: "候选原件必须保留", kind: "fact" as const, basis: "inferred" as const, why: "核对事实", from: "gate" as const };
  const candidate = await memory.propose({ ...person, operation_id: "original" }, input);
  const recipe = await memory.forRun({ ...worker("prepare"), session_id: "original-session" }, { query: "核对约定" }); assert.ok(recipe);
  const caller: MemoryCaller = { ...worker("retry-proposal"), source_use: "explicit", purpose: "task", session_id: "original-session",
    spaces: recipe.spaces };
  const notes = env.ledger().candidates(person.actor_id);
  if (damage === "missing") {
    await purgeCandidate(env.raw(person), { candidate_id: candidate.candidate_id,
      expected_version: candidate.version, operation_id: "purge-original" });
  } else {
    await env.close();
    // Corrupt the actual persistent candidate through the public SDK store, preserving its metadata and CAS version.
    const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
    const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
    // The indexed store opens only under the App's declared format and its exclusive owner, as production does (prologue-node.ts).
    const owner = acquireStorageOwner(join(env.home, "agent-runtime"));
    const host = createNodeHost({ storageRoot: join(env.home, "agent-runtime") }), store = appStore(host, "io.molis.work");
    try {
      const records = (await store.list({ kind: "memories" })).records; assert.equal(records.length, 1);
      const record = records[0]!;
      const body = JSON.parse(new TextDecoder().decode(await store.readSecure({ kind: "memories", id: record.id })));
      await store.commit({ kind: "memories", id: record.id, expectedVersion: record.version,
        metadata: record.metadata, secureBody: new TextEncoder().encode(JSON.stringify({ ...body, version: -1 })) });
    } finally { await host.closeStorage(); owner.release(); }
    memory = await env.open();
  }
  const original = notes.find(note => note.candidate_id === candidate.candidate_id); assert.ok(original);
  const next = await memory.propose(caller, { ...input, text: "合法约定照常形成", kind: "convention" });
  for (let attempt = 0; attempt < 2; attempt++) {
    const listed = await memory.candidates(person);
    assert.equal(listed.some(record => record.candidate_id === candidate.candidate_id), false, "a suggestion the store no longer holds is not offered as a decision");
    assert.equal(listed.find(record => record.candidate_id === next.candidate_id)?.state, "pending");
    assert.deepEqual(env.ledger().candidates(person.actor_id).find(note => note.candidate_id === candidate.candidate_id), original);
    assert.deepEqual(await env.raw(person).list(), []);
    assert.deepEqual((await env.raw(person).candidates.list()).map(item => item.candidate_id), [next.candidate_id]);
    const exact = env.raw(person).candidates.get({ candidate_id: candidate.candidate_id });
    if (damage === "corrupt") await assert.rejects(exact, { code: "MEMORY_NOT_ACCEPTED" });
    else assert.equal(await exact, undefined);
    await env.close(); memory = await env.open();
  }
});

// MR-20: extraction sees what this project may use, and offers new ones for this project alone.
test("extraction is offered this project's place only, and corrects what is used elsewhere just as a suggestion", async t => {
  const sources = originalMemorySources(["project-a", "project-b"]), seen: AgentMemoryExtractionRequest[] = [], text = "以后回答都先写结论再列要点";
  const env = await memoryServiceHome(t, { projects: ["project-a", "project-b"], sources: sources.port,
    extractor: { async extract(_caller, input) {
      seen.push(input);
      const slot = input.slots.find(one => one.replacement?.memory_id === wide.memory_id && one.meta.kind === "preference")!;
      return { drafts: [{ slot_id: slot.id, text, suggested_basis: "explicit", evidence: input.sources.map(source => ({ source: { event_id: source.event_id, version: source.version }, quote: text })) }] };
    } } });
  const memory = await env.open();
  const wide = (await memory.write(person, { spaces: ["*"], kind: "preference", text: "回答用要点列表" })).memory!;
  await memory.write({ ...person, project_id: "project-b" }, { spaces: ["project-b"], kind: "convention", text: "乙的约定：不给别的项目看" });
  await memory.write(person, { spaces: ["personal"], kind: "preference", text: "个人空间的偏好：不给没互通的项目看" });
  const result = await memory.learnFromWork(worker("places"), { said: [text, text], sources: [sources.add("said-one", text), sources.add("said-two", text)] });
  assert.deepEqual(seen[0]!.context!.existing.map(({ memory_id, used_in }) => ({ memory_id, used_in })), [{ memory_id: wide.memory_id, used_in: "everywhere" }]);
  assert.ok(!JSON.stringify(seen[0]!.context).includes("不给"), "nor any words of the other two");
  assert.ok(seen[0]!.slots.filter(slot => !slot.replacement).every(slot => slot.meta.applies_when?.spaces?.join() === "project-a"));
  // Asked for twice, it would have been kept by itself; changing what other places use as well is the person's to decide.
  assert.equal(result.learned[0]?.outcome, "candidate");
  assert.equal((await memory.list(person)).items.find(item => item.memory_id === wide.memory_id)!.text, "回答用要点列表");
});

// Forming closed, in this project or for the person altogether, means no extractor and no source read.
for (const where of ["personal", "project"] as const) test(`forming switched off for the ${where} skips extraction and keeps independent manual saving`, async t => {
  const sources = originalMemorySources(["project-a"]), resolve = t.mock.method(sources.port, "resolve"); let calls = 0;
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port,
    extractor: { async extract() { calls++; return { drafts: [] }; } } });
  const memory = await env.open();
  savePrefs(memory, person, where, { form: false });
  const text = "以后发布前都检查风险";
  const result = await memory.learnFromWork(worker("all-form-closed"), { said: [text], sources: [sources.add("closed-source", text)] });
  assert.equal(result.formation.outcome, "skipped"); assert.equal(result.formation.extraction.calls, 0);
  assert.equal(calls, 0); assert.equal(resolve.mock.callCount(), 0);
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  assert.equal((await memory.write(person, { text: "本人明确保留的约定" })).outcome, "written");
});

// The real SDK commit guard rejects output arriving after forming was switched off.
test("switching forming off while extraction is pending creates no late candidate or history", async t => {
  const sources = originalMemorySources(["project-a"]), text = "以后发布说明先列风险";
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port,
    extractor: { async extract(_caller, input) { entered(); await gate; return draft(input, text); } } });
  const memory = await env.open();
  const pending = memory.learnFromWork(worker("late-class-result"), { said: [text], sources: [sources.add("late-source", text)] });
  await started; savePrefs(memory, person, "project", { form: false }); release();
  const result = await pending;
  assert.equal(result.formation.extraction.calls, 1);
  assert.ok(result.formation.outcome !== "completed");
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  assert.deepEqual(await env.raw(person).list(), []);
  assert.deepEqual((await memory.changes(person)), []);
});

// Dispatch asks again after extraction was admitted.
test("switching forming off before actual model dispatch prevents provider calls", async t => {
  const sources = originalMemorySources(["project-a"]); let dispatches = 0;
  let close!: () => void;
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port,
    extractor: { async extract(_caller, input) {
      close(); await input.before_dispatch(); dispatches++; return { drafts: [] };
    } } });
  const memory = await env.open();
  close = () => { savePrefs(memory, person, "project", { form: false }); };
  const text = "以后发布前先核对风险";
  const result = await memory.learnFromWork(worker("dispatch-class-closed"), { said: [text], sources: [sources.add("dispatch-source", text)] });
  assert.equal(dispatches, 0); assert.ok(result.formation.outcome !== "completed");
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  assert.deepEqual((await memory.changes(person)), []);
});

// C-09: what an earlier read captured is not sent on once the space it came from is closed.
test("closing the person's own memory during the last reread prevents dispatch of captured context", { timeout: 60_000 }, async t => {
  const sources = originalMemorySources(["project-a"]), text = "以后发布前先核对风险";
  const waiting = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  let dispatches = 0, holdRead = false;
  t.after(() => gate.resolve());
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port,
    extractor: { async extract(_caller, input) {
      assert.deepEqual(input.context?.existing.map(entry => entry.used_in).sort(), ["everywhere", "this_project"]);
      holdRead = true;
      await input.before_dispatch();
      dispatches++;
      return draft(input, text);
    } } });
  const memory = await env.open();
  await memory.write(person, { spaces: ["*"], kind: "convention", text: "个人发布偏好：先写结论" });
  await memory.write(person, { kind: "convention", text: "项目发布约定：先核对风险" });
  const history = await memory.changes(person);
  const backend = observeMemoryBackend(env.raw(), bound => ({ ...bound, async list() {
    const entries = await bound.list();
    if (holdRead) { holdRead = false; waiting.resolve(); await gate.promise; }
    return entries;
  } }));
  const service = new MemoryService({ access: openAccess, backend, ledger: env.ledger() });
  const caller = worker("read-revoked"), recipe = await memory.forRun(caller, { query: text });
  const pending = service.learnFromWork({ ...caller, spaces: recipe!.spaces }, { said: [text], sources: [sources.add("read-revoked-source", text)] });
  await waiting.promise;
  savePrefs(memory, person, "personal", { enabled: false });
  gate.resolve();
  const result = await pending;
  assert.equal(dispatches, 0);
  assert.ok(result.formation.outcome !== "completed");
  assert.deepEqual([env.ledger().candidates(person.actor_id), await env.raw(person).candidates.list()], [[], []]);
  assert.equal((await env.raw(person).list()).length, 2);
  assert.deepEqual(await memory.changes(person), history);
});

test("a memory taken off this project during extraction is not suggested to be replaced from it", { timeout: 60_000 }, async t => {
  const sources = originalMemorySources(["project-a"]), text = "以后发布前先核对交付日期";
  const waiting = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  let originalId!: string;
  t.after(() => gate.resolve());
  const env = await memoryServiceHome(t, { projects: ["project-a", "project-b"], sources: sources.port,
    extractor: { async extract(_caller, input) {
      const slot = input.slots.find(item => item.replacement?.memory_id === originalId && item.meta.kind === "convention");
      assert.ok(slot, "an initially readable memory has a fixed replacement slot");
      waiting.resolve(); await gate.promise;
      return { drafts: [{ slot_id: slot.id, text, suggested_basis: "inferred", evidence: [{
        source: { event_id: input.sources[0]!.event_id, version: input.sources[0]!.version }, quote: text,
      }] }] };
    } } });
  const memory = await env.open();
  const original = (await memory.write(person, { kind: "fact", text: "本项目交付日为周五" })).memory!; originalId = original.memory_id;
  const caller = worker("replacement-moved"), recipe = await memory.forRun(caller, { query: text });
  const pending = memory.learnFromWork({ ...caller, spaces: recipe!.spaces }, { said: [text], sources: [sources.add("replacement-moved-source", text)] });
  await waiting.promise;
  await memory.change({ ...person, project_id: null }, { action: "spaces", memory_id: originalId, expected_version: original.version, spaces: ["project-b"] });
  gate.resolve();
  const result = await pending.catch((error: { code?: string }) => error);
  assert.deepEqual(await env.raw(person).candidates.list(), [], JSON.stringify(result));
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  // It is read where it went: from this project's page another project's memories are not listed (#4089).
  assert.deepEqual((await memory.list({ ...person, project_id: "project-b" }, { spaces: ["project-b"] })).items.map(item => [item.memory_id, item.text]), [[originalId, "本项目交付日为周五"]]);
});

// Closed after extraction, while the SDK rechecks the canonical sources, which is its last asynchronous step before
// the commit. The commit follows its authorization synchronously, so the Host's decision withdraws it there.
test("switching forming off after extraction, before the commit, leaves no durable candidate", { timeout: 60_000 }, async t => {
  const sources = originalMemorySources(["project-a"]), text = "以后发布前先核对风险清单";
  let extracted = false, closed = false, closeDestination!: () => void;
  const checkSource = sources.port.check.bind(sources.port);
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: { ...sources.port,
    async check(caller, request) {
      const allowed = await checkSource(caller, request);
      if (extracted && allowed && !closed) { closed = true; closeDestination(); }
      return allowed;
    },
  }, extractor: { async extract(_caller, input) {
    const output = draft(input, text); // A new convention, not a replacement or promotion.
    extracted = true;
    return output;
  } } });
  const memory = await env.open();
  closeDestination = () => { savePrefs(memory, person, "project", { form: false }); };
  await memory.write(person, { kind: "fact", text: "本项目交付日为周五" });
  const original = await env.raw(person).list(), history = (await memory.changes(person));
  const source = sources.add("final-commit-source", text), originals = structuredClone([...sources.entries]);
  const service = new MemoryService({ access: openAccess, backend: prologueMemoryBackend(async () => env.memory()), ledger: env.ledger() });
  const caller = worker("destination-revoked-at-host-commit");
  const recipe = await memory.forRun(caller, { query: text });
  const result = await service.learnFromWork({ ...caller, spaces: recipe!.spaces }, { said: [text], sources: [source] });
  assert.equal(closed, true, "the real SDK rechecked canonical sources after extraction");
  assert.equal(result.formation.extraction.calls, 1);
  assert.equal(result.formation.code, "MEMORY_SCOPE_DENIED", "switching it off is an authority rejection, not a model extraction failure");
  // Reopen the actual owners: UI filtering or an empty App ledger must not hide an SDK durable write.
  await env.close();
  const reopened = await env.open();
  assert.deepEqual(await env.raw(person).candidates.list(), [], "no SDK candidate survives the revoked final commit");
  assert.deepEqual(env.ledger().candidates(person.actor_id), [], "no App candidate was registered");
  assert.deepEqual(await env.raw(person).list(), original, "the existing formal source is unchanged");
  assert.deepEqual([...sources.entries], originals, "canonical input sources are unchanged");
  assert.deepEqual((await reopened.changes(person)), history);
});

// An unknown formation item is not authority to read a candidate, even if a transport still carries its ref.
test("only a confirmed created/replayed formation ref permits exact receipt get and original retry records once", async t => {
  const sources = originalMemorySources(["project-a"]), text = "以后发布前先核对责任人";
  let extractions = 0, uncertain = true, gets = 0;
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port,
    extractor: { async extract(_caller, input) { extractions++; return draft(input, text); } } });
  await env.open();
  const backend = observeMemoryBackend(prologueMemoryBackend(async () => env.memory()), bound => ({ ...bound, candidates: { ...bound.candidates,
    form: async input => {
      const result = await bound.candidates.form(input);
      if (!uncertain || input.trigger === "none") return result;
      uncertain = false;
      return { ...result, outcome: "partial", items: result.items.map(item => ({ ...item, outcome: "unknown" })) };
    },
    get: async input => { gets++; return bound.candidates.get(input); },
  } }));
  const service = new MemoryService({ access: openAccess, backend, ledger: env.ledger() });
  const caller = worker("original-unknown-formation"), source = sources.add("original-unknown-source", text);
  savePrefs(service, person, "project", { auto: false });
  const first = await service.learnFromWork(caller, { said: [text], sources: [source] });
  assert.equal(first.formation.outcome, "partial"); assert.equal(gets, 0); assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  const originalRef = first.formation.items.find(item => item.candidate)?.candidate; assert.ok(originalRef);
  const second = await service.learnFromWork(caller, { said: [text], sources: [source] });
  assert.deepEqual(second.formation.items.find(item => item.candidate)?.candidate, originalRef);
  assert.equal(second.learned[0]?.outcome, "candidate"); assert.equal(gets, 1); assert.equal(extractions, 2, "SDK107 re-extracts on the second invocation; this is not an exactly-once extraction contract");
  assert.equal(env.ledger().candidates(person.actor_id).length, 1);
  const canonical = await env.raw(person).candidates.list();
  assert.equal(canonical.length, 1);
  assert.deepEqual({ candidate_id: canonical[0]!.candidate_id, version: canonical[0]!.version }, originalRef);
  assert.deepEqual(canonical[0]!.sources?.map(item => item.event_id), [source.event_id], "retrying the same original does not create another independent source");
});
