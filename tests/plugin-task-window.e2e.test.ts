import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codeBundle, PACKAGE_PLUGIN_ID, withStage } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("an installed page can scroll a long subtask and return to a visible opener", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  await h.install(codeBundle(undefined, (files, manifest) => {
    withStage(files, manifest);
    manifest.ui.style_features = ["subtask-conversation"];
    files[PLUGIN_PACKAGE_FILES.client] = buildSync({
      bundle: true, write: false, platform: "browser", format: "esm", minify: true,
      stdin: { resolveDir: process.cwd(), contents: `
        import { renderSubtaskConversation } from "@molis-ai/molis-work-plugin-sdk/ui";
        export default ({ root, view }) => {
          if (!view.task) {
            root.innerHTML = '<div id="history" style="height:200px;overflow:auto"><button id="open">Read</button><div style="height:900px"></div></div>';
            root.querySelector("#open").onclick = () => view.openTask({ title: "Review" });
            return;
          }
          const labels = { back: "Back", close: "Close", messages: "Messages", latest: "Latest", loading: "Loading",
            readFailed: "Read failed", retry: "Retry", children: "Children", unread: "Unread", working: "Working",
            actionFailed: "Action failed", unknown: "Unknown", check: "Check" };
          root.innerHTML = renderSubtaskConversation({ labels, composerHtml: '<textarea aria-label="Reply"></textarea>',
            view: { title: view.task.input.title, parent: { title: "Notes", target: "notes" }, target: "answer", binding: "answer:1", running: false,
              status: { state: "round-ended", label: "Done" },
              messages: [{ id: "report", role: "assistant", content: { text: "Report details. ".repeat(400) } }] } });
          root.querySelector("[data-subtask-close]").onclick = () => view.task.close();
        }` },
    }).outputFiles[0]!.text;
  }));
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser),
      evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    await page.command("Page.navigate", { url: server.origin + "/projects/" + h.reference.project_id + "/?openPlugin=" + PACKAGE_PLUGIN_ID });
    const main = await pluginFrameBrowser(t, driver, PACKAGE_PLUGIN_ID, undefined, `[data-work-surface="${PACKAGE_PLUGIN_ID}"] iframe[data-plugin-frame]`);
    const task = await pluginFrameBrowser(t, driver, PACKAGE_PLUGIN_ID, undefined, "[data-work-task-float] iframe[data-plugin-frame]");
    await main.waitFor("document.querySelector('#open')?.checkVisibility()");
    await main.click("#open");
    await task.waitFor("document.querySelector('[data-subtask-head]')?.textContent.includes('Review')");
    const reachable = `[document.querySelector('[data-subtask-close]'), document.querySelector('textarea')].every(el => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })`;
    assert.equal(await task.evaluate(reachable), true);
    const bottom = await task.evaluate(`(() => {
      const thread = document.querySelector('[data-subtask-thread]');
      thread.scrollTop = thread.scrollHeight;
      return thread.scrollTop > 0 && thread.scrollTop + thread.clientHeight >= thread.scrollHeight - 1;
    })()`);
    assert.equal(bottom, true);
    assert.equal(await task.evaluate(reachable), true);
    const visible = `(() => {
      const button = document.querySelector('#open'), r = button.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === button;
    })()`;
    assert.equal(await main.evaluate(visible), true);
    await main.evaluate("document.querySelector('#history').scrollTop = 800");
    assert.equal(await main.evaluate(visible), false);
    await task.click("[data-subtask-close]");
    await main.waitFor("document.hasFocus() && document.activeElement === document.querySelector('#open') && " + visible);
  } finally { await browser.close(); }
});
