import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelPriceChoice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ObservationSettingsView } from "@molis-ai/molis-work-contracts/services/observation";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("75-A: opt in to real retained receipts, narrow the space, fill a price and revoke while a reply is on its way", { timeout: 120_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("River <screening>");
  const settings = () => home.web.post<ObservationSettingsView>("/api/observation/settings", {});
  assert.equal((await settings()).uses.statistics, false);
  await home.web.post("/api/settings/models/relay", {
    display_name: "River relay", base_url: "https://relay.example/v1", api_format: "openai-chat-completions",
    enabled: false, models: [{ model_id: "relay-large", enabled: true }],
  });
  const observation = home.host.observation;
  assert.ok(observation);
  const receipts = (project_id: string | null) => observation.sink("agent").bind({
    kind: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id, entry: "agent",
  });
  receipts(project.project_id).record({
    fact: "agent.usage", outcome: "succeeded", stage: "inference", work: { run_id: "title" },
    conditions: { model: { provider: "openai-compatible", model_id: "relay-large" } },
    detail: { call_id: "1", prompt_id: "test.title", prompt_includes_cache: true,
      input_tokens: 1_000_000, cache_read_tokens: 250_000, output_tokens: 40 },
  });
  receipts(null).record({
    fact: "agent.usage", outcome: "succeeded", work: { run_id: "home" },
    conditions: { model: { provider: "openai-compatible", model_id: "home-only" } },
    detail: { call_id: "2", cost: 2.5, currency: "USD", cost_source: "estimated" },
  });
  observation.layer.flush();

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 900);
  await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/" });
  await page.wait("document.readyState === 'complete' && typeof molisWorkRequest === 'function'");
  await page.evaluate(`(() => {
    const request = globalThis.molisWorkRequest;
    globalThis.counts = [];
    globalThis.prices = 0;
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path === "/api/settings/models?prices=1") prices++;
      if (path === "/api/settings/models/relay/price" && globalThis.failedSave) throw new Error("offline");
      if (path !== "/api/observation/summary") return request(path, options);
      counts.push(options.body);
      const answer = await request(path, options);
      if (globalThis.hold === options.body.group_by) {
        await new Promise(resolve => { globalThis.release = resolve; });
        globalThis.released = true;
      }
      return answer;
    }, request);
  })()`);
  const script = "performance.getEntriesByType('resource').filter(r => r.name.endsWith('/assets/molis-work-settings-usage.js')).length";
  const section = (id: string) => page.click(`[data-directory-panel=settings] [data-settings-section="${id}"]`);
  const rows = "document.querySelector('[data-usage-body] tbody')";
  const off = "document.querySelector('[data-usage-enabled]:enabled:not(:checked)') && document.querySelector('[data-usage-body] .usage-note')";
  await page.click("[data-bar-you]");
  await page.click('#mw-account-menu [data-directory-open="settings"]');
  await page.wait("document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
  assert.equal(await page.evaluate(script), 0);
  await section("usage");
  await page.wait(off);
  assert.deepEqual(await page.evaluate(`[${script}, counts.length, prices, Boolean(${rows})]`), [1, 0, 0, false]);

  await page.click("[data-usage-enabled]");
  await page.wait(`${rows}?.rows.length === 2`);
  assert.equal((await settings()).uses.statistics, true);
  assert.equal(await page.evaluate("counts.every(row => row.use === 'statistics' && row.since && row.until && row.all_projects && row.until === counts[0].until && row.since === counts[0].since)"), true);
  assert.deepEqual(await page.evaluate("counts.map(row => row.group_by).sort()"), ["day", "model", "plugin"]);
  assert.deepEqual(await page.evaluate(`[...${rows}.rows].find(row => row.cells[0].textContent.includes("relay-large")).cells[3].textContent`), "750,000");
  assert.equal(await page.evaluate(`[...${rows}.rows].find(row => row.cells[0].textContent.includes("home-only")).cells[2].textContent === t.text("workbench.settings-usage.not-returned")`), true);
  await page.click("[data-usage-day]:last-child");
  assert.match(await page.evaluate<string>("document.querySelector('.usage-plot output').textContent"), /USD 2\.50/u);

  await page.click("[data-usage-detail=project]");
  await page.wait(`${rows}?.textContent.includes("River <screening>")`);
  await page.click("[data-usage-detail=plugin]");
  await page.wait(`${rows}?.rows[0]?.cells[1].textContent === '2'`);
  assert.equal(await page.evaluate("counts.length"), 4, "reusing a breakdown does not run a second aggregation");
  await page.click("[data-usage-detail=model]");
  await page.wait("document.querySelector('[data-usage-price]')");
  await page.evaluate(`(() => {
    const select = document.querySelector("[data-usage-space]");
    select.value = ${JSON.stringify(project.project_id)};
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.wait(`${rows}?.rows.length === 1 && ${rows}.textContent.includes('relay-large')`);
  assert.equal(await page.evaluate("counts.at(-1).project_id"), project.project_id);
  assert.equal(await page.evaluate("document.querySelector('.usage-plot')"), null);
  assert.equal(await page.evaluate("document.querySelector('.usage-metrics div:last-child dd').textContent"), "25%");
  await page.click("[data-usage-activity=prompt]");
  await page.wait("document.querySelector('.usage-popular li')?.textContent.includes('test.title')");
  await page.click("[data-usage-period=quarter]");
  await page.wait("document.querySelector('[data-usage-price]')");
  assert.equal(await page.evaluate(`(() => {
    const { since, until } = counts.at(-1), from = new Date(since), end = new Date(until);
    end.setHours(0,0,0,0); end.setDate(end.getDate() - 89);
    return from.getTime() === end.getTime();
  })()`), true);

  const input = (name: string) => `[data-usage-form] [data-price-amount=${name}]`;
  const save = "[data-usage-form] button[type=submit]";
  await page.click("[data-usage-price]");
  await page.fill(input("input"), "1.5");
  await page.click(save);
  await page.wait("document.activeElement.matches('[data-price-amount=output]')");
  await page.fill(input("output"), "3");
  await page.fill(input("cache_read"), ".5");
  await page.evaluate("globalThis.failedSave = true");
  await page.click(save);
  await page.wait("document.querySelector('[data-usage-price-error]').textContent && !document.querySelector('[data-price-amount=input]').disabled");
  assert.equal(await page.evaluate(`document.querySelector('${input("input")}').value`), "1.5");
  await page.evaluate("globalThis.failedSave = false");
  await page.click(save);
  await page.wait(`${rows} && !document.querySelector('[data-usage-price]') && !document.querySelector('.usage-editor').open`);
  const [saved] = await home.web.get<ModelPriceChoice[]>("/api/settings/models?prices=1");
  assert.deepEqual(saved?.price, { currency: "CNY", input: 1.5, output: 3, cache_read: 0.5 });
  const [total, saving] = await page.evaluate<string[]>("[...document.querySelectorAll('.usage-metrics dd')].map(node => node.textContent)");
  assert.equal(total!.includes("CNY"), false, "no retrospective charge");
  assert.equal(saving, "CNY 0.25", "savings at today's price");

  await page.evaluate("globalThis.hold = 'skill'");
  await page.click("[data-usage-activity=skill]");
  await page.wait("typeof globalThis.release === 'function'");
  await page.click("[data-usage-enabled]");
  await page.wait(off);
  await page.evaluate("release()");
  await page.wait("globalThis.released");
  assert.equal(await page.evaluate(`${rows}`), null);
  assert.equal((await settings()).uses.statistics, false);
  await section("work-records");
  await page.wait("document.querySelector('[data-wr-use=statistics]:enabled:not(:checked)')");
  await page.click("[data-wr-use=statistics]");
  await page.wait("document.querySelector('[data-wr-use=statistics]:enabled:checked')");
  assert.equal((await settings()).uses.statistics, true);
  await page.evaluate("globalThis.hold = undefined");
  await section("usage");
  await page.wait(`${rows}`);
  await home.web.post("/api/observation/settings/set", { uses: { statistics: false } });
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await page.wait(off);
  assert.equal(await page.evaluate(`${rows}`), null);
});

test("75-A: the model form keeps an edited template price, clears it on request and drops an untouched suggestion on rename", { timeout: 120_000 }, async t => {
  const home = await openTestHome(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 900);
  const open = async (template: string) => {
    await page.command("Page.navigate", { url: home.origin + "/settings/models?new=1&template=" + template });
    await page.wait(`document.readyState === "complete" && document.querySelector("[data-model-template=${template}]")?.getAttribute("aria-pressed") === "true"`);
    await page.evaluate("molisWorkBindModelSettings.prepare()");
  };
  const version = "document.querySelector('[data-model-detail]').dataset.modelUpdated";
  const save = async () => {
    const previous = await page.evaluate<string>(version);
    await page.click("[data-model-save]");
    await page.wait(`${version} && ${version} !== ${JSON.stringify(previous)} && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')`);
    return home.web.get<ModelPriceChoice[]>("/api/settings/models?prices=1");
  };
  await open("minimax");
  assert.equal(await page.evaluate("document.querySelector('[data-price-amount=cache_read]').value"), "0.42");
  await page.fill("[data-price-amount=input]", "2.4");
  await page.fill("[data-price-amount=cache_write]", "0");
  assert.deepEqual((await save())[0]?.price, { currency: "CNY", input: 2.4, output: 8.4, cache_read: 0.42, cache_write: 0 });
  await page.click("[data-model-price] summary");
  assert.equal(await page.evaluate("document.querySelector('[data-price-amount=cache_write]').value"), "0");
  await page.click("[data-price-clear]");
  assert.equal((await save())[0]?.price, undefined);

  await open("deepseek");
  assert.equal(await page.evaluate("document.querySelector('[data-price-amount=input]').value"), "1");
  await page.fill("[data-model-id]", "custom-name");
  assert.equal(await page.evaluate("[...document.querySelectorAll('[data-price-amount]')].every(field => !field.value)"), true);
  const renamed = (await save()).find(row => row.model_id === "custom-name");
  assert.ok(renamed);
  assert.equal(renamed.price, undefined);
});
