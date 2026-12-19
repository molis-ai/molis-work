import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COORDINATION_PROMPTS, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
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

/**
 * 62-4B-1f: the task board as a round starts on it is frozen into that round's dynamic tail, right after the plan's own words and
 * before the reply language. It never reaches the cached static part, which stays byte for byte the same (its project guidance at
 * the same place, the runtime's `prefixHash` the same), and within one round every model call sees the same snapshot, a task
 * added to the board mid-round included. An empty board gives no snapshot at all.
 */
test("62-4B-1f: the board as a round starts on it rides that round's dynamic tail and stays fixed for the round; the cached static part and its guidance do not move", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "board-focus-prefix-"));
  const requests: Array<{ system: SystemBlock[] }> = [], prefixes: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    // Round one plans two tasks on an empty board; round two adds a third while it runs.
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
    const role: NonNullable<AgentStartRequest["role"]> = { role_id: "planner", execution: "read-only", host_tools: ["read-file", "board-plan"], prompts: [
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

  const systems = requests.map(request => request.system);
  const focus = COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "board.focus")!;
  for (const system of systems) {
    assert.equal(system.length, 2, "a cached static part and an uncached dynamic part");
    assert.deepEqual(system[0], systems[0]![0], "the static part is byte for byte the same in every call of both rounds");
    assert.ok(!system[0]!.text.includes("BEGIN_BOARD_") && !system[0]!.text.includes(focus.body), "no board in the static part");
  }
  assert.ok(systems[0]![0]!.text.includes(guidance), "the project's guidance is in the static part, at one place in every call");
  for (const deadline = Date.now() + 5_000; prefixes.length < requests.length && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(prefixes.length, requests.length, "the runtime reported each call's static prefix");
  assert.equal(new Set(prefixes).size, 1, "and it is the same prefix every time");

  // Round one started on an empty board: no snapshot, even after it planned two tasks.
  assert.equal(systems[1]![1]!.text, systems[0]![1]!.text, "a round's dynamic part does not change while it runs");
  assert.ok(!systems[0]![1]!.text.includes("BEGIN_BOARD_") && !systems[0]![1]!.text.includes(focus.body), "an empty board gives no snapshot");

  // Round two started on the two planned tasks; the third, added while it ran, stays out of its snapshot.
  const [opening, later] = [systems[2]![1]!.text, systems[3]![1]!.text];
  assert.equal(later, opening, "the snapshot is the same bytes in every call of the round, after a mid-round board-plan too");
  const fence = opening.split("\n"), begin = fence.findIndex(line => line.startsWith("BEGIN_BOARD_"));
  assert.ok(begin > 0 && opening.includes(focus.body), "the snapshot is the registered note and the board as fenced data");
  assert.equal(fence[begin + 2], "END_" + fence[begin]!.slice("BEGIN_".length), "the fence closes right after the board's one JSON line");
  const board = JSON.parse(fence[begin + 1]!) as { tasks: Array<{ id: string; title: string; after?: string[] }> };
  assert.deepEqual(board.tasks.map(task => task.title), ["Draft the note", "Review the note"]);
  assert.deepEqual(board.tasks[1]!.after, [board.tasks[0]!.id]);
  assert.ok(opening.endsWith(japanese), "the round's own reply language still closes the dynamic part");
  assert.ok(opening.indexOf(focus.body) < opening.indexOf(japanese));
});
