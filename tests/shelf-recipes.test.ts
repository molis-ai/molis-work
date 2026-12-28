import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import test from "node:test";
import { createExtractablePdf, SHELF_BUTTONS, shelfErrors, type ShelfFailure } from "@molis-ai/molis-work-module-shelf";
import { extractMaterial, materialImageTextAvailable } from "@molis-ai/molis-work-service-materials";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack, withPageText } from "./fixtures/page-text.js";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ShelfRouteJobRegistry, shelfAiPorts } from "@molis-ai/molis-work-module-shelf/surface";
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
  const item_ids = [item.item_id, item.item_id];
  for (const duplicate of [
    () => store.runJob({ recipe: "combine", item_ids }),
    () => store.tryRecipe({ replaces: "combine", item_ids, prompt: "Merge" }),
  ]) await assert.rejects(duplicate, { code: "shelf.recipe_unavailable", text_key: "shelf.bar.combine-needs-at-least-two" });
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

/** The Host's model port with nothing behind it: what it was asked, and whether the chosen model reads pictures. */
function askedModel(vision?: boolean) {
  const asked: { materials: string; images: number }[] = [];
  const client: PluginModelClient = {
    choices: () => [{ provider_id: "test", model_id: "m", label: "Test", ...(vision === undefined ? {} : { vision }), reasoning_effort: false }],
    availability: () => ({ available: true }),
    async complete(prompt, request) {
      asked.push({ materials: JSON.stringify(prompt.materials), images: request?.images?.length ?? 0 });
      return { text: "# Together", validateResult: () => {} };
    },
  };
  return { asked, client };
}
const lines = (use: readonly { source: string; used: boolean; reason: string | null }[] | undefined) => (use ?? []).map(({ source, used, reason }) => [source, used, reason]);

test("a folder run reads only the admitted files and checks the copy before sending it to the model", async () => fixture(async home => {
  const { asked, client } = askedModel(), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
  const folder = await store.admitFolder({ name: "docs", entries: [{ relative: "notes/one.md", bytes: Buffer.from("listed") }] });
  const directory = join(home, "plugin-files", "system.shelf", folder.relative_path, "notes");
  writeFileSync(join(directory, "two.md"), "added later");
  const run = () => store.runJob({ recipe: "summarize", item_id: folder.item_id });
  await run();
  assert.match(asked[0]!.materials, /listed/u);
  assert.doesNotMatch(asked[0]!.materials, /two\.md|added later/u);
  writeFileSync(join(directory, "one.md"), "edited");
  await assert.rejects(run, { code: "shelf.hash_changed" });
  await rm(join(directory, "one.md"));
  await assert.rejects(run, { code: "shelf.missing_output" });
  assert.equal(asked.length, 1);
}));

test("a run does without a material it cannot read, says which and why, and each reader gets the reason in their own language", async () => fixture(async home => {
  const { asked, client } = askedModel(), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
  const notes = await store.admit({ filename: "notes.md", bytes: Buffer.from("Doors open at 18:30.") });
  const notice = await store.admit({ filename: "notice.pdf", bytes: createExtractablePdf("East gate only.") });
  const blank = await store.admit({ filename: "blank.pdf", bytes: createExtractablePdf(" ") });
  const { result } = await store.runJob({ recipe: "combine", item_ids: [notes.item_id, notice.item_id, blank.item_id] });
  assert.equal(result!.status, "done");
  assert.equal(asked.length, 1);
  assert.match(asked[0]!.materials, /Doors open/); assert.match(asked[0]!.materials, /East gate/);
  for (const locale of ["zh", "en", "ja"] as const) {
    const shown = withPageText(locale, ["shelf"], () => store.snapshot().results.find(item => item.item_id === result!.item_id)!.material_use);
    assert.deepEqual(lines(shown), [["notes.md", true, null], ["notice.pdf", true, null], ["blank.pdf", false, pagePack("shelf", locale).messages["shelf.use.no-text"]]]);
  }
  assert.equal(store.snapshot().materials.length, 3, "every material is still on the shelf");
}));

test("fewer usable materials than the action takes stop it before the model is asked, and the failed row says which were left out", async () => fixture(async home => {
  const { asked, client } = askedModel(), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
  const notes = await store.admit({ filename: "notes.md", bytes: Buffer.from("facts") }), blank = await store.admit({ filename: "blank.pdf", bytes: createExtractablePdf(" ") });
  await assert.rejects(store.runJob({ recipe: "combine", item_ids: [notes.item_id, blank.item_id] }),
    { code: "shelf.materials_unusable", text_key: "shelf.use.not-enough", text_args: { used: 1, needed: 2 } });
  assert.deepEqual(asked, []);
  const [failed] = store.snapshot().results;
  assert.equal(failed!.status, "failed");
  assert.deepEqual(failed!.material_use!.map(({ item_id, used }) => [item_id, used]), [[notes.item_id, true], [blank.item_id, false]]);
}));

test("a picture is left out only for a model marked as not reading pictures; on its own it leads to the model settings", async () => fixture(async home => {
  const picture = readFileSync(new URL("./fixtures/shelf-ocr-text.png", import.meta.url));
  for (const vision of [false, undefined, true]) {
    const { asked, client } = askedModel(vision), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
    const image = await store.admit({ filename: "plan.png", bytes: picture }), notes = await store.admit({ filename: "notes.md", bytes: Buffer.from("facts") });
    const { result } = await store.runJob({ recipe: "summarize", item_ids: [notes.item_id, image.item_id] });
    assert.deepEqual(result!.material_use!.map(({ used }) => used), [true, vision !== false], String(vision));
    assert.equal(asked[0]!.images, vision === false ? 0 : 1);
    if (vision !== false) continue;
    const album = await store.admitFolder({ name: "album", entries: [{ relative: "a.png", bytes: picture }, { relative: "b.png", bytes: picture }] });
    for (const { item_id } of [image, album]) await assert.rejects(store.runJob({ recipe: "summarize", item_id }), { code: "actions.model_required", recovery: "open_model_settings" });
    assert.equal(asked.length, 1);
  }
}));

test("a web page's file read whole is not called part-read; one cut at the limit is", async () => fixture(async home => {
  const { client } = askedModel(), page = Buffer.from(`<html><body><h1>Venue</h1><p>${"Doors open at 18:30. ".repeat(20)}</p></body></html>`);
  for (const [limit, reason] of [[undefined, undefined], [40, "shelf.use.partial"]] as const) {
    const reader = { extract: (source: Parameters<typeof extractMaterial>[0], options: Parameters<typeof extractMaterial>[1]) => extractMaterial(source, { ...options, limits: { ...options?.limits, ...(limit ? { maxCharacters: limit } : {}) } }) };
    const store = openTestShelfStore(home, materials, shelfAiPorts(client, reader));
    const { result } = await store.runJob({ recipe: "summarize", item_id: (await store.admit({ filename: "venue.html", mime: "text/html", bytes: page })).item_id });
    const stored = JSON.parse(readFileSync(join(home, "plugin-files", "system.shelf", "catalog.json"), "utf8")).items.find((row: { item_id: string }) => row.item_id === result!.item_id);
    assert.deepEqual(stored.material_use.map((line: { used: boolean; reason?: { text_key: string } }) => [line.used, line.reason?.text_key]), [[true, reason]]);
  }
}));

test("truncated redactions keep the copy separate from status in every locale, including custom actions", async () => fixture(async home => {
  const copy = "Call [REDACTED] at 13:00";
  const { client } = askedModel();
  const seen: Array<{ recipe: string; option: string; user_instruction?: string; choice_requirement?: string }> = [];
  const ai = shelfAiPorts({ ...client, async complete(request) {
    seen.push(JSON.parse(request.data));
    return { text: copy, truncated: true, validateResult: () => {} };
  } }, materials);
  const store = openTestShelfStore(home, materials, ai);
  const item = await store.admitText("Call 555 1234 at 13:00", "schedule", false);
  const custom = "Keep the time.\n  Leave the format alone.";
  for (const locale of ["zh", "en", "ja"] as const) {
    const restore = installTextForTest({ locale, packs: [pagePack("workbench", locale), pagePack("shelf", locale)] });
    try {
      const result = (await store.runJob({ recipe: "redact", item_id: item.item_id })).result!;
      assert.equal(seen.at(-1)?.option, "all");
      assert.equal(result.output_truncated, true);
      assert.ok(result.name.startsWith("redacted.partial") && result.relative_path.endsWith(result.name));
      assert.equal(store.readFile(result.item_id).bytes.toString("utf8"), copy);
      assert.equal(store.snapshot().results.find(row => row.item_id === result.item_id)?.output_truncated, true);
      for (const option_id of ["contact", "ids", "all"]) {
        const trial = await store.tryRecipe({ replaces: "redact", item_ids: [item.item_id], option_id, prompt: custom, name: "My copy" });
        assert.equal(trial.text, copy);
        assert.equal(trial.output_truncated, true);
        const request = seen.at(-1)!;
        assert.equal(request.user_instruction, custom);
        assert.equal(request.option, option_id);
        assert.ok(request.choice_requirement);
      }
      assert.equal(new Set(seen.slice(-3).map(request => request.choice_requirement)).size, 3);
    } finally { restore(); }
  }
}));

test("a redacted copy never names its material, and the item says what was left out; other results say it in the file too", async () => fixture(async home => {
  const { asked, client } = askedModel(), reader = { extract: (source: Parameters<typeof extractMaterial>[0], options: Parameters<typeof extractMaterial>[1]) => extractMaterial(source, { ...options, limits: { ...options?.limits, maxCharacters: 40 } }) };
  const store = openTestShelfStore(home, materials, shelfAiPorts(client, reader));
  const page = await store.admit({ filename: "王小明的简历.html", mime: "text/html", bytes: Buffer.from(`<html><body><p>${"Doors open at 18:30. ".repeat(20)}</p></body></html>`) });
  const written = async (recipe: "redact" | "summarize", option_id?: string) => {
    const { result } = await store.runJob({ recipe, item_id: page.item_id, ...(option_id ? { option_id } : {}) });
    assert.ok(result!.material_use![0]!.reason, "read in part");
    return store.readFile(result!.item_id).bytes.toString("utf8");
  };
  const restore = installTextForTest({ locale: "ja", packs: [pagePack("workbench", "ja"), pagePack("shelf", "ja")] });
  try {
    const summary = await written("summarize");
    assert.ok(summary.includes("王小明") && summary.includes(String(pagePack("shelf", "ja").messages["shelf.use.partial"])));
    assert.ok(!summary.includes("partial"), "the saved Japanese document does not expose the reader's status code");
  } finally { restore(); }
  assert.equal(await written("redact", "all"), "# Together");
  assert.deepEqual(asked.map(({ materials }) => materials.includes("王小明")), [true, false], "the model cannot write a name it was not told");
}));

test("many files left out of a folder for one reason are one line to the model and in the file, and each its own line on the item", async () => fixture(async home => {
  const { asked, client } = askedModel(false), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
  const picture = readFileSync(new URL("./fixtures/shelf-ocr-text.png", import.meta.url)), names = Array.from({ length: 40 }, (_, index) => `photos/${index}.png`);
  const folder = await store.admitFolder({ name: "event", entries: [{ relative: "notes.md", bytes: Buffer.from("facts") }, { relative: "old.bin", bytes: Buffer.from([0, 1, 2]) }, ...names.map(relative => ({ relative, bytes: picture }))] });
  const { result } = await store.runJob({ recipe: "summarize", item_id: folder.item_id });
  const { coverage } = JSON.parse(asked[0]!.materials) as { coverage: { source: string; not_used: string; files?: number }[] };
  assert.deepEqual(coverage.map(({ source, not_used, files }) => [source, not_used, files]).sort(), [["event", "no-vision", 40], ["event/old.bin", "unreadable", undefined]]);
  const written = store.readFile(result!.item_id).bytes.toString("utf8");
  assert.equal(written.split("\n").filter(line => line.startsWith("- event")).length, 2);
  assert.equal(result!.material_use!.filter(line => line.inside).length, 41);
}));

test("a very long material name does not make its paid result disappear", async () => fixture(async home => {
  const { client } = askedModel(), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
  const item = await store.admitText("facts", "长".repeat(2500), false);
  const { result } = await store.runJob({ recipe: "summarize", item_id: item.item_id });
  assert.ok(openTestShelfStore(home).findItem(result!.item_id), "the row is still there when the shelf is read again");
}));

test("however many files a folder had to leave out, the paid result stays on the shelf", async () => fixture(async home => {
  const store = openTestShelfStore(home, materials, shelfTestAi(async input => {
    input.used?.([{ item_id: input.sources[0]!.item_id, source: "folder", used: true }, ...Array.from({ length: 12_000 }, (_, index) => ({ item_id: input.sources[0]!.item_id, source: `folder/${index}.bin`, inside: true as const, used: false, reason: { text_key: "shelf.use.unreadable" } }))]);
    return { text: "# Done", execution: shelfTestReceipt };
  }));
  const item = await store.admit({ filename: "notes.md", bytes: Buffer.from("facts") });
  const { result } = await store.runJob({ recipe: "summarize", item_id: item.item_id });
  assert.equal(openTestShelfStore(home).findItem(result!.item_id)?.material_use?.length, 12_001);
}));

test("what concerns the run and not one file still stops it", async () => fixture(async home => {
  const { asked, client } = askedModel();
  const unavailable = { extract: async () => { throw Object.assign(new Error("no extractor"), { code: "material.native_unavailable" }); } };
  const store = openTestShelfStore(home, materials, shelfAiPorts(client, unavailable));
  const items = [await store.admit({ filename: "one.md", bytes: Buffer.from("one") }), await store.admit({ filename: "two.md", bytes: Buffer.from("two") })];
  await assert.rejects(store.runJob({ recipe: "combine", item_ids: items.map(item => item.item_id) }), { code: "shelf.job_failed" });
  assert.deepEqual(asked, []);
}));

test("whoever started a run from the page is told which material it is on, then that the model has them", async () => fixture(async home => {
  const { client } = askedModel(), store = openTestShelfStore(home, materials, shelfAiPorts(client, materials));
  const ids: string[] = [];
  for (const name of ["one.md", "two.md", "three.md"]) ids.push((await store.admit({ filename: name, bytes: Buffer.from(name) })).item_id);
  const seen: unknown[] = [];
  const settled = Promise.withResolvers<void>();
  const jobs: ShelfRouteJobRegistry = new ShelfRouteJobRegistry(() => {
    const view = jobs.read(started.job_id)!;
    if (view.status === "running") { seen.push(view.progress); return; }
    assert.equal("progress" in view, false, "a finished run has no count left");
    settled.resolve();
  });
  const started = jobs.start(() => store.runJob({ recipe: "summarize", item_ids: ids }));
  await settled.promise;
  assert.deepEqual(seen, [1, 2, 3].map(at => ({ phase: "reading", at, total: 3 }) as object).concat({ phase: "writing" }));
  assert.equal(jobs.read(started.job_id)!.status, "succeeded");
  assert.doesNotMatch(readFileSync(join(home, "plugin-files", "system.shelf", "catalog.json"), "utf8"), /"progress"/);
}));
