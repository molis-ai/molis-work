import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { buffer } from "node:stream/consumers";
import type { MaterialExtractor } from "@molis-ai/molis-work-contracts/services/materials";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { shelfActions, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { SHELF_ACTION_PERMISSIONS } from "./shelf-direct-actions.js";
import type { ShelfItemRecord, ShelfSnapshot } from "@molis-ai/molis-work-module-shelf/contract";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import en from "../modules/shelf/locales/en.json" with { type: "json" };
import ja from "../modules/shelf/locales/ja.json" with { type: "json" };
import zh from "../modules/shelf/locales/zh.json" with { type: "json" };
import { createShelfSearchHandlers, shelfTextMaterial } from "../modules/shelf/dist/surface/search.js";
import { pdf as pdfPages } from "./fixtures/material-pdf.js";
import { office97 } from "./fixtures/office-97.js";
import { pptx, wordDocument, xlsx } from "./fixtures/office-files.js";

// The catalog keeps a short display preview; an AI read of a text-shaped item gets the stored copy whole, in pages.
const whole = `${"第一部分。".repeat(5_000)}——结尾在这里`;
const preview = whole.slice(0, 200);
const item = (item_id: string, kind: "markdown" | "website"): ShelfItemRecord => ({
  item_id, group: "material", kind, name: `${item_id}.md`, mime: kind === "website" ? "text/x-shelf-website" : "text/markdown", size_bytes: Buffer.byteLength(whole),
  origin_hash: item_id, hidden: false, created_at: "2026-12-11T00:00:00.000Z", source_item_id: null,
  source_item_ids: [], job_id: null, preview_text: preview, status: "done", failure_reason: null, children: [], relative_path: `${item_id}.md`,
});

const snapshot = { materials: [item("note", "markdown"), item("page", "website")], results: [], clipboard: [] } as unknown as ShelfSnapshot;
const handlers = createShelfSearchHandlers(() => snapshot, itemId => ({ item: snapshot.materials.find(one => one.item_id === itemId)!, bytes: Buffer.from(whole, "utf8") }), () => assert.fail("plain text does not open a document"));
const handler = (id: string) => handlers.find(one => one.capability_id === id)!;
const agent: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: ["shelf:read"] };
const documentAgent: ActionCallContext = { ...agent, permissions: ["shelf:read", "materials:read"] };
const caller = { ...agent, beforeEffect: async () => {} };

test("an AI read of a long Shelf note pages through the whole stored copy, not the display preview", async () => {
  let content = "", cursor: string | null = null, pages = 0;
  do {
    const page = await handler("shelf.subject.read").handle(caller, { subject_id: "note", page_size: 8_000, ...(cursor ? { cursor } : {}) }) as { content: string; next_cursor: string | null };
    content += page.content;
    cursor = page.next_cursor;
    pages++;
  } while (cursor);
  assert.ok(pages > 1, "more than one page");
  assert.equal(content, whole);
});

test("a captured web page's file content is the whole stored copy", async () => {
  const read = await handler("shelf.files.content").handle(caller, { subject: { kind: "shelf_item", id: "page" } }) as { data?: string };
  assert.equal(read.data, whole);
});

test("Shelf's Home action reads real Office and PDF copies through the material service, beyond display previews", async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-subject-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const client = host.homeActionClient();
  const person = bindActionClient(client, () => ({ ...agent, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS }));
  const subjectReader = bindActionClient(client, () => agent);
  const reader = bindActionClient(client, () => documentAgent);
  const admit = async (filename: string, bytes: Uint8Array, mime?: string) =>
    (await person.invoke(shelfActions.admit, { filename, mime, bytes_base64: Buffer.from(bytes).toString("base64") })).item;
  try {
    const body = "第一段📝文字跨页，第二段保留到末尾";
    const doc = await admit("记录.DOCX", wordDocument(body));
    assert.equal(doc.preview_text, null);
    for (const [locale, words] of [["zh", zh], ["en", en], ["ja", ja]] as const) {
      const note = await runWithLocale(locale, () => subjectReader.invoke(shelfActions.subject, { subject_id: doc.item_id }));
      assert.equal(note.content, words.messages["shelf.subject.document"]);
      assert.ok(note.content.includes("shelf.documents.read"));
      const { recipes } = await runWithLocale(locale, () => person.invoke(shelfActions.snapshot, {}));
      assert.equal(recipes.find(recipe => recipe.recipe === "translate")?.default_choice, locale, "a translation goes into the reader's own language unless they pick another");
    }
    const first = await reader.invoke(shelfActions.readDocument, { subject_id: doc.item_id, page_size: 10 });
    assert.deepEqual(first.subject, { kind: "shelf_item", id: doc.item_id });
    assert.equal(first.title, doc.name);
    assert.ok(first.truncated && first.next_cursor);
    assert.equal([...first.content].length, 10);
    const last = await reader.invoke(shelfActions.readDocument, { subject_id: doc.item_id, cursor: first.next_cursor });
    assert.equal(first.content + last.content, body);
    assert.equal(last.revision, first.revision);
    assert.equal(last.next_cursor, null);
    assert.equal(last.truncated, false);

    const sheet = await admit("plan.xlsx", xlsx([["Task", "Owner"], ["Launch", "Alice"]]));
    const deck = await admit("plan.pptx", pptx("Quarterly Review", ["Budget", "Next steps"]));
    const presentation = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    assert.equal(deck.mime, presentation);
    const generic = await admit("draft.PPTX", pptx("Opening slide"), "application/octet-stream");
    const file = await person.invoke(shelfActions.fileContent, { subject: { kind: "shelf_item", id: generic.item_id } });
    assert.equal(file.media_type, presentation);
    assert.equal(file.encoding, "base64");
    assert.ok((await reader.invoke(shelfActions.readDocument, { subject_id: sheet.item_id })).content.includes("Alice"));
    assert.ok((await reader.invoke(shelfActions.readDocument, { subject_id: deck.item_id })).content.includes("Quarterly Review"));
    const preview = await person.invoke(shelfActions.readDocument, { subject_id: deck.item_id, slide: 2 });
    assert.equal(preview.content, "Budget");
    assert.deepEqual(preview.slide, { number: 2, total: 3 });
    const wholeDeck = await reader.invoke(shelfActions.readDocument, { subject_id: deck.item_id, slide: 2 });
    assert.equal(wholeDeck.slide, undefined);
    assert.match(wholeDeck.content, /Quarterly Review[\s\S]*Budget[\s\S]*Next steps/);
    const old = await admit("report.doc", office97("report.doc"));
    assert.ok((await reader.invoke(shelfActions.readDocument, { subject_id: old.item_id })).content.includes("报价改为一万二元"));

    // Keep every glyph inside the page. A single long line extends beyond the PDF's visible area.
    const lines = Array.from({ length: 160 }, (_, i) => `Page ${i + 1} ${"ill".repeat(40)}`);
    lines.push("End of report");
    // Shelf recognizes the PDF from its name even when the sender supplies the wrong MIME type.
    const report = await admit("report.pdf", pdfPages(lines), "text/plain");
    assert.equal(report.kind, "pdf");
    assert.ok(report.preview_text && !report.preview_text.includes("End of report"));
    const reportNote = await subjectReader.invoke(shelfActions.subject, { subject_id: report.item_id });
    assert.ok(reportNote.content.includes("shelf.documents.read"));
    const result = await reader.invoke(shelfActions.readDocument, { subject_id: report.item_id });
    assert.ok(result.content.length > 20_000);
    assert.equal(result.content, lines.join("\n\n"));
    assert.equal(result.truncated, false);
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("a link and a captured page are text for whoever asks the Shelf for its words; a document still has to be extracted first", () => {
  const bytes = Buffer.from("东门十七点半开放。"), named = (kind: ShelfItemRecord["kind"], name: string) => ({ item: { ...item("x", "markdown"), kind, name }, bytes });
  for (const [kind, name] of [["website", "活动页.md"], ["url", "活动页.url"], ["file", "名单.csv"]] as const) assert.equal(shelfTextMaterial(named(kind, name)).payload.text, bytes.toString("utf8"), kind);
  const first = "shelf.error.extract-first", elsewhere = "shelf.error.convert-to-text";
  for (const [kind, name, text_key] of [["pdf", "报价", first], ["image", "平面图.png", first], ["file", "报价.docx", first], ["file", "活动页.html", first], ["file", "素材.zip", elsewhere], ["file", "现场录像.mov", elsewhere]] as const) {
    assert.throws(() => shelfTextMaterial(named(kind, name)), { code: "shelf.not_text", text_key }, name);
  }
});

const pdf: ShelfItemRecord = { ...item("pdf", "markdown"), kind: "pdf", name: "report.pdf", relative_path: "files/pdf/report.pdf", mime: "application/pdf", preview_text: null };
function documentReader(record: ShelfItemRecord, extract?: MaterialExtractor, signal?: AbortSignal) {
  const copies = createShelfSearchHandlers(() => ({ ...snapshot, materials: [{ ...record, readable: { device: "yes", model: "yes" }, words: false }] }),
    () => assert.fail("documents are read in parts"), () => ({ item: record, blob: blobFromBytes(Buffer.from("stored bytes")) }), extract);
  const id = shelfManifest.plugin_uuid;
  const documents = copies.find(binding => binding.capability_id === shelfActions.readDocument.capability_id)!;
  return createIsolatedPluginHarness({ defaultCaller: { ...documentAgent, signal }, plugins: [{ id,
    actions: [{ ...shelfActions.readDocument, provider: { kind: "plugin", provider_id: id, plugin_id: id, title: "Shelf" }, availability: { available: true } }],
    invoke: (_, input, context) => documents.handle({ ...context, beforeEffect: async () => {} }, input),
  }] }).boundActions;
}

test("a PDF without a preview follows the caller and reports extractor omissions even on the last page", async () => {
  const { signal } = new AbortController();
  for (const coverage of [{ truncated: true, total_pages: 1 }, { truncated: false, total_pages: 2 }]) {
    const reader = documentReader(pdf, async (source, options) => {
      assert.equal((await buffer(source.blob.stream())).toString(), "stored bytes");
      assert.equal(options?.signal, signal);
      assert.equal(options?.timeoutMs, undefined);
      assert.equal(options?.limits?.maxCharacters, undefined);
      return { text: "abcdef", extractor: "pdf-text", pages: [], coverage: { ...coverage, status: "sufficient", processed_pages: 1, issues: [] } };
    }, signal);
    const first = await reader.invoke(shelfActions.readDocument, { subject_id: pdf.item_id, page_size: 3 });
    assert.ok(first.next_cursor);
    const last = await reader.invoke(shelfActions.readDocument, { subject_id: pdf.item_id, cursor: first.next_cursor });
    assert.equal(first.content + last.content, "abcdef");
    assert.equal(last.next_cursor, null);
    assert.equal(last.truncated, true);
  }
});

test("an unreadable document explains why in the active language, without returning the preview or raw errors", async () => {
  installHostUiText();
  const words = pluginPackageText(shelfManifest);
  assert.ok(words);
  const broken = { ...pdf, preview_text: "stale preview" };
  const read = (record: ShelfItemRecord, extract?: MaterialExtractor) => documentReader(record, extract).invoke(shelfActions.readDocument, { subject_id: record.item_id });
  await runWithLocale("ja", () => runWithRegisteredText(words, async () => {
    const fail = async () => { throw new Error("private parser diagnostics"); };
    const unknown = await read({ ...broken, kind: "file", name: "archive.bin", mime: "application/octet-stream" }, fail);
    assert.equal(unknown.content, ja.messages["shelf.subject.unsupported"]);
    assert.equal((await read(broken)).content, ja.messages["shelf.subject.unavailable"]);
    assert.equal((await read({ ...broken, relative_path: "" }, fail)).content, ja.messages["shelf.subject.document-missing"]);
    assert.equal((await read(broken, fail)).content, ja.messages["shelf.subject.extraction-failed"]);
    const locked = await read(broken, async () => { throw new ActionError("material.locked_pdf", "private parser diagnostics", { text_key: "" }); });
    assert.equal(locked.content, ja.messages["shelf.subject.locked-pdf"]);
    for (const [code, key] of [["material.locked_office", "shelf.subject.locked-office"], ["material.office_too_old", "shelf.subject.office-too-old"]] as const) {
      const refused = await read({ ...broken, kind: "file", name: "report.doc", mime: "application/msword" }, async () => { throw new ActionError(code, "private parser diagnostics", { text_key: "" }); });
      assert.equal(refused.content, ja.messages[key]);
    }
    const empty = await read(broken, async () => ({ text: "", pages: [], extractor: "pdf-text",
      coverage: { status: "insufficient", processed_pages: 1, total_pages: 1, issues: [] } }));
    assert.equal(empty.content, ja.messages["shelf.subject.no-text"]);
  }));
});

test("C-03 refuses a sensitive document before extraction, and references and images keep their own paths", async () => {
  let called = false;
  const read = (record: ShelfItemRecord) => documentReader(record, async () => { called = true; throw new Error(); })
    .invoke(shelfActions.readDocument, { subject_id: record.item_id });
  await assert.rejects(read({ ...pdf, sensitive: true }), { code: "shelf.forbidden", details: { floor: "C-03" } });
  assert.equal((await read({ ...pdf, reference_only: true })).content, "");
  assert.equal((await read({ ...pdf, kind: "image", name: "photo.png", mime: "image/png" })).content, "");
  assert.equal((await read({ ...pdf, kind: "file", name: "photo.png", mime: "application/octet-stream" })).content, "");
  assert.equal(called, false);
});

test("cancellation and revoked access cannot turn into a successful Shelf read", async () => {
  const controller = new AbortController();
  const cancelled = documentReader(pdf, async () => { controller.abort(); throw new Error("stopped"); }, controller.signal);
  await assert.rejects(cancelled.invoke(shelfActions.readDocument, { subject_id: pdf.item_id }), { name: "AbortError" });
  const revoked = documentReader(pdf, async () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); });
  await assert.rejects(revoked.invoke(shelfActions.readDocument, { subject_id: pdf.item_id }), { code: "actions.forbidden" });
});
