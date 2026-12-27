import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { IntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import type { SiteReadPorts } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { servicePlugin, startFixture } from "./fixtures/integration-plugins.js";

installHostUiText();

async function installedSiteReaders(t: TestContext) {
  const registry = new IntegrationRegistry(), definition = servicePlugin("rss");
  const runtime = await startFixture(registry, definition);
  t.after(() => { registry.detach(definition.manifest.plugin_uuid); });
  return runtime.contribution(definition.manifest.plugin_uuid)!.site_readers!;
}

test("gallery downloads count even when text extraction fails", async t => {
  const reader = (await installedSiteReaders(t)).xiaohongshu!;
  const note = "https://www.xiaohongshu.com/explore/example", budgets: number[] = [];
  const data = Buffer.from("__INITIAL_STATE__=" + JSON.stringify({ noteId: "example", desc: "Original",
    imageList: [{ url: "https://img.example/1" }, { url: "https://img.example/2" }] }));
  const result = await reader.read(note, { status: 200, type: "text/html", data, final_url: note }, {
    locale: "en", signal: new AbortController().signal,
    text: key => key,
    async fetch(url, options) {
      budgets.push(options!.maxBytes!);
      return { status: 200, type: "image/png", data: Buffer.alloc(120), final_url: url };
    },
    async extract() { throw new Error("no image text"); },
  });
  assert.equal(result?.text, "Original");
  assert.deepEqual(budgets, [25 * 1024 * 1024, 25 * 1024 * 1024 - 120]);
});

test("Bilibili stops before asking for subtitles when the requested video and page disagree", async t => {
  const reader = (await installedSiteReaders(t)).bilibili!;
  const selected = "https://www.bilibili.com/video/BVselected", other = "https://www.bilibili.com/video/BVother";
  for (const [source, final_url, bvid] of [[selected, selected, "BVother"], [selected, other, "BVother"], ["https://b23.tv/abc", selected, "BVother"]] as const) {
    const data = Buffer.from("__INITIAL_STATE__=" + JSON.stringify({ videoData: { bvid, cid: 123 } }));
    await assert.rejects(reader.read(source, { status: 200, type: "text/html", data, final_url }, {
      locale: "en", signal: new AbortController().signal, text: key => key,
      async fetch() { assert.fail("a different video's player must not be queried"); },
      async extract() { assert.fail("no images"); },
    }), { code: "material.source.redirect_mismatch", text_key: "rss.material.error.video-mismatch" });
  }
});

test("cancelling a subtitle download wins over a late response", async t => {
  const reader = (await installedSiteReaders(t)).bilibili!;
  const video = "https://www.bilibili.com/video/BVexample";
  const data = Buffer.from('__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123}}');
  const stop = new AbortController();
  const reason = new Error("stopped");
  await assert.rejects(reader.read(video, { status: 200, type: "text/html", data, final_url: video }, {
    locale: "ja", signal: stop.signal, text: key => key,
    async fetch(url) {
      if (url === "https://cdn.example/sub") stop.abort(reason);
      const result = stop.signal.aborted ? { body: Array.from({ length: 31 }, () => ({ content: "字幕を表示しています。" })) }
        : { data: { subtitle: { subtitles: [{ subtitle_url: "https://cdn.example/sub" }] } } };
      return { status: 200, type: "application/json", data: Buffer.from(JSON.stringify(result)), final_url: url };
    },
    async extract() { assert.fail("no images"); },
  }), error => error === reason);
});

test("long public posts and subtitles report partial coverage and keep whole characters", async t => {
  const readers = await installedSiteReaders(t);
  const video = "https://www.bilibili.com/video/BVexample", note = "https://www.xiaohongshu.com/explore/example";
  const start = "a".repeat(199_999), long = start + "📄";
  const ports: SiteReadPorts = {
    locale: "en", signal: new AbortController().signal, text: key => key,
    async fetch(url) {
      const result = url.startsWith("https://api.bilibili.com/") ? { data: { subtitle: { subtitles: [{ subtitle_url: "https://cdn.example/sub" }] } } }
        : { body: Array.from({ length: 33 }, (_, i) => ({ from: i, to: i + 1, content: i ? "next sentence" : long })) };
      return { status: 200, type: "application/json", data: Buffer.from(JSON.stringify(result)), final_url: url };
    },
    async extract() { assert.fail("no images"); },
  };
  for (const [reader, url, state] of [
    [readers.bilibili!, video, { videoData: { bvid: "BVexample", cid: 123 } }],
    [readers.xiaohongshu!, note, { noteId: "example", desc: long }],
  ] as const) {
    const response = { status: 200, type: "text/html", data: Buffer.from("__INITIAL_STATE__=" + JSON.stringify(state)), final_url: url };
    const result = await reader.read(url, response, ports);
    assert.ok(result && result.text.includes(start));
    assert.ok(result.text.isWellFormed());
    assert.equal(result.coverage.status, "partial");
    assert.ok(result.coverage.issues.length > 0);
  }
});
