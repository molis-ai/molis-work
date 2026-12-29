import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { homePrompts, replyLanguage } from "@molis-ai/molis-work-app-local-host/testing";
import type { PagesGenerationRecord } from "@molis-ai/molis-work-plugin-pages/contract";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { recordingTextModel, wireSystem, wireText } from "./fixtures/recording-text-model.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { observePageRefresh, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { pageText } from "./fixtures/page-text.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

type Locale = "zh" | "en" | "ja";
const verify = "inbox.client.list-open-questions-available-evidence-missing-evidence-practica";
const verifyTask = JSON.stringify({ mode: "verify" });
const zh = pageText("zh", "inbox", "pages");
const en = pageText("en", "inbox", "pages");
const ja = pageText("ja", "inbox", "pages");
/** What Pages stores for a blank draft: a diagnostic for developers, never the words a person reads. */
const EMPTY_DRAFT_DIAGNOSTIC = "Writing model returned an empty draft";
const field = `document.querySelector('[data-inbox-compose][open] textarea[name="instructions"]')`;

async function prepareInbox(t: TestContext) {
  let model: Awaited<ReturnType<typeof recordingTextModel>>;
  let answer: string | Promise<string> = "  \n"; // A blank draft fails through Pages validation and leaves a recoverable generation.
  const holdReply = () => {
    const pending = Promise.withResolvers<string>();
    answer = pending.promise;
    t.after(() => pending.resolve(""));
    return pending.resolve;
  };
  const b = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["feed", "inbox", "pages"],
    requireChrome: true,
    prepareHome: async home => { model = await recordingTextModel(t, home, () => answer); },
  });
  assert.ok(b?.projectId);
  const { projectId, store, command, sessionId } = b;
  const sent = model!.requests;
  const registry = homePrompts(b.homeDirectory);
  const owner = builtinPluginUuid("pages"), id = "pages.generate-from-materials";
  const uses = () => registry.uses(owner + "/" + id);
  const capture = async (name: string) => {
    if (!process.env.BL_SCREENSHOT_DIR) return;
    await b.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(`${process.env.BL_SCREENSHOT_DIR}/${name}.png`, Buffer.from(shot.data, "base64"));
  };
  const feed = createLocalFeedApplication(store.db);
  const { source } = await createLocalFeedSourceService(store.db, projectId).register({
    kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "example-news" },
  });
  const title = "行业简报称新产品销量翻倍";
  const { item } = feed.ingestItem({ source, externalId: "example-news", title, summary: "报道没有列出销量基数和统计口径。",
    body: "报道只引述了厂商的说法，原始销售数据尚未公开。", occurredAt: new Date().toISOString(), attention: false });
  const { entry } = feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual");
  const inbox = await pluginFrameBrowser(t, b, builtinPluginUuid("inbox"));
  const open = async (locale: Locale, width: number) => {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 840, deviceScaleFactor: 1, mobile: false }, sessionId);
    const url = `${b.origin}/locale?lang=${locale}&next=/projects/${projectId}/?openPlugin=${builtinPluginUuid("inbox")}`;
    await b.navigate(() => command("Page.navigate", { url }, sessionId));
    await inbox.waitFor("document.querySelector('[data-inbox-row]:not([hidden])')");
    await inbox.click("[data-inbox-row]:not([hidden])");
    await inbox.waitFor("document.querySelector('[data-inbox-detail]:not([hidden]) [data-inbox-more]')?.checkVisibility()");
  };
  const choose = async (mode: "compose" | "verify") => {
    const detail = "[data-inbox-detail]:not([hidden])";
    const direct = await inbox.evaluate(`document.querySelector('${detail} .inbox-ai')?.checkVisibility()`);
    await inbox.click(detail + (direct ? " .inbox-ai" : " [data-inbox-more]"));
    await inbox.click(`[data-inbox-detail]:not([hidden]) [data-inbox-compose-mode="${mode}"]`);
  };
  const checkEditor = async (expected: string, name: string) => {
    await inbox.waitFor(field);
    assert.equal(await inbox.evaluate(field + ".value"), expected);
    assert.equal(await inbox.evaluate("document.querySelectorAll('[data-inbox-compose] input[name=entry_key]:checked').length"), 1);
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme },
        { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
      await b.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
      assert.ok(await inbox.evaluate(`(() => {
        const dialog = document.querySelector("[data-inbox-compose]");
        const submit = dialog.querySelector("button[type=submit]").getBoundingClientRect();
        const box = dialog.querySelector("fieldset").getBoundingClientRect();
        const item = dialog.querySelector("input[name=entry_key]:checked").getBoundingClientRect();
        const title = dialog.querySelector("[name=title]").getBoundingClientRect();
        const body = dialog.querySelector(".mw-form__body");
        return item.height > 0 && item.top >= box.top && item.bottom <= box.bottom && box.bottom <= title.top &&
          body.scrollWidth <= body.clientWidth + 1 && dialog.scrollWidth <= dialog.clientWidth + 1 && submit.width > 0 && submit.left >= 0 &&
          submit.right <= innerWidth + 1 && submit.top >= 0 && submit.bottom <= innerHeight + 1;
      })()`), name);
      await capture(name + "-" + theme);
    }
  };
  const stored = () => {
    const pages = openPagesStore(b.homeDirectory, projectId);
    try { return pages.generations().items; }
    finally { pages.close(); }
  };
  const submit = async (count: number) => {
    await inbox.click("[data-inbox-compose] button[type=submit]");
    await inbox.waitFor(`!document.querySelector('[data-inbox-compose] button[type=submit]').disabled &&
      document.querySelector('[data-inbox-compose-status]').textContent &&
      document.querySelectorAll('[data-inbox-compose-results] [data-inbox-compose-request]').length === ${count}`, 90_000);
    const saved = stored();
    assert.equal(saved.length, count);
    assert.ok(saved.every(row => row.status === "failed" && row.document_id === null));
    return saved[0]!;
  };
  /** The words the Inbox shows for a request's failure, in the page's current language: in the open dialog's list, or the entry's own. */
  const resultText = (id: string, area = "[data-inbox-entry-results]") => inbox.evaluate<string>(`document.querySelector('${area} [data-inbox-compose-request="${id}"] span').textContent`);
  /** The stored row keeps the developer diagnostic only; the person reads the dictionary words, so those are checked where they are shown. */
  const checkFailure = async (record: { request_id: string; error?: string | null }, words: string) => {
    assert.equal(record.error, EMPTY_DRAFT_DIAGNOSTIC);
    assert.ok((await resultText(record.request_id, "[data-inbox-compose-results]")).includes(words), words);
  };
  const submitOriginal = async (words: string) => {
    const original = await submit(1);
    await checkFailure(original, words);
    assert.equal(original.mode, "verify");
    assert.equal(original.instructions, "");
    assert.equal(original.inputs[0]?.title, title);
    return original;
  };
  const saveToPages = async (text: string) => {
    answer = text;
    await inbox.click("[data-inbox-compose] button[type=submit]");
    const pages = await pluginFrameBrowser(t, b, builtinPluginUuid("pages"));
    await pages.waitFor(`document.querySelector(".ProseMirror")?.textContent.includes(${JSON.stringify(answer)})`, 90_000);
    return stored();
  };
  const later = async () => {
    await inbox.click("[data-inbox-compose] footer [data-inbox-compose-close]");
    await inbox.waitFor("!document.querySelector('[data-inbox-compose][open]')");
  };
  const restore = async (id: string) => {
    const selector = `[data-inbox-entry-results] [data-inbox-compose-request="${id}"] button`;
    await inbox.waitFor(`document.querySelector('${selector}')?.offsetWidth`);
    await inbox.click(selector);
    // Opening the dialog fills the editor immediately, but its result list loads separately.
    await inbox.waitFor(`document.querySelector('[data-inbox-compose][open] [data-inbox-compose-request="${id}"]')`);
  };
  const checkCalls = (expected: { locale: Locale; saved: PagesGenerationRecord; task: string }[]) => {
    const base = registry.inForce(owner, id);
    const notice = registry.uses(MATERIALS_NOTICE.owner_id + "/" + MATERIALS_NOTICE.prompt_id);
    const receipts = uses();
    assert.equal(sent.length, expected.length);
    assert.equal(receipts.length, expected.length);
    assert.equal(new Set(receipts.map(use => use.call_id)).size, expected.length);
    assert.ok(receipts.every(use => use.hash === base.use.hash && notice.some(n => n.call_id === use.call_id)));
    for (const [index, { locale, saved, task }] of expected.entries()) {
      const wire = sent[index]!, system = wireSystem(wire), user = wireText(wire);
      const block = extractFencedMaterials(user);
      assert.ok(block);
      // An edit gets a new capture time. A retry must reuse the original inputs.
      assert.deepEqual(block.data, { source: id, title: saved.title, inputs: saved.inputs });
      assert.ok(user.includes(task + "\n" + block.block));
      assert.ok(user.includes(title));
      if (task === verifyTask) assert.ok(![zh(verify), en(verify), ja(verify)].some(text => user.includes(text)));
      assert.equal(system.split(base.body.trim()).length, 2);
      assert.ok(!system.includes(title) && !system.includes(ja(verify)));
      for (const lang of ["en", "zh", "ja"] as const) {
        assert.equal(system.split(replyLanguageLine(replyLanguage(lang).name)).length, lang === locale ? 2 : 1);
      }
    }
  };
  return { b, inbox, feed, source, entry, sent, uses, open, choose, checkEditor, submit, submitOriginal, resultText, checkFailure, saveToPages, later, restore, capture, checkCalls, holdReply, stored };
}

test("IPRV-03 Inbox paging keeps the directory, restored tab and undo when the title exceeds the frame limits", async t => {
  const { b, inbox, feed, source } = await prepareInbox(t);
  const title = "报".repeat(4001);
  const { item } = feed.ingestItem({ source, externalId: "long-title", title, summary: "核对报价", body: null, occurredAt: new Date().toISOString(), attention: false });
  const { entry } = feed.ensureInboxEntryForFeedItem(b.projectId!, item.item_id, "manual");
  const key = attentionEntryKey(entry);
  const owner = builtinPluginUuid("inbox");
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${owner}` }, b.sessionId));
  await inbox.waitFor("document.querySelectorAll('[data-inbox-row]').length === 2");
  await b.click("[data-directory-toggle]");
  const other = `[data-directory-plugin="${owner}"]:not([data-directory-row="${key}"])`;
  await b.waitFor(`document.querySelector('${other}')?.checkVisibility()`);
  await b.click(other);
  const step = "[data-inbox-detail]:not([hidden]) [data-inbox-step]:enabled";
  await inbox.waitFor(`document.querySelector('${step}')?.checkVisibility()`);
  await inbox.click(step);
  const heading = `document.querySelector('[data-inbox-detail="${key}"]:not([hidden]) h1')`;
  await inbox.waitFor(`${heading}?.checkVisibility()`);
  assert.equal(await inbox.evaluate(`${heading}.textContent`), title);
  await b.waitFor(`document.querySelector('[data-directory-row="${key}"][aria-current]')`);
  await b.reloadPage();
  await inbox.waitFor(`${heading}?.checkVisibility()`);
  assert.equal(await inbox.evaluate(`${heading}.textContent`), title);
  // Back activates the list tab. A reload must not return to the last paged item.
  const listTab = `document.querySelector('[data-tab-kind=plugin][data-plugin="${owner}"][aria-current]')`;
  const list = "document.querySelector('[data-inbox-list]')?.checkVisibility()";
  const back = "[data-inbox-detail]:not([hidden]) [data-inbox-collapse]";
  const { result } = await inbox.frameCommand<{ result: { objectId: string } }>(
    "Runtime.evaluate", { expression: `document.querySelector('${back}')`, returnByValue: false });
  try {
    const { nodes } = await inbox.frameCommand<{ nodes: { role?: { value: string }; name?: { value: string } }[] }>(
      "Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
    const action = await inbox.evaluate<string>(`document.querySelector('${back}').title`);
    assert.ok(action);
    assert.equal(nodes.find(node => node.role?.value === "button")?.name?.value, action, "Announce the return action");
  } finally {
    await inbox.frameCommand("Runtime.releaseObject", { objectId: result.objectId });
  }
  await inbox.click(back);
  await b.waitFor(`${listTab} && !document.querySelector('[data-directory-plugin="${owner}"][data-directory-row][aria-current]')`);
  await inbox.waitFor(list);
  await b.reloadPage();
  await b.waitFor(listTab);
  await inbox.waitFor(list);
  const row = '[data-inbox-row][data-inbox-entry-key="' + key + '"]';
  await inbox.click(row + " [data-inbox-done]");
  await b.waitFor("document.querySelector('[data-toast-action]')?.checkVisibility()");
  assert.equal(await inbox.evaluate("document.querySelector('" + row + "').hidden"), true);
  await b.click("[data-toast-action]");
  await inbox.waitFor("document.querySelector('" + row + "')?.checkVisibility()");
  assert.equal(await inbox.evaluate("document.querySelector('" + row + " .inbox-title').textContent"), title);
});

test("Inbox opens the directory's attention entry in the page and keeps its detail after the directory closes", async t => {
  const { b, inbox } = await prepareInbox(t);
  const owner = builtinPluginUuid("inbox");
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${owner}` }, b.sessionId));
  await inbox.waitFor("document.querySelector('[data-inbox-row]')?.checkVisibility()");
  const key = await inbox.evaluate<string>("document.querySelector('[data-inbox-row]').dataset.inboxEntryKey");
  const row = `[data-directory-list] [data-directory-plugin="${owner}"]`;
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  assert.equal(await b.evaluate(`document.querySelector('${row}').dataset.directoryRow`), key);
  await b.click(row);
  assert.equal(await b.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "open");
  // UXP-06 (Inbox). The workbench resizes the pane. The message, title and actions share the same reading column.
  const centered = async () => {
    await inbox.waitFor("document.querySelector('[data-inbox-detail]:not([hidden])')?.checkVisibility()");
    const axis = await b.evaluate<number>(`innerWidth / 2 - document.querySelector('iframe[data-plugin-frame="${owner}"]').getBoundingClientRect().left`);
    const { width, measure, offset, aligned } = await inbox.evaluate<{ width: number; measure: number; offset: number; aligned: boolean }>(`(() => {
      const entry = document.querySelector('[data-inbox-detail]:not([hidden])');
      const title = entry.querySelector('h1').getBoundingClientRect();
      const last = entry.querySelector('[data-inbox-more]').getBoundingClientRect();
      const done = entry.querySelector('[data-inbox-action=done]').getBoundingClientRect();
      const preview = entry.querySelector('.inbox-summary').getBoundingClientRect();
      const pane = entry.getBoundingClientRect();
      return { width: pane.width, measure: title.width, offset: (title.left + title.right) / 2 - ${axis},
        aligned: Math.abs(title.right - last.right) < 1 && Math.abs(title.left - preview.left) < 1 &&
          done.bottom <= title.top && title.bottom < preview.top };
    })()`);
    assert.equal(measure, 700);
    assert.ok(Math.abs(offset) < 1);
    assert.ok(aligned);
    return width;
  };
  const withDirectory = await centered();
  assert.ok(withDirectory > 700);
  await b.click("[data-directory-toggle]");
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
  await inbox.waitFor(`document.querySelector('[data-inbox-detail]:not([hidden])').clientWidth > ${withDirectory}`);
  assert.ok(await centered() > withDirectory, "the pane widens without moving the reading column");
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-detail]:not([hidden])').dataset.inboxDetail"), key);

  await b.setViewport(390, 844);
  await b.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, b.sessionId);
  await inbox.frameCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await inbox.waitFor("innerWidth <= 390 && matchMedia('(pointer: coarse)').matches");
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-detail]:not([hidden])').dataset.inboxDetail"), key);
  assert.ok(await inbox.evaluate(`(() => {
    const bar = document.querySelector('[data-inbox-detail]:not([hidden]) .inbox-bar');
    const actions = [...bar.querySelectorAll('button')].filter(button => button.checkVisibility());
    const boxes = actions.map(button => button.getBoundingClientRect());
    return boxes.length === 3 && actions[0].hasAttribute('data-inbox-collapse') && actions[1].dataset.inboxAction === 'done' &&
      actions[2].hasAttribute('data-inbox-more') && boxes.every(box => box.top === boxes[0].top && box.left >= 0 && box.right <= innerWidth &&
        box.height >= 44 && box.width >= 44 && box.bottom <= innerHeight);
  })()`), "back, handle and more fit in one touch row for a single entry");
  await inbox.click("[data-inbox-detail] [data-inbox-more]");
  await inbox.waitFor("document.activeElement?.dataset.contextIntake === 'todo'");
  assert.ok(await inbox.evaluate(`(() => {
    const menu = document.querySelector('[data-inbox-overflow]:popover-open');
    const choices = [...menu.querySelectorAll('[role=menuitem]')];
    return choices.length === 5 && choices[1].dataset.inboxComposeMode === 'compose' && choices[2].dataset.inboxComposeMode === 'verify'
      && choices[3].hasAttribute('data-inbox-original-choice') && choices[4].dataset.inboxAction === 'dismissed'
      && choices.every(item => item.checkVisibility() && item.getBoundingClientRect().height >= 44);
  })()`));
  await inbox.click("[data-inbox-detail] [data-inbox-more]");
  await inbox.click("[data-inbox-detail] [data-inbox-action=done]");
  await b.waitFor(`document.querySelector('[data-tab-kind=plugin][data-plugin="${owner}"][aria-current]')`);
  await inbox.waitFor("document.querySelector('[data-inbox-empty]')?.checkVisibility()");
  await b.waitFor("document.querySelector('[data-toast-action]')?.checkVisibility()");
  await b.click("[data-toast-action]");
  await inbox.waitFor("document.querySelector('[data-inbox-row]:not([hidden])')?.checkVisibility()");
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-row]').dataset.inboxEntryKey"), key);
});

test("Inbox follows partial source reads through recovery without losing the open entry or draft", async t => {
  const { b, inbox, open, choose, later, feed, entry } = await prepareInbox(t);
  // Keep the real stage read and its entries. Only the availability of another source changes.
  b.observePageClient(builtinPluginUuid("inbox"), `${observePageRefresh}
    const read = host.view.readData;
    host.view.readData = async query => {
      const page = await read(query);
      return window.sourceDown ? { ...page, data: { ...page.data, partial: true } } : page;
    };`);
  const refresh = (down: boolean) => inbox.evaluate(`window.sourceDown = ${down}; window.notifyPageRefresh()`);
  const notices = () => inbox.evaluate(`[...document.querySelectorAll('[data-inbox-list] [role=status]')].map(el => el.textContent)`);
  const current = () => inbox.evaluate("document.querySelector('[data-inbox-detail]:not([hidden])')?.dataset.inboxDetail");
  await open("zh", 1024);
  const key = await current();
  assert.ok(key);
  assert.deepEqual(await notices(), []);
  await choose("compose");
  await inbox.waitFor(field);
  await inbox.evaluate(`${field}.focus(); ${field}.select()`, undefined, "person");
  const draft = "保留原文，补上统计口径";
  await b.command("Input.insertText", { text: draft }, b.sessionId);
  assert.equal(await inbox.evaluate(field + ".value"), draft);
  await refresh(true);
  assert.deepEqual(await notices(), [zh("inbox.ui.partial-load")]);
  assert.equal(await current(), key);
  assert.equal(await inbox.evaluate(field + ".value"), draft);
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-compose] input[name=entry_key]:checked')?.value"), key);
  await later();
  await inbox.click("[data-inbox-collapse]");
  await inbox.waitFor("document.querySelector('[data-inbox-list]')?.checkVisibility()");
  await refresh(true);
  assert.deepEqual(await notices(), [zh("inbox.ui.partial-load")]);
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-list] [role=status]').checkVisibility()"), true);
  await refresh(false);
  assert.deepEqual(await notices(), []);
  await inbox.click("[data-inbox-row]");
  await inbox.click("[data-inbox-detail] .inbox-ai");
  await inbox.waitFor("document.activeElement?.dataset.inboxComposeMode === 'compose'");
  feed.setInboxEntryStatus(b.projectId!, entry.entry_id, "done");
  await refresh(false);
  await inbox.waitFor("document.querySelector('[data-inbox-action=open]')?.checkVisibility()");
  assert.equal(await inbox.evaluate("!!document.querySelector(':popover-open, [data-inbox-compose-mode]')"), false);
  assert.equal(await inbox.evaluate("document.activeElement?.tagName"), "H1");
});

test("Inbox presets use only the current message, with a separate way back to edits and retries", { timeout: 180_000 }, async t => {
  const { b, inbox, feed, source, open, choose, later, submit, restore, sent, capture, holdReply, stored } = await prepareInbox(t);
  const { item } = feed.ingestItem({ source, externalId: "server-move", title: "供应商机房迁移通知", summary: "请确认维护时间", body: null,
    occurredAt: new Date().toISOString(), attention: false });
  feed.ensureInboxEntryForFeedItem(b.projectId!, item.item_id, "manual");
  const detail = "[data-inbox-detail]:not([hidden])";
  const current = () => inbox.evaluate<string>(`document.querySelector('${detail}').dataset.inboxDetail`);
  const checked = () => inbox.evaluate<string[]>("[...document.querySelectorAll('[data-inbox-compose] [name=entry_key]:checked')].map(input => input.value).sort()");
  const step = () => inbox.click(detail + " [data-inbox-step]:enabled");
  await open("zh", 1024);
  const first = await current();
  await choose("compose");
  await later();
  await step();
  const second = await current();
  assert.notEqual(first, second);
  await choose("verify");
  await inbox.waitFor(field);
  assert.deepEqual(await checked(), [second]);
  assert.equal(await inbox.evaluate(field + ".value"), zh(verify));
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-compose-submit]').textContent"), "生成核查清单");
  const request = await submit(1);
  assert.equal(request.mode, "verify");
  assert.deepEqual(request.inputs.map(input => input.entry_id), [second]);
  assert.equal(request.instructions, "");
  await later();

  await step();
  await choose("compose");
  await inbox.waitFor(field);
  assert.deepEqual(await checked(), [first]);
  assert.equal(await inbox.evaluate(field + ".value"), zh("inbox.client.write-concise-synthesis-selected-materials-separate-facts-author"));
  await inbox.click("[data-inbox-compose] [name=entry_key]:not(:checked)");
  const words = "把两条材料整理成表格，保留时间";
  await inbox.evaluate(`${field}.focus(); ${field}.select()`, undefined, "person");
  await b.command("Input.insertText", { text: words }, b.sessionId);
  await later();
  await step();
  await choose("verify");
  await inbox.waitFor(field);
  assert.deepEqual(await checked(), [second]);
  assert.equal(await inbox.evaluate(field + ".value"), zh(verify));
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-drafts] button').textContent"), "继续编辑含 2 条材料的草稿");
  await capture("separate-presets");
  await inbox.click("[data-inbox-drafts] button");
  assert.deepEqual(await checked(), [first, second].sort());
  assert.equal(await inbox.evaluate(field + ".value"), words);
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-compose-submit]').textContent"), "生成文稿");
  await later();
  await restore(request.request_id);
  assert.deepEqual(await checked(), [second]);
  // The retry finishes after the person has opened another preset. It belongs in history, not over the new editor.
  const reply = holdReply();
  await inbox.click("[data-inbox-compose] button[type=submit]");
  await inbox.waitFor("document.querySelector('[data-inbox-compose] button[type=submit]').disabled");
  await later();
  await choose("compose");
  await inbox.waitFor(field);
  reply("核查清单已整理。");
  await inbox.waitFor(`document.querySelector('[data-inbox-compose-results] [data-inbox-compose-request="${request.request_id}"]')?.textContent.includes("${zh("inbox.client.generated")}")`, 90_000);
  assert.equal(await inbox.evaluate(field + ".value"), zh("inbox.client.write-concise-synthesis-selected-materials-separate-facts-author"));
  assert.deepEqual(stored().map(row => [row.request_id, row.status]), [[request.request_id, "completed"]]);
  assert.equal(sent.length, 2);
});

test("Inbox keeps a handled material in a restored draft and retries the original two snapshots after reload", { timeout: 180_000 }, async t => {
  const { b, inbox, feed, source, open, choose, later, submit, restore, checkCalls, sent, capture } = await prepareInbox(t);
  const { item } = feed.ingestItem({ source, externalId: "report", title: "原始统计表", summary: "含统计口径", body: null,
    occurredAt: new Date().toISOString(), attention: false });
  feed.ensureInboxEntryForFeedItem(b.projectId!, item.item_id, "manual");
  await open("zh", 1024);
  const handled = await inbox.evaluate<string>("document.querySelector('[data-inbox-detail]:not([hidden])').dataset.inboxDetail");
  const addOther = () => inbox.click("[data-inbox-compose] [name=entry_key]:not(:checked)");
  await choose("verify");
  await addOther();
  const original = await submit(1);
  assert.equal(original.inputs.length, 2);
  await later();
  await choose("compose");
  await addOther();
  await later();
  await inbox.click("[data-inbox-detail]:not([hidden]) [data-inbox-action=done]");
  await b.waitFor("document.querySelector('[data-toast-action]')?.checkVisibility()");
  await open("zh", 1024);
  await inbox.waitFor(`document.querySelector('[data-inbox-row][data-inbox-status=done]')?.dataset.inboxEntryKey === ${JSON.stringify(handled)}`);
  const checkPair = async () => {
    const selected = await inbox.evaluate<string[]>("[...document.querySelectorAll('[data-inbox-compose] [name=entry_key]:checked')].map(input => input.value).sort()");
    assert.deepEqual(selected, original.inputs.map(input => input.entry_id).sort());
    const label = await inbox.evaluate<string>(`[...document.querySelectorAll('[data-inbox-compose] [name=entry_key]')].find(input => input.value === ${JSON.stringify(handled)}).labels[0].innerText`);
    assert.ok(label.includes(zh("inbox.projection.completed")));
  };
  await choose("verify");
  await inbox.click("[data-inbox-drafts] button");
  await checkPair();
  await inbox.click("[data-inbox-compose] button[type=submit]");
  await inbox.waitFor(`document.querySelector('[data-inbox-compose-status]').textContent.includes(${JSON.stringify(zh("inbox.error.reopen-required"))})`);
  assert.equal(sent.length, 1, "a new draft cannot silently drop a closed item or use its snapshot");
  await later();
  await restore(original.request_id);
  await checkPair();
  await capture("retry-after-handling");
  const retry = await submit(1);
  assert.equal(retry.request_id, original.request_id);
  assert.deepEqual(retry.inputs, original.inputs);
  checkCalls([original, retry].map(saved => ({ locale: "zh", saved, task: verifyTask })));
});

test("Inbox restores an unedited preset in the current language and retries the same Pages request", { timeout: 300_000 }, async t => {
  const { inbox, sent, uses, open, choose, checkEditor, submitOriginal, submit, checkFailure, later, restore, checkCalls } = await prepareInbox(t);
  const compose = "inbox.client.write-concise-synthesis-selected-materials-separate-facts-author";
  await open("zh", 1440);
  await choose("compose");
  await inbox.waitFor(field);
  assert.equal(await inbox.evaluate(field + ".value"), zh(compose));
  await later();
  await choose("verify");
  await checkEditor(zh(verify), "verify-zh");
  await later();
  assert.equal(sent.length, 0);
  assert.deepEqual(uses(), [], "closing the editor does not use an instruction");

  await open("en", 1024);
  // Reopen the saved draft from the list. A preset button on the detail page would choose a mode again.
  await inbox.click("[data-inbox-collapse]");
  await inbox.waitFor("document.querySelector('[data-inbox-list]')?.checkVisibility()");
  await inbox.click("#inbox-page-more-button");
  await inbox.click('[data-inbox-compose-open=""]');
  await checkEditor(en(verify), "verify-en");
  const original = await submitOriginal(en("pages.generate.empty-result"));
  await later();
  await open("ja", 390);
  await restore(original.request_id);
  await checkEditor(ja(verify), "verify-ja");
  const retry = await submit(1);
  await checkFailure(retry, ja("pages.generate.empty-result"));
  assert.equal(retry.request_id, original.request_id);
  assert.equal(retry.request_hash, original.request_hash);
  assert.deepEqual(retry.inputs, original.inputs);
  checkCalls([
    { locale: "en", saved: original, task: verifyTask },
    { locale: "ja", saved: original, task: verifyTask },
  ]);
});

test("IPRV-02 Resuming an Inbox document keeps its long multiline title, instructions and original request", { timeout: 180_000 }, async t => {
  const { b, inbox, open, restore, saveToPages, sent } = await prepareInbox(t);
  const path = `/projects/${b.projectId}/api/plugins/${builtinPluginUuid("inbox")}`;
  const { items } = await b.web.get<{ items: { entry_key: string }[] }>(path + "/entries");
  const original = { entry_keys: [items[0]!.entry_key], request_id: "inbox-owner-text",
    title: "行业简报\r\n販売数の変化" + "報".repeat(UI_ITEM_TITLE_LIMIT), instructions: "保持  两个空格\r\n\r\nVerify the source." };
  await assert.rejects(b.web.post(path + "/pages", original), (error: { code?: string }) =>
    error.code === "plugin.model_failed" || error.code === "pages.invalid");
  const history = await b.web.get<{ items: Pick<PagesGenerationRecord, "title" | "instructions" | "status" | "request_hash">[] }>(path + "/pages");
  assert.equal(history.items[0]?.status, "failed");
  assert.equal(history.items[0]?.title, original.title);
  assert.equal(history.items[0]?.instructions, original.instructions);
  await open("en", 1024);
  await restore(original.request_id);
  const formTitle = "document.querySelector('[data-inbox-compose][open] [name=title]')";
  assert.equal(await inbox.evaluate(formTitle + ".value"), original.title.replaceAll("\r\n", "\n"));
  assert.equal(await inbox.evaluate(field + ".value"), original.instructions.replaceAll("\r\n", "\n"));
  const records = await saveToPages("Check the published source.");
  assert.equal(records.length, 1);
  const [saved] = records;
  assert.equal(saved?.request_id, original.request_id);
  assert.equal(saved?.status, "completed");
  assert.equal(saved?.title, original.title);
  assert.equal(saved?.instructions, original.instructions);
  assert.equal(saved?.request_hash, history.items[0]?.request_hash);
  const tab = "document.querySelector('[data-tab-kind=item][aria-current] .tab-item-trigger')?.ariaLabel";
  const named = tab + " === " + JSON.stringify(en("pages.doc.name"));
  await b.waitFor(named);
  await open("en", 1024);
  const show = '[data-inbox-entry-results] [data-inbox-compose-request="' + original.request_id + '"] button';
  await inbox.waitFor("document.querySelector('" + show + "')?.checkVisibility()");
  await inbox.click(show);
  await b.waitFor(named);
  const pages = await pluginFrameBrowser(t, b, builtinPluginUuid("pages"));
  await pages.waitFor("document.querySelector('[data-pages-title]')?.value === " + JSON.stringify(original.title.replaceAll("\r\n", "\n")));
  assert.equal(sent.length, 2);
  for (const request of sent) {
    const body = wireText(request), materials = extractFencedMaterials(body);
    assert.ok(materials && body.includes(original.instructions + "\n" + materials.block));
    assert.deepEqual(materials.data, { source: "pages.generate-from-materials", title: original.title, inputs: saved.inputs });
  }
});

test("Inbox preserves a manual edit identical to the preset when retrying and saving to Pages", { timeout: 300_000 }, async t => {
  const { b, inbox, sent, open, choose, checkEditor, submitOriginal, submit, resultText, saveToPages, later, restore, capture, checkCalls } = await prepareInbox(t);
  await open("ja", 1280);
  await choose("verify");
  await inbox.waitFor(field);
  const original = await submitOriginal(ja("pages.generate.empty-result"));
  assert.equal(await inbox.evaluate(field + ".value"), ja(verify));
  await inbox.evaluate(`(() => {
    const el = ${field};
    el.focus();
    el.select();
  })()`);
  await b.command("Input.insertText", { text: ja(verify) }, b.sessionId);
  const manual = await submit(2);
  assert.notEqual(manual.request_id, original.request_id);
  assert.notEqual(manual.request_hash, original.request_hash);
  assert.equal(manual.mode, undefined);
  assert.equal(manual.instructions, ja(verify));
  assert.equal(sent.length, 2);
  assert.ok(wireText(sent[1]!).includes(ja(verify)));
  await later();
  await open("zh", 1280);
  await restore(manual.request_id);
  const manualLabel = await resultText(manual.request_id), verifyLabel = await resultText(original.request_id);
  assert.ok(manualLabel.includes(zh("inbox.client.custom-instructions")));
  assert.ok(verifyLabel.includes(zh("inbox.ui.verify-first")));
  for (const label of [manualLabel, verifyLabel]) {
    assert.ok(label.includes(zh("pages.generate.empty-result")));
    assert.ok(!label.includes(ja("pages.generate.empty-result")) && !label.includes(ja(verify)));
  }
  await checkEditor(ja(verify), "manual-zh");
  assert.ok(await inbox.evaluate(`(() => {
    const dialog = document.querySelector("[data-inbox-compose]");
    const body = dialog.querySelector(".mw-form__body").getBoundingClientRect();
    const buttons = dialog.querySelectorAll("[data-inbox-compose-results] button");
    return buttons.length === 4 && Array.from(buttons).every(button => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.top >= body.top && box.bottom <= body.bottom + 1;
    });
  })()`), "both choices and their source links fit above the desktop footer");
  await later();
  await restore(original.request_id);
  await inbox.waitFor(field);
  assert.equal(await inbox.evaluate(field + ".value"), zh(verify));
  assert.equal(sent.length, 2);

  const records = await saveToPages("Sales figures still need independent verification.");
  assert.equal(records.length, 2);
  const completed = records.find(row => row.request_id === original.request_id)!;
  assert.equal(completed.status, "completed");
  assert.ok(completed.document_id);
  assert.equal(completed.mode, "verify");
  assert.deepEqual(completed.inputs, original.inputs);
  assert.equal(records.find(row => row.request_id === manual.request_id)?.status, "failed");
  await open("en", 390);
  await inbox.waitFor(`document.querySelector('[data-inbox-entry-results] [data-inbox-compose-request="${original.request_id}"] button')`);
  assert.ok((await resultText(manual.request_id)).includes(en("pages.generate.empty-result")));
  await restore(manual.request_id);
  await inbox.waitFor(field);
  assert.equal(await inbox.evaluate(field + ".value"), ja(verify));
  const back = `[data-inbox-compose-results] [data-inbox-compose-request="${manual.request_id}"] button:last-child`;
  await inbox.waitFor(`document.querySelector('${back}')?.offsetWidth`);
  assert.ok(await inbox.evaluate(`(() => {
    const button = document.querySelector('${back}');
    button.scrollIntoView({ block: "center" });
    const rect = button.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth + 1 && button.scrollWidth <= button.clientWidth + 1 &&
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === button;
  })()`), "the source link remains reachable on a narrow screen");
  await capture("resume-en-narrow");
  await inbox.click(back);
  await inbox.waitFor("!document.querySelector('[data-inbox-compose][open]')");
  assert.equal(sent.length, 3, "reopening the original Inbox entry makes no further model call");
  checkCalls([
    { locale: "ja", saved: original, task: verifyTask },
    { locale: "ja", saved: manual, task: ja(verify) },
    { locale: "zh", saved: original, task: verifyTask },
  ]);
});
