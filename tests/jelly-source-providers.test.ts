import { pageText } from "./fixtures/page-text.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { startFixture, startService } from "./fixtures/integration-plugins.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import test from "node:test";
import assert from "node:assert/strict";
import dnsPromises from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { EventEmitter } from "node:events";
import { isPersonalNetworkAddress } from "@molis-ai/molis-work-contracts/platform/loopback";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { gzipSync, brotliCompressSync, deflateSync } from "node:zlib";
import { isolateProxyEnvironment } from "./fixtures/source-network.js";
import { readMaterialSource as readSource } from "@molis-ai/molis-work-service-materials";
import { type MaterialSourceOptions, assertMaterialHostAllowed, fetchMaterialPublicBytes, isMaterialPublicAddress, materialRedirectTarget, readMaterialPublicBody, resolveMaterialPublicAddresses, validateMaterialPublicURL, type MaterialPublicResponse } from "@molis-ai/molis-work-service-materials/testing";
import { homeSiteReaders } from "../apps/local-host/dist/material-site-readers.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import type { MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { ADDRESSES_NEVER_PUBLIC, ADDRESSES_PUBLIC } from "./fixtures/public-address-policy.js";
const home = mkdtempSync(join(tmpdir(), "material-reader-"));
test.before(async () => { await startService(home, "rss"); });
test.after(() => rmSync(home, { recursive: true, force: true }));
const readMaterialSource = (url: string, options?: MaterialSourceOptions) => readSource(url, { siteReader: homeSiteReaders(home), ...options });
const page = (url: string, body: string, type = "text/html"): MaterialPublicResponse => ({ data: Buffer.from(body), type, final_url: url, status: 200 });
const material = (text: string): MaterialExtraction => ({ text, extractor: "test-extractor", pages: [{ number: 1, text, method: "test", confidence: null }], coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } });
const noteHTML = (id: string, note: Record<string, unknown>) => `<script>window.__INITIAL_STATE__=${JSON.stringify({ note: { noteDetailMap: { [id]: { note } } } })};</script>`;

test("a new integration's declared site reader handles its own page through the public material transport", async () => {
  const source = "https://archive.example/story", body = "A new site's material";
  const registry = await homeIntegrationRegistry(home);
  await startFixture(registry, {
    manifest: {
      plugin_uuid: "1cecb0f9-a415-4279-af08-53354c613512", name: "Archive", publisher: { publisher_id: "io.example" },
      entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }], permissions: [{ permission: "materials:fetch", reason: "Read a story" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      integrations: [{ integration_id: "archive", kind: "site_reader", hosts: ["archive.example"] }],
    },
    async start() { return { site_readers: { archive: {
      read: async (url, page) => ({ source_url: url, provider: "archive", extractor: "story", text: new TextDecoder().decode(page.data),
        coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } }),
    } } }; },
  });
  const result = await readMaterialSource(source, { fetch: async target => page(target, body, "application/example") });
  assert.equal(result.provider, "archive");
  assert.equal(result.text, body);
  assert.equal(result.source_url, source);
});
test("site readers accept only their public note or video paths", async () => {
  for (const url of ["https://bilibili.com.evil.example/video/x", "https://www.xiaohongshu.com/explore/abc/extra", "https://www.xiaohongshu.com/explore/%2fsecret"]) {
    const result = await readMaterialSource(url, { fetch: async target => page(target, "<article>Public article</article>") });
    assert.equal(result.provider, "article");
  }
  const short = "https://b23.tv/abc";
  await assert.rejects(readMaterialSource(short, { fetch: async () => page("https://example.com", "") }), { code: "material.source.redirect_mismatch", text_key: "rss.material.error.video-redirect" });
});
test("a site's embedded state is read as data without evaluating scripts", async () => {
  const url = "https://www.xiaohongshu.com/explore/abc_123?token=opaque";
  const html = '<script>window.__INITIAL_STATE__={"noteDetailMap":{"abc_123":{"desc":"} undefined","missing":undefined}}}; evil()</script>';
  assert.equal((await readMaterialSource(url, { fetch: async () => page(url, html) })).text, "} undefined");
  await assert.rejects(readMaterialSource(url, { fetch: async () => page(url, '<script>__INITIAL_STATE__={"x":(()=>{throw 1})()};</script>') }), { code: "material.source.unavailable", text_key: "rss.material.error.page-unreadable" });
});
test("safe reader rejects credentialed, private, mapped IPv6 and reserved destinations before a network request", async () => {
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "198.18.0.1", "192.0.2.1", "203.0.113.1", "::1", "::ffff:127.0.0.1", "2001:db8::1", "2002:7f00:1::"]) assert.equal(isMaterialPublicAddress(ip), false, ip);
  assert.equal(isMaterialPublicAddress("8.8.8.8"), true); assert.equal(isMaterialPublicAddress("2606:4700:4700::1111"), true);
  for (const [url, code] of [["file:///tmp/a", "material.source.invalid_url"], ["https://user:secret@example.com", "material.source.invalid_url"], ["http://127.0.0.1", "material.source.private_address"], ["http://localhost", "material.source.private_address"], ["http://host.local", "material.source.private_address"], ["https://[::1]", "material.source.private_address"]]) assert.throws(() => validateMaterialPublicURL(url!), { code }, url);
  // A refusal of the source reader is an ActionError under the platform's material name; the kind gives its status (a bad address is the caller's mistake, 400).
  for (const [url, code] of [["file:///tmp/a", "material.source.invalid_url"], ["http://localhost", "material.source.private_address"]] as const) {
    assert.throws(() => validateMaterialPublicURL(url), (error: unknown) => error instanceof ActionError && error.code === code && actionHttpStatus(error) === 400, url);
  }
  await assert.rejects(fetchMaterialPublicBytes("http://169.254.169.254/latest/meta-data"), { code: "material.source.private_address" });
  // C-04: a name public DNS never answers for is refused before any lookup, whatever its case or trailing dot.
  const privateName = (error: unknown) => error instanceof ActionError && error.code === "material.source.private_address";
  for (const url of ["http://LOCALHOST", "http://localhost.", "http://a.localhost", "http://A.LOCALHOST.", "http://HOST.LOCAL", "http://host.local.", "https://metadata.google.internal",
    "http://router.home.arpa", "http://nas.lan", "http://[::1]"]) assert.throws(() => validateMaterialPublicURL(url), privateName, url);
  // A pasted link may name the person's network or this machine by its exact loopback name (the answers are checked after lookup),
  // never another name for this machine.
  for (const url of ["http://nas.local", "http://NAS.LOCAL.", "http://router.home.arpa", "http://localhost", "http://[::1]", "http://127.0.0.1"]) assert.doesNotThrow(() => validateMaterialPublicURL(url, true), url);
  for (const url of ["http://a.localhost", "http://A.LOCALHOST.", "http://localhost."]) assert.throws(() => validateMaterialPublicURL(url, true), privateName, url);
});
test("known proxy synthetic answers resolve through system DNS while private and mixed answers stay blocked", async () => {
  const publicAddress = { address: "8.8.8.8", family: 4 }; let calls = 0;
  const lookupRecords = async (hostname: string) => { assert.equal(hostname, "public.example"); calls++; return [publicAddress]; };
  assert.deepEqual(await resolveMaterialPublicAddresses("public.example", undefined, { lookup: async () => [{ address: "198.18.0.58", family: 4 }, { address: "fdfe:dcba:9876::3d", family: 6 }], lookupRecords }), [publicAddress]);
  assert.equal(calls, 1);
  for (const values of [["127.0.0.1"], ["10.0.0.1"], ["fdfe:1234::1"], ["198.18.0.58", "10.0.0.1"], ["198.18.0.58", "8.8.8.8"]]) await assert.rejects(resolveMaterialPublicAddresses("public.example", undefined, { lookup: async () => values.map(address => ({ address, family: address.includes(":") ? 6 : 4 })), lookupRecords }), { code: "material.source.private_address" });
  assert.equal(calls, 1);
  await assert.rejects(resolveMaterialPublicAddresses("public.example", undefined, { lookup: async () => [{ address: "198.19.0.58", family: 4 }], lookupRecords: async () => [{ address: "10.0.0.1", family: 4 }] }), { code: "material.source.private_address", text_key: "workbench.material.error.private-address" });
  await assert.rejects(resolveMaterialPublicAddresses("public.example", undefined, { lookup: async () => [{ address: "198.19.0.58", family: 4 }], lookupRecords: async () => [] }), { code: "material.source.private_address", text_key: "workbench.material.error.private-address" });
  assert.deepEqual(await resolveMaterialPublicAddresses("public.example", undefined, { lookup: async () => [publicAddress], lookupRecords }), [publicAddress]); assert.equal(calls, 1);
});
test("public compressed bodies enforce both decoded and wire size without evaluating content", async () => {
  const text = Buffer.from("公开正文内容".repeat(30));
  for (const [encoding, compress] of [["gzip", gzipSync], ["br", brotliCompressSync], ["deflate", deflateSync]] as const) assert.deepEqual(await readMaterialPublicBody(Readable.from([compress(text)]), encoding, 4096), text);
  await assert.rejects(readMaterialPublicBody(Readable.from([gzipSync(Buffer.from("a".repeat(100000)))]), "gzip", 1024), { code: "material.source.too_large", text_key: "workbench.material.error.decoded-large" });
  await assert.rejects(readMaterialPublicBody(Readable.from([Buffer.alloc(2048)]), "identity", 1024), { code: "material.source.too_large", text_key: "workbench.material.error.page-large" });
  await assert.rejects(readMaterialPublicBody(Readable.from([Buffer.from("not-gzip")]), "gzip", 1024), { code: "material.source.invalid_encoding", text_key: "workbench.material.error.page-format" });
  await assert.rejects(readMaterialPublicBody(Readable.from([text]), "unknown", 4096), { code: "material.source.unsupported_encoding", text_key: "workbench.material.error.page-format" });
});
test("Bilibili prefers qualified subtitles in the active UI language and retains timestamps without a model download", async () => {
  const url = "https://www.bilibili.com/video/BVexample"; const seen: string[] = [];
  const lines = Array.from({ length: 40 }, (_, i) => ({ from: i, to: i + 1, content: `日本語字幕の公開テキストです。${i}` }));
  const options: MaterialSourceOptions = {
    async fetch(target, options) {
      seen.push(target); assert.ok(options?.maxBytes && options.maxBytes > 0);
      if (target === url) return page(url, '<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123,"title":"视频标题"}}</script>');
      if (target.includes("/x/player/v2?")) return page(target, JSON.stringify({ code: 0, data: { subtitle: { subtitles: [
        { lan: "zh-Hans", subtitle_url: "https://cdn.example/chinese" },
        { lan: "ja", subtitle_url: "https://cdn.example/preview" },
        { lan: "ai-ja", subtitle_url: "//cdn.example/japanese" },
      ] } } }), "application/json");
      if (target.endsWith("preview")) return page(target, JSON.stringify({ body: [{ from: 0, to: 1, content: "予告" }] }), "application/json");
      if (target.endsWith("japanese")) return page(target, JSON.stringify({ body: lines }), "application/json");
      throw new Error("unexpected fetch");
    },
    async extractMaterial() { assert.fail("subtitles are read as text, never extracted"); }
  };
  const result = await runWithLocale("ja", () => readMaterialSource(url, options));
  assert.equal(result.provider, "bilibili");
  assert.deepEqual(result.segments, lines.map(row => ({ start_seconds: row.from, end_seconds: row.to, text: row.content })));
  assert.equal(result.coverage.status, "sufficient");
  assert.equal(result.title, "视频标题");
  assert.deepEqual(seen.filter(target => new URL(target).hostname === "cdn.example"), ["https://cdn.example/preview", "https://cdn.example/japanese"]);
});
test("Batch 112: Bilibili without qualified public subtitles asks for pasted subtitles and never downloads audio", async () => {
  const url = "https://www.bilibili.com/video/BVexample"; const seen: string[] = [];
  await assert.rejects(readMaterialSource(url, {
    async fetch(target) {
      seen.push(target);
      if (target === url) return page(url, '<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123}}</script>');
      if (target.includes("/x/player/v2?")) return page(target, JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }), "application/json");
      throw new Error("unexpected fetch");
    },
    async extractMaterial() { assert.fail("no audio is transcribed"); }
  }), { code: "material.source.subtitles_missing", text_key: "common.error.subtitles-missing" });
  assert.ok(!seen.some(target => target.includes("/x/player/playurl?")), "the audio stream address is never asked for");
});
test("B112-07 the subtitle step preserves withdrawal and cancellation, and missing public subtitles keep their own reason", async () => {
  const url = "https://www.bilibili.com/video/BVexample";
  for (const mode of ["missing", "revoked", "cancelled"]) {
    let requests = 0;
    const stop = new AbortController();
    await assert.rejects(readMaterialSource(url, { signal: stop.signal,
      beforeEffect() {
        if (requests === 2 && mode === "revoked") throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" });
        if (requests === 2 && mode === "cancelled") stop.abort();
      },
      async fetch(target) {
        requests++;
        if (target === url) return page(target, '<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123}}</script>');
        return page(target, JSON.stringify({ code: 0, data: { subtitle: { subtitles: mode === "missing" ? [] : [{ subtitle_url: "https://cdn.example/subtitle" }] } } }), "application/json");
      },
    }), error => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, mode === "missing" ? "material.source.subtitles_missing" : mode === "revoked" ? "actions.forbidden" : "material.source.cancelled");
      return true;
    });
    assert.equal(requests, 2);
  }
});
test("Batch 112: a podcast page is read as an ordinary article, and its audio is never fetched", async () => {
  const seen: string[] = [];
  const result = await readMaterialSource("https://www.xiaoyuzhoufm.com/episode/abc", { async fetch(target) {
    seen.push(target);
    return page(target, `<title>节目标题</title><meta property="og:audio" content="https://cdn.example/a.mp3"><article><p>${"节目简介的公开文字。".repeat(8)}</p></article>`);
  }, async extractMaterial() { assert.fail("no audio is transcribed"); } });
  assert.equal(result.provider, "article"); assert.equal(result.title, "节目标题"); assert.match(result.text, /节目简介/);
  assert.deepEqual(seen, ["https://www.xiaoyuzhoufm.com/episode/abc"]);
});
test("Xiaohongshu exact note identity, source text and bounded images are preserved", async () => {
  const id = "abc123"; const url = `https://www.xiaohongshu.com/explore/${id}?xsec_token=private-query`;
  const html = noteHTML(id, { noteId: id, title: "标题", desc: "原始正文内容", tagList: [{ name: "实践" }], imageList: [{ urlDefault: "https://cdn.example/image.png" }] });
  const result = await readMaterialSource(url, { async fetch(target, options) { if (target === url) return page(url, html); assert.equal(options?.headers?.referer, `https://www.xiaohongshu.com/explore/${id}`); assert.ok(options!.maxBytes! <= 25 * 1024 * 1024); return page(target, "image", "image/png"); }, async extractMaterial() { return material("图片上的文字"); } });
  assert.match(result.text, /原始正文内容/); assert.match(result.text, /图片上的文字/); assert.equal(result.pages?.[0]?.number, 1); assert.equal(result.coverage.status, "partial"); assert.equal(result.source_url, url);
  // P1-31 / S4-4-P1-04: never leak raw developer error.message when image extraction fails without text_key.
  const leaked = await runWithLocale("en", () => readMaterialSource(url, {
    async fetch(target) { return target === url ? page(url, html) : page(target, "image", "image/png"); },
    async extractMaterial() { throw new ActionError("material.failed", "RAW_DEV_MESSAGE_MUST_NOT_LEAK", { text_key: "" }); },
  }));
  assert.doesNotMatch(leaked.coverage.issues.join(" "), /RAW_DEV_MESSAGE_MUST_NOT_LEAK/u);
  assert.match(leaked.coverage.issues.join(" "), /Couldn’t read this image/u);
  await assert.rejects(readMaterialSource(url, { fetch: async () => page(url, noteHTML("different", { desc: "other" })) }), { code: "material.source.note_mismatch", text_key: "rss.material.error.note-mismatch" });
});
test("restricted and redirected-to-other-note XHS pages stay explicit failures", async () => {
  const url = "https://www.xiaohongshu.com/explore/abc";
  await assert.rejects(readMaterialSource(url, { async fetch() { return page(url, "请登录后完成验证码"); } }), { code: "material.source.restricted", text_key: "rss.material.error.page-unreadable" });
  await assert.rejects(readMaterialSource(url, { async fetch() { return page("https://www.xiaohongshu.com/explore/other", noteHTML("other", { noteId: "other", desc: "别人的内容" })); } }), { code: "material.source.note_mismatch", text_key: "rss.material.error.note-mismatch" });
  await assert.rejects(readMaterialSource(url, { async fetch() { return page(url, noteHTML("abc", { noteId: "abc", title: "只有标题", tags: ["只有标签"] })); } }), { code: "material.source.insufficient", text_key: "rss.material.error.note-empty" });
});
test("Batch 112: an XHS video note keeps its original body, says the video is not transcribed, and never fetches the video", async () => {
  const url = "https://www.xiaohongshu.com/explore/abc"; const seen: string[] = [];
  const result = await readMaterialSource(url, { async fetch(target) { seen.push(target); return target === url ? page(url, noteHTML("abc", { noteId: "abc", title: "视频", desc: "视频原作者的正文", type: "video", video: { masterUrl: "https://cdn.example/video.mp4" } })) : page(target, "video", "video/mp4"); }, async extractMaterial() { assert.fail("no video is transcribed"); } });
  assert.match(result.text, /原作者的正文/); assert.equal(Object.hasOwn(result, "model_required"), false); assert.equal(result.coverage.status, "partial");
  assert.match(result.coverage.issues.join(" "), /视频不转写/); assert.deepEqual(seen, [url]);
});
test("Batch 112: an XHS note with no declared type is a video only when a stream key holds an address; a cover image alone keeps it a picture note", async () => {
  const url = "https://www.xiaohongshu.com/explore/abc";
  const video = await readMaterialSource(url, { async fetch() { return page(url, noteHTML("abc", { noteId: "abc", title: "视频", desc: "正文", videoInfo: { media: { stream: { h264: [{ masterUrl: "https://cdn.example/v.mp4" }] } } } })); }, async extractMaterial() { assert.fail("no video is transcribed"); } });
  assert.match(video.coverage.issues.join(" "), /视频不转写/);
  let read = 0;
  const picture = await readMaterialSource(url, { async fetch(target) { return target === url ? page(url, noteHTML("abc", { noteId: "abc", title: "图集", desc: "正文", video: { image: { thumbnailUrl: "https://cdn.example/cover.jpg" } }, imageList: [{ urlDefault: "https://cdn.example/1.png" }] })) : page(target, "image", "image/png"); }, async extractMaterial() { read++; return material("图上的字"); } });
  assert.equal(read, 1, "the picture is read"); assert.doesNotMatch(picture.coverage.issues.join(" "), /视频不转写/); assert.match(picture.text, /图上的字/);
});
test("public articles explain coverage in the language of the request", async () => {
  for (const locale of ["zh", "en", "ja"]) {
    const result = await runWithLocale(locale, () => readMaterialSource("https://example.com/article", {
      fetch: async target => page(target, "<article>Public article</article>"),
    }));
    assert.deepEqual(result.coverage.issues, [pageText(locale)("workbench.material.article-text")]);
  }
});

test("generic public articles retain readable body while omitting executable/page-navigation content", async () => {
  const result = await readMaterialSource("https://example.com/article", { async fetch(target) { return page(target, `<title>示例&amp;文章</title><nav>导航</nav><article><script>secret()</script><p>${"真实公开文章内容。".repeat(8)}</p></article>`); } });
  assert.equal(result.title, "示例&文章"); assert.doesNotMatch(result.text, /secret|导航/); assert.equal(result.coverage.status, "partial");
});
test("a pasted link and adjoining text are never sent as one public web address", async () => {
  const base = "https://archive.example/story", calls: string[] = [];
  const beforeEffect = () => { calls.push("before"); };
  const fetch: NonNullable<MaterialSourceOptions["fetch"]> = async url => {
    calls.push(url);
    return page(url, "<article><p>The document body has enough text to read.</p></article>");
  };
  for (const source of [base + "\nNotes", base + "\r\nNext", base + " draft", base + "\u3000draft", base + "\tprivate",
    base + "\u0000private", base + "\u0085private", base + "\nhttps://example.org", "https:archive.example/story"]) {
    for (const pastedLink of [undefined, source]) {
      await assert.rejects(readSource(source, { beforeEffect, fetch, pastedLink }), { code: "material.source.invalid_url" });
    }
  }
  assert.deepEqual(calls, []);
  const escaped = base + "%20one?part=two%20words";
  await readSource(escaped, { beforeEffect, fetch, pastedLink: escaped });
  assert.deepEqual(calls, ["before", escaped]);
});

test("cancelled source never starts fetching", async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  await assert.rejects(readMaterialSource("https://example.com", { signal: controller.signal, async fetch() { calls++; throw new Error("should not fetch"); } }), { code: "material.source.cancelled" }); assert.equal(calls, 0);
});

test("RAC-27 source authority is checked before the first fetch, every later fetch and system DNS fallback", async () => {
  const refusal = new ActionError("actions.forbidden", "authority withdrawn", { text_key: "" }); let fetches = 0;
  const beforeEffect = () => { throw refusal; };
  await assert.rejects(readMaterialSource("https://example.com", { beforeEffect,
    async fetch() { fetches++; throw new Error("must not fetch"); } }), error => error === refusal);
  assert.equal(fetches, 0);
  const url = "https://www.xiaohongshu.com/explore/abc";
  await assert.rejects(readMaterialSource(url, { beforeEffect() { if (fetches) throw refusal; },
    async fetch(target) { fetches++; return page(target, noteHTML("abc", { noteId: "abc", title: "标题", desc: "原始正文内容", imageList: [{ urlDefault: "https://cdn.example/image.png" }] })); },
    async extractMaterial() { assert.fail("withdrawn source cannot reach extraction"); } }), error => error === refusal);
  assert.equal(fetches, 1, "no image fetch after the first page withdrew authority");
  let active = true, fallbacks = 0;
  await assert.rejects(resolveMaterialPublicAddresses("public.example", undefined, {
    async lookup() { active = false; return [{ address: "198.18.0.58", family: 4 }]; },
    async lookupRecords() { fallbacks++; return [{ address: "8.8.8.8", family: 4 }]; },
  }, () => { if (!active) throw refusal; }), error => error === refusal);
  assert.equal(fallbacks, 0, "no system DNS network request after lookup withdrew authority");
});

// Security invariant S-10 (docs/system/SECURITY-INVARIANTS.md): the same table every address policy is held to.
test("the reader's address policy refuses every address of the shared table that is not public", () => {
  for (const address of ADDRESSES_NEVER_PUBLIC) assert.equal(isMaterialPublicAddress(address), false, address);
  for (const address of ADDRESSES_PUBLIC) assert.equal(isMaterialPublicAddress(address), true, address);
});

// BL-492 (specs/archive/repository-anti-corruption/slices/pg017-sandbox-services.md §3.4): the material reader can be held to a list of exact host
// names, so a caller that approved a few domains (a sandboxed plugin, over its broker) gets no page, redirect, API or media file from another
// host. The list is checked before a host is looked up or contacted, on every request the reader makes.
const refusal = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;
const NOT_ALLOWED = "material.source.domain_not_allowed";
const host = (value: string) => new URL(value);

test("BL492-01 a host outside the allowed list is refused, by exact name, and without a list every public host is allowed", () => {
  const allowed = ["docs.example.com", "example.org"];
  assert.doesNotThrow(() => assertMaterialHostAllowed(host("https://docs.example.com/a?b=1"), allowed));
  assert.doesNotThrow(() => assertMaterialHostAllowed(host("https://DOCS.example.com:443/a"), allowed), "a host name is compared as the URL parser lowercases it");
  for (const other of ["https://example.com/", "https://www.example.org/", "https://docs.example.com.evil.example/", "https://evil.example/docs.example.com", "https://user.docs.example.com/"]) {
    assert.throws(() => assertMaterialHostAllowed(host(other), allowed), refusal(NOT_ALLOWED), other);
  }
  assert.throws(() => assertMaterialHostAllowed(host("https://docs.example.com/"), []), refusal(NOT_ALLOWED), "an empty list allows nothing");
  assert.doesNotThrow(() => assertMaterialHostAllowed(host("https://anything.example/"), undefined));
});

test("BL492-02 the first request is refused before any lookup or request, and a redirect off the list is refused the same way", async () => {
  // A host that would resolve and answer if asked: the refusal is the reader's own, before it asks anyone.
  await assert.rejects(fetchMaterialPublicBytes("https://example.com/", { allowedHosts: ["docs.example.com"] }), refusal(NOT_ALLOWED));
  // A name that cannot be resolved: had the reader looked it up first, the failure would be a DNS one, not the list's.
  await assert.rejects(fetchMaterialPublicBytes("https://never-resolves.invalid/", { allowedHosts: ["docs.example.com"] }), refusal(NOT_ALLOWED));
  await assert.rejects(fetchMaterialPublicBytes("https://docs.example.com/", { allowedHosts: [] }), refusal(NOT_ALLOWED), "an empty list allows nothing, it does not mean no list");
  const from = host("https://docs.example.com/start");
  assert.equal(materialRedirectTarget(from, "/next?page=2", ["docs.example.com"]), "https://docs.example.com/next?page=2");
  assert.equal(materialRedirectTarget(from, "https://example.org/", ["docs.example.com", "example.org"]), "https://example.org/");
  assert.equal(materialRedirectTarget(from, "https://evil.example/", undefined), "https://evil.example/", "no list, no restriction");
  for (const location of ["https://evil.example/", "//evil.example/x", "https://docs.example.com.evil.example/", "https://example.com/"]) {
    assert.throws(() => materialRedirectTarget(from, location, ["docs.example.com"]), refusal(NOT_ALLOWED), location);
  }
  assert.throws(() => materialRedirectTarget(from, undefined, ["docs.example.com"]), refusal("material.source.redirect_invalid"));
  assert.throws(() => materialRedirectTarget(from, "http://[bad", ["docs.example.com"]), refusal("material.source.redirect_invalid"));
});

test("BL492-04 every request a source's reader makes carries the list: its page, the API it follows to and the subtitles it downloads", async () => {
  const url = "https://www.bilibili.com/video/BVexample"; const seen: string[] = [];
  const state = '<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123,"title":"视频标题"}}</script>';
  const options = (allowedHosts: readonly string[]): MaterialSourceOptions => ({
    allowed_hosts: allowedHosts,
    async fetch(target, request) {
      // The reader hands its fetcher the list on every call; the fetcher is the real check, applied to what it was handed.
      assert.deepEqual(request?.allowedHosts, allowedHosts);
      assertMaterialHostAllowed(host(target), request?.allowedHosts);
      seen.push(target);
      if (target === url) return page(url, state);
      if (target.includes("/x/player/v2?")) return page(target, JSON.stringify({ code: 0, data: { subtitle: { subtitles: [{ lan: "zh-Hans", subtitle_url: "https://cdn.example/chinese" }] } } }), "application/json");
      if (target.endsWith("chinese")) return page(target, JSON.stringify({ body: Array.from({ length: 30 }, (_, i) => ({ from: i, to: i + 1, content: `这是第${i}段真实公开中文字幕内容` })) }), "application/json");
      throw new Error("unexpected fetch");
    },
    async extractMaterial() { assert.fail("subtitles are enough"); },
  });
  // Only the page's host is allowed: the page is read, the API on another host is refused, and nothing after it is requested.
  await assert.rejects(readMaterialSource(url, options(["www.bilibili.com"])), refusal(NOT_ALLOWED));
  assert.deepEqual(seen, [url]);
  // Every host the read follows to, allowed: it reads.
  seen.length = 0;
  const read = await readMaterialSource(url, options(["www.bilibili.com", "api.bilibili.com", "cdn.example"]));
  assert.equal(read.provider, "bilibili");
  assert.equal(seen.length, 3);
  // A plain article on an allowed host reads; the same article on another host is refused before its fetch.
  const article = (allowedHosts: readonly string[]) => readMaterialSource("https://example.com/post", { allowed_hosts: allowedHosts, async fetch(target, request) {
    assertMaterialHostAllowed(host(target), request?.allowedHosts); return page(target, `<article><p>${"真实公开文章内容。".repeat(8)}</p></article>`);
  } });
  assert.equal((await article(["example.com"])).provider, "article");
  await assert.rejects(article(["docs.example.com"]), refusal(NOT_ALLOWED));
});

test("BL492-03 a redirect the server answers with is refused off the list before its host is looked up or contacted, and followed on the list", async t => {
  // The reader's own transport and resolver, replaced for this test only: what is looked up and what is requested is what is counted.
  const looked: string[] = [], requested: string[] = [];
  const answers = new Map<string, { status: number; location?: string }>([
    ["https://docs.example.com/start", { status: 302, location: "https://evil.example/steal" }],
    ["https://docs.example.com/inside", { status: 302, location: "/landed" }],
    ["https://docs.example.com/landed", { status: 200 }],
    ["https://docs.example.com/hop", { status: 307, location: "https://docs.example.com.evil.example/" }],
  ]);
  t.mock.method(dnsPromises, "lookup", async (hostname: string) => { looked.push(hostname); return [{ address: "93.184.216.34", family: 4 }]; });
  t.mock.method(https, "request", (target: URL, _options: unknown, onResponse: (response: unknown) => void) => {
    requested.push(target.href);
    const answer = answers.get(target.href)!;
    const body = Readable.from([Buffer.from("ok")]);
    const response = Object.assign(body, { statusCode: answer.status, headers: { ...(answer.location ? { location: answer.location } : {}), "content-type": "text/plain" }, destroy() { return body; } });
    return { on() { return this; }, end() { queueMicrotask(() => onResponse(response)); }, destroy() {} };
  });
  syncBuiltinESMExports();
  try {
    const allowedHosts = ["docs.example.com"];
    await assert.rejects(fetchMaterialPublicBytes("https://docs.example.com/start", { allowedHosts }), refusal(NOT_ALLOWED));
    assert.deepEqual(looked, ["docs.example.com"], "the host the server redirected to was never looked up");
    assert.deepEqual(requested, ["https://docs.example.com/start"], "and never contacted");
    await assert.rejects(fetchMaterialPublicBytes("https://docs.example.com/hop", { allowedHosts }), refusal(NOT_ALLOWED), "a name that only starts like an allowed one is another host");
    const followed = await fetchMaterialPublicBytes("https://docs.example.com/inside", { allowedHosts });
    assert.equal(followed.final_url, "https://docs.example.com/landed");
    assert.equal(followed.data.toString(), "ok");
    // The same redirect with no list is followed to another host: the list is what refused it.
    looked.length = 0; requested.length = 0;
    answers.set("https://evil.example/steal", { status: 200 });
    assert.equal((await fetchMaterialPublicBytes("https://docs.example.com/start", {})).final_url, "https://evil.example/steal");
    assert.deepEqual(looked, ["docs.example.com", "evil.example"]);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

// The corporate fake-IP proxy (user decision 2026-09-27): a lookup answer in 198.18.0.0/15 is a normal address, but only for a read that carries
// an allowed list and whose host name passed it. S-10's table still says the range is not public, and a read with no list keeps its fallback.
const fakeIpLookup = (...addresses: string[]) => ({ async lookup() { return addresses.map(address => ({ address, family: 4 })); } });
test("BL492-06 a read that carries a list takes a lookup answer in 198.18.0.0/15 as it is, without the system DNS; a read with no list still asks the system DNS", async () => {
  let asked = 0;
  const lookupRecords = async () => { asked++; return [{ address: "93.184.216.34", family: 4 }]; };
  assert.deepEqual(await resolveMaterialPublicAddresses("docs.example.com", undefined, { ...fakeIpLookup("198.18.0.58", "198.19.255.254"), lookupRecords }, undefined, true),
    [{ address: "198.18.0.58", family: 4 }, { address: "198.19.255.254", family: 4 }]);
  assert.equal(asked, 0, "the answer was taken as it came");
  assert.deepEqual(await resolveMaterialPublicAddresses("docs.example.com", undefined, { ...fakeIpLookup("198.18.0.58"), lookupRecords }), [{ address: "93.184.216.34", family: 4 }], "no list: the fallback, as before");
  assert.equal(asked, 1);
  // Dual-stack fake-IP placeholders (IPv4 + IPv6) under an allowed list still fall back to configured DNS instead of failing closed early.
  assert.deepEqual(await resolveMaterialPublicAddresses("docs.example.com", undefined, {
    async lookup() { return [{ address: "198.18.0.58", family: 4 }, { address: "fdfe:dcba:9876::3d", family: 6 }]; },
    lookupRecords,
  }, undefined, true), [{ address: "93.184.216.34", family: 4 }], "allowed list + dual-stack placeholder falls back to configured DNS");
  assert.equal(asked, 2);
  assert.equal(isMaterialPublicAddress("198.18.0.58"), false, "S-10's table is untouched: the range is not public");
});

test("BL492-06 the exception is that range and no other: everything else reserved is still refused for a read that carries a list, mixed with fake-IP answers or alone", async () => {
  const refused = (...addresses: string[]) => assert.rejects(resolveMaterialPublicAddresses("docs.example.com", undefined, fakeIpLookup(...addresses), undefined, true), refusal("material.source.private_address"), addresses.join(" "));
  for (const other of ["198.51.100.7", "100.64.0.1", "10.0.0.5", "127.0.0.1", "169.254.1.1", "192.168.1.1", "172.16.0.1", "192.0.0.8", "0.0.0.0", "224.0.0.1"]) await refused(other);
  // The range's neighbours are ordinary public addresses: they pass because they are public, not because of the exception.
  for (const neighbour of ["198.17.255.255", "198.20.0.0"]) assert.equal(isMaterialPublicAddress(neighbour), true, neighbour);
  assert.deepEqual((await resolveMaterialPublicAddresses("docs.example.com", undefined, fakeIpLookup("198.18.0.0", "198.19.255.255"), undefined, true)).map(item => item.address), ["198.18.0.0", "198.19.255.255"], "both ends of the range");
  await refused("198.18.0.5", "10.0.0.5");
  // The IPv6 block of the same proxy is not part of the decision: it is not taken directly, falls back to configured DNS, and when DNS also returns a placeholder it is refused with the proxy-address remedy.
  let ipv6RecordsCalls = 0;
  await assert.rejects(resolveMaterialPublicAddresses("docs.example.com", undefined, {
    async lookup() { return [{ address: "fdfe:dcba:9876::1", family: 6 }]; },
    async lookupRecords() { ipv6RecordsCalls++; return [{ address: "fdfe:dcba:9876::1", family: 6 }]; },
  }, undefined, true), { code: "material.source.private_address", text_key: "workbench.material.error.proxy-address" });
  assert.equal(ipv6RecordsCalls, 1);
});

test("BL492-07 a URL written as an IP address is refused, 198.18.x.x included, with a list or without", async () => {
  for (const allowedHosts of [undefined, ["198.18.0.5"], ["docs.example.com"]]) {
    await assert.rejects(fetchMaterialPublicBytes("https://198.18.0.5/", { ...(allowedHosts ? { allowedHosts } : {}) }), refusal("material.source.private_address"), JSON.stringify(allowedHosts));
    await assert.rejects(fetchMaterialPublicBytes("https://198.19.7.7:8443/x", { ...(allowedHosts ? { allowedHosts } : {}) }), (error: unknown) => ["material.source.private_address", "material.source.invalid_url"].includes((error as { code?: string }).code ?? ""), "a non-default port is refused as well");
  }
});

test("BL492-08 a list read of an approved name that the proxy answers with 198.18.x.x is made, pinned to that address; the same name off the list is not looked up at all", async t => {
  isolateProxyEnvironment(t); // The direct route is what pins the address through `lookup`.
  const looked: string[] = [], pinned: string[] = [];
  t.mock.method(dnsPromises, "lookup", async (hostname: string) => { looked.push(hostname); return [{ address: "198.18.0.77", family: 4 }]; });
  t.mock.method(https, "request", (_target: URL, options: { lookup(hostname: string, options: { all?: boolean }, callback: (error: null, address: string, family: number) => void): void }, onResponse: (response: unknown) => void) => {
    options.lookup("docs.example.com", {}, (_error, address) => pinned.push(address));
    const body = Readable.from([Buffer.from("ok")]);
    const response = Object.assign(body, { statusCode: 200, headers: { "content-type": "text/plain" }, destroy() { return body; } });
    return { on() { return this; }, end() { queueMicrotask(() => onResponse(response)); }, destroy() {} };
  });
  syncBuiltinESMExports();
  try {
    const read = await fetchMaterialPublicBytes("https://docs.example.com/page", { allowedHosts: ["docs.example.com"] });
    assert.equal(read.data.toString(), "ok");
    assert.deepEqual(pinned, ["198.18.0.77"], "the connection goes to the address the proxy answered with");
    looked.length = 0;
    await assert.rejects(fetchMaterialPublicBytes("https://other.example.com/page", { allowedHosts: ["docs.example.com"] }), refusal(NOT_ALLOWED));
    assert.deepEqual(looked, [], "the name that failed the list was never looked up, so the exception never applied to it");
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("Xiaohongshu and Bilibili rethrow SSRF, forbidden, and cancellation errors instead of downgrading them to issues", async () => {
  const xhsUrl = "https://www.xiaohongshu.com/explore/abc123";
  const xhsHtml = noteHTML("abc123", {
    title: "图文笔记",
    desc: "第一段正文",
    imageList: [{ urlDefault: "https://sns-webpic-qc.xhscdn.com/pic1.jpg" }],
  });
  for (const refusalError of [
    new ActionError("material.source.private_address", "不允许访问内网地址", { text_key: "" }),
    new ActionError("actions.forbidden", "调用已撤权", { text_key: "" }),
  ]) {
    await assert.rejects(
      readMaterialSource(xhsUrl, {
        async fetch(target) {
          if (target === xhsUrl) return page(xhsUrl, xhsHtml);
          throw refusalError;
        },
        async extractMaterial() { return material("never"); },
      }),
      error => error === refusalError,
      `Xiaohongshu must rethrow ${refusalError.code}`,
    );
  }
  const biliUrl = "https://www.bilibili.com/video/BVexample";
  const biliHtml = '<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123,"title":"视频标题"}}</script>';
  const ssrfError = new ActionError("material.source.private_address", "不允许访问内网地址", { text_key: "" });
  await assert.rejects(
    readMaterialSource(biliUrl, {
      async fetch(target) {
        if (target === biliUrl) return page(biliUrl, biliHtml);
        throw ssrfError;
      },
      async extractMaterial() { return material("never"); },
    }),
    error => error === ssrfError,
    "Bilibili must rethrow material.source.private_address",
  );
});

test("F-hc-10: Bilibili and Xiaohongshu source readers rethrow authority, cancellation and policy refusals without degrading", async () => {
  const controlErrors = (): Array<{ label: string; error: Error }> => [
    { label: "actions.forbidden", error: new ActionError("actions.forbidden", "authority withdrawn", { text_key: "" }) },
    { label: "private_address", error: Object.assign(new Error("private address"), { code: "material.source.private_address" }) },
    { label: "domain_not_allowed", error: Object.assign(new Error("domain denied"), { code: "material.source.domain_not_allowed" }) },
    { label: "AbortError", error: Object.assign(new Error("aborted"), { name: "AbortError" }) },
  ];

  for (const { label, error } of controlErrors()) {
    // Bilibili subtitle lookup failure must stop immediately without falling through to later subtitles.
    let biliFetches = 0;
    const biliUrl = "https://www.bilibili.com/video/BVrefuse";
    await assert.rejects(readMaterialSource(biliUrl, {
      async fetch(target) {
        biliFetches += 1;
        if (target === biliUrl) return page(biliUrl, '<script>__INITIAL_STATE__={"videoData":{"bvid":"BVrefuse","cid":456,"title":"标题"}}</script>');
        if (target.includes("/x/player/v2?")) {
          return page(target, JSON.stringify({
            code: 0,
            data: {
              subtitle: {
                subtitles: [
                  { lan: "zh-Hans", subtitle_url: "https://cdn.example/chinese-1" },
                  { lan: "zh-CN", subtitle_url: "https://cdn.example/chinese-2" },
                ],
              },
            },
          }), "application/json");
        }
        if (new URL(target).hostname === "cdn.example") throw error;
        throw new Error(`unexpected fallback fetch: ${target}`);
      },
      async extractMaterial() { assert.fail("must not reach extraction"); },
    }), caught => caught === error, `bilibili:${label}`);
    assert.equal(biliFetches, 3, `bilibili:${label} stops without falling through to later subtitles`);

    // Xiaohongshu image failure must not continue fetching remaining images or return partial results.
    let xhsImageFetches = 0;
    const xhsImgUrl = "https://www.xiaohongshu.com/explore/img123";
    await assert.rejects(readMaterialSource(xhsImgUrl, {
      async fetch(target) {
        xhsImageFetches += 1;
        if (target === xhsImgUrl) {
          return page(xhsImgUrl, noteHTML("img123", {
            noteId: "img123", title: "图文", desc: "正文",
            imageList: [{ urlDefault: "https://cdn.example/1.png" }, { urlDefault: "https://cdn.example/2.png" }],
          }));
        }
        throw error;
      },
      async extractMaterial() { assert.fail("must not reach image extraction"); },
    }), caught => caught === error, `xhs-image:${label}`);
    assert.equal(xhsImageFetches, 2, `xhs-image:${label} does not fetch later images`);
  }
});

test("C-04 D-19 a pasted address admits private unicast only and checks every DNS answer", async () => {
  for (const address of ["10.2.0.7", "172.16.0.1", "192.168.1.1", "fd12:abcd::1"]) {
    assert.equal(isPersonalNetworkAddress(address), true);
    const answer = { address, family: address.includes(":") ? 6 : 4 }, ports = { lookup: async () => [answer] };
    await assert.rejects(resolveMaterialPublicAddresses("docs.test", undefined, ports), refusal("material.source.private_address"));
    assert.deepEqual(await resolveMaterialPublicAddresses("docs.test", undefined, ports, undefined, false, true), [answer]);
  }
  for (const address of ["169.254.169.254", "100.100.100.200", "fe80::1", "fd00:0ec2:0::254", "FD20:00CE:0:0:0:0:0:0254", "fd00:c1::a9fe:a9fe", "fd00:ec2::23", "0.0.0.0", "::ffff:127.0.0.1", "198.51.100.10"]) {
    assert.equal(isPersonalNetworkAddress(address), false);
    const ports = { lookup: async () => [{ address: "10.2.0.7", family: 4 }, { address, family: address.includes(":") ? 6 : 4 }] };
    await assert.rejects(resolveMaterialPublicAddresses("docs.test", undefined, ports, undefined, false, true), refusal("material.source.private_address"));
  }
  for (const address of ["fd00:ec2::254", "fd20:ce::254", "fd00:c1::a9fe:a9fe", "fd00:ec2::23"]) {
    assert.throws(() => validateMaterialPublicURL(`http://[${address}]/`, true), refusal("material.source.private_address"));
  }
});

test("C-04 D-19 only an explicitly named loopback host can read a loopback DNS answer", async t => {
  const loopback = { address: "127.0.0.1", family: 4 }, ipv6 = { address: "::1", family: 6 };
  let answers = [loopback];
  t.mock.method(dnsPromises, "lookup", async () => answers);
  const connections: string[] = [];
  t.mock.method(http, "request", (url: URL, _options: http.RequestOptions, receive: (response: unknown) => void) => {
    connections.push(url.hostname);
    const response = Object.assign(Readable.from([Buffer.from("Local guide")]), { statusCode: 200, headers: { "content-type": "text/plain" } });
    const req = Object.assign(new EventEmitter(), { end() { receive(response); req.emit("close"); }, destroy() {} });
    return req;
  });
  syncBuiltinESMExports();
  try {
    const name = "http://docs.example.test/guide";
    for (const lookupResult of [[loopback], [ipv6], [{ address: "1.1.1.1", family: 4 }, loopback]]) {
      answers = lookupResult;
      await assert.rejects(readMaterialSource(name), refusal("material.source.private_address"));
      await assert.rejects(readMaterialSource(name, { pastedLink: name }), refusal("material.source.private_address"));
    }
    const local = "http://localhost/guide";
    answers = [loopback, { address: "10.2.0.7", family: 4 }];
    await assert.rejects(readMaterialSource(local, { pastedLink: local }), refusal("material.source.private_address"));
    answers = [loopback, ipv6];
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const url = `http://${host}/guide`;
      assert.equal((await readMaterialSource(url, { pastedLink: url })).text, "Local guide");
    }
    assert.deepEqual(connections, ["localhost", "127.0.0.1", "[::1]"]);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("C-04 D-19 a pasted public page cannot redirect to loopback or an intranet address", async t => {
  const url = "https://docs.example.test/guide", connections: string[] = [];
  t.mock.method(dnsPromises, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  let location: string;
  t.mock.method(https, "request", (target: URL, _options: https.RequestOptions, receive: (response: unknown) => void) => {
    connections.push(target.href);
    const response = Object.assign(Readable.from([]), { statusCode: 302, headers: { location } });
    const req = Object.assign(new EventEmitter(), { end() { receive(response); req.emit("close"); }, destroy() {} });
    return req;
  });
  const oldBypass = process.env.no_proxy;
  process.env.no_proxy = "docs.example.test";
  syncBuiltinESMExports();
  try {
    for (location of ["https://127.0.0.1/guide", "https://10.2.0.7/guide"]) {
      await assert.rejects(readMaterialSource(url, { pastedLink: url }), refusal("material.source.private_address"));
    }
    assert.deepEqual(connections, [url, url]);
  } finally {
    if (oldBypass === undefined) delete process.env.no_proxy; else process.env.no_proxy = oldBypass;
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
});

test("C-04 D-19 the connection pins the pasted destination, preserves 203 and 404, and gives other origins no private access", async t => {
  const origin = "http://docs.corp.test:8444", guide = origin + "/guide.md", sent: string[] = [];
  t.mock.method(dnsPromises, "lookup", async () => [{ address: "10.1.2.3", family: 4 }]);
  const bypass = process.env.no_proxy; process.env.no_proxy = "docs.corp.test";
  t.mock.method(http, "request", (url: URL, options: http.RequestOptions, reply: (response: unknown) => void) => {
    sent.push(url.href);
    assert.equal(options.agent, false);
    assert.equal(Reflect.get(options.headers ?? {}, "host"), "docs.corp.test:8444");
    const lookup = options.lookup!;
    lookup(url.hostname, { all: false }, (err, address) => { assert.ifError(err); assert.equal(address, "10.1.2.3"); });
    const target = url.pathname === "/move" ? "/guide.md" : url.pathname === "/escape" ? "http://127.0.0.1/private" : undefined;
    const response = Object.assign(Readable.from([Buffer.from("# Company guide")]), {
      statusCode: target ? 302 : url.pathname === "/missing" ? 404 : 203,
      headers: { "content-type": "text/markdown", location: target },
    });
    const req = Object.assign(new EventEmitter(), { end() { reply(response); req.emit("close"); }, destroy() {} });
    return req;
  });
  syncBuiltinESMExports();
  try {
    const read = await readMaterialSource(guide, { pastedLink: guide });
    assert.deepEqual([read.text, read.status], ["# Company guide", 203]);
    const redirect = origin + "/move";
    assert.equal((await readMaterialSource(redirect, { pastedLink: redirect })).text, "# Company guide");
    const missing = origin + "/missing";
    await assert.rejects(readMaterialSource(missing, { pastedLink: missing }), { code: "material.source.unavailable", details: { status: 404 } });
    const escape = origin + "/escape";
    await assert.rejects(readMaterialSource(escape, { pastedLink: escape }), refusal("material.source.private_address"));
    await assert.rejects(readMaterialSource(guide), refusal("material.source.invalid_url"));
    assert.deepEqual(sent, [guide, redirect, guide, missing, escape]);
  } finally {
    if (bypass === undefined) delete process.env.no_proxy; else process.env.no_proxy = bypass;
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
});

test("C-04 D-19 HTTPS_PROXY tunnels to the vetted address and NO_PROXY keeps the origin direct", async t => {
  const previous = { proxy: process.env.https_proxy, bypass: process.env.no_proxy };
  process.env.https_proxy = "http://proxy.example:3128"; process.env.no_proxy = "";
  const url = "https://handbook.company.example/manual.md", address = "10.45.6.7";
  t.mock.method(dnsPromises, "lookup", async () => [{ address, family: 4 }]);
  const routes: string[] = [];
  t.mock.method(https, "request", (target: URL, options: https.RequestOptions, reply: (response: unknown) => void) => {
    if (options.agent === false) {
      options.lookup!(target.hostname, { all: false }, (err, pinned) => { assert.ifError(err); assert.equal(pinned, address); });
      routes.push("direct");
    } else {
      assert.ok(options.agent instanceof https.Agent);
      assert.equal(options.hostname, address);
      assert.equal(options.servername, target.hostname);
      assert.equal(Reflect.get(options.headers ?? {}, "host"), target.host);
      routes.push("proxy");
    }
    const body = Object.assign(Readable.from(["# Manual"]), { statusCode: 200, headers: { "content-type": "text/markdown" } });
    const req = Object.assign(new EventEmitter(), { end() { reply(body); req.emit("close"); }, destroy() {} });
    return req;
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await readMaterialSource(url, { pastedLink: url })).text, "# Manual");
    process.env.no_proxy = ".company.example:443";
    assert.equal((await readMaterialSource(url, { pastedLink: url })).text, "# Manual");
    await assert.rejects(readMaterialSource(url), refusal("material.source.private_address"));
    assert.deepEqual(routes, ["proxy", "direct"]);
  } finally {
    if (previous.proxy === undefined) delete process.env.https_proxy; else process.env.https_proxy = previous.proxy;
    if (previous.bypass === undefined) delete process.env.no_proxy; else process.env.no_proxy = previous.bypass;
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
});

// Real Node agent and sockets against a proxy on this computer: Node leaves a tunnel it is still building open when its request is destroyed.
for (const stage of ["the CONNECT is unanswered", "the TLS handshake is unanswered"] as const) {
  test(`behind a proxy that stalls while ${stage}, cancelling a material read rejects it and closes the proxy connection`, { timeout: 15_000 }, async t => {
    const stalled = Promise.withResolvers<void>(), dropped = Promise.withResolvers<void>();
    const open = new Set<Socket>(), requested: string[] = [];
    const proxy = createServer(socket => {
      open.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => { open.delete(socket); dropped.resolve(); });
      socket.once("data", head => {
        requested.push(head.toString("latin1").split("\r\n")[0]!);
        if (stage === "the CONNECT is unanswered") { stalled.resolve(); return; }
        socket.once("data", () => stalled.resolve());
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      });
    });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    t.after(() => { for (const socket of open) socket.destroy(); proxy.close(); });
    isolateProxyEnvironment(t, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
    t.mock.method(dnsPromises, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const controller = new AbortController();
    const failed = assert.rejects(fetchMaterialPublicBytes("https://docs.example/guide", { signal: controller.signal }), refusal("material.source.cancelled"));
    await stalled.promise;
    controller.abort();
    await failed; await dropped.promise;
    assert.deepEqual(requested, ["CONNECT 1.1.1.1:443 HTTP/1.1"], "the proxy is asked for the checked address, once");
  });
}

test("a proxy that refuses the CONNECT keeps its own remedy and its connection is closed", { timeout: 15_000 }, async t => {
  const dropped = Promise.withResolvers<void>(), open = new Set<Socket>();
  const proxy = createServer(socket => {
    open.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => dropped.resolve());
    socket.once("data", () => socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"));
  });
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const socket of open) socket.destroy(); proxy.close(); });
  isolateProxyEnvironment(t, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  t.mock.method(dnsPromises, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(fetchMaterialPublicBytes("https://docs.example/guide"), { code: "material.source.unavailable", text_key: "workbench.material.error.proxy" });
  await dropped.promise;
});

test("P2-8 fetchMaterialPublicBytes passes all resolved addresses to pinnedHttpOptions so proxies receive IPv4 when DNS returns IPv6 first", { timeout: 15_000 }, async t => {
  const dropped = Promise.withResolvers<void>(), open = new Set<Socket>(), requested: string[] = [];
  const proxy = createServer(socket => {
    open.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => { open.delete(socket); dropped.resolve(); });
    socket.once("data", head => {
      requested.push(head.toString("latin1").split("\r\n")[0]!);
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
  });
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const socket of open) socket.destroy(); proxy.close(); });
  isolateProxyEnvironment(t, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  t.mock.method(dnsPromises, "lookup", async () => [
    { address: "2606:2800:220:1::1", family: 6 },
    { address: "93.184.216.34", family: 4 },
  ]);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(fetchMaterialPublicBytes("https://docs.example/guide"), { code: "material.source.unavailable", text_key: "workbench.material.error.proxy" });
  await dropped.promise;
  assert.deepEqual(requested, ["CONNECT 93.184.216.34:443 HTTP/1.1"], "all resolved addresses reach pinnedHttpOptions so IPv4 is selected for the proxy tunnel");
});

test("C-04 D-19 a SOCKS-only material read returns the proxy remedy before sending a request", async t => {
  const vars = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
  const previous = vars.map(key => [key, process.env[key]] as const);
  for (const key of vars) delete process.env[key];
  t.mock.method(dnsPromises, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  const send = t.mock.method(https, "request", () => assert.fail("proxy refusal must precede dispatch"));
  syncBuiltinESMExports();
  try {
    process.env.ALL_PROXY = "socks5h://proxy.example:1080";
    await assert.rejects(readMaterialSource("https://docs.example.test/guide"), {
      name: "ActionError", code: "network.proxy.unavailable", kind: "unavailable",
      details: { reason: "proxy_configuration" }, text_key: "common.error.socks-proxy",
    });
    assert.equal(send.mock.callCount(), 0);
    // A site reader encountering the same proxy configuration refusal propagates it instead of falling back to the article parser.
    await assert.rejects(readMaterialSource("https://docs.example.test/guide", {
      fetch: async target => target === "https://docs.example.test/guide"
        ? { data: Buffer.from("<article>Fallback</article>"), type: "text/html", final_url: target, status: 200 }
        : fetchMaterialPublicBytes(target),
      siteReader: async () => ({
        current() {},
        onPermissionRevoked: () => () => {},
        reader: {
          read: async (_source, _response, ports) => {
            await ports.fetch("https://api.example.test/item");
            return null;
          },
        },
      }),
    }), {
      name: "ActionError", code: "network.proxy.unavailable", kind: "unavailable",
      details: { reason: "proxy_configuration" }, text_key: "common.error.socks-proxy",
    });
  } finally {
    for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
});

test("a private pasted link stays out of the site worker even when it redirects to a public page", async t => {
  const source = "https://www.xiaohongshu.com/explore/abc", final = "https://public.example/guide";
  t.mock.method(dnsPromises, "lookup", async (hostname: string) =>
    [{ address: hostname === new URL(source).hostname ? "10.2.0.7" : "1.1.1.1", family: 4 }]);
  t.mock.method(https, "request", (target: URL, _options: unknown, receive: (response: unknown) => void) => {
    const response = target.href === source
      ? Object.assign(Readable.from([]), { statusCode: 302, headers: { location: final } })
      : Object.assign(Readable.from([Buffer.from("<article>Guide</article>")]), { statusCode: 200, headers: { "content-type": "text/html" } });
    return Object.assign(new EventEmitter(), { end() { receive(response); }, destroy() {} });
  });
  syncBuiltinESMExports();
  try {
    const page = await readMaterialSource(source, { pastedLink: source });
    assert.equal(page.provider, "article");
    assert.equal(page.text, "Guide");
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
