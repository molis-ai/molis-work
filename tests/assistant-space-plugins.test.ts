import assert from "node:assert/strict";
import test from "node:test";
import { answerInRoom } from "@molis-ai/molis-work-app-local-host";
import type { EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { PROJECT_GUIDANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer } from "./fixtures/connector-assistant-model.js";
import { roundMaterial, roundPointers } from "./fixtures/round-parts.js";

/** What the lookup answered, from the request that carries it back. */
const lookup = (body: Record<string, unknown>) => {
  const last = (body.messages as { content: { type: string; content?: string }[] }[]).at(-1)!;
  return JSON.parse(last.content.find(part => part.type === "tool_result")!.content!) as { capabilities: { provider_id: string }[] };
};

type Listed = { name: string; summary: string; provider_id?: string }[];

test("a round is told the plugins of its space in their own words, and which others could be added", { timeout: 120_000 }, async t => {
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const { base, requests } = await scriptedModelServer(t, (body, turn) => turn === 1
    ? { name: "find-capabilities", input: { provider_id: (roundMaterial(JSON.stringify(body), "space") as { in_use: Listed }).in_use.find(row => row.name === pagesManifest.name)!.provider_id } }
    : "这里能写文档。");
  const now = new Date().toISOString(), model = { model_id: "fixture", enabled: true };
  const sample = { sample_id: "own-space", version: 1, title: "能做什么", purpose: "own", work_mode: "assistant", initial_intent: "能做什么", query: {}, frozen_digest: "d", hold_id: null,
    held_record_count: 0, created_at: now, expectations: [], task: { turns: ["这里能帮我做什么？"], plugins: [pagesManifest.plugin_uuid] } } as unknown as EvaluationSampleView;
  const done = await answerInRoom(room.home, sample, { api_key: "k", model, provider: { provider_id: "setup-fixture", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [model], created_at: now, updated_at: now } });
  assert.equal(done.answer.ended, "finished");

  const raw = JSON.stringify(requests[0]);
  const space = roundMaterial(raw, "space") as { in_use: Listed; can_be_added: Listed; platform: string[] };
  const words = (manifest: { name: string; summary?: string }) => ({ name: manifest.name, summary: manifest.summary });
  const has = (list: Listed, manifest: { name: string }) => list.some(row => row.name === manifest.name);
  const { provider_id, ...pages } = space.in_use.find(row => row.name === pagesManifest.name)!;
  assert.deepEqual(pages, words(pagesManifest), "a plugin that is on, in its Manifest's words");
  assert.deepEqual(space.can_be_added.find(row => row.name === todoManifest.name), words(todoManifest), "one the person could add");
  assert.ok(!has(space.can_be_added, pagesManifest) && !has(space.in_use, todoManifest), "each is listed once, where it stands");
  assert.ok([...space.in_use, ...space.can_be_added].every(row => row.summary), "nothing is listed without saying what it is for");
  assert.ok(space.platform.includes(PROJECT_GUIDANCE_PROVIDER_ID), "the platform's own services are named too");
  // Each id is the one a lookup takes: the answer lists that provider's actions and nothing else.
  const found = lookup(requests[1]!);
  assert.ok(found.capabilities.length && found.capabilities.every(row => row.provider_id === provider_id));
  assert.ok(roundPointers(raw).has("capabilities"), "the exact actions stay in the directory, read when needed");
});
