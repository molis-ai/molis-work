import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

/**
 * The model settings page's first key as plan A says it (specs/assistant-service-connections §13.1, batch 13 ④b), against a stand-in
 * provider on 127.0.0.1: a refused key is said under the key field and nothing is saved; a 429 says it is the service's (too many
 * requests or out of credit) and when it checks again; the right key saves and the provider reads as its four rows. The page is
 * shot at the three widths, in both languages and both schemes, for review.
 */

const good = "stand-in-good-key-0123456789", wrong = "stand-in-wrong-key-0123456789", throttled = "stand-in-throttled-key-0123456789";

test("ASC-62 the first key: refused under its field, rate limited with when it checks again, then four plain rows; a saved key refused says which key", { timeout: 120_000 }, async (t) => {
  const standIn = await startModelStandIn(good, "MOLIS_OK", { throttledKey: throttled });
  t.after(() => standIn.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin } = browser;
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const shots = reviewEvidenceUrl("model-settings-plan-a/");
    await mkdir(shots, { recursive: true });
    await writeFile(new URL(`${name}.png`, shots),
      Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId)).data, "base64"));
  };
  const size = (width: number) => command("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 }, sessionId);
  const scheme = (value: "light" | "dark") => command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const setValue = (selector: string, value: string) => evaluate(`(() => { const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const open = async (query: string, lang = "zh") => {
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${lang}&next=${encodeURIComponent(`/settings/models${query}`)}` }, sessionId));
    await waitFor("document.querySelector('[data-model-settings]')", 10_000);
  };
  const providers = async () => ((await (await fetch(`${origin}/api/settings/models`)).json()) as { providers: unknown[] }).providers;
  await size(1440); await scheme("light");

  await open("?new=1&template=deepseek");
  assert.equal(await evaluate("document.querySelector('.model-advanced').open"), false, "高级 starts folded");
  assert.match(await evaluate<string>("document.querySelector('[data-model-key-field]').textContent"), /platform\.deepseek\.com/, "the key field says where to get one");
  assert.equal(await evaluate("document.querySelector('[data-connection-progress]').checkVisibility()"), false,
    "direct save does not promise a connection check");
  assert.equal(await evaluate("document.querySelector('[data-model-options-toggle]').getAttribute('aria-expanded')"), "false");
  assert.equal(await evaluate("document.querySelector('[data-model-window]').checkVisibility()"), false);
  assert.equal(await evaluate(`Math.abs(document.querySelector('[data-model-api-key]').getBoundingClientRect().left -
    document.querySelector('[data-model-id]').getBoundingClientRect().left) <= 1`), true, "the two main fields align");
  await shot("1-draft-1440-light-zh");
  await setValue("[data-model-base-url]", standIn.baseUrl);

  // A refused key: said under the field, the steps stop at the key, nothing is saved, and the key stays typed.
  await setValue("[data-model-api-key]", wrong);
  await click("[data-model-save-check]");
  await waitFor("document.querySelector('[data-model-key-error]')", 20_000);
  assert.deepEqual(await evaluate(`(() => { const key = document.querySelector('[data-model-api-key]'), error = document.querySelector('[data-model-key-error]');
    return { invalid: key.getAttribute('aria-invalid'), under: key.closest('[data-model-key-field]').contains(error), role: error.getAttribute('role'),
      said: /拒绝了此密钥/.test(error.textContent) && /还未保存/.test(error.textContent), kept: key.value === ${JSON.stringify(wrong)},
      step: document.querySelector('[data-connection-progress]').dataset.state, focus: document.activeElement === key }; })()`),
  { invalid: "true", under: true, role: "alert", said: true, kept: true, step: "failed", focus: true });
  assert.deepEqual(await providers(), []);
  assert.equal(await evaluate("document.querySelector('[data-connection-progress]').checkVisibility()"), true);
  await shot("2-key-refused-1440-light-zh");

  // Changing the key clears what was said about the old one.
  await setValue("[data-model-api-key]", throttled);
  assert.equal(await evaluate("document.querySelector('[data-model-key-error]')"), null);
  // A 429: the service's side, both causes, and when it checks again by itself; still nothing saved.
  await click("[data-model-save-check]");
  await waitFor("!document.querySelector('[data-model-limited]').hidden", 30_000);
  const limited = await evaluate<{ title: string; body: string; step: string }>(`({ title: document.querySelector('[data-model-limited] strong').textContent,
    body: document.querySelector('[data-model-limited] p').textContent, step: document.querySelector('[data-connection-progress]').dataset.state })`);
  assert.match(limited.title, /请求过多或额度已用完/);
  assert.match(limited.body, /服务暂时限流。保持此页面打开且不改配置，约 1 分钟后（[^）]+）会自动重查/);
  assert.equal(limited.step, "hold");
  assert.equal(/还未保存/.test(limited.body), false, "what was kept is said once, on the status line");
  assert.deepEqual(await providers(), []);
  await scheme("dark"); await shot("3-rate-limited-1440-dark-zh"); await scheme("light");

  // The template fills in the window the provider documents; the person changes it and sets when a conversation is compacted. What is
  // not a number of tokens is said and nothing is sent.
  const field = (name: string) => `[data-model-rows] [data-model-${name}]`;
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field("window"))}).value`), "1M");
  await click("[data-model-options-toggle]");
  await waitFor("document.querySelector('[data-model-window]').checkVisibility()");
  await shot("draft-model-options");
  await setValue(field("window"), "many");
  await click("[data-model-options-toggle]");
  assert.equal(await evaluate("document.querySelector('[data-model-window]').checkVisibility()"), false);
  await setValue("[data-model-api-key]", good);
  await click("[data-model-save-check]");
  await waitFor("/上下文上限请填 token 数/.test(document.querySelector('[data-model-status]').textContent)");
  assert.equal(await evaluate("document.querySelector('[data-model-window]').checkVisibility()"), true, "validation opens the folded parameters");
  assert.equal(await evaluate(`document.activeElement === document.querySelector(${JSON.stringify(field("window"))})`), true);
  assert.deepEqual(await providers(), []);
  await setValue(field("window"), "256k"); await setValue(field("compact"), "96");
  await click("[data-model-save-check]");
  await waitFor("/压缩阈值请填 1 到 95/.test(document.querySelector('[data-model-status]').textContent)");
  await setValue(field("compact"), "80");

  // The right key: saved after the check; the provider then reads as its four rows, checked just now.
  await click("[data-model-save-check]");
  await waitFor("/连接检查通过/.test(document.querySelector('[data-model-status]')?.textContent || '')", 20_000);
  const id = ((await providers())[0] as { provider_id: string }).provider_id;
  const [model] = ((await providers())[0] as { models: { context_tokens?: number; compact_at_percent?: number }[] }).models;
  assert.deepEqual([model!.context_tokens, model!.compact_at_percent], [256_000, 80]);
  assert.equal(await evaluate("document.querySelector('[data-model-provider]').dataset.modelProvider"), id);
  assert.match(await evaluate<string>("document.querySelector('[data-model-provider]').textContent"), /连接正常/);
  await click("[data-model-provider]");
  await waitFor("document.querySelector('.model-facts')");
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(field("window"))}).value`), "256K", "shown back as it was typed");
  for (const [width, lang, mode] of [[1440, "zh", "light"], [1024, "en", "light"], [390, "zh", "dark"], [390, "en", "light"]] as const) {
    await size(width); await scheme(mode);
    await open(`?provider=${encodeURIComponent(id)}`, lang);
    await waitFor("document.querySelector('.model-facts')");
    const page = await evaluate<{ rows: number; reach: string; overflow: boolean; cut: string[]; leaked: boolean }>(`({ rows: document.querySelectorAll('.model-facts .mw-setting-row').length,
      reach: document.querySelectorAll('.model-facts .mw-setting-row')[1].textContent, overflow: document.documentElement.scrollWidth > innerWidth,
      cut: [...document.querySelectorAll('.model-facts .mw-setting-row__control > *, .model-facts .mw-status > span')]
        .filter(node => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
        .map(node => node.textContent),
      leaked: document.documentElement.outerHTML.includes(${JSON.stringify(good)}) })`);
    assert.equal(page.rows, 4);
    assert.match(page.reach, lang === "zh" ? /连接正常 · \d{1,2}月\d{1,2}日 \d\d:\d\d 检查/ : /Reachable · checked [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d\d(?: [AP]M)?/);
    assert.equal(page.overflow, false, `no horizontal scrolling at ${width}`);
    assert.deepEqual(page.cut, [], `every fact is read whole at ${width} (${lang}): a narrow card stacks its rows instead of cutting the value`);
    assert.equal(page.leaked, false, "the key is nowhere in the page");
    assert.equal(await evaluate("document.querySelector('[data-model-window]').checkVisibility()"), false);
    await shot(`4-saved-${width}-${mode}-${lang}`);
    await click("[data-model-options-toggle]");
    await waitFor("document.querySelector('[data-model-window]').checkVisibility()");
    const overflow = () => evaluate(`[document.documentElement, ...document.querySelectorAll('.model-options, .model-row, [data-model-price]')]
      .filter(n => n.scrollWidth > (n === document.documentElement ? innerWidth : n.clientWidth + 1))
      .map(n => [n.className, n.scrollWidth, n.clientWidth])`);
    assert.deepEqual(await overflow(), [], `expanded parameters fit at ${width} (${lang})`);
    await click("[data-model-price] summary");
    await waitFor("document.querySelector('[data-price-amount=input]').checkVisibility()");
    assert.deepEqual(await overflow(), [], `expanded prices fit at ${width} (${lang})`);
    // The first line stays aligned above the six parameters and their separate price editor.
    const row = await evaluate<{ first: number[]; tops: number[]; firstBottom: number; flags: number; flagsTop: number; flagsBottom: number; priceTop: number }>(`(() => {
      const row = document.querySelector('[data-model-row]'), box = (node) => node.getBoundingClientRect();
      const first = [row.querySelector('[data-model-id]'), row.querySelector('[data-model-test]'), row.querySelector('[data-model-remove]'), row.querySelector('[data-model-enabled]').closest('.mw-switch'), row.querySelector('[data-model-options-toggle]')].map(box);
      const flags = [...row.querySelectorAll('.model-parameters > .model-row-flag')].map(box);
      return { flags: flags.length, first: first.map((b) => Math.round(b.top + b.height / 2)), tops: first.slice(0, 3).map((b) => Math.round(b.top)),
        firstBottom: Math.max(...first.map((b) => b.bottom)), flagsTop: Math.min(...flags.map((b) => b.top)),
        flagsBottom: Math.max(...flags.map((b) => b.bottom)), priceTop: box(row.querySelector('[data-model-price] summary')).top };
    })()`);
    assert.ok(Math.max(...row.first) - Math.min(...row.first) <= 2, `the model row's first line stays one line at ${width} (${lang}): ${row.first}`);
    assert.ok(Math.max(...row.tops) - Math.min(...row.tops) <= 2, `ID, test and delete share their top edge at ${width} (${lang}): ${row.tops}`);
    assert.equal(row.flags, 6, "the model controls remain together above the price editor");
    assert.ok(row.flagsTop >= row.firstBottom - 1, `the secondary settings sit under the first line at ${width} (${lang})`);
    assert.ok(row.priceTop >= row.flagsBottom - 1, `the price editor sits below the model controls at ${width} (${lang})`);
    await evaluate("document.querySelector('.model-list').scrollIntoView({ block: 'start' })");
    await shot(`4-saved-models-${width}-${mode}-${lang}`);
  }
  await size(1440); await scheme("light"); await open(`?provider=${encodeURIComponent(id)}`);
  await click(".model-advanced > summary");
  await evaluate("document.querySelector('.model-advanced').scrollIntoView({ block: 'start' })");
  await shot("5-advanced-open-1440-light-zh");
  assert.match(await evaluate<string>("document.querySelector('.model-diagnostics').textContent"), /connected/, "the raw check is in 高级");

  // Replacing the saved key with a wrong one: said under the new key, the previous key is unchanged.
  const saved = JSON.stringify(await providers());
  const said = () => evaluate<{ field: string; status: string; reach: string }>(`({ field: document.querySelector('[data-model-key-error]')?.textContent || '',
    status: document.querySelector('[data-model-status]').textContent, reach: document.querySelectorAll('.model-facts .mw-setting-row')[1].textContent })`);
  await open(`?provider=${encodeURIComponent(id)}`);
  await evaluate(`(() => { const select = document.querySelector('[data-model-connection]'); select.value = '';
    for (const type of ['input', 'change']) select.dispatchEvent(new Event(type, { bubbles: true })); })()`);
  await setValue("[data-model-api-key]", wrong);
  await click("[data-model-save-check]");
  await waitFor("document.querySelector('[data-model-key-error]')", 20_000);
  const replacing = await said();
  assert.match(replacing.field, /拒绝了新密钥。旧密钥未更改/);
  assert.equal(await evaluate("document.querySelector('[data-model-key-field]').contains(document.querySelector('[data-model-key-error]'))"), true, "said under the new key");
  assert.match(replacing.status, /未保存，原配置不变/);
  assert.match(replacing.reach, /连接正常/, "the four rows still say the key in use is reachable");
  assert.equal(JSON.stringify(await providers()), saved, "nothing saved");

  // The key in use is refused (revoked at the provider) while only the model list changed: that key is the one refused, so the
  // page does not say "the old key keeps working".
  standIn.revoke();
  // The unsaved new key is thrown away in place, as a person would (leaving the page with it would ask first).
  await click("[data-model-discard]");
  await waitFor("!document.querySelector('[data-model-key-error]') && document.querySelector('[data-model-key-field]').hidden");
  await click("[data-model-add]");
  await click("[data-model-row]:last-child [data-model-options-toggle]");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-model-row]')].map(row =>
    [row.querySelector('[data-model-window]').checkVisibility(), row.querySelector('[data-model-options-toggle]').getAttribute('aria-expanded')])`),
  [[false, "false"], [true, "true"]], "each model has its own parameters");
  await evaluate(`(() => { const field = [...document.querySelectorAll('[data-model-rows] [data-model-id]')].at(-1);
    field.value = 'deepseek-other'; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click("[data-model-save-check]");
  await waitFor("document.querySelector('[data-model-key-error]')", 20_000);
  const current = await said();
  assert.match(current.field, /拒绝了当前使用的密钥/);
  assert.equal(/旧密钥照常在用|原来的照常在用|旧密钥未更改|原配置不变/.test(current.field + current.status), false, "no old key is said to keep working: it is the one refused");
  assert.equal(current.status.trim(), "没有保存。");
  assert.equal(JSON.stringify(await providers()), saved, "nothing saved");
  await shot("7-current-key-refused-1440-light-zh");
  await click("[data-model-discard]");
  await waitFor("!document.querySelector('[data-model-key-error]')");
  await open(`?new=1&template=deepseek`, "en"); await size(390); await shot("6-draft-390-light-en");
});

test("备用模型只在确认后保存接收地址，设置重读后能看到原选择并关闭", { timeout: 90_000 }, async t => {
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { web, navigate, command, sessionId, origin, evaluate, waitFor, click } = browser;
  await web.post("/api/settings/models/stand-in", {
    display_name: "Stand-in", base_url: service.baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off",
    models: [{ model_id: "primary", enabled: true }, { model_id: "backup", enabled: true }, { model_id: "other", enabled: true }], api_key: good, check_connection: true,
  });
  const saved = async () => {
    const reply = await web.get<{ values: { key: string; value: unknown }[] }>("/api/settings/model-preferences");
    return reply.values.find(item => item.key === "model.fallback_selection")?.value;
  };
  await navigate(() => command("Page.navigate", { url: origin + "/settings/models" }, sessionId));
  const select = "document.querySelector('[data-model-fallback-choice]')";
  const enabled = select + "?.disabled === false";
  await waitFor(enabled);
  const refresh = async () => {
    await evaluate(`window.previousChoice = ${select}`);
    await click("[data-model-refresh]");
    await waitFor("!previousChoice.isConnected && " + enabled);
  };
  await evaluate(`(() => {
    const request = window.fetch;
    window.fallbackWrites = 0;
    window.fetch = (url, init) => {
      if (init?.method === 'POST' && new URL(url, location.href).pathname === '/api/settings/model-preferences'
        && JSON.parse(init.body).key === 'model.fallback_selection') fallbackWrites++;
      return request(url, init);
    };
  })()`);
  await refresh();
  await refresh();
  const choose = (index: number) => evaluate(`(() => {
    const pick = ${select};
    pick.selectedIndex = ${index};
    for (const type of ['input', 'change']) pick.dispatchEvent(new Event(type, { bubbles: true }));
  })()`);
  await choose(1);
  await waitFor("document.querySelector('[data-model-fallback-confirm]').open");
  const receiver = new URL(service.baseUrl).origin;
  assert.equal(await evaluate("document.querySelector('[data-model-fallback-receiver]').textContent"), "Stand-in · " + receiver);
  assert.deepEqual(await saved(), {});
  await click('[data-model-fallback-confirm] [value="cancel"]');
  await waitFor(select + ".selectedIndex === 0");
  assert.deepEqual(await saved(), {});
  assert.equal(await evaluate("fallbackWrites"), 0);
  await choose(1);
  await waitFor("document.querySelector('[data-model-fallback-confirm]').open");
  await evaluate(select + ".selectedIndex = 2");
  assert.equal(await evaluate(select + ".selectedIndex"), 2);
  await click('[data-model-fallback-confirm] [value="confirm"]');
  await waitFor(select + ".selectedIndex === 0");
  assert.equal(await evaluate("fallbackWrites"), 0, "a different backup was never confirmed");
  assert.deepEqual(await saved(), {});
  await choose(1);
  await click('[data-model-fallback-confirm] [value="confirm"]');
  await waitFor("!document.querySelector('[data-model-fallback-confirm]').open && " + enabled);
  await waitFor(`(async () => (await (await fetch('/api/settings/model-preferences')).json()).values
    .some(item => item.key === 'model.fallback_selection' && item.value.model_id === 'backup'))()`);
  assert.deepEqual(await saved(), { provider_id: "stand-in", model_id: "backup", confirmed_origin: receiver });
  assert.equal(await evaluate("fallbackWrites"), 1, "one confirmation issues one write after repeated partial refreshes");
  await refresh();
  assert.equal(await evaluate(select + ".selectedIndex"), 1);
  assert.equal(await evaluate(`(async () => { const before = ${select}; await molisWorkRereadSettings(before); return !before.isConnected; })()`), true);
  await waitFor(enabled + " && " + select + ".selectedIndex === 1");
  await choose(0);
  await waitFor(enabled);
  assert.deepEqual(await saved(), {});
});

test("听写设置只保存确认时显示的服务，原服务不可用时明确标示", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { web, navigate, command, sessionId, origin, evaluate, waitFor, click } = browser;
  const studio = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => studio.close());
  const provide = (enabled: boolean) => web.post("/api/settings/models/studio", {
    display_name: "Studio", base_url: studio.baseUrl, api_format: "openai-transcriptions", auth_mode: "none", enabled,
    models: [{ model_id: "one", enabled: true }, { model_id: "two", enabled: true }],
  });
  const settings = () => web.get<{ chosen: { model_id: string; origin: string } | null; service_unavailable: boolean }>("/api/voice/settings");
  await provide(true);
  const select = "document.querySelector('[data-model-voice-choice]')";
  const dialog = "document.querySelector('[data-model-voice-confirm]')";
  const open = async () => {
    await navigate(() => command("Page.navigate", { url: origin + "/settings/models" }, sessionId));
    await waitFor(select + "?.disabled === false");
  };
  const ask = async () => {
    await evaluate(`(() => {
      const pick = ${select};
      pick.value = "0";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await waitFor(dialog + ".open");
  };
  await open();
  assert.equal(await evaluate(select + ".options.length"), 3);
  await ask();
  await click('[data-model-voice-confirm] [value="cancel"]');
  await waitFor(select + ".value === ''");
  assert.equal((await settings()).chosen, null);
  await ask();
  await evaluate(select + ".value = '1'");
  await click('[data-model-voice-confirm] [value="confirm"]');
  await waitFor(select + ".value === ''");
  assert.equal((await settings()).chosen, null, "the second model was never confirmed");
  await ask();
  const receiver = new URL(studio.baseUrl).origin;
  const summary = await evaluate<string>("document.querySelector('[data-model-voice-what]').textContent");
  assert.ok(summary.includes(receiver) && summary.includes("Studio · one"));
  await click('[data-model-voice-confirm] [value="confirm"]');
  await waitFor(`(async () => (await (await fetch('/api/voice/settings')).json()).chosen?.model_id === 'one')()`);
  assert.equal((await settings()).chosen?.origin, receiver);
  await provide(false);
  await open();
  const gone = await settings();
  assert.equal(gone.chosen, null);
  assert.equal(gone.service_unavailable, true);
  assert.equal(await evaluate(select + ".value"), "lost");
  assert.equal(await evaluate("document.querySelector('[data-model-voice-note]').checkVisibility()"), true);
  assert.equal(await evaluate(select + ".selectedOptions[0].disabled"), true);
  assert.equal(await evaluate(select + ".options[0].text === " + select + ".options[1].text"), false, "unavailable is distinct from never selected");
  await evaluate(`(() => { const pick = ${select}; pick.value = ""; pick.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await waitFor("document.querySelector('[data-model-voice]').hidden");
  assert.equal((await settings()).service_unavailable, false);
});

test("Home 插件页打开模型设置，经过账号连接和关闭再打开都保留输入", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { navigate, command, sessionId, origin, evaluate, waitFor, click } = browser;
  await navigate(() => command("Page.navigate", { url: origin + "/plugins/" + SHELF_PLUGIN_ID }, sessionId));
  await waitFor("document.querySelector('[data-home-model-settings]')");
  const open = (href: string) => evaluate(`document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', {
    detail: { href: ${JSON.stringify(href)} }, cancelable: true
  }))`);
  const models = "/settings/models?new=1&template=deepseek";
  const field = "document.querySelector('[data-home-model-content] [data-model-api-key]')";
  assert.equal(await open(models), false);
  await waitFor(field + "?.checkVisibility()");
  await evaluate(`(() => { const input = ${field}; input.value = 'draft-input'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await open("/settings/connections?connector=model-api"), false);
  await waitFor("document.querySelector('[data-home-model-content] [data-connector-auth=model-api]')?.checkVisibility()");
  await click("[data-home-model-back]");
  const restored = field + "?.value === 'draft-input' && document.querySelector('[data-home-model-status]').hidden";
  await waitFor(restored);
  await click("[data-home-model-close]");
  await waitFor("!document.querySelector('[data-home-model-settings]').open");
  assert.equal(await open(models), false);
  await waitFor(restored);
  assert.equal(await evaluate(field + ".checkVisibility()"), true);
});

test("3C #3 UI submits expected_connection_updated_at on save, refuses key rotated in another tab, and clears/refreshes across new key and reload", { timeout: 120_000 }, async t => {
  const rotatedKey = "stand-in-rotated-key-9876543210";
  const oldSite = await startModelStandIn(good, "MOLIS_OK");
  const newSite = await startModelStandIn(rotatedKey, "MOLIS_OK");
  t.after(() => Promise.all([oldSite.close(), newSite.close()]));
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { web, navigate, command, sessionId, origin, controlToken, homeDirectory, evaluate, waitFor, click } = browser;
  const setValue = (selector: string, value: string) => evaluate(`(() => { const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await web.post("/api/settings/models/cas-ui", {
    display_name: "CAS UI", base_url: oldSite.baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off",
    models: [{ model_id: "m1", enabled: true }], api_key: good, check_connection: true,
  });
  const connection = withConnectorConnections(homeDirectory, store => store.list("model-api")[0]!);
  const altConnection = withConnectorConnections(homeDirectory, store => store.createToken({ serviceId: "model-api", displayName: "Fresh Key", token: rotatedKey }));
  const pin = () => withConnectorConnections(homeDirectory, store => store.targetOrigin(connection.connection_id));
  assert.equal(pin(), oldSite.origin);

  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent("/settings/models?provider=cas-ui")}` }, sessionId));
  await waitFor("document.querySelector('[data-model-detail]')?.dataset.modelConnectionUpdated");
  assert.equal(await evaluate("document.querySelector('[data-model-detail]').dataset.modelConnectionUpdated"), connection.updated_at);

  // Rotate the connection's key in another tab via Connectors HTTP endpoint.
  const rotated = await fetch(`${origin}/api/settings/connectors/connections/${encodeURIComponent(connection.connection_id)}`, {
    method: "PATCH",
    headers: { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ token: rotatedKey }),
  });
  assert.equal(rotated.status, 200, await rotated.text());

  // Tab A edits base_url and tries Save and Save & Check without reloading -> both fail with workbench.connectors.error.key-changed.
  await click(".model-advanced > summary");
  await setValue("[data-model-base-url]", newSite.baseUrl);
  const expectedWords = resolveActionErrorText({ text_key: "workbench.connectors.error.key-changed" }, "zh");
  assert.ok(expectedWords);
  for (const button of ["[data-model-save]", "[data-model-save-check]"]) {
    await click(button);
    await waitFor("document.querySelector('[data-model-status][data-failed]')?.textContent?.trim() && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')", 20_000);
    assert.ok((await evaluate<string>("document.querySelector('[data-model-status]').textContent")).includes(expectedWords), `${button}: expected key-changed error`);
  }
  assert.equal(newSite.requests.length, 0, "rotated key must never be sent to newSite");
  assert.equal(pin(), oldSite.origin);

  // Switching to another saved connection uses that connection's revision rather than the stale previous connection's revision.
  await evaluate(`(() => { const select = document.querySelector('[data-model-connection]'); select.value = ${JSON.stringify(altConnection.connection_id)};
    for (const type of ['input', 'change']) select.dispatchEvent(new Event(type, { bubbles: true })); })()`);
  await click("[data-model-save]");
  await waitFor(`document.querySelector('[data-model-detail]')?.dataset.modelConnectionUpdated === ${JSON.stringify(altConnection.updated_at)} && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')`, 20_000);
  assert.equal(await evaluate("document.querySelector('[data-model-status]').hasAttribute('data-failed')"), false);

  // Switching to a new API key clears expected_connection_updated_at so saving succeeds and refreshes the detail revision.
  await evaluate(`(() => { const select = document.querySelector('[data-model-connection]'); select.value = '';
    for (const type of ['input', 'change']) select.dispatchEvent(new Event(type, { bubbles: true })); })()`);
  await setValue("[data-model-api-key]", rotatedKey);
  await click("[data-model-save-check]");
  await waitFor("/连接检查通过/.test(document.querySelector('[data-model-status]')?.textContent || '') && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')", 20_000);
  const nextRevision = await evaluate<string>("document.querySelector('[data-model-detail]').dataset.modelConnectionUpdated");
  assert.ok(nextRevision && nextRevision !== altConnection.updated_at, "post-save reload refreshes data-model-connection-updated");
  assert.equal(pin(), oldSite.origin, "original connection stays pinned to oldSite");

  // Saving again immediately after reload uses the refreshed connection revision and succeeds.
  await click(".model-advanced > summary");
  await setValue("[data-model-name]", "CAS UI Renamed");
  await click("[data-model-save]");
  await waitFor("document.querySelector('[data-model-name]')?.value === 'CAS UI Renamed' && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')", 20_000);
  assert.equal(await evaluate("document.querySelector('[data-model-status]').hasAttribute('data-failed')"), false);
});

test("P2-5 renaming a model ID drops its stale display_name while keeping display_name when unchanged", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { web, navigate, command, sessionId, origin, evaluate, waitFor, click } = browser;
  const setValue = (selector: string, value: string) => evaluate(`(() => { const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await web.post("/api/settings/models/rename-model", {
    display_name: "Rename Model Provider", base_url: "https://api.rename.test/v1", api_format: "openai-chat-completions", enabled: true, prompt_cache: "off",
    models: [{ model_id: "old-model", display_name: "Old Pretty Name", enabled: true }], api_key: good, check_connection: false,
  });

  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent("/settings/models?provider=rename-model")}` }, sessionId));
  await waitFor("document.querySelector('[data-model-id]')?.value === 'old-model'");

  // Saving without changing model_id keeps display_name intact.
  await click(".model-advanced > summary");
  await setValue("[data-model-name]", "Rename Model Provider 2");
  await click("[data-model-save]");
  await waitFor("document.querySelector('[data-model-name]')?.value === 'Rename Model Provider 2' && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')", 20_000);
  const kept = (await web.get<{ providers: Array<{ provider_id: string; models: Array<{ model_id: string; display_name?: string }> }> }>("/api/settings/models"))
    .providers.find(row => row.provider_id === "rename-model")!;
  assert.equal(kept.models[0]?.model_id, "old-model");
  assert.equal(kept.models[0]?.display_name, "Old Pretty Name");

  // Renaming model_id drops the stale display_name so the new model_id is shown in the provider list.
  await setValue("[data-model-id]", "new-model");
  await click("[data-model-save]");
  await waitFor("document.querySelector('[data-model-id]')?.value === 'new-model' && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')", 20_000);
  const updated = (await web.get<{ providers: Array<{ provider_id: string; models: Array<{ model_id: string; display_name?: string }> }> }>("/api/settings/models"))
    .providers.find(row => row.provider_id === "rename-model")!;
  assert.equal(updated.models[0]?.model_id, "new-model");
  assert.equal("display_name" in (updated.models[0] ?? {}), false, "stale display_name must be dropped when model_id changes");

  await click("[data-model-back]");
  await waitFor("document.querySelector('[data-model-provider=\"rename-model\"]')");
  const listText = await evaluate<string>("document.querySelector('[data-model-provider=\"rename-model\"]').textContent");
  assert.ok(listText.includes("new-model") && !listText.includes("Old Pretty Name"), `provider list should show new-model, got: ${listText}`);
});
