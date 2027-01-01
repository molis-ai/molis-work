import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { FEED_PLUGIN_ID, FeedAttachments } from "@molis-ai/molis-work-plugin-feed";
import { fromProjectConnection } from "@molis-ai/molis-work-plugin-feed/store";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { feedDatabaseOf } from "./fixtures/feed-assembly.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome();

test("124-5 a mail's files: listed with their size, opened beside the page, put in the message box without being read, and said why when one cannot be fetched", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", seedBoard, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const feed = createLocalFeedApplication(b.store.db, undefined, b.projectId!), sql = fromProjectConnection(feedDatabaseOf(b.store.db, b.projectId!));
  const source = feed.sources.upsert({ ...accountSourceRecord("gmail", { status: "active" }), project_id: b.projectId! });
  const { item } = feed.ingestItem({ source, externalId: `${source.source_id}:gmail-msg-1`, title: "布景清单，请查收", summary: "附件里是布景、价格、合同和搭建录像，麻烦周四前确认。",
    body: "附件里是布景、价格、合同和搭建录像，麻烦周四前确认。", author: "陈默", kind: "message", occurredAt: new Date().toISOString(), attention: false, url: "https://mail.google.com/mail/u/0/#all/1",
    signal: { signal_id: "signal-1", revision: 1 }, attachments: [
      { attachment_id: "1", name: "布景清单.txt", media_type: "text/plain", byte_length: 1_258_291 },
      { attachment_id: "2", name: "报价.xls", media_type: "application/vnd.ms-excel", byte_length: 88_064 },
      { attachment_id: "3", name: "合同扫描.pdf", media_type: "application/pdf", byte_length: 41_943_040 },
      { attachment_id: "4", name: "搭建录像.mov", media_type: "video/quicktime", byte_length: 18_874_368 },
      { attachment_id: "5", name: "灯光控制.exe", media_type: "application/octet-stream", byte_length: 3_145_728 },
      { attachment_id: "6", name: "合同.docx", media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", byte_length: 41_984 },
      { attachment_id: "7", name: "预算.xlsx", media_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", byte_length: 20_480 }] });
  const files = new FeedAttachments({ feed, projectId: b.projectId!, sql, files: undefined, connector: undefined, materials: undefined }).views(feed.getFeedItem(b.projectId!, item.item_id));
  const folder = join(partitionRoot(b.homeDirectory, b.projectId!), "plugin-files", FEED_PLUGIN_ID), here = join(folder, files[0]!.file);
  await mkdir(dirname(here), { recursive: true, mode: 0o700 }); await writeFile(here, "幕布 6 米\n音箱 4 只", { mode: 0o600 });
  await writeFile(join(folder, files[5]!.file), "a contract", { mode: 0o600 });

  const view = await pluginFrameBrowser(t, b, FEED_PLUGIN_ID);
  await b.setViewport(1440, 900, false);
  // The desktop shell around the page, and a service that takes as long to answer as is set here.
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: `if (window === top) {
    window.opened = []; window.answersAfter = 0; window.hold = new Set(); window.held = new Map();
    window.__TAURI__ = { core: { invoke: async (name, input) => { window.opened.push([name, ...input.paths]); } } };
    const ask = window.fetch.bind(window);
    window.fetch = async (...given) => {
      const body = String(given[1]?.body ?? "");
      if (body.includes("feed.attachments.save")) {
        const id = /"attachment_id":"([0-9]+)"/.exec(body)[1];
        await new Promise(done => window.hold.has(id) ? window.held.set(id, done) : setTimeout(done, window.answersAfter));
      }
      return ask(...given);
    };
  }` }, b.sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${FEED_PLUGIN_ID}` }, b.sessionId));
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(reviewEvidenceUrl("124-5/"), { recursive: true });
    const { data } = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
    await writeFile(reviewEvidenceUrl(`124-5/${name}.png`), Buffer.from(data, "base64"));
  };
  const row = `[data-feed-item-id="${item.item_id}"][data-feed-entry-id]`, file = (id: string) => `[data-feed-attachment="${id}"]`;
  await view.waitFor(`document.querySelector('${row}')?.checkVisibility()`, 30_000);
  await view.click(row);
  await view.waitFor(`document.querySelectorAll('[data-feed-attachment]').length === 7`);
  assert.deepEqual(await view.evaluate(`[...document.querySelectorAll('[data-feed-attachment]')].map(node => {
    const name = node.querySelector('strong'), open = node.querySelector('button[data-feed-attachment-action=open]');
    const others = [...node.querySelectorAll('button:not([data-feed-attachment-action=open])')].map(button => button.innerText);
    return [name.textContent, node.querySelector('small').textContent, open?.contains(name) ? open.getAttribute('aria-label') : null, ...others];
  })`), [
    ["布景清单.txt", "1.2 MB", "打开「布景清单.txt」", "提问", "放进…"], ["报价.xls", "86 KB · 仅支持提问，不能在这里打开", null, "提问"],
    ["合同扫描.pdf", "40 MB", "打开「合同扫描.pdf」", "提问"], ["搭建录像.mov", "18 MB", "打开「搭建录像.mov」"],
    ["灯光控制.exe", "3 MB · 只支持保存，无法在这里打开", null], ["合同.docx", "41 KB", "打开「合同.docx」", "提问"],
    ["预算.xlsx", "20 KB", "打开「预算.xlsx」", "提问"]]);
  assert.ok(await view.evaluate(`(() => {
    const name = document.querySelector('${file("1")} strong'), size = document.querySelector('${file("1")} small');
    const body = document.querySelector('.feed-rich-content');
    return parseFloat(getComputedStyle(name).fontSize) < parseFloat(getComputedStyle(body).fontSize)
      && size.getBoundingClientRect().top < name.getBoundingClientRect().bottom
      && !document.querySelector('[data-feed-main-files]');
  })()`), "with a message to read, the name and size share one quiet line");
  await shot("wide-list");

  await view.click(`${file("1")} strong`);
  await b.waitFor(`document.querySelector('#side-panel')?.innerText.includes('幕布 6 米')`, 15_000);
  await shot("wide-open-beside");

  await view.click(`${file("1")} [data-feed-attachment-action=ask]`);
  await b.waitFor("document.body.innerText.includes('引用：布景清单.txt')", 15_000);
  await shot("wide-ask");

  // 114-2: whatever plugin takes files takes this one, chosen where everything else is put somewhere; what was made can be taken back.
  // Another file, asked about just before, arrives while this one is still awaited: the message is drawn again, and the list opens all the same.
  await b.evaluate("window.hold = new Set(['1', '6']); true");
  await view.click(`${file("6")} [data-feed-attachment-action=ask]`);
  await b.waitFor("window.held.has('6')");
  await view.click(`${file("1")} [data-feed-attachment-action=put]`);
  await b.waitFor("window.held.has('1')");
  await view.evaluate(`window.pressed = document.querySelector('${file("1")} [data-feed-attachment-action=put]:disabled'); true`);
  await b.evaluate("window.held.get('6')(); true");
  await view.waitFor("!window.pressed?.isConnected", 15_000);
  await b.evaluate("window.hold.clear(); window.held.get('1')(); true");
  const place = "[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].find(item => item.textContent.startsWith('文档'))";
  // On a computer so busy that the press is too old by then, the person is told to press again; nothing at all is never the answer.
  await b.waitFor(`${place} || document.body.innerText.includes('「布景清单.txt」已保存到本机，请再次点击「放进…」。')`, 15_000);
  if (!await b.evaluate(`Boolean(${place})`)) await view.click(`${file("1")} [data-feed-attachment-action=put]`);
  await b.waitFor(place, 15_000);
  await shot("wide-put");
  await b.evaluate(`${place}.click(); true`);
  await b.waitFor("document.body.innerText.includes('已添加到「文档」')", 15_000);

  // The shell opens a program only within five seconds of a press: after a longer download the person is told, and the next press opens it.
  await b.evaluate("window.answersAfter = 5_300; true");
  await view.click(`${file("6")} [data-feed-attachment-action=open]`);
  await b.waitFor("document.body.innerText.includes('「合同.docx」已保存到本机，请再次选择文件名打开。')", 15_000);
  await shot("wide-open-again");
  assert.deepEqual(await b.evaluate("window.opened"), []);
  await b.evaluate("window.answersAfter = 0; true");
  // On a computer so busy that the answer takes that long by itself, the person is told again and presses again. What each press led to
  // is waited for: the row is drawn again after the first download, so a button that can be pressed does not say that a press is over.
  for (let press = 0; press < 5 && !await b.evaluate("window.opened.length"); press++) {
    await view.waitFor(`document.querySelector('${file("6")} [data-feed-attachment-action=open]')?.disabled === false`, 30_000);
    await view.click(`${file("6")} [data-feed-attachment-action=open]`);
    await b.waitFor("window.opened.length > 0", 15_000).catch(() => undefined);
  }
  assert.deepEqual(await b.evaluate("window.opened"), [["files_open", files[5]!.file]]);

  // No account is connected here: the row says so where it stands, and the button can be pressed again.
  await view.click(`${file("7")} [data-feed-attachment-action=open]`);
  await view.waitFor(`document.querySelector('${file("7")} small')?.textContent.includes('账号未连接')`, 15_000);
  assert.equal(await view.evaluate(`document.querySelector('${file("7")} [data-feed-attachment-action=open]').disabled`), false);
  await shot("wide-failed");
  await b.setViewport(390, 780, false);
  await view.evaluate(`document.querySelector('${file("7")}').scrollIntoView({ block: 'center' }); true`);
  assert.equal(await view.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, "a narrow page does not scroll sideways");
  await shot("narrow-list");
});

test("a file-only message leads with its file and opens the actual contents only on request", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", seedBoard, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const projectId = b.projectId!, feed = createLocalFeedApplication(b.store.db, undefined, projectId);
  const source = feed.sources.upsert({ ...accountSourceRecord("gmail", { status: "active" }), project_id: projectId });
  const content = "市内运输 1120 元，装卸 160 元", name = "运输报价单.txt";
  const { item } = feed.ingestItem({ source, externalId: "files-only", title: "运输报价已更新", summary: "", body: "",
    kind: "message", occurredAt: new Date().toISOString(), attention: false,
    attachments: [{ attachment_id: "costs", name, media_type: "text/plain", byte_length: Buffer.byteLength(content) }] });
  const sql = fromProjectConnection(feedDatabaseOf(b.store.db, projectId));
  const files = new FeedAttachments({ feed, projectId, sql, files: undefined, connector: undefined, materials: undefined }).views(feed.getFeedItem(projectId, item.item_id));
  const path = join(partitionRoot(b.homeDirectory, projectId), "plugin-files", FEED_PLUGIN_ID, files[0]!.file);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, content, { mode: 0o600 });
  const view = await pluginFrameBrowser(t, b, FEED_PLUGIN_ID);
  await b.setViewport(1440, 900, false);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${projectId}/?openPlugin=${FEED_PLUGIN_ID}` }, b.sessionId));
  const row = `[data-feed-item-id="${item.item_id}"][data-feed-entry-id]`;
  await view.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await view.click(row);
  const open = "[data-feed-main-files] [data-feed-attachment-action=open]";
  await view.waitFor(`document.querySelector('${open}')?.checkVisibility()`);
  assert.ok(await view.evaluate(`(() => {
    const file = document.querySelector('${open}');
    return file.innerText.includes('${name}') && file.innerText.includes('打开')
      && !document.querySelector('.feed-detail-body') && !document.body.innerText.includes('${content}');
  })()`), "there is a named open action instead of an empty-body warning");
  assert.equal(await b.evaluate(`document.querySelector('#side-panel')?.innerText.includes('${content}') ?? false`), false);
  await view.click(open);
  await b.waitFor(`document.querySelector('#side-panel')?.innerText.includes('${content}')`, 15_000);
});
