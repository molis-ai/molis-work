import assert from "node:assert/strict";
import test from "node:test";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { aimAt, openWork, putInput, seedWork, sendBarrier, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { ASSISTANT_FOLD_KEY } from "./fixtures/assistant-fold.js";

const chrome = sharedGoalChrome();

test("CUI-18/19: inspect same-name sources, remove one bad attachment, keep keyboard focus and send just the remaining material", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, click } = browser;
  const key = async (key: "Escape" | "Enter") => {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", {
      type, key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27,
      ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
    }, sessionId);
  };
  await browser.setViewport(600, 900);
  await putInput(browser, "只看加入的材料。");
  await evaluate(`(() => {
    window.field = document.querySelector("[data-assistant-composer] textarea");
    window.file = n => document.querySelectorAll("[data-assistant-composer] .mw-upload")[n];
    window.chip = n => document.querySelectorAll("[data-strip-key^='file:']")[n];
    window.panel = () => document.querySelector('.mw-source-preview[role="dialog"]');
    window.peek = () => panel()?.querySelector("p")?.textContent;
    document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: {
      materials: [{ title: "摘要", text: "草稿" }, { title: "摘要", text: "定稿" }]
    }}));
  })()`);
  await waitFor("chip(1)?.querySelector('[data-mw-source]')");
  await evaluate("chip(0).querySelector('[data-mw-source]').focus()");
  await key("Enter");
  await waitFor("peek() === '草稿'");
  assert.deepEqual(await evaluate(`[panel().parentElement === document.body, getComputedStyle(panel()).position, panel().hasAttribute('data-positioned')]`), [true, "fixed", true]);
  await key("Escape");
  assert.equal(await evaluate("document.activeElement === chip(0).querySelector('[data-mw-source]')"), true);
  await evaluate("chip(0).querySelector('.assistant-strip-act').focus()");
  await key("Enter");
  await waitFor("!chip(1) && document.activeElement === chip(0).querySelector('[data-mw-source]')");
  await key("Enter");
  await waitFor("peek() === '定稿'");
  await key("Escape");
  await evaluate(`(() => {
    const data = new DataTransfer();
    data.items.add(new File(["上周 100"],"日报.txt",{type:"text/plain"}));
    data.items.add(new File(["不能读"],"不能读取.xls",{type:"application/vnd.ms-excel"}));
    data.items.add(new File(["本周 120"],"日报.txt",{type:"text/plain"}));
    field.focus();
    field.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,clipboardData:data}));
  })()`);
  await waitFor("file(2) && !document.querySelector('.mw-upload.is-reading') && file(1).querySelector('small.is-failed')");
  assert.ok(await evaluate("file(1).textContent.includes('不能读取.xls') && file(1).querySelector('small').textContent.length > 0"));
  const send = "[data-assistant-composer] [data-composer-send]";
  assert.equal(await evaluate(`document.querySelector('${send}').disabled`), true);
  await evaluate("file(0).querySelector('button[data-mw-source]').focus()");
  await key("Enter");
  await waitFor("peek() === '上周 100'");
  const first = await evaluate("panel().querySelector('small').textContent");
  await key("Escape");
  await evaluate("file(1).querySelector('[data-composer-remove]').focus()");
  await key("Enter");
  await waitFor("!file(2) && document.activeElement === file(1).querySelector('button[data-mw-source]')");
  await key("Enter");
  await waitFor("peek() === '本周 120'");
  assert.notEqual(await evaluate("panel().querySelector('small').textContent"), first);
  await key("Escape");
  assert.equal(await evaluate("document.activeElement === file(1).querySelector('[data-mw-source]')"), true);
  await click(send);
  await waitFor(CURRENT_WORK);
  const id = await evaluate<string>(CURRENT_WORK);
  const result = await waitWork(browser, id, view => view.work.state === "completed");
  assert.deepEqual(result.rounds[0].materials.map(item => item.title), ["摘要", "日报.txt", "日报.txt"]);
  assert.equal(result.rounds[0].text, "只看加入的材料。");
  assert.equal(await evaluate("!!document.querySelector('.mw-source-preview')"), false);
});

test("119-3: a file the desktop window hands over lands in the message box unsent, and the sender hears it was taken", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!browser) return;
  const { evaluate, waitFor } = browser;
  await putInput(browser, "先别发。");
  const hand = (detail: string) => evaluate<boolean>(`!document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: ${detail} }))`);
  assert.equal(await hand(`{ files: [new File(["周六 18:00 供电"], "场地说明.txt", { type: "text/plain" })] }`), true);
  await waitFor("document.querySelector('[data-assistant-composer] .mw-upload')?.textContent.includes('场地说明.txt') && !document.querySelector('.mw-upload.is-reading')");
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "先别发。");
  assert.equal(await evaluate(`!!(${CURRENT_WORK})`), false, "nothing was sent");
  assert.equal(await hand(`{ materials: [{ title: "摘要", text: "定稿" }] }`), true);
  assert.equal(await hand("{}"), false, "nothing came with it");
});

test("related work retries in place and follows the current project even when object ids are identical", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!page) return;
  const { projectId, evaluate, waitFor, click } = page;
  const object = { kind: "minute", id: "meeting", title: "纪要" };
  const related = async (project: string, prefix: string, text: string) => {
    const result = await evaluate<AssistantSendResult>(`fetch('${prefix}/api/assistant/send', {
      method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({
        request_id: crypto.randomUUID(), scope: '${project}', text: '${text}',
        materials: [{ kind:'text', material_id:'minute', explicit:true, title:'纪要', text:'${text}', object:${JSON.stringify(object)} }]
      })
    }).then(r => r.json())`);
    assert.ok(result.work?.work_id);
    await waitWork(page, result.work.work_id, view => view.work.state === "completed");
    return result.work.work_id;
  };
  const project = await related(projectId!, "/projects/" + projectId, "项目关联工作");
  const personal = await related(PERSONAL_SPACE_PROJECT_ID, "", "个人关联工作");
  const current = await seedWork(page, "正在看的工作");
  await openWork(page, current);
  await putInput(page, "新草稿");
  const field = "document.querySelector('[data-assistant-composer] textarea')";
  const work = (id: string) => `document.querySelector('[data-strip-key="work:${id}"]')`;
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/related*", requestStage: "Request" }]);
  try {
    await evaluate(`document.querySelector(".chooser").setAttribute("data-assistant-context", JSON.stringify({
      plugin_id: "${builtinPluginUuid("pages")}", object: ${JSON.stringify(object)}, surface_title: "纪要"
    }));${field}.focus();${field}.setSelectionRange(1, 2)`);
    const first = await barrier.next();
    assert.equal(new URL(first.request.url).pathname, "/projects/" + projectId + "/api/assistant/related");
    await barrier.drop(first);
    const retry = '[data-strip-key="related"]';
    await waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
    assert.deepEqual(await evaluate(`[${field}.value, document.activeElement === ${field}, ${field}.selectionStart, ${field}.selectionEnd]`),
      ["新草稿", true, 1, 2]);
    await click(retry);
    await barrier.release(await barrier.next());
    await waitFor(`${work(project)}?.checkVisibility()`);
    assert.equal(await evaluate(`!!${work(personal)}`), false);
    await click(await evaluate<string>(ASSISTANT_FOLD_KEY));
    await aimAt(page, "personal");
    const changed = await barrier.next();
    assert.equal(new URL(changed.request.url).pathname, "/api/assistant/related");
    await evaluate(field + ".focus()");
    assert.equal(await evaluate(`!!${work(project)}`), false, "old titles disappear before the new response");
    await barrier.release(changed);
    await waitFor(`${work(personal)}?.checkVisibility()`);
    await evaluate(`${work(personal)}.focus()`);
    assert.equal(await evaluate(`document.activeElement === ${work(personal)} && ${work(personal)}.checkVisibility()`), true);
    await evaluate(field + ".focus()");
    await click(`[data-strip-key="work:${personal}"]`);
    await waitFor(`${CURRENT_WORK} === '${personal}' && !document.querySelector('[data-assistant-panel]').hidden`);
    await waitFor(`[...document.querySelectorAll('.assistant-msg--user')].some(node => node.textContent === "个人关联工作")`);
    assert.equal(page.model!.requests.length, 3, "looking up or opening an item does not start a new round");
  } finally { await barrier.close(); }
});

// WLN-32: what the page offers comes and goes on its own, in a row between the conversation and the input. When that moved the
// conversation between a press and its release, the browser saw two different targets and sent no click at all.
test("the conversation does not move under a press: a button pressed as the page's object goes still answers", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!page) return;
  const { command, sessionId, evaluate, waitFor } = page;
  const work = await seedWork(page, "按住时页面变了");
  await openWork(page, work);
  const more = "document.querySelector('[data-assistant-more]')", strip = "document.querySelector('[data-assistant-context-strip]')";
  const frames = () => evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))");
  const at = () => evaluate<{ x: number; y: number }>(`(() => { const box = ${more}.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const object = JSON.stringify(JSON.stringify({ plugin_id: builtinPluginUuid("pages"), surface_title: "纪要", object: { kind: "minute", id: "meeting", title: "纪要" } }));
  const mouse = (type: string, point: { x: number; y: number }) => command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, sessionId);
  await evaluate(`document.querySelector(".chooser").setAttribute("data-assistant-context", ${object})`);
  await waitFor(`${strip}.checkVisibility()`);
  await frames();
  const before = await at();
  await mouse("mousePressed", before);
  await evaluate(`document.querySelector(".chooser").removeAttribute("data-assistant-context")`);
  await frames();
  assert.deepEqual(await at(), before, "nothing moves while the button is held");
  await mouse("mouseReleased", before);
  await waitFor("document.querySelector('[data-assistant-more-menu]')?.checkVisibility()", 3_000);
  await waitFor(`!${strip}.checkVisibility()`, 3_000);
  assert.notDeepEqual(await at(), before, "the row goes once the press is over");
});
