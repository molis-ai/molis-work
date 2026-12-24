import "./fixtures/own-home.js";
import { INBOX_PLUGIN_ID } from "@molis-ai/molis-work-plugin-inbox";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hostTextGeneration } from "@molis-ai/molis-work-service-models";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { promptCallData, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import type { PagesInputSnapshot } from "@molis-ai/molis-work-plugin-pages/contract";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { pagesTestPorts } from "./fixtures/pages-actions.js";

// The plugin text model has no size limit of its own: Pages hands it every material whole, and keeps every material whole in the
// document it writes. The one real limit is the size one document can hold.
const PROJECT = "prompt-budget-project";
const snapshot = (body: string) => ({ entry_plugin_uuid: INBOX_PLUGIN_ID, entry_id: "entry", item_id: "item", revision: 1, title: "材料", body,
  url: null, source_label: "来源", captured_at: "initial", provenance: [] } satisfies PagesInputSnapshot);

async function fixture(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "pages-prompt-budget-")), store = openPagesStore(home, PROJECT);
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const prompts: PromptCall[] = [];
  const { actions } = pagesTestPorts(store, PROJECT, { complete: async prompt => {
    prompts.push(prompt);
    return { text: "整理结果", validateResult: () => {} };
  } });
  return { store, actions, prompts };
}

test("RAC-2739/RAC-2740 materials, title and requirements far past the old budget reach the model and the document whole", async t => {
  const f = await fixture(t);
  const body = `第一段 "引号"  两个空格\n\n${"😀材料".repeat(100_000)}\n最后一行`;
  const title = "标".repeat(500) + "🟢", instructions = `要求：\n${"求".repeat(10_000)}`;
  const made = await f.actions.invoke(pagesActions.generate, { request_id: "long-materials", request_hash: "long", title, instructions, inputs: [snapshot(body)] }) as { document: { title: string; body: unknown } };
  assert.equal(made.document.title, title, "the title is stored as given");
  assert.equal(f.prompts.length, 1, "the real generation built and sent one prompt");
  const prompt = f.prompts[0]!;
  assert.deepEqual(prompt.materials, { source: "pages.generate-from-materials", title, inputs: [snapshot(body)] });
  const message = promptCallData(prompt).text;
  assert.ok(message.includes(JSON.stringify([snapshot(body)])), "the prompt carries every material whole");
  assert.ok(prompt.data === instructions, "and the person's requirements whole");
  assert.ok(JSON.stringify(made.document.body).includes(JSON.stringify("😀材料".repeat(100_000)).slice(1, -1)), "the document keeps the material whole");
  // Dispatch through the production Host port with an observable model resolver: the Host takes the whole prompt too.
  let inferenceCalls = 0;
  const port = hostTextGeneration({ env: { MOLIS_WORK_TEXT_API_KEY: "test-key", MOLIS_WORK_TEXT_BASE_URL: "https://model.invalid",
    MOLIS_WORK_TEXT_MODEL: "test-model", MOLIS_WORK_TEXT_API_FORMAT: "anthropic-messages" },
    resolveInference: async () => { inferenceCalls += 1; throw new Error("the stub model was reached"); } });
  assert.ok(port, "the Host offers its text port");
  await assert.rejects(port(message), (error: unknown) => {
    // The stub's failure surfaces as the Host's provider failure (the old copy "模型请求失败" is now this code and dictionary key).
    assert.ok(error instanceof ActionError, "the full request reached model resolution");
    assert.equal(error.code, "model_provider.provider_failed", "the full request reached model resolution");
    assert.equal(error.text_key, "common.error.model-unavailable");
    return true;
  });
  assert.equal(inferenceCalls, 1, "the Host reached the injected resolveInference stub exactly once");
});

test("RAC-2739/RAC-2740 materials one document cannot hold are refused with the reason, before the model is asked", async t => {
  const f = await fixture(t);
  await assert.rejects(f.actions.invoke(pagesActions.generate, { request_id: "too-big", request_hash: "big", title: "材料", instructions: "整理",
    inputs: [snapshot("a".repeat(800_000)), snapshot("b".repeat(800_000))] }), { code: "pages.body_too_large", text_key: "pages.error.materials-too-large" });
  assert.equal(f.prompts.length, 0, "the refused request never built or sent a prompt");
  assert.equal(f.store.generation("too-big"), null, "and it leaves no generation record");
});
