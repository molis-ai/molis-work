import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { COGNIA_PLUGIN_ID, type Draft, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { seedBoard } from "./fixtures/goal-application.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("Cognia marks an unsupported citation during review and after adoption without making it a link", { timeout: 90_000 }, async t => {
  const answer = { title: "Library review", body: "A claim with no source [S1]", cited: [] };
  const browser = await openGoalBrowser(t, "user", seedBoard, async (_data, options) => {
    if (options?.structured?.name === "knowledge_card") return organizedCard;
    assert.equal(options?.structured?.name, "cognia_answer");
    return JSON.stringify(answer);
  }, undefined, undefined, { projectPlugins: ["cognia"] });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId } = browser;
  const path = `/projects/${projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  const { material } = await web.post<{ material: Material }>(path + "/materials", { title: "Original", body: "A source." });
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const open = async (locale: string, width: number) => {
    await browser.setViewport(width, 900);
    const page = encodeURIComponent(`/projects/${projectId}/?openPlugin=${COGNIA_PLUGIN_ID}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${page}` }, sessionId));
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    await waitFor("document.querySelector('[data-cognia-select]')");
    const pack = new URL(`../plugins/native/cognia/locales/${locale}.json`, import.meta.url);
    return JSON.parse(readFileSync(pack, "utf8")).messages["cognia.draft.uncited"] as string;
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
