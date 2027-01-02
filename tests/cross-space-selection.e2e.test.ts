import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
const master = "document.querySelector('[data-cross-space-master]')";
const auto = "document.querySelector('[data-cross-space-all-projects]')";
const all = "document.querySelector('[data-cross-space-select-all]')";
const endpoint = "/api/settings/personal/cross-space";

async function openSettings(t: TestContext) {
  let visible = "", hidden = "";
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    chrome,
    async prepareHome(homeDirectory) {
      const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
      try {
        visible = (await catalog.createProject({ display_name: "Budget 26", actor_id: "browser-test" })).project_id;
        hidden = (await catalog.createProject({ display_name: "Archive", actor_id: "browser-test" })).project_id;
      } finally { catalog.close(); }
    },
  });
  assert.ok(browser?.projectId);
  const { projectId, web, evaluate, waitFor } = browser;
  await web.post(endpoint, { enabled: true, project_ids: [hidden] });
  const granted = async () => {
    const response = await fetch(browser.origin + endpoint, { headers: { origin: browser.origin, "x-molis-work-control-token": browser.controlToken } });
    assert.equal(response.status, 200);
    return (await response.json() as { project_ids: string[] }).project_ids.sort();
  };
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/personal/settings/general" }, browser.sessionId));
  const ready = () => waitFor(`${master}?.checked && !${master}.disabled`);
  await ready();
  const find = (text: string) => evaluate(`(() => {
    const field = document.querySelector('[data-cross-space-search]');
    field.value = ${JSON.stringify(text)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return document.querySelectorAll('[data-cross-space-project]').length;
  })()`);
  return { browser, granted, ready, find, visible, hidden, projectId };
}

test("cross-space bulk changes only touch matching projects and never invert a hidden selection", async t => {
  const { browser, granted, ready, find, visible, hidden, projectId } = await openSettings(t);
  await browser.evaluate(master + ".click()");
  await browser.waitFor(`!${master}.disabled && !${master}.checked`);
  assert.equal(await browser.evaluate("document.querySelector('[data-cross-space-search]').disabled"), false);
  assert.equal(await find("Archive"), 1);
  assert.equal(await browser.evaluate(`document.querySelector('[data-cross-space-project="${hidden}"] input').checked && ${all}.disabled`), true);
  await browser.evaluate(master + ".click()");
  await ready();
  assert.equal(await find("Budget"), 1);
  const before = await browser.evaluate(`${all}.textContent`);
  await browser.evaluate(all + ".click()");
  await ready();
  assert.deepEqual(await granted(), [visible, hidden].sort(), "the unmatched project " + projectId + " stays private");
  assert.notEqual(await browser.evaluate(`${all}.textContent`), before);
  await browser.evaluate(all + ".click()");
  await ready();
  assert.deepEqual(await granted(), [hidden]);
  assert.equal(await find("No such project"), 0);
  assert.equal(await browser.evaluate(`${all}.disabled`), true);
  await find("");
  await browser.evaluate(auto + ".click()");
  await ready();
  assert.equal(await browser.evaluate(`${all}.disabled && Array.from(document.querySelectorAll('[data-cross-space-project] input')).every(box => box.disabled && box.checked)`), true);
  await browser.evaluate(auto + ".click()");
  await ready();
  assert.deepEqual(await granted(), [hidden]);
});

test("cross-space settings read back the actual choice after the response to a successful save is lost", async t => {
  const { browser, granted, visible, hidden } = await openSettings(t);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*" + endpoint, requestStage: "Response" }]);
  try {
    await browser.evaluate(`document.querySelector('[data-cross-space-project="${visible}"] input').click()`);
    const saved = await barrier.next();
    assert.equal(saved.responseStatusCode, 200);
    assert.deepEqual(await granted(), [visible, hidden].sort());
    await barrier.drop(saved);
  } finally { await barrier.close(); }
  await browser.waitFor(`!${master}.disabled`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-cross-space-project="${visible}"] input').checked`), true);
});
