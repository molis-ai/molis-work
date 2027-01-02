import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
const chrome = sharedGoalChrome();
const layoutBrowser = (t: TestContext) => openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
const title = "[data-home-cell-name]", body = "[data-home-cell-body]";
const ctl = (key: string) => '[data-home-control="' + key + '"]';
const displayed = "Array.from(document.querySelectorAll('.home-text-block'), block => [block.closest('.home-cell').querySelector('h2')?.textContent, block.querySelector('p').textContent])";
const saved = `document.querySelector('[data-home-status] p')?.textContent === ${JSON.stringify(pageText("zh")("workbench.home.layout.saved"))}`;
const settled = `!document.querySelector('[data-home-status] button') && ${saved}`;

// A starter page offers customization after its first layout. Exercise the actual Add text control.
async function addText(b: Browser) {
  const url = b.origin + "/projects/" + b.projectId + "/";
  const navigate = () => b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  const enter = (text: string) => b.command("Input.insertText", { text }, b.sessionId);
  await navigate();
  await b.evaluate(`molisWorkRequest("/projects/${b.projectId}/api/host/surface-home", { method: "POST", body: {layout:{change:"save",layout:{blocks:[]}}} })`);
  await navigate();
  await b.waitFor("document.querySelector('[data-home-control=adjust]')?.hidden === false", 25_000);
  await b.click(ctl("adjust"));
  await b.click(ctl("add:text"));
  await b.waitFor(`document.querySelector('[data-home-cell-body]') && ${settled}`);
  const id = await b.evaluate<string>("document.querySelector('[data-home-cell-body]').dataset.homeCellBody");
  async function replace(field: string, value: string) {
    await b.click(field);
    await b.evaluate("document.activeElement.select()");
    await enter(value);
  }
  return { id, navigate, enter, replace };
}

async function openText(b: Browser, id: string) {
  await b.click(ctl("adjust"));
  await b.click(ctl("cell:open:" + id));
  await b.waitFor("document.querySelector('[data-home-cell-body]')");
}

async function pressDone(b: Browser, duringPress?: () => Promise<unknown>) {
  // The change waits for the press. The control must stay under the pointer until release.
  const point = await b.evaluate<{ x: number; y: number }>(`(async () => {
    const button = document.querySelector('${ctl("layout:done")}');
    button.scrollIntoView({block:'nearest',behavior:'instant'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = button.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  const press = (type: string) => b.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, b.sessionId);
  const underPointer = `document.elementFromPoint(${point.x}, ${point.y})?.closest('button')`;
  assert.equal(await b.evaluate(`(window.pressedDone = ${underPointer})?.dataset.homeControl`), "layout:done", "Done is reachable before the press");
  await press("mousePressed");
  try {
    await duringPress?.();
    await b.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.equal(await b.evaluate(`${underPointer} === window.pressedDone && pressedDone.dataset.homeControl`), "layout:done", "the same button stays under the pointer");
  } finally { await press("mouseReleased"); }
}

test("Home keeps later text while a previous field is still saving", { timeout: 120_000 }, async t => {
  const b = await layoutBrowser(t);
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
  const { id, navigate, enter, replace } = await addText(b);
  await b.evaluate("window.edits = []");
  await b.click(title);
  await enter("本週の予定");
  await b.evaluate("window.slow = true");
  await b.click(body);
  await b.waitFor("typeof window.releaseEdit === 'function'");
  await enter("明日確認 <draft> & 進捗");
  await b.click(ctl("layout:done"));
  await b.evaluate("window.releaseEdit()");
  await b.waitFor(`window.edits.length >= 2 && ${saved} && !document.querySelector('.home-edit[role=toolbar]')`);
  const shown = await b.evaluate("document.querySelector('.home-text-block p')?.textContent");
  await navigate();
  await b.waitFor("document.querySelector('.home-cell:has(.home-text-block) h2')", 25_000);
  assert.deepEqual(await b.evaluate(displayed + "[0]"),
    ["本週の予定", "明日確認 <draft> & 進捗"]);
  assert.equal(shown, "明日確認 <draft> & 進捗");

  // The first response can also arrive while the next field is still focused.
  await b.setViewport(390, 900, true);
  await openText(b, id);
  await replace(title, "下周计划");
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
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), "确认时间和地点");
  assert.equal(await b.evaluate("document.querySelector('[data-home-status] p')?.textContent"), text("workbench.home.edit.unsaved"));
  await b.click(ctl("layout:retry"));
  await b.waitFor("window.edits.length === 2");
  await b.waitFor(`${saved} && !document.querySelector('.home-edit[role=toolbar]')`);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), "确认时间和地点");

  const undo = '.home-edit[role=toolbar] ' + ctl("layout:undo");
  await openText(b, id);
  await b.click(undo);
  await b.waitFor(`document.querySelector('${body}')?.value === '明日確認 <draft> & 進捗'`);
  for (const container of ["[data-home-status]", ".home-edit[role=toolbar]"])
    assert.equal(await b.evaluate(`document.querySelector('${container} ${ctl("layout:undo")}')?.textContent.trim()`), text("workbench.home.layout.redo"));
  await b.click(undo);
  await b.waitFor(`document.querySelector('${body}')?.value === '确认时间和地点'`);
  assert.equal(await b.evaluate(`document.querySelector('${undo}')?.textContent.trim()`), text("workbench.home.layout.undo"));
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p').textContent"), "确认时间和地点");

  const lines = "\n\n  第一项   说明\n\n\n次の項目\n<draft>\n";
  await openText(b, id);
  await replace(body, lines);
  await pressDone(b);
  await b.waitFor("window.edits.length === 1");
  await b.waitFor(`${saved} && !document.querySelector('.home-edit[role=toolbar]')`);
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p').innerText"), lines);
  await openText(b, id);
  assert.equal(await b.evaluate(`document.querySelector('${body}').value`), lines);
});

const invalidate = (b: Browser) => b.evaluate(`(() => {
  for (const stream of window.molisShellStreams.values()) for (const reader of stream.readers) {
    reader.frame({ kind: "invalidate", plugin_uuid: "system.surfaces", partition_id: ${JSON.stringify(b.projectId)}, topics: ["home"], seq: 1 });
  }
})()`);

test("retrying a failed layout read keeps subsequent edits without repeating an undo or reset", { timeout: 120_000 }, async t => {
  const b = await layoutBrowser(t);
  if (!b) return;
  const { id, navigate, enter, replace } = await addText(b);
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
    if (action !== "read") await openText(b, id);
    await b.evaluate(`window.changes = []; window.blocked = "${action}"; window.failChange = null`);
    if (action === "read") await invalidate(b); else await b.click(".home-edit[role=toolbar] " + ctl("layout:" + action));
    await b.waitFor("typeof window.failChange === 'function'");
    await replace(body, draft);
    if (action === "read") await pressDone(b, () => b.evaluate("window.failChange()"));
    else { await b.click(ctl("layout:done")); await b.evaluate("window.failChange()"); }
    await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
    await b.waitFor("document.querySelector('.home-text-block p')?.textContent === " + JSON.stringify(draft));
    assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), draft);
    assert.equal(await b.evaluate("document.querySelector('[data-home-status] button').dataset.homeControl"), "layout:retry");
    await b.click(ctl("layout:retry"));
    await b.waitFor(settled + " && changes.includes('save')");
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
    const current = await b.evaluate<string>("document.querySelector('.home-text-block').closest('[data-home-cell]').dataset.homeCell");
    await openText(b, current);
    await intercept();
    await b.evaluate("window.changes = []; window.blocked = 'reset'; window.failChange = null; window.applyFirst = true");
    await b.click(".home-edit[role=toolbar] " + ctl("layout:reset"));
    await b.waitFor("typeof window.failChange === 'function'");
    await replace(title, "待确认");
    await replace(body, "保留这段文字");
    await b.click(ctl("layout:done"));
    await b.evaluate("window.failChange()");
    await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
    await b.click(ctl("layout:retry"));
    await b.waitFor(`document.querySelector('${ctl("layout:save-new")}')`);
    await openText(b, current);
    assert.equal(await b.evaluate(`document.querySelector('${body}')?.value`), "保留这段文字");
    assert.deepEqual(await b.evaluate("changes.filter(c => c !== 'read')"), ["reset"]);
    await b.click(body);
    await b.evaluate("document.activeElement.selectionStart = document.activeElement.selectionEnd = document.activeElement.value.length");
    await enter("！");
    await b.click(ctl("layout:" + choice));
    await b.waitFor(choice === "save-new" ? settled : "!document.querySelector('[data-home-status] button') && !document.querySelector('.home-text-block')");
    await b.click(ctl("layout:done"));
    assert.equal(await b.evaluate("document.querySelector('.home-edit[role=toolbar]')"), null);
    assert.deepEqual(await b.evaluate("changes.filter(c => c !== 'read')"), choice === "save-new" ? ["reset", "save"] : ["reset"]);
    if (choice === "save-new") {
      await navigate();
      await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
      assert.deepEqual(await b.evaluate(displayed + "[0]"), ["待确认", "保留这段文字！"]);
    }
  }
  await navigate();
  await b.waitFor("document.querySelector('[data-home-groups]')?.childElementCount > 0", 25_000);
  assert.equal(await b.evaluate("document.querySelectorAll('.home-text-block').length"), 0);
});

// A second window edits the layout before the first learns the result of a read or save.
async function saveElsewhere(b: Browser, mode: "not-sent" | "applied" | "conflict" | "title" | "refresh", words = "别处的正文") {
  await b.evaluate(`(() => {
    const send = window.fetch;
    const mode = "${mode}";
    window.requests = [];
    let first = true;
    window.fetch = async (url, init) => {
      if (!String(url).endsWith("/api/host/surface-home") || typeof init?.body !== "string") return send(url, init);
      const data = JSON.parse(init.body);
      if (data.layout) requests.push(data.layout.change);
      if (!first || data.layout?.change !== (mode === "refresh" ? "read" : "save")) return send(url, init);
      first = false;
      if (mode !== "not-sent" && mode !== "refresh" && !(await send(url, init)).ok) throw new Error("First edit failed");
      // The other window edits its own read, even when our edit has already reached the Host.
      const other = layout => send(url, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "x-molis-work-idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ layout }) });
      const { layout: reviewed_layout } = await (await other({ change: "read" })).json();
      const layout = structuredClone(reviewed_layout);
      const blocks = layout.blocks, block = blocks.find(row => row.kind === "text");
      if (mode === "title" || mode === "refresh") block.body = ${JSON.stringify(words)};
      else {
        if (mode === "conflict") block.body = "另一处编辑的正文";
        block.name = "另一处改的标题 " + mode;
        blocks.push({ kind: "text", id: crypto.randomUUID(), name: "新文本块", body: mode });
      }
      window.otherSaved = (await other({ change: "save", layout, reviewed_layout })).ok;
      if (mode !== "refresh") throw new TypeError("Lost reply");
      const read = await send(url, init);
      await new Promise(resolve => { window.releaseRead = resolve; });
      return read;
    };
  })()`);
}

test("retrying a save preserves concurrent changes and never repeats an acknowledged field", { timeout: 120_000 }, async t => {
  const b = await layoutBrowser(t);
  if (!b) return;
  const { id, navigate, enter } = await addText(b);
  for (const mode of ["not-sent", "applied", "conflict"] as const) {
    if (mode !== "not-sent") await openText(b, id);
    await b.click(body);
    await b.evaluate("document.activeElement.select()");
    await saveElsewhere(b, mode);
    await enter("本人修改 " + mode);
    await b.click(ctl("layout:done"));
    await b.waitFor(`document.querySelector('${ctl("layout:retry")}')`);
    assert.equal(await b.evaluate("window.otherSaved"), true);
    await b.click(ctl("layout:retry"));
    if (mode === "conflict") {
      await b.waitFor(`document.querySelector('${ctl("layout:save-new")}')`);
      assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), "本人修改 conflict");
      await b.click(ctl("layout:save-new"));
    }
    await b.waitFor(settled + " && !document.querySelector('.home-edit[role=toolbar]')");
    const changes: string[] = await b.evaluate<string[]>("requests");
    assert.deepEqual(changes.slice(0, 2), ["save", "read"]);
    assert.equal(changes.filter(change => change === "save").length, mode === "applied" ? 1 : 2);
    await navigate();
    await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
    const blocks = await b.evaluate<string[][]>(displayed);
    assert.ok(blocks.some(([, value]) => value === "本人修改 " + mode));
    assert.ok(blocks.some(([title, value]) => title === "新文本块" && value === mode));
    assert.ok(blocks.some(([title, value]) => title === "另一处改的标题 " + mode && value === (mode === "conflict" ? "另一处编辑的正文" : "本人修改 " + mode)));
  }
});

async function refreshElsewhere(b: Browser, words?: string) {
  await saveElsewhere(b, "refresh", words);
  await invalidate(b);
  await b.waitFor("typeof window.releaseRead === 'function'");
  assert.equal(await b.evaluate("window.otherSaved"), true);
}

for (const mode of ["title", "refresh"] as const) test("a layout " + (mode === "title" ? "retry" : "refresh") + " protects a later edit to a field changed in another window", { timeout: 120_000 }, async t => {
  const b = await layoutBrowser(t);
  if (!b) return;
  const { id, navigate, enter } = await addText(b);
  const position = await b.evaluate<number>(`molisWorkRequest("/projects/${b.projectId}/api/host/surface-home", {method:"POST",body:{layout:{change:"read"}}}).then(answer => 1 + answer.layout.blocks.findIndex(block => block.id === "${id}"))`);
  await b.waitFor(`document.querySelector('${title}')`);
  if (mode === "title") {
    await saveElsewhere(b, mode);
    await b.click(title);
    await enter("第一行\n第二行");
    await b.click(body);
    await b.waitFor(`window.otherSaved !== undefined && document.querySelector('${ctl("layout:retry")}')`);
    assert.equal(await b.evaluate("window.otherSaved"), true);
    await enter("本窗口的新正文");
  } else {
    await b.click(body);
    await enter("本窗口的新正文");
    await refreshElsewhere(b);
  }
  await b.click(ctl("layout:done"));
  if (mode === "title") await b.click(ctl("layout:retry"));
  else await b.evaluate("window.releaseRead()");
  await b.waitFor(`document.querySelector('${ctl("layout:save-new")}')`);
  assert.equal(await b.evaluate("document.querySelector('.home-text-block p')?.textContent"), "本窗口的新正文");
  assert.equal(await b.evaluate("document.querySelector('[data-home-status] p')?.textContent"), pageText("zh")("workbench.home.layout.text-changed", { position }));
  await b.click(ctl("layout:save-new"));
  await b.waitFor(settled + " && !document.querySelector('.home-edit[role=toolbar]')");
  assert.equal(await b.evaluate("requests.filter(action => action === 'save').length"), mode === "title" ? 2 : 1);
  await navigate();
  await b.waitFor("document.querySelectorAll('.home-text-block').length === 2", 25_000);
  const blocks = await b.evaluate<string[][]>(displayed);
  assert.deepEqual(blocks.map(([, value]) => value), ["别处的正文", "本窗口的新正文"]);
  if (mode === "title") return assert.deepEqual(blocks.map(([name]) => name), ["第一行\n第二行", "第一行\n第二行"]);

  // Focus alone is not an edit. The next keystroke belongs to the newer text.
  await openText(b, id);
  await b.click(body);
  await refreshElsewhere(b, "核对发票");
  await b.evaluate("window.releaseRead()");
  await b.waitFor(`document.activeElement.matches('${body}') && document.activeElement.value === "核对发票"`);
  await b.evaluate("document.activeElement.selectionStart = document.activeElement.selectionEnd = document.activeElement.value.length");
  await enter("，周四");
  await b.click(ctl("layout:done"));
  await b.waitFor(settled + " && requests.includes('save')");
  await navigate();
  await b.waitFor("document.querySelectorAll('.home-text-block').length === 2", 25_000);
  assert.deepEqual(await b.evaluate(displayed + ".map(([, value]) => value)"), ["核对发票，周四", "本窗口的新正文"]);
});

test("Home retries a rejected oversized field with the corrected text, keeping other changes", { timeout: 90_000 }, async t => {
  const b = await layoutBrowser(t);
  if (!b) return;
  const { navigate, enter, replace } = await addText(b);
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
  // Exercise the real 8 MiB boundary without sending megabytes through the test control channel.
  await b.evaluate(`(() => {
    const field = document.activeElement;
    field.value = "字".repeat(2_800_000);
    field.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await b.click(title);
  const retry = ctl("layout:retry");
  await b.waitFor(`document.querySelector('${retry}')`);
  assert.equal(await b.evaluate("saves[0].status"), 413);
  assert.equal(await b.evaluate("document.querySelector('[data-home-cell-body]').value === '字'.repeat(2_800_000)"), true);
  const hint = await b.evaluate("document.querySelector('[data-home-status] p')?.textContent");
  await enter("周三");
  await replace(body, "逐项核对");
  await b.click(ctl("layout:done"));
  await b.click(retry);
  await b.waitFor(`saves.length === 2 && ${settled} && !document.querySelector('.home-edit[role=toolbar]')`);
  assert.deepEqual(await b.evaluate("saves.map(save => save.status)"), [413, 200], "both corrected fields travel in a single layout");
  assert.equal(hint, await b.evaluate("saves[0].message"));
  await navigate();
  await b.waitFor("document.querySelector('.home-text-block p')", 25_000);
  assert.deepEqual(await b.evaluate(displayed + "[0]"), ["周三", "逐项核对"]);
});
