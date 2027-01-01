// Pictures and charts on slides (batch 123-3a), as a person goes through them beside the table and the document they come from.
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import type { PptRecord } from "@molis-ai/molis-work-plugin-ppt/contract";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const deck = async () => (await web.get<{ presentation: PptRecord }>(api(PPT, `/ppt/${presentation.id}`))).presentation;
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
  const saved = () => frame.waitFor("document.querySelector('[data-ppt-editor-status]').dataset.mwState === 'saved'");
  const add = (path: string, body: object) => web.post<{ presentation: { slides: { id: string; image?: { width: number; height: number } }[]; version: number } }>(api(PPT, `/ppt/${presentation.id}${path}`), body);
  return { ...b, deckId: presentation.id, picture, saved, add, frame, signUp, deck, open, text, choose, shot, type, press };
}

test("a chart adopts new figures only on refresh and the final version keeps what was shown", { timeout: 240_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, signUp, deck, open, text, choose, shot, type, add } = b;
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
  assert.equal(await text("[data-ppt-chart-state] p"), pageText("zh", "ppt")("ppt.chart.current", { table: "报名表" }));
  const placed = (await deck()).slides[0]!;
  assert.deepEqual([placed.title, placed.chart!.total, placed.chart!.points.map(({ label, value }) => [label, value])], ["周六各场", "206", [["黄昏场", "75"], ["夜场", "41"], ["露天场", "90"]]], "what was typed is stored with it");

  await signUp("加映", "夜场", "35");
  // Coming back to the slides asks again; nothing on them moves by itself.
  await frame.evaluate("document.querySelector('[data-ppt=workbench]').dispatchEvent(new PointerEvent('pointerenter'))");
  await frame.waitFor("document.querySelector('[data-ppt-chart-refresh]')?.checkVisibility()");
  assert.equal(await text("[data-ppt-chart-state] p"), pageText("zh", "ppt")("ppt.chart.changed", { table: "报名表" }));
  assert.ok(await frame.evaluate("Boolean(document.querySelector('.ppt-slide-row .ppt-slide-fresh'))"), "the slide is marked in the list");
  assert.ok((await frame.evaluate<string>("document.querySelector('.ppt-card .ppt-chart').textContent")).includes("206"));
  await shot("chart-old");

  await frame.click("[data-ppt-artifact-bar]");
  await frame.waitFor("document.querySelector('[data-ppt-final-dialog]').open");
  assert.equal(await text("[data-ppt-final-note]"), pageText("zh", "ppt")("ppt.final.old", { count: 1 }));
  await shot("final");
  await frame.click("[data-ppt-final-dialog] [data-ppt-dialog-close]");
  await frame.click("[data-ppt-chart-refresh]");
  await frame.waitFor("document.querySelector('.ppt-card .ppt-chart')?.textContent.includes('241') && document.querySelector('[data-ppt-chart-state=current]')");
  assert.equal((await deck()).slides[0]!.chart!.total, "241");
  await frame.click("[data-ppt-artifact-bar]");
  await frame.waitFor("document.querySelector('[data-ppt-final-dialog]').open && document.querySelector('[data-ppt-final-note]').hidden");
  // Changed elsewhere while the window is open: it shows the deck as it is now and asks again, instead of keeping what was not seen.
  await add("", { title: "放映介绍（改）" });
  await frame.click("[data-ppt-final-dialog] [type=submit]");
  await frame.waitFor("document.querySelector('[data-ppt-final-note]').checkVisibility() && document.querySelector('[data-ppt-title]').value === '放映介绍（改）' && !document.querySelector('[data-ppt-final-dialog] [type=submit]').disabled");
  assert.deepEqual([await text("[data-ppt-final-note]"), await frame.evaluate("document.querySelector('[data-ppt-final-dialog]').open")], [pageText("zh", "ppt")("ppt.final.changed"), true]);
  await frame.click("[data-ppt-final-dialog] [type=submit]");
  await b.waitFor("document.body.innerText.includes('第 1 版')", 20_000);
  await frame.waitFor("!document.querySelector('[data-ppt-final-dialog]').open");
  await shot("finalized");
});

test("a presentation changed elsewhere during discard is kept and the dialog reports the conflict", { timeout: 90_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, web, projectId } = b;
  await b.open();
  await frame.click("[data-ppt-back]");
  await frame.click(".mw-page-head [data-ppt-new]");
  // Creation opens the editor before refreshing the directory list, so wait for the turn and selected row to settle.
  await frame.waitFor("document.querySelector('[data-ppt=workbench]')?.getAttribute('aria-busy') === 'false' && document.querySelector('[data-stage-discard-new]')?.checkVisibility() && document.querySelector('[data-ppt-id][aria-selected=true]')");
  const id = await frame.evaluate<string>("document.querySelector('[data-ppt-id][aria-selected=true]').dataset.pptId");
  const url = `/projects/${projectId}/api/plugins/${PPT}/ppt/${id}`;
  const { presentation: original } = await web.get<{ presentation: { version: number } }>(url);
  await frame.click("[data-stage-discard-new]");
  await frame.waitFor("document.querySelector('[data-ppt-confirm]').open");
  await web.post(url, { title: "项目进展" });
  // The editor has already adopted the other writer's change by the time the person confirms.
  await frame.waitFor("document.querySelector('[data-ppt-title]').value === '项目进展' && !document.querySelector('[data-stage-discard-new]').checkVisibility()");
  await frame.click("[data-ppt-confirm] [data-confirm-ok]");
  await frame.waitFor("document.querySelector('[data-ppt-confirm] [role=alert]')?.checkVisibility()");
  await frame.click("[data-ppt-confirm] [value=cancel]");
  await frame.waitFor("!document.querySelector('[data-ppt-confirm]').open");
  // The same confirmation could already have been in flight when the external write committed.
  await assert.rejects(web.post(url + "/delete", { discard_version: original.version }), { status: 409, code: "ppt.conflict" });
  assert.equal((await web.get<{ presentation: { title: string } }>(url)).presentation.title, "项目进展");
});

test("a discard refused after confirmation explains that the presentation was kept", { timeout: 90_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, web, projectId } = b;
  await b.open();
  await frame.click("[data-ppt-back]");
  await frame.click(".mw-page-head [data-ppt-new]");
  await frame.waitFor("document.querySelector('[data-stage-discard-new]')?.checkVisibility()");
  const id = await frame.evaluate<string>("document.querySelector('[data-ppt-id][aria-selected=true]').dataset.pptId");
  const url = `/projects/${projectId}/api/plugins/${PPT}/ppt/${id}`;
  await frame.click("[data-stage-discard-new]");
  await frame.waitFor("document.querySelector('[data-ppt-confirm]').open");
  // The client sent the creation version. The other writer wins the race at the Host.
  await frame.evaluate(`(() => {
    const request = globalThis.molisWorkRequest;
    const hold = new Promise(resolve => { window.finishDiscard = () => { globalThis.molisWorkRequest = request; resolve(); }; });
    globalThis.molisWorkRequest = Object.assign(async (url, init) => {
      if (init?.method === "POST" && new URL(String(url), "http://slides.test").pathname.endsWith("/delete")) {
        window.discardStarted = true;
        await hold;
      }
      return request(url, init);
    }, request);
  })()`);
  try {
    await frame.click("[data-ppt-confirm] [data-confirm-ok]");
    await frame.waitFor("window.discardStarted");
    await web.post(url, { title: "项目进展" });
  } finally { await frame.evaluate("window.finishDiscard()"); }
  await frame.waitFor("document.querySelector('[data-ppt-confirm] [role=alert]')?.checkVisibility()");
  assert.ok((await b.text("[data-ppt-confirm] [role=alert]")).includes(pageText("zh", "ppt")("ppt.error.discard-changed")));
  assert.equal((await web.get<{ presentation: { title: string } }>(url)).presentation.title, "项目进展");
});

test("a picture as the first edit keeps the deck and retires the discard action", { timeout: 90_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, choose, deckId } = b;
  await b.open();
  await frame.click("[data-ppt-back]");
  await frame.click(".mw-page-head [data-ppt-new]");
  const discard = "document.querySelector('[data-stage-discard-new]').checkVisibility()";
  const image = "document.querySelector('.ppt-card .ppt-picture')?.naturalWidth === 640";
  await frame.waitFor(`document.querySelector('[data-ppt=workbench]')?.getAttribute('aria-busy') === 'false' && ${discard}`);
  await frame.click("[data-ppt-image-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-picture-document]').options.length === 2");
  await choose("[data-ppt-picture-document]", "观影指南");
  await frame.waitFor("document.querySelector('.ppt-picture-choice[aria-checked=true] img')?.complete");
  await frame.click("[data-ppt-picture-dialog] [type=submit]");
  await frame.waitFor(image);
  assert.equal(await frame.evaluate(discard), false);
  await frame.click("[data-ppt-back]");
  await frame.click(`[data-ppt-id]:not([data-ppt-id="${deckId}"])`);
  await frame.waitFor(image);
  assert.equal(await frame.evaluate(discard), false);
});

test("a picture comes from a document or this computer, shows on the card and on stage, and leaves with its remove button", { timeout: 240_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, deck, open, choose, shot, type, press, saved } = b;
  await open();
  await frame.click("[data-ppt-image-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-picture-document]').options.length === 2");
  await choose("[data-ppt-picture-document]", "观影指南");
  await frame.waitFor("document.querySelector('.ppt-picture-choice[aria-checked=true] img')?.complete");
  await shot("picture-dialog");
  // Stop while the browser is preparing the picture. A late FileReader must not submit behind a new dialog.
  await frame.evaluate(`(() => {
    const before = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (blob) {
      FileReader.prototype.readAsDataURL = before;
      window.finishReading = () => new Promise(resolve => {
        this.addEventListener("loadend", () => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        before.call(this, blob);
      });
    };
  })()`);
  await frame.click("[data-ppt-picture-dialog] [type=submit]");
  await frame.waitFor("typeof window.finishReading === 'function'");
  await frame.click("[data-ppt-picture-dialog] [data-ppt-dialog-close]");
  await frame.click("[data-ppt-image-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-picture-document]').options.length === 2");
  await frame.evaluate("window.finishReading()");
  assert.equal(await frame.evaluate("document.querySelector('[data-ppt-picture-dialog]').open"), true);
  assert.equal((await deck()).slides[0]!.image, undefined);
  await choose("[data-ppt-picture-document]", "观影指南");
  await frame.waitFor("document.querySelector('.ppt-picture-choice[aria-checked=true] img')?.complete");
  await frame.click("[data-ppt-picture-dialog] [type=submit]");
  const shown = "document.querySelector('.ppt-card .ppt-picture')?.naturalWidth === 640";
  await frame.waitFor(shown);
  assert.equal((await deck()).slides[0]!.image!.alt, "河岸月色");
  await frame.click("[data-ppt-image-alt]");
  await type("，朝东");
  await frame.waitFor("document.querySelector('.ppt-card .ppt-picture')?.alt === '河岸月色，朝东'");
  // A pause in the middle saves, and what comes next goes on where the words stopped, the space before it included.
  for (const words of [" ", "岸"]) { await saved(); await type(words); }
  await saved();
  assert.equal(await frame.evaluate("document.querySelector('[data-ppt-image-alt]').value"), "河岸月色，朝东 岸");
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
  assert.equal((await deck()).slides[0]!.image!.alt, "河岸月色，朝东 岸");
  const before = (await deck()).slides[0]!, alt = "Late  show\r\n黄昏", chartTitle = "Each\r\n上映回";
  await b.add("", { slides: [{ id: before.id, title: before.title, notes: before.notes, bullets: before.bullets,
    image: { id: before.image!.id, alt }, chart: { title: chartTitle } }] });
  await open();
  await frame.waitFor("document.querySelector('[data-ppt-chart-title]')?.value === " + JSON.stringify(chartTitle.replace("\r\n", "\n")));
  await frame.click("[data-ppt-slide-notes]");
  await type("Notes only");
  await saved();
  const after = (await deck()).slides[0]!;
  assert.deepEqual([after.image?.alt, after.chart?.title, after.notes], [alt, chartTitle, "Notes only"]);
  await frame.click("[data-ppt-present]");
  await frame.waitFor("document.querySelector('.ppt-present-slide .ppt-picture')?.naturalWidth === 640 && document.querySelector('.ppt-present-slide .ppt-chart svg')");
  await shot("stage");
  assert.deepEqual(await frame.evaluate(`(() => { const slide = document.querySelector(".ppt-present-slide").getBoundingClientRect();
    return [...document.querySelectorAll(".ppt-present-slide .ppt-placed")].filter(node => { const box = node.getBoundingClientRect(); return box.left < slide.left - 1 || box.right > slide.right + 1 || box.bottom > slide.bottom + 1; }).length; })()`), 0);
  await press("Escape");
  await frame.waitFor("!document.querySelector('.ppt-present')");
  await frame.click("[data-ppt-image-remove]");
  await frame.waitFor("!document.querySelector('.ppt-card .ppt-picture') && document.activeElement?.matches('[data-ppt-image-pick]')");
  await saved();
  assert.equal((await deck()).slides[0]!.image, undefined);
});

/** A JPEG as a phone held upright writes it: the picture on its side, and EXIF data that says to turn it. */
function onItsSide(jpeg: Buffer): Buffer {
  const exif = Buffer.from("ffe100224578696600004d4d002a0000000800010112000300000001000600000000", "hex");
  return Buffer.concat([jpeg.subarray(0, 2), exif, Buffer.from([0, 0]), jpeg.subarray(2)]);
}

test("a deck of many pictures draws its slides once; a photo from this computer goes in upright; a check that a save overtakes still answers", { timeout: 240_000 }, async t => {
  const b = await slides(t);
  if (!b) return;
  const { frame, open, add, picture, text, type, saved, deck } = b, count = 14;
  const { presentation } = await add("", { slides: Array.from({ length: count }, (_, at) => ({ id: `s${at}`, title: `第 ${at + 1} 页`, bullets: [], notes: "" })) });
  for (const { id } of presentation.slides) await add("/images", { slide_id: id, data_base64: picture.split(",")[1], alt: "" });
  await open();
  await frame.waitFor(`[...document.querySelectorAll(".ppt-card .ppt-picture")].filter(image => image.naturalWidth === 640).length === ${count}`, 20_000);
  // From another deck back to this one: its pictures are read anew, and the cards are drawn once however many arrive after that.
  const { presentation: other } = await b.web.post<{ presentation: { id: string } }>(`/projects/${b.projectId}/api/plugins/${PPT}/ppt`, { title: "另一份" });
  // It has a picture of its own, so this deck's are let go.
  const { presentation: { slides: [first] } } = await b.web.get<{ presentation: { slides: { id: string }[] } }>(`/projects/${b.projectId}/api/plugins/${PPT}/ppt/${other.id}`);
  await b.web.post(`/projects/${b.projectId}/api/plugins/${PPT}/ppt/${other.id}/images`, { slide_id: first!.id, data_base64: picture.split(",")[1], alt: "" });
  const select = async (id: string) => { await frame.waitFor(`document.querySelector('[data-ppt-id="${id}"]')`); await frame.evaluate(`document.querySelector('[data-ppt-id="${id}"]').click()`); };
  const draft = "Dusk\n  第一场";
  await frame.click("[data-ppt-outline-open]");
  await frame.click("[data-ppt-outline-text]");
  await type(draft);
  await frame.click("[data-ppt-outline-close]");
  await select(other.id);
  await frame.waitFor("document.querySelector('[data-ppt-title]').value === '另一份' && document.querySelector('.ppt-card .ppt-picture')?.naturalWidth === 640");
  await frame.click("[data-ppt-outline-open]");
  assert.equal(await frame.evaluate("document.querySelector('[data-ppt-outline-text]').value"), "", "the previous draft belongs to its deck");
  await frame.click("[data-ppt-outline-close]");
  await frame.evaluate("(() => { window.drawn = 0; new MutationObserver(all => { window.drawn += all.filter(({ addedNodes }) => [...addedNodes].some(node => node.classList?.contains('ppt-preview-item'))).length; }).observe(document.querySelector('[data-ppt-preview]'), { childList: true }); })()");
  await select(b.deckId);
  await frame.waitFor(`window.drawn > 0 && [...document.querySelectorAll(".ppt-card .ppt-picture")].filter(image => image.naturalWidth === 640).length === ${count}`);
  assert.ok(await frame.evaluate<number>("window.drawn") <= count * 2, "each drawing puts every card in once");

  await frame.click("[data-ppt-outline-open]");
  assert.equal(await frame.evaluate("document.querySelector('[data-ppt-outline-text]').value"), draft);
  await frame.click("[data-ppt-outline-close]");
  const folder = await mkdtemp(join(tmpdir(), "ppt-photo-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const jpeg = await b.evaluate<string>(`(() => { const canvas = document.createElement("canvas"); canvas.width = 640; canvas.height = 400; canvas.getContext("2d").fillRect(0, 0, 300, 400); return canvas.toDataURL("image/jpeg"); })()`);
  await writeFile(join(folder, "photo.jpg"), onItsSide(Buffer.from(jpeg.split(",")[1]!, "base64")));
  await frame.click("[data-ppt-image-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-picture-dialog]').open");
  await frame.setFiles("[data-ppt-picture-file]", [join(folder, "photo.jpg")]);
  await frame.waitFor("!document.querySelector('[data-ppt-picture-dialog]').open");
  const photo = (await deck()).slides[0]!.image!;
  assert.deepEqual([photo.width, photo.height], [400, 640], "as tall as it is seen");

  // Someone else replaces the picture while the person writes on the slide: the words go in, and the new picture is not undone.
  await add("/images", { slide_id: "s0", data_base64: picture.split(",")[1], alt: "别处换的" });
  await frame.click("[data-ppt-slide-notes]");
  await type("备注");
  await saved();
  const merged = (await deck()).slides;
  assert.deepEqual(merged.filter(slide => slide.notes === "备注").map(slide => slide.image?.alt), ["别处换的"]);

  await frame.click("[data-ppt-chart-pick]");
  await frame.waitFor("document.querySelector('[data-ppt-chart-preview] svg')");
  await frame.click("[data-ppt-chart-dialog] [type=submit]");
  await frame.waitFor("document.querySelector('[data-ppt-chart-state=current]')");
  // The next check is held back until a save has gone out and come home.
  await frame.evaluate(`(() => { const ask = globalThis.molisWorkRequest; let release; const held = new Promise(resolve => { release = resolve; }); window.letGo = () => release();
    globalThis.molisWorkRequest = Object.assign(async (url, ...rest) => { const answer = ask(url, ...rest); if (new URL(String(url), "http://slides.test").pathname.endsWith("/charts")) { window.checking = true; await held; } return answer; }, ask); })()`);
  await b.signUp("加映", "夜场", "35");
  await frame.evaluate("document.querySelector('[data-ppt=workbench]').dispatchEvent(new PointerEvent('pointerenter'))");
  await frame.waitFor("window.checking");
  await frame.click("[data-ppt-slide-title]");
  await type("改过的");
  await saved();
  await frame.evaluate("window.letGo()");
  await frame.waitFor("document.querySelector('[data-ppt-chart-state=changed]')");
  assert.equal(await text("[data-ppt-chart-state] p"), pageText("zh", "ppt")("ppt.chart.changed", { table: "报名表" }));
});
