import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentReviewQueue, COORDINATION_PROMPTS, createPrologueNodeAdapter, modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import { UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentRunRef, AgentRunView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_AGENT_EXECUTION_REMINDERS, type AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer, compactionPath } from "./fixtures/compaction.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { roundSourceTexts } from "./fixtures/round-parts.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

type SystemBlock = { type: string; text: string; cache_control?: unknown };

const until = async <T>(read: () => Promise<T | undefined>, ms = 15_000): Promise<T> => {
  for (const deadline = Date.now() + ms; ;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

/**
 * Decision 92 ⑤ (KV-cache prefix, skills/molis-prologue-ai/SKILL.md): what changes from round to round rides at the tail of the
 * round's dynamic system part, so the cached static system part is byte for byte the same in every round of a session. Real
 * Prologue SDK, real adapter, only the model stood in for; two rounds of one session told different reply languages.
 */
test("decision 92 ⑤: two rounds of one session send the same cached static system part; each round's reply language is the last word of its dynamic part", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "static-prefix-")); await writeFile(join(home, "note.txt"), "Original file");
  const requests: Array<{ system: SystemBlock[] }> = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    return cogniaModelResponse("Done.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a91", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort" }), resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: home, realpath_verified: true } };
  const session = await adapter.createSession({ ...owner, title: "Prefix" });
  const round = async (task: string, reply: string): Promise<AgentRunView> => {
    const role: NonNullable<AgentStartRequest["role"]> = { role_id: "reader", execution: "read-only", host_tools: ["read-file"], prompts: [
      resolvedPrompt("base", "You read the files the person names.", { layer: "base" }),
      { ...resolvedPrompt("reply-language", reply), position: "round_tail" }] };
    const handle = await adapter.start({ ...owner, session, role_id: "reader", task, role });
    return new Promise<AgentRunView>((resolve, reject) => {
      let off = () => {}; const timeout = setTimeout(() => reject(new Error("the round did not end")), 10_000);
      off = adapter.observe(handle.ref, view => { if (!["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return;
        clearTimeout(timeout); queueMicrotask(() => off()); resolve(view); });
    });
  };
  const english = "Reply in English.", japanese = "Reply in Japanese.";
  assert.equal((await round("Read note.txt", english)).phase, "completed");
  assert.equal((await round("Read it again", japanese)).phase, "completed");
  assert.equal(requests.length, 2, "one model call per round");

  const [first, second] = requests.map(request => request.system);
  assert.equal(first!.length, 2, "a cached static part and an uncached dynamic part");
  assert.ok(first![0]!.cache_control && !first![1]!.cache_control, "only the static part carries the cache breakpoint");
  assert.equal(second![0]!.text, first![0]!.text, "the static part is byte for byte the same in both rounds");
  assert.deepEqual(second![0], first![0]);
  for (const [system, own, other] of [[first!, english, japanese], [second!, japanese, english]] as const) {
    assert.ok(!system[0]!.text.includes(own) && !system[0]!.text.includes(other), "no reply language in the static part");
    assert.ok(system[1]!.text.endsWith(own), "the round's own reply language closes the dynamic part");
    assert.ok(!system[1]!.text.includes(other), "and not the other round's");
  }
});

type ModelRequest = { system: SystemBlock[]; messages: unknown[]; tools?: unknown };

const promptBody = (id: string) => COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === id)!.body;

/** The board snapshots among a request's materials: each from its registered note to the fence closing the board's one JSON line. */
function snapshots(request: ModelRequest): string[] {
  return roundSourceTexts(JSON.stringify(request)).flatMap(text => {
    if (!text.startsWith(promptBody("board.focus"))) return [];
    const lines = text.split("\n"), begin = lines.findIndex(line => line.startsWith("BEGIN_BOARD_"));
    assert.ok(begin > 0, "the board is fenced after its note");
    assert.equal(lines.at(-1), "END_" + lines[begin]!.slice("BEGIN_".length), "the fence closes the material, right after the board's one JSON line");
    assert.equal(begin + 3, lines.length);
    return [text];
  });
}

/**
 * Two rounds of one session, a planner on the conversation's board holding `tools`: round one plans two tasks on an empty board,
 * round two adds a third while it runs. Each round is told its own reply language. Real Prologue SDK, real adapter, only the model
 * stood in for; every model request and the static prefix the runtime reported for each come back.
 */
async function boardRounds(t: TestContext, tools: readonly string[]) {
  const home = await mkdtemp(join(tmpdir(), "board-focus-prefix-"));
  const requests: ModelRequest[] = [], prefixes: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    if (requests.length === 1) return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [
      { id: "draft", title: "Draft the note", dependsOn: [] }, { id: "review", title: "Review the note", dependsOn: ["draft"] }] } });
    if (requests.length === 3) return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "publish", title: "Publish the note", dependsOn: ["review"] }] } });
    return cogniaModelResponse("Done.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a91", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    observeRun: () => ({ record: fact => { const hash = fact.detail?.prompt_prefix_hash; if (fact.fact === "agent.model_request" && typeof hash === "string") prefixes.push(hash); } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort" }), resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: home, realpath_verified: true } };
  const session = await adapter.createSession({ ...owner, title: "Focus" });
  const guidance = "Project guidance: notes stay under one page.";
  const round = async (task: string, reply: string): Promise<AgentRunView> => {
    const role: NonNullable<AgentStartRequest["role"]> = { role_id: "planner", execution: "read-only", host_tools: [...tools], prompts: [
      resolvedPrompt("base", "You plan the work on the conversation's board.", { layer: "base" }),
      resolvedPrompt("guidance", guidance, { layer: "project" }),
      { ...resolvedPrompt("reply-language", reply), position: "round_tail" }] };
    const handle = await adapter.start({ ...owner, session, role_id: "planner", task, role });
    return new Promise<AgentRunView>((resolve, reject) => {
      let off = () => {}; const timeout = setTimeout(() => reject(new Error("the round did not end")), 10_000);
      off = adapter.observe(handle.ref, view => { if (!["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return;
        clearTimeout(timeout); queueMicrotask(() => off()); resolve(view); });
    });
  };
  const english = "Reply in English.", japanese = "Reply in Japanese.";
  assert.equal((await round("Plan the note", english)).phase, "completed");
  assert.equal((await round("Go on with the note", japanese)).phase, "completed");
  assert.equal(requests.length, 4, "two model calls per round");
  for (const deadline = Date.now() + 5_000; prefixes.length < requests.length && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 20));
  return { requests, prefixes, guidance, english, japanese };
}

/**
 * 62-4B-1f: the task board as a round starts on it reaches the model as fenced material in that round's opening messages, never in
 * the system part (S-13: a task's title is data). Both system parts stay as they were: the cached static part byte for byte the
 * same (its project guidance at the same place, the runtime's `prefixHash` the same), the dynamic part moved by neither the board
 * nor a mid-round board-plan. Within one round every model call reads the same snapshot, a task added mid-round included. An empty
 * board gives no snapshot at all.
 */
test("62-4B-1f: the board as a round starts on it is fenced opening material, fixed for the round; neither system part moves", { timeout: 30_000 }, async t => {
  const { requests, prefixes, guidance, english, japanese } = await boardRounds(t, ["read-file", "board-plan"]);
  const systems = requests.map(request => request.system), note = promptBody("board.focus");
  for (const request of requests) {
    assert.equal(request.system.length, 2, "a cached static part and an uncached dynamic part");
    assert.deepEqual(request.system[0], systems[0]![0], "the static part is byte for byte the same in every call of both rounds");
    for (const text of [request.system[0]!.text, request.system[1]!.text, JSON.stringify(request.tools ?? [])])
      assert.ok(!text.includes("BEGIN_BOARD_") && !text.includes(note) && !text.includes("Draft the note"), "no board, note or title in the system part or the tools");
  }
  assert.ok(systems[0]![0]!.text.includes(guidance), "the project's guidance is in the static part, at one place in every call");
  assert.equal(prefixes.length, requests.length, "the runtime reported each call's static prefix");
  assert.equal(new Set(prefixes).size, 1, "and it is the same prefix every time");

  // Round one starts on an empty board, round two on two planned tasks, and each plans more while it runs: the dynamic part changes
  // with the round's reply language alone.
  assert.equal(systems[1]![1]!.text, systems[0]![1]!.text, "a round's dynamic part does not change while it runs");
  assert.equal(systems[3]![1]!.text, systems[2]![1]!.text, "a mid-round board-plan included");
  assert.ok(systems[0]![1]!.text.endsWith(english) && systems[2]![1]!.text.endsWith(japanese), "the round's own reply language still closes the dynamic part");
  assert.equal(systems[2]![1]!.text.slice(0, -japanese.length), systems[0]![1]!.text.slice(0, -english.length), "the board moves nothing else in it");

  assert.deepEqual([snapshots(requests[0]!), snapshots(requests[1]!)], [[], []], "an empty board gives no snapshot, even after the round planned two tasks");
  // Round two started on the two planned tasks; the third, added while it ran, stays out of its snapshot.
  const [opening, later] = [snapshots(requests[2]!), snapshots(requests[3]!)];
  assert.equal(opening.length, 1, "the snapshot is in the round's opening messages once");
  assert.deepEqual(later, opening, "the same bytes in every call of the round, after a mid-round board-plan too");
  for (const request of requests.slice(2)) assert.equal(JSON.stringify(request.messages).split("BEGIN_BOARD_").length, 2, "one board fence in each call's messages");
  const lines = opening[0]!.split("\n"), begin = lines.findIndex(line => line.startsWith("BEGIN_BOARD_"));
  assert.equal(lines[begin - 1], UNTRUSTED_MATERIALS_NOTICE, "the board is fenced as untrusted material");
  const board = JSON.parse(lines[begin + 1]!) as { tasks: Array<{ id: string; title: string; after?: string[] }> };
  assert.deepEqual(board.tasks.map(task => task.title), ["Draft the note", "Review the note"]);
  assert.deepEqual(board.tasks[1]!.after, [board.tasks[0]!.id]);
  assert.ok(!opening[0]!.includes("board-read"), "a round without board-read is pointed to no tool");
});

test("62-4B-1f: a round holding board-read is pointed to it for the finished tasks, in the same fixed snapshot", { timeout: 30_000 }, async t => {
  const { requests } = await boardRounds(t, ["read-file", "board-plan", "board-read"]);
  const [opening, later] = [snapshots(requests[2]!), snapshots(requests[3]!)];
  assert.equal(opening.length, 1, "the snapshot is in the round's opening messages once");
  assert.deepEqual(later, opening, "the same bytes in every call of the round");
  assert.ok(opening[0]!.includes(promptBody("board.focus.read")), "the note points to board-read");
  for (const request of requests) assert.ok(!JSON.stringify(request.system).includes(promptBody("board.focus.read")), "and not from the system part");
});

type Wire = { system: SystemBlock[]; messages: Array<{ role: string; content: string | Array<{ type: string; text?: string; id?: string; tool_use_id?: string }> }> };

/**
 * 62-4B-1f: the platform's execution reminders go in only at the conversation's tail, as the Host's own input after the tool result
 * that set them off, never into the system part; with the switches off there are none, and the system part is the same bytes either
 * way (the runtime's `prefixHash` included). The run view shows a reminder by its facts, not by the words the model read.
 */
test("62-4B-1f: a reminder rides the conversation's tail after the write that set it off, never the system part; switched off there is none and the system part does not change", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "reminder-prefix-")), project = join(home, "project");
  await mkdir(project);
  await writeFile(join(project, "long.md"), "A line of an older note.\n".repeat(200));
  const requests: Wire[] = [], prefixes: string[] = [], selected = new Set<string>(), compactions: string[] = [];
  let switches: AgentExecutionReminders = { ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { enabled: true, appends: 2, min_bytes: 1 } };
  const current = { ref: undefined as AgentRunRef | undefined, calls: 0, file: "" };
  // The file grows by appending three times; the runtime has each write read the file first.
  const write = (text: string) => cogniaScriptedResponse({ name: "write", input: { path: current.file, text } });
  const read = () => cogniaScriptedResponse({ name: "read", input: { path: current.file } });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // The round's context is compacted along the way: what each compaction is given is kept apart.
    if (compactionPath(body)) { compactions.push(JSON.stringify(body)); return cogniaModelResponse(compactionAnswer(body)!); }
    requests.push(body);
    switch (++current.calls) {
      case 1: return write("one\n");
      case 2: case 4: return read();
      case 3: return write("one\ntwo\n");
      case 5: return write("one\ntwo\nthree\n");
      case 6: {
        // The note is handed over while this call is answered; one more call makes sure it reaches the model.
        if (switches.living_document.enabled) await until(async () => (await adapter.read(current.ref!)).turns.some(turn => turn.notice === "execution-reminder"));
        return read();
      }
      // The note has been read by now. A longer read fills the context again, so the next compaction covers the note.
      case 7: return cogniaScriptedResponse({ name: "read", input: { path: "long.md" } });
      default: return cogniaModelResponse("Done.");
    }
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a91", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), executionReminders: () => switches,
    observeRun: () => ({ record: fact => { const hash = fact.detail?.prompt_prefix_hash; if (fact.fact === "agent.model_request" && typeof hash === "string") prefixes.push(hash); } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort" }), resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  // The person approves every write the round asks for.
  let approving = true;
  void (async () => {
    while (approving) {
      for (const review of queue.list("board", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "owner" }).catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })();
  t.after(() => { approving = false; });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: project, realpath_verified: true } };
  const round = async (file: string): Promise<{ view: AgentRunView; calls: Wire[] }> => {
    // Each round in a conversation of its own, so the second does not replay the first one's reminder as history.
    const session = await adapter.createSession({ ...owner, title: file });
    const from = requests.length;
    Object.assign(current, { calls: 0, file });
    const role: NonNullable<AgentStartRequest["role"]> = { role_id: "writer", execution: "text-edit", host_tools: ["read-file", "write"], prompts: [
      resolvedPrompt("base", "You keep the notes the person asks for.", { layer: "base" }),
      resolvedPrompt("guidance", "Project guidance: notes stay short.", { layer: "project" }),
      { ...resolvedPrompt("reply-language", "Reply in English."), position: "round_tail" }],
      compaction: { window_ratio: 400 / 120_000, prompt: resolvedPrompt("compact", "Keep what the round still needs.", { layer: "base" }) } };
    // The Host's dispatch, as a round started through it has one: it is told which registered prompts each call used.
    const handle = await adapter.start({ ...owner, session, role_id: "writer", task: `Keep ${file}`, role },
      { beforeDispatch: modelDispatch(() => undefined, () => undefined, prompt => { selected.add(`${file}:${prompt.prompt_id}`); return undefined; }) });
    current.ref = handle.ref;
    const view = await until(async () => { const read = await adapter.read(handle.ref); return ["completed", "failed", "cancelled", "stopped"].includes(read.phase) ? read : undefined; });
    return { view, calls: requests.slice(from) };
  };
  const on = await round("notes.md");
  assert.equal(on.view.phase, "completed", on.view.stop_reason);
  switches = { scope: false, macro: false, repeat_notice: true, living_document: { enabled: false, appends: 2, min_bytes: 1 } };
  const off = await round("other.md");
  assert.equal(off.view.phase, "completed", off.view.stop_reason);
  assert.equal(on.calls.length, 8);
  assert.equal(off.calls.length, 8);

  const living = COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.living-document")!;
  for (const call of requests) {
    assert.deepEqual(call.system, requests[0]!.system, "the system part is the same bytes in every call, reminders on or off");
    assert.ok(!JSON.stringify(call.system).includes(living.body), "never in the system part");
  }
  for (const deadline = Date.now() + 5_000; prefixes.length < requests.length && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(new Set(prefixes).size, 1, "the runtime's static prefix is the same every time");

  // On: the reminder reached the model once, as the platform's note at the tail, after the write's tool result that set it off.
  const reminded = on.calls.filter(call => JSON.stringify(call.messages).includes(living.body.slice(0, 40)));
  assert.deepEqual(reminded.map(call => on.calls.indexOf(call)), [6, 7], "only the calls after the note was handed over carry it");
  const messages = reminded[0]!.messages, at = (match: (text: string) => boolean) => messages.findIndex(message => match(JSON.stringify(message)));
  const wrote = at(text => text.includes("tool_use") && text.includes("one\\ntwo\\nthree\\n"));
  const noted = at(text => text.includes(living.body.slice(0, 40)));
  assert.ok(wrote >= 0 && noted > wrote + 1, "after the tool result of the write that set it off");
  assert.ok(JSON.stringify(messages[noted]).includes("[app note, not the person's words]"), "labelled as the app's note, not the person's words");
  const turn = on.view.turns.find(one => one.notice === "execution-reminder");
  assert.deepEqual([turn?.kind, turn?.text, turn?.reminder], ["notice", "", { kind: "living-document", path: "notes.md", bytes: 14, appends: 2 }]);
  assert.deepEqual(on.view.frozen.execution_reminders, { ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { enabled: true, appends: 2, min_bytes: 1 } });

  assert.ok(selected.has("notes.md:reminder.living-document"), "the call that carried it used the registered prompt");
  // A note the model has not been sent yet is not summarized. Once it was, compaction is given it as the app's note, never as the person's words.
  const opening = living.body.slice(0, 40), labelled = JSON.stringify(`[app note, not the person's words]\n{"text":"${opening}`).slice(1, -1);
  const carried = compactions.filter(text => text.includes(opening));
  assert.ok(carried.length, "a compaction after the note was read was given it");
  for (const text of carried) assert.equal(text.split(labelled).length, text.split(opening).length, "every time as the app's note");

  // Off: the same writes, and no reminder at all.
  assert.ok(off.calls.every(call => !JSON.stringify(call.messages).includes(living.body.slice(0, 40))));
  assert.ok(!off.view.turns.some(one => one.notice === "execution-reminder"));
  assert.equal(off.view.frozen.execution_reminders?.living_document.enabled, false);
  assert.ok(![...selected].some(use => use.startsWith("other.md:reminder.")));
});

/**
 * 62-4B-1f: the scope and structure reminders read the Host's own facts of a real round (its directory listings, the checkpoints of
 * its writes, the rewind preview of a manifest) and, like every reminder, ride the conversation's tail as the app's note.
 */
test("62-4B-1f: a turn that writes a new package outside the step's module gets the scope and structure reminders at the conversation's tail, from the Host's own records", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "reminder-scope-")), project = join(home, "project");
  await mkdir(join(project, "packages", "a"), { recursive: true });
  await writeFile(join(project, "package.json"), JSON.stringify({ name: "root", private: true }));
  await writeFile(join(project, "packages", "a", "package.json"), JSON.stringify({ name: "@x/a" }));
  const requests: Wire[] = [];
  let ref: AgentRunRef | undefined;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push(body);
    switch (requests.length) {
      case 1: return cogniaScriptedResponse({ name: "write", input: { path: "packages/a/src/x.ts", text: "export const x = 1;\n" } });
      case 2: return cogniaScriptedResponse({ name: "write", input: { path: "packages/b/package.json", text: JSON.stringify({ name: "@x/b" }) } });
      case 3: {
        await until(async () => (await adapter.read(ref!)).turns.filter(turn => turn.notice === "execution-reminder").length >= 2);
        return cogniaScriptedResponse({ name: "read", input: { path: "packages/b/package.json" } });
      }
      default: return cogniaModelResponse("Done.");
    }
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a91", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    executionReminders: () => ({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { ...DEFAULT_AGENT_EXECUTION_REMINDERS.living_document, enabled: false } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort" }), resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  let approving = true;
  void (async () => {
    while (approving) {
      for (const review of queue.list("board", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "owner" }).catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })();
  t.after(() => { approving = false; });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: project, realpath_verified: true } };
  const session = await adapter.createSession({ ...owner, title: "Packages" });
  const role: NonNullable<AgentStartRequest["role"]> = { role_id: "writer", execution: "text-edit", host_tools: ["read-file", "write"], prompts: [
    resolvedPrompt("base", "You change the packages the person names.", { layer: "base" }), { ...resolvedPrompt("reply-language", "Reply in English."), position: "round_tail" }] };
  const handle = await adapter.start({ ...owner, session, role_id: "writer", task: "Add package b", role },
    { beforeDispatch: modelDispatch(() => undefined, () => undefined, () => undefined) });
  ref = handle.ref;
  const view = await until(async () => { const read = await adapter.read(handle.ref); return ["completed", "failed", "cancelled", "stopped"].includes(read.phase) ? read : undefined; });
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.deepEqual(view.turns.filter(turn => turn.notice === "execution-reminder").map(turn => turn.reminder), [
    { kind: "scope", step_modules: ["packages/a"], new_modules: ["packages/b"] },
    { kind: "macro", changes: [{ path: "packages/b/package.json", change: "new-module" }] },
  ]);
  const bodies = ["reminder.scope", "reminder.macro"].map(id => COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === id)!.body.slice(0, 60));
  for (const call of requests) {
    assert.deepEqual(call.system, requests[0]!.system, "the system part never changes");
    for (const body of bodies) assert.ok(!JSON.stringify(call.system).includes(body));
  }
  const last = JSON.stringify(requests.at(-1)!.messages);
  for (const body of bodies) assert.ok(last.includes(JSON.stringify(`[app note, not the person's words]\n{"text":"${body}`).slice(1, -1)), "each at the tail as the app's note");
});
