import assert from "node:assert/strict";
import test from "node:test";
import { clean, sideBySide, taken } from "./fixtures/carry-browser.js";
import { pressSideTool } from "./fixtures/workbench-bar.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

const words = pageText("zh", "pages"), PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const OWNER = '[data-side-body^="plugin:system.shelf/"] iframe[data-side-frame]';

/** The two pages side by side, and the Shelf open on the right with what the test puts on it. */
async function withShelf(t: Parameters<typeof sideBySide>[0], items: readonly object[], desktop = false) {
  const b = await sideBySide(t);
  if (!b) return;
  const { evaluate, mouse } = b;
  for (const item of items) await evaluate(`molisWorkRequest('/api/platform/shelf/${"entries" in item ? "folders" : "items"}', { body: ${JSON.stringify(item)} }).then(() => true)`);
  // The desktop app's way to its shell, in the window's own page; what it is asked is kept.
  if (desktop) await evaluate("(() => { globalThis.invoked = []; globalThis.__TAURI__ = { core: { invoke: (name, input) => { invoked.push([name, input]); return Promise.resolve(null); } } }; return true; })()");
  const shelfKey = await evaluate<string>(`document.querySelector('[data-side-tools] [data-side-plugin^="system.shelf"]').dataset.sideTool`);
  const openShelf = () => pressSideTool(b, shelfKey);
  await openShelf();
  const side = await pluginFrameBrowser(t, b, undefined, OWNER), row = (name: string) => `[...document.querySelectorAll('[data-shelf-entry]')].find(item => item.dataset.shelfName === ${JSON.stringify(name)})`;
  await side.waitFor(`document.querySelectorAll('[data-shelf-entry]').length >= ${items.length}`);
  const inWindow = async (at: { x: number; y: number }) => {
    const [outer, inner] = await evaluate<{ left: number; top: number }[]>(`(() => { const owner = document.querySelector('${OWNER}'); return [owner, owner.contentDocument.querySelector('iframe[data-plugin-frame]')].map(frame => { const { left, top } = frame.getBoundingClientRect(); return { left, top }; }); })()`);
    return { x: outer!.left + inner!.left + at.x, y: outer!.top + inner!.top + at.y };
  };
  /** Presses on a row, on its very name, where the pointer is in the workbench's own viewport. */
  const press = async (name: string) => {
    const at = await side.evaluate<{ x: number; y: number }>(`(() => { const row = ${row(name)}; row.scrollIntoView({ block: 'nearest' }); const r = row.querySelector('.shelf-name').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
    const from = await inWindow(at);
    await mouse("mousePressed", from.x, from.y);
    return from;
  };
  const strip = "[...document.querySelectorAll('[data-assistant-composer] .mw-upload .mw-composer__name')].map(name => name.textContent)";
  const pressed = (name: string) => side.evaluate(`${row(name)}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`);
  /** What asks for the page's own press: a real one, on the button. */
  const click = async (selector: string) => {
    await side.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`);
    await side.click(selector);
  };
  return { ...b, side, row, inWindow, press, strip, pick: pressed, click, openShelf };
}
const file = (filename: string, text: string) => ({ filename, bytes_base64: Buffer.from(text).toString("base64"), mime: "text/markdown" });
const picture = { filename: "平面图.png", bytes_base64: PNG, mime: "image/png" };

test("IM-09 selected words go to an open discussion and from the Shelf to the same draft without sending", { timeout: 150_000 }, async t => {
  const b = await withShelf(t, [file("复测.md", "第一轮通过。\n\n仅引用这一句。\n\n其他说明。")]);
  if (!b) return;
  const { evaluate, waitFor, side, mouse, carry } = b;
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion', focus: false } })); molisWorkDiscussion.open()");
  await waitFor("document.querySelector('[data-discussion-name-form]')?.checkVisibility()");
  await evaluate(`{ const form = document.querySelector('[data-discussion-name-form]'), input = form.querySelector('input');
    input.value = 'Lee'; input.dispatchEvent(new Event('input', { bubbles: true })); form.requestSubmit(); }`);
  const input = "document.querySelector('[data-discussion-input]')", draft = "[data-discussion-form] .mw-disc-excerpt";
  await waitFor(`document.querySelector('[data-discussion-name-gate]').hidden && ${input}?.checkVisibility()`);
  const undo = async () => {
    await waitFor("document.querySelector('.placement-toast button')");
    await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === t.text('common.control.undo')).click()");
    await waitFor(`!document.querySelector('${draft}')`);
    assert.equal(await evaluate("document.querySelectorAll('[data-discussion-messages] [data-message]').length"), 0);
  };

  // The main pane and the discussion are both visible. Drop directly on the actual input.
  const selected = b.title.slice(0, 4);
  const direct = await b.take(selected);
  const finish = await evaluate<{ x: number; y: number }>(`(() => {
    const r = ${input}.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await carry(direct, finish);
  await waitFor(`${input}.hasAttribute('data-dropping')`);
  assert.equal(await evaluate(`document.querySelectorAll('${draft}').length`), 0);
  await mouse("mouseReleased", finish.x, finish.y);
  await waitFor(`document.querySelector('${draft} p')?.checkVisibility()`);
  assert.deepEqual(await evaluate(`[document.querySelector('${draft} p').textContent, ${input}.value]`), [selected, ""]);
  await undo();

  // The Shelf takes over that same rail. Its frame must stay visible for the duration of the drag.
  await b.openShelf();
  await waitFor(`document.querySelector('${OWNER}')?.checkVisibility() && !${input}.checkVisibility()`);
  await side.click("[data-shelf-list=materials] [data-shelf-entry] .shelf-name");
  const line = "[...document.querySelectorAll('[data-shelf-preview] p')].find(p => p.textContent.trim() === '仅引用这一句。')";
  await side.waitFor(`${line}?.getClientRects().length`);
  const point = await side.evaluate<{ x: number; y: number }>(`(() => {
    const p = ${line}, range = document.createRange();
    p.scrollIntoView({ block: 'center' });
    range.selectNodeContents(p.firstChild);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 12, y: rect.top + rect.height / 2 };
  })()`);
  await waitFor(`document.querySelector('${OWNER}').contentDocument.querySelector('.mw-ctx:not([hidden]) button[data-key]')`);
  assert.equal(await side.evaluate("getSelection().toString()"), "仅引用这一句。");
  const start = await b.inWindow(point);
  await b.pressWords(start);
  await carry(start, b.box);
  const target = await b.place("discussion");
  await carry(b.box, target);
  await waitFor("document.querySelector('[data-carry-place=discussion][data-dropping]:not([data-refused])')?.checkVisibility()");
  assert.ok(await evaluate(`document.querySelector('${OWNER}').checkVisibility()`));
  assert.equal(await evaluate(`document.querySelectorAll('${draft}').length`), 0);
  await mouse("mouseReleased", target.x, target.y);
  await waitFor(`${input}.checkVisibility() && !document.querySelector('${OWNER}')?.checkVisibility()`);
  await waitFor(`document.querySelector('${draft} .mw-disc-excerpt-from')?.textContent.includes('复测.md')`);
  assert.deepEqual(await evaluate(`[document.querySelector('${draft} p').textContent, ${input}.value]`), ["仅引用这一句。", ""]);
  await undo();
});

test("a picture and several rows of the Shelf go into the message box as files, by a drag, a button or a key; a folder says why it cannot", { timeout: 180_000 }, async t => {
  const b = await withShelf(t, [file("集合说明.md", "东门十七点半开放。"), picture, { name: "布展素材", entries: [{ relative: "a.txt", mime: "text/plain", bytes_base64: Buffer.from("灯串").toString("base64") }] }]);
  if (!b) return;
  const { side, row, press, strip, pick, click, evaluate, waitFor, mouse, carry, chip, box } = b;
  assert.equal(await side.evaluate("document.querySelectorAll('[data-shelf-entry][draggable]').length"), 0, "in a browser the workbench carries the row");

  await carry(await press("平面图.png"), box);
  await chip("平面图.png");
  await chip("加入「助理」的输入框（暂不发送）");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${clean} && ${strip}.join() === '平面图.png'`);
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "", "nothing is written, and nothing is sent");
  // What is attached is the picture itself, read back from where the message keeps it.
  await waitFor("document.querySelector('[data-assistant-composer] .mw-upload img')?.naturalWidth === 1");
  await waitFor("document.querySelector('.placement-toast button')");
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  await waitFor(`${strip}.length === 0`);

  await carry(await press("布展素材"), box);
  await chip("「布展素材」是文件夹，无法整体添加");
  await waitFor("document.querySelector('[data-carry-place=\"box\"]').hasAttribute('data-refused')");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${clean} && document.querySelector('.placement-toast')?.textContent.includes('未能添加：布展素材')`);
  assert.deepEqual(await evaluate(strip), []);

  // Several picked: the row under the pointer brings the others along.
  await pick("集合说明.md");
  await pick("平面图.png");
  await side.waitFor("document.querySelector('[data-shelf-put=assistant]')?.checkVisibility()");
  await carry(await press("集合说明.md"), box);
  await chip("等 2 件");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${clean} && ${strip}.sort().join() === ['集合说明.md', '平面图.png'].sort().join()`);
  await waitFor("[...document.querySelectorAll('.placement-toast button')].some(button => button.textContent === '撤销')");
  await evaluate("[...document.querySelectorAll('.placement-toast button')].findLast(button => button.textContent === '撤销').click()");
  await waitFor(`${strip}.length === 0`);

  // The same by the button under the list.
  await click("[data-shelf-put=assistant]");
  await waitFor(`${strip}.length === 2`);

  // And from the keyboard: M on a row asks where; the list has the focus, and gives it back.
  await side.evaluate(`${row("布展素材")}.focus()`);
  await side.frameCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "m", code: "KeyM", text: "m", windowsVirtualKeyCode: 77 });
  await waitFor("document.activeElement?.closest('.mw-carry-ways')");
  const list = await evaluate<string[]>("[...document.querySelectorAll('.mw-carry-ways button')].map(item => item.textContent)");
  assert.equal(list[0], "发送给助理 · 「布展素材」是文件夹，无法整体添加");
  assert.ok(!list.includes("Shelf"), "it is on the Shelf already");
  await side.frameCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => undefined);
});

test("text on the Shelf goes into the document beside it as text, shown there first; a result has a button for it", { timeout: 180_000 }, async t => {
  const said = "志愿者先到露台集合。", b = await withShelf(t, [file("集合说明.md", said), picture]);
  if (!b) return;
  const { side, right, row, press, click, evaluate, waitFor, mouse, carry, chip, frameAt, pages, projectId } = b;
  const place = await right.evaluate<{ x: number; y: number }>("(() => { const r = document.querySelectorAll('.ProseMirror p')[1].getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; })()");
  const frame = await frameAt(pages), to = { x: frame.left + place.x, y: frame.top + place.y };
  const confirm = `[...document.querySelectorAll('.pages-pop button')].find(button => !button.hidden && button.textContent === ${JSON.stringify(words("pages.landing.put-in"))})`;
  await carry(await press("集合说明.md"), to);
  await chip("添加到此处");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor("document.querySelectorAll('.mw-carry-ways button').length >= 3");
  const ways = await evaluate<string[]>("[...document.querySelectorAll('.mw-carry-ways button')].map(item => item.textContent)");
  assert.deepEqual(ways, [words("pages.attach.insert.verb"), words("pages.attach.quote.verb"), words("pages.attach.link.verb")], "as its text first, or as a link to it");
  await evaluate("document.querySelector('.mw-carry-ways button').click()");
  await right.waitFor(confirm);
  assert.equal(await right.evaluate("document.querySelectorAll('.ProseMirror p')[1].textContent"), "雨天改走西门。", "nothing is written before it is confirmed");
  await right.evaluate(`${confirm}.click()`);
  await right.waitFor(`document.querySelector('.ProseMirror').textContent.includes(${JSON.stringify(said)})`);

  // A result made here: one press puts it into the page that is open, shown first in the same way.
  await evaluate(`(async () => { const send = (path, body) => molisWorkRequest('/api/platform/shelf/' + path, { body }); const { item } = await send('sample', {}); await send('jobs', { recipe: 'extract_text', item_ids: [item.item_id], option_id: '', shortcut_id: '' }); return true; })()`);
  await side.evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await side.waitFor("document.querySelector('[data-shelf-list=results] [data-shelf-entry]')");
  const result = await side.evaluate<string>("document.querySelector('[data-shelf-list=results] [data-shelf-entry]').dataset.shelfName");
  await side.click("[data-shelf-tab=results]");
  await side.click("[data-shelf-list=results] [data-shelf-entry] .shelf-name");
  await click("[data-shelf-put=page]");
  await right.waitFor(confirm);
  const body = await evaluate<string>(`molisWorkRequest('/api/platform/shelf/', { method: 'GET' }).then(({ results }) => results[0].preview_text.trim().split(/\\s+/)[0])`);
  assert.ok(!await right.evaluate(`document.querySelector('.ProseMirror').textContent.includes(${JSON.stringify(result)})`));
  await right.evaluate(`${confirm}.click()`);
  await right.waitFor(`document.querySelector('.ProseMirror').textContent.includes(${JSON.stringify(body)})`);
  assert.equal(await evaluate(taken), 0);
  assert.ok(projectId && row);
});

test("in the desktop app a row goes where the workbench takes it, and at the edge of the window it goes on as the system's own drag of the file", { timeout: 180_000 }, async t => {
  const b = await withShelf(t, [file("集合说明.md", "东门十七点半开放。"), picture], true);
  if (!b) return;
  const { side, row, press, strip, pick, evaluate, waitFor, mouse, carry, chip, box } = b, out = () => evaluate<[string, { paths: string[]; itemIds: string[] }][]>("invoked.filter(([name]) => name === 'files_drag_out')");
  assert.equal(await side.evaluate("document.querySelectorAll('[data-shelf-entry][draggable]').length"), 0);
  await carry(await press("平面图.png"), box);
  await chip("加入「助理」的输入框（暂不发送）");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${clean} && ${strip}.join() === '平面图.png'`);
  assert.deepEqual(await out(), [], "in the window it is the workbench that carries it");

  // Out of the window: every one that was picked goes along, once, and nothing is let go in here.
  await pick("集合说明.md");
  await pick("平面图.png");
  const ids = await side.evaluate<string[]>(`[${row("集合说明.md")}, ${row("平面图.png")}].map(item => item.dataset.shelfItem)`), edge = { x: 1439, y: 420 };
  await carry(await press("集合说明.md"), box);
  await chip("等 2 件");
  // Its list is drawn anew meanwhile, as when something being made is done: the row that was pressed is gone from it.
  await side.evaluate(`(() => { globalThis.pressedRow = ${row("集合说明.md")}; window.dispatchEvent(new CustomEvent('molis:shelf-refresh')); return true; })()`);
  await side.waitFor("!pressedRow.isConnected");
  await carry(box, edge);
  await waitFor("invoked.some(([name]) => name === 'files_drag_out')");
  await waitFor(clean);
  const [[, given]] = await out() as [[string, { paths: string[]; itemIds: string[] }]];
  assert.deepEqual([given.itemIds.toSorted(), given.paths.length, given.paths.every(path => !path.startsWith("/"))], [ids.toSorted(), 2, true], "named by what the page holds, never by where it lies on the disk");
  await carry(edge, box);
  await mouse("mouseReleased", box.x, box.y);
  assert.deepEqual([(await out()).length, await evaluate(strip)], [1, ["平面图.png"]]);
});
