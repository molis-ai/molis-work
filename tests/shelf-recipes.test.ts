import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import test from "node:test";
import { SHELF_BUTTONS, shelfErrors, type ShelfFailure } from "@molis-ai/molis-work-module-shelf";
import { extractMaterial } from "../apps/local-host/dist/material-extraction.js";
import { materialImageTextAvailable } from "../apps/local-host/dist/material-extraction.js";
import { pagePack, withPageText } from "./fixtures/page-text.js";
import { shelfTestAi, shelfTestReceipt } from "./shelf-test-ai.js";
import { openTestShelfStore } from "./shelf-direct-actions.js";

async function fixture(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "shelf-recipes-"));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true }); }
}
const materials = { extract: extractMaterial, imageTextAvailable: materialImageTextAvailable };

test("automatic recipes require a configured model; local extraction works without one", async () => fixture(async home => {
  const store = openTestShelfStore(home, materials);
  const snapshot = await store.snapshot();
  assert.equal(snapshot.recipes.find(recipe => recipe.recipe === "summarize")?.available, false);
  assert.ok(snapshot.ai && !snapshot.ai.available);
  assert.deepEqual([snapshot.ai.code, snapshot.ai.text_key], ["actions.model_required", "common.error.model-required"]);
  const sample = await store.seedSample();
  await assert.rejects(store.runJob({ recipe: "summarize", item_id: sample.item_id }), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
  assert.equal((await store.runJob({ recipe: "extract_text", item_id: sample.item_id })).job.runtime, "pdfkit");
}));

test("every AI recipe preserves source identity, reads the shelf's own copies, and stores the complete execution receipt", async () => fixture(async home => {
  const ai = shelfTestAi(async (input, control) => {
    await control.beforeEffect?.();
    // The model port reads the shelf's own copy through Shelf's files; there is no second one.
    const copy = input.sources[0]!.relative_path;
    assert.equal(copy, one.relative_path);
    assert.match(Buffer.from(input.files.read(copy)!).toString("utf8"), /12 万元/);
    return { text: input.recipe === "extract_structure" && input.option_id === "json" ? '{"amount":120000}' : "# 摘要\n\n总价 12 万元。", execution: shelfTestReceipt };
  });
  const origin = join(home, "报价.md"); writeFileSync(origin, "总价 12 万元。");
  // The platform keeps the original (Shelf S3): here only the first copy has one, read back so each run compares it first.
  const registered = new Set<string>();
  const store = openTestShelfStore(home, { ...materials, readOriginal: async (itemId: string) => {
    if (!registered.has(itemId)) throw Object.assign(new Error("没有登记原件"), { code: "material.original.not_registered" });
    return { bytes: readFileSync(origin) };
  } }, ai);
  const original = readFileSync(origin), hash = createHash("sha256").update(original).digest("hex");
  const one = await store.admit({ filename: "报价.md", bytes: original }); registered.add(one.item_id);
  const two = await store.admit({ filename: "补充.md", bytes: Buffer.from("人力 12 万元。") });
  for (const recipe of SHELF_BUTTONS.filter(recipe => recipe.requires_agent)) {
    for (const choice of recipe.choices) {
      const out = await store.runJob({ recipe: recipe.recipe, item_ids: recipe.recipe === "combine" ? [one.item_id, two.item_id] : [one.item_id], option_id: choice.id });
      assert.equal(out.job.status, "succeeded"); assert.equal(out.job.runtime, "prologue");
      assert.deepEqual(store.readFile(one.item_id).bytes, original, "a run leaves the copy it read as it was");
      assert.equal(out.origin_hash, hash); assert.deepEqual(readFileSync(origin), original);
      assert.deepEqual(out.job.execution, shelfTestReceipt);
      assert.equal(out.job.option_id, choice.id);
      const output = recipe.recipe === "extract_structure" && choice.id !== "json" ? "extracted.md" : recipe.output_file;
      const stem = output.slice(0, -extname(output).length);
      assert.ok(out.result!.name.startsWith(stem) && out.result!.name.endsWith(extname(output)), `${out.result!.name} is ${output}, numbered when the name is taken`);
      assert.ok(out.result!.name.endsWith(choice.id === "json" ? ".json" : ".md"));
      assert.ok(out.result!.source_item_ids.includes(one.item_id));
    }
  }
  const result = (await store.snapshot()).results[0]!;
  await store.deleteCopy(result.item_id);
  assert.equal(existsSync(join(home, "plugin-files", "system.shelf", result.relative_path!)), false);
  assert.deepEqual(readdirSync(join(home, "plugin-files", "system.shelf")).sort(), ["catalog.json", "files"]);
}));

test("a failed model response retains its reason and receipt without a fake deliverable", async () => fixture(async home => {
  const store = openTestShelfStore(home, materials, shelfTestAi(async () => {
    const error: ShelfFailure = shelfErrors.job_failed("Test generation timed out", { key: "common.error.timeout" }); error.execution = shelfTestReceipt; throw error;
  }));
  const item = await store.admit({ filename: "材料.md", bytes: Buffer.from("事实") });
  await assert.rejects(store.runJob({ recipe: "summarize", item_id: item.item_id }), { code: "shelf.job_failed" });
  const failed = (await store.snapshot()).results[0]!;
  assert.equal(failed.status, "failed"); assert.equal(failed.relative_path, ""); assert.deepEqual(failed.source_item_ids, [item.item_id]);
  assert.throws(() => store.readFile(failed.item_id), { code: "shelf.missing_output" });
  const catalog = JSON.parse(readFileSync(join(home, "plugin-files", "system.shelf", "catalog.json"), "utf8"));
  assert.deepEqual(catalog.jobs[0].execution, shelfTestReceipt);
  assert.deepEqual(catalog.jobs[0].error, { code: "shelf.job_failed", text_key: "common.error.timeout" });
  assert.deepEqual(catalog.items.find((row: { item_id: string }) => row.item_id === failed.item_id).failure_reason, catalog.jobs[0].error);
  for (const locale of ["zh", "en", "ja"]) {
    const reopened = openTestShelfStore(home);
    const reason = withPageText(locale, ["shelf"], () => reopened.snapshot().results[0]!.failure_reason);
    assert.equal(reason, pagePack("workbench", locale).messages["common.error.timeout"]);
  }
}));

test("kind and minimum selection checks still precede model dispatch", async () => fixture(async home => {
  let calls = 0;
  const store = openTestShelfStore(home, materials, shelfTestAi(async () => { calls++; throw new Error("must not dispatch"); }));
  const item = await store.admit({ filename: "材料.md", bytes: Buffer.from("事实") });
  await assert.rejects(store.runJob({ recipe: "combine", item_ids: [item.item_id] }), { code: "shelf.recipe_unavailable", text_key: "shelf.bar.combine-needs-at-least-two" });
  const image = await store.admit({ filename: "image.png", mime: "image/png", bytes: Buffer.from([1, 2]) });
  await assert.rejects(store.runJob({ recipe: "translate", item_id: image.item_id }), { code: "shelf.recipe_unavailable", text_key: "shelf.recipe.unsupported-kind" });
  assert.equal(calls, 0);
}));

test("local Vision still extracts the original image without a model", async t => {
  if (process.platform !== "darwin") { t.skip("Vision requires macOS"); return; }
  await fixture(async home => {
    assert.equal(materialImageTextAvailable(), true);
    const store = openTestShelfStore(home, materials);
    const item = await store.admit({ filename: "截图.png", mime: "image/png", bytes: readFileSync(new URL("./fixtures/shelf-ocr-text.png", import.meta.url)) });
    const out = await store.runJob({ recipe: "extract_text", item_id: item.item_id, option_id: "en" });
    assert.equal(out.result?.name, "ocr.md"); assert.equal(out.job.runtime, "vision"); assert.match(out.result?.preview_text ?? "", /SHELF/);
  });
});
