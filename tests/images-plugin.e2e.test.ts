import assert from "node:assert/strict";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { httpsImageProvider, pickImageAccountOnCard } from "./fixtures/https-image-provider.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// The compose form is open over the whole Images page (36A-3: the history is the page behind it), so the services are
// opened from its own bar; the history's own key is only there while no service is connected and nothing is open.
const SERVICES = ".plugin-stage-detail-bar [data-images-connections]";

/** Decision 98: generating needs a keyed account the person picks on the connection card. Made before the page opens, picked after the service is saved. */
function imageAccount(homeDirectory: string): string {
  return withConnectorConnections(homeDirectory, store => store.createToken({ serviceId: "image-api", displayName: "图片测试账号", token: "fixture-image-key" })).connection_id;
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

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


test("ASC-71 at the Desktop's smallest window (460×560) the connection card is no taller than the room the frame and the page's own scrolling box show, so an account can be picked on it", { timeout: 90_000 }, async t => {
  const provider = await httpsImageProvider(t, async (request, response) => {
    for await (const _chunk of request) { /* not called: only the account is picked */ }
    response.writeHead(500); response.end();
  });
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const account = imageAccount(homeDirectory);
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "images");
  // apps/desktop/src-tauri/tauri.conf.json: minWidth 460, minHeight 560. The pane under the shell's bars is lower than the card's narrow step.
  await command("Emulation.setDeviceMetricsOverride", { width: 460, height: 560, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId, 20_000));
  await browser.waitFor("document.querySelector('[data-plugin-strip] [data-plugin-id=images]')");
  await browser.click('[data-plugin-strip] [data-plugin-id="images"]');
  await waitFor("document.querySelector('[data-images-new]')");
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
  const place = await evaluate<number>("document.querySelector('[data-images-connection-need]').getBoundingClientRect().height");
  await browser.waitFor(`document.querySelector('[data-connection-need-area]')?.getBoundingClientRect().height === ${place}`);
  const frame = await browser.evaluate<number>("document.querySelector('[data-connection-need-area]').parentElement.parentElement.querySelector('iframe').getBoundingClientRect().height");
  assert.ok(frame < 432, `the window is low enough that the narrow step would not fit (frame ${frame})`);
  assert.ok(place <= frame, `the card fits in the frame (card ${place}, frame ${frame})`);
  await pickImageAccountOnCard(browser, { evaluate, waitFor }, account);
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
  const jobs = await evaluate<Array<{ id: string }>>(`fetch('/projects/${projectId}/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94/jobs').then(response => response.json()).then(payload => payload.jobs)`);
  assert.deepEqual(jobs.map(job => job.id), [trace.accepted[0]!.id], "the server retains exactly one job");
  assert.equal(calls, 1, "the provider was called exactly once");
  assert.equal(await evaluate(`JSON.parse(sessionStorage.getItem(${draftKey})).pending`), null, "confirmed success clears the pending request");
});
