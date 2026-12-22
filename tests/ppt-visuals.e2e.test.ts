// Pictures and charts on slides (batch 123-3a), as a person goes through them beside the table and the document they come from.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome(), PPT = builtinPluginUuid("ppt"), DATASET = builtinPluginUuid("dataset"), PAGES = builtinPluginUuid("pages");
/** A picture wide enough to be seen: drawn by the page, as a person's screenshot would be. */
const DRAW = `(() => { const canvas = document.createElement("canvas"); canvas.width = 640; canvas.height = 400; const pen = canvas.getContext("2d");
  const sky = pen.createLinearGradient(0, 0, 0, 400); sky.addColorStop(0, "#1c2540"); sky.addColorStop(1, "#5b6fa8"); pen.fillStyle = sky; pen.fillRect(0, 0, 640, 400);
  pen.fillStyle = "#f6edc9"; pen.beginPath(); pen.arc(470, 110, 46, 0, 7); pen.fill(); pen.fillStyle = "#101626"; pen.fillRect(0, 300, 640, 100); return canvas.toDataURL("image/png"); })()`;

async function slides(t: test.TestContext) {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["ppt", "dataset", "pages"] });
  if (!b) return null;
  await b.setViewport(1440, 900);
  const frame = await pluginFrameBrowser(t, b, PPT), base = `/projects/${b.projectId}`, { web } = b;
  const api = (plugin: string, path: string) => `${base}/api/plugins/${plugin}${path}`;
  const { dataset } = await web.post<{ dataset: { id: string } }>(api(DATASET, "/datasets"), { title: "报名表" });
  const { dataset: signups } = await web.post<{ dataset: { version: number; columns: { id: string }[] } }>(api(DATASET, `/datasets/${dataset.id}/import-csv`),
    { csv: "姓名,场次,人数\n小组,黄昏场,40\n周宁,黄昏场,35\n林夏,夜场,41\n陈默,露天场,90" });
  /** One more signup, as it would be typed into the table beside the slides. */
  const signUp = (...cells: string[]) => web.post(api(DATASET, `/datasets/${dataset.id}`), { read_version: signups.version, rows: [{ id: "more", cells: Object.fromEntries(signups.columns.map(({ id }, at) => [id, cells[at]!])) }] });
  const picture = await b.evaluate<string>(DRAW);
  await web.post(api(PAGES, "/pages"), { title: "观影指南", body: { type: "doc", content: [{ type: "image", attrs: { src: picture, alt: "河岸月色" } }, { type: "paragraph" }] } });
  const { presentation } = await web.post<{ presentation: { id: string } }>(api(PPT, "/ppt"), { title: "放映介绍" });
  const deck = async () => (await web.get<{ presentation: { slides: { title: string; image?: { alt: string }; chart?: { title: string; total: string; points: { label: string; value: string }[] } }[] } }>(api(PPT, `/ppt/${presentation.id}`))).presentation;
  const open = async () => {
    await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}${base}/?openPlugin=${PPT}&openItem=${presentation.id}` }, b.sessionId));
    await frame.clientReady();
    await frame.waitFor("document.querySelector('[data-ppt-visuals] button')?.checkVisibility()");
  };
  const text = (selector: string) => frame.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/gu, " ").trim() ?? ""`);
  const choose = (selector: string, label: string) => frame.evaluate(`(() => { const select = document.querySelector(${JSON.stringify(selector)});
    select.value = [...select.options].find(option => option.textContent.includes(${JSON.stringify(label)})).value; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const folder = reviewEvidenceUrl("ppt-visuals/");
    await mkdir(folder, { recursive: true });
    const save = async (file: string) => {
      await new Promise(resolve => setTimeout(resolve, 400));
      const { data } = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
      await writeFile(new URL(`${file}.png`, folder), Buffer.from(data, "base64"));
    };
    await save(name);
    await b.setViewport(390, 780);
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, b.sessionId);
    await save(`${name}-narrow-dark`);
    await b.command("Emulation.setEmulatedMedia", { features: [] }, b.sessionId);
    await b.setViewport(1440, 900);
  };
  const type = (words: string) => frame.frameCommand("Input.insertText", { text: words });
  const press = async (key: string) => { for (const kind of ["rawKeyDown", "keyUp"]) await frame.frameCommand("Input.dispatchKeyEvent", { type: kind, key, code: key, windowsVirtualKeyCode: 27 }); };
  return { ...b, frame, signUp, deck, open, text, choose, shot, type, press };
}

test("a chart keeps its figures when the table changes, says so, and takes the new ones on 「刷新最新数据」; the final version keeps what was shown", { timeout: 240_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, signUp, deck, open, text, choose, shot, type } = b;
  await open();
  await frame.click("[data-ppt-slide-title]");
  await type("周六各场");
  await frame.click("[data-ppt-chart-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-chart-preview] svg')");
  assert.deepEqual(await frame.evaluate("['group', 'value'].map(name => document.querySelector('[data-ppt-chart-' + name + ']').selectedOptions[0].textContent)"), ["姓名", "人数合计"]);
  await choose("[data-ppt-chart-group]", "场次");
  await frame.waitFor("document.querySelector('[data-ppt-chart-preview] svg')?.textContent.includes('黄昏场')");
  await shot("chart-dialog");
  await frame.click("[data-ppt-chart-dialog] [type=submit]");
  await frame.waitFor("!document.querySelector('[data-ppt-chart-dialog]').open && document.querySelector('.ppt-card .ppt-chart svg')");
  await frame.waitFor("document.querySelector('[data-ppt-chart-state=current]')");
  assert.equal(await text("[data-ppt-chart-state] p"), "图表与《报名表》一致");
  const placed = (await deck()).slides[0]!;
  assert.deepEqual([placed.title, placed.chart!.total, placed.chart!.points.map(({ label, value }) => [label, value])], ["周六各场", "206", [["黄昏场", "75"], ["夜场", "41"], ["露天场", "90"]]], "what was typed is stored with it");

  await signUp("加映", "夜场", "35");
  // Coming back to the slides asks again; nothing on them moves by itself.
  await frame.evaluate("document.querySelector('[data-ppt=workbench]').dispatchEvent(new PointerEvent('pointerenter'))");
  await frame.waitFor("document.querySelector('[data-ppt-chart-refresh]')?.checkVisibility()");
  assert.equal(await text("[data-ppt-chart-state] p"), "《报名表》已更新，图表还保留原数据。");
  assert.ok(await frame.evaluate("Boolean(document.querySelector('.ppt-slide-row .ppt-slide-fresh'))"), "the slide is marked in the list");
  assert.ok((await frame.evaluate<string>("document.querySelector('.ppt-card .ppt-chart').textContent")).includes("206"));
  await shot("chart-old");

  await frame.click("[data-ppt-artifact-bar]");
  await frame.waitFor("document.querySelector('[data-ppt-final-dialog]').open");
  assert.match(await text("[data-ppt-final-note]"), /^有 1 张图表的数据已经更新/u);
  await shot("final");
  await frame.click("[data-ppt-final-dialog] [data-ppt-dialog-close]");
  await frame.click("[data-ppt-chart-refresh]");
  await frame.waitFor("document.querySelector('.ppt-card .ppt-chart')?.textContent.includes('241') && document.querySelector('[data-ppt-chart-state=current]')");
  assert.equal((await deck()).slides[0]!.chart!.total, "241");
  await frame.click("[data-ppt-artifact-bar]");
  await frame.waitFor("document.querySelector('[data-ppt-final-dialog]').open && document.querySelector('[data-ppt-final-note]').hidden");
  await frame.click("[data-ppt-final-dialog] [type=submit]");
  await b.waitFor("document.body.innerText.includes('第 1 版')", 20_000);
  await frame.waitFor("!document.querySelector('[data-ppt-final-dialog]').open");
  await shot("finalized");
});

test("a picture comes from a document or this computer, shows on the card and on stage, and leaves with its remove button", { timeout: 240_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, deck, open, choose, shot, type, press } = b;
  await open();
  await frame.click("[data-ppt-image-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-picture-document]').options.length === 2");
  await choose("[data-ppt-picture-document]", "观影指南");
  await frame.waitFor("document.querySelector('.ppt-picture-choice[aria-checked=true] img')?.complete");
  await shot("picture-dialog");
  await frame.click("[data-ppt-picture-dialog] [type=submit]");
  const shown = "document.querySelector('.ppt-card .ppt-picture')?.naturalWidth === 640";
  await frame.waitFor(shown);
  assert.equal((await deck()).slides[0]!.image!.alt, "河岸月色");
  await frame.click("[data-ppt-image-alt]");
  await type("，朝东");
  await frame.waitFor("document.querySelector('.ppt-card .ppt-picture')?.alt === '河岸月色，朝东'");
  await frame.click("[data-ppt-slide-bullets]");
  await type("东门入场");
  await frame.click("[data-ppt-chart-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-chart-preview] svg')");
  await frame.click("[data-ppt-chart-dialog] [type=submit]");
  await frame.waitFor("document.querySelector('.ppt-card .ppt-chart svg') && document.querySelector('[data-ppt-chart-state=current]')");
  await shot("slide");
  // However narrow the card, the title is above what is seen, as on stage.
  await b.setViewport(1024, 800);
  assert.equal(await frame.evaluate(`(() => { const card = document.querySelector(".ppt-card"), title = card.querySelector("h2").getBoundingClientRect();
    return [...card.querySelectorAll(".ppt-placed")].filter(node => node.getBoundingClientRect().top < title.bottom - 1).length; })()`), 0);
  await b.setViewport(1440, 900);
  assert.equal((await deck()).slides[0]!.image!.alt, "河岸月色，朝东");
  await frame.click("[data-ppt-present]");
  await frame.waitFor("document.querySelector('.ppt-present-slide .ppt-picture')?.naturalWidth === 640 && document.querySelector('.ppt-present-slide .ppt-chart svg')");
  await shot("stage");
  assert.deepEqual(await frame.evaluate(`(() => { const slide = document.querySelector(".ppt-present-slide").getBoundingClientRect();
    return [...document.querySelectorAll(".ppt-present-slide .ppt-placed")].filter(node => { const box = node.getBoundingClientRect(); return box.left < slide.left - 1 || box.right > slide.right + 1 || box.bottom > slide.bottom + 1; }).length; })()`), 0);
  await press("Escape");
  await frame.waitFor("!document.querySelector('.ppt-present')");
  await frame.click("[data-ppt-image-remove]");
  await frame.waitFor("!document.querySelector('.ppt-card .ppt-picture') && document.activeElement?.matches('[data-ppt-image-pick]')");
  await frame.waitFor("document.querySelector('[data-ppt-editor-status]').textContent.includes('已保存')");
  assert.equal((await deck()).slides[0]!.image, undefined);
});
