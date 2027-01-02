import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

test("page dialogs take their default buttons from the opening page, even when the module loaded before the language", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user");
  if (!b) return;
  const module = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/page-dialog.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "dialogs",
  }).outputFiles[0]!.text;
  const buttons = "Array.from(document.querySelectorAll('[data-page-dialog] footer button'), button => button.textContent)";
  for (const locale of ["zh", "en", "ja"] as const) {
    const url = b.origin + "/locale?lang=" + locale + "&next=%2Fsettings%2Fappearance";
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    await b.waitFor("typeof molisWorkPageConfirm === 'function' && typeof molisWorkPagePrompt === 'function'");
    const standard = [readWorkbenchText("common.control.cancel", locale), readWorkbenchText("common.control.confirm", locale)];
    await b.evaluate("void (window.answer = molisWorkPageConfirm({ title: 'Plan' }))");
    assert.deepEqual(await b.evaluate(buttons), standard);
    await b.click("[data-page-dialog=confirm] button[type=button]");
    assert.equal(await b.evaluate("window.answer"), false);

    // Run a fresh copy under the same loading order as the entry script. The real language is installed before the click.
    await b.evaluate(`(() => {
      const installed = globalThis.t;
      try {
        globalThis.t = undefined;
        ${module}
        window.ask = dialogs.pagePrompt;
      } finally { globalThis.t = installed; }
      window.answer = window.ask({ title: "Plan" }, "A  B");
    })()`);
    assert.deepEqual(await b.evaluate(buttons), standard);
    await b.click("[data-page-dialog=prompt] button[type=submit]");
    assert.equal(await b.evaluate("window.answer"), "A  B");
    await b.evaluate("void (window.answer = molisWorkPageConfirm({ title: 'Plan', cancelLabel: 'Later', confirmLabel: 'Use A' }))");
    assert.deepEqual(await b.evaluate(buttons), ["Later", "Use A"]);
    await b.click("[data-page-dialog=confirm] button[type=submit]");
    assert.equal(await b.evaluate("window.answer"), true);
  }
});
