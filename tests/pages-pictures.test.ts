import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import type { PagesBody } from "@molis-ai/molis-work-plugin-pages/contract";
import { PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { pagesContentActions } from "../plugins/native/pages/dist/content-actions.js";
import { MAX_BODY_CHARS, assertPagesBodySize } from "../plugins/native/pages/dist/document.js";
import { pictureSources } from "../plugins/native/pages/dist/picture-refs.js";
import { sweepPictures } from "../plugins/native/pages/dist/pictures.js";
import { dataUrl, noisePng } from "./fixtures/noise-png.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pageText } from "./fixtures/page-text.js";
import { pagesIn, servePages } from "./fixtures/pages-runtime.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";

const image = (src: string, alt = "图") => ({ type: "image", attrs: { src, alt } });
const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const doc = (...content: object[]): PagesBody => ({ type: "doc", content });
const refOf = (bytes: Uint8Array) => "picture:" + createHash("sha256").update(bytes).digest("hex");
interface Answer { document: { id: string; version: number; body: PagesBody } }

test("a document holds several large pictures, and every way out of the library carries the pictures themselves", async t => {
  const runtime = await serveHomeRuntime(t), space = async (name: string) => pagesIn(runtime, await runtime.project(name, [PAGES_PLUGIN_ID]));
  const pages = await space("场地"), { http, request } = pages;
  // Each is about 3 MB: one of them alone was more than a whole document could hold.
  const first = noisePng(1000, "first"), second = noisePng(1000, "second");
  assert.ok(first.length > 2_900_000);
  const { document } = await http<Answer>("", { title: "场地", body: doc(text("前"), image(dataUrl(first)), image(dataUrl(second)), text("后")) });
  assert.deepEqual(pictureSources(document.body), [refOf(first), refOf(second)], "the body only refers to them");
  assert.ok(JSON.stringify((await http<Answer>("/" + document.id)).document.body).length < 2_000);

  const shown = await request("/pictures/" + refOf(first).slice(8));
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.ok(Buffer.from(await shown.arrayBuffer()).equals(first), "an <img> gets the very bytes");
  assert.equal((await http<{ src: string }>("/pictures/" + refOf(second).slice(8) + "?whole=1")).src, dataUrl(second));
  assert.equal((await request("/pictures/" + "0".repeat(64))).status, 404);

  // The page adds a picture first and saves only its reference; the same picture is kept once.
  assert.deepEqual(await http("/pictures", { src: dataUrl(first) }), { src: refOf(first) });
  const third = noisePng(40, "third"), { src } = await http<{ src: string }>("/pictures", { src: dataUrl(third) });
  const edited = await http<Answer>("/" + document.id, { body: doc(text("改过"), image(src), image(refOf(first))), read_version: document.version });
  assert.ok(pictureSources(edited.document.body).includes(src));
  assert.deepEqual((await http<{ missing: string[] }>("/pictures/missing", { srcs: [src, "picture:" + "1".repeat(64)] })).missing, ["picture:" + "1".repeat(64)]);

  const whole = pictureSources(edited.document.body).map(ref => dataUrl([first, second, third].find(bytes => refOf(bytes) === ref)!));
  const pinned = await http<{ artifact: { version_uuid: string } }>("/" + document.id + "/pin", {});
  const fixed = await http<{ body: PagesBody }>("/" + document.id + "/versions/content?version=" + pinned.artifact.version_uuid);
  assert.deepEqual(pictureSources(fixed.body), whole, "a fixed version holds its pictures");
  const { pictures } = await pages.bound.invoke(pagesContentActions.pictures!, { item_id: document.id });
  assert.deepEqual(pictures.map(picture => `data:${picture.media_type};base64,${picture.data}`), whole);

  const elsewhere = await space("另一个项目");
  const carried = await pages.bound.invoke(pagesActions.placementExport, { subject: { kind: "pages_document", id: document.id } });
  const put = await elsewhere.bound.invoke(pagesActions.placementPut, { kind: "pages_document", request_id: randomUUID(), record: carried.record });
  const copy = (await elsewhere.http<Answer>("/" + put.subject.id)).document;
  assert.deepEqual(pictureSources(copy.body), pictureSources(edited.document.body));
  assert.equal((await elsewhere.request("/pictures/" + refOf(first).slice(8))).status, 200, "and the other space has the bytes");
});

test("a picture no document shows any more is kept 14 days, whether it was taken out or its document went for good", async t => {
  const pages = await servePages(t), { http, request } = pages;
  const shared = noisePng(30, "shared"), own = noisePng(30, "own"), removed = noisePng(30, "removed");
  const there = async (bytes: Buffer) => (await request("/pictures/" + refOf(bytes).slice(8))).status === 200;
  const one = (await http<Answer>("", { title: "一", body: doc(image(dataUrl(shared)), image(dataUrl(own))) })).document;
  const two = (await http<Answer>("", { title: "二", body: doc(image(dataUrl(shared)), image(dataUrl(removed))) })).document;
  await http("/" + one.id + "/delete", {});
  // The document was still open somewhere, and the person keeps its words as a new one: they still have their picture.
  const again = (await http<Answer>("", { title: "一（留下的）", body: one.body })).document;
  await http("/" + two.id, { body: doc(image(refOf(shared))) });
  assert.equal(await there(removed), true, "an undo in the editor still finds it");

  const database = new DatabaseSync(partitionLibraryFile(pages.home, pages.project.project_id, PAGES_PLUGIN_ID));
  t.after(() => database.close());
  const sql: Parameters<typeof sweepPictures>[0] = { get: (query, values = []) => database.prepare(query).get(...values), all: (query, values = []) => database.prepare(query).all(...values),
    run: (query, values = []) => database.prepare(query).run(...values) };
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));
  sweepPictures(sql, day(1)); sweepPictures(sql, day(14)); assert.equal(await there(removed), true);
  sweepPictures(sql, day(16)); assert.deepEqual([await there(removed), await there(own), await there(shared)], [false, true, true]);
  await http("/" + again.id + "/delete", {});
  sweepPictures(sql, day(17)); sweepPictures(sql, day(32)); assert.equal(await there(own), true, "a deleted document can be put back with its pictures");
  database.exec("DELETE FROM page_removals");
  sweepPictures(sql, day(33)); assert.equal(await there(own), true, "not with its document");
  sweepPictures(sql, day(48)); assert.deepEqual([await there(own), await there(shared)], [false, true]);
});

test("the text keeps its own limit whatever the pictures weigh, and a picture over the limit is refused with the reason", async t => {
  assertPagesBodySize(doc(image(dataUrl(noisePng(1000))), text("字")));
  assert.throws(() => assertPagesBodySize(doc(text("字".repeat(MAX_BODY_CHARS)))), { code: "pages.body_too_large" });
  const { http, request } = await servePages(t);
  // What only looks like a picture (an agent may write one) is text: it stays as written and counts as text.
  const unfit = ["data:image/svg+xml;base64,PHN2Zw==", "data:image/png;base64,iVBOR..."];
  const kept = (await http<Answer>("", { title: "写坏的图", body: doc(...unfit.map(src => image(src))) })).document;
  assert.deepEqual(pictureSources((await http<Answer>("/" + kept.id, { body: doc(text("照常保存"), ...unfit.map(src => image(src))) })).document.body), unfit);
  assert.throws(() => assertPagesBodySize(doc(image("data:image/svg+xml;base64," + "a".repeat(MAX_BODY_CHARS)))), { code: "pages.body_too_large" });
  const over = await request("/pictures", { src: dataUrl(Buffer.alloc(MATERIAL_FILE_MAX_BYTES + 3)) });
  assert.equal(over.status, 400, await over.clone().text());
  const problem = await over.json() as { code: string; text_key: string; error: string };
  assert.equal(problem.code, "pages.invalid");
  assert.equal(problem.text_key, "pages.error.picture-unfit");
  assert.equal(problem.error, pageText("zh", "pages")("pages.error.picture-unfit"));
  assert.ok(problem.error.includes(`${MATERIAL_FILE_MAX_BYTES / (1024 ** 2)} MiB`));
  const exact = Buffer.alloc(MATERIAL_FILE_MAX_BYTES);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(exact);
  assert.equal((await request("/pictures", { src: dataUrl(exact) })).status, 200);
  const oneOver = Buffer.concat([exact, Buffer.from([1])]);
  assert.equal(Math.ceil(oneOver.length / 3), Math.ceil(exact.length / 3), "the extra byte fits in the same number of base64 groups");
  assert.equal((await request("/pictures", { src: dataUrl(oneOver) })).status, 400);
  assert.equal((await request("/pictures/" + refOf(oneOver).slice(8))).status, 404);
});

test("GIF pictures are served inline, non-image bytes claiming raster MIME are rejected, and missing refs do not abort content.pictures", async t => {
  const pages = await servePages(t), { http, request } = pages;
  const gif = Buffer.from("R0lGODlhAgABAIAAAP///wAAACwAAAAAAgABAAACAgQKADs=", "base64");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const webp = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "latin1");

  const keptGif = await http<{ src: string }>("/pictures", { src: dataUrl(gif, "image/gif") });
  assert.equal(keptGif.src, refOf(gif));
  const shownGif = await request("/pictures/" + refOf(gif).slice(8));
  assert.equal(shownGif.status, 200);
  assert.equal(shownGif.headers.get("content-type"), "image/gif");
  assert.equal(shownGif.headers.get("content-disposition"), "inline; filename*=UTF-8''picture.gif");
  assert.equal(shownGif.headers.get("x-content-type-options"), "nosniff");
  assert.equal(shownGif.headers.get("content-security-policy"), "sandbox");
  assert.ok(Buffer.from(await shownGif.arrayBuffer()).equals(gif));

  // Sniffed JPEG/WebP magic bytes override a mismatched declared raster MIME.
  const keptJpeg = await http<{ src: string }>("/pictures", { src: dataUrl(jpeg, "image/png") });
  assert.equal((await request("/pictures/" + keptJpeg.src.slice(8))).headers.get("content-type"), "image/jpeg");
  const keptWebp = await http<{ src: string }>("/pictures", { src: dataUrl(webp, "image/png") });
  assert.equal((await request("/pictures/" + keptWebp.src.slice(8))).headers.get("content-type"), "image/webp");

  // Non-image bytes disguised with a raster MIME header are rejected and never stored.
  for (const [bytes, declared] of [
    [Buffer.from("<html><script>alert(1)</script></html>"), "image/png"],
    [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/jpeg"],
    [Buffer.alloc(16), "image/gif"],
    [Buffer.from("GIF8wrong", "latin1"), "image/gif"],
    [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), "image/png"],
    [Buffer.from("RIFF\x10\x00\x00\x00WAVEfmt ", "latin1"), "image/webp"],
  ] as const) {
    const refused = await request("/pictures", { src: dataUrl(bytes, declared) });
    assert.equal(refused.status, 400);
    const body = await refused.json() as { code?: string; text_key?: string };
    assert.equal(body.code, "pages.invalid");
    assert.equal(body.text_key, "pages.error.picture-unfit");
    assert.equal((await request("/pictures/" + refOf(bytes).slice(8))).status, 404);
  }
  const refusedDoc = await request("", { title: "伪造图片", body: doc(image(dataUrl(Buffer.from("<script>alert(1)</script>"), "image/png"))) });
  assert.equal(refusedDoc.status, 400);
  const refusedDocBody = await refusedDoc.json() as { code?: string; text_key?: string };
  assert.equal(refusedDocBody.code, "pages.invalid");
  assert.equal(refusedDocBody.text_key, "pages.error.picture-unfit");

  // A missing picture:<sha256> ref is skipped and counted in linked instead of failing pages.content.pictures.
  const valid = noisePng(20, "valid-for-picker");
  const missingRef = "picture:" + "f".repeat(64);
  const { document } = await http<Answer>("", {
    title: "含缺图文档",
    body: doc(image(dataUrl(valid), "完好图"), image(missingRef, "缺图"), image("https://example.com/web.png", "网图")),
  });
  const picked = await pages.bound.invoke(pagesContentActions.pictures!, { item_id: document.id });
  assert.equal(picked.title, "含缺图文档");
  assert.deepEqual(picked.pictures, [{ alt: "完好图", media_type: "image/png", data: valid.toString("base64") }]);
  assert.equal(picked.linked, 2);
});
