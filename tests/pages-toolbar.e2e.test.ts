import assert from "node:assert/strict";
import test from "node:test";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { enablePersonalPlugin, openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { widenSidePanel } from "./fixtures/side-panel-width.js";

const chrome = sharedGoalChrome();
const id = builtinPluginUuid("pages");
const located = "document.querySelector('.placement-bar[data-kind]')?.checkVisibility() && !document.querySelector('.placement-read-error')";
const buttons = ["back", "compare-versions", "comments-open", "star-editor", "more"].map(key => `[data-pages-${key}]`);

test("Pages keeps the document controls operable across splits while saving, with comments and two fixed versions", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!browser) return;
  const { command, sessionId, origin, web } = browser;
  await enablePersonalPlugin(web, id);
  const page = await pluginFrameBrowser(t, browser, id);
  const comments = await pluginFrameBrowser(t, browser, id, `iframe[data-side-frame][src*="/side/${id}/comments"]`);
  const path = `/projects/personal/api/plugins/${id}/pages`;
  const title = "春季刊选题会 · 城市街道与公共空间的变化 · 采访安排和摄影清单";
  const { document: doc } = await web.post<{ document: { id: string } }>(path, { title, markdown: "旧车站" });
  const endpoint = path + "/" + doc.id;
  await web.post(endpoint + "/pin", {});
  await web.post(endpoint, { title: title + "（第二版）" });
  await web.post(endpoint + "/pin", {});
  await browser.setViewport(1540, 970);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/personal/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
  await page.waitFor(located);
  await page.waitFor("document.querySelector('[data-pages-compare-versions]')?.checkVisibility()");
  await browser.click("[data-layout-open]");
  await browser.click('[data-layout-split="right"]');
  await browser.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  await page.point("[data-pages-comments-open]");
  await page.waitFor(`(() => {
    const tip = document.querySelector('.craft-tip[data-shown]');
    const button = document.querySelector('[data-pages-comments-open]');
    if (!tip?.checkVisibility({ visibilityProperty: true }) || tip.textContent !== button.ariaLabel) return false;
    const box = tip.getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= button.getBoundingClientRect().bottom && box.bottom <= innerHeight;
  })()`);
  await page.click("[data-pages-comments-open]");
  await comments.waitFor(`document.querySelector('[data-comment-title]')?.textContent.includes(${JSON.stringify(title)})`);
  const panelWidth = await browser.evaluate<number>(widenSidePanel);
  await comments.waitFor(`Math.abs(innerWidth - ${panelWidth}) <= 2`);
  await page.waitFor("innerWidth < 650");
  const positions = `${JSON.stringify(buttons)}.map(s => { const { x, y } = document.querySelector(s).getBoundingClientRect(); return [x, y]; })`;
  const initial = await page.evaluate(positions);
  // Hold the real write so even the narrowest split has to accommodate a live save status.
  await browser.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (new URL(input.url || input, location.href).pathname === ${JSON.stringify(endpoint)} && init?.method === "POST") {
        window.fetch = send;
        await new Promise(resolve => { window.releaseSave = resolve; });
      }
      return send(input, init);
    };
  })()`);
  await page.click("[data-pages-title]");
  await command("Input.insertText", { text: "终稿" }, sessionId);
  try {
    await browser.waitFor("typeof window.releaseSave === 'function'");
    await page.waitFor("document.querySelector('[data-pages-editor-status]')?.dataset.mwState === 'saving'");
    assert.deepEqual(await page.evaluate(positions), initial);
    for (const [width, min, max] of [[1540, 540, 650], [1160, 360, 430], [960, 290, 350], [2048, 780, 930]] as const) {
      await browser.setViewport(width, 970);
      await page.waitFor(`innerWidth >= ${min} && innerWidth <= ${max}`);
      await page.waitFor(located);
      const geometry = await page.evaluate(`(() => {
        const controls = ${JSON.stringify(buttons)}.map(s => document.querySelector(s));
        const compact = innerWidth <= 640;
        const visible = controls.filter(el => el.checkVisibility());
        const expected = controls.filter(el => !compact || !el.matches('[data-pages-compare-versions], [data-pages-star-editor]'));
        const boxes = visible.map(el => el.getBoundingClientRect());
        const status = document.querySelector('[data-pages-editor-status]');
        const place = document.querySelector('.placement-bar-where');
        const bar = document.querySelector('.plugin-stage-detail-bar');
        const readable = el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1;
        const rects = [...boxes, status.getBoundingClientRect(), document.querySelector('[data-placement-slot]').getBoundingClientRect()];
        return {
          aligned: visible.length === expected.length && expected.every(el => visible.includes(el)) &&
            boxes.every(r => r.width >= 28 && r.height === 28 && r.y === boxes[0].y),
          fits: bar.scrollWidth <= bar.clientWidth + 1 && readable(status) && readable(place),
          separate: rects.every((a, i) => rects.slice(i + 1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)),
          reachable: boxes.every((r, i) => visible[i].contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
        };
      })()`);
      assert.deepEqual(geometry, { aligned: true, fits: true, separate: true, reachable: true }, `workbench width ${width}`);
      if (await page.evaluate("innerWidth <= 640")) {
        await page.click("[data-pages-more]");
        await page.waitFor(`["[data-pages-star-menu]", "[data-pages-compare-menu]"].every(s => {
          const el = document.querySelector(s);
          if (!el?.checkVisibility()) return false;
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })`);
        await page.click("[data-pages-more]");
      }
    }
  } finally {
    await browser.evaluate("window.releaseSave?.()");
  }
  await page.waitFor("[undefined, 'saved'].includes(document.querySelector('[data-pages-editor-status]').dataset.mwState)");
  const saved = await web.get<{ document: { title: string } }>(endpoint);
  assert.ok(saved.document.title.includes("终稿"));
  await browser.setViewport(1160, 410);
  await page.waitFor("innerWidth < 430 && innerHeight < 310");
  await page.click("[data-pages-more]");
  await page.click("[data-pages-star-menu]");
  await page.waitFor("document.querySelector('[data-pages-star-editor]').ariaPressed === 'true'");
  await page.click("[data-pages-more]");
  await page.waitFor("document.querySelector('[data-pages-more-menu] [data-pages-delete]')?.checkVisibility()");
  await page.evaluate(`(async () => {
    const menu = document.querySelector('[data-pages-more-menu]');
    await Promise.allSettled(menu.getAnimations().map(animation => animation.finished));
    menu.scrollTo({ top: menu.scrollHeight, behavior: 'instant' });
    return true;
  })()`);
  const landing = await page.evaluate<{ visible: boolean; reachable: boolean }>(`(() => {
    const menu = document.querySelector('[data-pages-more-menu]');
    const last = menu.querySelector('[data-pages-delete]');
    const box = last.getBoundingClientRect();
    const bounds = menu.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      visible: box.top >= Math.max(0, bounds.top) && box.bottom <= Math.min(innerHeight, bounds.bottom),
      reachable: last.contains(hit),
      viewport: innerHeight, menu: [bounds.top, bounds.bottom], item: [box.top, box.bottom], hit: hit?.className
    };
  })()`);
  assert.ok(landing.visible && landing.reachable, JSON.stringify(landing));
  await page.point("[data-pages-more-menu] [data-pages-delete]");
});

test("Pages turns through the filtered list in order, saves the document left behind and restores the filter", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!browser) return;
  const { command, sessionId, projectId, origin, web } = browser;
  const page = await pluginFrameBrowser(t, browser, id);
  const path = `/projects/${projectId}/api/plugins/${id}/pages`;
  for (const title of ["收货清单", "运输报价", "收货流程", "收货单据"]) await web.post(path, { title, markdown: title });
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}` }, sessionId));
  const rows = "document.querySelectorAll('button[data-page-id]')";
  await page.waitFor(`${rows}.length === 4`);
  await page.click("[data-pages-search]");
  await command("Input.insertText", { text: "收货" }, sessionId);
  await page.waitFor(`${rows}.length === 3`);
  const ordered = await page.evaluate<string[]>(`[...${rows}].map(row => row.dataset.pageId)`);
  const selected = "document.querySelector('[data-pages-switch]').value";
  await page.click(`button[data-page-id="${ordered[1]}"]`);
  await page.waitFor(`${selected} === "${ordered[1]}"`);
  await page.click("[data-pages-title]");
  await page.evaluate("document.querySelector('[data-pages-title]').select()");
  await command("Input.insertText", { text: "收货确认稿" }, sessionId);
  await page.click("[data-pages-next]");
  await page.waitFor(`${selected} === "${ordered[2]}" && document.querySelector('[data-pages-next]').disabled`);
  assert.equal((await web.get<{ document: { title: string } }>(path + "/" + ordered[1])).document.title, "收货确认稿");
  await page.click("[data-pages-prev]");
  await page.waitFor("document.querySelector('[data-pages-title]').value === '收货确认稿'");
  await page.evaluate(`{ const jump = document.querySelector('[data-pages-switch]'); jump.value = "${ordered[0]}"; jump.dispatchEvent(new Event('change', { bubbles: true })); }`);
  await page.waitFor(`${selected} === "${ordered[0]}" && document.querySelector('[data-pages-prev]').disabled`);
  await page.click("[data-pages-back]");
  await page.waitFor(`${rows}[0]?.checkVisibility() && ${rows}.length === 3`);
  assert.equal(await page.evaluate("document.querySelector('[data-pages-search]').value"), "收货");
});

test("Pages touch targets include version actions, save retry and list controls on wide and narrow screens", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!browser) return;
  const { command, sessionId, origin, projectId, web } = browser;
  const page = await pluginFrameBrowser(t, browser, id);
  const path = `/projects/${projectId}/api/plugins/${id}/pages`;
  const { document: doc } = await web.post<{ document: { id: string } }>(path, { title: "取材計画", markdown: "駅前" });
  const endpoint = path + "/" + doc.id;
  await web.post(endpoint + "/pin", {});
  const next = `/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}`;
  await browser.setViewport(840, 820);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=ja&next=${encodeURIComponent(next)}` }, sessionId));
  await page.waitFor(located);
  await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
  // Apply touch emulation to the isolated plugin frame target too so OOPIF Linux Chromium reports `(pointer: coarse)`.
  await page.frameCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.waitFor("matchMedia('(pointer: coarse)').matches && innerWidth > 760");
  const checkTargets = async (selectors: string[]) => {
    const issues = await page.evaluate(`${JSON.stringify(selectors)}.flatMap(selector => {
      const el = document.querySelector(selector);
      if (!el?.checkVisibility()) return [selector + ' missing'];
      const { x, y, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return width >= 44 && height >= 44 && x >= 0 && x + width <= innerWidth && el.contains(hit)
        ? [] : [{ selector, x, y, width, height }];
    })`);
    assert.deepEqual(issues, []);
  };
  // Fail only the first save. The retry must actually persist the draft.
  await browser.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (init?.method !== "POST" || new URL(input.url || input, location.href).pathname !== ${JSON.stringify(endpoint)}) return send(input, init);
      window.fetch = send;
      return Promise.resolve(Response.json({ error: 'test write unavailable' }, { status: 503 }));
    };
  })()`);
  await page.click("[data-pages-title]");
  await command("Input.insertText", { text: "改訂" }, sessionId);
  await page.waitFor("document.querySelector('[data-save-retry]')?.checkVisibility()");
  await page.waitFor(located);
  await checkTargets(["[data-pages-artifact-bar]", "[data-save-retry]", ".placement-bar", "[data-pages-more]"]);
  await page.click("[data-save-retry]");
  await page.waitFor("document.querySelector('[data-pages-editor-status]')?.dataset.mwState === 'saved'");
  assert.ok((await web.get<{ document: { title: string } }>(endpoint)).document.title.includes("改訂"));
  await page.click("[data-pages-back]");
  await page.waitFor("document.querySelector('#pages-page-more-button')?.checkVisibility()");
  const controls = ["[data-pages-new]", "[data-pages-create-more]", "#pages-page-more-button"];
  await checkTargets(controls);
  await browser.setViewport(340, 820);
  await page.waitFor("innerWidth <= 340 && matchMedia('(pointer: coarse)').matches");
  await checkTargets(controls);
});

test("an enabled project link has no denial hint and offers the other project while keeping its source", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!browser) return;
  const { command, sessionId, origin, projectId, web } = browser;
  const target = await createProject(web, "Exhibition");
  const page = await pluginFrameBrowser(t, browser, id);
  const { document: doc } = await web.post<{ document: { id: string } }>(`/projects/${projectId}/api/plugins/${id}/pages`, { title: "Panels", markdown: "38 panels" });
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
  await page.waitFor(located);
  await page.click(".placement-bar");
  const link = '[data-placement-action="use-in-project"]';
  await browser.waitFor(`document.querySelector('${link}:enabled')?.checkVisibility()`);
  assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('.placement-panel-actions button:enabled[title]')].map(b => b.title)`), []);
  const source = await browser.evaluate<string>("document.querySelector('.placement-panel dd').textContent");
  assert.ok(source);
  await browser.click(link);
  await browser.waitFor("document.querySelector('dialog.placement-dialog[open]')?.checkVisibility()");
  assert.equal(await browser.evaluate("document.querySelector('dialog.placement-dialog input[name=project]:checked').value"), target.project_id);
  assert.ok((await browser.evaluate<string>("document.querySelector('dialog.placement-dialog').innerText")).includes(source));
  await browser.click("[data-placement-confirm]");
  await browser.waitFor("!document.querySelector('dialog.placement-dialog[open]')");
  await page.click(".placement-bar");
  await browser.waitFor("document.querySelector('.placement-panel')?.innerText.includes('Exhibition')");
  assert.equal(await browser.evaluate("document.querySelector('.placement-panel dd').textContent"), source);
});

test("a rejected Pages location can be retried under the same grant, and a late rejection cannot replace a newer result", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!browser) return;
  const { command, sessionId, origin, projectId, web } = browser;
  const page = await pluginFrameBrowser(t, browser, id);
  const { document: doc } = await web.post<{ document: { id: string } }>(`/projects/${projectId}/api/plugins/${id}/pages`, { title: "位置读取", markdown: "仍能阅读" });
  await browser.setViewport(620, 760);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
  await page.waitFor(located);
  const location = await page.evaluate("document.querySelector('.placement-bar-where').textContent");
  // Have the real Host refuse an out-of-partition object. Hold the second refusal until a subsequent refresh has succeeded.
  await browser.evaluate(`(() => {
    const send = window.fetch.bind(window), results = window.locationReads = [];
    const pageId = document.querySelector('iframe[data-plugin-frame="${id}"]').closest('[data-plugin-page]').dataset.pluginPage;
    window.fetch = async (input, init) => {
      if (!new URL(input.url || input, location.href).pathname.endsWith('/api/placement/describe')) return send(input, init);
      const body = JSON.parse(init.body);
      if (body.object.id !== ${JSON.stringify(doc.id)}) return send(input, init);
      const wait = window.rejectLocation === "hold";
      if (window.rejectLocation) body.object.project_id = "personal";
      window.rejectLocation = false;
      const response = await send(input, { ...init, body: JSON.stringify(body) });
      results.push([response.status, Boolean(pageId) && new Headers(init.headers).get("x-molis-plugin-page") === pageId]);
      if (wait) {
        const denial = await response.text();
        await new Promise(resolve => { window.releaseDenied = resolve; });
        return new Response(denial, { status: response.status });
      }
      return response;
    };
  })()`);
  const refresh = (mode: "hold" | "reject" | false) => browser.evaluate(
    `window.rejectLocation = ${JSON.stringify(mode)}; window.dispatchEvent(new CustomEvent("molis:assistant-effect"))`);
  await refresh("reject");
  await page.waitFor("document.querySelector('.placement-read-error')?.checkVisibility()");
  assert.equal(await page.evaluate(`(() => {
    const retry = document.querySelector('.placement-bar').getBoundingClientRect();
    const note = document.querySelector('.placement-read-error');
    return note.textContent.length > 0 && note.scrollWidth <= note.clientWidth + 1 &&
      Math.min(note.getBoundingClientRect().top, retry.top) >= document.querySelector('[data-pages-more]').getBoundingClientRect().bottom;
  })()`), true);
  await page.click(".placement-bar");
  await page.waitFor(located);
  assert.deepEqual(await browser.evaluate("window.locationReads"), [[403, true], [200, true]]);
  await refresh("hold");
  await browser.waitFor("typeof window.releaseDenied === 'function'");
  await page.waitFor("!document.querySelector('.placement-bar[data-kind]')");
  await refresh(false);
  await page.waitFor(located);
  await browser.evaluate("window.releaseDenied(); new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  assert.deepEqual(await browser.evaluate("window.locationReads"), [[403, true], [200, true], [403, true], [200, true]]);
  assert.deepEqual(await page.evaluate("[document.querySelector('.placement-bar-where')?.textContent, !!document.querySelector('.placement-read-error')]"), [location, false]);
});
