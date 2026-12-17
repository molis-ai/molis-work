import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// W2-18 decisions 7 and 14: the interface says where the product goes online in the places where that happens, and the
// docs page that lists every outbound class is linked from Settings.

const CONTROL = "network-notices-token-012345678901";

test("Settings links the docs page that lists every outbound class, in the interface language", { timeout: 30_000 }, async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "network-notices-"));
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: CONTROL });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(homeDirectory, { recursive: true, force: true }); });
  const link = (html: string) => /<a href="([^"]+)"[^>]*>([^<]*)<\/a>/u.exec(/data-network-doc[^>]*>([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? "");
  const zhPage = await (await fetch(`${origin}/settings/connectors`)).text();
  // The link sits in the page heading, before the catalog, and the page has no footnote at its foot (the settings convention).
  const heading = /<header class="settings-heading">([\s\S]*?)<\/header>/u.exec(zhPage)?.[1] ?? "";
  assert.match(heading, /<h1 id="settings-title">外部连接<\/h1>/u);
  assert.match(heading, /data-network-doc/u, "the link is in the heading block, where it is seen");
  assert.ok(zhPage.indexOf("data-network-doc") < zhPage.indexOf("data-connectors-list"), "and above the list of connections and the catalog");
  assert.doesNotMatch(zhPage, /class="settings-footnote"/u);
  const zh = link(zhPage);
  assert.equal(zh?.[1], "https://github.com/molis-ai/molis-work/blob/main/docs/platform/NETWORK.md");
  assert.equal(zh?.[2], "Molis Work 会联网去哪里");
  const enPage = await (await fetch(`${origin}/settings/connectors`, { headers: { "accept-language": "en-US" } })).text();
  assert.match(enPage, /<h1 id="settings-title">External connections<\/h1>/u);
  const en = link(enPage);
  assert.equal(en?.[1], "https://github.com/molis-ai/molis-work/blob/main/docs/platform/NETWORK.en.md");
  assert.equal(en?.[2], "Where Molis Work connects to");
  const jaPage = await (await fetch(`${origin}/settings/connectors`, { headers: { "accept-language": "ja-JP" } })).text();
  assert.match(jaPage, /<h1 id="settings-title">外部接続<\/h1>/u);
  const ja = link(jaPage);
  assert.equal(ja?.[1], "https://github.com/molis-ai/molis-work/blob/main/docs/platform/NETWORK.en.md");
  assert.match(ja?.[2] ?? "", /[\p{Script=Hiragana}\p{Script=Katakana}]/u);
});
