import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryExtractionRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostTextGeneration, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { createHostObservation, memoryExtractor, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { readRecords, snapshotText } from "@molis-ai/molis-work-service-observation";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { modelMemorySelection } from "../apps/local-host/dist/memory/memory-upkeep.js";
import { runUpkeep } from "../apps/local-host/dist/memory/memory-upkeep.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { memoryServiceHome, originalMemorySources } from "./fixtures/memory-service-home.js";
import { observed } from "./fixtures/observation-block.js";

test("recall, formation and tidy use submitted answers and keep invalid replies with their runs", async t => {
  const project = "reports", sources = originalMemorySources([project]);
  const env = await memoryServiceHome(t, { projects: [project], sources: sources.port });
  const memory = await env.open();
  const host = new MolisWorkLocalHost();
  t.after(() => host.close());
  const observation = createHostObservation(env.home);
  t.after(() => observation.close());
  const { layer } = observation;
  let response: () => Response;
  const endpoint = await loopbackModel(t, () => response(), "/v1");
  const generate = hostTextGeneration({ homeDirectory: env.home, resolveInference: async () => env.adapter().inference,
    env: { MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: endpoint, MOLIS_WORK_TEXT_MODEL: "fixture" } })!;
  let result!: Awaited<ReturnType<HostTextGeneration>>;
  const track: HostTextGeneration = async (prompt, options) => result = await generate(prompt, options);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "ui", person: true, purpose: "management" } as const;
  const quote = "以后周报都先列风险。";
  const request: AgentMemoryExtractionRequest = { operation_id: "formation", trigger: "run-end", sources: [sources.add("weekly", quote)],
    slots: [{ id: "project-rule", scope: "project", owner: project, origin: "molis", meta: { kind: "convention" } }],
    signal: new AbortController().signal, before_dispatch: async () => {},
    limits: { max_sources: 3, max_slots: 3, max_drafts: 3, max_source_chars: 2000, max_draft_chars: 200, timeout_ms: 15000 } };
  const extractor = memoryExtractor(env.home, () => track);
  const formation = { drafts: [{ slot_id: "d0", text: quote, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote }] }] };
  const a = await memory.write(person, { scope: "project", text: "周报每周五交付" });
  const b = await memory.write(person, { scope: "project", text: "改成每月最后一天汇报" });
  const pairs = { duplicates: [], conflicts: [{ a: a.memory!.memory_id, b: b.memory!.memory_id, why: "提交频率不同" }] };
  const tidy = () => runUpkeep(memory, { homeDirectory: env.home, localHost: host, caller: { ...person, project_id: null }, projects: [project], generate: track });

  async function invalidAnswers(prompt: string, answer: object, check: () => Promise<void>) {
    const json = JSON.stringify(answer);
    for (const text of [json.slice(0, -2), `  Here is the result.\n${json}\n以上是我的建议。  `]) {
      response = () => cogniaModelResponse(text);
      await check();
      assert.equal(result.kept, "structure_invalid");
      layer.flush();
      const saved = observed(layer, (db, keys) => readRecords(db, { run_id: result.run_ref.id, fact: "agent.reply" }).map(record => {
        const ref = record.evidence.find(item => item.role === "reply")?.ref;
        return [record.project_id, record.detail.prompt_id, record.stage, ref?.kind === "snapshot" && snapshotText(db, keys, ref.digest)];
      }));
      assert.deepEqual(saved?.value, [[project, prompt, result.kept, text]]);
    }
  }

  const selection = modelMemorySelection(env.home, () => track);
  const choose = (selector = selection) => selector.select({ caller: person, query: "周报", candidates: [
    { position: 0, text: quote, updated_at_ms: Date.now() },
  ], signal: new AbortController().signal, beforeDispatch: async () => {}, assertCurrent() {} });
  const needsModel = { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" };
  await assert.rejects(choose(modelMemorySelection(env.home, () => undefined)), needsModel);
  await assert.rejects(memoryExtractor(env.home, () => undefined).extract(person, request), needsModel);
  await invalidAnswers("memory.recall", { positions: [0] }, async () => {
    assert.deepEqual((await choose()).positions, []);
  });
  response = () => cogniaScriptedResponse({ name: "submit_answer", input: { positions: [0] } });
  assert.deepEqual((await choose()).positions, [0]);

  await invalidAnswers("memory.extract", formation, async () => {
    assert.deepEqual((await extractor.extract(person, request)).drafts, []);
  });
  // A draft that does not fit is left out alone; the answer itself fits and the others are kept (113-6 §5.4).
  response = () => cogniaScriptedResponse({ name: "submit_answer", input: { drafts: [{ ...formation.drafts[0], evidence: [{ source_id: "s0" }] }, formation.drafts[0]] } });
  assert.deepEqual((await extractor.extract(person, request)).drafts.map(draft => draft.text), [quote]);
  assert.equal(result.kept, undefined);
  response = () => cogniaScriptedResponse({ name: "submit_answer", input: formation });
  assert.deepEqual((await extractor.extract(person, request)).drafts.map(draft => [draft.slot_id, draft.text]), [["project-rule", quote]]);

  await invalidAnswers("memory.tidy", pairs, async () => {
    assert.equal((await tidy()).tidied, false);
    assert.deepEqual(await memory.pairs(person), []);
  });
  // A malformed pair is left out alone; the conflict beside it is kept.
  response = () => cogniaScriptedResponse({ name: "submit_answer", input: { ...pairs, duplicates: [[a.memory!.memory_id]] } });
  assert.equal((await tidy()).tidied, true, "the unchanged memories are still eligible after an invalid answer");
  assert.deepEqual((await memory.pairs(person)).map(pair => [pair.kind, pair.why]), [["conflict", pairs.conflicts[0]!.why]]);
});
