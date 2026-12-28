import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText, createLocalHostWorkbenchRenderer } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { renderOwnerUnavailablePage } from "@molis-ai/molis-work-app-workbench";
import { readText, readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";

test("a diagnostic number can be copied from the standalone recovery page, even after clipboard failure", async t => {
  installHostUiText();
  const browser = await ChromeHarness.start("diagnostic", { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const css = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts).renderMolisWorkSettingsStylesheet();
  const id = "D-3F9A2C81";
  for (const locale of ["zh", "ja", "en"] as const) {
    const html = runWithLocale(locale, () => renderOwnerUnavailablePage({
      project: null, card: { title: readWorkbenchText("workbench.owner-unavailable.block.projects", locale),
        reason: "structure_mismatch", diagnostic_id: id, reload_href: "/" },
    }, { readText, htmlLang: () => locale, desktop: desktopWorkbenchRendererPorts }));
    const page = await browser.page();
    await page.viewport(locale === "en" ? 1440 : 390, 844);
    await page.evaluate(`document.open(); document.write(${JSON.stringify(html)}); document.close();
      document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)};
      window.errors = [];
      addEventListener("error", event => errors.push(event.message));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      window.copyButton = document.querySelector("[data-copy-value]"); true`);
    if (locale === "ja") await page.evaluate("document.documentElement.dataset.resolvedTheme = 'dark'");
    assert.ok(await page.evaluate("document.querySelector('.settings-content').getBoundingClientRect().bottom >= innerHeight - 1"));
    const check = async (words: string) => {
      await page.click("[data-copy-value]");
      assert.deepEqual(await page.evaluate("window.errors"), []);
      await page.wait(`copyButton.innerText.trim() === ${JSON.stringify(words)}
        && document.querySelector('[data-mw-announce="polite"]')?.textContent === ${JSON.stringify(words)}`);
      assert.ok(await page.evaluate("copyButton.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth"));
    };
    await check(readWorkbenchText("common.request-client.could-not-copy", locale));
    await page.evaluate('Object.defineProperty(navigator, "clipboard", { value: { async writeText(value) { window.written = value; } } }); true');
    await check(readWorkbenchText("common.request-client.copied", locale));
    assert.equal(await page.evaluate("window.written"), id);
    await page.viewport(390, 280);
    await page.evaluate("copyButton.scrollIntoView({block:'center',behavior:'instant'})");
    await page.click("[data-copy-value]");
    assert.ok(await page.evaluate("copyButton.getBoundingClientRect().bottom <= innerHeight && copyButton.getBoundingClientRect().top >= 0"));
  }
});
