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

test("retrying a failed layout read keeps subsequent edits without repeating an undo or reset", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const ctl = (key: string) => '[data-home-control="' + key + '"]';
  const body = "[data-home-layout-body]";
  const home = b.origin + "/projects/" + b.projectId + "/";
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url: home }, b.sessionId));
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  await b.click(ctl("adjust"));
  await b.click(ctl("layout:add-text"));
  await b.waitFor(`document.querySelector('${body}')`);
  const intercept = () => b.evaluate(`(()=>{
    const send = window.fetch;
    window.changes = [];
    window.fetch = async (url, init) => {
      if (!String(url).endsWith("/api/host/surface-home") || typeof init?.body !== "string") return send(url, init);
      const change = JSON.parse(init.body).layout?.change;
      if (change) changes.push(change);
      if (change && window.blocked === change) {
        window.blocked = null;
        if (window.applyFirst) await send(url, init);
        await new Promise(resolve => { window.failChange = resolve; });
        throw new TypeError("Offline");
      }
      return send(url, init);
    };
  })()`);
  await intercept();
  for (const action of ["read", "undo", "reset"]) {
    const draft = "修改尚未保存 " + action;
    if (action !== "read") await b.click(ctl("adjust"));
    await b.evaluate(`window.changes = []; window.blocked = "${action}"; window.failChange = null`);
    if (action === "read") {
      await b.evaluate(`(() => {
        for (const stream of window.molisShellStreams.values()) for (const reader of stream.readers) {
          reader.frame({ kind: "invalidate", plugin_uuid: "system.surfaces", partition_id: ${JSON.stringify(b.projectId)}, topics: ["home"], seq: 1 });
        }
      })()`);
    } else await b.click("[data-home-adjust-bar] " + ctl("layout:" + action));
    await b.waitFor("typeof window.failChange === 'function'");
    await b.click(body);
    await b.evaluate("document.activeElement.select()");
    await b.command("Input.insertText", { text: draft }, b.sessionId);
    await b.click(ctl("layout:done"));
    await b.evaluate("window.failChange()");
    await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
    await b.click(ctl("layout:done"));
    assert.equal(await b.evaluate(`document.querySelector('${body}')?.value`), draft);
    assert.equal(await b.evaluate("document.querySelector('[data-home-status] button').dataset.homeControl"), "layout:retry");
    await b.click(ctl("layout:retry"));
    await b.waitFor("!document.querySelector('[data-home-adjust-bar]') && changes.includes('save')");
    const calls: string[] = await b.evaluate<string[]>("changes");
    assert.deepEqual(calls.slice(0, 3), [action, "read", "save"]);
    assert.equal(calls.filter(call => call === "undo" || call === "reset").length, action === "read" ? 0 : 1);
    assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), draft);
  }
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p').textContent"), "修改尚未保存 reset");

  // Lose only the response. The reset actually removed the block on the server.
  for (const choice of ["save-new", "discard"]) {
    await b.click(ctl("adjust"));
    await intercept();
    await b.evaluate("window.changes = []; window.blocked = 'reset'; window.failChange = null; window.applyFirst = true");
    await b.click("[data-home-adjust-bar] " + ctl("layout:reset"));
    await b.waitFor("typeof window.failChange === 'function'");
    await b.click("[data-home-layout-title]");
    await b.evaluate("document.activeElement.select()");
    await b.command("Input.insertText", { text: "待确认" }, b.sessionId);
    await b.click(body);
    await b.evaluate("document.activeElement.select()");
    await b.command("Input.insertText", { text: "保留这段文字" }, b.sessionId);
    await b.click(ctl("layout:done"));
    await b.evaluate("window.failChange()");
    await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
    await b.click(ctl("layout:retry"));
    await b.waitFor(`document.querySelector('${ctl("layout:save-new")}') || !document.querySelector('[data-home-adjust-bar]')`);
    assert.equal(await b.evaluate(`document.querySelector('${body}')?.value`), "保留这段文字");
    assert.deepEqual(await b.evaluate("changes.filter(c => c !== 'read')"), ["reset"]);
    await b.click(body);
    await b.evaluate("document.activeElement.selectionStart = document.activeElement.selectionEnd = document.activeElement.value.length");
    await b.command("Input.insertText", { text: "！" }, b.sessionId);
    await b.click(ctl("layout:" + choice));
    await b.waitFor("!document.querySelector('[data-home-adjust-bar]')");
    assert.deepEqual(await b.evaluate("changes.filter(c => c !== 'read')"), choice === "save-new" ? ["reset", "save"] : ["reset"]);
    if (choice === "save-new") {
      await navigate();
      await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
      assert.deepEqual(await b.evaluate("Array.from(document.querySelectorAll('.home-text-block > *'), el => el.textContent)"), ["待确认", "保留这段文字！"]);
    }
  }
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  assert.equal(await b.evaluate("document.querySelectorAll('.home-text-block').length"), 0);
});

test("retrying a save preserves concurrent changes and never repeats an acknowledged field", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const ctl = (key: string) => '[data-home-control="' + key + '"]';
  const home = b.origin + "/projects/" + b.projectId + "/";
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url: home }, b.sessionId));
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  await b.click(ctl("adjust"));
  await b.click(ctl("layout:add-text"));
  await b.waitFor("document.querySelector('[data-home-layout-body]')");
  for (const mode of ["not-sent", "applied", "conflict"]) {
    if (mode !== "not-sent") await b.click(ctl("adjust"));
    const body = "[data-home-layout-body]";
    await b.click(body);
    await b.evaluate(`(() => {
      const send = window.fetch, field = document.activeElement;
      const previous = field.value;
      field.select();
      window.requests = [];
      let intercepted = false;
      window.fetch = async (url, init) => {
        if (!String(url).endsWith("/api/host/surface-home") || typeof init?.body !== "string") return send(url, init);
        const data = JSON.parse(init.body);
        if (data.layout) requests.push(data.layout.change);
        if (data.layout?.change !== "save" || intercepted) return send(url, init);
        intercepted = true;
        if ("${mode}" !== "not-sent" && !(await send(url, init)).ok) throw new Error("First edit failed");
        // A second client saves a new title and adds a block before the first client learns its outcome.
        const blocks = data.layout.layout.blocks, block = blocks.find(row => row.kind === "text");
        if ("${mode}" === "not-sent") block.body = previous;
        if ("${mode}" === "conflict") block.body = "另一处编辑的正文";
        block.title = "另一处改的标题 ${mode}";
        blocks.push({ kind: "text", block_id: crypto.randomUUID(), title: "新文本块", body: "${mode}" });
        // Independent saves have distinct submission IDs, including when the first response is lost.
        const headers = new Headers(init.headers);
        headers.set("x-molis-work-idempotency-key", crypto.randomUUID());
        window.otherSaved = (await send(url, { ...init, headers, body: JSON.stringify(data) })).ok;
        throw new TypeError("Offline");
      };
    })()`);
    await b.command("Input.insertText", { text: "本人修改 " + mode }, b.sessionId);
    await b.click(ctl("layout:done"));
    await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
    assert.equal(await b.evaluate("window.otherSaved"), true);
    await b.click(ctl("layout:retry"));
    if (mode === "conflict") {
      await b.waitFor(`document.querySelector('${ctl("layout:save-new")}')`);
      assert.equal(await b.evaluate(`document.querySelector('${body}').value`), "本人修改 conflict");
      await b.click(ctl("layout:save-new"));
    }
    await b.waitFor("!document.querySelector('[data-home-adjust-bar]')");
    const changes: string[] = await b.evaluate<string[]>("requests");
    assert.deepEqual(changes.slice(0, 2), ["save", "read"]);
    assert.equal(changes.filter(change => change === "save").length, mode === "applied" ? 1 : 2);
    await navigate();
    await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
    const blocks = await b.evaluate<string[][]>("Array.from(document.querySelectorAll('.home-text-block'), block => Array.from(block.children, item => item.textContent))");
    assert.ok(blocks.some(([, value]) => value === "本人修改 " + mode));
    assert.ok(blocks.some(([title, value]) => title === "新文本块" && value === mode));
    assert.ok(blocks.some(([title, value]) => title === "另一处改的标题 " + mode && value === (mode === "conflict" ? "另一处编辑的正文" : "本人修改 " + mode)));
  }
});

test("a layout retry also protects a later edit to a field changed in another window", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const ctl = (key: string) => '[data-home-control="' + key + '"]';
  const home = b.origin + "/projects/" + b.projectId + "/";
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url: home }, b.sessionId));
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  await b.click(ctl("adjust"));
  await b.click(ctl("layout:add-text"));
  const title = "[data-home-layout-title]", body = "[data-home-layout-body]";
  await b.waitFor(`document.querySelector('${title}')`);
  await b.evaluate(`(() => {
    const send = window.fetch;
    let first = true;
    window.fetch = async (url, init) => {
      if (!first || !String(url).endsWith("/api/host/surface-home") || typeof init?.body !== "string") return send(url, init);
      const data = JSON.parse(init.body);
      if (data.layout?.change !== "save") return send(url, init);
      first = false;
      await send(url, init);
      data.layout.layout.blocks.find(row => row.kind === "text").body = "别处的正文";
      // Independent saves have distinct submission IDs, including when the first response is lost.
      const headers = new Headers(init.headers);
      headers.set("x-molis-work-idempotency-key", crypto.randomUUID());
      window.updatedElsewhere = (await send(url, { ...init, headers, body: JSON.stringify(data) })).ok;
      throw new TypeError("Lost reply");
    };
  })()`);
  await b.click(title);
  await b.command("Input.insertText", { text: "第一行\n第二行" }, b.sessionId);
  await b.click(body);
  await b.waitFor(`window.updatedElsewhere !== undefined && document.querySelector('${ctl("layout:retry")}')`);
  assert.equal(await b.evaluate("window.updatedElsewhere"), true);
  await b.command("Input.insertText", { text: "本窗口的新正文" }, b.sessionId);
  await b.click(ctl("layout:done"));
  await b.click(ctl("layout:retry"));
  await b.waitFor(`document.querySelector('${ctl("layout:save-new")}') || !document.querySelector('[data-home-adjust-bar]')`);
  assert.equal(await b.evaluate(`document.querySelector('${body}')?.value`), "本窗口的新正文");
  assert.equal(await b.evaluate("document.querySelector('[data-home-status] p')?.textContent"), pageText("zh")("workbench.home.layout.text-changed", { position: 1 }));
  await b.click(ctl("layout:save-new"));
  await b.waitFor("!document.querySelector('[data-home-adjust-bar]')");
  await navigate();
  await b.waitFor("document.querySelectorAll('.home-text-block').length === 2", 25_000);
  assert.deepEqual(await b.evaluate("Array.from(document.querySelectorAll('.home-text-block'), block => Array.from(block.children, child => child.textContent))"),
    [["第一行\n第二行", "本窗口的新正文"], ["第一行\n第二行", "别处的正文"]]);
});

test("Home retries a rejected oversized field with the corrected text, keeping other changes", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const home = b.origin + "/projects/" + b.projectId + "/";
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url: home }, b.sessionId));
  const ctl = (key: string) => '[data-home-control="' + key + '"]';
  const body = "[data-home-layout-body]", title = "[data-home-layout-title]";
  const enter = (text: string) => b.command("Input.insertText", { text }, b.sessionId);
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  await b.click(ctl("adjust"));
  await b.click(ctl("layout:add-text"));
  await b.waitFor("document.querySelector('[data-home-layout-body]')");
  await b.evaluate(`(() => {
    const send = window.fetch;
    window.saves = [];
    window.fetch = async (url, init) => {
      const reply = await send(url, init);
      if (String(url).endsWith("/api/host/surface-home") && typeof init?.body === "string" && JSON.parse(init.body).layout?.change === "save") {
        const result = await reply.clone().json();
        saves.push({ status: reply.status, message: result.error });
      }
      return reply;
    };
  })()`);
  await b.click(body);
  const original = "字".repeat(22_000);
  await enter(original);
  await b.click(title);
  const retry = ctl("layout:retry");
  await b.waitFor(`document.querySelector('${retry}')`);
  assert.equal(await b.evaluate("saves[0].status"), 413);
  assert.equal(await b.evaluate("document.querySelector('[data-home-layout-body]').value"), original);
  const hint = await b.evaluate("document.querySelector('[data-home-status] p')?.textContent");
  await enter("周三");
  await b.click(body);
  await b.evaluate("document.activeElement.select()");
  await enter("逐项核对");
  await b.click(ctl("layout:done"));
  await b.click(retry);
  await b.waitFor(`saves.length >= 2 && (!document.querySelector('[data-home-adjust-bar]') || document.querySelector('${retry}'))`);
  assert.deepEqual(await b.evaluate("saves.map(save => save.status)"), [413, 200, 200]);
  assert.equal(hint, await b.evaluate("saves[0].message"));
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.deepEqual(await b.evaluate("Array.from(document.querySelector('.home-text-block').children, item => item.textContent)"), ["周三", "逐项核对"]);
});
