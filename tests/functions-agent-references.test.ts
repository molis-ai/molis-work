import { judgeWith, NO_JUDGE } from "./fixtures/judgment-provider.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";
import { mapJudgmentChoice } from "@molis-ai/molis-work-contracts/modules/functions";

const reference = { capability_id: "unknown.notes.save", provider_id: "original-provider" };
const criteria = [{ key: "save", description: "Save the note" }, { key: "skip", description: "No change" }];

test("unmapped criterion keys cannot inherit a recommendation, and no verdict does not mean false", async t => {
  const home = await mkdtemp(join(tmpdir(), "agent-reference-keys-"));
  const service = createFunctionsService({ home, provider: judgeWith(() => ({ choice: "constructor" })) });
  t.after(async () => { service.close(); await rm(home, { recursive: true, force: true }); });
  const draft = service.create({ primitive: "choice" });
  const current = service.update(draft.id, { instructions: "Pick", use_id: "agent.mcp",
    criteria: [{ key: "constructor", description: "Build" }, criteria[1]!], action_map: { skip: reference } });
  assert.deepEqual((await service.invoke(current.function_key, "Choose")).recommended_actions, []);
  assert.equal(mapJudgmentChoice(current, { choice: "constructor" }), "constructor");
  const { primitive, criteria: answers } = service.create({ primitive: "noul" });
  assert.equal(mapJudgmentChoice({ primitive, criteria: answers, option_map: { false: "reject" } }, { holds: null }), null);
});

test("Choice returns only the selected precise recommendation and original history survives store reopening", async () => {
  const home = await mkdtemp(join(tmpdir(), "agent-references-"));
  let choice: string | null = "save";
  const provider = judgeWith(() => ({ choice }));
  const open = () => createFunctionsService({ home, provider });
  let service = open();
  try {
    const draft = service.create({ primitive: "choice" });
    service.update(draft.id, { use_id: "agent.mcp", instructions: "Choose", criteria, action_map: { save: reference } });
    await service.preview(draft.id, "Example");
    const published = service.get(draft.id);
    assert.deepEqual((await service.invoke(published.function_key, "Save")).recommended_actions, [reference]);
    choice = "skip";
    assert.deepEqual((await service.invoke(published.function_key, "Skip")).recommended_actions, []);
    choice = null;
    const uncertain = await service.invoke(published.function_key, "Unclear");
    assert.equal(uncertain.status, "needs_review"); assert.deepEqual(uncertain.recommended_actions, []);
    const history = service.listJudgments();
    assert.equal(history.length, 3); assert.deepEqual(history[2]?.recommended_actions, [reference]);
    service.close(); service = open();
    assert.deepEqual(service.get(draft.id), published); assert.deepEqual(service.listJudgments(), history);
  } finally { service.close(); await rm(home, { recursive: true, force: true }); }
});

test("Agent maps retain unavailable identities, reject incomplete references, and prune only removed output keys or an explicit purpose change", async () => {
  const home = await mkdtemp(join(tmpdir(), "agent-map-draft-"));
  const service = createFunctionsService({ home, provider: NO_JUDGE });
  try {
    const draft = service.create({ primitive: "choice" });
    service.update(draft.id, { use_id: "agent.mcp", criteria, action_map: { save: reference } });
    assert.deepEqual(service.update(draft.id, { name: "Changed title" }).action_map, { save: reference });
    for (const bad of [{ capability_id: reference.capability_id }, { ...reference, capability_id: "" }, { ...reference, provider_id: "bad provider" }]) {
      assert.throws(() => service.update(draft.id, { action_map: { save: bad } as never }), { code: "functions.invalid" });
    }
    assert.deepEqual(service.get(draft.id).action_map, { save: reference });
    const replaced = service.update(draft.id, { criteria: [{ key: "read", description: "Read" }, criteria[1]!] });
    assert.deepEqual(replaced.action_map, {});
    service.update(draft.id, { criteria, action_map: { save: reference } });
    assert.deepEqual(service.update(draft.id, { use_id: null }).action_map, {});
  } finally { service.close(); await rm(home, { recursive: true, force: true }); }
});
