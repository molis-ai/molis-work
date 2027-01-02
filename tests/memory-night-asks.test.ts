import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { learningModel } from "../apps/local-host/dist/memory/memory-upkeep.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { openTestHome } from "./fixtures/test-home.js";

// Tidying asks the model several questions, one after another, and the person goes on meanwhile. What they forget is in no question after that, and
// their own changes do not wait for the answers.
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true };
const SECRET = "我下个月要离职，先别告诉同事", nothing = { duplicates: [], conflicts: [] };

test("what is forgotten while one question is out is in none of those after it: of another place, of the same one, or of another card", { timeout: 90_000 }, async t => {
  const category = { category_id: "c", shown: { name: "C", keeps: "", open_when: "" }, model: { keeps: "", open_when: "" }, suggests_everywhere: false }, card = (card_id: string) => ({ ...category, card_id });
  const open = async () => {
    const service = await (await memoryServiceHome(t, { projects: ["p"], cards: { opens: () => "usual", closed: () => false, brought: () => [{ provider_id: "x", name: "X", categories: [{ ...category, cards: ["a", "b"].map(card) }] }] } as never })).open();
    let nth = 0;
    const keep = async (text: string, spaces: string[], card_id?: string) => (await service.write({ ...person, operation_id: `keep-${nth++}` }, { text, spaces, kind: "fact", ...(card_id ? { card_id } : {}) })).memory!.memory_id;
    /** Which questions had it: it is forgotten as the first comes back. */
    const asked: boolean[] = [], forgetting = (id: string) => async (texts: readonly string[]) => { if (asked.push(texts.includes(SECRET)) === 1) await service.forget({ ...person, operation_id: "forget" }, [id]); };
    return { service, keep, asked, forgetting };
  };
  {
    const { service, keep, asked, forgetting } = await open();
    await keep("我喜欢短句", ["*"]); await keep("我住在杭州", ["*"]);
    const gone = forgetting(await keep(SECRET, ["p"])); await keep("这个项目周五发版", ["p"]); await keep("发版前先跑检查", ["p"]);
    await service.upkeep({ ...person, operation_id: "u" }, { asked: true, tidy: async entries => { await gone(entries.map(one => one.text)); return nothing; } });
    assert.deepEqual(asked, [false, false], "another place");
  }
  {
    const { service, keep, asked, forgetting } = await open(), gone = forgetting(await keep(SECRET, ["*"]));
    for (let at = 0; at < 6; at++) await keep(`第 ${at} 条 ${String(at).repeat(8_000)}`, ["*"]);
    await service.upkeep({ ...person, operation_id: "u" }, { asked: true, tidy: async entries => { await gone(entries.map(one => one.text)); return nothing; } });
    assert.ok(asked.length > 2, `${asked.length} questions`);
    assert.deepEqual(asked.slice(1).filter(Boolean), [], "the same place, in portions");
  }
  {
    const { service, keep, asked, forgetting } = await open();
    await keep("甲一", ["*"], "x/c/a"); await keep("甲二", ["*"], "x/c/a");
    const gone = forgetting(await keep(SECRET, ["*"], "x/c/b")); await keep("乙二", ["*"], "x/c/b"); await keep("乙三", ["*"], "x/c/b");
    await service.upkeep({ ...person, operation_id: "u" }, { asked: true, patterns: async data => { await gone(data.memories.map(one => one.text)); return { patterns: [], file: [], new_cards: [] }; } });
    assert.deepEqual(asked, [false, false], "another card");
  }
});

test("while 整理 waits for the model, the person forgets and keeps things as ever", { timeout: 90_000 }, async t => {
  const f = await openTestHome(t), keep = async (text: string) => (await f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "fact", spaces: ["*"] })).memory!.memory_id;
  const id = await keep("我喜欢短句"); await keep("我住在杭州");
  const answers = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  t.after(learningModel.bind(f.home, (async (_prompt: string, options: { beforeDispatch?: () => unknown }) => {
    await options.beforeDispatch?.(); asked.resolve(); await answers.promise;
    return { value: "{}", structured: nothing, run_ref: { kind: "run", id: "m", revision: 1 }, state: "completed", configuredModel: "x", reportedModels: [], usage: [], attempts: [], validateResult() {} };
  }) as never));
  const tidied = f.web.post("/api/memory/upkeep", {});
  await asked.promise;
  await f.web.post("/api/memory/forget", { memory_ids: [id], operation_id: randomUUID() });
  await keep("新的一条");
  const { rows } = await f.web.get<{ rows: { text: string }[] }>("/api/memory/board");
  assert.deepEqual(rows.map(row => row.text).sort(), ["我住在杭州", "新的一条"].sort());
  answers.resolve();
  await tidied;
});
