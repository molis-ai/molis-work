import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { homePrompts, replyLanguage } from "@molis-ai/molis-work-app-local-host";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { recordingTextModel, wireSystem, wireText } from "./fixtures/recording-text-model.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { pageText } from "./fixtures/page-text.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

test("Inbox restores an unedited preset in the current language and preserves an identical manual edit through Pages retries", { timeout: 140_000 }, async t => {
  let model: Awaited<ReturnType<typeof recordingTextModel>>;
  let answer = "  \n"; // A blank draft fails through Pages validation and leaves a recoverable generation.
  const b = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["feed", "inbox", "pages"],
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
  feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual");
  const inbox = await pluginFrameBrowser(t, b, builtinPluginUuid("inbox"));
  const target = '[data-inbox-compose][open] textarea[name="instructions"]';
  const field = `document.querySelector('${target}')`;
  const verify = "inbox.client.list-open-questions-available-evidence-missing-evidence-practica";
  const compose = "inbox.client.write-concise-synthesis-selected-materials-separate-facts-author";
  const open = async (locale: "zh" | "en" | "ja", width: number) => {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 840, deviceScaleFactor: 1, mobile: false }, sessionId);
    const url = `${b.origin}/locale?lang=${locale}&next=/projects/${projectId}/?openPlugin=${builtinPluginUuid("inbox")}`;
    await b.navigate(() => command("Page.navigate", { url }, sessionId));
    await inbox.waitFor("document.querySelector('[data-inbox-row]')");
    await inbox.click("[data-inbox-row]");
    await inbox.waitFor(`document.querySelector('[data-inbox-compose-mode="verify"]')?.offsetWidth`);
    return pageText(locale, "inbox", "pages");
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
        const title = dialog.querySelector("input[name=title]").getBoundingClientRect();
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
      document.querySelectorAll('[data-inbox-compose-results] [data-inbox-compose-request]').length === ${count}`, 30_000);
    const saved = stored();
    assert.equal(saved.length, count);
    assert.ok(saved.every(row => row.status === "failed" && row.document_id === null));
    return saved[0]!;
  };
  const later = async () => {
    await inbox.click("[data-inbox-compose] footer [data-inbox-compose-close]");
    await inbox.waitFor("!document.querySelector('[data-inbox-compose][open]')");
  };
  const restore = async (id: string) => {
    const selector = `[data-inbox-entry-results] [data-inbox-compose-request="${id}"] button`;
    await inbox.waitFor(`document.querySelector('${selector}')?.offsetWidth`);
    await inbox.click(selector);
  };
  const zh = await open("zh", 1440);
  await inbox.click('[data-inbox-compose-mode="compose"]');
  await inbox.waitFor(field);
  assert.equal(await inbox.evaluate(field + ".value"), zh(compose));
  await later();
  await inbox.click('[data-inbox-compose-mode="verify"]');
  await checkEditor(zh(verify), "verify-zh");
  await later();
  assert.equal(sent.length, 0);
  assert.deepEqual(uses(), [], "closing the editor does not use an instruction");

  const en = await open("en", 1024);
  await inbox.click('[data-inbox-compose-open=""]');
  await checkEditor(en(verify), "verify-en");
  const original = await submit(1);
  assert.equal(original.error, en("pages.generate.empty-result"));
  assert.equal(original.mode, "verify");
  assert.equal(original.instructions, "");
  assert.equal(original.inputs[0]?.title, title);
  await later();
  const ja = await open("ja", 390);
  await restore(original.request_id);
  await checkEditor(ja(verify), "verify-ja");
  const retry = await submit(1);
  assert.equal(retry.error, ja("pages.generate.empty-result"));
  assert.equal(retry.request_id, original.request_id);
  assert.equal(retry.request_hash, original.request_hash);
  assert.deepEqual(retry.inputs, original.inputs);
  assert.equal(sent.length, 2);
  for (const prompt of sent.map(wireText)) {
    assert.ok(prompt.includes(title));
    assert.ok(![zh(verify), en(verify), ja(verify)].some(text => prompt.includes(text)));
  }
  await inbox.evaluate(`(() => {
    const el = ${field};
    el.focus();
    el.select();
  })()`);
  await command("Input.insertText", { text: ja(verify) }, sessionId);
  const manual = await submit(2);
  assert.notEqual(manual.request_id, original.request_id);
  assert.notEqual(manual.request_hash, original.request_hash);
  assert.equal(manual.mode, undefined);
  assert.equal(manual.instructions, ja(verify));
  assert.equal(sent.length, 3);
  assert.ok(wireText(sent[2]!).includes(ja(verify)));
  await later();
  await open("zh", 1440);
  const resultText = (id: string) => inbox.evaluate<string>(`document.querySelector('[data-inbox-entry-results] [data-inbox-compose-request="${id}"] span').textContent`);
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
  assert.equal(sent.length, 3);

  answer = "Sales figures still need independent verification.";
  await inbox.click("[data-inbox-compose] button[type=submit]");
  const pages = await pluginFrameBrowser(t, b, builtinPluginUuid("pages"));
  await pages.waitFor(`document.querySelector(".ProseMirror")?.textContent.includes(${JSON.stringify(answer)})`, 30_000);
  const records = stored();
  assert.equal(records.length, 2);
  const completed = records.find(row => row.request_id === original.request_id)!;
  assert.equal(completed.status, "completed");
  assert.ok(completed.document_id);
  assert.equal(completed.mode, "verify");
  assert.deepEqual(completed.inputs, original.inputs);
  assert.equal(records.find(row => row.request_id === manual.request_id)?.status, "failed");
  await open("en", 1024);
  await inbox.waitFor(`document.querySelector('[data-inbox-entry-results] [data-inbox-compose-request="${original.request_id}"] button')`);
  assert.ok((await resultText(manual.request_id)).includes(en("pages.generate.empty-result")));
  await open("ja", 390);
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
  await capture("resume-ja-narrow");
  await inbox.click(back);
  await inbox.waitFor("!document.querySelector('[data-inbox-compose][open]')");
  assert.equal(sent.length, 4, "reopening the original Inbox entry makes no further model call");
  const base = registry.inForce(owner, id);
  const notice = registry.uses(MATERIALS_NOTICE.owner_id + "/" + MATERIALS_NOTICE.prompt_id);
  const receipts = uses();
  assert.equal(receipts.length, 4);
  assert.equal(new Set(receipts.map(use => use.call_id)).size, 4);
  assert.ok(receipts.every(use => use.hash === base.use.hash && notice.some(n => n.call_id === use.call_id)));
  for (const [index, locale] of (["en", "ja", "ja", "zh"] as const).entries()) {
    const wire = sent[index]!, system = wireSystem(wire), user = wireText(wire);
    const block = extractFencedMaterials(user);
    assert.ok(block);
    // A manual edit makes a new request with its own capture time. A retry of either must use its saved inputs.
    const saved = index === 2 ? manual : original;
    assert.deepEqual(block.data, { source: id, title: saved.title, inputs: saved.inputs });
    const task = index === 2 ? ja(verify) : JSON.stringify({ mode: "verify" });
    assert.ok(user.includes(task + "\n" + block.block));
    assert.equal(system.split(base.body.trim()).length, 2);
    assert.ok(!system.includes(title) && !system.includes(ja(verify)));
    for (const lang of ["en", "zh", "ja"] as const) {
      assert.equal(system.split(replyLanguageLine(replyLanguage(lang).name)).length, lang === locale ? 2 : 1);
    }
  }
});
