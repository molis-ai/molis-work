import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { packageAuthor } from "./fixtures/code-package.js";
import { contentBundle } from "./fixtures/content-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("SDIR-06 SDIR-07 a skill wall becomes a reading list on demand and assignments belong to scenes", { timeout: 120_000 }, async t => {
  const site = await serveHomeRuntime(t);
  const profile = await mkdtemp(join(tmpdir(), "skill-wall-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true }); } });
  const skills = [
    { id: "review-notes", name: "Iris review notes", body: "---\nname: review-notes\ndescription: Check quotations.\n---\n\n# Iris review notes\n\n- **Check** each quote.\n- List follow-ups." },
    { id: "review-outline", name: "Iris review outline", body: "## Outline\n\nKeep the original wording." },
  ];
  const installSamples = async () => {
    const install = "/projects/personal/api/plugin-trust/install/";
    const preview = await site.request(install + "preview", { method: "POST", body: { bundle: contentBundle(packageAuthor(), { scope: "home", skills }) } });
    assert.equal(preview.status, 200);
    const { preview_id } = await preview.json() as { preview_id: string };
    assert.equal((await site.request(install + "confirm", { method: "POST", body: { preview_id, consent: true } })).status, 200);
  };
  browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  const resize = (width: number) => page.command("Emulation.setDeviceMetricsOverride", { width, height: 936, deviceScaleFactor: 1, mobile: false });
  const go = async (path: string, ready: string) => {
    await page.evaluate("globalThis.departing = true");
    await page.command("Page.navigate", { url: site.origin + "/locale?lang=zh&next=" + encodeURIComponent(path) });
    await page.wait(`!globalThis.departing && !!document.querySelector('${ready}')`);
  };
  const capture = async (name: string) => {
    const target = process.env.MOLIS_WORK_KIT_EVIDENCE;
    if (!target) return;
    await mkdir(target, { recursive: true });
    await page.evaluate("Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished))");
    const image = await page.command("Page.captureScreenshot", { format: "png" }) as { data: string };
    await writeFile(join(target, name + ".png"), Buffer.from(image.data, "base64"));
  };
  const visibleWidth = async () => {
    const overflow = await page.evaluate(`(() => {
      const kit = document.querySelector("[data-kit-settings]");
      const right = kit.getBoundingClientRect().right;
      if (document.documentElement.scrollWidth <= innerWidth && kit.scrollWidth <= kit.clientWidth + 1) return [];
      return [innerWidth, document.documentElement.scrollWidth, kit.clientWidth, kit.scrollWidth,
        ...Array.from(kit.querySelectorAll("*")).filter(el => el.getBoundingClientRect().right > right + 1).slice(0, 8).map(el => el.className)];
    })()`);
    assert.deepEqual(overflow, []);
  };
  const search = "[data-kit-search]", card = ".kit-row", scene = "[data-kit-act=scene][data-kit-v=assistant]";
  await resize(1440);
  await go("/settings/kit", card);
  assert.equal(await page.evaluate("!!document.querySelector('.kit-detail,.kit-rail,.kit-loadout')"), false);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await page.evaluate("document.documentElement.removeAttribute('data-craft-still')");
  await capture("wall");
  await page.click('[data-kit-act="state-filter"][data-kit-v="manual"]');
  assert.ok(await page.evaluate("!!document.querySelector('.kit-row') && [...document.querySelectorAll('.kit-row')].every(row => row.querySelector('[data-mode=manual]'))"));
  const moving = await page.evaluate(`(() => {
    const card = document.querySelector(".kit-row");
    const start = card.querySelector("strong").getBoundingClientRect().top;
    card.click();
    const title = document.querySelector(".kit-rail [aria-current] strong");
    const flight = document.getAnimations().find(a => a.id === "kit-title" && a.effect.target.textContent === title.textContent);
    if (!flight) return false;
    const halfway = flight.effect.getTiming().duration / 2;
    for (const effect of document.querySelector("[data-kit-body]").getAnimations({ subtree: true })) effect.currentTime = halfway;
    const y = flight.effect.target.getBoundingClientRect().top;
    return getComputedStyle(title).opacity === "0" && y < start && y > title.getBoundingClientRect().top;
  })()`);
  assert.equal(moving, true, "the title only appears once while travelling to the directory");
  await page.click("[data-kit-act=up]");
  assert.equal(await page.evaluate("document.querySelector('.kit-states [aria-pressed=true]').dataset.kitV"), "manual");
  await page.click('[data-kit-act="state-filter"][data-kit-v="all"]');
  const first = await page.evaluate("document.querySelector('.kit-row').dataset.kitV");
  await page.click(card);
  await page.wait("!!document.querySelector('.kit-rail [aria-current]')");
  assert.equal(await page.evaluate("document.querySelector('.kit-rail [aria-current]').dataset.kitV"), first);
  await page.wait("!document.querySelector('.kit-detail [aria-busy=true]')");
  await capture("directory");
  const far = ".kit-rail button:nth-child(9)";
  if (await page.evaluate(`!!document.querySelector('${far}')`)) {
    const other = await page.evaluate(`document.querySelector('${far}').dataset.kitV`);
    await page.click(far);
    await page.click("[data-kit-act=up]");
    assert.equal(await page.evaluate("document.activeElement?.dataset.kitV"), other);
  } else {
    await page.click("[data-kit-act=up]");
    assert.equal(await page.evaluate("document.activeElement?.dataset.kitV"), first);
  }
  await installSamples();
  await go("/settings/kit", card);
  await page.fill(search, "Iris review");
  await page.wait("document.querySelectorAll('.kit-row').length === 2");
  await page.click(card);
  await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  assert.equal(await page.evaluate("document.querySelector('.kit-detail .mw-prose strong').textContent"), "Check");
  assert.ok(await page.evaluate("document.querySelector('.kit-rail').getBoundingClientRect().right < document.querySelector('.kit-detail').getBoundingClientRect().left"));
  assert.equal(await page.evaluate("document.querySelector('.kit-detail .mw-prose').innerText.includes('description: Check quotations.')"), false);
  await capture("reading");
  await page.click("[data-sk-body]");
  assert.equal(await page.evaluate("document.querySelector('.skill-full-text').textContent"), skills[0]!.body);
  await page.click(".kit-rail button:nth-child(2)");
  await page.wait("document.querySelector('.kit-detail .mw-prose h2')?.textContent === 'Outline'");
  assert.equal(await page.evaluate("document.querySelector('.kit-rail [aria-current] strong').textContent"), "Iris review outline");
  await page.click("[data-kit-act=up]");
  assert.equal(await page.evaluate("document.activeElement.querySelector('strong')?.textContent"), "Iris review outline");
  assert.equal(await page.evaluate("document.querySelector('[data-kit-search]').value"), "Iris review");
  await go("/settings/scenes", scene);
  await page.click(scene);
  await page.fill(search, "Iris review");
  await page.click(card);
  await page.click(".kit-rows li:nth-child(2) button");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-unpick]').length"), 2);
  await capture("assignment");
  await page.click("[data-kit-act=scene-cancel]");
  await page.click(scene);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-unpick]').length"), 0);
  await page.fill(search, "Iris review");
  await page.click(card);
  await page.click("[data-kit-act=scene-save]");
  await page.wait(`document.querySelector('${scene}')?.innerText.includes('Iris review notes')`);
  await go("/settings/scenes", scene);
  assert.ok(await page.evaluate(`document.querySelector('${scene}').innerText.includes('Iris review notes')`));
  await go("/settings/kit", card);
  await page.fill(search, "Iris review notes");
  await page.click(card);
  await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  assert.ok(await page.evaluate("!!document.querySelector('.kit-associated strong')"));
  await resize(1024);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] });
  await page.evaluate("document.documentElement.removeAttribute('data-craft-still')");
  await page.click("[data-kit-act=up]");
  await page.click(card);
  assert.ok(await page.evaluate("!!document.querySelector('.kit-detail') && !document.querySelector('.kit-motion') && !document.getAnimations().some(a => a.id === 'kit-reading')"));
  await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  await capture("reading-dark");
  await visibleWidth();
  await page.command("Emulation.setEmulatedMedia", { features: [] });
  for (const width of [600, 390]) {
    await resize(width);
    assert.equal(await page.evaluate("document.querySelector('.kit-rail').checkVisibility()"), false);
    await capture("reading-" + width);
    await visibleWidth();
    await page.click("[data-kit-act=up]");
    await page.fill(search, "");
    await capture("wall-" + width);
    await visibleWidth();
    await page.fill(search, "Iris review notes");
    await page.click(card);
    await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  }
  await resize(1440);
  await go("/settings/library", ".kit-library .kit-row");
  await page.evaluate(`(() => {
    const picker = document.querySelector(".kit-library [data-kit-kind]");
    picker.value = "prompt";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.click(".kit-library .kit-row");
  await page.wait("!!document.querySelector('.kit-prompt-editor .mw-prose')?.innerText");
  const raw = ".kit-prompt-editor textarea", change = ".kit-prompt-editor [data-markdown-toggle]";
  assert.equal(await page.evaluate(`document.querySelector('${raw}').checkVisibility()`), false);
  await page.click(change);
  assert.ok(await page.evaluate(`document.querySelector('${raw}').value.length > 0`));
  await page.fill(raw, "## Draft\n\n**Same text**");
  await page.click(change);
  await page.wait("document.querySelector('.kit-prompt-editor .mw-prose strong')?.textContent === 'Same text'");
  await page.click(change);
  assert.equal(await page.evaluate(`document.querySelector('${raw}').value`), "## Draft\n\n**Same text**");
});
