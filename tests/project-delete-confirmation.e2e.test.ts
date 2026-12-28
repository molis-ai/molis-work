import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createMolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { pageText } from "./fixtures/page-text.js";

test("SSC-23 project deletion waits for the scope, names both outcomes, and shows the actual folder kept", { timeout: 90_000 }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "molis-settings-scope-")));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "読書会", actor_id: "test" });
  catalog.close();
  const files = join(homeDirectory, "outputs", project.project_id);
  await mkdir(files, { recursive: true });
  await writeFile(join(files, "draft.md"), "要点");
  const localHost = createMolisWorkLocalHost({ homeDirectory });
  const server = createSingleHomeTestWebServer({ homeDirectory, controlToken: "settings-scope-only-test-0123456789", localHost });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await ChromeHarness.start(directory, { executable: requiredHeadlessTestBrowser() });
  t.after(async () => {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  });
  const page = await browser.page();
  await page.viewport(390, 844);
  const next = "/projects/" + project.project_id + "/settings/general";
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const get = window.fetch;
    let count = 0;
    window.requested = [];
    window.fetch = (url, ...args) => (window.requested.push(String(url.url || url)), String(url.url || url).includes("/api/project-settings/runtime"))
      ? Promise.resolve(count++ ? Response.json({}, { status: 503 }) : Response.json({ revision: "1", selected: "a",
          runtimes: [{ runtime_id: "a", display_name: "One" }, { runtime_id: "b", display_name: "Two" }] }))
      : get(url, ...args);
  }` });
  await page.command("Page.navigate", { url: "http://127.0.0.1:" + address.port + "/locale?lang=ja&next=" + encodeURIComponent(next) });
  await page.wait('document.querySelector("[data-project-delete-dialog]")?.dataset.bound === "1"');
  await page.wait('document.querySelector("[data-project-runtime] select")?.value === "a"', { describe: 'JSON.stringify([window.requested,document.querySelector("[data-project-runtime]")?.innerText])' });
  await page.evaluate(`{
    const choice = document.querySelector("[data-project-runtime] select");
    choice.value = "b";
    choice.dispatchEvent(new Event("change"));
    true;
  }`);
  await page.wait('document.querySelector("[data-project-runtime] .settings-form-error")?.checkVisibility()');
  assert.equal(await page.evaluate('document.querySelector("[data-project-runtime] select").value'), "a");
  await page.evaluate(`{
    const get = window.fetch;
    window.fetch = (url, ...options) => String(url).endsWith("/delete-scope")
      ? new Promise(resolve => { window.finishScope = () => resolve(get(url, ...options)); })
      : get(url, ...options);
    true;
  }`);
  await page.click("[data-project-delete-open]");
  await page.wait('typeof window.finishScope === "function"');
  const submit = '[data-project-delete] button[type="submit"]';
  assert.equal(await page.evaluate('document.querySelector("[data-project-delete-confirm] input").disabled'), true);
  await page.evaluate("window.finishScope()");
  await page.wait('document.querySelector("[data-project-delete-output]")?.checkVisibility()');
  assert.equal(await page.evaluate('document.querySelector(\'' + submit + '\').disabled'), true);
  const text = pageText("ja");
  const label = () => page.evaluate('document.querySelector(\'' + submit + '\').innerText');
  await page.click('[data-project-delete-output] [data-ix-option="delete"]');
  assert.equal(await label(), text("workbench.project-settings-folds.delete-project-files"));
  await page.click('[data-project-delete-output] [data-ix-option="keep"]');
  assert.equal(await label(), text("workbench.project-settings-folds.delete-project-keep-files"));
  await page.click(submit);
  await page.wait('document.querySelector("[data-project-delete-kept-path]")?.checkVisibility()', {
    describe: 'document.querySelector("[data-project-delete-error]")?.textContent',
  });
  assert.equal(await page.evaluate('document.querySelector("[data-project-delete-kept-path]").textContent'), files);
  assert.equal(await readFile(join(files, "draft.md"), "utf8"), "要点");
  assert.equal(await page.evaluate('document.querySelector("[data-project-delete-dialog]").scrollWidth <= innerWidth'), true);
});
