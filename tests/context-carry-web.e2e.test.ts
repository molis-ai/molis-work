import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { clean, handy, sideBySide, taken } from "./fixtures/carry-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openSideTool } from "./fixtures/workbench-bar.js";

/*
 * A link by itself, wherever it stands in the workbench, and what is on the page of the side panel's own browser (119-4): each goes where
 * anything dragged goes. The browser in the panel is a second real Chrome, so what it says of a drag is its own.
 */

type Point = { x: number; y: number };
const said = (words: string) => `[...document.querySelectorAll('.placement-toast')].some(card => card.innerText.includes(${JSON.stringify(words)}))`;
const strip = "[...document.querySelectorAll('[data-strip-key^=\"file:\"]')].map(item => item.textContent.replace(/\\s+/g, ' ').trim())";
const written = (homeDirectory: string, projectId: string, id: string) => { const store = openPagesStore(homeDirectory, projectId); try { return JSON.stringify(store.get(id).body); } finally { store.close(); } };

test("a link in a page goes by itself: to the message box with its address, into a document as a link, and by the keyboard", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { left, right, goals, pages, id, projectId, homeDirectory, evaluate, waitFor, frameAt, mouse, pressWords, carry, chip, undo, box, place } = b, address = "https://example.com/signup?day=1";
  // What a page of a plugin shows of somebody's writing: a link to the web, and one to an object of this project.
  await left.evaluate(`document.querySelector('[data-assistant-context] [id^=goal-title-]').insertAdjacentHTML('afterend', '<p><a id="web" href="${address}">报名说明</a> · <a id="object" href="/projects/${projectId}/?openObject=pages_document&openItem=${id}">看指引</a> · <a id="settings" href="/settings/models">设置</a> · <a id="badge" href="https://example.com/badge" style="display:inline-block"><img alt="报名状态" width="30" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a></p>')`);
  const at = async (link: string): Promise<Point> => {
    const [frame, inside] = [await frameAt(goals), await left.evaluate<Point>(`(() => { const r = document.getElementById('${link}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)];
    return { x: frame.left + inside.x, y: frame.top + inside.y };
  };
  const lift = async (link: string, to: Point) => { const from = await at(link); await mouse("mousePressed", from.x, from.y); await carry(from, to); };

  await lift("web", box);
  await chip("报名说明");
  await place("shelf");
  assert.equal(await evaluate("document.querySelector('[data-carry-place=\"work-item\"]')"), null, "nobody here owns a page of the web");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.match((await evaluate<string[]>(strip))[0]!, /报名说明/);
  await undo();

  // One that is a picture is as much a link.
  await lift("badge", box);
  await chip("报名状态");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.match((await evaluate<string[]>(strip))[0]!, /报名状态/);
  await undo();

  // One of the workbench's own page stays in the hand when what it stood in is drawn again, as a reply still being written is.
  const own = await evaluate<Point>("(() => { document.body.insertAdjacentHTML('beforeend', '<a id=\"own\" href=\"https://example.com/own\" style=\"position:fixed;left:45%;top:120px;z-index:99999;padding:8px;background:#fff\">回复里的链接</a>'); const r = document.getElementById('own').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  await mouse("mousePressed", own.x, own.y);
  await carry(own, box);
  await chip("回复里的链接");
  await evaluate("document.getElementById('own').remove()");
  await new Promise(resolve => setTimeout(resolve, 400));
  await mouse("mouseMoved", box.x + 1, box.y);
  await chip("回复里的链接");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  await undo();

  // The document beside it: shown first, and what is written leads to the address.
  const line = await right.evaluate<Point>("(() => { const r = document.querySelectorAll('.ProseMirror p')[1].getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; })()"), frame = await frameAt(pages), to = { x: frame.left + line.x, y: frame.top + line.y };
  await lift("web", to);
  await chip("添加到此处");
  await mouse("mouseReleased", to.x, to.y);
  await right.waitFor("document.querySelector('.pages-landing-link')?.textContent === '报名说明'");
  await right.evaluate("document.querySelector('.pages-pop .mw-btn--primary').click()");
  await right.waitFor("document.querySelector('.ProseMirror p a')");
  assert.ok(written(homeDirectory, projectId!, id).includes(`{"type":"link","attrs":{"href":"${address}"}}`));

  // One that opens an object is that object: it can go into a work item, and never into itself.
  await lift("object", box);
  await chip("看指引");
  await place("work-item");
  await carry(box, to);
  await chip("无法添加到此处");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor(clean);

  // Without a pointer.
  await left.evaluate("document.getElementById('web').focus()");
  await left.frameCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: ".", code: "Period", windowsVirtualKeyCode: 190, modifiers: 2 });
  await waitFor("document.querySelector('.mw-carry-ways')");
  const ways = await evaluate<string[]>("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].map(item => item.textContent)");
  assert.ok(ways.includes("发送给助理") && ways.includes("置物架") && ways.includes("入场指引 · 作为链接插入"), ways.join(" | "));
  await evaluate("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].find(item => item.textContent === '发送给助理').click()");
  await waitFor(`${taken} === 1`);
  assert.match((await evaluate<string[]>(strip))[0]!, /报名说明/);
  await undo();

  // In the document being edited a link's words are selected first, all of them: lifted, they are that link and not only its words.
  const chosen = await right.evaluate<Point>("(() => { const link = document.querySelector('.ProseMirror p a'), words = document.createTreeWalker(link, NodeFilter.SHOW_TEXT).nextNode(); document.querySelector('.ProseMirror').focus(); getSelection().setBaseAndExtent(words, 0, words, words.data.length); const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()", undefined, "person");
  await waitFor(handy);
  const now = await frameAt(pages), from = { x: now.left + chosen.x, y: now.top + chosen.y };
  await pressWords(from);
  await carry(from, box);
  await chip("报名说明");
  await place("shelf");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.doesNotMatch((await evaluate<string[]>(strip))[0]!, /选中/, "named as the link it is");
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** `other`: the same server under another name, which is another site. */
const pageWith = (other: string) => `<!doctype html><title>集合通知</title><style>*{margin:0}body>*{position:absolute;left:10px}</style>
<a id="link" style="top:20px" href="/route">步行路线</a><p id="words" style="top:60px">东门十七点半开放。</p>
<img id="map" style="top:100px;width:60px;height:60px" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" srcset="/map.png 1x" alt="地图">
<div id="card" style="top:180px;width:90px;height:30px;background:#ccc" draggable="true">卡片</div><div id="lane" style="top:230px;width:180px;height:50px;background:#eee">空</div>
<iframe id="other" style="top:300px;width:200px;height:50px;border:0" src="${other}/frame"></iframe>
<script>card.addEventListener("dragstart",event=>event.dataTransfer.setData("text/plain","card-1"));lane.addEventListener("dragover",event=>event.preventDefault());
lane.addEventListener("drop",event=>{event.preventDefault();lane.textContent="收到 "+event.dataTransfer.getData("text/plain")});window.pressedThere=0;addEventListener("message",()=>window.pressedThere++);window.clicks=0;addEventListener("click",()=>window.clicks++);</script>`;

const FRAME = `<!doctype html><style>*{margin:0}</style><a style="display:block;height:50px" href="/inner">别站的链接</a><script>addEventListener("click",event=>event.preventDefault());addEventListener("pointerdown",()=>parent.postMessage("pressed","*"),true)</script>`;

/** The side panel's browser on a page of its own, with where each thing on it is in the workbench. */
async function browserBeside(t: TestContext) {
  const site = createServer((request, response) => {
    const picture = request.url === "/map.png";
    response.writeHead(200, { "content-type": picture ? "image/png" : "text/html; charset=utf-8" });
    response.end(picture ? PNG : request.url === "/frame" ? FRAME : pageWith(`http://localhost:${(site.address() as { port: number }).port}`));
  });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.closeAllConnections(); site.close(); });
  // The page itself, from the browser the workbench's Host runs in this process.
  const { page: pageOf } = BrowserHost.prototype;
  let page: ReturnType<BrowserHost["page"]> | undefined;
  t.mock.method(BrowserHost.prototype, "page", function (this: BrowserHost, projectId: string) { return page = pageOf.call(this, projectId); });
  const b = await sideBySide(t);
  if (!b) return;
  const { evaluate, waitFor } = b, origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  await openSideTool(b, "browser");
  await waitFor("document.querySelector('[data-browser-canvas]')?.getClientRects().length");
  await evaluate(`(() => { const field = document.querySelector('[data-browser] form input'); field.value = '${origin}/'; field.form.requestSubmit(); })()`);
  await waitFor("document.querySelector('[data-browser-view]').ariaLabel.includes('集合通知') && document.querySelector('[data-browser-cover]').hidden");
  // The panel takes no press before the page is drawn: a person would be pressing on what they cannot see yet.
  await waitFor("!document.querySelector('[data-browser-view]').hasAttribute('data-turning')");
  const shown = page!;
  const at = async (id: string): Promise<Point> => {
    const [view, inside] = [await evaluate<Point>("(() => { const r = document.querySelector('[data-browser-canvas]').getBoundingClientRect(); return { x: r.left, y: r.top }; })()"),
      JSON.parse(String(await shown.evaluate(`JSON.stringify((() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 20), y: r.top + r.height / 2 }; })())`))) as Point];
    return { x: view.x + inside.x, y: view.y + inside.y };
  };
  /** Pressed, held as words need it, and pulled a little, then on until the workbench has it in hand. */
  const lift = async (id: string, words: string) => {
    const from = await at(id), pulled = { x: from.x + 14, y: from.y + 5 };
    await b.pressWords(from);
    await b.carry(from, pulled);
    await b.chip(words);
    return pulled;
  };
  return { ...b, page: shown, address: origin, at, lift };
}

test("what is on the page in the side panel's browser goes where it is let go: a link, words, a picture", { timeout: 180_000 }, async t => {
  const b = await browserBeside(t);
  if (!b) return;
  const { right, pages, id, homeDirectory, projectId, page, address, evaluate, waitFor, frameAt, mouse, carry, chip, undo, box, place, at, lift } = b;

  const link = await lift("link", "步行路线");
  assert.equal(await evaluate("document.querySelector('.mw-carry-row:not([hidden])')"), null, "over the page it is the page's own");
  await carry(link, box);
  await chip("加入「助理」的输入框（暂不发送）");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.match((await evaluate<string[]>(strip))[0]!, /步行路线/);
  await undo();
  assert.equal(page.snapshot().url, address + "/", "and the page has not opened it");

  // Words, into the document: quoted, they lead back to the page they are from.
  await page.evaluate("getSelection().selectAllChildren(document.getElementById('words'))");
  const line = await right.evaluate<Point>("(() => { const r = document.querySelectorAll('.ProseMirror p')[1].getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; })()"), frame = await frameAt(pages), to = { x: frame.left + line.x, y: frame.top + line.y };
  await carry(await lift("words", "东门十七点半开放。"), to);
  await chip("添加到此处");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor("[...document.querySelectorAll('.mw-carry-ways button')].some(way => way.textContent === '作为引用插入')");
  await evaluate("[...document.querySelectorAll('.mw-carry-ways button')].find(way => way.textContent === '作为引用插入').click()");
  await right.waitFor("document.querySelector('.pages-pop .mw-btn--primary')");
  await right.evaluate("document.querySelector('.pages-pop .mw-btn--primary').click()");
  await right.waitFor("document.querySelector('.ProseMirror blockquote a')");
  assert.ok(written(homeDirectory, projectId!, id).includes(`{"type":"link","attrs":{"href":"${address}/"}}`));

  // A picture is the picture itself.
  await carry(await lift("map", "地图"), box);
  const shelf = await place("shelf");
  await carry(box, shelf);
  await mouse("mouseReleased", shelf.x, shelf.y);
  await waitFor(said("已添加到置物架"));
  assert.ok((await evaluate<string[]>("molisWorkRequest('/api/platform/shelf/', { method: 'GET' }).then(shelf => shelf.materials.map(item => item.name))")).some(name => name.startsWith("map") && name.endsWith(".png")));
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  await waitFor(`!${said("已添加到置物架")}`);

  // Out of a frame of another site, and that frame hears the person afterwards.
  await page.evaluate("getSelection().removeAllRanges()");
  await carry(await lift("other", "别站的链接"), box);
  await chip("加入「助理」的输入框（暂不发送）");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  await undo();
  const there = await at("other"), hears = async () => {
    const heard = Number(await page.evaluate("pressedThere"));
    await mouse("mousePressed", there.x, there.y);
    await mouse("mouseReleased", there.x, there.y);
    for (let turn = 0; turn < 50 && await page.evaluate("pressedThere") === heard; turn++) await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(await page.evaluate("pressedThere"), heard + 1);
  };
  await hears();
  // Nor does it stop hearing them when something of the page around it is let go on it, or carried across it.
  await carry(await lift("link", "步行路线"), there);
  await mouse("mouseReleased", there.x, there.y);
  await waitFor(clean);
  await hears();
  const across = await lift("link", "步行路线");
  await carry(across, there);
  await carry(there, box);
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  await undo();
  await hears();

  // Without a pointer: the words selected on it.
  await page.evaluate("getSelection().selectAllChildren(document.getElementById('words'))");
  await evaluate("document.querySelector('[data-browser-keys]').focus()");
  await b.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: ".", code: "Period", windowsVirtualKeyCode: 190, modifiers: 2 }, b.sessionId);
  await waitFor("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].some(item => item.textContent === '发送给助理')");
  await evaluate("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].find(item => item.textContent === '发送给助理').click()");
  await waitFor(`${taken} === 1`);
  await undo();
  const press = await at("lane"), before = await page.evaluate("clicks");
  await mouse("mousePressed", press.x, press.y);
  await mouse("mouseReleased", press.x, press.y);
  for (let turn = 0; turn < 50 && await page.evaluate("clicks") === before; turn++) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(await page.evaluate("clicks"), Number(before) + 1, "the page still takes what is done on it");
});

test("a page in the side panel's browser still drags its own things, and a drag given up leaves it as it was", { timeout: 180_000 }, async t => {
  const b = await browserBeside(t);
  if (!b) return;
  const { page, evaluate, waitFor, mouse, carry, box, at, lift } = b, lane = () => page.evaluate("lane.textContent");
  const until = async (words: string) => { for (let turn = 0; turn < 50 && await lane() !== words; turn++) await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(await lane(), words); };
  const into = await at("lane");
  await carry(await lift("card", "card-1"), into);
  await mouse("mouseReleased", into.x, into.y);
  await until("收到 card-1");
  await waitFor(clean);
  assert.equal(await evaluate(`${taken} === 0 && !document.querySelector('.placement-toast')`), true, "nothing came of it anywhere else");

  // Out of the page and in again, it is the page's once more.
  await page.evaluate("lane.textContent = '空'");
  const card = await lift("card", "card-1");
  await carry(card, box);
  await waitFor("document.querySelector('.mw-carry-row:not([hidden])')");
  await carry(box, into);
  await waitFor("!document.querySelector('.mw-carry-row:not([hidden])')");
  await mouse("mouseReleased", into.x, into.y);
  await until("收到 card-1");
  assert.equal(await evaluate(taken), 0);

  // Escape: letting go afterwards puts it nowhere, and the page takes the next one.
  await page.evaluate("lane.textContent = '空'");
  await carry(await lift("card", "card-1"), box);
  await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
  await waitFor(clean);
  await mouse("mouseReleased", box.x, box.y);
  assert.deepEqual([await evaluate(taken), await lane()], [0, "空"]);
  await carry(await lift("card", "card-1"), into);
  await mouse("mouseReleased", into.x, into.y);
  await until("收到 card-1");
});
