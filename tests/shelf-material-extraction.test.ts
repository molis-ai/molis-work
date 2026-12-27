import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createExtractablePdf, hashBytes } from "@molis-ai/molis-work-module-shelf";
import { shelfActions as a, shelfAiPorts, shelfStorePorts, SHELF_ACTION_PERMISSIONS } from "@molis-ai/molis-work-module-shelf/surface";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { shelfStoreProvider, openTestShelfStore } from "./shelf-direct-actions.js";
import { extractMaterial, materialImageTextAvailable, materialOcrLanguages } from "@molis-ai/molis-work-service-materials";
import { typedActionClient } from "./fixtures/typed-actions.js";

const caller: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
const pdf = createExtractablePdf("Preserve the original PDF and this preview.");

for (const stop of ["cancel", "revoke", "withdraw", "copy-change", "job-cancel"] as const) {
  // SLIM-10: only a withdrawal stops the commit. A copy changed meanwhile keeps the result, read from the version the run started with.
  const title = stop === "copy-change" ? "Shelf keeps the extraction of the copy the run opened when that copy changes during Host extraction, and can recover"
    : `Shelf ${stop} during Host extraction cannot commit an output or failure result and can recover`;
  test(title, { timeout: 20_000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), "shelf-extraction-")), controller = new AbortController();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let paused = false, allowed = true;
    let extractionSignal: AbortSignal | undefined;
    const registration = shelfStoreProvider(() => openTestShelfStore(home, { extract: async (source, options) => {
      const extracted = await extractMaterial(source, options);
      if (paused) { extractionSignal = options?.signal; entered.resolve(); await release.promise; }
      return extracted;
    } }));
    const service = typedActionClient(new ActionService()); let dispose = service.registerProvider(registration);
    const context = { ...caller, signal: controller.signal, validate_authority: () => {
      if (!allowed) throw new ActionError("actions.forbidden", "revoked during extraction", { text_key: "" });
    } };
    let pending: Promise<unknown> | undefined, rejected: Promise<void> | undefined;
    try {
      const { item } = await service.invoke(caller, a.admit, { filename: "source.pdf", bytes_base64: pdf.toString("base64"), mime: "application/pdf" });
      assert.match(item.preview_text!, /Preserve the original PDF/);
      const store = openTestShelfStore(home), copy = join(home, "plugin-files", "system.shelf", item.relative_path), before = (await store.snapshot()).results;
      paused = true;
      pending = service.invoke(context, a.extract, { recipe: "extract_text", item_id: item.item_id });
      const code = stop === "cancel" ? undefined : stop === "revoke" ? "actions.forbidden" : stop === "withdraw" ? "actions.provider_changed" : "shelf.cancelled";
      if (stop !== "copy-change") rejected = assert.rejects(pending, code ? { code } : { name: "AbortError" });
      await entered.promise;
      const job = (await store.snapshot()).running_jobs[0]!; assert.ok(job);
      const fast = await service.invoke(caller, a.admit, { text: "Another material while parsing", title: "fast" });
      assert.equal(fast.item.kind, "markdown");
      if (stop === "cancel") {
        await store.hide(item.item_id);
        assert.equal(store.readFile(item.item_id).item.hidden, true);
        await assert.rejects(store.deleteCopy(item.item_id), { code: "shelf.busy" });
        controller.abort();
      }
      if (stop === "revoke") allowed = false;
      if (stop === "withdraw") dispose();
      if (stop === "copy-change") await writeFile(copy, createExtractablePdf("Edited while reading"));
      if (stop === "job-cancel") assert.equal((await service.invoke(caller, a.cancelJob, { job_id: job.job_id })).job.status, "cancelled");
      if (stop === "cancel" || stop === "job-cancel") assert.equal(extractionSignal?.aborted, true, "cancellation reaches the actual extractor");
      release.resolve();
      if (stop === "copy-change") {
        const kept = await pending as { job: { status: string }; result?: { preview_text?: string } };
        assert.equal(kept.job.status, "succeeded");
        assert.match(kept.result!.preview_text!, /Preserve the original PDF/, "the result is the text of the copy the run opened");
        assert.doesNotMatch(kept.result!.preview_text!, /Edited while reading/);
      } else {
        await rejected;
        assert.deepEqual((await store.snapshot()).results, before);
        assert.deepEqual((await readdir(join(home, "plugin-files", "system.shelf", "files"))).sort(), [item.item_id, fast.item.item_id].sort(), "nothing of the stopped run was filed");
      }
      assert.deepEqual((await store.snapshot()).running_jobs, []);
      if (stop === "copy-change") await writeFile(copy, pdf);
      assert.equal(hashBytes(store.readFile(item.item_id).bytes), item.origin_hash);
      await store.hide(item.item_id); // A terminated execution cannot keep the material busy for another 20 minutes.
      allowed = true; paused = false;
      if (stop === "withdraw") dispose = service.registerProvider(registration);
      const fresh = await service.invoke(caller, a.admit, { filename: "fresh.pdf", bytes_base64: pdf.toString("base64") });
      const result = await service.invoke(caller, a.extract, { recipe: "extract_text", item_id: fresh.item.item_id });
      assert.equal(result.job.status, "succeeded"); assert.match(result.result!.preview_text!, /Preserve the original PDF/);
    } finally {
      controller.abort(); release.resolve(); await Promise.allSettled([...(pending ? [pending] : []), ...(rejected ? [rejected] : [])]);
      dispose(); await rm(home, { recursive: true, force: true });
    }
  });
}

test("PDF admission cancellation after parsing leaves no saved copy", async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-preview-")), controller = new AbortController();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const service = new ActionService();
  const dispose = service.registerProvider(shelfStoreProvider(() => openTestShelfStore(home, { extract: async (source, options) => {
    const result = await extractMaterial(source, options); entered.resolve(); await release.promise; return result;
  } })));
  const pending = service.invoke({ ...caller, signal: controller.signal }, a.admit, { filename: "late.pdf", bytes_base64: pdf.toString("base64") });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  try {
    await entered.promise; controller.abort(); release.resolve(); await rejected;
    // The folders appear with the first write now, not when the shelf is opened: a shelf nothing was saved to may not have `files/` yet.
    const copies = join(home, "plugin-files", "system.shelf", "files");
    assert.deepEqual(existsSync(copies) ? await readdir(copies) : [], []);
  } finally { controller.abort(); release.resolve(); await Promise.allSettled([pending, rejected]); dispose(); await rm(home, { recursive: true, force: true }); }
});

test("Shelf preserves all selected PDF/image materials, OCR language and line-level uncertainty", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("modules/shelf/locales/zh.json")] }));
  const home = await mkdtemp(join(tmpdir(), "shelf-mixed-extract-"));
  const seen: unknown[] = [];
  const store = openTestShelfStore(home, { imageTextAvailable: () => true, extract: async (source, options) => {
    if (source.file_name.endsWith(".pdf")) return extractMaterial(source, options);
    seen.push(options?.ocrLanguages);
    return { text: "Clear\nUncertain\nUnknown", extractor: "fixture", pages: [{ number: 1, text: "Clear\nUncertain\nUnknown", method: "ocr", confidence: 0.8,
      lines: [{ text: "Clear", confidence: 0.99 }, { text: "Uncertain", confidence: 0.4 }, { text: "Unknown", confidence: null }] }],
      coverage: { status: "partial", processed_pages: 1, total_pages: 2, issues: ["仅提取第一张图片"] } };
  } });
  try {
    const first = await store.admit({ filename: "one.pdf", bytes: pdf });
    const second = await store.admit({ filename: "two.pdf", bytes: createExtractablePdf("Second selected document") });
    const third = await store.admit({ filename: "scan.png", bytes: Buffer.from("fixture bytes") });
    const surface = shelfStorePorts(() => store, () => ({ available: true }), undefined, async () => ["fr-FR"]);
    const recipe = (await surface.snapshot()).recipes.find(item => item.recipe === "extract_text");
    const french = recipe?.choices.find(choice => choice.id === "fr-FR");
    assert.ok(french, "the language reported by the device is offered on the Shelf");
    const result = await store.runJob({ recipe: "extract_text", item_ids: [first.item_id, second.item_id, third.item_id], option_id: french.id });
    assert.deepEqual(seen, [["fr-FR"]]);
    const text = store.readFile(result.result!.item_id).bytes.toString("utf8");
    for (const expected of ["## one.pdf", "Preserve the original", "## two.pdf", "Second selected document", "## scan.png", "仅提取第一张图片"]) assert.ok(text.includes(expected), expected);
    assert.ok(text.includes("Clear\nUncertain（待确认）\nUnknown（待确认）"), "only the low and unknown confidence lines are marked");
    assert.doesNotMatch(text, /Clear（待确认）/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("each item says who can read it: a picture needs text recognition here and a format the model takes there, and a sensitive or reference-only one is read by nobody", async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-readable-"));
  try {
    let ocr = false;
    const store = openTestShelfStore(home, { extract: extractMaterial, imageTextAvailable: () => ocr });
    const bytes = Buffer.from("fixture bytes");
    await store.admit({ filename: "scan.png", bytes });
    await store.admit({ filename: "IMG_0042.HEIC", bytes });
    await store.admit({ filename: "logo.svg", bytes, mime: "image/svg+xml" });
    // The type says it is a picture where the name does not.
    await store.admit({ filename: "clipboard.v2", bytes, mime: "image/png" });
    await store.admit({ filename: "main.py", bytes });
    await store.admit({ filename: "合同.docx", bytes, sensitive: true });
    await store.admit({ filename: "录屏.mov", reference_only: true, size_bytes: 900_000_000 });
    const readable = () => Object.fromEntries(store.snapshot().materials.map(item => [item.name, [item.readable.device, item.readable.model]]));
    assert.deepEqual(readable(), {
      "scan.png": ["no_ocr", "yes"], "IMG_0042.HEIC": ["no_ocr", "format"], "logo.svg": ["format", "format"], "clipboard.v2": ["no_ocr", "yes"],
      "main.py": ["yes", "yes"], "合同.docx": ["sensitive", "sensitive"], "录屏.mov": ["reference_only", "reference_only"],
    });
    ocr = true;
    assert.deepEqual(readable()["IMG_0042.HEIC"], ["yes", "format"]);
    assert.doesNotMatch(readFileSync(join(home, "plugin-files", "system.shelf", "catalog.json"), "utf8"), /"readable"/, "it is this device's answer, never the item's");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("the packaged Vision catalog offers French and its recognizer reads the selected languages", { skip: process.platform !== "darwin", timeout: 60_000 }, async () => {
  assert.equal(materialImageTextAvailable(), true);
  const home = await mkdtemp(join(tmpdir(), "shelf-vision-languages-"));
  try {
    const french = (await materialOcrLanguages()).find(tag => new Intl.Locale(tag).language === "fr");
    assert.ok(french, "French is available through the installed Vision engine");
    const fixture = join(home, "image.swift");
    await writeFile(fixture, `import Foundation
import AppKit
let rect = NSRect(x: 0, y: 0, width: 1400, height: 440)
let image = NSImage(size: rect.size)
image.lockFocus(); NSColor.white.setFill(); rect.fill()
for (text, y) in [("Shared Material Reader", 320.0), ("Crème brûlée", 200.0), ("材料提取", 80.0)] {
  (text as NSString).draw(at: NSPoint(x: 80, y: y), withAttributes: [.font: NSFont.systemFont(ofSize: 64), .foregroundColor: NSColor.black])
}
image.unlockFocus()
let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
`);
    execFileSync("swift", [fixture, join(home, "source.png")], { timeout: 30_000 });
    const bytes = readFileSync(join(home, "source.png"));
    for (const languages of [["en-US"], ["zh-Hans"], ["zh-Hans", "en-US"], [french]]) {
      const result = await extractMaterial({ file_name: "scan.png", blob: blobFromBytes(bytes) }, { ocrLanguages: languages });
      if (languages.some(language => language === "en-US")) assert.match(result.text, /Shared Material Reader/);
      if (languages.includes(french)) assert.ok(result.text.includes("Crème brûlée"), result.text);
      if (languages.some(language => language === "zh-Hans")) assert.match(result.text, /材料提取/);
      assert.ok(result.pages[0]!.lines!.length > 0);
      assert.equal(result.pages[0]!.lines!.map(line => line.text).join("\n"), result.pages[0]!.text);
      assert.ok(result.pages[0]!.lines!.every(line => line.confidence !== null && line.confidence >= 0 && line.confidence <= 1));
    }
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("Shelf retains 32 MiB admissions while the common extractor keeps its smaller default", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-pdf-limit-"));
  const split = pdf.indexOf("startxref");
  const large = Buffer.concat([pdf.subarray(0, split), Buffer.alloc(26 * 1024 * 1024, 32), pdf.subarray(split)]);
  const store = openTestShelfStore(home, { extract: extractMaterial });
  try {
    await assert.rejects(extractMaterial({ file_name: "large.pdf", blob: blobFromBytes(large) }), { code: "material.invalid_data" });
    const item = await store.admitFile({ filename: "large.pdf", bytes: large });
    assert.match(item.preview_text!, /Preserve the original PDF/);
    assert.equal(item.size_bytes, large.length);
    assert.equal(hashBytes(store.readFile(item.item_id).bytes), hashBytes(large));
    await assert.rejects(store.admitFile({ filename: "too-large.pdf", bytes: Buffer.alloc(32 * 1024 * 1024 + 1) }), { code: "shelf.too_large" });
    await assert.rejects(extractMaterial({ file_name: "test.pdf", blob: blobFromBytes(pdf) }, { limits: { maxBytes: 32 * 1024 * 1024 + 1 } }), { code: "material.invalid_limits" });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("an old running record without a live execution is preserved without replay and can be explicitly cancelled", async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-interrupted-"));
  let calls = 0;
  const ports = { extract: (...args: Parameters<typeof extractMaterial>) => { calls++; return extractMaterial(...args); } };
  try {
    const store = openTestShelfStore(home, ports);
    const item = await store.admit({ filename: "source.pdf", bytes: pdf });
    const completed = await store.runJob({ recipe: "extract_text", item_id: item.item_id });
    const file = join(home, "plugin-files", "system.shelf", "catalog.json"), catalog = JSON.parse(readFileSync(file, "utf8"));
    catalog.jobs.push({ ...completed.job, job_id: "interrupted", status: "running", result_item_id: null, finished_at: null });
    await writeFile(file, JSON.stringify(catalog));
    const before = readFileSync(file, "utf8"), reopened = openTestShelfStore(home, ports);
    assert.deepEqual((await reopened.snapshot()).running_jobs, []);
    assert.equal(calls, 1); assert.equal(readFileSync(file, "utf8"), before);
    await reopened.hide(item.item_id);
    assert.equal((await reopened.cancelJob("interrupted")).status, "cancelled");
    assert.equal(calls, 1); assert.equal((await reopened.snapshot()).results.length, 1);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("M24 Shelf 全部四处提取点均不挂固定墙钟、长耗时不被截杀、预览失败仍收原件且取消零写入", { timeout: 20_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "shelf-m24-"));
  const seenOptions: Array<{ file: string; timeoutMs: number | undefined; maxBytes: number | undefined; abortedOnEntry: boolean }> = [];
  let gateQueue: Array<{ entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }> = [];
  let failPreviewOnce = false;

  const materials = {
    extract: async (source: Parameters<typeof extractMaterial>[0], options: Parameters<typeof extractMaterial>[1]) => {
      seenOptions.push({
        file: source.file_name,
        timeoutMs: options?.timeoutMs,
        maxBytes: options?.limits?.maxBytes,
        abortedOnEntry: Boolean(options?.signal?.aborted),
      });
      if (failPreviewOnce && source.file_name === "preview.pdf") {
        failPreviewOnce = false;
        throw new Error("preview parse boom");
      }
      const gate = gateQueue.shift();
      if (gate) {
        gate.entered.resolve();
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(options?.signal?.reason instanceof Error ? options.signal.reason : new DOMException("Aborted", "AbortError"));
          if (options?.signal?.aborted) { onAbort(); return; }
          options?.signal?.addEventListener("abort", onAbort, { once: true });
          void gate.release.promise.then(() => {
            options?.signal?.removeEventListener("abort", onAbort);
            resolve();
          });
        });
      }
      return extractMaterial(source, options);
    },
  };
  const model: PluginModelClient = {
    choices: () => [{ provider_id: "fixture", model_id: "text", label: "Fixture", vision: false, reasoning_effort: false }],
    availability: () => ({ available: true }),
    async complete() {
      return { text: "# 摘要\n\n长耗时提取后的摘要结果。", validateResult: () => {} };
    },
  };
  const ai = shelfAiPorts(model, materials);
  const service = typedActionClient(new ActionService());
  const dispose = service.registerProvider(shelfStoreProvider(() => openTestShelfStore(home, materials, ai), ai));

  try {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      // 1) admissions.ts PDF 预览：越过原 12_000ms 墙钟（推进 20_000ms）不被截杀。
      const admitGate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
      gateQueue = [admitGate];
      const admitPromise = service.invoke(caller, a.admit, { filename: "long.pdf", bytes_base64: pdf.toString("base64"), mime: "application/pdf" });
      await admitGate.entered.promise;
      t.mock.timers.tick(20_000);
      admitGate.release.resolve();
      const admittedPdf = (await admitPromise).item;
      assert.match(admittedPdf.preview_text ?? "", /Preserve the original PDF/u);

      // 入纯文本 .txt 原件供 AI 通用文本分支读取。
      const admittedTxt = (await service.invoke(caller, a.admit, {
        filename: "notes.txt",
        bytes_base64: Buffer.from("Plain text facts for Shelf AI.", "utf8").toString("base64"),
        mime: "text/plain",
      })).item;

      // 2) job-steps.ts 本地 extract_text：越过原 60_000ms 墙钟（推进 75_000ms）不被截杀。
      const jobGate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
      gateQueue = [jobGate];
      const extractPromise = service.invoke(caller, a.extract, { recipe: "extract_text", item_id: admittedPdf.item_id });
      await jobGate.entered.promise;
      t.mock.timers.tick(75_000);
      jobGate.release.resolve();
      const extractedOut = await extractPromise;
      assert.equal(extractedOut.job.status, "succeeded");
      assert.match(extractedOut.result?.preview_text ?? "", /Preserve the original PDF/u);

      // 3) surface/ai.ts PDF 分支 + 通用文本分支：双分支均越过原 60_000ms 墙钟（各推进 75_000ms）不被截杀。
      const aiPdfGate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
      const aiTxtGate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
      gateQueue = [aiPdfGate, aiTxtGate];
      const aiPromise = service.invoke(caller, a.generate, {
        recipe: "summarize",
        item_ids: [admittedPdf.item_id, admittedTxt.item_id],
      });
      await aiPdfGate.entered.promise;
      t.mock.timers.tick(75_000);
      aiPdfGate.release.resolve();
      await aiTxtGate.entered.promise;
      t.mock.timers.tick(75_000);
      aiTxtGate.release.resolve();
      const aiOut = await aiPromise;
      assert.equal(aiOut.job.status, "succeeded");
    } finally {
      t.mock.timers.reset();
    }

    // 核对全部四处提取调用均未携带固定 timeoutMs，且保留 32 MiB 上限。
    assert.equal(seenOptions.length, 4);
    for (const entry of seenOptions) {
      assert.equal(entry.timeoutMs, undefined, `${entry.file} 不得携带写死 timeoutMs`);
      assert.equal(entry.maxBytes, 32 * 1024 * 1024, `${entry.file} 保留 32 MiB 上限`);
    }

    // 4) 入库预览非取消失败不拒收原件。
    failPreviewOnce = true;
    const fallbackPdf = (await service.invoke(caller, a.admit, {
      filename: "broken-preview.pdf",
      bytes_base64: pdf.toString("base64"),
      mime: "application/pdf",
    })).item;
    assert.equal(fallbackPdf.preview_text ?? null, null);
    const store = openTestShelfStore(home, materials, ai);
    assert.equal(hashBytes(store.readFile(fallbackPdf.item_id).bytes), hashBytes(pdf));

    // 5) AI 提取阶段被 AbortSignal 取消时零写入（C-09）：不落盘结果，也不提交失败产物。
    const resultsBeforeAbort = (await store.snapshot()).results;
    const cancelAiGate = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    gateQueue = [cancelAiGate];
    const abortAi = new AbortController();
    const abortedAi = service.invoke({ ...caller, signal: abortAi.signal }, a.generate, {
      recipe: "summarize",
      item_id: fallbackPdf.item_id,
    });
    const rejectedAi = assert.rejects(abortedAi, { name: "AbortError" });
    await cancelAiGate.entered.promise;
    abortAi.abort();
    cancelAiGate.release.resolve();
    await rejectedAi;
    assert.deepEqual((await store.snapshot()).results, resultsBeforeAbort);
  } finally {
    for (const g of gateQueue) g.release.resolve();
    dispose();
    await rm(home, { recursive: true, force: true });
  }
});
