import assert from "node:assert/strict";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { openDetails, openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";

const chrome = sharedGoalChrome();
const nav = "document.querySelector('[data-assistant-works]')";
const field = "document.querySelector('[data-assistant-composer] textarea')";
const about = "document.querySelector('[data-assistant-head-title]')?.parentElement.dataset.about";
const list = async (page: SendBrowser) => { await page.click("[data-assistant-more]"); await page.click("[data-assistant-works-toggle]"); };

test("the ＋ menu starts and switches conversations without mixing their drafts", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { waitFor, click, evaluate } = page;
  const work = await seedWork(page, "你好"), add = "[data-assistant-composer] [data-composer-add]";
  const action = async (id: string) => {
    await click(add);
    await click(`[data-assistant-composer] [data-composer-control=${id}]`);
  };
  await openWork(page, work);
  await waitFor("document.querySelector('[data-assistant-head-title]').textContent.includes('你好')");
  await click("[data-assistant-panel-close]");
  await putInput(page, "你好");
  await waitWork(page, work, view => view.work.draft === "你好");
  assert.equal(await evaluate("!!document.querySelector('[data-assistant-composer] :is([data-composer-receiver], [data-composer-more])')"), false);
  await action("new");
  await waitFor(`${about} === "new" && ${field}.value === "" && document.activeElement === ${field}`);
  await putInput(page, "单独的草稿");
  await action("conversations");
  await waitFor(`${nav}.querySelector('[data-work-id="${work}"]')?.checkVisibility()`);
  await click(`[data-assistant-works] [data-work-id="${work}"]`);
  await waitFor(`${about} === "${work}" && ${field}.value === "你好"`);
  await action("new");
  await waitFor(`${about} === "new" && ${field}.value === "单独的草稿"`);
  // Identical text does not mean the new editor took over the previous conversation's draft.
  await putInput(page, "继续");
  await openWork(page, work);
  await waitFor(`${field}.value === "你好"`);
  await putInput(page, "继续");
  await waitWork(page, work, view => view.work.draft === "继续");
  await action("new");
  await waitFor(`${about} === "new" && ${field}.value === "继续"`);
  await openWork(page, work);
  await waitFor(`${field}.value === "继续"`);
  assert.equal((await readWork(page, work)).work.draft, "继续");
  assert.equal(page.model!.requests.length, 1);
});

test("a discussion sends at once: the assistant's next turn is not offered in it, and its key says so and keeps the words", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { waitFor, evaluate, command, sessionId } = page, choose = "document.querySelector('[data-assistant-composer] [data-compose-menu-toggle]')?.checkVisibility()";
  await openWork(page, await seedWork(page, "你好"));
  await putInput(page, "接着做");
  await waitFor(choose);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:discussion-return-bottom', { detail: { threadId: '' } }))");
  await waitFor("document.querySelector('[data-assistant-island]').dataset.receiver === 'discussion'");
  await putInput(page, "周五发布");
  await waitFor("document.querySelector('[data-assistant-composer] [data-composer-send]')?.checkVisibility() && !document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
  assert.ok(!await evaluate(choose));
  await evaluate(`${field}.focus()`);
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 | 8 }, sessionId);
  await waitFor("document.querySelector('[data-assistant-composer]').textContent.includes(t.text('workbench.discussion.no-next-turn'))");
  assert.equal(await evaluate(`${field}.value`), "周五发布");
});

test("D-41: repeated genuine modifier and middle clicks open the chosen conversation without switching the original", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { command, sessionId, waitFor, evaluate } = page;
  const first = await seedWork(page, "原来的工作"), second = await seedWork(page, "查看另一个项目的进展");
  await openWork(page, first);
  await putInput(page, "这里的草稿不动");
  await page.click("[data-assistant-panel-close]");
  await page.click("[data-assistant-composer] [data-composer-add]");
  await page.click("[data-assistant-composer] [data-composer-control=conversations]");
  await waitFor(`!${nav}.hidden && ${nav}.contains(document.activeElement)`);
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape" }, sessionId);
  await waitFor(`${nav}.hidden && document.activeElement.matches('[data-composer-add]')`);
  assert.deepEqual(await evaluate(`[${about}, ${field}.value]`), [first, "这里的草稿不动"]);
  await list(page);
  const link = `${nav}.querySelector('[data-work-id="${second}"]')`;
  await waitFor(`${link}?.checkVisibility()`);
  const targets = async () => (await command<{targetInfos: Array<{type: string; targetId: string; url: string}>}>("Target.getTargets", {})).targetInfos;
  const original = (await targets()).filter(row => row.url.startsWith(page.origin));
  assert.equal(original.length, 1);
  const opened: string[] = [];
  // sendBrowser owns this isolated browser context, including both new tabs.
  for (const button of ["left", "middle"]) {
    const { x, y } = await evaluate<{ x: number; y: number }>(`(() => {
      const el = ${link}; el.focus(); el.scrollIntoView({ block:'nearest' });
      const r = el.getBoundingClientRect();
      return { x:r.left+r.width/2, y:r.top+r.height/2 };
    })()`);
    const modifiers = button === "middle" ? 0 : process.platform === "darwin" ? 4 : 2;
    for (const type of ["mousePressed", "mouseReleased"]) {
      await command("Input.dispatchMouseEvent", { type, button, modifiers, x, y, clickCount: 1 }, sessionId);
    }
    const end = Date.now() + 5_000;
    for (;;) {
      const next = (await targets()).find(row => row.type === "page" && row.url.startsWith(page.origin)
        && row.targetId !== original[0]!.targetId && !opened.includes(row.targetId));
      if (next) { opened.push(next.targetId); break; }
      assert.ok(Date.now() < end, `${button} click should open another tab`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  assert.equal(opened.length, 2);
  for (const targetId of opened) {
    const tab = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const result = await command<{ result: { value: unknown } }>("Runtime.evaluate", {
      expression: `new Promise(resolve => {
        const end = Date.now() + 15000;
        function check() {
          if ((${about} === '${second}' && document.querySelector('[data-assistant-thread] [data-round]')) || Date.now() >= end)
            return resolve([${about}, location.hash, document.querySelector('[data-assistant-panel]')?.hidden, document.querySelector('[data-assistant-thread] .assistant-msg--user')?.textContent]);
          setTimeout(check, 100);
        }
        check();
      })`, awaitPromise: true, returnByValue: true,
    }, tab.sessionId, 20_000);
    assert.deepEqual(result.result.value, [second, "", false, "查看另一个项目的进展"]);
  }
  assert.deepEqual(await evaluate(`[${about}, ${field}.value, ${nav}.hidden]`), [first, "这里的草稿不动", false]);
  assert.equal(page.model!.requests.length, 2);
});

test("D-41: a failed list can be refreshed, focus survives a repeated read, only wide windows restore it", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { waitFor, evaluate, click } = page;
  const first = await seedWork(page, "对照原件"), second = await seedWork(page, "核对回执");
  await openWork(page, first);
  const failed = await sendBarrier(page, [{ urlPattern:"*/api/assistant/works", requestStage:"Request" }]);
  try {
    await list(page);
    await failed.drop(await failed.next());
    await waitFor(`${nav}.querySelector('[role=alert]')?.checkVisibility()`);
  } finally { await failed.close(); }
  const item = `${nav}.querySelector('[data-work-id="${second}"]')`;
  await evaluate(`window.oldItem = ${item}; ${nav}.querySelector('[role=alert] button').click(); oldItem.focus()`);
  await waitFor(`!${nav}.querySelector('[role=alert]')`);
  assert.equal(await evaluate(`${item} === oldItem && document.activeElement === oldItem`), true);
  await click("[data-assistant-panel-close]");
  await waitFor(`${nav}.hidden`);
  await openWork(page, first);
  await waitFor(`!${nav}.hidden && ${item}?.checkVisibility()`);
  // On a small laptop the conversation can occupy the full input but has no room beside it for another sheet.
  await page.setViewport(1024, 900);
  await waitFor(`${nav}.hidden`);
  await page.setViewport(600, 900);
  await waitFor(`${nav}.hidden`);
  await page.setViewport(1440, 900);
  await waitFor(`!${nav}.hidden && ${item}?.checkVisibility()`);
  await click(`[data-assistant-works] [data-work-id="${second}"]`);
  await waitFor(`${about} === '${second}' && document.activeElement === ${field} && ${nav}.hidden`);
  await page.setViewport(600, 900); await page.setViewport(1440, 900);
  assert.equal(await evaluate(`${nav}.hidden`), true);
});

test("a page bringing a material to A cannot leave it on B when A's stream opens late", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { evaluate, waitFor } = page;
  const a = await seedWork(page, "收材料的工作"), b = await seedWork(page, "另一件工作");
  await openWork(page, b);
  await putInput(page, "B 的草稿", "B 的原文");
  const files = `Array.from(document.querySelectorAll("[data-strip-key^='file:']"), item => item.innerText)`;
  await waitFor(`${files}.length === 1`);
  const expected = await evaluate(files);
  const barrier = await sendBarrier(page, [{ urlPattern: `*/api/assistant/works/${a}/stream`, requestStage: "Request" }]);
  try {
    await evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', {detail: {
      work_id: '${a}', materials: [{ title:'只属于 A 的材料', text:'不应自动加到 B' }]
    }}))`);
    await barrier.next();
    await openWork(page, b);
    await waitFor(`${about} === '${b}' && ${field}.value === "B 的草稿" && document.querySelector('[data-assistant-thread] .assistant-msg--user')?.textContent === '另一件工作'`);
    assert.deepEqual(await evaluate(files), expected);
    assert.equal(page.model!.requests.length, 2);
  } finally { await barrier.close(); }
  await openWork(page, a);
  await waitFor(`${files}.length === 1`);
  assert.ok(await evaluate(`${files}[0].includes('只属于 A 的材料')`));
});

test("D-41: the chooser and project dock pass through a click in their margin but still own the editor", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { command, sessionId, evaluate, waitFor } = page;
  for (const place of ["chooser", "project"]) {
    if (place === "project") {
      await page.navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
    }
    await waitFor(`${field}?.offsetWidth`);
    // A control in the page, behind the bar's inset. A real press must reach it.
    const point = await evaluate<{ x:number; y:number }>(`(() => {
      const bar=document.querySelector(".workbench-bar"), r=bar.getBoundingClientRect();
      const button=document.createElement("button");
      window.through=0;
      button.type="button";
      button.onclick=event=>{if(event.isTrusted)window.through++};
      const side=Math.floor(parseFloat(getComputedStyle(bar).paddingLeft)/2);
      const x=r.left + Math.max(2, side), y=r.top+r.height/2;
      Object.assign(button.style,{position:"fixed",left:(x-7)+"px",top:(y-7)+"px",width:"14px",height:"14px",
        zIndex:String(Number(getComputedStyle(bar).zIndex)-1)});
      bar.before(button);
      return {x,y};
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await command("Input.dispatchMouseEvent", { type, button: "left", ...point, clickCount: 1 }, sessionId);
    }
    assert.equal(await evaluate("window.through"), 1, place);
    await page.click("[data-assistant-composer] textarea");
    assert.equal(await evaluate(`document.activeElement===${field}`), true, place);
  }
});

test("a page hands over only its materials while the person's separate draft and picks stay in the composer", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const id = await seedWork(page, "等我核对");
  await openWork(page, id);
  await putInput(page, "留到下一句", "尚未发送的材料");
  const original = await waitWork(page, id, view => view.work.draft === "留到下一句");
  const files = `Array.from(document.querySelectorAll("[data-strip-key^='file:']"), item => item.innerText)`;
  await page.waitFor(`${files}.length === 1`);
  const selected = await page.evaluate(files);
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    // User activation is real. The fixture page contributes a single message via the public handover.
    await page.evaluate(`(() => {
      const button = document.createElement('button');
      button.id = 'send-page-material';
      button.textContent = '交办';
      button.style.cssText = 'position:fixed;top:50%;left:5%;z-index:9999';
      button.onclick = () => window.dispatchEvent(new CustomEvent("molis:assistant-message", {detail:{
        message_id:"week-one", source:{surface:"desk",title:"团队材料"}, work_id:"${id}", purpose:"delegate",
        text:"请处理这次交办", materials:[{title:"本次交办",text:"这份已经同意提交"}]
      }}));
      document.body.append(button);
    })()`);
    await page.click("#send-page-material");
    const post = await barrier.next();
    const sent = JSON.parse(post.request.postData!);
    assert.equal(sent.written_by, "page");
    assert.equal(sent.work_id, id);
    assert.deepEqual(sent.materials.map((item: { title: string }) => item.title), ["本次交办"]);
    await barrier.release(post);
    const done = await waitWork(page, id, view => view.rounds.length === 2 && view.work.state === "completed");
    assert.equal(done.work.draft, original.work.draft);
    assert.equal(done.work.draft_revision, original.work.draft_revision);
    assert.equal(done.rounds[1]!.text, sent.text);
    assert.deepEqual(await page.evaluate(files), selected);
    assert.equal(await page.evaluate(field + ".value"), original.work.draft);
  } finally { await barrier.close(); }
});

test("First role picker uses this work’s live tools and directory in personal and project scope", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const records = openCharacters(page.homeDirectory, "web-user");
  try {
    for (const [title, tool] of [["查原件", "read-file"], ["运行程序", "run-command"], ["只在个人目录", "search"]] as const) {
      const role = records.service.create({ title, instructions: "核对原件", host_tools: [tool] });
      if (tool !== "search") records.service.roles.addMember(page.projectId!, role.character_id);
    }
  } finally { records.close(); }
  // The drawer is closed at split-screen width, so the role picker is in ＋.
  await page.command("Emulation.setDeviceMetricsOverride", { width: 600, height: 900, deviceScaleFactor: 1, mobile: false }, page.sessionId);
  const ids = [await seedWork(page, "项目里的资料"), await seedWork(page, "自己的资料", "personal")];
  const initial = page.model!.requests.length;
  const open = async () => {
    await page.waitFor("document.querySelector('[data-assistant-composer] [data-composer-add]')?.checkVisibility()");
    await page.click("[data-assistant-composer] [data-composer-add]");
    await page.click("[data-assistant-composer] [data-composer-control=character]");
  };
  const focused = "document.activeElement.matches('[data-task-role-picker] [role=combobox]')";
  const key = async (key: string) => {
    for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key, code: key }, page.sessionId);
  };
  for (const [i, id] of ids.entries()) {
    await openWork(page, id);
    await open();
    await page.waitFor(focused);
    await key("ArrowDown");
    await page.waitFor("document.activeElement.matches('[data-task-role-picker] [role=option]')");
    const options: Array<[string, boolean]> = await page.evaluate<Array<[string, boolean]>>("Array.from(document.activeElement.parentElement.querySelectorAll('[role=option]'), o => [o.textContent, o.disabled])");
    assert.equal(options.find(([name]) => name.includes("查原件"))?.[1], false);
    assert.equal(options.find(([name]) => name.includes("运行程序"))?.[1], true);
    assert.equal(options.some(([name]) => name.includes("只在个人目录")), i === 1);
    await key("Escape");
    await page.waitFor(focused);
    await page.click("[data-task-role-act=close]");
    await page.waitFor("!document.querySelector('[data-task-role-picker]')");
    await page.waitFor("document.activeElement.matches('[data-composer-add]')");
  }
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/characters*", requestStage: "Response" }]);
  try {
    await open();
    await barrier.drop(await barrier.next());
    await page.waitFor("document.activeElement.matches('[data-task-role-act=retry]')");
    assert.equal(await page.evaluate("!!document.querySelector('[data-task-role-picker] .mw-loading')"), false);
    await page.click("[data-task-role-act=retry]");
    const held = await barrier.next();
    assert.equal(new URL(held.request.url).searchParams.get("work"), ids[1]);
    await openWork(page, ids[0]!);
    // Leaving cancels the pending read. Closing the barrier releases any remaining paused response.
    await page.waitFor("!document.querySelector('[data-task-role-picker]')");
  } finally { await barrier.close(); }
  await page.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, page.sessionId);
  await openDetails(page);
  await page.click("[data-assistant-role-picker]");
  await page.waitFor(focused);
  assert.equal(await page.evaluate("document.querySelector('[data-task-role-picker]').textContent.includes('只在个人目录')"), false);
  await page.click("[data-task-role-act=close]");
  await page.waitFor("document.activeElement.matches('[data-assistant-role-picker]')");
  assert.equal(page.model!.requests.length, initial);
});

test("Send to preserves keyboard focus during a slow role load, shows failure in place and rereads on retry", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { command, sessionId, origin, projectId, evaluate, waitFor } = page;
  const records = openCharacters(page.homeDirectory, "web-user");
  try {
    const role = records.service.create({ title: "排版校对", instructions: "核对成稿", host_tools: ["read-file"] });
    records.service.roles.addMember(projectId!, role.character_id);
  } finally { records.close(); }
  await page.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  // A new project conversation has no named receiver. ＋ opens the same Send to menu.
  const add = "[data-assistant-composer] [data-composer-add]";
  const open = async () => {
    await page.click(add);
    await page.click("[data-assistant-composer] [data-composer-control=to]");
  };
  const menu = "document.querySelector('[data-assistant-send-to]:popover-open')";
  await waitFor(`document.querySelector('${add}')?.checkVisibility()`);
  await putInput(page, "还在写，请保留");
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/characters*", requestStage: "Response" }]);
  try {
    await open();
    const first = await barrier.next();
    await waitFor(`${menu}?.querySelector('[aria-checked=true]') === document.activeElement`);
    await evaluate("window.intended = document.activeElement");
    await barrier.release(first);
    await waitFor(`${menu}?.textContent.includes('排版校对')`);
    assert.equal(await evaluate("window.intended === document.activeElement"), true);
    await evaluate(`${menu}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
    await waitFor(`document.activeElement.matches('${add}')`);
    await open();
    await barrier.drop(await barrier.next());
    await waitFor(`${menu}?.querySelector('[role=menuitem]')?.textContent.includes("重试")`);
    assert.equal(await evaluate(`${menu}.textContent.includes("排版校对")`), false);
    await page.click("[data-assistant-send-to] [role=menuitem]");
    await barrier.release(await barrier.next());
    await waitFor(`${menu}?.textContent.includes('排版校对')`);
    assert.equal(await evaluate(`${menu}.contains(document.activeElement)`), true);
    assert.equal(await evaluate(`${field}.value`), "还在写，请保留");
    assert.equal(page.model!.requests.length, 0);
    await page.click(add);
    await waitFor(`!${menu} && document.querySelector('[data-assistant-composer] [data-composer-control=to]')?.checkVisibility()`);
  } finally { await barrier.close(); }
});

test("an existing conversation shows and sends to the role selected from ＋", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], {}, chrome);
  if (!page) return;
  const { command, sessionId, origin, projectId, evaluate, waitFor, click } = page;
  const records = openCharacters(page.homeDirectory, "web-user");
  t.after(() => records.close());
  const role = records.service.create({ title: "排版校对", instructions: "核对成稿", host_tools: [] });
  const member = records.service.roles.addMember(projectId!, role.character_id).current;
  const work = await seedWork(page, "原有对话");
  await page.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await openWork(page, work);
  await putInput(page, "查一下格式");
  await click("[data-assistant-composer] [data-composer-add]");
  await click("[data-assistant-composer] [data-composer-control=to]");
  const choice = `[...document.querySelectorAll('[data-assistant-send-to] [role=menuitemradio]')].find(row => row.textContent.includes('排版校对'))`;
  await waitFor(`${choice}?.checkVisibility()`);
  await evaluate(`${choice}.click()`);
  const receiver = "document.querySelector('[data-assistant-composer] [data-composer-receiver]')";
  await waitFor(`${receiver}?.checkVisibility() && ${receiver}.textContent.includes('排版校对')`);
  assert.equal(await evaluate(`${receiver}.textContent.includes('原有对话')`), false);
  assert.equal(await evaluate(`${field}.value`), "查一下格式");
  assert.equal(page.model!.requests.length, 1);
  await click("[data-assistant-composer] [data-composer-send]");
  const done = await waitWork(page, work, view => view.rounds.length === 2);
  assert.equal(done.rounds[1]!.text, "查一下格式");
  assert.deepEqual(done.rounds[1]!.character?.ref, { kind: "project", member_id: member.member_id });
});
