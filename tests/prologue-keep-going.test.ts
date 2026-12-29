import { compactionAnswer } from "./fixtures/compaction.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { AgentReviewQueue, createPrologueNodeAdapter, modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

/**
 * A long piece of work stays in one conversation (decision 118): what a full window gives up is kept by the runtime, a later round opens
 * from there, the person can ask for it at any time, and what was reduced can be read back: a round by its entry, a step by its call id.
 */
const owner = { project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" };
const WINDOW = 64_000, compaction = { prompt: "Keep verification results.", window_ratio: 9_000 / WINDOW };
/** Only in the middle of a file, where no excerpt reaches. */
const inside = (n: number) => `MIDDLE-${n}.`;
type Step = { name: string; input: object };

const toolUse = (id: string, { name, input }: Step): Response => new Response([
  { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], usage: { input_tokens: 30, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
  { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } }, { type: "message_stop" },
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

async function lab(t: TestContext, { asks = false }: { /** The person is asked about every command. */ asks?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "molis-keep-going-"));
  const filler = "row of the sample table. ".repeat(110);
  for (let n = 1; n <= 8; n++) await writeFile(join(root, `part-${n}.txt`), `part ${n}\n${filler}\n${inside(n)}\n${filler}\nend of part ${n}\n`);
  const main: string[] = [], sides: string[] = [], facts: ObservationFactInput[] = [];
  /** Set to hold the model's next summary, or its next answer to a round. */
  const held: { summary?: Promise<void>; answer?: Promise<void>; status?: number } = {};
  let steps: Step[] = [], ids = 0, onRequest: ((n: number) => void) | undefined;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    if (compactionAnswer(JSON.parse(init.body)) !== undefined) { sides.push(init.body); await held.summary; if (held.status) return new Response("{}", { status: held.status }); return cogniaModelResponse(`Snapshot number ${sides.length}.`); }
    main.push(init.body);
    onRequest?.(main.length);
    const step = steps.shift();
    await held.answer;
    return step ? toolUse(`call-${++ids}`, step) : cogniaModelResponse("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService(asks ? { cautious: ["test"] } : {}) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, reviewQueue: queue, boardPermission: sameProjectBoards,
    app: { appId: "io.molis.keep-going-test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    modelConfiguration: async chosen => ({ protocol: "anthropic-compatible", endpoint, model: chosen?.model_id ?? "first", credential_ref: "first", context_tokens: WINDOW, max_output_tokens: 2_000 }),
    resolveCredential: () => "test", observeRun: () => ({ record: fact => { facts.push(fact); } }) });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const session = await adapter.createSession({ ...owner, title: "Long work" });
  const begin = async (task: string, wanted: Step[], above_tokens = 9_000, live?: (n: number) => void, commands = false, more: { execution?: AgentStartExecution; actions?: { tools: ActionView[]; client: AgentActionClient }; session?: typeof session } = {}) => {
    steps = [...wanted]; onRequest = live;
    return adapter.start({ ...owner, session: more.session ?? session, directory: { canonical_path: root, realpath_verified: true }, role_id: "reader", task,
      model_selection: { provider_id: "p", model_id: "first" },
      ...(more.actions && { action_tools: more.actions.tools.map(({ capability_id, provider }) => ({ capability_id, provider_id: provider.provider_id })) }),
      role: { role_id: "reader", ...(commands ? { execution: "operate", host_tools: ["read-file", "run-command", "edit-file"] } : { execution: "read-only", host_tools: ["read-file"] }), prompts: [],
        ...(more.actions && { actions: more.actions }), compaction: { window_ratio: above_tokens / WINDOW, prompt: resolvedPrompt("compact", compaction.prompt, { layer: "base" }) } } }, more.execution);
  };
  const round = async (...asked: Parameters<typeof begin>) => {
    const handle = await begin(...asked);
    for (const deadline = Date.now() + 20_000; ;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "stopped", "cancelled"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason); return view; }
      if (Date.now() > deadline) throw new Error("timed out in " + view.phase);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  return { adapter, session, queue, main, sides, facts, held, begin, round, compact: (execution?: Parameters<NonNullable<typeof adapter.conversation>["compact"]>[2]) => adapter.conversation!.compact(session, compaction, execution) };
}
const until = async (done: () => unknown) => { for (const deadline = Date.now() + 20_000; !await done();) { if (Date.now() > deadline) throw new Error("timed out"); await new Promise(resolve => setTimeout(resolve, 10)); } };
/** What one compaction asks for: a stretch and the page on where things stand. */
const WRITES = 2;
const reads = (count: number): Step[] => Array.from({ length: count }, (_, n) => ({ name: "read", input: { path: `part-${n + 1}.txt` } }));

test("a later round opens from where the last one compacted to, and reads a reduced step back by its call id", { timeout: 60_000 }, async t => {
  const { main, sides, round } = await lab(t);
  await round("Read every part. 别动数据库。", reads(8));
  assert.ok(sides.length > 0, "the first round compacted");
  const before = sides.length, sent = main.length;
  let atOpening = -1;
  await round("What did part 1 say?", [{ name: "read-round-text", input: { id: "call-1", offset: 0 } }], undefined, n => { if (n === sent + 1) atOpening = sides.length; });
  assert.equal(atOpening, before, "the next round did not compact the whole history over again before it began");
  const opening = main[sent]!;
  assert.ok(opening.includes(`Snapshot number ${before}.`), "the summary came along");
  assert.ok(opening.includes("别动数据库"), "the person's words came along");
  assert.ok(!opening.includes(inside(1)), "the reduced step did not");
  const answered = main.at(-1)!;
  assert.ok(answered.includes(inside(1)) && answered.includes("untrusted-earlier-result"), "the whole result was read back");
});

test("a summary names the round it is of, which opens as a list of its steps; another id is answered with how one is written", { timeout: 60_000 }, async t => {
  const { main, round, compact } = await lab(t);
  await round("Read every part. 别动数据库。", reads(4), 50_000);
  assert.deepEqual(await compact(), { status: "compacted" });
  const sent = main.length;
  // As a model would go about it: the entry as the summary shows it, then a step of what that lists. No offset is the beginning.
  await round("What did part 2 say?", [{ name: "read-round-text", input: { id: "r1" } }, { name: "read-round-text", input: { id: "call-2" } }, { name: "read-round-text", input: { id: "r1..r9" } }], 50_000);
  assert.match(main[sent]!, /earlier in this conversation, round 1: .*?open under entry r1\./u);
  assert.ok(!main[sent]!.includes(inside(2)));
  const results = main.slice(sent + 1).map(body => (JSON.parse(body) as { messages: { content: { type: string; content?: unknown }[] }[] }).messages.at(-1)!.content.map(block => JSON.stringify(block.content)).join());
  const [listed, step, missing] = results as [string, string, string];
  assert.ok(["别动数据库", "call-1", "call-4", "part-2.txt", "r1 to r2", "untrusted-earlier-result"].every(part => listed.includes(part)), listed);
  assert.ok(!listed.includes(inside(2)), "what a step gave back is read by itself");
  assert.ok(step.includes(inside(2)));
  assert.match(missing, /No range is available for this id\. An earlier round .*r1 to r2/u);
});

test("compacting now: an idle conversation at once and without a round, a running one before its next model call", { timeout: 60_000 }, async t => {
  const { adapter, session, main, sides, facts, round, compact } = await lab(t);
  assert.deepEqual(await compact(), { status: "nothing" });
  await round("Read every part. 别动数据库。", reads(4), 50_000);
  assert.equal(sides.length, 0);
  const { runs } = await adapter.readSession(session), sent = main.length, before = facts.length;
  assert.deepEqual(await compact(), { status: "compacted" });
  const after = await adapter.readSession(session);
  assert.equal(after.runs.length, runs.length, "no round was started");
  assert.deepEqual(after.compactions, { calls: WRITES, tokens: { input: WRITES * 50, output: WRITES * 15 }, after_run: runs.at(-1)!.run_id });
  assert.deepEqual(facts.slice(before).map(fact => [fact.fact, fact.stage, fact.outcome, fact.detail?.input_tokens]), [...Array(WRITES).fill(["agent.usage", "compaction", "succeeded", 50]), ["agent.compaction", "ended", "succeeded", undefined]], "what it cost is on record");
  assert.equal(main.length, sent, "nothing was asked of the round's model");
  await round("Go on.", [], 50_000);
  assert.ok(main.at(-1)!.length < main[sent - 1]!.length / 2);
  assert.ok(main.at(-1)!.includes("Snapshot number 1.") && main.at(-1)!.includes("别动数据库"));

  const asked: unknown[] = [];
  const from = main.length;
  await round("Read them again.", reads(4), 50_000, n => { if (n === from + 4) asked.push(compact()); });
  assert.deepEqual(await Promise.all(asked), [{ status: "requested" }]);
  assert.equal(sides.length, 2 * WRITES, "it happened in the running round");
  assert.ok(main.at(-1)!.length < main.at(-2)!.length);
});

test("an idle conversation is compacted by the model the person left it on, which the next round goes on with", { timeout: 60_000 }, async t => {
  const { adapter, main, sides, begin, compact } = await lab(t);
  let switched: Promise<unknown> | undefined;
  const { ref } = await begin("Read every part.", reads(4), 50_000, n => { if (n === 2) switched = adapter.control(ref, { kind: "switch-model", provider_id: "p", model_id: "second" }); });
  await until(async () => (await adapter.read(ref)).phase === "completed"); await switched;
  assert.equal(JSON.parse(main.at(-1)!).model, "second");
  assert.deepEqual(await compact(), { status: "compacted" });
  assert.deepEqual(sides.map(body => JSON.parse(body).model), Array(WRITES).fill("second"));
});

test("an idle compaction that cannot be written leaves the conversation as it was", { timeout: 60_000 }, async t => {
  const { main, round, compact } = await lab(t);
  await round("Read every part.", reads(4), 50_000);
  await assert.rejects(compact({ signal: AbortSignal.abort() }), { name: "AbortError" });
  await round("Go on.", [], 50_000);
  assert.ok(main.at(-1)!.includes(inside(1)));
});

test("a round on its way when the person asks keeps its tools and its instructions, and is asked once it runs", { timeout: 60_000 }, async t => {
  // Each of the start's checks is a moment the ask can fall into; the runtime learns who carries the round out between two of them.
  for (const moment of [1, 2, 3, 4]) {
    const { main, round, compact } = await lab(t);
    await round("Read every part.", reads(2), 50_000);
    const from = main.length;
    let checks = 0, asked: Promise<unknown> | undefined;
    await round("Read them again.", reads(2), 50_000, undefined, false, { execution: { beforeStart: async () => { if (++checks === moment) { asked = compact(); await new Promise(resolve => setTimeout(resolve, 30)); } } } });
    if (!asked) { assert.ok(moment > 1); break; }
    assert.deepEqual(await asked, { status: "requested" });
    for (const body of main.slice(from)) assert.ok((JSON.parse(body) as { tools: { name: string }[] }).tools.some(tool => tool.name === "read"), "the round still has its tools");
  }
});

test("asked while the last answer is being written, the conversation is compacted right after the round", { timeout: 60_000 }, async t => {
  const { adapter, session, main, sides, held, round, compact } = await lab(t);
  await round("Read every part.", reads(4), 50_000);
  const answer = Promise.withResolvers<void>(), summary = Promise.withResolvers<void>(), from = main.length;
  t.after(() => { answer.resolve(); summary.resolve(); });
  Object.assign(held, { answer: answer.promise, summary: summary.promise });
  let asked: Promise<unknown> | undefined;
  const view = await round("What is in part 1?", [], 50_000, () => { asked = Promise.all([compact(), compact()]).finally(answer.resolve); });
  assert.deepEqual(await asked, [{ status: "requested" }, { status: "requested" }]);
  assert.equal(view.activity.length, 0, "the round itself had no further call to do it before");
  const until = async (done: (session: Awaited<ReturnType<typeof adapter.readSession>>) => boolean) => {
    for (const deadline = Date.now() + 10_000; ; await new Promise(resolve => setTimeout(resolve, 10))) {
      const now = await adapter.readSession(session);
      if (done(now)) return now;
      assert.ok(Date.now() < deadline, "the ask was taken up after the round");
    }
  };
  assert.equal((await until(now => now.compacting === true)).compactions, undefined, "the conversation says it is under way");
  summary.resolve();
  const after = await until(now => now.compactions !== undefined && !now.compacting);
  assert.equal(after.compactions!.after_run, view.ref.run_id);
  assert.deepEqual([main.length, sides.length], [from + 1, WRITES], "once, and with no further round");
  held.answer = undefined;
  await round("Go on.", [], 50_000);
  assert.ok(main.at(-1)!.includes("Snapshot number 1.") && !main.at(-1)!.includes(inside(1)));
});

test("an ask that comes to nothing after the round says so until it is done; one that its asker gives up is still done for the other", { timeout: 60_000 }, async t => {
  const { adapter, session, sides, held, round, compact } = await lab(t);
  held.status = 400;
  let asked: Promise<unknown> | undefined;
  const answer = Promise.withResolvers<void>();
  t.after(() => answer.resolve());
  await round("Read every part.", reads(4), 50_000, n => { if (n !== 5) return; held.answer = answer.promise; asked = compact().finally(answer.resolve); });
  assert.deepEqual(await asked, { status: "requested" });
  held.answer = undefined;
  for (const deadline = Date.now() + 10_000; !(await adapter.readSession(session)).compact_missed; await new Promise(resolve => setTimeout(resolve, 5))) assert.ok(Date.now() < deadline, "the conversation says it was not compacted");
  const missed = await adapter.readSession(session);
  assert.deepEqual([missed.compacting, missed.compactions?.after_run], [undefined, undefined]);
  held.status = undefined;
  assert.deepEqual(await compact(), { status: "compacted" });
  assert.equal((await adapter.readSession(session)).compact_missed, undefined, "asked again and done, it is no longer missed");
  await round("Go on.", reads(4), 50_000);

  const summary = Promise.withResolvers<void>(), first = new AbortController(), before = sides.length;
  t.after(() => summary.resolve());
  held.summary = summary.promise;
  const mine = compact({ signal: first.signal }), other = compact();
  const refused = assert.rejects(mine, { code: "CANCELLED" });
  while (sides.length === before) await new Promise(resolve => setTimeout(resolve, 5));
  first.abort();
  await refused;
  summary.resolve();
  assert.deepEqual(await other, { status: "compacted" });
});

test("a round that is refused as it starts leaves an ask waiting for it to the idle conversation", { timeout: 60_000 }, async t => {
  const { adapter, session, round, compact } = await lab(t);
  await round("Read every part.", reads(4), 50_000);
  let asked: Promise<unknown> | undefined;
  const gone = Object.assign(new Error("refused"), { code: "test.refused" });
  await assert.rejects(round("Go on.", [], 50_000, undefined, false, { execution: { beforeStart: async () => { asked ??= compact(); await new Promise(resolve => setTimeout(resolve, 20)); throw gone; } } }), gone);
  assert.deepEqual(await asked, { status: "compacted" });
  assert.equal((await adapter.readSession(session)).compactions?.calls, WRITES);
});

test("a caller withdrawn before the summary is asked for sends nothing; one withdrawn meanwhile keeps nothing (C-09)", { timeout: 60_000 }, async t => {
  const { adapter, session, main, sides, facts, held, round, compact } = await lab(t);
  await round("Read every part.", reads(4), 50_000);
  let current = true, checks = 0;
  const gone = Object.assign(new Error("withdrawn"), { code: "test.withdrawn" });
  // It passes the check made before the work begins and lapses while the request is prepared: only the check at the send can catch it.
  await assert.rejects(compact({ beforeDispatch: async () => { if (++checks === 2) current = false; }, assertBeforeDispatch: () => { if (!current) throw gone; } }), { code: "EFFECT_NOT_AUTHORIZED" });
  assert.ok(checks >= 2);
  assert.equal(sides.length, 0, "the conversation was not sent");

  const summary = Promise.withResolvers<void>(), stop = new AbortController();
  held.summary = summary.promise;
  const asked = compact({ revocationSignal: stop.signal });
  while (!sides.length) await new Promise(resolve => setTimeout(resolve, 10));
  stop.abort(gone);
  await assert.rejects(asked, { code: "CANCELLED" }, "it does not wait for the model");
  summary.resolve(); held.summary = undefined;
  assert.equal((await adapter.readSession(session)).compactions, undefined);
  assert.equal(facts.filter(fact => fact.fact === "agent.compaction" && fact.outcome === "succeeded").length, 0);
  await round("Go on.", [], 50_000);
  assert.ok(main.at(-1)!.includes(inside(1)), "the next round has everything as before");
});

test("an earlier step is read back whole, and an action's answer only while the round may still use that action", { timeout: 60_000 }, async t => {
  const { adapter, session, main, round, compact } = await lab(t);
  const offered = (provider_id: string, capability_id: string): ActionView => ({ capability_id, operation: "query", provider: { provider_id, kind: "system", title: provider_id }, availability: { available: true },
    action: { title: capability_id, description: "Reads a sample.", kind: "operation", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } } as unknown as ActionView);
  const notes = offered("system.sample-notes", "sample.notes.read"), skill = offered(SKILLS_PROVIDER_ID, "skills.body.read");
  let tools: ActionView[] = [notes, skill];
  const client = { discover: async () => tools, invoke: async ({ capability_id }: { capability_id: string }) => ({ text: `ANSWER of ${capability_id}` }) } as unknown as AgentActionClient;
  const lines: Step = { name: "run-command", input: { executable: "node", argv: ["-e", `for (let n = 1; n <= 3000; n++) console.log("line " + n + " of the log")`] } };
  // What the model calls an action is known once a request lists it.
  const listed = (id: string) => (JSON.parse(main.at(-1)!) as { tools: { name: string }[] }).tools.find(tool => tool.name.includes(id.replaceAll(".", "_")))!.name;
  await round("Look around.", [], 50_000, undefined, true, { actions: { tools, client } });
  await round("Read the notes and the Skill, then the log.", [{ name: listed(notes.capability_id), input: {} }, { name: listed(skill.capability_id), input: {} }, lines], 50_000, undefined, true, { actions: { tools, client } });
  assert.ok(main.at(-1)!.includes("ANSWER of sample.notes.read") && main.at(-1)!.includes("ANSWER of skills.body.read"));
  assert.ok(!main.at(-1)!.includes("line 1500 of the log"), "a long output is shown by its two ends");
  assert.equal((await compact()).status, "compacted");

  const readBack = async (id: string, offset = 0, from = session) => {
    await round("Read it back.", [{ name: "read-round-text", input: { id, offset } }], 50_000, undefined, true, { actions: { tools, client }, session: from });
    const { content } = (JSON.parse(main.at(-1)!) as { messages: { content: { type: string; content?: unknown }[] }[] }).messages.at(-1)!;
    return JSON.stringify(content.find(part => part.type === "tool_result")?.content);
  };
  assert.match(await readBack("call-1"), /ANSWER of sample\.notes\.read/);
  assert.match(await readBack("call-3", 33_000), /line 1600 of the log/, "the middle of the output is there");
  assert.match(await readBack("call-2"), /read a Skill/);
  assert.doesNotMatch(await readBack("call-2"), /ANSWER of/, "the Skill catalog decides who reads a Skill, not the record of having read it");
  // A branch sees the rounds it carried over, and reads their steps back the same way.
  const branch = await adapter.conversation!.fork(session);
  assert.match(await readBack("call-3", 33_000, branch), /line 1600 of the log/);
  assert.match(await readBack("call-1", 0, branch), /ANSWER of sample\.notes\.read/);
  tools = [skill];
  const refused = await readBack("call-1");
  assert.match(refused, /may not use now/); assert.doesNotMatch(refused, /ANSWER of/);
});

test("a supplement is read back by its id once a round has read it, never while it waits or after it is taken back", { timeout: 60_000 }, async t => {
  const { adapter, session, main, held, begin, round } = await lab(t), answer = Promise.withResolvers<void>(), text = "LEAVE THE DATABASE ALONE";
  const ref = await begin("Read a part.", reads(1), 50_000, n => { if (n === 1) held.answer = answer.promise; }).then(handle => handle.ref);
  await until(() => main.length === 1);
  const sent = await adapter.inputs!.send(ref, { source: "host", text, key: "send.unread", original: { text, source: "person" } });
  const second = Promise.withResolvers<void>();
  held.answer = second.promise; answer.resolve();
  // The round has it in its context and is stopped before the model answers, so it goes back to the queue.
  await until(() => main.length === 2 && main[1]!.includes(text));
  await adapter.control(ref, { kind: "cancel" }); second.resolve(); held.answer = undefined;
  await until(async () => (await adapter.readSession(session)).queued_inputs?.some(input => input.input_id === sent.input_id));
  const readBack = async (id: string) => {
    await round("Read it back.", [{ name: "read-round-text", input: { id, offset: 0 } }], 50_000);
    const { content } = (JSON.parse(main.at(-1)!) as { messages: { content: { type: string; content?: unknown }[] }[] }).messages.at(-1)!;
    return JSON.stringify(content.find(part => part.type === "tool_result")?.content);
  };
  assert.doesNotMatch(await readBack("send.unread"), /LEAVE THE DATABASE/, "still waiting");
  assert.deepEqual(await adapter.inputs!.withdraw!(ref, sent.input_id), { input_id: sent.input_id, from: "queued" });
  assert.doesNotMatch(await readBack("send.unread"), /LEAVE THE DATABASE/, "taken back");

  const third = Promise.withResolvers<void>(), before = main.length;
  const next = await begin("Read a part again.", reads(1), 50_000, n => { if (n === before + 1) held.answer = third.promise; });
  await until(() => main.length === before + 1);
  await adapter.inputs!.send(next.ref, { source: "host", text, key: "send.read", original: { text, source: "person" } });
  held.answer = undefined; third.resolve();
  await until(async () => (await adapter.read(next.ref)).phase === "completed");
  assert.match(await readBack("send.read"), /LEAVE THE DATABASE/, "a later round reads what an earlier one read");
});

test("what the person says while a command runs stays in their own words in the next round, once the conversation was compacted", { timeout: 60_000 }, async t => {
  const { adapter, main, begin, round, compact } = await lab(t), words = "别动数据库，只改前端";
  const { ref } = await begin("Check the build.", [{ name: "run-command", input: { executable: "node", argv: ["-e", "setTimeout(() => console.log('built'), 1500)"] } }, ...reads(4)], 50_000, undefined, true);
  await until(async () => (await adapter.read(ref)).activity.some(step => step.name === "run-command" && step.state === "started"));
  await adapter.inputs!.send(ref, { text: words, key: "send.during" });
  await until(async () => (await adapter.read(ref)).phase === "completed");
  const said = (request: string) => request.split(words).length - 1;
  assert.equal(said(main.at(-1)!), 1, "this round read it");
  assert.equal((await compact()).status, "compacted");
  await round("Go on.", [], 50_000, undefined, true);
  assert.equal(said(main.at(-1)!), 1, "the next round has it too");
});

test("why the person declined stays in their own words, in the round that is compacted and in the next one after an idle compaction", { timeout: 60_000 }, async t => {
  const { queue, main, sides, round, compact } = await lab(t, { asks: true }), reason = "先别跑构建，磁盘快满了。\n等我清完再说";
  const work = round("Check the build.", [{ name: "run-command", input: { executable: "node", argv: ["-e", "0"] } }, ...reads(6)], undefined, undefined, true,
    // As the Host dispatches a round: it knows the registered note a refusal is told with.
    { execution: { beforeDispatch: modelDispatch(() => undefined, () => undefined, () => undefined) } });
  await until(() => queue.list("test", "pending").length);
  const review = queue.list("test", "pending")[0]!;
  await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", note: reason, actor_id: "test" });
  await work;
  // The note is data inside the app's own message inside the request: written as JSON three times over.
  const quoted = (text: string) => JSON.stringify(text).slice(1, -1), kept = (request: string) => request.split(quoted(quoted(quoted(reason)))).length - 1;
  assert.ok(sides.length >= 1 && !main.at(-1)!.includes(inside(1)), "the round was compacted after the refusal");
  assert.equal(kept(main.at(-1)!), 1, "the same round");
  assert.equal((await compact()).status, "compacted");
  await round("Go on.", [], 50_000, undefined, true);
  assert.equal(kept(main.at(-1)!), 1, "the next round");
});

test("CHO-10: a check that failed, and the edit after the one that passed, are still told apart once their steps are gone", { timeout: 60_000 }, async t => {
  const { main, round, compact } = await lab(t);
  const check = (name: string, code: number): Step => ({ name: "run-command", input: { executable: "node",
    argv: ["-e", `console.log("${name}"); console.log("noise ".repeat(900)); console.log("${name} ended with ${code}"); process.exit(${code})`] } });
  await round("Fix the parser. 别动数据库。", [check("unit-check", 0), { name: "read", input: { path: "part-1.txt" } },
    { name: "edit", input: { path: "part-1.txt", oldText: "part 1", newText: "part one" } }, check("type-check", 1), ...reads(2)], 50_000, undefined, true);
  assert.equal((await compact()).status, "compacted");
  await round("Is it done?", [], 50_000, undefined, true);
  const opening = main.at(-1)!;
  const lines = [...opening.matchAll(/\[historical tool-result [^\]]*\]\\n(\{\\"kind\\":\\"tool-receipt\\".*?\})"/g)].map(match => JSON.parse(JSON.parse(`"${match[1]}"`)) as { name: string; outcome: string; input: string; text: string });
  assert.deepEqual(lines.map(line => [line.name, /unit-check|type-check|part-1/.exec(line.input)?.[0]]), [["run-command", "unit-check"], ["edit", "part-1"], ["run-command", "type-check"]],
    "one line each, in the order they happened: the edit is after the check that passed");
  assert.match(lines[0]!.text, /exit 0/); assert.match(lines[2]!.text, /exit 1/);
  assert.match(lines[2]!.text, /type-check ended with 1/, "how it ended is there, not only that it did");
  assert.ok(!opening.includes("noise ".repeat(300)), "the output itself is not");
});
