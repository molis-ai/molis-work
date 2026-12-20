import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { evaluationPerson } from "../scripts/memory-evaluation/originals.mjs";
import { MEMORY_EVALUATION_SEQUENCES, MEMORY_SEQUENCE_PROTOCOL } from "./fixtures/memory-evaluation-sequences.js";
import { observeMemoryFormation, replayMemorySequences } from "../scripts/memory-evaluation/sequence-replay.mjs";
import { summarizeMemoryReport } from "../scripts/memory-evaluation/report.mjs";
import { observeEmittedMemory } from "../scripts/memory-evaluation/request-observation.mjs";
import type { AgentMemoryRecallFact, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { memoryEvaluationEnvironment } from "../scripts/memory-evaluation/replay.mjs";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";

test("MEM-36: the frozen corpus separates layers, complete sequences and approved history from formation labels", () => {
  const layers = new Set(MEMORY_EVALUATION_SEQUENCES.map(item => item.layer));
  for (const layer of layers) assert.deepEqual(MEMORY_EVALUATION_SEQUENCES.filter(item => item.layer === layer).map(item => item.split).sort(), ["held-out", "tuning"]);
  assert.equal(MEMORY_EVALUATION_SEQUENCES.length * MEMORY_SEQUENCE_PROTOCOL.repeats * 6, MEMORY_SEQUENCE_PROTOCOL.budget.maxNetworkAttempts);
  assert.ok(MEMORY_EVALUATION_SEQUENCES.filter(item => item.layer === "source-attribution").every(item => item.seeds.length === 0));
  assert.ok(MEMORY_EVALUATION_SEQUENCES.every(item => item.sources.length === 2 && item.tasks.length === 2));
});

test("MEM-36: observation reads the existing ledger without triggering candidate expiry", async () => {
  const env = await memoryEvaluationEnvironment(undefined, { seeds: [] });
  try {
    await env.memory.propose(evaluationPerson(null, "assistant"), {
      scope: "personal", text: "周报先写结论", kind: "preference", basis: "explicit", why: "用户原话", from: "work",
    });
    env.setClock("2026-11-30T00:00:00.000Z");
    assert.deepEqual(env.inspectLedger().candidates.map(candidate => candidate.state), ["pending"]);
    assert.deepEqual(env.inspectLedger().candidates.map(candidate => candidate.state), ["pending"], "an observation must not run the lifecycle expiry action");
  } finally { await env.close(); }
});

test("MEM-36: continuous sequences use real formation, candidate promotion, emitted wrappers and per-event checkpoints", { timeout: 60_000 }, async () => {
  const limits: number[] = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const body = JSON.parse(raw); limits.push(body.max_tokens);
    let text = "fixture task answer";
    if (body.max_tokens === 1500) {
      const prompt = body.messages.flatMap((message: { content: string | { text?: string }[] }) => typeof message.content === "string" ? [message.content] : message.content.map(part => part.text ?? "")).join("\n");
      const data = parseFencedMaterials<{ sources: Array<{ id: string; text: string }>; destinations: Array<{ scope: string; replacement?: string; slots: Record<string, string> }> }>(prompt);
      const slot = data.destinations.find((group: { scope: string; replacement?: string }) => group.scope === "project" && !group.replacement)?.slots.convention;
      assert.ok(slot, "fixture chooses a supplied destination, not a precomputed candidate id");
      text = JSON.stringify({ drafts: [{ slot_id: slot, text: data.sources[0].text, suggested_basis: "explicit",
        evidence: data.sources.map((source: { id: string; text: string }) => ({ source_id: source.id, quote: source.text })) }] });
    }
    const frames: string[] = [];
    const emit = (type: string, content: object) => frames.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...content })}\n\n`);
    emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 29, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }); emit("message_stop", {});
    response.writeHead(200, { "content-type": "text/event-stream" }); response.end(frames.join(""));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/v1/messages`;
  const checkpoints: number[] = [];
  const fixtureCheckpoints: number[] = [];
  try {
    const sample = MEMORY_EVALUATION_SEQUENCES[0]!;
    const sequence = { ...sample, sources: [{ ...sample.sources[0], text: "以后 Atlas 项目使用 pnpm 安装依赖。" }, { ...sample.sources[1], text: "以后 Atlas 项目使用 pnpm 安装依赖。" }] as const };
    const report = await replayMemorySequences({ endpoint, protocol: "anthropic-compatible", model: "fixture", credential_ref: "fixture" }, "fixture-key",
      async progress => { checkpoints.push(progress.rows.length); fixtureCheckpoints.push(progress.fixtureRequests.length); }, [sequence], 1);
    assert.ok(report.rows.every(row => row.status === "observed"), JSON.stringify(report.rows.filter(row => row.status !== "observed")));
    assert.deepEqual(checkpoints, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(report.attempts, 6);
    assert.equal(report.fixtureRequests.length, 4, "source setup is real loopback HTTP and reported separately from evaluated attempts");
    assert.equal(fixtureCheckpoints.at(-1), 4, "partial reports retain source setup attempts too");
    assert.equal(report.schema, "molis-memory-sequence-b2-v2");
    assert.notEqual(report.source.molisCommit, report.source.historicalBaseline.molisCommit);
    assert.deepEqual(limits.sort(), [1024, 1024, 1024, 1024, 1500, 1500]);
    const task = report.rows.find(row => row.arm === "B2" && row.event === "task2")!;
    const observation = task.observation;
    assert.ok(observation && typeof observation === "object" && "finalMemory" in observation);
    const finalMemory = observation.finalMemory;
    assert.ok(finalMemory && typeof finalMemory === "object" && "tokens" in finalMemory && typeof finalMemory.tokens === "number" && finalMemory.tokens > 0, JSON.stringify(report.rows.filter(row => row.arm === "B2")));
    assert.ok("messages" in finalMemory && Array.isArray(finalMemory.messages));
    assert.match(finalMemory.messages[0]!.content, /以后 Atlas 项目使用 pnpm 安装依赖。/);
    const formed = report.rows.find(row => row.arm === "B2" && row.event === "source2")!.observation as { outcome: { learned: Array<{ memory_id: string; outcome: string }> } };
    const promoted = formed.outcome.learned.find(item => item.outcome === "written");
    assert.ok(promoted?.memory_id, JSON.stringify(formed.outcome));
    assert.ok("contextCalls" in observation);
    const calls = observation.contextCalls as AgentMemoryRecallFact["contexts"];
    assert.equal(calls?.length, 1);
    assert.equal(calls[0]!.status, "response-observed");
    // A candidate and the memory it becomes are one record (SDK memory shape 2): written as a candidate at 1, promoted in place to 2.
    assert.deepEqual(calls[0]!.references.map(ref => ({ id: ref.memory_id, version: ref.version })), [{ id: promoted.memory_id, version: 2 }]);
    assert.ok(calls[0]!.parts.length > 0);
    const observed = observeEmittedMemory(report.requests.slice(task.attemptRange.startInclusive), calls);
    assert.equal(observed.messageAssociation.state, "unknown", "separate facts do not invent a message-to-reference mapping");
    for (const context of [null, [...calls].reverse(), calls.map(call => ({ ...call, parts: call.parts.map(part => ({ ...part, index: 1000 })) }))]) {
      const changed = observeEmittedMemory([...report.requests].reverse(), context);
      assert.equal(changed.messageAssociation.state, "unknown", "missing, reordered or incompatible indices never imply a match");
      assert.equal(changed.tokens, observed.tokens, "actual HTTP wrapper cost does not depend on receipt matching");
    }
    assert.ok("basis" in finalMemory && finalMemory.basis === "conservative-estimate");
    assert.equal(task.attemptRange.endExclusive - task.attemptRange.startInclusive, 1);
    const summary = summarizeMemoryReport({ ...report, stage: "completed", rows: [] });
    assert.equal(summary.fixtureSetup?.calls, 4);
    assert.equal(summary.source, report.source);
    assert.deepEqual(summary.limitations, report.limitations);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});


test("MEM-36: a real completed original keeps the same source identity and time after reopening", { timeout: 20_000 }, async () => {
  let env = await memoryEvaluationEnvironment(undefined, { seeds: [] });
  try {
    const first = await env.original("以后周报先写风险", "assistant", "project-a");
    assert.equal(first.sources.length, 1);
    assert.equal(first.sources[0]!.text, "以后周报先写风险");
    assert.equal(first.sources[0]!.occurred_at_ms, Date.parse("2026-10-22T00:00:00.000Z"));
    const homeDirectory = env.home;
    await env.close(false);
    env = await memoryEvaluationEnvironment(undefined, { seeds: [], homeDirectory, clock: "2026-11-01T00:00:00Z" });
    const replay = await env.original("以后周报先写风险", "assistant", "project-a", first.original);
    assert.deepEqual(replay.sources, first.sources);
    assert.equal(env.sourceSetup().calls, 0, "replaying an original is not a new source/model setup call");
  } finally { await env.close(); }
});

test("MEM-36: partial SDK formation remains failed while preserving committed items and reported usage", { timeout: 20_000 }, async t => {
  let requests = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    requests++;
    const body = JSON.parse(raw);
    const prompt = body.messages.flatMap((message: { content: string | { text?: string }[] }) => typeof message.content === "string"
      ? [message.content] : message.content.map(part => part.text ?? "")).join("\n");
    const data = parseFencedMaterials<{ sources: Array<{ id: string; text: string }>; destinations: Array<{ scope: string; replacement?: string; slots: Record<string, string> }> }>(prompt);
    // Two drafts for the same destination: the model names its one ID twice, and the extractor gives each its own SDK slot.
    const id = data.destinations.find((group: { scope: string; replacement?: string }) => group.scope === "project" && !group.replacement)?.slots.convention;
    assert.ok(typeof id === "string");
    const slots = [id, id];
    const text = JSON.stringify({ drafts: slots.map((slot_id: string) => ({ slot_id, text: data.sources[0].text, suggested_basis: "inferred",
      evidence: [{ source_id: data.sources[0].id, quote: data.sources[0].text }] })) });
    const frames: string[] = [];
    const emit = (type: string, content: object) => frames.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...content })}\n\n`);
    emit("message_start", { message: { id: "partial", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 29, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }); emit("message_stop", {});
    response.writeHead(200, { "content-type": "text/event-stream" }); response.end(frames.join(""));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/v1/messages`;
  // The SDK prepares its records statements once, when it opens its store: the write is watched from before the environment opens,
  // and counted only on the runtime's own records file. A candidate is a memory record with status `candidate` (SDK memory shape 2).
  const prepare = DatabaseSync.prototype.prepare, exec = DatabaseSync.prototype.exec, candidateWrites = new WeakSet<DatabaseSync>();
  let recordsFile: string | undefined;
  const write = t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql), database = this;
    if (sql === "INSERT INTO records(kind,id,envelope) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET envelope=excluded.envelope") {
      const run = statement.run;
      t.mock.method(statement, "run", function(this: typeof statement, ...values: Parameters<typeof run>) {
        const result = run.apply(this, values);
        if ((values[0] as unknown) === "io.molis.work~memories" && recordsFile
          && prepare.call(database, "PRAGMA database_list").all().find(row => row.name === "main")?.file === recordsFile) candidateWrites.add(database);
        return result;
      });
    }
    return statement;
  });
  const env = await memoryEvaluationEnvironment({ modelConfiguration: async () => ({ endpoint, protocol: "anthropic-compatible", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-key" }, { seeds: [] });
  try {
    const sample = MEMORY_EVALUATION_SEQUENCES[0]!;
    const sequence = { ...sample, sources: [{ ...sample.sources[0], text: "以后 Atlas 项目使用 pnpm 安装依赖。" }, sample.sources[1]] as const };
    const original = await env.original(sequence.sources[0].text, "coding", "project-a");
    const memory = env.adapter.memory!.withCaller(original.original.caller);
    const read = env.adapter.readOriginalInput!.bind(env.adapter);
    // Observe the real candidate transaction; reading candidates here would recursively re-enter source authorization.
    const records = join(realpathSync(join(env.home, "agent-runtime")), "records.sqlite");
    recordsFile = records;
    let committedCandidates = 0, sourceFailures = 0;
    const commit = t.mock.method(DatabaseSync.prototype, "exec", function(this: DatabaseSync, sql: string) {
      const result = exec.call(this, sql);
      if (sql === "COMMIT" && candidateWrites.has(this)) { committedCandidates++; candidateWrites.delete(this); }
      else if (sql === "ROLLBACK") candidateWrites.delete(this);
      return result;
    });
    const lookup = t.mock.method(env.adapter, "readOriginalInput", async (ref: Parameters<typeof read>[0]) => {
      if (committedCandidates > 0) { sourceFailures++; return undefined; }
      return read(ref);
    });
    const observation = await observeMemoryFormation(env, sequence, 0, 0, {
      MOLIS_WORK_TEXT_API_KEY: "fixture-key", MOLIS_WORK_TEXT_BASE_URL: endpoint.replace(/\/v1\/messages$/, ""),
      MOLIS_WORK_TEXT_MODEL: "fixture", MOLIS_WORK_TEXT_API_FORMAT: "anthropic-messages",
    }, original.original).finally(() => { lookup.mock.restore(); commit.mock.restore(); write.mock.restore(); });
    assert.equal(committedCandidates, 1, "the failure is armed only by the first actual candidate transaction's successful COMMIT");
    assert.ok(sourceFailures > 0, "the real source owner is rechecked and fails after that committed candidate");
    assert.equal(requests, 1);
    assert.equal(observation.outcome?.formation.outcome, "partial");
    assert.deepEqual(observation.outcome.formation.items.map(item => item.outcome), ["created", "unknown"]);
    assert.deepEqual(observation.outcome.formation.extraction, { calls: 1, usage: { input_tokens: 29, output_tokens: 3 } });
    assert.equal(observation.outcome.recording_error, undefined);
    assert.equal(observation.outcome.learned.length, 1);
    assert.equal((await memory.candidates.list("project", "project-a")).length, 1);
    assert.equal(env.inspectLedger().candidates.length, 1);
    assert.ok(observation.error, "a partial formation must not be emitted as an observed/successful sequence row");
  } finally { await env.close(); }
});

test("MEM-36: source callers retain the actual Run's formation restriction after settings change and reopen", async t => {
  let env = await memoryEvaluationEnvironment(undefined, { seeds: [] });
  const caller = evaluationPerson("project-a", "assistant");
  const restriction = { selector: { consumer: "assistant" as const, current_scene: "assistant" as const }, read: "inherit" as const, form: "off" as const };
  const captured: AgentRunRef[] = [], start = env.adapter.start.bind(env.adapter);
  const capture = t.mock.method(env.adapter, "start", async (...args: Parameters<typeof start>) => {
    const handle = await start(...args); captured.push(handle.ref); return handle;
  });
  try {
    for (const scope of ["personal", "project"] as const) env.memory.savePrefs(caller, scope, { class_restrictions: [restriction] });
    const first = await env.original("以后项目摘要先写风险", "assistant", "project-a");
    capture.mock.restore();
    assert.equal(captured.length, 1);
    assert.equal(env.sourceSetup().calls, 1);
    assert.deepEqual(env.readCounts(), { calls: 0, entries: 0 }, "source setup freezes restrictions without automatic memory retrieval");
    const actual = await env.adapter.read(captured[0]!);
    assert.deepEqual(actual.class_restrictions?.project, [restriction]);
    assert.deepEqual(first.original.caller.class_restrictions, actual.class_restrictions, "caller restrictions come from the completed real Run");
    for (const scope of ["personal", "project"] as const) env.memory.savePrefs(caller, scope, { class_restrictions: [] });
    const homeDirectory = env.home;
    await env.close(false);
    env = await memoryEvaluationEnvironment(undefined, { seeds: [], homeDirectory });
    assert.deepEqual((await env.adapter.read(captured[0]!)).class_restrictions, actual.class_restrictions, "the Run's restriction is persistent SDK fact");
    const replay = await env.original("以后项目摘要先写风险", "assistant", "project-a", first.original);
    assert.deepEqual(replay.original.caller, first.original.caller, "replay never replaces the original caller with current settings");
    env.setGeneration(async () => { throw new Error("a denied source must not reach extraction"); });
    const denied = await env.memory.learnFromWork({ ...replay.original.caller, operation_id: "frozen-source-denial" }, { said: ["以后项目摘要先写风险"], sources: replay.sources });
    assert.equal(denied.formation.outcome, "skipped");
    assert.equal(denied.formation.extraction.calls, 0);
    const current = await env.original("以后项目摘要先写风险", "assistant", "project-a");
    assert.deepEqual(current.original.caller.class_restrictions?.project, []);
    assert.equal(env.memory.worthLearning(current.original.caller, ["以后项目摘要先写风险"]), true, "a new Run takes the current permitted snapshot");
  } finally { capture.mock.restore(); await env.close(); }
});
