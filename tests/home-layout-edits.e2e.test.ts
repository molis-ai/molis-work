import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";

test("Home keeps later text while a previous field is still saving", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const text = pageText("zh");
  // Delay delivery of a real response. All reads, edits, invalidations and persistence still go through the project route.
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const send = window.fetch;
    window.edits = [];
    window.fetch = async (url, init) => {
      if (!String(url).endsWith("/api/host/surface-home") || typeof init?.body !== "string") return send(url, init);
      const layout = JSON.parse(init.body).layout;
      if (layout?.change !== "save") return send(url, init);
      if (window.failNext) {
        window.failNext = false;
        throw new TypeError("Offline");
      }
      const response = await send(url, init);
      const block = layout.layout.blocks.find(item => item.kind === "text");
      if (window.slow) {
        window.slow = false;
        await new Promise(resolve => { window.releaseEdit = resolve; });
      }
      window.edits.push(block);
      return response;
    };
  })()` }, b.sessionId);
  const home = b.origin + "/projects/" + b.projectId + "/";
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url: home }, b.sessionId));
  const enter = (value: string) => b.command("Input.insertText", { text: value }, b.sessionId);
  const ctl = (key: string) => '[data-home-control="' + key + '"]';
  const title = "[data-home-layout-title]", body = "[data-home-layout-body]";
  const saved = `document.querySelector('[data-home-status] p')?.textContent === ${JSON.stringify(text("workbench.home.layout.saved"))}`;
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  await b.click(ctl("adjust"));
  await b.click(ctl("layout:add-text"));
  await b.waitFor(`document.querySelector('${title}') && ${saved}`);
  await b.click(title);
  await enter("本週の予定");
  await b.evaluate("window.slow = true");
  await b.click(body);
  await b.waitFor("typeof window.releaseEdit === 'function'");
  await enter("明日確認 <draft> & 進捗");
  await b.click(ctl("layout:done"));
  await b.evaluate("window.releaseEdit()");
  await b.waitFor(`window.edits.length >= 2 && ${saved} && !document.querySelector('[data-home-adjust-bar]')`);
  const shown = await b.evaluate("document.querySelector('.home-text-block p')?.textContent");
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block h2')", 25_000);
  assert.deepEqual(await b.evaluate("Array.from(document.querySelector('.home-text-block').children, item => item.textContent)"),
    ["本週の予定", "明日確認 <draft> & 進捗"]);
  assert.equal(shown, "明日確認 <draft> & 進捗");

  // The first response can also arrive while the next field is still focused.
  await b.setViewport(390, 900, true);
  await b.click(ctl("adjust"));
  await b.click(title);
  await b.evaluate("document.activeElement.select()");
  await enter("下周计划");
  await b.evaluate("window.slow = true");
  await b.click(body);
  await b.waitFor("typeof window.releaseEdit === 'function'");
  await b.evaluate("document.activeElement.select()");
  await enter("确认时间");
  await b.evaluate("window.releaseEdit()");
  await b.waitFor(`window.edits.length === 1 && ${saved}`);
  assert.deepEqual(await b.evaluate(`[document.activeElement.matches('${body}'), document.activeElement.value, document.activeElement.selectionStart]`),
    [true, "确认时间", 4]);
  await enter("和地点");
  await b.evaluate("window.failNext = true");
  await b.click(ctl("layout:done"));
  await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
  assert.equal(await b.evaluate(`document.querySelector('${body}')?.value`), "确认时间和地点");
  assert.equal(await b.evaluate("document.querySelector('[data-home-status] p')?.textContent"), text("workbench.home.layout.save-failed"));
  await b.click(ctl("layout:retry"));
  await b.waitFor("window.edits.length === 2");
  await b.waitFor(`${saved} && !document.querySelector('[data-home-adjust-bar]')`);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), "确认时间和地点");

  const undo = '[data-home-adjust-bar] ' + ctl("layout:undo");
  await b.click(ctl("adjust"));
  await b.click(undo);
  await b.waitFor(`document.querySelector('${body}')?.value === '明日確認 <draft> & 進捗'`);
  for (const container of ["[data-home-status]", "[data-home-adjust-bar]"])
    assert.equal(await b.evaluate(`document.querySelector('${container} ${ctl("layout:undo")}')?.textContent.trim()`), text("workbench.home.layout.redo"));
  await b.click(undo);
  await b.waitFor(`document.querySelector('${body}')?.value === '确认时间和地点'`);
  assert.equal(await b.evaluate(`document.querySelector('${undo}')?.textContent.trim()`), text("workbench.home.layout.undo"));
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p').textContent"), "确认时间和地点");

  const lines = "\n\n  第一项   说明\n\n\n次の項目\n<draft>\n";
  await b.click(ctl("adjust"));
  await b.click(body);
  await b.evaluate("document.activeElement.select()");
  await enter(lines);
  // The save triggered by leaving the field can finish before the person releases Done.
  const point = await b.evaluate<{ x: number; y: number }>(`(() => {
    const button = document.querySelector('${ctl("layout:done")}');
    button.scrollIntoView({block:'center',behavior:'instant'});
    const rect = button.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  const press = (type: string) => b.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, b.sessionId);
  await press("mousePressed");
  await b.waitFor("window.edits.length === 1");
  await b.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  assert.equal(await b.evaluate(`document.elementFromPoint(${point.x}, ${point.y})?.closest('button')?.dataset.homeControl`), "layout:done");
  await press("mouseReleased");
  await b.waitFor(`${saved} && !document.querySelector('[data-home-adjust-bar]')`);
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p').innerText"), lines);
  await b.click(ctl("adjust"));
  assert.equal(await b.evaluate(`document.querySelector('${body}').value`), lines);
});
