import "./fixtures/host-provisions.js";
import { openSideTool } from "./fixtures/workbench-bar.js";
import assert from "node:assert/strict";
import test from "node:test";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { browserTransport } from "./fixtures/surface-transport.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

test("the address bar waits for the person's choice, remembers it and follows changes in Settings", async t => {
  const ui = await openGoalBrowser(t, true);
  if (!ui) return;
  // The workbench and its socket are real. Record the outgoing CDP navigations without contacting public engines.
  const peer = await browserTransport(t);
  const running = await peer.host.browser();
  t.mock.method(BrowserHost.prototype, "browser", async () => running);
  const destinations: URL[] = [];
  peer.respondWith(frame => {
    if (frame.method === "Page.navigate") destinations.push(new URL(String(frame.params.url)));
    return undefined;
  });
  const project = `/projects/${ui.projectId}/`;
  const visit = (path: string) => ui.navigate(() => ui.command("Page.navigate", { url: ui.origin + path }, ui.sessionId));
  const submit = async (query: string) => {
    await ui.evaluate(`(() => { const address = document.querySelector('[data-browser-address]'); address.focus();
      address.value = ${JSON.stringify(query)}; address.dispatchEvent(new Event('input', {bubbles:true})); address.form.requestSubmit(); })()`);
  };
  const openBrowser = async () => {
    const visible = "document.querySelector('[data-browser-address]')?.getClientRects().length";
    await ui.waitFor("document.readyState === 'complete' && document.querySelector('.side-tools-menu')");
    await openSideTool(ui, "browser");
    await ui.waitFor(visible);
  };
  await visit("/locale?lang=ja&next=" + encodeURIComponent(project));
  await openBrowser();
  const query = "東京  & = # $' 💡";
  await submit(query);
  await ui.waitFor("document.querySelector('[data-search-picker]')?.hidden === false");
  assert.deepEqual<URL[]>(destinations, []);
  await ui.click('[data-browser-action="cancel-search"]');
  assert.deepEqual<URL[]>(destinations, []);
  await submit(query);
  await ui.waitFor("document.querySelector('[data-search-picker]')?.hidden === false");
  await ui.click('[data-browser-action="choose-engine"][data-scope="duckduckgo"]');
  const received = async (term: string, hostname: string) => {
    await ui.waitFor(`URL.canParse(document.querySelector('[data-browser-address]').dataset.url) && new URL(document.querySelector('[data-browser-address]').dataset.url).searchParams.get("q") === ${JSON.stringify(term)}`);
    assert.equal(destinations.at(-1)?.hostname, hostname);
    assert.equal(destinations.at(-1)?.searchParams.get("q"), term);
    assert.equal(await ui.evaluate("document.querySelector('[data-search-picker]').hidden"), true);
  };
  await received(query, "duckduckgo.com");
  const secondQuery = "次のページ";
  await submit(secondQuery);
  await received(secondQuery, "duckduckgo.com");
  await visit("/settings/connections");
  await ui.waitFor("document.querySelector('[data-browser-search-engine]')?.value === 'duckduckgo'");
  await ui.evaluate(`(() => { const select = document.querySelector('[data-browser-search-engine]');
    select.value = 'google'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await ui.waitFor("!document.querySelector('[data-browser-search-engine]').disabled");
  // A fresh host over the same isolated Home reads the saved choice.
  assert.equal(new BrowserHost({ homeDirectory: ui.homeDirectory }).search.selected()?.id, "google");
  await visit(project);
  await openBrowser();
  await submit("変更後");
  await received("変更後", "www.google.com");
  assert.deepEqual(destinations.map(url => url.hostname), ["duckduckgo.com", "duckduckgo.com", "www.google.com"]);
});
