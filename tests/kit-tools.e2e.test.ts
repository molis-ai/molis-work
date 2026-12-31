import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("the same kit tool opens by id and local title in each language and shows the stable name beside its title", { timeout: 120_000 }, async t => {
  const site = await serveHomeRuntime(t);

  const profile = await mkdtemp(join(tmpdir(), "kit-tools-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true }); } });
  browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  await page.command("Runtime.enable");
  const path = "/settings/tools";
  const pick = '.kit-row[data-kit-act="item"]';
  const cell = '.kit-row:has(.kit-code)';
  const titles = new Set<string>(), descriptions = new Set<string>(), references = new Set<string>();
  for (const lang of ["zh", "en", "ja"]) {
    await page.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.evaluate("globalThis.priorKit = true");
    await page.command("Page.navigate", { url: `${site.origin}/locale?lang=${lang}&next=${encodeURIComponent(path)}` });
    await page.wait(`!globalThis.priorKit && !!document.querySelector(${JSON.stringify(pick)})`);
    await page.fill("[data-kit-search]", "change-capability");
    const result = `document.querySelector(${JSON.stringify(pick)})`;
    await page.wait(`${result}?.querySelector('code')?.textContent === 'change-capability'`);
    const button = `document.querySelector(${JSON.stringify(cell)})`;
    await page.wait(`!!${button}?.querySelector('code')`);
    const title = await page.evaluate<string>(`${button}.querySelector('strong').textContent`);
    assert.ok(title && title !== "change-capability");
    titles.add(title);
    references.add(await page.evaluate<string>(`${button}.dataset.kitV`));
    await page.fill("[data-kit-search]", title);
    assert.ok((await page.evaluate<string>(`${result}.innerText`)).includes(title));
    await page.click(cell);
    await page.wait("document.querySelector('.kit-detail h3 code')?.textContent === 'change-capability'");
    assert.ok((await page.evaluate<string>("document.querySelector('.kit-detail h3').innerText")).includes(title));
    const description = await page.evaluate<string>("document.querySelector('.kit-detail header p').innerText");
    assert.ok(description.trim());
    descriptions.add(description);
    assert.equal(await page.evaluate("document.querySelector('.kit-rows')"), null);
    assert.ok(await page.evaluate("document.querySelector('.kit-overview').getAttribute('aria-label') === t.text('workbench.kit.overview-tools')"));
    await page.click(".kit-overview");
    assert.equal(await page.evaluate("document.querySelector('[data-kit-search]').value"), title);
    assert.equal(await page.evaluate("document.activeElement.querySelector('code')?.textContent"), "change-capability");
    await page.click(cell);
    for (const [theme, width] of [["light", 1440], ["dark", 390]] as const) {
      await page.command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await page.wait(`getComputedStyle(document.body).colorScheme.includes(${JSON.stringify(theme)})`);
      assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      assert.equal(await page.evaluate("document.querySelector('.kit-detail h3 code').getBoundingClientRect().right <= innerWidth"), true);
      const evidence = process.env.BL_SCREENSHOT_DIR;
      if (evidence) {
        await mkdir(evidence, { recursive: true });
        const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        await writeFile(join(evidence, `kit-${lang}-${theme}.png`), Buffer.from(image.data, "base64"));
      }
    }
  }
  assert.equal(references.size, 1);
  assert.equal(titles.size, 3);
  assert.equal(descriptions.size, 3);
});
