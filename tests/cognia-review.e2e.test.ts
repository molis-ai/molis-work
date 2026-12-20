import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import test from "node:test";
import { COGNIA_PLUGIN_ID, type Draft, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { seedBoard } from "./fixtures/goal-application.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("Cognia shows the original selection error and marks an unsupported citation during review and after adoption without making it a link", { timeout: 90_000 }, async t => {
  const invalid = '選材失败「原答」、source  list\n<em>保留原文</em> & {title}。\n' + "word".repeat(70);
  const answer = { title: "Library review", body: "A claim with no source [S1]", cited: [] };
  const browser = await openGoalBrowser(t, "user", seedBoard, async (_data, options) => {
    if (options?.structured?.name === "knowledge_card") return organizedCard;
    if (options?.structured?.name === "cognia_pick") return invalid;
    assert.equal(options?.structured?.name, "cognia_answer");
    return JSON.stringify(answer);
  }, undefined, undefined, { projectPlugins: ["cognia"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, web, navigate, command, sessionId } = browser;
  assert.ok(projectId);
  const path = `/projects/${projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  const { material } = await web.post<{ material: Material }>(path + "/materials", { title: "Original", body: "A source." });
  const { click, evaluate, waitFor, frameCommand } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const open = async (locale: string, width: number) => {
    await browser.setViewport(width, 900);
    const page = encodeURIComponent(`/projects/${projectId}/?openPlugin=${COGNIA_PLUGIN_ID}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${page}` }, sessionId));
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    await waitFor("document.querySelector('[data-cognia-select]')");
    const pack = new URL(`../plugins/native/cognia/locales/${locale}.json`, import.meta.url);
    const words = JSON.parse(readFileSync(pack, "utf8")).messages;
    assert.equal(await evaluate("document.querySelector('[data-cognia-search]').placeholder"), words["cognia.search.placeholder"]);
    const question = "What does the source say?  保留问题";
    const before = (await web.get<{ drafts: Draft[] }>(path)).drafts;
    await click("[data-cognia-action=query]");
    const textarea = "[data-cognia-dialog] textarea[name=question]";
    await click(textarea);
    await frameCommand("Input.insertText", { text: question });
    await click("[data-cognia-submit]");
    const error = "document.querySelector('[data-cognia-error]')";
    await waitFor(error + "?.checkVisibility()", 20_000);
    assert.equal(await evaluate(`document.querySelector('${textarea}').value`), question);
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
      await waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      const shown = await evaluate<string>(error + ".innerText");
      assert.ok(shown.startsWith(words["cognia.ai.invalid-selection"]), locale + " / " + theme + ": localized refusal");
      assert.ok(shown.includes(invalid), locale + " / " + theme + ": exact plain-text reply");
      assert.ok(await evaluate(error + ".scrollWidth <= " + error + ".clientWidth"));
    }
    assert.deepEqual((await web.get<{ drafts: Draft[] }>(path)).drafts, before);
    await click("[data-cognia-dialog] [data-cognia-action=close]");
    return words["cognia.draft.uncited"] as string;
  };
  const check = async (container: string, label: string) => {
    await waitFor(`document.querySelector('${container}')?.innerText.includes(${JSON.stringify(answer.body)})`);
    const text = await evaluate<string>(`document.querySelector('${container}').innerText`);
    assert.ok(text.includes(label), text);
    assert.equal(await evaluate(`document.querySelectorAll('${container} [data-cognia-action=reference]').length`), 0);
  };
  const label = await open("zh", 1440);
  await click(`[data-cognia-select="${material.id}"]`);
  await click("[data-cognia-action=synthesize]");
  await click("[data-cognia-submit]");
  await check("[data-cognia-dialog-content]", label);
  assert.equal((await web.get<{ items: Material[] }>(path)).items.length, 1);
  await click("[data-cognia-dialog] [data-cognia-action=close]");
  await click("[data-cognia-action=drafts]");
  await waitFor(`document.querySelector('[data-cognia-action=draft]')?.innerText.includes(${JSON.stringify(label)})`);
  await click("[data-cognia-action=draft]");
  await check("[data-cognia-dialog-content]", label);
  await click("[data-cognia-submit]");
  await check("[data-cognia-reading]", label);
  const [saved] = (await web.get<{ drafts: Draft[] }>(path)).drafts;
  assert.ok(saved?.saved_id && saved.uncited);
  for (const [locale, width] of [["en", 390], ["ja", 1024]] as const) {
    const translated = await open(locale, width);
    await click(`[data-cognia-id="${saved.saved_id}"]`);
    await check("[data-cognia-reading]", translated);
  }
});

test("RAC-43 and directory_preview@3: the mounted library previews the chosen root, leaves the project and reopens", { timeout: 90_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cognia-source-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "review.md"), "# Review\nA single note in the chosen directory.");
  let picks = 0;
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["cognia"],
    requireChrome: true,
    chooseDirectory: async () => { picks++; return { status: "picked", path: root }; },
  });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, web, navigate, command, sessionId } = browser;
  assert.ok(projectId);
  await browser.setViewport(1440, 900);
  const open = (plugin: boolean) => navigate(() => command("Page.navigate", {
    url: origin + "/projects/" + projectId + "/" + (plugin ? "?openPlugin=" + COGNIA_PLUGIN_ID : ""),
  }, sessionId));
  const library = async () => {
    await open(true);
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    const frame = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
    await frame.waitFor("document.querySelector('[data-cognia=workbench] [data-cognia-workspace]')");
    assert.equal(await frame.evaluate("document.querySelectorAll('[data-cognia=workbench]').length"), 1);
    await frame.click("[data-cognia-action=import]");
    await frame.waitFor("document.querySelector('[data-cognia-dialog]')?.open");
    return frame;
  };
  const frame = await library();
  await frame.click("[data-cognia-submit]");
  await frame.waitFor("document.querySelector('[data-cognia-dialog-content]')?.textContent.includes('review.md')");
  const content = await frame.evaluate<string>("document.querySelector('[data-cognia-dialog-content]').textContent");
  assert.ok(content.includes("local:" + root), content);
  assert.equal(picks, 1);
  const expected_revision = await projectPluginRevision(web, projectId);
  await web.delete("/api/settings/projects/" + projectId + "/plugins", { plugin_id: COGNIA_PLUGIN_ID, expected_revision });
  await open(false);
  assert.equal(await browser.evaluate(`document.querySelector('[data-plugin-client="${COGNIA_PLUGIN_ID}"]')`), null);
  await addProjectPlugin(web, projectId, COGNIA_PLUGIN_ID);
  await library();
  assert.equal(picks, 1, "reopening does not reuse or request a directory grant");
});
