import "./fixtures/host-provisions-source.js";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { computeBuildSourceDigest } from "@molis-ai/molis-work-service-installer/testing";
import { declaredReleaseFileEntries, copyReleaseEntries } from "@molis-ai/molis-work-service-installer/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus, blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { extractMaterial, readMaterialHtml } from "@molis-ai/molis-work-service-materials";
import { createMaterialExtractor, decodePageText } from "@molis-ai/molis-work-service-materials/testing";
import { prepareContextDocument } from "../apps/local-host/src/context-onboarding-documents.js";
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { pdf } from "./fixtures/material-pdf.js";
import { extractUpload } from "./fixtures/material-upload.js";
import { wordDocument } from "./fixtures/office-files.js";

test("Office extraction respects the requested output budget and reports the omission", async () => {
  const bytes = wordDocument("计划📝收尾");
  const read = await extractMaterial({ file_name: "plan.docx", blob: blobFromBytes(bytes) }, { limits: { maxCharacters: 3 } });
  assert.equal(read.text, "计划");
  assert.equal(read.pages[0]?.text, read.text);
  assert.equal(read.coverage.truncated, true);
  assert.equal(read.coverage.status, "partial");
});

test("the shared extractor preserves page positions and declares missing text or exhausted budgets", async () => {
  const bytes = pdf(["First page", "Second page", ""]);
  const result = await extractMaterial({ file_name: "test.pdf", blob: blobFromBytes(bytes) });
  assert.equal(result.coverage.status, "partial"); assert.equal(result.coverage.truncated, false);
  assert.deepEqual(result.pages.map(page => [page.number, page.text]), [[1, "First page"], [2, "Second page"], [3, ""]]);
  assert.match(result.coverage.issues.join(" "), /第 3 页.*文本层/);
  const limited = await extractMaterial({ file_name: "test.pdf", blob: blobFromBytes(bytes) }, { limits: { maxPages: 1 } });
  assert.equal(limited.coverage.total_pages, 3); assert.equal(limited.coverage.processed_pages, 1);
  assert.equal(limited.coverage.truncated, true); assert.equal(limited.text, "First page");
  const short = await extractMaterial({ file_name: "test.pdf", blob: blobFromBytes(bytes) }, { limits: { maxCharacters: 5 } });
  assert.equal(short.text, "First"); assert.equal(short.pages[0]!.text, "First"); assert.equal(short.coverage.status, "partial");
  const full = await extractMaterial({ file_name: "test.pdf", blob: blobFromBytes(pdf(["First", "Second"])) });
  assert.equal(full.coverage.status, "sufficient"); assert.equal(full.text, "First\n\nSecond");
});

test("M23: PDFs over 200 pages truncate cleanly on default window and resume remaining segments via startPage", async () => {
  const pageTexts = Array.from({ length: 245 }, (_, index) => `Page ${index + 1} content`);
  const source = { file_name: "book-245.pdf", blob: blobFromBytes(pdf(pageTexts)) };

  // Default call reads pages 1..200 and flags truncation with accurate processed/total counts.
  const first = await extractMaterial(source);
  assert.equal(first.coverage.truncated, true);
  assert.equal(first.coverage.processed_pages, 200);
  assert.equal(first.coverage.total_pages, 245);
  assert.equal(first.coverage.status, "partial");
  assert.equal(first.pages.length, 200);
  assert.equal(first.pages[0]!.number, 1);
  assert.equal(first.pages[0]!.text, "Page 1 content");
  assert.equal(first.pages.at(-1)!.number, 200);
  assert.equal(first.pages.at(-1)!.text, "Page 200 content");

  // Resuming at startPage: 201 reads pages 201..245 to the final page and marks truncated: false.
  const second = await extractMaterial(source, { startPage: 201 });
  assert.equal(second.coverage.truncated, false);
  assert.equal(second.coverage.processed_pages, 45);
  assert.equal(second.coverage.total_pages, 245);
  assert.equal(second.coverage.status, "sufficient");
  assert.deepEqual(second.coverage.issues, []);
  assert.equal(second.pages.length, 45);
  assert.equal(second.pages[0]!.number, 201);
  assert.equal(second.pages[0]!.text, "Page 201 content");
  assert.equal(second.pages.at(-1)!.number, 245);
  assert.equal(second.pages.at(-1)!.text, "Page 245 content");
  assert.deepEqual([...first.pages, ...second.pages].map(p => p.text), pageTexts);

  // Middle window that still stops before the final page keeps truncated: true.
  const middle = await extractMaterial(source, { startPage: 101, limits: { maxPages: 80 } });
  assert.equal(middle.coverage.truncated, true);
  assert.equal(middle.coverage.processed_pages, 80);
  assert.equal(middle.coverage.total_pages, 245);
  assert.equal(middle.pages[0]!.number, 101);
  assert.equal(middle.pages.at(-1)!.number, 180);

  // startPage past total_pages returns empty pages and the real total_pages rather than crashing.
  for (const outOfRange of [246, 999]) {
    const pastEnd = await extractMaterial(source, { startPage: outOfRange });
    assert.deepEqual(pastEnd.pages, []);
    assert.equal(pastEnd.text, "");
    assert.equal(pastEnd.coverage.processed_pages, 0);
    assert.equal(pastEnd.coverage.total_pages, 245);
    assert.equal(pastEnd.coverage.truncated, false);
  }

  // Invalid startPage values are rejected before worker dispatch.
  for (const badStart of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(
      extractMaterial(source, { startPage: badStart }),
      (error: unknown) => error instanceof ActionError && error.code === "material.invalid_limits",
    );
  }
});

test("text limits preserve UTF-8/code points and HTML parsing excludes active content without network access", async () => {
  const source = { file_name: "notes.md", blob: blobFromBytes(Buffer.from("中文😀尾")) };
  const bytes = await extractMaterial(source, { limits: { maxTextBytes: 9 } });
  assert.equal(bytes.text, "中文"); assert.equal(bytes.coverage.truncated, true);
  const characters = await extractMaterial(source, { limits: { maxCharacters: 3 } });
  assert.equal(characters.text, "中文");
  assert.equal((await extractMaterial({ file_name: "plain.txt", blob: blobFromBytes(Buffer.from("# Plain text heading")) })).title, undefined);
  const html = await extractMaterial({ file_name: "article.html", blob: blobFromBytes(Buffer.from('<title>标题 &amp; 名称</title><nav>导航</nav><article><h2>正文</h2><p>A &#x4E2D; &#99999999;</p><script>SECRET')) }, { textFormat: "markdown" });
  assert.equal(html.title, "标题 & 名称"); assert.match(html.text, /## 正文/); assert.match(html.text, /A 中 &#99999999;/);
  assert.doesNotMatch(html.text, /SECRET|导航/); assert.equal(html.coverage.status, "partial"); assert.equal(html.coverage.truncated, false);
  await assert.rejects(extractMaterial({ file_name: "binary.txt", blob: blobFromBytes(Buffer.from([0xff])) }), (error: unknown) => error instanceof ActionError && error.code === "material.encoding" && actionHttpStatus(error) === 400);
  await assert.rejects(extractMaterial(source, { limits: { maxBytes: 1 } }), { code: "material.invalid_data", text_key: "workbench.material.error.file-size" });
});
test("a handle is read in parts, bounded by what it answers rather than the size it states, and its own refusal or a cancellation ends the read", async () => {
  const handle = (size: number, stream: () => AsyncGenerator<Uint8Array>) => ({ file_name: "note.txt", blob: { info: { size }, stream } });
  const refused = { code: "material.invalid_data", text_key: "workbench.material.error.file-size" }, text = Buffer.from("第一段\n第二段");
  assert.equal((await extractMaterial(handle(text.length, async function* () { for (const byte of text) yield Uint8Array.of(byte); }))).text, "第一段\n第二段", "a character split between parts is whole again");
  let started = 0, closed = 0;
  const endless = (size: number) => handle(size, async function* () { started++; try { for (;;) yield Buffer.alloc(64, "a"); } finally { closed++; } });
  await assert.rejects(extractMaterial(endless(65), { limits: { maxBytes: 64 } }), refused);
  assert.equal(started, 0, "a stated size over the limit is refused before anything is read");
  await assert.rejects(extractMaterial(endless(1), { limits: { maxBytes: 1_000 } }), refused);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([started, closed], [1, 1], "a handle that answers more than it stated is stopped at the limit and closed");
  await assert.rejects(extractMaterial(handle(4, async function* () {})), refused, "nothing came");
  await assert.rejects(extractMaterial(handle(4, async function* () { yield "text" as never; })), { code: "material.invalid_data", text_key: "common.error.invalid" });
  let empty = 0;
  assert.equal((await extractMaterial(handle(text.length, async function* () { while (empty++ < 3) yield new Uint8Array(); yield text; }))).text, "第一段\n第二段", "empty parts are passed over");
  await assert.rejects(extractMaterial({ file_name: "note.txt", blob: { stream: async function* () { yield text; } } } as never), { code: "material.invalid_data", text_key: "common.error.invalid" }, "a handle states its size");
  for (const badSize of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(extractMaterial(handle(badSize, async function* () { yield text; })), refused, `rejects invalid stated size ${badSize}`);
  }
  for (const badStream of [() => null, () => ({}), () => ({ [Symbol.asyncIterator]: () => null })]) {
    await assert.rejects(extractMaterial({ file_name: "note.txt", blob: { info: { size: text.length }, stream: badStream } } as never), { code: "material.invalid_data", text_key: "common.error.invalid" }, "a non-iterable handle stream is refused cleanly");
  }
  await assert.rejects(extractMaterial({ file_name: "note.txt", bytes: text } as never), { code: "material.invalid_data", text_key: "common.error.invalid" }, "bytes are not a handle");
  const revoked = new Error("permission revoked");
  await assert.rejects(extractMaterial(handle(8, async function* () { yield text; throw revoked; })), error => error === revoked);
  const controller = new AbortController(), stopped = new Error("cancel a silent handle");
  const pending = extractMaterial(handle(8, async function* () { await new Promise<never>(() => {}); }), { signal: controller.signal });
  controller.abort(stopped);
  await assert.rejects(pending, error => error === stopped);
});

test("PDF cancellation and timeout terminate the worker before returning; later extraction still works", async () => {
  const ports = () => process.getActiveResourcesInfo().filter(name => name === "MessagePort").length;
  const initialPorts = ports(), source = { file_name: "test.pdf", blob: blobFromBytes(pdf(["Live worker"])) };
  const controller = new AbortController(), stopped = new Error("cancel material");
  const pending = extractMaterial(source, { signal: controller.signal }); controller.abort(stopped);
  await assert.rejects(pending, error => error === stopped); assert.equal(ports(), initialPorts);
  await assert.rejects(extractMaterial(source, { timeoutMs: 1 }), error => error instanceof ActionError && error.code === "material.timeout" && actionHttpStatus(error) === 502);
  assert.equal(ports(), initialPorts);
  assert.equal((await extractMaterial(source)).text, "Live worker"); assert.equal(ports(), initialPorts);
});

test("malformed HTML cannot block the Host deadline; cancellation releases its worker and later parsing recovers", { timeout: 5_000 }, async () => {
  const ports = () => process.getActiveResourcesInfo().filter(name => name === "MessagePort").length;
  const initial = ports(), html = "<".repeat(200_000), started = performance.now();
  assert.equal((await readMaterialHtml(html)).text.length, html.length, "text made to be slow is read like any other");
  // Shorter than the worker takes to start, so the deadline and the cancellation always find it at work.
  await assert.rejects(readMaterialHtml(html, { timeoutMs: 1 }), error => error instanceof ActionError && error.code === "material.timeout" && actionHttpStatus(error) === 502);
  assert.ok(performance.now() - started < 2_000); assert.equal(ports(), initial);
  const controller = new AbortController(), stopped = new Error("cancel HTML");
  const pending = extractMaterial({ file_name: "bad.html", blob: blobFromBytes(Buffer.from(html)) }, { signal: controller.signal });
  setTimeout(() => controller.abort(stopped), 1);
  await assert.rejects(pending, error => error === stopped); assert.equal(ports(), initial);
  assert.deepEqual(await readMaterialHtml("<head><title>OK</title></head><p>Recovered</p>"), { title: "OK", text: "Recovered" });
  assert.equal(ports(), initial);
});
test("read, revoked and aborted uploads return the text or stop, and simultaneous reads do not mix", async () => {
  {
    const upload = { file_name: "old.md", data_base64: Buffer.from("# 原始材料\n保持原件").toString("base64") };
    assert.equal((await extractUpload(upload)).text, "# 原始材料\n保持原件");
    const cancelled = new AbortController();
    await assert.rejects(extractUpload({ file_name: "cancel.md", data_base64: Buffer.from("NEW COPY").toString("base64") }, {
      signal: cancelled.signal, beforeEffect() { cancelled.abort(); },
    }), { name: "AbortError" });
    const revoked = new Error("permission revoked");
    await assert.rejects(extractUpload(upload, { beforeEffect() { throw revoked; } }), error => error === revoked);
    const stores = Array.from({ length: 8 }, (_, index) => `门店 ${index}：独立账本 ${index * 101}`);
    const gates = stores.map(() => Promise.withResolvers<void>());
    const reads = stores.map((text, index) => extractUpload({
      file_name: "simultaneous.txt", data_base64: Buffer.from(text).toString("base64"),
    }, { beforeEffect: () => gates[index]!.promise }));
    for (const index of [7, 1, 5, 2, 0, 6, 3, 4]) {
      gates[index]!.resolve();
      assert.equal((await reads[index]!).text, stores[index], `the right store at input ${index}`);
    }
  }
});
test("native cancellation kills the child and cleans its actual temporary input and run directory", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "molis-material-process-"));
  let runDirectory = "", pid = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    const helper = path.join(home, "wait-helper"), started = path.join(home, "started.json");
    // Publish the marker in one rename. An empty file could otherwise stop the watcher before it aborts the helper.
    writeFileSync(helper, `#!${process.execPath}
const fs = require('node:fs'), marker = ${JSON.stringify(started)};
process.on('SIGTERM', () => {});
fs.writeFileSync(marker + '.tmp', JSON.stringify({ file: process.argv[3], pid: process.pid }));
fs.renameSync(marker + '.tmp', marker);
setInterval(() => {}, 1000);
`, { mode: 0o700 });
    const controller = new AbortController();
    const extract = createMaterialExtractor({ platform: "darwin", helperPath: helper });
    const pending = extract({ file_name: "scan.png", blob: blobFromBytes(Buffer.from("authorized input")) }, { signal: controller.signal });
    const watcher = setInterval(() => {
      if (!existsSync(started)) return;
      clearInterval(watcher); const info = JSON.parse(readFileSync(started, "utf8"));
      runDirectory = path.dirname(info.file); pid = info.pid; assert.ok(existsSync(info.file)); controller.abort();
    }, 20);
    const deadline = new Promise<never>((_, reject) => { watchdog = setTimeout(() => reject(new Error("native cancellation did not finish")), 5000); });
    try {
      await assert.rejects(Promise.race([pending, deadline]), error => error instanceof Error && error.name === "AbortError");
      assert.ok(runDirectory); assert.equal(existsSync(runDirectory), false);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    } finally {
      clearTimeout(watchdog); clearInterval(watcher); controller.abort();
      if (pid) { try { process.kill(pid, "SIGKILL"); } catch {} }
      await pending.catch(() => {});
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a native extraction writes its working copy from the handle, and a handle that refuses part way leaves no copy and starts no helper", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "material-native-handle-"));
  const helper = path.join(home, "helper"), seen = path.join(home, "seen");
  const answer = { text: "line", extractor: "fixture", pages: [{ number: 1, text: "line", method: "vision-ocr", confidence: 0.9 }],
    coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
  writeFileSync(helper, `#!${process.execPath}\nrequire('node:fs').copyFileSync(process.argv[3],${JSON.stringify(seen)});process.stdout.write(${JSON.stringify(JSON.stringify(answer))});\n`, { mode: 0o700 });
  const extract = createMaterialExtractor({ platform: "darwin", helperPath: helper }), parts = [Buffer.from("first "), Buffer.from("second")];
  const copies = () => readdirSync(tmpdir()).filter(name => name.startsWith("molis-material-")).length, before = copies();
  try {
    assert.equal((await extract({ file_name: "scan.png", blob: { info: { size: 12 }, async *stream() { yield* parts; } } })).text, "line");
    assert.equal(readFileSync(seen, "utf8"), "first second");
    rmSync(seen);
    const refusal = new Error("file changed");
    await assert.rejects(extract({ file_name: "scan.png", blob: { info: { size: 12 }, async *stream() { yield parts[0]!; throw refusal; } } }), error => error === refusal);
    assert.equal(existsSync(seen), false); assert.equal(copies(), before);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Host sends the selected OCR languages to its helper and rejects invalid line confidence or text", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "material-ocr-contract-"));
  const helper = path.join(home, "helper"), args = path.join(home, "arguments.json");
  const source = { file_name: "fixture.png", blob: blobFromBytes(Buffer.from("authorized image bytes")) };
  const base = { text: "Known line", extractor: "fixture", pages: [{ number: 1, text: "Known line", method: "vision-ocr", confidence: 0.9,
    lines: [{ text: "Known line", confidence: 0.9 }] }], coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
  const fixture = (value: unknown) => writeFileSync(helper,
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(args)},JSON.stringify(process.argv.slice(2)));process.stdout.write(${JSON.stringify(JSON.stringify(value))});\n`, { mode: 0o700 });
  const extract = createMaterialExtractor({ platform: "darwin", helperPath: helper, locale: "ja" });
  try {
    fixture(base);
    await extract(source);
    assert.deepEqual(JSON.parse(readFileSync(args, "utf8")).slice(2), ["--prefer-language", "ja"]);
    for (const ocrLanguages of [[], [42] as never, ["ja,fr"]]) {
      await assert.rejects(extract(source, { ocrLanguages }), { code: "material.invalid_limits" });
    }
    const result = await extract(source, { ocrLanguages: ["zh-Hans", "en-US"] });
    assert.deepEqual(JSON.parse(readFileSync(args, "utf8")).slice(2), ["--languages", "zh-Hans,en-US"]);
    await extract(source, { ocrLanguages: ["fr-FR", "fr-FR", "ja-JP"] });
    assert.deepEqual(JSON.parse(readFileSync(args, "utf8")).slice(2), ["--languages", "fr-FR,ja-JP"], "duplicate OCR language tags are deduplicated preserving order");
    assert.deepEqual(result.pages[0]!.lines, [{ text: "Known line", confidence: 0.9 }]);
    for (const line of [{ text: "Known line", confidence: 2 }, { text: "Different line", confidence: 0.9 }]) {
      fixture({ ...base, pages: [{ ...base.pages[0], lines: [line] }] });
      await assert.rejects(extract(source), { code: "material.invalid_result" });
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
// A long text is read whole (user 2026-10-22, replaces the 2 MB rejection of slice 90): each file is read on its own into the
// journey's staging, under its digest; a partly readable PDF still fails on its own.
test("onboarding rejects partially readable PDFs, reads long text whole, preserves exact originals and titles", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "molis-onboarding-documents-")), id = randomUUID();
  try {
    const html = '<title>Project</title><article><h1>Plan</h1><p>Ship it</p></article>', long = "中".repeat(700_000);
    const files = [{ path: "partial.pdf", bytes: pdf(["Readable", ""]) }, { path: "large.txt", bytes: Buffer.from(long) }, { path: "page.html", bytes: Buffer.from(html) }];
    const read = [];
    for (const file of files) read.push(await prepareContextDocument(home, id, "files", file));
    const issues = read.flatMap(r => "issue" in r ? [r.issue] : []), references = read.flatMap(r => "reference" in r ? [r.reference] : []);
    assert.deepEqual(issues.map(issue => issue.path), ["partial.pdf"]); assert.deepEqual(issues[0]!.failure, { code: "onboarding.context.invalid", text_key: "workbench.material-native.issue.pdf-page-empty", text_args: { page: 2 } });
    const staged = (kind: "files" | "texts", sha256: string) => readFileSync(path.join(home, "context-onboarding", "journeys", id, kind, sha256));
    const [large, page] = references;
    assert.equal(references.length, 2); assert.equal(page!.title, "Project");
    assert.equal(String(staged("texts", large!.text.sha256)), long, "the whole long text, not cut at 2 MB");
    assert.match(String(staged("texts", page!.text.sha256)), /# Plan/);
    assert.equal(page!.original.sha256, createHash("sha256").update(html).digest("hex"));
    assert.equal(String(staged("files", page!.original.sha256)), html, "the exact original");
    const controller = new AbortController(), stopped = new Error("cancel onboarding"); controller.abort(stopped);
    await assert.rejects(prepareContextDocument(home, id, "files", files[2]!, controller.signal), error => error === stopped);
  } finally { rmSync(home, { recursive: true, force: true }); }
});


test("Host release assets include the executable native extractor and nothing of the retired speech helper", { skip: process.platform !== "darwin" }, async () => {
  const source = fileURLToPath(new URL("../apps/local-host/", import.meta.url));
  const destination = mkdtempSync(path.join(tmpdir(), "molis-material-release-"));
  try {
    const manifest = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
    const entries = (await declaredReleaseFileEntries(source, manifest)).filter(entry => entry.startsWith("native/"));
    await copyReleaseEntries(source, destination, entries);
    const native = path.join(destination, "native", "materials");
    const capabilities = JSON.parse(execFileSync(path.join(native, "bin", "molis-material"), ["capabilities"], { encoding: "utf8" }));
    assert.equal(capabilities.image_ocr, "available"); assert.equal(capabilities.pdf, "available"); assert.equal(capabilities.extractor, "molis-material");
    assert.deepEqual(readdirSync(path.join(native, "bin")), ["molis-material"]);
    for (const retired of ["whisper", "licenses", "THIRD-PARTY-NOTICES.md"]) assert.equal(existsSync(path.join(native, retired)), false, retired);
  } finally { rmSync(destination, { recursive: true, force: true }); }
});


test("native source and build inputs invalidate the existing installation build check, generated caches do not", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "molis-material-build-"));
  try {
    writeFileSync(path.join(root, "package.json"), "{}"); writeFileSync(path.join(root, "tsconfig.json"), "{}");
    const packageRoot = path.join(root, "apps", "local-host"), native = path.join(packageRoot, "native", "materials");
    mkdirSync(native, { recursive: true }); writeFileSync(path.join(packageRoot, "package.json"), "{}");
    const source = path.join(native, "extract.swift"); writeFileSync(source, "print(1)");
    const original = await computeBuildSourceDigest(root);
    for (const directory of [".build", ".swiftpm", "bin"]) {
      const cache = path.join(native, directory); mkdirSync(cache); writeFileSync(path.join(cache, "cached.swift"), "temporary");
    }
    assert.equal(await computeBuildSourceDigest(root), original);
    writeFileSync(source, "print(2)"); const changed = await computeBuildSourceDigest(root); assert.notEqual(changed, original);
    writeFileSync(path.join(native, "build.sh"), "swift build"); const withBuild = await computeBuildSourceDigest(root); assert.notEqual(withBuild, changed);
    writeFileSync(path.join(native, "Package.resolved"), "locked dependencies"); assert.notEqual(await computeBuildSourceDigest(root), withBuild);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Both document formats preserve the original heading including Unicode beyond the former cutoff.
const TITLES = [
  { name: "the 500th character is a two-unit one", heading: "a".repeat(499) + "😀" + "尾".repeat(10), title: "a".repeat(499) + "😀" + "尾".repeat(10) },
  { name: "600 two-unit characters", heading: "😀".repeat(600), title: "😀".repeat(600) },
  { name: "exactly 500 two-unit characters", heading: "😀".repeat(500), title: "😀".repeat(500) },
  { name: "short", heading: "短标题", title: "短标题" },
];

test("SLIM-20-L1n RAC-1861 material titles retain the whole heading in Markdown and HTML", async t => {
  for (const kind of ["markdown", "html"] as const) for (const c of TITLES) await t.test(`${kind}: ${c.name}`, async () => {
    const source = kind === "markdown" ? { file_name: "title.md", blob: blobFromBytes(Buffer.from(`# ${c.heading}\n\nbody`)) }
      : { file_name: "title.html", blob: blobFromBytes(Buffer.from(`<title>${c.heading}</title><p>body</p>`)) };
    assert.equal((await extractMaterial(source)).title, c.title);
  });
});

test("RAC-1862 an onboarding document's title is whole characters, so the sources line can encode it", async t => {
  const home = mkdtempSync(path.join(tmpdir(), "molis-onboarding-titles-")), id = randomUUID();
  try {
    for (const c of TITLES.slice(0, 3)) await t.test(c.name, async () => {
      const read = await prepareContextDocument(home, id, "files", { path: "notes/long.md", bytes: Buffer.from(`# ${c.heading}\n\nbody`) });
      const title = "reference" in read ? read.reference.title : "issue" in read ? read.issue.failure.code : JSON.stringify(read);
      // The onboarding page's sources line encodes the title this way (context-onboarding-service.ts); half a character throws here.
      assert.doesNotThrow(() => encodeURIComponent(title));
      assert.equal(title, c.title);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("RAC-1863 a title that fits is kept as it is: the document's own, else the file name without its extension", async _t => {
  const home = mkdtempSync(path.join(tmpdir(), "molis-onboarding-titles-")), id = randomUUID();
  try {
    const titles = [];
    for (const file of [{ path: "notes/plan.md", bytes: Buffer.from("# 十月计划\n\nbody") }, { path: "notes/周报 😀.txt", bytes: Buffer.from("body") }]) {
      const read = await prepareContextDocument(home, id, "files", file);
      titles.push("reference" in read ? read.reference.title : "issue" in read ? read.issue.failure.code : JSON.stringify(read));
    }
    assert.deepEqual(titles, ["十月计划", "周报 😀"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("PLAT-35: native OCR structured issue_codes, PDF page markers, and error codes localize across zh/en/ja", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "material-native-i18n-"));
  const helper = path.join(home, "helper");
  const extractIn = (locale?: string) => createMaterialExtractor({ platform: "darwin", helperPath: helper, locale });
  const writeHelper = (payload: unknown, exitCode = 0) => writeFileSync(
    helper,
    `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(payload))});process.exit(${exitCode});\n`,
    { mode: 0o700 },
  );
  try {
    writeHelper({
      text: "Hello\n\nSecond",
      extractor: "macos-pdfkit-vision",
      pages: [
        { number: 1, text: "Hello", method: "pdf-text", confidence: null },
        { number: 2, text: "Second", method: "vision-ocr", confidence: 0.9 },
      ],
      coverage: {
        status: "partial",
        processed_pages: 2,
        total_pages: 105,
        issues: [],
        issue_codes: [
          { code: "first_frame_only" },
          { code: "no_readable_text" },
          { code: "pdf_page_limit", limit: 100 },
          { code: "pdf_page_unreadable", page: 3 },
          { code: "pdf_page_ocr_failed", page: 4 },
          { code: "pdf_page_render_failed", page: 5 },
          { code: "pdf_page_empty", page: 6 },
          { code: "character_limit", limit: 2_000_000 },
        ],
      },
    });
    const zh = await extractIn("zh")({ file_name: "scan.pdf", blob: blobFromBytes(Buffer.from("%PDF-1.4")) }, { pdfMode: "ocr" });
    assert.match(zh.text, /\[第 1 页\]\nHello/);
    assert.match(zh.text, /\[第 2 页\]\nSecond/);
    assert.equal(zh.coverage.issues.length, 8);
    assert.match(zh.coverage.issues[2]!, /100/);
    assert.match(zh.coverage.issues[3]!, /3/);

    const en = await extractIn("en")({ file_name: "scan.pdf", blob: blobFromBytes(Buffer.from("%PDF-1.4")) }, { pdfMode: "ocr" });
    assert.match(en.text, /\[Page 1\]\nHello/);
    assert.match(en.text, /\[Page 2\]\nSecond/);
    assert.equal(en.coverage.issues.length, 8);
    for (const issue of en.coverage.issues) assert.doesNotMatch(issue, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, issue);

    const ja = await extractIn("ja")({ file_name: "scan.pdf", blob: blobFromBytes(Buffer.from("%PDF-1.4")) }, { pdfMode: "ocr" });
    assert.match(ja.text, /\[1 ページ\]\nHello/);
    assert.equal(ja.coverage.issues.length, 8);
    for (const issue of ja.coverage.issues) assert.match(issue, /[\p{Script=Hiragana}\p{Script=Katakana}]/u, issue);

    writeHelper({ error: "locked_pdf", message: "PDF is password-protected; unlock it before uploading" }, 1);
    await assert.rejects(
      extractIn("en")({ file_name: "locked.pdf", blob: blobFromBytes(Buffer.from("%PDF-1.4")) }, { pdfMode: "ocr" }),
      (error: unknown) => error instanceof ActionError && error.code === "material.locked_pdf" && error.text_key === "workbench.material-native.error.locked-pdf"
        && /unlock|password|encrypted/iu.test(resolveActionErrorText(error, "en") ?? ""),
    );
    await assert.rejects(
      extractIn("ja")({ file_name: "locked.pdf", blob: blobFromBytes(Buffer.from("%PDF-1.4")) }, { pdfMode: "ocr" }),
      (error: unknown) => error instanceof ActionError && error.code === "material.locked_pdf" && error.text_key === "workbench.material-native.error.locked-pdf"
        && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(resolveActionErrorText(error, "ja") ?? ""),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a PDF whose pages hold no text is recognized without being asked to, keeps its own text where it says more, and says when nothing could be recognized", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "material-scan-")), helper = path.join(home, "helper"), calls = path.join(home, "calls");
  const answers = (words: string) => writeFileSync(helper, `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(calls)}, "x");process.stdout.write(${JSON.stringify(JSON.stringify({ text: words, extractor: "macos-pdfkit-vision",
    pages: [{ number: 1, text: words, method: "vision-ocr", confidence: 0.8 }], coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } }))});\n`, { mode: 0o700 });
  const asked = () => existsSync(calls) ? readFileSync(calls, "utf8").length : 0;
  const read = (texts: string[], options = {}, helperPath = helper) => createMaterialExtractor({ platform: "darwin", helperPath, locale: "zh" })({ file_name: "scan.pdf", blob: blobFromBytes(pdf(texts)) }, options);
  try {
    answers("Signed contract");
    const scan = await read([""]);
    assert.match(scan.text, /Signed contract/u);
    assert.equal(scan.coverage.recognition, "used");
    assert.match(scan.coverage.issues.at(-1)!, /识别/u);
    assert.equal(asked(), 1);
    // A document with text on every page never starts the recognizer; nor does one asked for its own text alone.
    assert.deepEqual([(await read(["Every page has words"])).coverage.recognition, (await read([""], { pdfMode: "text" })).text, asked()], [undefined, "", 1]);
    answers("");
    const blank = await read(["A long page of its own words", ""]);
    assert.deepEqual([blank.text.includes("its own words"), blank.coverage.recognition, blank.coverage.status], [true, undefined, "partial"]);
    const without = await read([""], {}, path.join(home, "missing"));
    assert.deepEqual([without.text, without.coverage.recognition, without.coverage.status], ["", "unavailable", "insufficient"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a web page is read in the encoding it names", () => {
  const gbk = Buffer.from("d4a4cbe3", "hex"), page = Buffer.concat([Buffer.from('<meta charset="gbk"><p>'), gbk, Buffer.from("</p>")]);
  assert.deepEqual([decodePageText(gbk, "text/plain; charset=GBK"), decodePageText(page, "text/html").includes("预算"), decodePageText(Buffer.from("预算"), "text/html")], ["预算", true, "预算"]);
  assert.equal(decodePageText(Buffer.from("caf\xe9", "latin1"), "text/plain; charset=iso-8859-1"), "café");
});
