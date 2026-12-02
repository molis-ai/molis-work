import assert from "node:assert/strict";
import test from "node:test";
import { openAutomationBrowser } from "./fixtures/automation-recommendations-browser.js";

// The old Studio's suggestion button went with it (113-5 K1); saving a suggestion as a Pages document is the same from the Home entry.
// The file keeps its name because scripts/run-tests/pool.mjs times it by that name.
test("AUT-07: a suggestion saves one editable Pages document and opens it", { timeout: 95_000 }, async t => {
  const { fixture, project, page, base, go, navigate, loaded } = await openAutomationBrowser(t);
  await go("/");
  const open = `[data-automation-open="${project.project_id}"]`;
  await page.wait("!!document.querySelector(" + JSON.stringify(open) + ")");
  await page.click(open);
  await loaded();
  await page.click("[data-automation-save]");
  await page.wait("document.querySelector('[data-automation-progress]')?.textContent.includes('文稿')");
  assert.equal(await page.evaluate("document.querySelector('[data-automation-error]').hidden"), true);
  const saved = await fixture.web.get<{ documents: Array<{ id: string }> }>(base + "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages");
  assert.equal(saved.documents.length, 1);
  await navigate(() => page.click("[data-automation-save]"));
  await page.wait("document.querySelector('iframe[data-plugin-frame=pages]')?.checkVisibility() || new URL(location.href).searchParams.get('openItem') === " + JSON.stringify(saved.documents[0]!.id));
});
