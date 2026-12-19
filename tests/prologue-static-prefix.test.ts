import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COORDINATION_PROMPTS, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentRunView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { roundSourceTexts } from "./fixtures/round-parts.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

type SystemBlock = { type: string; text: string; cache_control?: unknown };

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
