import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { useOfflineModelAccount } from "./fixtures/managed-model-account.js";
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
  const started = await evaluate<number>("Date.now()");
  await click("[data-model-save-check]");
  await waitFor("!document.querySelector('[data-model-limited]').hidden", 30_000);
  const ended = await evaluate<number>("Date.now()");
  const limited = await evaluate<{ title: string; body: string; step: string }>(`({ title: document.querySelector('[data-model-limited] strong').textContent,
    body: document.querySelector('[data-model-limited] p').textContent, step: document.querySelector('[data-connection-progress]').dataset.state })`);
  assert.match(limited.title, /请求过多或额度已用完/);
  // The request may span a minute boundary. Both labels must reflect the actual one-minute retry delay.
  const expected = await evaluate<string[]>(`[${started}, ${ended}].map(at => globalThis.t.text(
    "workbench.settings-models.services-side-not-something-typed-wrong-checks-again", {
      minutes: 1, time: globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: new Date(at + 60_000).toISOString(), style: "time" } })
    }))`);
  assert.ok(expected.includes(limited.body));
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
    const measureRow = () => evaluate<{ first: number[]; tops: number[]; heights: number[]; firstBottom: number; flags: number; flagsTop: number; flagsBottom: number; priceTop: number }>(`(() => {
      const row = document.querySelector('[data-model-row]'), box = (node) => node.getBoundingClientRect();
      const first = [row.querySelector('[data-model-id]'), row.querySelector('[data-model-test]'), row.querySelector('[data-model-remove]'), row.querySelector('[data-model-enabled]').closest('.mw-switch'), row.querySelector('[data-model-options-toggle]')].map(box);
      const flags = [...row.querySelectorAll('.model-parameters > .model-row-flag')].map(box);
      return { flags: flags.length, first: first.map((b) => Math.round(b.top + b.height / 2)), tops: first.slice(0, 3).map((b) => Math.round(b.top)),
        heights: first.slice(0, 3).map((b) => b.height),
        firstBottom: Math.max(...first.map((b) => b.bottom)), flagsTop: Math.min(...flags.map((b) => b.top)),
        flagsBottom: Math.max(...flags.map((b) => b.bottom)), priceTop: box(row.querySelector('[data-model-price] summary')).top };
    })()`);
    const row = await measureRow();
    assert.deepEqual(row.heights, [28, 28, 28], `ID, test and delete stay compact with a mouse at ${width} (${lang})`);
    assert.ok(Math.max(...row.first) - Math.min(...row.first) <= 2, `the model row's first line stays one line at ${width} (${lang}): ${row.first}`);
    assert.ok(Math.max(...row.tops) - Math.min(...row.tops) <= 2, `ID, test and delete share their top edge at ${width} (${lang}): ${row.tops}`);
    assert.equal(row.flags, 6, "the model controls remain together above the price editor");
    assert.ok(row.flagsTop >= row.firstBottom - 1, `the secondary settings sit under the first line at ${width} (${lang})`);
    assert.ok(row.priceTop >= row.flagsBottom - 1, `the price editor sits below the model controls at ${width} (${lang})`);
    await evaluate("document.querySelector('.model-list').scrollIntoView({ block: 'start' })");
    await shot(`4-saved-models-${width}-${mode}-${lang}`);
    if (width === 390) {
      await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, sessionId);
      await waitFor("matchMedia('(pointer: coarse)').matches");
      const touch = await measureRow();
      assert.ok(Math.min(...touch.heights) >= 44, `ID, test and delete keep their touch targets (${lang}): ${touch.heights}`);
      assert.ok(Math.max(...touch.tops) - Math.min(...touch.tops) <= 2, `the touch targets stay aligned (${lang}): ${touch.tops}`);
      await command("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId);
      await waitFor("!matchMedia('(pointer: coarse)').matches");
    }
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
  const studio = (enabled: boolean) => web.post("/api/settings/models/studio", {
    display_name: "Studio", base_url: service.baseUrl, api_format: "openai-transcriptions", auth_mode: "none", enabled,
    models: [{ model_id: "one", enabled: true }],
  });
  await studio(true);
  const saved = async () => {
    const reply = await web.get<{ values: { key: string; value: { model_id?: string } }[] }>("/api/settings/model-preferences");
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
    window.fetch = async (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (init?.method === 'POST' && path === '/api/settings/model-preferences'
        && JSON.parse(init.body).key === 'model.fallback_selection') fallbackWrites++;
      return request(url, init);
    };
  })()`);
  await refresh();
  await refresh();
  const choose = (index: number, field = select) => evaluate(`(() => {
    const pick = ${field};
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
  // waitFor checks a synchronous expression. A pending fetch promise is always truthy.
  await waitFor("window.fallbackWrites === 1 && " + enabled);
  assert.deepEqual(await saved(), { provider_id: "stand-in", model_id: "backup", confirmed_origin: receiver });
  assert.equal(await evaluate("fallbackWrites"), 1, "one confirmation issues one write after repeated partial refreshes");
  await refresh();
  assert.equal(await evaluate(select + ".selectedIndex"), 1);
  assert.equal(await evaluate(`(async () => { const before = ${select}; await molisWorkRereadSettings(before); return !before.isConnected; })()`), true);
  await waitFor(enabled + " && " + select + ".selectedIndex === 1");
  await choose(0);
  await waitFor(enabled);
  assert.deepEqual(await saved(), {});

  // The first lost receipt is settled by a read. The second also loses that read.
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${browser.projectId}/?settings=models` }, sessionId));
  await waitFor(enabled);
  const section = (name: string) => evaluate(`document.querySelector('[data-directory-panel=settings] [data-settings-section=${name}]').click()`);
  await evaluate(`(() => {
    const request = window.fetch;
    window.fetch = async (url, init) => {
      const lost = window.lostChoice;
      if (new URL(url, location.href).pathname === lost?.path) {
        if (init?.method === 'POST') {
          lost.writes++;
          if (lost.send) await lost.send.promise;
          const result = await request(url, init);
          if (!result.ok) {
            lost.refusal = await result.clone().json();
            return result;
          }
          lost.committed = true;
          throw new TypeError('receipt lost');
        }
        if (lost.committed && ++lost.reads === 2) throw new TypeError('read offline');
      }
      return request(url, init);
    };
  })()`);
  for (const use of ["fallback", "voice"]) {
    const backup = use === "fallback";
    const path = backup ? "/api/settings/model-preferences" : "/api/voice/settings";
    const field = `document.querySelector('[data-model-${use}-choice]')`;
    const check = `[data-model-${use}-error] [data-molis-failure-step="check_result"]`;
    const stored = async () => backup ? await saved() : (await web.get<{ chosen: { model_id: string } | null }>(path)).chosen;
    await waitFor("!" + field + ".disabled");
    await evaluate(`window.lostChoice = { path: '${path}', reads: 0, writes: 0, send: ${backup} && Promise.withResolvers() }; void 0`);
    const confirm = `[data-model-${use}-confirm] [value="confirm"]`;
    await choose(1, field);
    await click(confirm);
    if (backup) {
      // A replacement read the old value, then went into the cache before the first panel's POST arrived.
      await waitFor("lostChoice.writes === 1");
      await evaluate(`molisWorkRereadSettings(${field})`);
      await waitFor(enabled + " && " + field + ".selectedIndex === 0");
      await evaluate(`lostChoice.cached = ${field}; void 0`);
      await section("appearance");
      await waitFor("!lostChoice.cached.isConnected && document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
      await evaluate("lostChoice.send.resolve()");
      await waitFor("lostChoice.committed");
      assert.equal(await evaluate("lostChoice.reads"), 0);
      await section("models");
      await waitFor("lostChoice.cached.isConnected");
    }
    await waitFor(`lostChoice.reads === 1 && !${field}.disabled`);
    assert.equal(await evaluate(field + ".selectedIndex"), 1);
    assert.equal((await stored())?.model_id, backup ? "backup" : "one");

    await choose(0, field);
    await waitFor(`document.querySelector('${check}')?.checkVisibility()`);
    assert.deepEqual(await evaluate(`[${field}.disabled, ${field}.selectedIndex]`), [true, -1]);
    await click(check);
    await waitFor("!" + field + ".disabled");
    assert.deepEqual(await evaluate(`[lostChoice.writes, lostChoice.reads, ${field}.selectedIndex,
      document.querySelector('[data-model-${use}-error]').hidden]`), [2, 3, 0, true]);
    assert.deepEqual(await stored(), backup ? {} : null);

    if (!backup) {
      await choose(1, field);
      await studio(false);
      await click(confirm);
      const error = "document.querySelector('[data-model-voice-error]')";
      await waitFor(`${error}.checkVisibility() && !${field}.disabled`);
      assert.deepEqual(await evaluate(`[lostChoice.refusal.code, ${error}.textContent.includes(lostChoice.refusal.error),
        lostChoice.writes, lostChoice.reads, ${field}.selectedIndex]`), ["voice.service_unavailable", true, 3, 3, 0]);
      assert.equal(await stored(), null);
    }
  }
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
  const restored = field + "?.value === 'draft-input' && document.querySelector('[data-home-model-status]').hidden";
  assert.equal(await open("/settings/models"), false);
  await waitFor(restored);
  assert.equal(await evaluate("document.querySelector('[data-home-model-back]').hidden"), true);
  assert.equal(await open("/settings/connections?connector=mcp-bearer"), false);
  await waitFor("document.querySelector('[data-home-model-content] [data-connector-item=mcp-bearer] [data-connector-add]')?.checkVisibility()");
  await click("[data-home-model-back]");
  await waitFor(restored);
  // Navigating to /settings/subscription inside the modal preserves unsaved model drafts on Back.
  assert.equal(await open("/settings/subscription"), false);
  await waitFor("document.querySelector('[data-home-model-content] [data-subscription-settings]')?.checkVisibility()");
  assert.equal(await evaluate("location.pathname"), "/plugins/" + SHELF_PLUGIN_ID);
  await click("[data-home-model-back]");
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

test("a released model key selected again in the unsaved provider form stays available", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { web, navigate, command, sessionId, origin, homeDirectory, evaluate, waitFor, click } = browser;
  const saved = withConnectorConnections(homeDirectory, store => store.createToken({
    serviceId: "model-api", displayName: "Original", token: "fixture-old-provider-key",
  }));
  const other = withConnectorConnections(homeDirectory, store => store.createToken({
    serviceId: "model-api", displayName: "Second", token: "fixture-other-provider-key",
  }));
  await web.post("/api/settings/models/key-choice", {
    display_name: "Key choice", base_url: "http://127.0.0.1:9/v1", api_format: "openai-chat-completions",
    enabled: true, models: [{ model_id: "local-a", enabled: true }], connection_id: saved.connection_id, check_connection: false,
  });
  await navigate(() => command("Page.navigate", { url: origin + "/settings/models?provider=key-choice" }, sessionId));
  const field = "document.querySelector('[data-model-connection]')";
  const choose = (id: string) => evaluate(`(() => { const select = ${field}; select.value = ${JSON.stringify(id)};
    for (const type of ['input', 'change']) select.dispatchEvent(new Event(type, { bubbles: true })); })()`);
  const ready = "!document.querySelector('[data-model-settings]').hasAttribute('aria-busy')";
  await waitFor(`${field}?.value === ${JSON.stringify(saved.connection_id)}`);
  await choose(other.connection_id);
  await click("[data-model-save]");
  await waitFor(`document.querySelector('[data-model-released]')?.dataset.connection === ${JSON.stringify(saved.connection_id)} && ${ready}`);
  await choose(saved.connection_id);
  await click("[data-model-released-remove]");
  await waitFor(ready);
  assert.equal(await evaluate(field + ".value"), saved.connection_id);
  assert.equal(await evaluate("document.querySelector('[data-model-status]').hasAttribute('data-failed')"), true);
  assert.ok(withConnectorConnections(homeDirectory, store => store.get(saved.connection_id)));
  // Only the draft selection blocks removal. Choosing the other key again lets the person finish.
  await choose(other.connection_id);
  await click("[data-model-released-remove]");
  await waitFor(`document.querySelector('[data-model-released]').hidden && ${ready}`);
  assert.equal(withConnectorConnections(homeDirectory, store => store.get(saved.connection_id)), null);
  assert.equal(await evaluate(field + ".value"), other.connection_id);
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

type ModelBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;

// Keep the host's list and controls. Hold status reads and, when requested, the next HTML response.
async function pendingList(browser: ModelBrowser) {
  const { navigate, command, sessionId, origin, evaluate, waitFor } = browser;
  await navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=/settings/models" }, sessionId));
  await waitFor("document.querySelector('[data-managed-track]') && window.molisWorkBindModelSettings");
  await evaluate(`(async () => {
    await molisWorkBindModelSettings.prepare();
    const original = document.querySelector('[data-model-settings]');
    const root = original.cloneNode(true);
    const find = selector => root.querySelector(selector);
    const card = () => find('[data-managed-track]');
    const reads = [], pages = [];
    const request = window.molisWorkRequest;
    const bind = () => {
      molisWorkBindModelSettings(root, { saved: status => mc.saved.push(status) });
      document.dispatchEvent(new CustomEvent('molis-work:settings-embed', { detail: { root } }));
    };
    const reply = (index, values = {}) => {
      const read = reads[index];
      read.resolve({ managed: { signed_in: true, available_credits: '900719925474099312000000',
        monthly_used_credits: '125000000', monthly_request_count: 12, cache_hit_ratio: 0.375,
        unavailable_reason: null, ...values }, default_ready: true });
      return read.promise.then(() => {});
    };
    window.mc = { root, find, card, reads, pages, bind, reply, saved: [], address: location.href,
      balance: () => find('[data-managed-available]').textContent };
    window.molisWorkRequest = Object.assign((path, init) => {
      const url = new URL(path, location.href);
      if (url.pathname === '/api/settings/models/managed' && (init?.method ?? 'GET') === 'GET') {
        const gate = Promise.withResolvers();
        reads.push({ ...gate, query: url.search });
        return gate.promise;
      }
      if (url.pathname !== '/settings/models') return request(path, init);
      pages.push(Object.fromEntries(url.searchParams));
      const wait = mc.hold;
      return request(path, init).then(async html => {
        if (wait) await wait.promise;
        const page = new DOMParser().parseFromString(html, 'text/html');
        const track = page.querySelector('[data-managed-track]');
        if (track) track.dataset.managedPending = '1';
        return page.documentElement.outerHTML;
      });
    }, request);
    card().dataset.managedPending = '1';
    original.replaceWith(root);
    bind();
  })()`);
  assert.deepEqual(await evaluate("mc.reads.map(read => read.query)"), [""]);
}

test("the live monthly credit hint keeps the request count when the hit rate disappears", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate } = browser;
  await pendingList(browser);
  await evaluate("mc.reply(0, { cache_hit_ratio: 0 })");
  const hint = "mc.find('[data-managed-usage]').textContent";
  assert.equal(await evaluate(hint), await evaluate("t.text('workbench.settings-models.managed-monthly-usage', { count: 12, ratio: 0 })"));
  await evaluate("mc.card().dataset.managedPending = '1'; mc.bind(); mc.reply(1, { cache_hit_ratio: null })");
  const refreshed = await evaluate<string>(hint);
  assert.match(refreshed, /12/);
  assert.doesNotMatch(refreshed, /%/);
});

test("managed credits resume once after detachment, expire at 15s and keep the active picker", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate } = browser;
  await pendingList(browser);
  assert.deepEqual(await evaluate(`(async () => {
    const { root, bind, card, reads, reply, balance } = mc;
    const marker = document.createComment('panel');
    const before = balance();
    root.replaceWith(marker);
    await reply(0);
    const dropped = before === balance() && card().dataset.managedPending === '1';
    marker.replaceWith(root);
    bind(); bind();
    return [dropped, reads.length];
  })()`), [true, 2]);
  assert.deepEqual(await evaluate(`(async () => {
    const { find, bind, card, reads, reply, balance } = mc;
    const pick = find('[data-managed-model]');
    pick.selectedIndex = pick.options.length - 1;
    const selected = pick.value;
    // The styled picker hides the native select. Exercise its visible trigger.
    const trigger = pick.closest('.mw-select-picker')?.querySelector('[data-mw-select-trigger]') ?? pick;
    trigger.focus();
    if (document.activeElement !== trigger) throw Error('model picker did not receive focus before refresh');
    const now = Date.now;
    let clock = now();
    try {
      Date.now = () => clock;
      await reply(1);
      clock += 14999;
      bind();
      const warm = reads.length;
      clock++;
      bind(); bind();
      return [balance(), find('[data-managed-used]').textContent, find('[data-managed-usage]').textContent,
        card().hasAttribute('data-managed-pending'), document.activeElement === trigger, pick.isConnected && pick.value === selected, warm, reads.length];
    } finally { Date.now = now; }
  })()`), ["9007199254740993.12 积分", "1.25 积分", "12 次调用 · 缓存命中率 38%", false, true, true, 2, 3]);
  await evaluate("mc.reply(2, { available_credits: '0', output_downgraded: true })");
  assert.deepEqual(await evaluate(`[mc.balance(), mc.find('[data-managed-low-credits] [data-managed-subscribe]').getAttribute('href'),
    !!mc.find('[data-managed-switch-byok]'), !!mc.find('[data-managed-output-downgraded]')]`),
  ["0.00 积分", "/settings/subscription", true, true]);
  await evaluate("mc.card().dataset.managedPending = '1'; mc.bind(); mc.reads[3].reject(new Error('offline'))");
  assert.deepEqual(await evaluate(`[mc.find('[data-managed-used]').textContent, mc.find('[data-managed-usage]').textContent]`),
    ["—", ""], "a failed refresh clears the previous usage details and shows one placeholder");
  assert.deepEqual(await evaluate(`[mc.card().hasAttribute('data-managed-pending'), mc.balance(),
    mc.find('[data-managed-notice]').textContent, !!mc.find('[data-managed-low-credits], [data-managed-output-downgraded]')]`),
  [false, "—", await evaluate("t.text('workbench.settings-models.managed-unavailable')"), false]);
  await evaluate("mc.bind(); mc.reply(4, { available_credits: '99999999' })");
  assert.deepEqual(await evaluate("[mc.balance(), mc.find('[data-managed-notice]').textContent, mc.pages]"), ["1 积分", "", []]);
  await evaluate(`mc.card().dataset.managedPending = '1'; mc.bind();
    molisWorkRequest.token = () => 'another-session'; mc.reply(5)`);
  assert.deepEqual(await evaluate("mc.bind(); [mc.balance(), mc.reads.length]"), ["—", 6]);
});

test("manual model refresh reloads providers and supersedes a pending read without losing edits", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, waitFor, click, web } = browser;
  await pendingList(browser);
  await web.post("/api/settings/models/credit-edit", {
    display_name: "Credit edit", base_url: "https://api.example.test/v1", api_format: "openai-chat-completions",
    enabled: true, prompt_cache: "off", models: [{ model_id: "edit", enabled: true }], api_key: good, check_connection: false,
  });
  await evaluate("mc.hold = Promise.withResolvers(); void 0");
  await click("[data-model-refresh]");
  await waitFor("mc.pages.length === 1");
  await evaluate("mc.bind(); mc.hold.resolve(); delete mc.hold");
  await waitFor("mc.find('[data-model-provider]') && mc.reads.length >= 2 && !mc.root.hasAttribute('aria-busy')");
  assert.deepEqual(await evaluate("mc.bind(); [mc.pages, mc.reads.map(read => read.query)]"), [[{ embed: "1" }], ["", "?fresh=1"]]);
  assert.deepEqual(await evaluate(`(async () => {
    const { find, reply, balance } = mc;
    const judgment = find('[data-judgment-pick]');
    judgment.value = 'typesafe';
    judgment.dispatchEvent(new Event('change', { bubbles: true }));
    const key = find('[data-judgment-key] input');
    key.value = 'untouched';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    await reply(1, { available_credits: '250000000' });
    await reply(0);
    const result = [balance(), document.activeElement === key, key.value, judgment.value];
    key.value = '';
    return result;
  })()`), ["2.50 积分", true, "untouched", "typesafe"]);

  await evaluate("mc.card().dataset.managedPending = '1'; mc.bind()");
  await click("[data-model-provider]");
  await waitFor("mc.find('[data-model-detail]') && !mc.root.hasAttribute('aria-busy')");
  await click(".model-advanced > summary");
  await waitFor("mc.find('[data-model-name]')?.checkVisibility()");
  await evaluate(`mc.name = mc.find('[data-model-name]'); mc.name.focus();
    if (document.activeElement !== mc.name) throw Error('name field did not receive focus before refresh');
    mc.name.value = 'unsaved';
    mc.name.dispatchEvent(new Event('input', { bubbles: true })); mc.bind(); mc.reply(2)`);
  assert.deepEqual(await evaluate("[mc.name.value, mc.name === document.activeElement, mc.reads.length, mc.pages[1]]"),
    ["unsaved", true, 3, { provider: "credit-edit", embed: "1" }]);

  // An input event delivered after discard started must win over the old HTML.
  await evaluate("mc.hold = Promise.withResolvers(); void 0");
  await click("[data-model-discard]");
  await waitFor("mc.pages.length === 3");
  await evaluate(`mc.name.value = 'newer'; mc.name.dispatchEvent(new Event('input', { bubbles: true }));
    mc.hold.resolve(); delete mc.hold`);
  await waitFor("!mc.root.hasAttribute('aria-busy')");
  await click("[data-model-back]");
  assert.deepEqual(await evaluate(`[mc.name.isConnected, mc.name.value, mc.pages.length,
    mc.find('[data-model-status]').hasAttribute('data-failed'), location.href === mc.address]`), [true, "newer", 3, true, true]);
  await click("[data-model-discard]");
  await waitFor("!mc.name.isConnected && !mc.root.hasAttribute('aria-busy')");
  await click("[data-model-back]");
  await waitFor("mc.reads.length === 4 && !mc.root.hasAttribute('aria-busy')");
  await evaluate("mc.reply(3); mc.hold = Promise.withResolvers(); void 0");
  await click("[data-model-refresh]");
  await waitFor("mc.pages.length === 6");
  await evaluate(`const pick = mc.find('[data-judgment-pick]');
    pick.value = 'typesafe';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    mc.key = mc.find('[data-judgment-key] input');
    mc.key.value = 'later edit';
    mc.key.dispatchEvent(new Event('input', { bubbles: true }));
    mc.hold.resolve(); delete mc.hold`);
  await waitFor("!mc.root.hasAttribute('aria-busy')");
  assert.deepEqual(await evaluate("[mc.key.isConnected, mc.key.value, mc.reads.length]"), [true, "later edit", 4]);
});

test("model rereads keep template, draft, saved provider and judgment paths embedded without navigating", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, click, waitFor } = browser;
  await pendingList(browser);
  await click('[data-model-template="deepseek"]');
  await waitFor("mc.find('[data-model-draft]') && !mc.root.hasAttribute('aria-busy')");
  assert.deepEqual(await evaluate("mc.bind(); [mc.pages[0], mc.reads.length]"), [{ new: "1", template: "deepseek", embed: "1" }, 1]);
  await click("[data-model-choose]");
  await click("[data-model-add-provider]");
  await waitFor("mc.pages.length === 2 && !mc.root.hasAttribute('aria-busy')");
  assert.deepEqual(await evaluate("mc.bind(); [mc.pages[1], mc.reads.length, !!mc.find('[data-model-draft]')]"),
    [{ new: "1", embed: "1" }, 1, true]);
  await click("[data-model-discard]");
  await waitFor("mc.reads.length === 2 && !mc.root.hasAttribute('aria-busy')");
  await evaluate("mc.reply(1, { unavailable_reason: 'gateway_unavailable', available_credits: null })");
  assert.equal(await evaluate("!mc.card().hasAttribute('data-managed-pending') && !!mc.find('[data-managed-notice] p')"), true);

  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  await click('[data-model-template="deepseek"]');
  await waitFor("mc.find('[data-model-draft]') && !mc.root.hasAttribute('aria-busy')");
  await evaluate(`for (const [selector, value] of ${JSON.stringify([["[data-model-api-key]", good], ["[data-model-base-url]", service.baseUrl]])}) {
    const field = mc.find(selector); field.value = value; field.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await click("[data-model-save-check]");
  await waitFor("mc.find('[data-model-provider]') && !mc.root.hasAttribute('aria-busy')", 20_000);
  assert.deepEqual(await evaluate("mc.pages[4]"), { embed: "1" });
  await evaluate(`mc.judge = mc.find('[data-judgment-pick]');
    mc.judge.value = [...mc.judge.options].find(option => option.value.startsWith('[')).value;
    mc.judge.dispatchEvent(new Event('change', { bubbles: true }))`);
  await waitFor("!mc.judge.isConnected");
  assert.deepEqual(await evaluate("[mc.pages[5], mc.pages.length, mc.reads.length, location.href === mc.address]"),
    [{ embed: "1" }, 6, 3, true]);
});

test("provider commits while detached resume once with the saved revision, ready notice, deletion and undo", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { click, evaluate, waitFor, web } = browser;
  await pendingList(browser);
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    mc.writes = [];
    mc.ready = 0;
    mc.channel = new BroadcastChannel('molis-work:model-ready');
    mc.channel.onmessage = e => { if (e.data === 'ready') mc.ready++; };
    mc.marker = document.createComment('detached');
    mc.version = () => mc.find('[data-model-detail]')?.dataset.modelUpdated;
    mc.fill = (selector, value) => {
      const field = mc.find(selector);
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.startsWith('/api/settings/models/') && ['POST', 'DELETE'].includes(init?.method)) {
        mc.writes.push([init.method, init.body.expected_updated_at ?? null]);
        if (mc.gate) await mc.gate.promise;
      }
      return request(path, init);
    }, request);
  })()`);
  const detachedWrite = async (selector: string, count: number) => {
    await evaluate("mc.gate = Promise.withResolvers(); void 0");
    await click(selector);
    await waitFor(`mc.writes.length === ${count} && mc.root.hasAttribute('aria-busy')`);
    await evaluate("mc.root.replaceWith(mc.marker); mc.gate.resolve(); delete mc.gate");
    await waitFor("!mc.root.hasAttribute('aria-busy')", 20_000);
    if (count === 1) assert.deepEqual(await evaluate("[mc.saved, mc.ready]"), [[], 0]);
    const reads = await evaluate<number>("mc.pages.length");
    await evaluate("mc.marker.replaceWith(mc.root); mc.bind(); mc.bind()");
    await waitFor("!mc.root.hasAttribute('aria-busy')");
    assert.deepEqual(await evaluate("[mc.pages.length, mc.writes.length]"), [reads + 1, count]);
  };
  const version = async () => {
    const { providers } = await web.get<{ providers: { updated_at: string }[] }>("/api/settings/models");
    assert.equal(providers.length, 1);
    const revision = providers[0]!.updated_at;
    assert.ok(revision);
    assert.equal(await evaluate("mc.version()"), revision);
    return revision;
  };
  await click('[data-model-template="deepseek"]');
  await waitFor("mc.find('[data-model-draft]') && !mc.root.hasAttribute('aria-busy')");
  await evaluate(`mc.fill('[data-model-api-key]', ${JSON.stringify(good)}); mc.fill('[data-model-base-url]', ${JSON.stringify(service.baseUrl)})`);
  await detachedWrite("[data-model-save-check]", 1);
  await waitFor("mc.ready === 1 && mc.saved.length === 1");
  assert.equal(await evaluate("mc.saved[0].first"), true);
  await click("[data-model-provider]");
  await waitFor("mc.version() && !mc.root.hasAttribute('aria-busy')");
  const initial = await version();
  await evaluate("mc.fill('[data-model-name]', 'Detached save')");
  await detachedWrite("[data-model-save]", 2);
  const changed = await version();
  assert.notEqual(changed, initial);
  assert.equal(await evaluate("mc.find('[data-model-name]').value"), "Detached save");
  await evaluate("mc.fill('[data-model-name]', 'Second save')");
  await click("[data-model-save]");
  await waitFor("mc.writes.length === 3 && !mc.root.hasAttribute('aria-busy')");
  const second = await version();
  assert.notEqual(second, changed);
  assert.deepEqual(await evaluate("[mc.writes[2], mc.ready, mc.saved.length]"), [["POST", changed], 1, 3]);
  await detachedWrite("[data-model-provider-remove]", 4);
  assert.deepEqual(await evaluate("[mc.writes[3], !!mc.find('[data-model-provider]'), !!mc.find('[data-model-undo-remove]')]"),
    [["DELETE", second], false, true]);
  await detachedWrite("[data-model-undo-remove]", 5);
  assert.notEqual(await version(), second);
  assert.equal(await evaluate("mc.find('[data-model-name]').value"), "Second save");
  await evaluate("mc.channel.close()");
});

async function managedProvider(browser: ModelBrowser, baseUrl: string, extra = false) {
  await browser.web.post("/api/settings/models/track-test", {
    display_name: "Track test", base_url: baseUrl, api_format: "openai-chat-completions",
    enabled: true, prompt_cache: "off", api_key: good, check_connection: true,
    models: [{ model_id: "primary", enabled: true }, { model_id: "backup", enabled: true },
      ...(extra ? [{ model_id: "third", enabled: true }] : [])],
  });
  await pendingList(browser);
  await browser.evaluate(`(() => {
    mc.change = (selector, value) => {
      const field = mc.find(selector);
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
      for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
    };
    mc.editKey = () => {
      mc.change('[data-judgment-pick]', 'typesafe');
      mc.key = mc.find('[data-judgment-key] input');
      mc.key.value = 'unsubmitted';
      mc.key.dispatchEvent(new Event('input', { bubbles: true }));
    };
    mc.editState = () => [mc.key === mc.find('[data-judgment-key] input'), mc.key.value,
      mc.find('[data-judgment-pick]').value, document.activeElement === mc.key];
  })()`);
}

test("a judgment namesake and an earlier model undo preserve an active TypeSafe key, choice and focus", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor } = browser;
  await managedProvider(browser, service.baseUrl);
  await evaluate(`(() => {
    mc.undos = [];
    window.molisToast = (_, options) => { if (options?.undo) mc.undos.push(options.undo); };
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign((path, init) => path === '/api/functions/namesakes'
      ? Promise.resolve({ rules: [{ function_key: init.body.function_key, name: 'Rule' }] })
      : request(path, init), request);
    mc.change('[data-judgment-pick]', JSON.stringify(['track-test', 'backup']));
  })()`);
  await waitFor("mc.undos.length === 1 && mc.pages.length === 1");
  await evaluate(`(() => {
    mc.editKey();
    const button = document.createElement('button');
    Object.assign(button.dataset, { judgmentNamesake: 'rule', own: 'mine', useOwn: 'true' });
    mc.find('[data-judgment-settings]').append(button);
    button.click();
  })()`);
  await waitFor("mc.undos.length === 2 && !mc.key.disabled && document.activeElement === mc.key");
  assert.deepEqual(await evaluate("mc.editState()"), [true, "unsubmitted", "typesafe", true]);
  await evaluate("mc.undos[0]()");
  assert.deepEqual(await evaluate("[mc.pages.length, ...mc.editState()]"), [3, true, "unsubmitted", "typesafe", true]);
  // A new edit made after another read starts must also invalidate its response.
  await evaluate("mc.hold = Promise.withResolvers(); mc.undoing = mc.undos[1](); void 0");
  await waitFor("mc.pages.length === 4");
  await evaluate(`mc.key.value = 'newer'; mc.key.dispatchEvent(new Event('input', { bubbles: true }));
    mc.hold.resolve(); mc.undoing`);
  assert.deepEqual(await evaluate("mc.editState()"), [true, "newer", "typesafe", true]);
});

test("both track changes update default, fallback and ready while the judgment key stays live", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  useOfflineModelAccount(t, browser.homeDirectory);
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  await managedProvider(browser, service.baseUrl);
  const { evaluate, waitFor, web } = browser;
  await evaluate(`(() => {
    mc.editKey();
    const request = window.molisWorkRequest;
    // Persist both real changes, then simulate a ready cloud account in the isolated Home.
    window.molisWorkRequest = Object.assign(async (path, init) => {
      const result = await request(path, init);
      return path === '/api/settings/models/managed' && init?.method === 'POST'
        ? { ...result, default_ready: true } : result;
    }, request);
  })()`);
  for (const enabled of [true, false]) {
    await evaluate(`mc.change('[data-managed-enabled]', ${enabled})`);
    await waitFor("!mc.root.hasAttribute('aria-busy')");
    const { managed } = await web.get<{ managed: { active_track: string } }>("/api/settings/models/managed");
    assert.equal(managed.active_track, enabled ? "managed" : "byok");
    assert.deepEqual(await evaluate(`[mc.find('[data-managed-enabled]').checked, !!mc.find('[data-model-default] .mw-setting-row__control > strong'),
      !!mc.find('[data-model-default-choice]'), !!mc.find('[data-model-fallback-choice]'), ...mc.editState()]`),
    [enabled, enabled, !enabled, !enabled, true, "unsubmitted", "typesafe", true]);
    assert.deepEqual(await evaluate("mc.saved.map(s => s.ready)"), enabled ? [true] : [true, true]);
  }
});

test("managed refusals roll back and lost receipts reconcile without replay on remount or expiry", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  useOfflineModelAccount(t, browser.homeDirectory);
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor, web } = browser;
  await managedProvider(browser, service.baseUrl);
  await evaluate("mc.reply(0)");
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    mc.mode = 'refuse';
    mc.posts = 0;
    mc.model = () => mc.find('[data-managed-model]');
    mc.before = mc.model().value;
    mc.other = [...mc.model().options].find(o => o.value !== mc.before).value;
    mc.settings = () => [mc.find('[data-managed-enabled]').checked, mc.model().value];
    mc.returnToList = () => { mc.marker.replaceWith(mc.root); mc.bind(); mc.bind(); };
    mc.detach = () => { mc.marker = document.createComment('panel'); mc.root.replaceWith(mc.marker); };
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path !== '/api/settings/models/managed' || init?.method !== 'POST') return request(path, init);
      mc.posts++;
      if (mc.mode === 'refuse') throw Object.assign(Error('refused'), { status: 400, code: 'model_provider.settings_invalid' });
      const result = await request(path, init);
      if (mc.mode === 'lost') {
        mc.detach();
        throw Object.assign(Error('lost'), { status: 0, code: 'ui_host.outcome_unknown', recovery: 'check_result' });
      }
      return result;
    }, request);
  })()`);
  const before = await evaluate<string>("mc.before"), other = await evaluate<string>("mc.other");
  for (const action of ["mc.change('[data-managed-enabled]', true)", "mc.change('[data-managed-model]', mc.other)"]) {
    await evaluate(action);
    await waitFor("!mc.root.hasAttribute('aria-busy') && mc.find('[data-model-status]').hasAttribute('data-failed')");
    assert.deepEqual(await evaluate("mc.settings()"), [false, before]);
  }
  await evaluate(`mc.detach(); mc.returnToList();
    (() => { const now = Date.now; try { Date.now = () => now() + 16000; mc.bind(); mc.bind(); } finally { Date.now = now; } })()`);
  await evaluate("mc.reply(1)");
  assert.deepEqual(await evaluate("[mc.settings(), mc.posts, mc.reads.length]"), [[false, before], 2, 2]);
  await evaluate("mc.mode = 'lost'; mc.change('[data-managed-model]', mc.other)");
  await waitFor("!mc.root.isConnected && !mc.root.hasAttribute('aria-busy')");
  assert.equal(await evaluate("mc.pages.length"), 0);
  await evaluate("mc.returnToList()");
  await waitFor("mc.pages.length === 1 && !mc.root.hasAttribute('aria-busy')");
  assert.deepEqual(await evaluate("[mc.settings(), mc.model().selectedOptions[0].defaultSelected, mc.posts]"), [[false, other], true, 3]);
  const { managed } = await web.get<{ managed: { selected_model_id: string } }>("/api/settings/models/managed");
  assert.equal(managed.selected_model_id, other);
  await evaluate("mc.mode = 'accept'; mc.change('[data-managed-enabled]', true)");
  await waitFor("mc.pages.length === 2 && !mc.root.hasAttribute('aria-busy')");
  assert.deepEqual(await evaluate("[mc.settings(), mc.posts, !!mc.find('[data-model-default] .mw-setting-row__control > strong')]"), [[true, other], 4, true]);
});

test("Home reuses the model panel, recovers a detached credit read and revalidates on reopening after TTL", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { navigate, command, sessionId, origin, evaluate, waitFor, click } = browser;
  await navigate(() => command("Page.navigate", { url: origin + "/plugins/" + SHELF_PLUGIN_ID }, sessionId));
  await waitFor("document.querySelector('[data-home-model-settings]')");
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.homeReads = [];
    window.openHome = (href = '/settings/models') => document.dispatchEvent(new CustomEvent('molis-work:open-settings-path',
      { detail: { href }, cancelable: true }));
    window.molisWorkRequest = Object.assign((path, init) => {
      const url = new URL(path, location.href);
      if (url.pathname === '/api/settings/models/managed' && init?.method === 'GET') {
        const gate = Promise.withResolvers();
        homeReads.push(gate);
        return gate.promise;
      }
      if (url.pathname !== '/settings/models') return request(path, init);
      return request(path, init).then(html => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const card = doc.querySelector('[data-managed-track]');
        if (card) card.dataset.managedPending = '1';
        return doc.documentElement.outerHTML;
      });
    }, request);
    window.finishHome = n => {
      homeReads[n].resolve({ managed: { signed_in: true, available_credits: '350000000',
        monthly_used_credits: null, monthly_request_count: null, unavailable_reason: null } });
      return homeReads[n].promise.then(() => {});
    };
  })()`);
  const loaded = "document.querySelector('[data-home-model-settings]').open && document.querySelector('[data-home-model-status]').hidden";
  assert.equal(await evaluate("openHome()"), false);
  await waitFor(loaded + " && homeReads.length === 1");
  await evaluate("window.homeCard = document.querySelector('[data-home-model-content] [data-managed-track]'); void 0");
  assert.equal(await evaluate("openHome('/settings/connections?connector=mcp-bearer')"), false);
  await waitFor("!homeCard.isConnected && document.querySelector('[data-home-model-content] [data-connector-item=mcp-bearer] [data-connector-add]')?.checkVisibility()");
  await evaluate("finishHome(0)");
  assert.equal(await evaluate("homeCard.dataset.managedPending"), "1");
  await click("[data-home-model-back]");
  await waitFor(loaded + " && homeCard.isConnected && homeReads.length === 2");
  await evaluate("finishHome(1)");
  const reopen = async (expired: boolean) => {
    await click("[data-home-model-close]");
    await waitFor("!document.querySelector('[data-home-model-settings]').open");
    await evaluate(`(() => {
      const now = Date.now;
      try { Date.now = () => now() + ${expired ? 16000 : 0}; openHome(); }
      finally { Date.now = now; }
    })()`);
    await waitFor(loaded + " && homeCard.isConnected");
    assert.equal(await evaluate("homeCard.querySelector('[data-managed-available]').textContent"), "3.50 积分");
  };
  await reopen(false);
  assert.equal(await evaluate("homeReads.length"), 2);
  await reopen(true);
  assert.equal(await evaluate("homeReads.length"), 3);
  await evaluate("finishHome(2)");
  // Clicking the real Manage Subscription anchor stays inside the Home modal and reuses the model panel on Back.
  await click("[data-home-model-content] [data-managed-subscribe]");
  await waitFor("document.querySelector('[data-home-model-content] [data-subscription-settings]')?.checkVisibility()");
  assert.equal(await evaluate("location.pathname"), "/plugins/" + SHELF_PLUGIN_ID);
  await click("[data-home-model-back]");
  await waitFor(loaded + " && homeCard.isConnected");
});

test("default and undo reconcile fallback without replacing an unfinished judgment key", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor, click, web } = browser;
  await managedProvider(browser, service.baseUrl);
  const preference = async (name: string) => (await web.get<{ values: { key: string; value: { model_id?: string } }[] }>(
    "/api/settings/model-preferences")).values.find(item => item.key === "model." + name + "_selection")?.value;
  await waitFor("!mc.find('[data-model-fallback-choice]').disabled");
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (path, init) => {
      const result = await request(path, init);
      if (init?.body?.key === 'model.fallback_selection') mc.fallbackCommitted = true;
      return result;
    }, request);
    mc.change('[data-model-fallback-choice]', JSON.stringify(['track-test','backup']));
  })()`);
  await waitFor("mc.find('[data-model-fallback-confirm]').open");
  await click('[data-model-fallback-confirm] [value="confirm"]');
  await waitFor("mc.fallbackCommitted && !mc.find('[data-model-fallback-choice]').disabled && !mc.find('[data-model-fallback-confirm]').open");
  assert.equal((await preference("fallback"))?.model_id, "backup");
  await evaluate(`(() => {
    window.molisToast = (_, options) => { if (options?.undo) mc.takeBack = options.undo; };
    mc.editKey();
    mc.selected = () => ['default','fallback'].map(k => {
      const value = mc.find('[data-model-' + k + '-choice]').value;
      return value ? JSON.parse(value)[1] : null;
    });
    mc.change('[data-model-default-choice]', JSON.stringify(['track-test','backup']));
  })()`);
  await waitFor("!!mc.takeBack && !mc.find('[data-model-fallback-choice]').disabled");
  assert.equal((await preference("default"))?.model_id, "backup");
  assert.deepEqual(await evaluate("[mc.selected(), mc.editState()]"), [["backup", null], [true, "unsubmitted", "typesafe", true]]);
  await evaluate("mc.takeBack()");
  await waitFor("mc.selected()[0] === 'primary' && !mc.find('[data-model-fallback-choice]').disabled");
  assert.notEqual((await preference("default"))?.model_id, "backup");
  assert.deepEqual(await evaluate("[mc.selected(), mc.editState()]"), [["primary", "backup"], [true, "unsubmitted", "typesafe", true]]);
});

test("a detached judgment setup resumes its read once after saving provider and preference", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { evaluate, waitFor, web } = browser;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  await managedProvider(browser, service.baseUrl);
  const pair = await evaluate<string>(`(() => {
    const request = window.molisWorkRequest;
    mc.gate = Promise.withResolvers();
    mc.writes = [];
    mc.marker = document.createComment('judgment');
    const form = mc.find('[data-judgment-key]');
    const setup = JSON.parse(form.dataset.judgmentKey);
    const pick = mc.find('[data-judgment-pick]');
    pick.value = 'typesafe';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (init?.body && (path.startsWith('/api/settings/models/') || path === '/api/settings/model-preferences')) {
        mc.writes.push(path);
        if (mc.writes.length === 1) await mc.gate.promise;
      }
      return request(path, init);
    }, request);
    const key = form.querySelector('input');
    key.value = 'stand-in-judge-key';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    form.requestSubmit();
    mc.root.replaceWith(mc.marker);
    mc.gate.resolve();
    return JSON.stringify([setup.provider_id,setup.model_id]);
  })()`);
  await waitFor("mc.writes.length === 2 && !mc.find('[data-judgment-pick]').disabled");
  const prefs = await web.get<{ values: { key: string; value: { provider_id: string; model_id: string } }[] }>("/api/settings/model-preferences");
  const value = prefs.values.find(v => v.key === "model.judgment_selection")?.value;
  assert.equal(JSON.stringify([value?.provider_id, value?.model_id]), pair);
  await evaluate("mc.marker.replaceWith(mc.root); mc.bind(); mc.bind()");
  await waitFor("mc.pages.length === 1 && !mc.root.hasAttribute('aria-busy') && !mc.find('[data-judgment-key]:not([hidden])')");
  await waitFor("mc.find('[data-judgment-pick]').value === " + JSON.stringify(pair));
  assert.deepEqual(await evaluate("[mc.find('[data-judgment-pick]').value, mc.writes, mc.pages.length]"),
    [pair, ["/api/settings/models/" + value!.provider_id, "/api/settings/model-preferences"], 1]);
  const row = '[data-model-provider="' + value!.provider_id + '"]';
  await evaluate("mc.bind()");
  // The save toast briefly covers the new connection at the bottom of the panel.
  await waitFor(`(() => {
    const target = mc.find(${JSON.stringify(row)});
    if (!target) return false;
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const { x, y, width, height } = target.getBoundingClientRect();
    return target.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })()`);
  await browser.click(row);
  await waitFor("mc.find('[data-model-detail]')?.dataset.modelDetail === " + JSON.stringify(value!.provider_id));
  assert.equal(await evaluate("!!mc.find('[data-model-provider-remove]')"), true);
});

test("a refused managed write rolls back to the last receipt even if the intervening read failed", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  useOfflineModelAccount(t, browser.homeDirectory);
  const { evaluate, waitFor, web } = browser;
  await pendingList(browser);
  const other = await evaluate<string>(`(() => {
    const request = window.molisWorkRequest;
    mc.writes = 0;
    mc.failedReads = 0;
    mc.toggle = (selector, value) => {
      const field = mc.find(selector);
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
      field.dispatchEvent(new Event('change',{bubbles:true}));
    };
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.startsWith('/settings/models?')) { mc.failedReads++; throw Error('view offline'); }
      if (path === '/api/settings/models/managed' && init?.method === 'POST' && ++mc.writes % 2 === 0)
        throw Object.assign(Error('refused'), { status: 400, code: 'model_provider.settings_invalid' });
      return request(path,init);
    }, request);
    const model = mc.find('[data-managed-model]');
    mc.first = model.value;
    return [...model.options].find(o => o.value !== mc.first).value;
  })()`);
  for (const [index, expression] of ["mc.toggle('[data-managed-enabled]', true)", "mc.toggle('[data-managed-enabled]', false)",
    "mc.toggle('[data-managed-model]', " + JSON.stringify(other) + ")", "mc.toggle('[data-managed-model]', mc.first)"].entries()) {
    await evaluate(expression);
    await waitFor("mc.writes === " + (index + 1) + " && !mc.root.hasAttribute('aria-busy')");
    assert.equal(await evaluate("mc.find('[data-managed-enabled]').checked"), true);
  }
  const { managed } = await web.get<{managed: {active_track: string; selected_model_id: string}}>("/api/settings/models/managed");
  assert.equal(managed.active_track, "managed");
  assert.equal(managed.selected_model_id, other);
  assert.deepEqual(await evaluate("[mc.find('[data-managed-model]').value,mc.failedReads]"), [other, 2]);
});

for (const scenario of ["failed read", "late preference", "interleaved default"] as const) {
  test("judgment write remains scoped to its original panel after " + scenario, async t => {
    const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
    if (!browser) return;
    const service = await startModelStandIn(good, "MOLIS_OK");
    t.after(() => service.close());
    const { evaluate, waitFor, click } = browser;
    await managedProvider(browser, service.baseUrl);
    const pair = await evaluate<string>(`(() => {
      const request = window.molisWorkRequest;
      const form = mc.find('[data-judgment-key]');
      const setup = JSON.parse(form.dataset.judgmentKey);
      mc.gate = Promise.withResolvers();
      mc.posts = [];
      mc.attempts = 0;
      mc.notice = 0;
      window.molisToast = () => mc.notice++;
      window.molisWorkRequest = Object.assign(async (path, init) => {
        if (path.startsWith('/settings/models?') && ++mc.attempts === 1 && ${scenario === "failed read"}) throw Error('offline');
        if (init?.body && (path.startsWith('/api/settings/models/') || path === '/api/settings/model-preferences'))
          mc.posts.push(init.body.key ?? 'provider');
        const response = await request(path, init);
        if (init?.body?.key === 'model.judgment_selection' && ${scenario !== "failed read"}) {
          mc.stored = true;
          await mc.gate.promise;
        }
        return response;
      }, request);
      mc.editKey();
      form.requestSubmit();
      return JSON.stringify([setup.provider_id, setup.model_id]);
    })()`);
    if (scenario === "failed read") {
      await waitFor("mc.attempts === 1 && !mc.key.disabled");
      await evaluate("mc.change('[data-model-default-choice]', JSON.stringify(['track-test','backup']))");
      await waitFor("mc.attempts === 2 && mc.pages.length === 1 && !mc.find('[data-model-default-choice]').disabled");
      await evaluate(`(() => { const marker = document.createComment('away'); mc.root.replaceWith(marker);
        marker.replaceWith(mc.root); mc.bind(); mc.bind(); })()`);
      await waitFor("mc.find('[data-judgment-pick]').value === " + JSON.stringify(pair));
      assert.deepEqual(await evaluate("[!!mc.find('[data-judgment-key]:not([hidden])'), mc.posts]"),
        [false, ["provider", "model.judgment_selection", "model.default_selection"]]);
    } else if (scenario === "interleaved default") {
      await waitFor("mc.stored");
      await evaluate("mc.change('[data-model-default-choice]', JSON.stringify(['track-test','backup']))");
      await waitFor("mc.pages.length === 1 && !mc.find('[data-model-default-choice]').disabled");
      await evaluate("mc.gate.resolve()");
      await waitFor("mc.find('[data-judgment-pick]').value === " + JSON.stringify(pair));
      await evaluate(`(() => { const marker = document.createComment('away'); mc.root.replaceWith(marker);
        marker.replaceWith(mc.root); mc.bind(); mc.bind(); })()`);
      assert.deepEqual(await evaluate("[!!mc.find('[data-judgment-key]:not([hidden])'), mc.posts, mc.pages.length]"),
        [false, ["provider", "model.judgment_selection", "model.default_selection"], 2]);
    } else {
      await waitFor("mc.stored");
      await click('[data-model-provider="track-test"]');
      await waitFor("mc.find('[data-model-detail]') && !mc.root.hasAttribute('aria-busy')");
      await evaluate("mc.detail = mc.find('[data-model-detail]'); mc.gate.resolve()");
      await waitFor("mc.notice === 1");
      assert.deepEqual(await evaluate("[mc.find('[data-model-detail]') === mc.detail, mc.pages.length, mc.posts]"),
        [true, 1, ["provider", "model.judgment_selection"]]);
    }
  });
}

test("a rejected default change restores the last successful write after a failed read", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor, web } = browser;
  await managedProvider(browser, service.baseUrl);
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    mc.defaultChoice = () => mc.find('[data-model-default-choice]');
    mc.setDefault = name => mc.change('[data-model-default-choice]', JSON.stringify(['track-test',name]));
    mc.writes = 0;
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.startsWith('/settings/models?')) { mc.failedRead = true; throw Error('offline'); }
      if (init?.body?.key === 'model.default_selection' && ++mc.writes === 2)
        throw Object.assign(Error('refused'), { status: 400, code: 'settings.invalid' });
      return request(path, init);
    }, request);
    mc.setDefault('backup');
  })()`);
  await waitFor("mc.failedRead && !mc.defaultChoice().disabled");
  await evaluate("mc.setDefault('primary')");
  await waitFor("mc.writes === 2 && !mc.defaultChoice().disabled && !mc.find('[data-model-default-error]').hidden");
  assert.equal(await evaluate("mc.defaultChoice().value"), JSON.stringify(["track-test", "backup"]));
  const prefs = await web.get<{ values: { key: string; value: { model_id?: string } }[] }>("/api/settings/model-preferences");
  assert.equal(prefs.values.find(v => v.key === "model.default_selection")?.value.model_id, "backup");
});

test("a delayed default write reconciles a list replaced by a manual refresh", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor, click, web } = browser;
  await managedProvider(browser, service.baseUrl);
  await evaluate(`(() => {
    mc.gate = Promise.withResolvers();
    mc.writes = 0;
    mc.defaultId = () => JSON.parse(mc.find('[data-model-default-choice]').value)[1];
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (init?.body?.key === 'model.default_selection') {
        mc.writes++;
        await mc.gate.promise;
      }
      return request(path,init);
    }, request);
    mc.change('[data-model-default-choice]', JSON.stringify(['track-test','backup']));
  })()`);
  await waitFor("mc.writes === 1");
  await click("[data-model-refresh]");
  await waitFor("mc.pages.length === 1 && !mc.root.hasAttribute('aria-busy') && mc.defaultId() === 'primary'");
  await evaluate("mc.gate.resolve()");
  await waitFor("mc.pages.length === 2 && mc.defaultId() === 'backup' && !mc.find('[data-model-fallback-choice]').disabled");
  await evaluate("mc.bind(); mc.bind()");
  assert.deepEqual(await evaluate("[mc.defaultId(), mc.writes, mc.pages.length]"), ["backup", 1, 2]);
  const prefs = await web.get<{ values: { key: string; value: { model_id?: string } }[] }>("/api/settings/model-preferences");
  assert.equal(prefs.values.find(v => v.key === "model.default_selection")?.value.model_id, "backup");
});

test("a judgment commit preserves a pending fallback write and a manual balance refresh", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor, web, click } = browser;
  await managedProvider(browser, service.baseUrl);
  await evaluate("mc.reply(0, { available_credits: '500000000' })");
  await click("[data-model-refresh]");
  await waitFor("mc.reads.length === 2 && !mc.root.hasAttribute('aria-busy') && !mc.find('[data-model-fallback-choice]').disabled");
  await evaluate(`(() => {
    const request = window.molisWorkRequest;
    mc.manualCard = mc.card();
    mc.gate = Promise.withResolvers();
    mc.fallbackWrites = 0;
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (init?.body?.key === 'model.fallback_selection') {
        mc.fallbackWrites++;
        await mc.gate.promise;
      }
      const result = await request(path, init);
      if (path.startsWith('/settings/models?')) {
        const html = new DOMParser().parseFromString(result,'text/html');
        const card = html.querySelector('[data-managed-track]');
        delete card.dataset.managedPending;
        card.querySelector('[data-managed-available]').textContent = '5 积分';
        return html.documentElement.outerHTML;
      }
      return result;
    }, request);
    mc.change('[data-model-fallback-choice]', JSON.stringify(['track-test','backup']));
  })()`);
  await waitFor("mc.find('[data-model-fallback-confirm]').open");
  await click('[data-model-fallback-confirm] [value="confirm"]');
  await waitFor("mc.fallbackWrites === 1");
  await evaluate("mc.editKey(); mc.find('[data-judgment-key]').requestSubmit()");
  await waitFor("mc.find('[data-model-provider=typesafe]') && mc.pages.length === 2");
  await evaluate("mc.gate.resolve(); mc.reply(1, {available_credits:'0', output_downgraded:true})");
  await waitFor("!mc.find('[data-model-fallback-choice]').disabled && mc.balance() === '0.00 积分'");
  await evaluate("mc.bind(); mc.bind()");
  const prefs = await web.get<{values: {key: string; value: {model_id?: string}}[]}>("/api/settings/model-preferences");
  assert.equal(prefs.values.find(v => v.key === "model.fallback_selection")?.value.model_id, "backup");
  assert.deepEqual(await evaluate(`[mc.find('[data-model-fallback-choice]').value, mc.fallbackWrites, mc.card() === mc.manualCard,
    mc.balance(), !!mc.find('[data-managed-low-credits]'), mc.reads.map(entry=>entry.query)]`),
    [JSON.stringify(["track-test", "backup"]), 1, true, "0.00 积分", true, ["", "?fresh=1"]]);
});

for (const action of ["confirm", "disable"]) {
  test("a previous fallback receipt cannot override a newer " + action, async t => {
    const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
    if (!browser) return;
    const service = await startModelStandIn(good, "MOLIS_OK");
    t.after(() => service.close());
    const { evaluate, waitFor, web, click } = browser;
    await managedProvider(browser, service.baseUrl, true);
    await waitFor("!mc.find('[data-model-fallback-choice]').disabled");
    await evaluate(`(() => {
      mc.post = []; mc.first = Promise.withResolvers(); mc.second = Promise.withResolvers();
      mc.extraReads = 0;
      mc.fallback = () => mc.find('[data-model-fallback-choice]');
      mc.dialog = () => mc.find('[data-model-fallback-confirm]');
      const request = window.molisWorkRequest;
      window.molisWorkRequest = Object.assign(async (path, init) => {
        if (init?.body?.key === 'model.fallback_selection') {
          mc.post.push(init.body.change.set.model_id ?? null);
          if (mc.post.length === 2) await mc.second.promise;
          const result = await request(path, init);
          if (mc.post.length === 1) {
            mc.persisted = true;
            await mc.first.promise;
            mc.returned = true;
          }
          return result;
        }
        if (path === '/api/settings/model-preferences' && mc.returned) mc.extraReads++;
        return request(path, init);
      }, request);
      mc.change('[data-model-fallback-choice]', JSON.stringify(['track-test','backup']));
    })()`);
    const confirm = '[data-model-fallback-confirm] [value="confirm"]';
    await click(confirm);
    await waitFor("mc.persisted");
    await click("[data-model-refresh]");
    await waitFor("mc.pages.length === 1 && !mc.root.hasAttribute('aria-busy') && !mc.fallback().disabled && mc.fallback().value.includes('backup')");
    const model = action === "confirm" ? "third" : null;
    const expected = model ? JSON.stringify(["track-test", model]) : "";
    await evaluate("mc.change('[data-model-fallback-choice]', " + JSON.stringify(expected) + ")");
    await waitFor(model ? "mc.dialog().open" : "mc.post.length === 2");
    await evaluate("mc.first.resolve()");
    await waitFor("mc.returned");
    if (model) {
      assert.equal(await evaluate("mc.find('[data-model-fallback-backup-name]').textContent === mc.fallback().selectedOptions[0].textContent"), true);
      await click(confirm);
    }
    await evaluate("mc.second.resolve()");
    await waitFor("mc.post.length === 2 && !mc.fallback().disabled");
    await evaluate("mc.bind()");
    assert.equal(await evaluate("mc.extraReads"), 0);
    assert.deepEqual(await evaluate("[mc.post, mc.fallback().value]"), [["backup", model], expected]);
    const result = await web.get<{values: {key: string; value: {model_id?: string}}[]}>("/api/settings/model-preferences");
    assert.equal(result.values.find(v => v.key === "model.fallback_selection")!.value.model_id ?? null, model);
  });
}

test("a judgment commit reconciles another tab's track and model without losing a balance read", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  useOfflineModelAccount(t, browser.homeDirectory);
  const service = await startModelStandIn(good, "MOLIS_OK");
  t.after(() => service.close());
  const { evaluate, waitFor, web } = browser;
  await managedProvider(browser, service.baseUrl);
  const model = await evaluate(`(() => {
    mc.initialCard = mc.card();
    const select = mc.find('[data-managed-model]');
    return [...select.options].find(o => o.value !== select.value).value;
  })()`);
  await web.post("/api/settings/models/managed", { active_track: "managed", model_id: model });
  await evaluate("mc.editKey(); mc.find('[data-judgment-key]').requestSubmit()");
  await waitFor("mc.find('[data-model-provider=typesafe]') && !mc.find('[data-model-fallback-choice]')");
  await evaluate("mc.reply(0, {available_credits:'0'})");
  await waitFor("mc.balance() === '0.00 积分'");
  await evaluate("mc.bind()");
  assert.deepEqual(await evaluate(`[mc.find('[data-managed-enabled]').checked, mc.find('[data-managed-enabled]').defaultChecked,
    mc.find('[data-managed-model]').value, mc.find('[data-managed-model]').selectedOptions[0].defaultSelected,
    !!mc.find('[data-model-default-choice]'), mc.card() === mc.initialCard, mc.reads.length]`),
  [true, true, model, true, false, true, 1]);
});

for (const scenario of ["normal", "after connection recovery", "during managed recovery", "with detached refusal"]) {
  const offline = scenario.includes("recovery");
  const concurrent = scenario === "during managed recovery";
  const refused = scenario === "with detached refusal";
  test("fallback writes with reversed persistence and receipts reconcile the stored choice" + " " + scenario, async t => {
    const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
    if (!browser) return;
    if (concurrent) useOfflineModelAccount(t, browser.homeDirectory);
    const service = await startModelStandIn(good, "MOLIS_OK");
    t.after(() => service.close());
    const { evaluate, waitFor, web, click } = browser;
    await managedProvider(browser, service.baseUrl, true);
    const confirm = '[data-model-fallback-confirm] [value="confirm"]';
    await evaluate(`(() => {
      mc.field = () => mc.find('[data-model-fallback-choice]');
      mc.select = id => mc.change('[data-model-fallback-choice]', id ? JSON.stringify(['track-test',id]) : '');
      mc.offline = ${offline};
      mc.reconciliation = 0;
      mc.writes = 0;
      mc.pendingSend = Promise.withResolvers();
      mc.pendingReply = Promise.withResolvers();
      mc.managedReply = Promise.withResolvers();
      mc.detach = () => { mc.marker = document.createComment('panel'); mc.root.replaceWith(mc.marker); };
      const request = window.molisWorkRequest;
      window.molisWorkRequest = Object.assign(async (path, init) => {
        if (path === '/api/settings/models/managed' && init?.method === 'POST') {
          const result = await request(path, init);
          mc.trackWritten = true;
          await mc.managedReply.promise;
          return result;
        }
        if (init?.body?.key !== 'model.fallback_selection') {
          if (path === '/api/settings/model-preferences' && init?.method === 'GET' && mc.committed) {
            mc.reconciliation++;
            if (mc.offline) throw Object.assign(Error('offline'), { status: 0, code: 'ui_host.unavailable' });
          }
          return request(path,init);
        }
        mc.writes++;
        if (mc.refuse) throw Object.assign(Error('refused'), {status:400, code:'model_provider.settings_invalid'});
        const id = init.body.change.set.model_id;
        if (id === 'third') {
          mc.started = true;
          await mc.pendingSend.promise;
          try {
            const result = await request(path, init);
            mc.committed = true;
            return result;
          } catch (error) {
            mc.rejected = error.status;
            throw error;
          }
        }
        if (!id && ${refused}) {
          mc.cleared = true;
          await mc.pendingReply.promise;
          throw Object.assign(Error('refused'), {status:400, code:'model_provider.settings_invalid'});
        }
        const result = await request(path, init);
        if (!id) {
          mc.cleared = true;
          await mc.pendingReply.promise;
        }
        return result;
      }, request);
    })()`);
    await waitFor("!mc.field().disabled");
    await evaluate("mc.select('backup')");
    await click(confirm);
    await waitFor("!mc.field().disabled && mc.field().value.includes('backup')");
    await evaluate("mc.select('third')");
    await click(confirm);
    await waitFor("mc.started");
    await click("[data-model-refresh]");
    await waitFor("mc.pages.length === 1 && !mc.root.hasAttribute('aria-busy') && !mc.field().disabled && mc.field().value.includes('backup')");
    await evaluate("mc.select(null)");
    await waitFor("mc.cleared");
    if (refused) await evaluate("mc.detach()");
    await evaluate("mc.pendingSend.resolve()");
    await waitFor("mc.committed || mc.rejected");
    if (offline) await evaluate("mc.editKey()");
    await evaluate("mc.pendingReply.resolve()");
    if (offline) {
      await waitFor("mc.reconciliation === 1 && !mc.find('[data-model-fallback-error]').hidden && mc.field().disabled");
      if (concurrent) {
        await evaluate(`(() => {
          const model = mc.find('[data-managed-model]');
          mc.change('[data-managed-model]', [...model.options].find(o => o.value !== model.value).value);
        })()`);
        await waitFor("mc.trackWritten");
      }
      await evaluate("mc.detach()");
      if (concurrent) {
        await evaluate("mc.managedReply.resolve()");
        await waitFor("!mc.root.hasAttribute('aria-busy')");
      }
      await evaluate("mc.offline = false; mc.marker.replaceWith(mc.root); mc.bind(); mc.bind()");
      assert.equal(await evaluate("mc.reconciliation"), 2);
      await waitFor("!mc.root.hasAttribute('aria-busy') && !mc.field().disabled && mc.find('[data-model-fallback-error]').hidden");
      assert.equal(await evaluate("mc.field().value"), JSON.stringify(["track-test", "third"]));
      await evaluate("mc.refuse = true; mc.select(null)");
      await waitFor("mc.writes === 4 && !mc.find('[data-model-fallback-error]').hidden");
    }
    await waitFor("!mc.field().disabled");
    if (refused) {
      await evaluate("mc.marker.replaceWith(mc.root); mc.bind(); mc.bind()");
      assert.equal(await evaluate("!mc.find('[data-model-fallback-error]').hidden && !!mc.find('[data-model-fallback-error]').textContent"), true);
    }
    const result = await web.get<{values: {key: string; value: {model_id?: string}}[]}>("/api/settings/model-preferences");
    const id = result.values.find(v => v.key === "model.fallback_selection")!.value.model_id;
    assert.equal(await evaluate("mc.committed"), true);
    assert.equal(id, "third");
    await evaluate("mc.bind()");
    assert.equal(await evaluate("mc.field().value"), id ? JSON.stringify(["track-test", id]) : "");
    assert.deepEqual(await evaluate("[mc.reconciliation, mc.writes]"), offline ? [2, 4] : [1, 3]);
    if (offline) assert.deepEqual(await evaluate("mc.editState().slice(0,3)"), [true, "unsubmitted", "typesafe"]);
  });
}

for (const failPage of [false, true]) {
  test("a recovered fallback waits for manual page refresh " + (failPage ? "failure" : "replacement"), async t => {
    const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
    if (!browser) return;
    const service = await startModelStandIn(good, "MOLIS_OK");
    t.after(() => service.close());
    const { evaluate, waitFor, web, click } = browser;
    await managedProvider(browser, service.baseUrl, true);
    await waitFor("!mc.find('[data-model-fallback-choice]').disabled");
    await evaluate(`mc.field = () => mc.find('[data-model-fallback-choice]');
      mc.select = id => mc.change('[data-model-fallback-choice]', id ? JSON.stringify(['track-test',id]) : '');
      mc.select('third')`);
    await click('[data-model-fallback-confirm] [value="confirm"]');
    await waitFor("!mc.field().disabled && mc.field().value.includes('third')");
    await evaluate(`(() => {
      mc.gets = 0;
      mc.posts = [];
      const request = window.molisWorkRequest;
      window.molisWorkRequest = Object.assign(async (path, init) => {
        if (init?.body?.key === 'model.fallback_selection') {
          mc.posts.push(init.body.change.set);
          throw Object.assign(Error('refused'), { status: 400, code: 'model_provider.settings_invalid' });
        }
        if (path === '/api/settings/model-preferences' && init?.method === 'GET' && ++mc.gets === 1)
          throw Object.assign(Error('offline'), { status: 0, code: 'ui_host.unavailable' });
        const result = await request(path, init);
        if (path.startsWith('/settings/models?') && mc.pages.length === 2 && ${failPage})
          throw Object.assign(Error('offline'), { status: 0, code: 'ui_host.unavailable' });
        return result;
      }, request);
    })()`);
    await click("[data-model-refresh]");
    await waitFor("mc.gets === 1 && !mc.find('[data-model-fallback-error]').hidden && mc.field().disabled");
    await evaluate("mc.hold = Promise.withResolvers(); void 0");
    await click("[data-model-refresh]");
    await waitFor("mc.pages.length === 2 && mc.root.hasAttribute('aria-busy')");
    await evaluate("mc.marker = document.createComment('panel'); mc.root.replaceWith(mc.marker)");
    await evaluate("mc.marker.replaceWith(mc.root); mc.bind(); mc.bind()");
    await waitFor("mc.gets === 2 && mc.field().value.includes('third')");
    assert.deepEqual(await evaluate("[mc.field().disabled, mc.posts.length]"), [true, 0]);
    await evaluate("mc.hold.resolve(); delete mc.hold");
    await waitFor("!mc.root.hasAttribute('aria-busy') && !mc.field().disabled && mc.field().value.includes('third')");
    await evaluate("mc.select(null)");
    await waitFor("mc.posts.length === 1 && !mc.field().disabled && !mc.find('[data-model-fallback-error]').hidden");
    const result = await web.get<{values: {key: string; value: {model_id?: string}}[]}>("/api/settings/model-preferences");
    assert.equal(result.values.find(v => v.key === "model.fallback_selection")!.value.model_id, "third");
    assert.deepEqual(await evaluate("[mc.posts, mc.gets, mc.field().value]"),
      [[{}], failPage ? 2 : 3, JSON.stringify(["track-test", "third"])]);
  });
}
