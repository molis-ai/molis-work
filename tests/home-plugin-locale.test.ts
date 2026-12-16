import { browserModule } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { BUILTIN_PLUGIN_CATALOG, renderHomePluginPage } from "@molis-ai/molis-work-app-workbench";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { htmlLang, installHostUiText, readText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { pluginDocuments } from "./fixtures/plugin-documents.js";

installHostUiText();
// No shipped plugin runs in the Home since batch 109-1; the Home page renderer stays until the Home runtime retires (109-3), and is drawn
// here with a shipped plugin's entry.
const entry = BUILTIN_PLUGIN_CATALOG.find(item => item.manifest.plugin_uuid === builtinPluginUuid("issues"));
assert.ok(entry, "the production catalog has Issues");

const draw = (tag: string, content: string | null, message: string | null, retry = false, side?: string) =>
  runWithLocale(tag, () => renderHomePluginPage(entry, content, message, randomUUID(), { readText, htmlLang }, retry, side));

test("91B-0a a Home page keeps its place across renders and each side view names its own place", () => {
  const place = (tag: string, view?: string) => {
    const html = draw(tag, "<section></section>", null, false, view);
    const config = /<script type="application\/json" data-home-plugin-config>([^<]+)<\/script>/u.exec(html);
    assert.ok(config);
    return JSON.parse(config[1]!).pack.placeKey;
  };
  assert.equal(place("zh"), `home:${entry.manifest.plugin_uuid}`);
  assert.equal(place("en"), place("zh"));
  assert.equal(place("en", "capture"), `side:${entry.manifest.plugin_uuid}/capture`);
  assert.notEqual(place("en", "other"), place("en", "capture"));
});

test("W2-18-HOME-LOCALE-01: the Home document uses its request locale before mounting its client", () => {
  const content = `<section data-work-surface="${builtinPluginUuid("issues")}">我的原文不能翻译</section>`;
  const english = draw("en", content, null, false, "side");
  assert.match(english, /<html lang="en"/);
  assert.match(english, /id="home-model-title">Models<\/h2>/);
  assert.match(english, /data-home-model-close autofocus>Close<\/button>/);
  // The plugin's own stylesheet goes ahead of its content.
  const ownContent = (html: string) => pluginDocuments(html).map(document => document.replace(/^(?:<link rel="stylesheet" href="\/assets\/molis-work-plugins\/[a-z0-9-]+\.css">)*/u, ""));
  assert.deepEqual(ownContent(english), [content], "owner content is passed through; this renderer only translates its own chrome");
  const config = /<script type="application\/json" data-home-plugin-config>([^<]+)<\/script>/u.exec(english);
  assert.ok(config);
  const origin = "http://127.0.0.1:4173", requests: string[] = [];
  const parent = { postMessage(data: { type: string }, destination: string) {
    assert.equal(destination, origin);
    requests.push(data.type);
  } };
  let message!: (event: { source: object; origin: string; data: unknown }) => void;
  let page!: () => unknown;
  const root = {};
  const { mountHomePlugin } = browserModule("shell/home-plugin", {
    window: { parent }, top: parent, parent, location: { origin }, t: { text: readText },
    document: { querySelector(selector: string) {
      if (selector === "script[data-home-plugin-config]") return { textContent: config[1] };
      return selector === "[data-deferred-surface]" ? root : null;
    } },
    addEventListener(name: string, listener: typeof message) { if (name === "message") message = listener; },
    molisPluginFrames: { mount(node: object, host: { page(): unknown; side: boolean }, pack: { placeKey: string }) {
      assert.equal(node, root);
      assert.equal(host.side, true);
      assert.equal(pack.placeKey, `side:${entry.manifest.plugin_uuid}/side`);
      page = host.page;
      return Promise.resolve();
    } },
  });
  mountHomePlugin(() => ({}));
  assert.deepEqual(requests, ["molis:side-place?"]);
  assert.equal(page(), null);
  const data = { type: "molis:side-place", place: "active-tab" };
  message({ source: {}, origin, data });
  message({ source: parent, origin: "https://other.invalid", data });
  assert.equal(page(), null);
  message({ source: parent, origin, data });
  assert.equal(page(), "active-tab");
  assert.equal(english.split(UI_REQUEST_CLIENT_SCRIPT).length - 1, 1);
  assert.ok(english.indexOf("data-ui-language-resource") < english.indexOf(UI_REQUEST_CLIENT_SCRIPT));
  assert.ok(english.indexOf(UI_REQUEST_CLIENT_SCRIPT) < english.indexOf('<script src="/assets/molis-work-plugin-frame.js"'));

  const chinese = draw("zh", content, null, false, "side");
  assert.match(chinese, /<html lang="zh-CN"/);
  assert.match(chinese, /id="home-model-title">模型设置<\/h2>/);
  assert.deepEqual(ownContent(chinese), [content]);
});

test("W2-18-HOME-LOCALE-01: unavailable Home chrome and recovery controls follow the request language", () => {
  const english = draw("en", null, null);
  assert.match(english, /data-home-lifecycle="enable">Enable plugin<\/button>/);
  assert.match(english, /<p>The plugin is disabled<\/p>/);
  assert.match(english, /data-home-model-back hidden>Back to model settings<\/button>/);
  assert.match(english, /data-home-model-retry hidden>Retry<\/button>/);
  const retry = draw("en", null, "原始启动错误 <private> " + "错误".repeat(1200) + "完整结尾", true, "side");
  assert.match(retry, /data-home-lifecycle="retry">Retry startup<\/button>/);
  assert.match(retry, /<p translate="no">原始启动错误 &lt;private&gt; (?:错误){1200}完整结尾<\/p>/u);
});
