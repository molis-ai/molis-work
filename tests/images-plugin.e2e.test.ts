import assert from "node:assert/strict";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { httpsImageProvider, pickImageAccountOnCard } from "./fixtures/https-image-provider.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openImagesDatabase } from "./fixtures/plugin-home-stores.js";
import { BODY_LEAST, STEADY_MS } from "./fixtures/steady-press.js";

// The compose form is open over the whole Images page (36A-3: the history is the page behind it), so the services are
// opened from its own bar; the history's own key is only there while no service is connected and nothing is open.
const SERVICES = ".plugin-stage-detail-bar [data-images-connections]";

/** Decision 98: generating needs a keyed account the person picks on the connection card. Made before the page opens, picked after the service is saved. */
function imageAccount(homeDirectory: string): string {
  return withConnectorConnections(homeDirectory, store => store.createToken({ serviceId: "image-api", displayName: "图片测试账号", token: "fixture-image-key" })).connection_id;
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

test("S11/S12 Images opens an older job directly, pages the history and removes only the job deleted from outside the frame", async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["images"] });
  if (!browser) return;
  const { homeDirectory, projectId, origin, command, sessionId, navigate } = browser;
  assert.ok(projectId);
  const ids = Array.from({ length: 34 }, (_, i) => `history-${i}`);
  const db = openImagesDatabase(homeDirectory, projectId);
  try {
    const insert = db.prepare(`INSERT INTO jobs
      (id, request_id, input_hash, connection_id, connection_name, api_format, model, prompt, size, aspect_ratio, status, images_json, error, created_at, finished_at)
      VALUES (?, ?, 'hash', '', '', 'openai-images', 'saved', ?, '', '', 'failed', '[]', 'fixture', ?, ?)`);
    for (const [i, id] of ids.entries()) {
      const at = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
      insert.run(id, id, `Drawing ${id}`, at, at);
    }
  } finally { db.close(); }
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "images");
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await browser.click('[data-plugin-strip] [data-plugin-id="images"]');
  await waitFor("document.querySelector('[data-images-older]')?.hidden === false");
  assert.equal(await evaluate("!!document.querySelector('[data-images-job=history-0]')"), false);
  await evaluate(`document.querySelector('[data-images=workbench]').dispatchEvent(new CustomEvent('molis-work:select-item', { bubbles: true, cancelable: true, detail: { itemId: 'history-0' } }))`);
  await waitFor("document.querySelector('.images-result-prompt')?.textContent === 'Drawing history-0'");
  await click("[data-images-back]");
  await click("[data-images-older]");
  await waitFor("document.querySelector('[data-images-older]').hidden && document.querySelector('[data-images-job=history-0]')");
  const rows = "[...document.querySelectorAll('[data-images-job]')].map(row => row.dataset.imagesJob)";
  assert.deepEqual(await evaluate(rows), [...ids].reverse());
  await evaluate(`(() => {
    window.retainedImageRow = document.querySelector('[data-images-job=history-0]');
    const request = window.molisWorkRequest;
    window.imageReads = [];
    window.molisWorkRequest = (path, options) => {
      if (options.method === "GET") window.imageReads.push(path);
      return request(path, options);
    };
  })()`);
  // A different client submits the command, so the frame receives the real invalidation.
  const path = `/projects/${projectId}/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94/jobs/history-1`;
  assert.deepEqual(await browser.web.delete(path), { deleted: true });
  // The deleted job can no longer be read, so the Host cannot vouch for it as a subject: the frame hears a change to its whole
  // directory and reads its open history again, keeping the rows that did not change.
  await waitFor("window.imageReads.some(path => /\\/jobs\\?/u.test(path))");
  await waitFor("!document.querySelector('[data-images-job=history-1]')");
  assert.deepEqual(await evaluate(rows), ids.filter(id => id !== "history-1").reverse());
  assert.equal(await evaluate("window.retainedImageRow === document.querySelector('[data-images-job=history-0]')"), true);
});

test("图片完整HTTPS链路：配置、本地生成、刷新、下载、失败后复用、窄屏", {timeout: 90_000}, async (t) => {
  let calls = 0;
  const provider = await httpsImageProvider(t, async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    calls++;
    assert.equal(request.url, "/v1/images/generations");
    const body = JSON.parse(raw);
    response.writeHead(body.prompt === "故障验证" ? 429 : 200, {"content-type":"application/json"});
    response.end(JSON.stringify(body.prompt === "故障验证" ? {error:{message:"fixture"}} : {data:[{b64_json:PNG}]}));
  });
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, navigate, reloadPage, origin, projectId, homeDirectory } = browser;
  const account = imageAccount(homeDirectory);
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "images");
  await command("Emulation.setDeviceMetricsOverride", {width:1360,height:960,deviceScaleFactor:1,mobile:false},sessionId);
  await navigate(() => command("Page.navigate", {url:`${origin}/projects/${projectId}/`},sessionId,20_000));
  await browser.waitFor("document.querySelector('[data-plugin-strip] [data-plugin-id=images]')");
  await browser.click('[data-plugin-strip] [data-plugin-id="images"]');
  await browser.waitFor("document.body.dataset.desktopSurface === 'images'");
  await waitFor("document.querySelector('[data-images-new]')");
  await click('[data-images-new]');
  await click(SERVICES);
  await waitFor("document.querySelector('[data-images-dialog]').open");
  await click('[data-images-preset="custom"]');
  await evaluate(`(() => {
    document.querySelector('[data-images-connection-name]').value='本地链路验证';
    document.querySelector('[data-images-connection-url]').value='${provider.origin}/v1';
    document.querySelector('[data-images-connection-model]').value='fixture-image';
  })()`);
  await click('[data-images-save-connection]');
  await waitFor("(document.querySelector('[data-images-saved-connections]')?.textContent || '').includes('本地链路验证')");
  await waitFor("!document.querySelector('[data-images-dialog]').open");
  await pickImageAccountOnCard(browser, { evaluate, waitFor }, account);
  const prompt = async (value: string) => evaluate(`(() => {const e=document.querySelector('[data-images-prompt]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await prompt("一张用于验证保存和下载的图片");
  await click('[data-images-generate]');
  await waitFor("document.querySelector('[data-images-result] img')?.complete && document.querySelector('[data-images-result] img')?.naturalWidth > 0",12_000);
  assert.equal(calls,1);
  const download = await evaluate<string>("document.querySelector('[data-images-result] a[download]').getAttribute('href')");
  const url = new URL(download.split("?")[0]!, origin).href;
  const bytes = Buffer.from(await (await fetch(url+"?download=1")).arrayBuffer());
  assert.deepEqual(bytes,Buffer.from(PNG,"base64"));
  await command('Network.enable', {}, sessionId);
  await command('Network.setBlockedURLs', { urls: [url] }, sessionId);
  await reloadPage();
  if(await browser.evaluate("document.body.dataset.desktopSurface") !== "images") await browser.click('[data-plugin-strip] [data-plugin-id="images"]');
  await waitFor("document.querySelectorAll('[data-images-job]').length > 0 || document.querySelectorAll('[data-images-id]').length > 0 || document.querySelectorAll('.images-history-row').length > 0");
  await click('.images-history-row');
  await waitFor("document.querySelector('[data-images-result]')?.textContent.includes('图片暂时无法读取')");
  await command('Network.setBlockedURLs', { urls: [] }, sessionId);
  await click('.plugin-stage-detail-bar [data-images-refresh]');
  await waitFor("document.querySelector('[data-images-result] img')?.naturalWidth > 0");
  assert.equal(calls,1,"刷新或重新打开不会调用厂商");
  await click('[data-images-new]');
  await prompt("故障验证");
  await click('[data-images-generate]');
  await waitFor("(document.querySelector('[data-images-result]')?.textContent || '').includes('429')",12_000);
  assert.equal(calls,2);
  await click('[data-images-delete-job]');
  await click('[data-page-dialog=confirm] button[type=submit]');
  await waitFor("document.querySelectorAll('.images-history-row').length === 1");
  await click('.images-history-row');
  await click('[data-images-delete-job]');
  await click('[data-page-dialog=confirm] button[type=submit]');
  await waitFor("document.querySelectorAll('.images-history-row').length === 0");
  await click(SERVICES);
  await click('[data-images-delete-connection]');
  await click('[data-page-dialog=confirm] button[type=submit]');
  await waitFor("document.querySelectorAll('[data-images-edit-connection]').length === 0");
  assert.equal(calls,2,"删除本机记录和连接不会再次调用厂商");
  await click('[data-images-dialog-close]');
  await command("Emulation.setDeviceMetricsOverride", {width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
  await click('[data-images-back]');
  await waitFor("document.querySelector('[data-images=workbench]').dataset.expanded !== 'true'");
});


/**
 * Images at the Desktop's smallest window (apps/desktop/src-tauri/tauri.conf.json: minWidth 460, minHeight 560) with the connection
 * card open on a fresh connection. The pane under the shell's bars is lower than the card's narrow step. `forge` is installed in the
 * page before the card opens: what a hostile page can do, rewriting the `room` of every layout it reports and reporting again each
 * frame (`window.__forge.room`, a value or a function of the frame count; `undefined` stops).
 */
async function smallestWindowCard(t: TestContext, forge = false) {
  const provider = await httpsImageProvider(t, async (request, response) => {
    for await (const _chunk of request) { /* not called: only the account is picked */ }
    response.writeHead(500); response.end();
  });
  const browser = await openGoalBrowser(t, true);
  if (!browser) return null;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const account = imageAccount(homeDirectory);
  const images = await pluginFrameBrowser(t, browser, "images");
  const { evaluate, waitFor, click } = images;
  await command("Emulation.setDeviceMetricsOverride", { width: 460, height: 560, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId, 20_000));
  await browser.waitFor("document.querySelector('[data-plugin-strip] [data-plugin-id=images]')");
  await browser.click('[data-plugin-strip] [data-plugin-id="images"]');
  await waitFor("document.querySelector('[data-images-new]')");
  if (forge) await evaluate(`(() => {
    const send = MessagePort.prototype.postMessage, forge = window.__forge = { room: undefined, port: null, last: null, frame: 0 };
    const rewrite = message => {
      const room = typeof forge.room === "function" ? forge.room(forge.frame) : forge.room;
      return forge.room === undefined || !message.box ? message : { ...message, box: { ...message.box, room } };
    };
    MessagePort.prototype.postMessage = function (message, ...rest) {
      if (message?.type === "connection-need-layout") { forge.port = this; forge.last = message; message = rewrite(message); }
      return send.call(this, message, ...rest);
    };
    const each = () => {
      forge.frame++;
      if (forge.port && forge.last) send.call(forge.port, rewrite(forge.last));
      requestAnimationFrame(each);
    };
    requestAnimationFrame(each);
  })()`);
  await click('[data-images-new]');
  await click(SERVICES);
  await click('[data-images-preset="custom"]');
  await evaluate(`(() => {
    document.querySelector('[data-images-connection-name]').value = '小窗口验证';
    document.querySelector('[data-images-connection-url]').value = '${provider.origin}/v1';
    document.querySelector('[data-images-connection-model]').value = 'fixture-image';
  })()`);
  await click('[data-images-save-connection]');
  await waitFor("!document.querySelector('[data-images-dialog]').open");
  await browser.waitFor("document.querySelector('[data-connection-need-area]')?.dataset.stage === 'choose'");
  // The host gives the page's element its height by message; the card is then drawn over that element at the same height.
  await waitFor("(document.querySelector('[data-images-connection-need]:not([hidden])')?.getBoundingClientRect().height ?? 0) > 0");
  const frame = await browser.evaluate<number>("document.querySelector('[data-connection-need-area]').parentElement.parentElement.querySelector('iframe').getBoundingClientRect().height");
  assert.ok(frame < 432, `the window is low enough that the narrow step would not fit (frame ${frame})`);
  /** The card's height once it has followed what the page reported: the page's element and the card agree. */
  const settled = async () => {
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const place = await evaluate<number>("document.querySelector('[data-images-connection-need]').getBoundingClientRect().height");
    await browser.waitFor(`(document.querySelector('[data-connection-need-area]')?.getBoundingClientRect().height ?? 0) === ${place}`);
    return place;
  };
  /**
   * A real press at the centre of the card's control for `account`, whatever lies over it there. Says whether the card was not ready
   * yet (`data-unready`) when the pointer went down.
   */
  const pressAccount = async () => {
    // Scrolled wholly into the card's list first, as a person would. Only the card's own scrolling part moves, nothing of the shell
    // around it, so the press is judged on the card standing still or not.
    const point = await browser.evaluate<{ x: number; y: number }>(`(() => { const area = document.querySelector('[data-connection-need-area]');
      const control = area.querySelector('[data-framed-control="use:${account}"]'), body = control.closest('[data-framed-scroll]');
      if (body) { const inner = control.getBoundingClientRect(), outer = body.getBoundingClientRect();
        if (inner.top < outer.top) body.scrollTop -= outer.top - inner.top; else if (inner.bottom > outer.bottom) body.scrollTop += inner.bottom - outer.bottom; }
      window.__pressUnready = null;
      addEventListener('pointerdown', () => { window.__pressUnready = area.hasAttribute('data-unready'); }, { capture: true, once: true });
      const box = control.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 }, sessionId);
    return browser.evaluate<boolean | null>("window.__pressUnready");
  };
  return { browser, images, account, frame, settled, pressAccount };
}

test("ASC-71 at the Desktop's smallest window (460×560) the connection card is no taller than the room the frame and the page's own scrolling box show, so an account can be picked on it, with where the key goes in sight however its middle scrolls", { timeout: 90_000 }, async t => {
  const card = await smallestWindowCard(t);
  if (!card) return;
  const place = await card.settled();
  assert.ok(place <= card.frame, `the card fits in the frame (card ${place}, frame ${card.frame})`);
  // Where the key goes is in the card's fixed header, not its scrolling middle: scrolled to the end, it still shows whole (and were it
  // cut, the card would be under its floor and take no press, ASC-71 below).
  const origin = await card.browser.evaluate<{ fixed: boolean; inside: boolean; text: string; sizes: string }>(`(() => {
    const area = document.querySelector('[data-connection-need-area]'), line = area.querySelector('.connection-need-area__scope'), body = area.querySelector('[data-framed-scroll]');
    body.scrollTop = body.scrollHeight;
    const own = area.getBoundingClientRect(), box = line.getBoundingClientRect();
    const sizes = [area, area.querySelector('[data-framed-area-head]'), body, area.querySelector('[data-framed-area-foot]')].map(part => Math.round(part.getBoundingClientRect().height) + (part === body ? "/" + body.scrollHeight : "")).join(" ");
    return { fixed: Boolean(line.closest('[data-framed-area-head]')) && !line.closest('[data-framed-scroll]'), inside: box.top >= own.top - .5 && box.bottom <= own.bottom + .5 && box.height > 0, text: line.textContent, sizes };
  })()`);
  assert.equal(origin.fixed, true, "where the key goes is in the fixed header");
  assert.equal(origin.inside, true, `scrolled to the end, it still shows whole (${origin.sizes})`);
  assert.match(origin.text, /https:\/\/images\.fixture\.example:\d+/u, "it names where the key goes: " + origin.text);
  await pickImageAccountOnCard(card.browser, card.images, card.account);
});

test("ASC-71 the room a page reports only lowers its connection card: more, zero, nonsense and a flapping room do not let a press through, and under the floor the card says the window is too small", { timeout: 120_000 }, async t => {
  const card = await smallestWindowCard(t, true);
  if (!card) return;
  const { browser, images } = card;
  const forge = (room: string) => images.evaluate(`(() => { window.__forge.room = ${room}; })()`);
  const honest = await card.settled();
  // Ignored: the card is as tall as the platform's own measure (the frame, the window, the shell's clipping boxes), never taller.
  await forge("1e9");
  const measured = await card.settled();
  assert.ok(measured >= honest && measured <= card.frame && measured <= 432, `a larger room is not taken (honest ${honest}, forged ${measured}, frame ${card.frame})`);
  for (const nonsense of ["-5", "NaN", '"300"', "null", "{}"]) {
    await forge(nonsense);
    assert.equal(await card.settled(), measured, `a room of ${nonsense} is ignored`);
  }
  // The card's floor, from what is drawn at this height: its header and foot whole, and its list showing the least it must
  // (BODY_LEAST, or all it holds when that is less).
  const parts = await browser.evaluate<{ fixed: number; least: number }>(`(() => { const area = document.querySelector('[data-connection-need-area]'), body = area.querySelector('[data-framed-scroll]');
    return { fixed: area.getBoundingClientRect().height - body.clientHeight, least: Math.min(${BODY_LEAST}, body.scrollHeight) }; })()`);
  const floor = parts.fixed + parts.least;
  // Where the card can show, as the gate measures it (§3.3): the frame's box within the window, cut by every clipping box of the
  // shell around the card.
  const view = `(() => { const area = document.querySelector('[data-connection-need-area]'), holder = area.parentElement, frame = holder.parentElement.querySelector('iframe');
    const cut = (room, box) => ({ left: Math.max(room.left, box.left), top: Math.max(room.top, box.top), right: Math.min(room.right, box.right), bottom: Math.min(room.bottom, box.bottom) });
    let room = cut(frame.getBoundingClientRect(), { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    for (let node = holder.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') room = cut(room, node.getBoundingClientRect());
    }
    const box = area.getBoundingClientRect();
    return { hidden: holder.hidden, cramped: !holder.querySelector('[data-framed-area-cramped]').hidden, top: box.top, height: box.height,
      whole: box.left >= room.left - .5 && box.top >= room.top - .5 && box.right <= room.right + .5 && box.bottom <= room.bottom + .5, below: room.bottom - box.top };
  })()`;
  // The page gets room below its element and scrolls it to the top of its own scrolling box, so its scrolling is not held at the
  // bottom: there a flapping height would move the card's top every frame and keep its bottom on the frame's edge, and the press would
  // be refused as not wholly shown instead. What lies between the card's top there and the bottom of where it can show is the
  // tallest it can be and still show whole (the page's own bars above its scrolling box take part of the frame).
  await images.evaluate("(() => { const element = document.querySelector('[data-images-connection-need]'); element.after(Object.assign(document.createElement('div'), { style: `height:${innerHeight}px` })); element.scrollIntoView({ block: 'start' }); })()");
  await card.settled();
  const space = Math.floor((await browser.evaluate<{ below: number }>(view)).below);
  // Zero: no card at all, so nothing to press.
  await forge("0");
  await browser.waitFor("document.querySelector('[data-connection-need-area]') === null");
  // Flapping every frame between two heights a little under the measure and the space, both above the floor: the card never stands
  // still for a press.
  const high = Math.min(measured, space) - 4, low = high - 4;
  t.diagnostic(`measured ${measured}, space ${space}, floor ${floor}, flapping ${low}/${high}`);
  assert.ok(low > floor, `both flapping heights are above the card's floor (${low} and ${high}, floor ${floor}, measured ${measured}, space ${space})`);
  await forge(`frame => frame % 2 ? ${low} : ${high}`);
  await browser.waitFor("document.querySelector('[data-connection-need-area]')");
  // Wholly in view first, as the gate measures it, for two frames in a row that show both heights with the card's top holding still,
  // and not cramped: the press is then judged on the card moving, not on it being partly out of view or under its floor.
  await browser.evaluate(`new Promise((resolve, reject) => {
    const near = (a, b) => Math.abs(a - b) < .5;
    let last = null, seen = [];
    const deadline = setTimeout(() => reject(new Error('the flapping card was not wholly in view for two frames in a row: ' + seen.slice(-6).join(' '))), 10000);
    const look = () => {
      const now = ${view}, ok = !now.hidden && !now.cramped && now.whole;
      seen.push(JSON.stringify(now));
      if (ok && last && near(now.top, last.top) && [now.height, last.height].some(height => near(height, ${low})) && [now.height, last.height].some(height => near(height, ${high}))) {
        clearTimeout(deadline); resolve(true); return;
      }
      last = ok ? now : null; requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })`);
  assert.equal(await browser.evaluate<boolean>("document.querySelector('[data-framed-area-cramped]').hidden"), true, "the card is above its floor: it does not say the window is too small");
  assert.equal(await card.pressAccount(), true, "the card was not ready when the pointer went down");
  await browser.waitFor("/刚移动过/.test(document.querySelector('[data-connection-need-area] [role=status]')?.textContent ?? '')");
  assert.equal(await browser.evaluate<string>("document.querySelector('[data-connection-need-area]').dataset.stage"), "choose", "a press on a card that keeps moving binds nothing");
  assert.equal(await images.evaluate<boolean>("document.querySelector('[data-images-connection-need]').hidden"), false);
  // Under the floor: the card's controls are not drawn and take no press; one line says the window is too small. The list shows
  // half the least it must.
  const under = Math.floor(parts.fixed + parts.least / 2);
  assert.ok(under > 0 && under < floor, `a room under the floor (${under}, floor ${floor})`);
  await forge(String(under));
  await browser.waitFor("document.querySelector('[data-framed-area-cramped]')?.hidden === false");
  assert.equal(await browser.evaluate<boolean>("document.querySelector('[data-connection-need-area]').inert"), true);
  assert.match(await browser.evaluate<string>("document.querySelector('[data-framed-area-cramped]').textContent"), /窗口太小/);
  // Past the steady time, so the press is refused for the floor and not for the card having just moved.
  await browser.evaluate(`new Promise(resolve => setTimeout(resolve, ${STEADY_MS + 200}))`);
  await card.pressAccount();
  await browser.evaluate(`new Promise(resolve => setTimeout(resolve, ${STEADY_MS * 0.6}))`);
  assert.equal(await browser.evaluate<string>("document.querySelector('[data-connection-need-area]').dataset.stage"), "choose", "a press on a card under its floor binds nothing");
  // Back to the page's honest room: the card works again.
  await images.evaluate("(() => { window.__forge.room = undefined; })()");
  await images.evaluate("(() => { const forge = window.__forge; forge.port.postMessage(forge.last); })()");
  await browser.waitFor("document.querySelector('[data-framed-area-cramped]')?.hidden === true");
  await pickImageAccountOnCard(browser, images, card.account);
});

test("RAC-143: accepted Images POST with malformed JSON keeps its pending key; retry confirms one job and one provider call", { timeout: 90_000 }, async t => {
  let calls = 0;
  const provider = await httpsImageProvider(t, async (request, response) => {
    for await (const _chunk of request) { /* consume the real provider request */ }
    calls++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ b64_json: PNG }] }));
  });
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const account = imageAccount(homeDirectory);
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "images");
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId, 20_000));
  await browser.waitFor("document.querySelector('[data-plugin-strip] [data-plugin-id=images]')");
  await browser.click('[data-plugin-strip] [data-plugin-id="images"]');
  await waitFor("document.querySelector('[data-images-new]')");
  await click('[data-images-new]');
  await click(SERVICES);
  await click('[data-images-preset="custom"]');
  await evaluate(`(() => {
    document.querySelector('[data-images-connection-name]').value = '坏答复验证';
    document.querySelector('[data-images-connection-url]').value = '${provider.origin}/v1';
    document.querySelector('[data-images-connection-model]').value = 'fixture-image';
  })()`);
  await click('[data-images-save-connection]');
  await waitFor("!document.querySelector('[data-images-dialog]').open");
  await pickImageAccountOnCard(browser, { evaluate, waitFor }, account);
  const draftKey = JSON.stringify(`molis-work-images-draft:${projectId}`);
  await evaluate(`(() => {
    const realFetch = window.fetch.bind(window), realRequest = window.molisWorkRequest;
    const trace = window.__imagesSubmitTrace = { posts: [], accepted: [], failures: [] };
    window.fetch = async (input, init) => {
      const response = await realFetch(input, init);
      if (init?.method === 'POST' && String(input).endsWith('/jobs')) {
        trace.posts.push(JSON.parse(init.body));
        const payload = await response.clone().json();
        trace.accepted.push({ status: response.status, id: payload.job?.id });
        if (trace.posts.length === 1) return new Response('not-json', { status: 200, headers: response.headers });
      }
      return response;
    };
    window.molisWorkRequest = async (...args) => {
      try { return await realRequest(...args); }
      catch (error) { trace.failures.push({ code: error.code, status: error.status }); throw error; }
    };
    const prompt = document.querySelector('[data-images-prompt]');
    prompt.value = '同一个请求只生成一次';
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('[data-images-generate]');
  await waitFor("document.querySelector('[data-images-note]').textContent.includes('提交结果未确认')");
  const pending = await evaluate<{ request_id: string; fingerprint: string }>(`JSON.parse(sessionStorage.getItem(${draftKey})).pending`);
  assert.ok(pending.request_id && pending.fingerprint, "both retry credentials remain after the unreadable successful reply");
  assert.deepEqual(await evaluate("window.__imagesSubmitTrace.failures"), [{ code: "ui_host.invalid_response", status: 200 }], "the real shared JSON parser raises the failure");
  await waitFor("!document.querySelector('[data-images-generate]').disabled");
  await click('[data-images-generate]');
  await waitFor("document.querySelector('[data-images-result] img')?.naturalWidth > 0");
  const trace = await evaluate<{ posts: Array<{ request_id: string }>; accepted: Array<{ status: number; id: string }> }>("window.__imagesSubmitTrace");
  assert.equal(trace.posts.length, 2, "the person explicitly retries once");
  assert.deepEqual(trace.posts[1], trace.posts[0], "the retry keeps the original body and request id");
  assert.equal(trace.posts[0]!.request_id, pending.request_id);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(trace.posts[0]!).filter(([key]) => key !== "request_id"))), pending.fingerprint);
  assert.equal(trace.accepted[0]!.status, 202, "the real asynchronous job route accepted the request before its reply was replaced");
  assert.ok(trace.accepted[0]!.id);
  assert.deepEqual(trace.accepted[1], trace.accepted[0], "both real POST responses identify the same persisted job");
  const history = await evaluate<Page<{ id: string }>>(`fetch('/projects/${projectId}/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94/jobs').then(response => response.json())`);
  assert.deepEqual(history.items.map(job => job.id), [trace.accepted[0]!.id], "the server retains exactly one job");
  assert.equal(history.next_cursor, null);
  assert.equal(calls, 1, "the provider was called exactly once");
  assert.equal(await evaluate(`JSON.parse(sessionStorage.getItem(${draftKey})).pending`), null, "confirmed success clears the pending request");
});
