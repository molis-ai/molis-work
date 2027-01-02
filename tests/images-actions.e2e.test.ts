import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import type { ArtifactContinueResult, ArtifactPinResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const chrome = sharedGoalChrome();
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { removeImageService, saveImageService } from "./fixtures/image-services.js";
import { IMAGE_PNG } from "./fixtures/images-runtime.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";
/** The picker's value for a model. */
const optionOf = (model: { provider_id: string; model_id: string }) => JSON.stringify([model.provider_id, model.model_id]);
// SYS-15-B1 / SYS-15-V2: accepted background generation, visible pixels and a real browser download.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

const refreshImages = async (click: (selector: string) => Promise<unknown>, view: "page" | "workspace") => {
  await click(`#images-${view}-more-button`);
  await click(`#images-${view}-more [data-images-refresh]`);
};

test("Images returns focus to New after leaving the composer with Enter", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, origin, projectId, sessionId, navigate } = browser;
  const plugin = builtinPluginUuid("images");
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, browser, plugin);
  await browser.setViewport(390, 844);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${plugin}` }, sessionId));
  await click("[data-images-new]");
  await waitFor("document.hasFocus() && document.activeElement.matches('[data-images-prompt]')");
  await command("Input.insertText", { text: "Unsent idea" }, sessionId);
  const key = async (name: "Tab" | "Enter", shift = false) => {
    const event = { key: name, code: name, windowsVirtualKeyCode: name === "Tab" ? 9 : 13, modifiers: shift ? 8 : 0 };
    await command("Input.dispatchKeyEvent", { ...event, ...(name === "Tab" ? { type: "rawKeyDown" } : { type: "keyDown", text: "\r" }) }, sessionId);
    await command("Input.dispatchKeyEvent", { ...event, type: "keyUp" }, sessionId);
  };
  const onBack = "document.hasFocus() && document.activeElement.matches('[data-images-back]')";
  for (let step = 0; step < 7 && !await evaluate(onBack); step++) await key("Tab", true);
  assert.equal(await evaluate(onBack), true);
  await key("Enter");
  await waitFor("document.querySelector('[data-images-new]').checkVisibility() && !document.querySelector('[data-images-prompt]').checkVisibility()");
  assert.equal(await evaluate("document.hasFocus() && document.activeElement.matches('[data-images-new]:focus-visible')"), true);
  await key("Tab", true);
  assert.equal(await evaluate("document.hasFocus() && document.activeElement.matches('[data-images=directory] [data-mw-open-directory]')"), true);
  await key("Tab");
  await key("Enter");
  await waitFor("document.activeElement.matches('[data-images-prompt]') && document.activeElement.value === 'Unsent idea'");
});

for (const [width, locale] of [[1440, "zh"], [390, "zh"], [1440, "en"], [390, "en"]] as const) test(`RAC-58 Images ${locale} ${width}px: a picked model whose key or service is gone stays the pick and says so, then the person picks another and generates`, { timeout: 90_000 }, async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const compare = width === 390 && locale === "zh";
  const pictures = compare ? [PNG, IMAGE_PNG] : [PNG];
  let calls = 0;
  const provider = await httpsImageProvider(t, async (req, res) => { for await (const _ of req) {} calls++; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: pictures.map(b64_json => ({ b64_json })) })); });
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  const { homeDirectory, origin, projectId, command, sessionId, navigate } = browser;
  // The destination shows the person's project name verbatim, including the demo project's Chinese name.
  if (locale === "en") await browser.web.post(`/api/settings/projects/${projectId}/rename`, { display_name: "Image studio" });
  const { evaluate, waitFor, click, clientReady, frameCommand } = await pluginFrameBrowser(t, browser, builtinPluginUuid("images"));
  // Before the page first opens: its module is cached for good at its keyed address, so a later observation would never be loaded.
  browser.observePageClient(imagesManifest.plugin_uuid, "window.imageDrafts = host.drafts;");
  const input = async (selector: string, value: string) => evaluate(`(() => { const node=document.querySelector(${JSON.stringify(selector)}); node.value=${JSON.stringify(value)}; node.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  const api = async (method: string, path: string, body?: unknown) => evaluate<any>(`(async () => { const r=await fetch(${JSON.stringify(`/projects/${projectId}/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94${path}`)}, {method:${JSON.stringify(method)},headers:molisWorkControlHeaders(),${body === undefined ? "" : `body:JSON.stringify(${JSON.stringify(body)}),`}}); const body=await r.json(); if(!r.ok)throw new Error(JSON.stringify(body)); return body; })()`);
  const screenshot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const output = reviewEvidenceUrl("action-service/"); await mkdir(output, { recursive: true });
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    const result = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL(`images-${name}-${width}-${locale}.png`, output), Buffer.from(result.data, "base64"));
  };
  await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${builtinPluginUuid("images")}`)}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("images")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("images")) {
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("images")}"]`);
  }
  await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("images")}'`);
  await clientReady();
  await waitFor("document.querySelector('[data-images-history-empty] strong') && typeof molisWorkControlHeaders === 'function'");
  assert.equal(await evaluate("document.querySelector('[data-images-history-empty] strong').textContent"), locale === "en" ? "No images yet" : "还没有图片");
  assert.equal(await evaluate("document.querySelector('[data-images-prompt]').placeholder"), locale === "en"
    ? "For example: A desk at dawn, coffee and an open book, sunlight from the left, film photography, warm tones."
    : "例如：清晨的书桌，一杯咖啡和翻开的书，阳光从左侧照入，胶片摄影，暖色调。");
  const text = await evaluate<string>("document.querySelector('[data-images=workbench]').textContent");
  assert.ok(text.includes(locale === "zh" ? "描述你想要的图片" : "Describe your image"));
  if (locale === "en") {
    assert.ok(text.includes("Image studio"));
    const labels = await evaluate<string>(`[...document.querySelectorAll("[data-images=workbench] [placeholder], [data-images=workbench] [aria-label], [data-images=workbench] [title]")]
      .flatMap(control => ["placeholder", "aria-label", "title"].map(name => control.getAttribute(name))).join(" ")`);
    assert.doesNotMatch(text + labels, /\p{Script=Han}/u, "the initial English page and its controls use the selected locale");
  }
  const service = (provider_id: string, name: string) => saveImageService(homeDirectory, { provider_id, name, base_url: `${provider.origin}/v1`, key: `fixture-only-${provider_id}-key` });
  const chosen = await service("chosen", "当前生图服务"), backup = await service("backup", "备用生图服务");
  const pick = (model: { provider_id: string; model_id: string }) => evaluate(`(() => { const select = document.querySelector('[data-images-model]'); select.value = ${JSON.stringify(optionOf(model))}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  // What the person sees: the picker's own label.
  const picked = () => evaluate<string>("document.querySelector('[data-images-model-field] [data-mw-select-label]').textContent");
  await refreshImages(click, "page"); await click("[data-images-new]");
  await waitFor("document.querySelectorAll('[data-images-model] option').length === 2");
  await input("[data-images-prompt]", "雨后树叶上的水珠");
  await pick(chosen.model);
  await waitFor("!document.querySelector('[data-images-generate]').disabled");
  // The key is signed out while the page is open: the pick stays, says so, and nothing can be sent.
  withConnectorConnections(homeDirectory, store => store.disconnect(chosen.account));
  await refreshImages(click, "workspace");
  await waitFor("document.querySelector('[data-images-generate]').disabled && document.querySelector('[data-images-model-unavailable]').checkVisibility()");
  assert.match(await picked(), /当前生图服务/);
  await screenshot("revoked");
  // The service is taken away: its place in the picker says so, and no other service is picked instead.
  await removeImageService(homeDirectory, chosen.model.provider_id); await refreshImages(click, "workspace");
  await waitFor("document.querySelector('[data-images-model-gone]') && document.querySelector('[data-images-generate]').disabled");
  assert.equal(await evaluate("document.querySelector('[data-images-model-unavailable]').checkVisibility()"), false, "a service that is gone has no key to look at");
  assert.match(await picked(), locale === "en" ? /The selected image model is no longer available/ : /所选的生图模型已移除或不可用/);
  assert.equal(await evaluate("document.querySelector('[data-images-prompt]').value"), "雨后树叶上的水珠");
  assert.equal(calls, 0); await screenshot("missing");
  await pick(backup.model);
  await waitFor("!document.querySelector('[data-images-generate]').disabled"); await click("[data-images-generate]");
  await waitFor("document.querySelector('[data-images-result] img')?.naturalWidth > 0", 30_000).catch(async error => {
    throw new Error(JSON.stringify({calls, persisted:await api("GET","/jobs"), view:await evaluate("({content:document.querySelector('[data-images-result]').textContent,images:[...document.querySelectorAll('[data-images-result] img')].map(img=>({src:img.src,title:img.title}))})")}), { cause: error });
  });
  assert.equal(calls, 1);
  assert.equal(await evaluate("document.querySelector('[data-images-title]').textContent"), locale === "en" ? "Results" : "生成结果");
  assert.equal(await evaluate("document.querySelector('[data-images-result] h2').textContent"), locale === "en" ? "Generated" : "已生成");
  assert.doesNotMatch(await evaluate<string>("document.querySelector('[data-images=workbench]').textContent"), /images\.(?:compose|service|history|account|result|status|error)\./);
  const downloads = join(homeDirectory, "image-downloads"); await mkdir(downloads);
  await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  if (compare) {
    await click(".images-frames button:nth-child(2)");
    await waitFor("document.querySelector('[data-images-enlarge] img')?.naturalWidth > 0 && document.querySelectorAll('[data-images-enlarge]').length === 1");
    const record = (await api("GET", "/jobs")).items[0];
    assert.equal(await evaluate("document.querySelector('[data-images-enlarge]').dataset.imagesEnlarge"), record.images[1].id);
    assert.equal(await evaluate("document.querySelector('[data-images-shelf]').dataset.imagesShelf"), record.images[1].id);
    await refreshImages(click, "workspace");
    await waitFor("document.querySelector('.images-frames button:nth-child(2)').getAttribute('aria-pressed') === 'true'");
  }
  await click("[data-images-workspace] .plugin-stage-detail-bar a[download]");
  const deadline = Date.now() + 4000;
  let bytes: Buffer | undefined;
  while (!bytes?.length) {
    try { bytes = await readFile(join(downloads, compare ? "雨后树叶上的水珠 2.png" : "雨后树叶上的水珠.png")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (!bytes?.length) { if (Date.now() > deadline) throw new Error("Image download missing"); await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  assert.deepEqual(bytes, Buffer.from(compare ? IMAGE_PNG : PNG, "base64"));
  if (compare) {
    await click(".images-frames button:nth-child(2)");
    for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 }, sessionId);
    await waitFor("document.activeElement.matches('.images-frames button:first-child[aria-pressed=true]')");
    await click(".images-frames button:nth-child(2)");
    await click("[data-images-reuse]");
    await waitFor("document.activeElement.matches('[data-images-prompt]') && document.activeElement.value === '雨后树叶上的水珠'");
    await click("[data-images-back]");
    await waitFor("document.querySelector('[data-images-enlarge] img')?.naturalWidth > 0");
    assert.equal(await evaluate("document.querySelector('.images-frames button:nth-child(2)').getAttribute('aria-pressed')"), "true");
    await browser.setViewport(320, 844, true);
    // The plugin frame is a target of its own: touch set on the page does not reach it on the Linux runners.
    const touch = async (enabled: boolean) => { await command("Emulation.setTouchEmulationEnabled", { enabled }, sessionId); await frameCommand("Emulation.setTouchEmulationEnabled", { enabled }); };
    await touch(true);
    await waitFor("innerWidth <= 320 && matchMedia('(pointer:coarse)').matches");
    assert.equal(await evaluate(`(() => {
      const controls = ['[data-images-back]', '[data-images-reuse]', 'a[download]', '[data-images-shelf]', '#images-workspace-more-button'];
      const rects = controls.map(selector => document.querySelector(selector).getBoundingClientRect());
      return rects.every(r => r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth
        && Math.abs(r.top - rects[0].top) < 1);
    })()`), true, "all five controls stay on one line with full touch targets");
    await click("[data-images-shelf]");
    await waitFor("document.querySelector('[data-images-shelf]').disabled && document.querySelector('[data-images-shelf]').classList.contains('mw-btn--ghost')");
    await click(".images-frames button:first-child");
    assert.equal(await evaluate("document.querySelector('[data-images-shelf]').disabled"), false, "saving one image leaves the other available");
    await browser.setViewport(width, 844, true);
    await touch(false);
    assert.equal(calls, 1, "switching and reusing a description do not generate another image");
  }
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  await screenshot("result");
  // The last model disappears with the result open. Nothing is submitted or reused to get back to settings.
  const visibleSettings = () => evaluate<number>(`[...document.querySelectorAll('a[href="/settings/models"]')].filter(link => link.checkVisibility()).length`);
  await removeImageService(homeDirectory, backup.model.provider_id);
  await refreshImages(click, "workspace");
  await waitFor("!document.querySelector('[data-images-model-empty]').hidden && document.querySelector('[data-images-result] img')?.checkVisibility()");
  await click("#images-workspace-more-button");
  assert.equal(await visibleSettings(), 1, "settings stay reachable from the result after refreshing the model list");
  await click("#images-workspace-more-button");
  await click("[data-images-back]");
  await click("[data-images-new]");
  await waitFor("document.querySelector('[data-images-model-empty] a')?.checkVisibility()");
  assert.equal(await visibleSettings(), 1, "the empty composer has a single settings link");
  await input("[data-images-prompt]", "New draft");
  await click("[data-images-back]");
  if (compare) {
    await browser.setViewport(320, 844, true);
    await waitFor("innerWidth <= 320 && document.querySelector('[data-images-job] img')?.naturalWidth > 0");
    // Break only the preview. The count and the original pictures must remain available.
    await evaluate("document.querySelector('[data-images-job] img').src = 'data:image/png;base64,AAAA'");
    await waitFor("document.querySelector('.images-thumb-error')?.checkVisibility()");
    assert.equal(await evaluate(`(() => {
      const error = document.querySelector('.images-thumb-error'), count = document.querySelector('.images-batch');
      const preview = error.parentElement.getBoundingClientRect(), badge = count.getBoundingClientRect();
      return count.checkVisibility() && count.innerText.trim() === '2'
        && error.getBoundingClientRect().bottom <= badge.top && badge.bottom <= preview.bottom
        && preview.right <= error.closest('[data-images-job]').getBoundingClientRect().right;
    })()`), true, "the preview error and picture count fit on separate lines");
    await browser.setViewport(width, 844, true);
  }
  await click("[data-images-job]");
  await waitFor("document.querySelector('[data-images-result] img')?.checkVisibility() && document.querySelector('[data-images-enlarge] img')?.naturalWidth > 0");
  await click("#images-workspace-more-button");
  assert.equal(await visibleSettings(), 1, "the history result has its own settings link");
  await click("#images-workspace-more-button");
  await click("[data-images-back]");
  await click("[data-images-new]");
  await waitFor("document.querySelector('[data-images-prompt]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-images-prompt]').value"), "New draft");
  assert.equal(await visibleSettings(), 1);
  if (compare) {
    await click("[data-images-back]");
    await click("[data-images-job]");
    await click("#images-workspace-more-button");
    await click("[data-images-delete-job]");
    await click("dialog[data-page-dialog=confirm] button[type=submit]");
    await waitFor("!document.querySelector('[data-images-job]') && document.hasFocus() && document.activeElement.matches('[data-images-new]')");
  }
  assert.equal(calls, 1);
});

test("RAC-58 Images zh 1440px: pinned recipes edit and refresh locally without regenerating", { timeout: 180_000 }, async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  let calls = 0;
  const provider = await httpsImageProvider(t, async (req, res) => { for await (const _ of req) {} calls++; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ b64_json: PNG }] })); });
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  const { homeDirectory, origin, projectId, command, sessionId, navigate } = browser;
  const { evaluate, waitFor, click, clientReady } = await pluginFrameBrowser(t, browser, builtinPluginUuid("images"));
  browser.observePageClient(imagesManifest.plugin_uuid, "window.imageDrafts = host.drafts;");
  const input = async (selector: string, value: string) => evaluate(`(() => { const node=document.querySelector(${JSON.stringify(selector)}); node.value=${JSON.stringify(value)}; node.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  const api = async (method: string, path: string, body?: unknown) => evaluate<any>(`(async () => { const r=await fetch(${JSON.stringify(`/projects/${projectId}/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94${path}`)}, {method:${JSON.stringify(method)},headers:molisWorkControlHeaders(),${body === undefined ? "" : `body:JSON.stringify(${JSON.stringify(body)}),`}}); const body=await r.json(); if(!r.ok)throw new Error(JSON.stringify(body)); return body; })()`);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${builtinPluginUuid("images")}`)}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("images")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("images")) {
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("images")}"]`);
  }
  await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("images")}'`);
  await clientReady();
  await waitFor("document.querySelector('[data-images-history-empty] strong') && typeof molisWorkControlHeaders === 'function'");
  await saveImageService(homeDirectory, { name: "当前生图服务", base_url: `${provider.origin}/v1`, key: "fixture-only-image-key" });
  await refreshImages(click, "page"); await click("[data-images-new]");
  await input("[data-images-prompt]", "雨后树叶上的水珠");
  await waitFor("!document.querySelector('[data-images-generate]').disabled");
  await click("[data-images-generate]");
  await waitFor("document.querySelector('[data-images-result] img')?.naturalWidth > 0", 30_000);
  assert.equal(calls, 1);
  assert.ok(browser.localHost && projectId);
  const ref = molisWorkHostProjectReference({ projectId, databasePath: browser.databasePath });
  const actions = browser.localHost.actionClient(ref);
  const caller = await browser.localHost.localPersonContext(ref);
  const { items: [job] } = await api("GET", "/jobs");
  assert.ok(job);
  await click("[data-images-back]");
  assert.equal(await evaluate("document.activeElement.matches('[data-images-new]')"), true, "generating a result keeps New as the return target");
  await click('[data-images-job="' + job.id + '"]');
  await waitFor("document.querySelector('[data-images-result]')?.checkVisibility()");
  for (const [kind, subject_id, label] of [
    ["image_job", job.id, "修改后的提示词"], ["generated_image", job.id + "/" + job.images[0]!.id, "图册封面"],
  ] as const) {
    const declaration = imagesManifest.push!.kinds.find(item => item.kind === kind)!;
    const { artifact: { version_uuid } } = await actions.invoke(caller, { capability_id: declaration.pin_action }, { subject_id }) as ArtifactPinResult;
    const type = imagesManifest.artifacts!.produces.find(item => item.pin?.capability_id === declaration.pin_action)!;
    const { open } = await actions.invoke(caller, { capability_id: declaration.continue_action }, {
      artifact: { version_uuid, artifact_type_id: type.artifact_type_id, availability: "available", content_kind: "reference", content_ref: version_uuid },
    }) as ArtifactContinueResult;
    await refreshImages(click, "workspace");
    const row = '[data-images-job="' + open.id + '"]';
    await waitFor("document.querySelector(" + JSON.stringify(row) + ")");
    await click(row);
    await waitFor("document.querySelector('[data-images-copy-text]')");
    if (kind === "generated_image") await waitFor("document.querySelector('[data-images-result] img')?.naturalWidth > 0");
    const reopen = async (expected: string) => {
      await click('[data-images-job="' + job.id + '"]');
      await waitFor("!document.querySelector('[data-images-copy-text]')");
      await click(row);
      await waitFor("document.querySelector('[data-images-copy-text]')?.value === " + JSON.stringify(expected));
    };
    if (kind === "image_job") {
      await input("[data-images-copy-text]", "");
      await click("[data-images-save-copy]");
      await waitFor("!document.querySelector('[data-images-note]').hidden && document.querySelector('[data-images-note]').classList.contains('is-error')");
      await reopen("");
    }
    await input("[data-images-copy-text]", label);
    await reopen(label);
    assert.notEqual((await api("GET", "/jobs/" + open.id)).job.prompt, label);
    if (kind === "image_job") {
      await navigate(() => command("Page.reload", {}, sessionId));
      await clientReady();
      await waitFor("document.querySelector(" + JSON.stringify(row) + ")");
      await click(row);
      await waitFor("document.querySelector('[data-images-copy-text]')?.value === " + JSON.stringify(label));
    }
    // Deliver the real edit response after a list refresh, optionally before the redrawn editor reads its draft.
    const saveAfterRefresh = async (title: string, lateDraft: boolean) => {
      await evaluate(`(() => {
        const request = molisWorkRequest, save = window.imageSave = { button: document.querySelector('[data-images-save-copy]') };
        window.molisWorkRequest = Object.assign(async (...args) => {
          const result = await request(...args);
          if (args[1]?.method === "POST") {
            window.molisWorkRequest = request;
            await new Promise(resolve => save.finish = resolve);
          }
          return result;
        }, request);
        if (${lateDraft}) {
          const read = window.imageDrafts.read;
          window.imageDrafts.read = async key => {
            window.imageDrafts.read = read;
            save.key = key;
            const value = await read(key);
            await new Promise(resolve => save.read = resolve);
            return value;
          };
        }
      })()`);
      await click("[data-images-save-copy]");
      await waitFor("!!window.imageSave.finish");
      await refreshImages(click, "workspace");
      await waitFor("document.querySelector(" + JSON.stringify(row + " strong") + ")?.textContent === " + JSON.stringify(title));
      if (!lateDraft && kind === "generated_image") await input("[data-images-copy-text]", next);
      if (lateDraft) await waitFor("!!window.imageSave.read");
      await evaluate("window.imageSave.finish()");
      // Leave and reopen the recipe while the previous editor is still awaiting its read.
      if (lateDraft && kind === "image_job") await reopen(title);
      if (lateDraft) await evaluate("window.imageSave.read()");
      await waitFor("!window.imageSave.button.disabled && !document.querySelector('[data-images-note]').hidden && !document.querySelector('[data-images-note]').classList.contains('is-error')");
    };
    const next = label + " 2";
    await saveAfterRefresh(label, false);
    if (kind === "image_job") await input("[data-images-copy-text]", next);
    await reopen(next);
    assert.equal((await api("GET", "/jobs/" + open.id)).job.prompt, label);
    await saveAfterRefresh(next, true);
    assert.equal(await evaluate("window.imageDrafts.read(window.imageSave.key)"), null, "a late draft read does not resurrect submitted text");
    if (kind === "image_job") {
      const continued = label + " 3";
      await input("[data-images-copy-text]", continued);
      await reopen(continued);
      await saveAfterRefresh(continued, false);
    }
    await api("POST", "/jobs/" + open.id + "/edit", { prompt: "另一处保存的描述" });
    await refreshImages(click, "workspace");
    await waitFor("document.querySelector(" + JSON.stringify(row + " strong") + ")?.textContent === '另一处保存的描述'");
    await click("[data-images-back]");
    assert.equal(await evaluate("document.activeElement.dataset.imagesJob"), open.id, "return to the refreshed row that opened this copy");
    await reopen("另一处保存的描述");
  }
  assert.equal(calls, 1, "saving or editing a local copy never generates again");
});

test("91B-3 Images: setting a service up in the model settings comes first when there is none, a failed reading never says there are no pictures, sizes are picked, and a picture opens larger", { timeout: 100_000 }, async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const sizes: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const provider = await httpsImageProvider(t, async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    sizes.push(JSON.parse(body).size);
    await held;
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ b64_json: PNG }] }));
  });
  const plugin = builtinPluginUuid("images");
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, homeDirectory, origin, projectId, sessionId, navigate } = browser;
  const { click, evaluate, frameCommand, waitFor } = await pluginFrameBrowser(t, browser, plugin);
  const open = () => navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${plugin}`)}` }, sessionId));
  const use = (model: { provider_id: string; model_id: string }) => evaluate(`(() => { const select = document.querySelector('[data-images-model]'); select.value = ${JSON.stringify(optionOf(model))}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const seen = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).checkVisibility()`;
  await browser.setViewport(1440, 900);
  await open();

  // Nothing to generate with yet: setting a service up is what the page says, where it is seen without scrolling, and it leads to the model settings.
  const connect = "[data-images-directory-model-empty] a[href='/settings/models']";
  await waitFor(seen(connect));
  assert.equal(await evaluate(seen("[data-images-history-empty]")), false);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(connect)}).getBoundingClientRect().bottom < innerHeight`));

  if (shouldSaveReviewScreenshots()) {
    const output = reviewEvidenceUrl("action-service/"); await mkdir(output, { recursive: true });
    await writeFile(new URL("images-none-1440-en.png", output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
  await click(connect);
  await browser.waitFor("document.querySelector('[data-cover-chip=settings]') && document.querySelector('[data-model-settings] [data-model-template=openai-images]')?.checkVisibility()", 15_000);

  const { model: studio } = await saveImageService(homeDirectory, { provider_id: "studio", name: "Studio", base_url: `${provider.origin}/v1`, key: "fixture-only-studio-key" });
  const { model: known } = await saveImageService(homeDirectory, { provider_id: "known", name: "Known", base_url: "https://api.openai.com/v1", model: "gpt-image-1.5", key: "fixture-only-known-key" });
  // Coming back by the settings' own way back, the page finds the services set up meanwhile.
  await browser.click("[data-settings-return-bar] [data-return-bar-back]");
  await waitFor(seen("[data-images-history-empty]"));
  assert.equal(await evaluate(seen(connect)), false);

  // The history cannot be read: the page says so and offers to try again, and does not claim there are no pictures.
  await evaluate(`(() => { const original = window.molisWorkRequest; window.failHistory = true;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (window.failHistory && new URL(url, 'http://plugin.invalid').pathname.endsWith('/jobs') && (init?.method ?? 'GET') === 'GET') throw Object.assign(new Error('fixture history failed'), { code: 'actions.unavailable', status: 503, recovery: 'retry' });
      const answer = await original(url, init);
      if (window.loseSubmit && new URL(url, 'http://plugin.invalid').pathname.endsWith('/jobs') && init?.method === 'POST') {
        window.loseSubmit = false; throw Object.assign(new Error('general sentence'), { code: 'ui_host.outcome_unknown', status: 0, recovery: 'check_result' });
      }
      return answer;
    }, original); })()`);
  await refreshImages(click, "page");
  await waitFor(seen("[data-images-history-failed]"));
  assert.equal(await evaluate(seen("[data-images-history-empty]")), false);
  await evaluate("window.failHistory = false");
  await click("[data-images-history-failed] [data-molis-failure-step]");
  await waitFor(seen("[data-images-history-empty]"));
  assert.equal(await evaluate(seen("[data-images-history-failed]")), false);

  // UXP-27: a known model's sizes are there to pick; one's own words, and a service of one's own, keep the field.
  await click("[data-images-new]");
  await frameCommand("Input.insertText", { text: "A desk at dawn" });
  const pick = (value: string) => `[data-images-pick-size="${value}"]`;
  const size = () => evaluate<unknown[]>("(input => [input.value, input.checkVisibility()])(document.querySelector('[data-images-size]'))");
  await use(known);
  await waitFor(seen(pick("1536x1024")));
  assert.deepEqual(await size(), ["", false]);
  await click(pick("1536x1024"));
  assert.equal(await evaluate("document.querySelector('[data-images-size-options] [aria-checked=true]').textContent.trim()"), "1536 × 1024");
  assert.deepEqual(await size(), ["1536x1024", false]);
  await click(pick("own"));
  assert.deepEqual(await size(), ["1536x1024", true], "one's own words start from what was picked");
  await use(studio);
  await waitFor("!document.querySelector('[data-images-size-options]').checkVisibility()");
  assert.deepEqual(await size(), ["1536x1024", true]);

  // A submit whose answer was lost says that pressing again asks for the same picture, and it does: the service is asked once.
  await evaluate("window.loseSubmit = true");
  await click("[data-images-generate]");
  await waitFor(`document.querySelector('[data-images-note]').textContent.includes(${JSON.stringify(pageTextForPacks("en", [shippedPagePack("images", "en")])("images.compose.unconfirmed"))})`);
  // The wait stands where the picture will be; the picture then opens larger and gives the focus back.
  await click("[data-images-generate]");
  await waitFor(seen(".images-status-panel[data-status=running]"));
  release();
  await waitFor("document.querySelector('[data-images-result] img')?.naturalWidth > 0", 30_000);
  assert.deepEqual(sizes, ["1536x1024"]);
  await click("[data-images-enlarge]");
  await waitFor("document.querySelector('dialog.mw-picture[open] img')?.naturalWidth > 0", 8_000);
  assert.ok(await evaluate<number>("document.querySelector('dialog.mw-picture').getBoundingClientRect().width") > 800);
  for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor("!document.querySelector('dialog.mw-picture')");
  assert.equal(await evaluate("document.activeElement.matches('[data-images-enlarge]')"), true);
});
