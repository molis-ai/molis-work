import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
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
