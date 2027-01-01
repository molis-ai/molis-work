import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

const chrome = sharedGoalChrome();
/** Pictures drawn in the document: their real width, or 0 while one is not on show. */
const widths = "[...document.querySelectorAll('.ProseMirror .pages-image')].map(img => img.naturalWidth || 0)";
const drawn = (count: number, side: number) => `JSON.stringify(${widths}) === '${JSON.stringify(Array(count).fill(side))}'`;

test("Pages: large pictures are drawn in the document itself, also after it is opened again, and go out in every file", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 1050);
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const read = () => { const store = openPagesStore(homeDirectory, projectId!); try { return store.get(doc.id); } finally { store.close(); } };
  const opened = openPagesStore(homeDirectory, projectId!);
  const doc = (() => { try { return opened.create({ title: "场地资料", body: { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "平面图" }] },
    { type: "bookmark", attrs: { href: "/projects/PRIVATE-project/?openPlugin=x", title: "项目内资料" } },
    { type: "paragraph" },
  ] } }); } finally { opened.close(); } })();
  const open = async () => {
    // The page around the document hears a moment later that it is saved; until then it asks before leaving.
    await browser.waitFor("[...document.querySelectorAll('[data-assistant-context]')].every(root => JSON.parse(root.dataset.assistantContext || '{}').unsaved !== true)", 15_000);
    await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
    await frame.waitFor("document.querySelector('[data-pages-editor] .ProseMirror')?.textContent.includes('平面图')");
  };
  await open();
  await frame.click(".ProseMirror > p:last-of-type");
  // Noise does not compress: each file is about 3 MB, and one of them alone was once too much for a whole document.
  await frame.evaluate(`(async () => {
    window.sizes = [];
    for (let n = 0; n < 2; n += 1) {
      const canvas = Object.assign(document.createElement("canvas"), { width: 1000, height: 1000 }), paint = canvas.getContext("2d");
      const pixels = paint.createImageData(1000, 1000);
      for (let at = 0; at < pixels.data.length; at += 65536) crypto.getRandomValues(pixels.data.subarray(at, Math.min(at + 65536, pixels.data.length)));
      for (let at = 3; at < pixels.data.length; at += 4) pixels.data[at] = 255;
      paint.putImageData(pixels, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png")), data = new DataTransfer();
      window.sizes.push(blob.size);
      data.items.add(new File([blob], "图" + n + ".png", { type: "image/png" }));
      document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      const until = Date.now() + 15000;
      while (document.querySelectorAll(".ProseMirror .pages-image").length <= n && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
    }
  })()`, 60_000);
  for (const size of await frame.evaluate<number[]>("window.sizes")) assert.ok(size > 2_900_000);
  await frame.waitFor(drawn(2, 1000));
  await frame.waitFor("[undefined, 'saved'].includes(document.querySelector('[data-pages-editor-status]').dataset.mwState)");
  const saved = JSON.stringify(read().body);
  assert.equal(saved.match(/picture:[0-9a-f]{64}/gu)?.length, 2);
  assert.ok(saved.length < 5_000, "what is saved is the text and two references");

  await open();
  await frame.waitFor(drawn(2, 1000));
  assert.doesNotMatch(await frame.evaluate<string>("document.querySelector('.ProseMirror').innerText"), /picture:/u, "the person sees pictures, never a reference");
  // Narrower, renamed or captioned, the same picture stays on show.
  await frame.evaluate("window.first = document.querySelector('.ProseMirror img')");
  await frame.click(".ProseMirror .pages-image-frame img");
  await frame.waitFor("document.querySelector('.pages-image-frame.is-selected .pages-image-caption:not([hidden])')");
  await frame.click(".pages-image-frame.is-selected .pages-image-caption");
  const caption = "北门\n  朝南";
  await command("Input.insertText", { text: caption }, sessionId);
  await frame.waitFor(`document.querySelector('.pages-image-caption').value === ${JSON.stringify(caption)}`);
  assert.equal(await frame.evaluate("window.first === document.querySelector('.ProseMirror img') && window.first.naturalWidth"), 1000);

  await browser.evaluate(`(() => {
    const create = URL.createObjectURL, files = new Map();
    URL.createObjectURL = blob => { const url = create(blob); files.set(url, blob); return url; };
    document.addEventListener("click", event => {
      const file = event.target.closest("a[download]");
      if (!file) return;
      event.preventDefault();
      window.exported = files.get(file.href).text();
    }, true);
    document.addEventListener("load", event => {
      const frame = event.target;
      if (!frame.matches?.("iframe[aria-hidden=true][srcdoc]")) return;
      frame.contentWindow.print = () => { window.printed = [...frame.contentDocument.images].map(img => img.naturalWidth); };
    }, true);
  })()`);
  // The workbench acts for a press only within a few seconds of it. On a machine too busy to read the pictures by then, the page asks for one more.
  const press = async (button: string, done: string) => {
    const words = pageText("zh"), retry = words("workbench.plugin-frame.retry-output");
    const confirm = words(button === "[data-pages-print]" ? "workbench.plugin-frame.print" : "workbench.plugin-frame.save-file");
    const primary = ".placement-toast[data-mw-state=waiting] .mw-toast__action--primary";
    for (let time = 0; time < 2; time += 1) {
      await frame.click("[data-pages-more]");
      await frame.click(button);
      for (const until = Date.now() + 15_000; Date.now() < until; await setTimeout(100)) {
        if (await browser.evaluate<boolean>(`!!${done}`)) return;
        if (await browser.evaluate<boolean>(`document.querySelector('${primary}')?.textContent === ${JSON.stringify(confirm)}`)) await browser.click(primary);
        if (time === 0 && await frame.evaluate<boolean>(`document.querySelector('[data-pages-note]')?.textContent.includes(${JSON.stringify(retry)})`)) break;
      }
    }
    assert.fail(`${button} gave nothing. The page says: ` + await frame.evaluate("document.querySelector('[data-pages-note]')?.textContent"));
  };
  for (const format of ["html", "md"]) {
    await browser.evaluate("window.exported = null");
    await press(`[data-pages-export=${format}]`, "window.exported");
    assert.deepEqual(await browser.evaluate(`window.exported.then(text => [text.match(/data:image\\/png;base64,/g)?.length,
      text.includes('picture:'), text.includes(${JSON.stringify(caption)}), text.includes('PRIVATE-project'), text.includes('项目内资料')])`),
      [2, false, true, false, true], format);
  }
  await press("[data-pages-print]", "window.printed");
  assert.deepEqual(await browser.evaluate("window.printed"), [1000, 1000]);
  await browser.evaluate("dispatchEvent(new Event('afterprint'))");

  // Copied, a selected picture carries itself, so it also pastes where this library is not.
  const copied = await frame.evaluate<[string, boolean]>(`(async () => {
    const editor = document.querySelector(".ProseMirror"), until = Date.now() + 10000;
    for (;;) {
      const data = new DataTransfer();
      editor.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      const img = new DOMParser().parseFromString(data.getData("text/html"), "text/html").querySelector("img");
      if (img?.getAttribute("src") || Date.now() > until) return [img?.dataset.pagesPicture ?? "", Boolean(img?.getAttribute("src")?.startsWith("data:image/png;base64,"))];
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  })()`, 20_000);
  assert.match(copied[0], /^picture:/u);
  assert.equal(copied[1], true);

  if (shouldSaveReviewScreenshots()) {
    const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await mkdir(reviewEvidenceUrl(), { recursive: true });
    await writeFile(reviewEvidenceUrl("pages-pictures.png"), Buffer.from(shot.data, "base64"));
  }

  // A picture whose bytes are not here says so in its place; the rest of the document is unharmed.
  const store = openPagesStore(homeDirectory, projectId!);
  try { store.update(doc.id, { body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "平面图" }] }, { type: "image", attrs: { src: "picture:" + "0".repeat(64), alt: "缺" } }] } }); } finally { store.close(); }
  await open();
  await frame.waitFor("document.querySelector('.ProseMirror .pages-image.is-broken')?.textContent.length > 4");
});

test("Pages: a passage pasted from a web page keeps its words and its picture, and the document only refers to the picture", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, seedBoard, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 1050);
  const { projectId, homeDirectory, command, sessionId, origin } = browser;
  const id = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, id);
  const inStore = <T>(run: (store: ReturnType<typeof openPagesStore>) => T): T => { const store = openPagesStore(homeDirectory, projectId!); try { return run(store); } finally { store.close(); } };
  const doc = inStore(store => store.create({ title: "摘录", body: { type: "doc", content: [{ type: "paragraph" }] } }));
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
  await frame.waitFor("document.querySelector('[data-pages-editor] .ProseMirror > p')");
  await frame.click(".ProseMirror > p");
  await frame.waitFor("document.activeElement.matches('.ProseMirror')");
  await frame.evaluate(`(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }), data = new DataTransfer();
    canvas.getContext("2d").fillRect(0, 0, 64, 64);
    data.setData("text/html", '<p>网页里的一段</p><img src="' + canvas.toDataURL("image/png") + '" alt="网页图">');
    data.setData("text/plain", "网页里的一段");
    document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    // The words stand at once, whatever becomes of the picture, and nothing of its bytes stays in the document.
    window.atOnce = [document.querySelector(".ProseMirror").textContent.includes("网页里的一段"), document.querySelectorAll(".ProseMirror .pages-image").length];
  })()`);
  assert.deepEqual(await frame.evaluate("window.atOnce"), [true, 1]);
  await frame.waitFor(drawn(1, 64));
  await frame.waitFor("document.querySelector('.ProseMirror').textContent.includes('网页里的一段')");
  await frame.waitFor("[undefined, 'saved'].includes(document.querySelector('[data-pages-editor-status]').dataset.mwState)");
  const saved = JSON.stringify(inStore(store => store.get(doc.id)).body);
  assert.match(saved, /picture:[0-9a-f]{64}/u);
  assert.doesNotMatch(saved, /data:image/u);
  // Saving it does not cost the person their undo.
  for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: process.platform === "darwin" ? 4 : 2 }, sessionId);
  await frame.waitFor("!document.querySelector('.ProseMirror .pages-image') && !document.querySelector('.ProseMirror').textContent.includes('网页里的一段')");
});
