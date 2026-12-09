import assert from "node:assert/strict";
import test from "node:test";
import { MemoryService, type MemoryCaller, type MemoryProposal } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryServiceHome, observeMemoryBackend, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";

// MEM-12/21/34/35: one persistent formation path, exact originals, bounded targets and current-authority recovery.
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true };
const caller = (operation_id: string): MemoryCaller => ({ ...person, person: false, consumer: "assistant", current_scene: "assistant", source_use: "learning", operation_id });
const proposal = (text: string, extra: Partial<MemoryProposal> = {}): MemoryProposal => ({ text, scope: "project", kind: "convention", basis: "explicit", quote: text, ...extra });
async function fixture(t: Parameters<typeof memoryServiceHome>[0]) {
  const originals = originalMemorySources(["project-a"]), extraction = scriptedMemoryExtraction();
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, generate: extraction.generate });
  const memory = await env.open();
  memory.savePrefs(person, "project", "assisted");
  return { ...env, memory, originals, extraction };
}

test("MEM-31 MEM-FORM explicit opt-out or blank turn reads no source and calls no extractor; non-keyword turn reaches extractor", async t => {
  const originals = originalMemorySources(["project-a"]);
  const resolve = t.mock.method(originals.port, "resolve");
  let calls = 0;
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port,
    extractor: { async extract() { calls += 1; return { drafts: [] }; } } });
  const memory = await env.open();
  const source = originals.add("input", "帮我读一下资料");
  const optedOut = await memory.learnFromWork(caller("skip-opt-out"), { said: ["帮我读一下资料"], sources: [source], skipLearning: true });
  assert.equal(optedOut.formation.outcome, "skipped");
  assert.equal(optedOut.formation.extraction.calls, 0);
  const blank = await memory.learnFromWork(caller("skip-blank"), { said: ["   "], sources: [source] });
  assert.equal(blank.formation.outcome, "skipped");
  assert.equal(blank.formation.extraction.calls, 0);
  assert.equal(resolve.mock.callCount(), 0);
  assert.equal(calls, 0);
  // P1-21 / sweep-07: a non-keyword turn is no longer gated by brittle regexes — the extractor decides.
  const reached = await memory.learnFromWork(caller("no-keyword-reaches-extractor"), { said: ["帮我读一下资料"], sources: [source] });
  assert.equal(reached.formation.outcome, "completed");
  assert.equal(reached.formation.extraction.calls, 1);
  assert.equal(calls, 1);
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  assert.deepEqual((await memory.changes(person)), []);
});

test("MEM-FORM independent full originals form once then use v3 promotion and original-operation replay", { timeout: 30_000 }, async t => {
  const env = await fixture(t), text = "以后发布说明先写风险";
  env.extraction.set([proposal(text)]);
  const firstSource = env.originals.add("first-original", text);
  const first = await env.memory.learnFromWork(caller("first-form"), { said: [text], sources: [firstSource] });
  assert.equal(first.formation.extraction.calls, 1);
  assert.equal(first.learned[0]?.outcome, "candidate");
  const repeated = await env.memory.learnFromWork(caller("same-original-new-job"), { said: [text], sources: [firstSource] });
  assert.deepEqual(repeated.formation.items, [], "the production extractor filters an already represented original before SDK writes");
  const secondSource = env.originals.add("second-original", text);
  const second = await env.memory.learnFromWork(caller("second-form"), { said: [text], sources: [secondSource] });
  assert.equal(second.recording_error, undefined);
  assert.equal(second.learned[0]?.outcome, "written");
  const memoryId = second.learned[0]!.memory_id!;
  // One table: the promoted suggestion becomes the memory itself, one version on.
  assert.deepEqual((await env.raw(person).list("project", "project-a")).map(row => [row.memory_id, row.version]), [[memoryId, 2]]);
  const pending = await env.memory.candidates(person, { scope: "project" });
  assert.equal(pending.length, 1, "the original single-source candidate remains a real manageable pending candidate");
  assert.equal(pending[0]!.candidate_id, first.learned[0]!.candidate_id);
  await env.close(); const restarted = await env.open();
  const replay = await restarted.learnFromWork(caller("second-form"), { said: [text], sources: [secondSource] });
  assert.equal(replay.recording_error, undefined);
  assert.equal(replay.formation.items[0]?.outcome, "replayed");
  assert.deepEqual((await env.raw(person).list("project", "project-a")).map(row => [row.memory_id, row.version]), [[memoryId, 2]]);
  assert.equal((await restarted.changes(person)).filter(change => change.kind === "auto_kept").length, 1);
  const accepted = await restarted.accept({ ...person, operation_id: "accept-covered-original" }, pending[0]!.candidate_id, { expected_version: pending[0]!.version });
  assert.equal(accepted.memory!.memory_id, memoryId);
  assert.equal((await env.raw(person).list("project", "project-a")).length, 1, "accepting the covered original never adds a second formal memory");
});

// Anthropic-style protocols report uncached input with cache reads and writes apart; OpenAI-compatible ones report the whole prompt
// as input with cache reads inside it. Either way the SDK gets the whole prompt once, with the cache reads inside it.
const reported = (tokens: number) => ({ source: "reported" as const, tokens });
const unknownTokens = { source: "unknown" as const, tokens: undefined };
const unknownCost = { source: "unknown" as const, amount: undefined, currency: undefined };
for (const shape of [
  // The shape MiniMax returned in the BL-1073 run: 169 uncached input tokens, 640 read from cache, and "applies_when": { "task": "" }.
  { name: "Anthropic-style", includes: false, input: 169, cacheWrite: unknownTokens, expected: 809 },
  { name: "Anthropic-style with a cache write", includes: false, input: 169, cacheWrite: reported(20), expected: 829 },
  { name: "OpenAI-compatible", includes: true, input: 809, cacheWrite: unknownTokens, expected: 809 },
] as const) test(`MEM-FORM BL-1073 a cache-hit reply (${shape.name}) and a blank condition still form a candidate, with each cached token counted once inside input`, { timeout: 30_000 }, async t => {
  const env = await fixture(t), text = "以后 Prism 恢复依赖统一用 uv sync --locked";
  env.extraction.reply({ blankTask: true, promptIncludesCache: shape.includes, usage: [{ input: reported(shape.input), output: reported(75), cacheRead: reported(640),
    cacheWrite: shape.cacheWrite, cost: unknownCost }] });
  env.extraction.set([proposal(text)]);
  const result = await env.memory.learnFromWork(caller("cache-hit-blank-task"), { said: [text], sources: [env.originals.add("cache-hit", text)] });
  assert.equal(result.formation.outcome, "completed");
  assert.equal(result.recording_error, undefined);
  assert.equal(result.learned[0]?.outcome, "candidate");
  assert.deepEqual(result.formation.extraction.usage, { input_tokens: shape.expected, output_tokens: 75, cached_input_tokens: 640 });
  const pending = await env.memory.candidates(person, { scope: "project" });
  assert.deepEqual(pending.map(candidate => candidate.applies ?? {}), [{}], "a blank condition is no condition, not an empty one");
});

test("MEM-FORM BL-1073 without the Host's rule for its protocol, a formation reports no input rather than a guess", { timeout: 30_000 }, async t => {
  const env = await fixture(t), text = "以后 Prism 恢复依赖统一用 uv sync --locked";
  env.extraction.reply({ usage: [{ input: reported(169), output: reported(75), cacheRead: reported(640), cacheWrite: unknownTokens, cost: unknownCost }] });
  env.extraction.set([proposal(text)]);
  const result = await env.memory.learnFromWork(caller("no-protocol-rule"), { said: [text], sources: [env.originals.add("no-rule", text)] });
  assert.equal(result.formation.outcome, "completed");
  assert.deepEqual(result.formation.extraction.usage, { output_tokens: 75 });
});

test("MEM-31 MEM-FORM extraction excludes expired, disabled (whatever the reason) and other-scene formal context without blocking new candidates", async t => {
  let now = new Date("2026-10-23T10:00:00Z");
  const originals = originalMemorySources(["project-a"]), extraction = scriptedMemoryExtraction();
  const contexts: Array<{ ids: string[]; targets: string[] }> = [];
  const env = await memoryServiceHome(t, { projects: ["project-a"], now: () => now, sources: originals.port, generate: extraction.generate });
  const memory = await env.open();
  const seed = async (text: string, expires_at?: string) => (await memory.write(person, { scope: "project", text, kind: "fact", ...(expires_at ? { expires_at } : {}) })).memory!;
  const expired = await seed("旧短期发布事实", "2026-10-23T11:00:00Z"), disabled = await seed("停用的发布事实"), basisGone = await seed("依据不在的发布事实");
  await env.raw(person).disable({ scope: "project", owner: "project-a", memory_id: disabled.memory_id, expected_version: disabled.version, operation_id: "disable-context", reason: "person" });
  await env.raw(person).disable({ scope: "project", owner: "project-a", memory_id: basisGone.memory_id, expected_version: basisGone.version, operation_id: "basis-gone-context", reason: "basis-gone" });
  const other = await memory.write({ ...person, current_scene: "coding" }, { scope: "project", text: "仅编程场景可读事实", kind: "fact" });
  const active = await seed("仍然生效的发布事实"); now = new Date("2026-10-23T12:00:00Z");
  const before = await env.raw(person).list("project", "project-a");
  const backend = observeMemoryBackend(env.raw(person), bound => ({ ...bound, candidates: { ...bound.candidates, async form(input) {
    contexts.push({ ids: input.context?.existing.map(row => row.memory_id) ?? [], targets: input.slots?.flatMap(slot => slot.replacement ? [slot.replacement.memory_id] : []) ?? [] });
    return bound.candidates.form(input);
  } } }));
  const service = new MemoryService({ backend, ledger: env.ledger() }), text = "以后发布前先列风险";
  extraction.set([proposal(text, { basis: "inferred" })]);
  const result = await service.learnFromWork(caller("exclude-inactive"), { said: [text], sources: [originals.add("active-source", text)] });
  assert.equal(result.formation.outcome, "completed"); assert.equal(result.learned.length, 1);
  assert.deepEqual(contexts[0]!.ids, [active.memory_id]);
  assert.deepEqual(new Set(contexts[0]!.targets), new Set([active.memory_id]));
  for (const id of [expired.memory_id, disabled.memory_id, basisGone.memory_id, other.memory!.memory_id]) assert.ok(!contexts[0]!.ids.includes(id));
  assert.deepEqual(await env.raw(person).list("project", "project-a"), before, "forming a candidate does not clear old states or extend their deadlines");
  memory.savePrefs(person, "personal", { task_recall: false }); memory.savePrefs(person, "project", { task_recall: false });
  const next = "以后发布后再归档", source = originals.add("recall-off-source", next); extraction.set([proposal(next, { basis: "inferred" })]);
  const noRecall = await service.learnFromWork(caller("form-without-task-recall"), { said: [next], sources: [source] });
  assert.equal(noRecall.formation.outcome, "completed"); assert.equal(noRecall.learned.length, 1);
  assert.deepEqual(contexts[1], { ids: [], targets: [] });
});

test("MEM-FORM model inferred stays pending with two originals; a person can accept its actual version", async t => {
  const env = await fixture(t), text = "以后发布前先整理风险";
  env.extraction.set([proposal(text, { basis: "inferred" })]);
  const result = await env.memory.learnFromWork(caller("inferred"), { said: [text], sources: [env.originals.add("a", text), env.originals.add("b", text)] });
  assert.equal(result.learned[0]?.outcome, "candidate");
  assert.equal((await env.raw(person).list("project", "project-a")).length, 0);
  const [held] = await env.memory.candidates(person, { scope: "project" });
  assert.equal(held!.basis, "inferred");
  const accepted = await env.memory.accept(person, held!.candidate_id, { expected_version: held!.version });
  assert.equal(accepted.memory!.text, text);
  assert.equal(accepted.memory!.approved_by?.by, "person");
});

for (const changed of ["task-permission", "formal-version", "pending-version"] as const) {
  test(`MEM-FORM ${changed} changed after snapshot prevents actual model dispatch`, { timeout: 15_000 }, async t => {
    const originals = originalMemorySources(["project-a"]), extraction = scriptedMemoryExtraction(), text = "以后发布先核对当前负责人";
    const generate = t.mock.fn(extraction.generate);
    const env = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, generate });
    const service = await env.open();
    const formal = (await service.write(person, { scope: "project", text: "当前发布负责人是甲", kind: "fact" })).memory!;
    const pending = await service.propose(person, { scope: "project", text: "待确认的发布负责人", kind: "convention", basis: "inferred", why: "等待确认", from: "extraction" });
    // Keep the actual production extractor; the barrier is in the real SourcePort after the Service snapshot.
    const resolve = originals.port.resolve.bind(originals.port);
    let enter!: () => void, release!: () => void, waiting = true;
    const entered = new Promise<void>(done => { enter = done; }), held = new Promise<void>(done => { release = done; });
    t.mock.method(originals.port, "resolve", async (bound: Parameters<typeof resolve>[0], request: Parameters<typeof resolve>[1]) => {
      if (waiting) { waiting = false; enter(); await held; }
      return resolve(bound, request);
    });
    extraction.set([proposal(text, { basis: "inferred" })]);
    const running = service.learnFromWork(caller(`stale-${changed}`), { said: [text], sources: [originals.add(`source-${changed}`, text)] });
    await Promise.race([entered, running.then(() => { throw new Error("Formation ended before source barrier"); })]);
    try {
      if (changed === "task-permission") service.savePrefs(person, "project", { task_recall: false });
      else if (changed === "formal-version") await service.change(person, { memory_id: formal.memory_id, expected_version: formal.version, action: "update", text: "本人改为由乙负责发布" });
      else await env.raw(person).candidates.close({ scope: "project", owner: "project-a", candidate_id: pending.candidate_id!, expected_version: 1, operation_id: "discard-context" });
    } finally { release(); }
    const result = await running;
    assert.equal(result.formation.outcome, "failed");
    assert.equal(generate.mock.callCount(), 0, "the Service's fixed context must still be valid before actual model dispatch");
    assert.deepEqual(result.learned, []);
    // One table: closing the waiting suggestion takes it off the waiting list; the ledger note stays as it was.
    assert.equal((await env.raw(person).candidates.list("project", "project-a")).length, changed === "pending-version" ? 0 : 1);
    assert.equal(env.ledger().candidates(person.actor_id).length, 1);
  });
}

test("MEM-FORM cross-kind correction and dynamic task retain one frozen canonical target", async t => {
  const env = await fixture(t), original = await env.memory.write(person, { scope: "project", text: "发布说明是纯文字", kind: "fact" });
  const target = original.memory!, text = "以后发布说明改成表格";
  env.extraction.set([proposal(text, { kind: "convention", supersedes: target.memory_id, applies_when: "发布说明" })]);
  const formed = await env.memory.learnFromWork(caller("correction"), { said: [text], sources: [env.originals.add("correction-source", text)] });
  assert.equal(formed.recording_error, undefined);
  const [held] = await env.memory.candidates(person, { scope: "project" });
  assert.equal(held!.supersedes, target.memory_id);
  assert.deepEqual(held!.applies, { task: "发布说明" });
  const accepted = await env.memory.accept(person, held!.candidate_id, { expected_version: held!.version });
  assert.equal(accepted.memory!.memory_id, target.memory_id);
  assert.equal(accepted.memory!.version, target.version + 1);
  assert.equal(accepted.memory!.kind, "convention");
  assert.equal((await env.raw(person).list("project", "project-a")).length, 1);
});

test("MEM-FORM later edit and deletion never rebase a replacement or turn its accept into a creation", async t => {
  const env = await fixture(t);
  for (const mode of ["edit", "delete"] as const) {
    const original = await env.memory.write(person, { scope: "project", text: `原发布约定-${mode}`, kind: "fact" });
    const target = original.memory!, text = `以后发布约定改为先写${mode}`;
    env.extraction.set([{ ...proposal(text, { supersedes: target.memory_id }), replaces_text: target.text }]);
    const formed = await env.memory.learnFromWork(caller(`fixed-${mode}`), { said: [text], sources: [env.originals.add(mode, text)] });
    const id = formed.learned[0]!.candidate_id!;
    if (mode === "edit") await env.memory.change(person, { memory_id: target.memory_id, expected_version: target.version, action: "update", text: "本人后来的不同要求" });
    else await env.raw(person).remove({ scope: "project", owner: "project-a", memory_id: target.memory_id, expected_version: target.version, operation_id: "external-removal" });
    const before = await env.raw(person).list("project", "project-a");
    await assert.rejects(env.memory.accept({ ...person, operation_id: `accept-${mode}` }, id, { expected_version: 1 }));
    assert.deepEqual(await env.raw(person).list("project", "project-a"), before);
  }
});

test("MEM-FORM App registration failure retains SDK receipt and reopens the same candidate after restart", async t => {
  const env = await fixture(t), text = "以后邮件按日期排序";
  env.extraction.set([proposal(text, { basis: "inferred" })]);
  const source = env.originals.add("registration-source", text);
  const save = env.ledger().saveCandidate.bind(env.ledger());
  let fails = true;
  t.mock.method(env.ledger(), "saveCandidate", (note: Parameters<typeof save>[0]) => { if (fails) { fails = false; throw new Error("ledger unavailable"); } save(note); });
  const result = await env.memory.learnFromWork(caller("registration-op"), { said: [text], sources: [source] });
  assert.equal(result.formation.outcome, "completed");
  assert.equal(result.formation.items.length, 1);
  assert.equal(result.recording_error?.code, "memory.conflict");
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  const [actual] = await env.raw(person).candidates.list("project", "project-a"); assert.ok(actual);
  await env.close(); const restarted = await env.open();
  const recovered = await restarted.learnFromWork(caller("registration-op"), { said: [text], sources: [source] });
  assert.equal(recovered.formation.items[0]?.outcome, "replayed");
  assert.equal(recovered.recording_error, undefined);
  assert.deepEqual(env.ledger().candidates(person.actor_id).map(note => [note.candidate_id, note.version]), [[actual.candidate_id, 1]]);
  assert.equal((await env.raw(person).candidates.list("project", "project-a")).length, 1);
});

test("MEM-FORM cancellation after SDK commit leaves no new App body projection and preserves formation facts", async t => {
  const env = await fixture(t), controller = new AbortController(), text = "以后发布前整理清单";
  env.extraction.set([proposal(text)]);
  const backend = observeMemoryBackend(env.raw(person), bound => ({ ...bound, candidates: { ...bound.candidates,
    async form(input) { const result = await bound.candidates.form(input); controller.abort(); return result; } } }));
  const memory = new MemoryService({ backend, ledger: env.ledger() });
  const result = await memory.learnFromWork({ ...caller("cancel-after-form"), signal: controller.signal }, { said: [text], sources: [env.originals.add("cancel-source", text)] });
  assert.equal(result.formation.outcome, "completed");
  assert.equal(result.formation.items.length, 1);
  assert.ok(result.recording_error);
  assert.deepEqual(env.ledger().candidates(person.actor_id), []);
  assert.deepEqual((await memory.changes(person)), []);
  assert.equal((await env.raw(person).candidates.list("project", "project-a")).length, 1);
});

test("MEM-FORM a later source failure preserves partial candidates and usage for the original operation", async t => {
  const originals = originalMemorySources(["project-a"]);
  const a = originals.add("partial-a", "以后先写风险"), b = originals.add("partial-b", "以后再写建议");
  let extracted = false, refuseSecond = true;
  const resolve = originals.port.resolve.bind(originals.port);
  t.mock.method(originals.port, "resolve", async (caller: Parameters<typeof resolve>[0], request: Parameters<typeof resolve>[1]) => {
    if (extracted && refuseSecond && request.refs.length === 1 && request.refs[0]!.event_id === b.event_id) throw new Error("source owner unavailable");
    return resolve(caller, request);
  });
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, extractor: { async extract(_caller, input) {
    extracted = true;
    const slots = input.slots.filter(slot => slot.scope === "project" && slot.meta.kind === "convention" && !slot.replacement).slice(0, 2);
    return { drafts: slots.map((slot, index) => { const source = index === 0 ? a : b; return { slot_id: slot.id, text: source.text, suggested_basis: "inferred" as const,
      evidence: [{ source, quote: source.text }] }; }), usage: { input_tokens: 24, output_tokens: 8 } };
  } } });
  const memory = await env.open();
  const result = await memory.learnFromWork(caller("partial-form"), { said: [a.text, b.text], sources: [a, b] });
  assert.equal(result.formation.outcome, "partial");
  assert.deepEqual(result.formation.items.map(item => item.outcome), ["created", "unknown"]);
  assert.deepEqual(result.formation.extraction, { calls: 1, usage: { input_tokens: 24, output_tokens: 8 } });
  assert.equal(result.learned.length, 1); assert.equal(env.ledger().candidates(person.actor_id).length, 1);
  assert.deepEqual(await env.raw(person).list("project", "project-a"), []);
  const firstId = result.formation.items[0]!.candidate!.candidate_id;
  await env.close(); const reopened = await env.open(); refuseSecond = false; extracted = false;
  const retry = await reopened.learnFromWork(caller("partial-form"), { said: [a.text, b.text], sources: [a, b] });
  assert.equal(retry.formation.outcome, "completed");
  assert.deepEqual(retry.formation.items.map(item => item.outcome), ["replayed", "created"]);
  assert.equal(retry.formation.items[0]!.candidate!.candidate_id, firstId);
  assert.equal(env.ledger().candidates(person.actor_id).length, 2);
  assert.equal((await env.raw(person).candidates.list("project", "project-a")).length, 2);
});

test("MEM-31 MEM-FORM pending review context cannot expose another scene, private namespace or expired candidate", async t => {
  let now = new Date("2026-10-01T00:00:00Z");
  const originals = originalMemorySources(["project-a"]), extraction = scriptedMemoryExtraction();
  const env = await memoryServiceHome(t, { projects: ["project-a"], now: () => now, sources: originals.port, generate: extraction.generate });
  const memory = await env.open();
  const input = (text: string) => ({ scope: "project" as const, text, kind: "convention" as const, basis: "inferred" as const, why: "等待本人审阅", from: "extraction" as const });
  await memory.propose(person, input("旧等待约定"));
  now = new Date("2026-10-23T00:00:00Z");
  await memory.propose({ ...person, current_scene: "coding" }, input("编程专属约定"));
  await memory.propose(person, input("私有插件约定"), { classificationMeta: { classification: { scenes: ["common"], lifecycle: "long-term" }, namespace: "private-plugin" } });
  const visible = await memory.propose(person, input("公开待审约定"));
  const before = await env.raw(person).candidates.list("project", "project-a");
  let seen: string[] = [];
  const backend = observeMemoryBackend(env.raw(person), bound => ({ ...bound, candidates: { ...bound.candidates, async form(input) {
    seen = input.context?.pending.map(row => row.candidate_id) ?? []; return bound.candidates.form(input);
  } } }));
  const service = new MemoryService({ backend, ledger: env.ledger() }), text = "以后发布前核对负责人";
  extraction.set([proposal(text, { basis: "inferred" })]);
  const result = await service.learnFromWork(caller("pending-context"), { said: [text], sources: [originals.add("pending-context-source", text)] });
  assert.equal(result.formation.outcome, "completed");
  assert.deepEqual(seen, [visible.candidate_id]);
  const after = await env.raw(person).candidates.list("project", "project-a");
  assert.deepEqual(after.filter(row => before.some(old => old.candidate_id === row.candidate_id)), before);
});

test("MEM-FORM all 144 fixed destinations fit a real invocation and same-kind drafts remain independent", { timeout: 30_000 }, async t => {
  const originals = originalMemorySources(["project-a"]); let slots = 0, serialized = 0, offeredKinds: string[] = [], runs = 0;
  const env = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, extractor: { async extract(_caller, input) {
    slots = input.slots.length; serialized = JSON.stringify(input.slots).length;
    offeredKinds = [...new Set(input.slots.map(slot => slot.meta.kind!))].sort();
    const choices = input.slots.filter(slot => slot.scope === "project" && slot.meta.kind === "convention" && !slot.replacement).slice(0, 2);
    // Each run drafts its own texts: a draft the same as a suggestion still waiting is not registered twice.
    runs += 1;
    return { drafts: choices.map((slot, index) => ({ slot_id: slot.id, text: `以后发布先完成第${runs}轮步骤${index}`, suggested_basis: "inferred" as const,
      evidence: [{ source: input.sources[0]!, quote: "以后" }] })) };
  } } });
  await env.open();
  const plugin = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const coding: MemoryCaller = { ...caller("max-slots"), consumer: "agent", plugin_id: plugin, current_scene: "coding" };
  const meta = { kind: "convention", source: "manual" as const, approved_by: { by: "person" as const },
    classification: { scenes: ["coding"], lifecycle: "long-term" }, namespace: plugin,
    applies_when: { plugins: [plugin, ...Array.from({ length: 19 }, (_, i) => `${i}-${"p".repeat(180)}`)], task: "t".repeat(200) } };
  for (let i = 0; i < 30; i += 1) await env.raw(person).write({ scope: "project", owner: "project-a", operation_id: `large-meta-${i}`,
    text: `项目记录${i}使用独立规则${i * 17}`, origin: "本人已有的编程约定", meta });
  assert.equal((await env.raw({ ...coding, purpose: "task" }).list("project", "project-a")).length, 30,
    "large metadata must actually be readable under the current production task policy");
  let requestChars = 0, requestNodes = 0;
  const backend = observeMemoryBackend(env.raw(person), bound => ({ ...bound, candidates: { ...bound.candidates, async form(input) {
    requestChars = JSON.stringify(input).length;
    const count = (value: unknown): number => 1 + (value && typeof value === "object" ? Object.values(value).reduce<number>((sum, next) => sum + count(next), 0) : 0);
    requestNodes = count(input);
    t.diagnostic(JSON.stringify({ boundary: "MemoryBackend form input before scope/name translation", requestChars, requestNodes,
      slots: input.slots?.length, slotsChars: JSON.stringify(input.slots).length, slotsNodes: count(input.slots) }));
    return bound.candidates.form(input);
  } } }));
  const memory = new MemoryService({ backend, ledger: env.ledger() });
  const text = "以后发布按步骤完成";
  const defaults = await memory.learnFromWork({ ...coding, operation_id: "default-plugin-kinds" }, {
    said: [text], sources: [originals.add("default-plugin-source", text)] });
  assert.equal(defaults.formation.outcome, "completed");
  assert.equal(defaults.learned.length, 2);
  assert.equal(slots, 72, "default Coding offers only its two authorized kinds across the same scopes and targets");
  assert.deepEqual(offeredKinds, ["convention", "preference"]);
  for (const scope of ["personal", "project"] as const) memory.savePrefs(person, scope, {
    plugins: { [plugin]: { allowed: true, kinds: ["preference", "convention", "fact", "experience"] } } });
  const result = await memory.learnFromWork(coding, { said: [text], sources: [originals.add("max-slots-source", text)] });
  t.diagnostic(JSON.stringify({ boundary: "MemoryBackend form input including App context", requestChars, requestNodes, extractorSlotChars: serialized }));
  assert.equal(result.formation.outcome, "completed", JSON.stringify({ formation: result.formation, requestChars, requestNodes, serialized }));
  assert.equal(slots, 144);
  assert.equal(result.learned.length, 2);
  assert.equal(new Set(result.learned.map(item => item.candidate_id)).size, 2);
  assert.equal(result.learned.every(item => item.outcome === "candidate"), true);
});
