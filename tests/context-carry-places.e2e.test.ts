import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { clean, sideBySide, taken } from "./fixtures/carry-browser.js";
import { enablePersonalPlugin } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore, openTodoStore } from "./fixtures/plugin-home-stores.js";

const cells = "[...document.querySelectorAll('.mw-carry-row [data-carry-place]')].map(cell => cell.innerText.replace(/\\s+/g, ' ').trim())";

test("words let go on the Shelf or on a plugin are there at once, and taken back with one press", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { title, homeDirectory, projectId, evaluate, waitFor, mouse, carry, take, place, box } = b;
  const shelf = () => evaluate<string[]>("molisWorkRequest('/api/platform/shelf/', { method: 'GET' }).then(shelf => shelf.materials.map(item => item.name))");
  const documents = () => { const store = openPagesStore(homeDirectory, projectId!); try { return store.list().length; } finally { store.close(); } };
  const said = (words: string) => waitFor(`[...document.querySelectorAll('.placement-toast')].some(card => card.innerText.includes(${JSON.stringify(words)}))`);
  const back = () => evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  const letGo = async (from: { x: number; y: number }, id: string) => {
    await carry(from, box);
    const to = await place(id);
    await carry(box, to);
    await waitFor(`document.querySelector('[data-carry-place="${id}"]').hasAttribute('data-dropping')`);
    await mouse("mouseReleased", to.x, to.y);
  };
  const kept = await shelf();

  await letGo(await take(title), "shelf");
  await said("已添加到置物架");
  await waitFor(clean);
  assert.equal((await shelf()).length, kept.length + 1);
  await back();
  for (let turn = 0; turn < 50 && (await shelf()).length > kept.length; turn++) await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(await shelf(), kept, "taken back");

  // A plugin's own entry (`intake`), found in the directory: this test names it only by what it says it does.
  const before = documents(), from = await take(title.slice(0, -1));
  await carry(from, box);
  await waitFor(`${cells}.includes('存为文档')`);
  const id = await evaluate<string>("[...document.querySelectorAll('.mw-carry-row [data-carry-place]')].find(cell => cell.innerText.includes('存为文档')).dataset.carryPlace"), to = await place(id);
  await carry(box, to);
  await mouse("mouseReleased", to.x, to.y);
  await said("已完成：存为文档");
  assert.equal(documents(), before + 1);
  await back();
  await said("已撤销");
  assert.equal(documents(), before);

  // The plugin's own tab is the same place.
  const again = await take(title.slice(0, -2)), ear = await evaluate<{ x: number; y: number }>("(() => { const r = [...document.querySelectorAll('.tab-item[data-tab-kind=\"plugin\"]')].find(tab => tab.innerText.includes('文档')).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  await carry(again, ear);
  await waitFor("document.querySelector('.mw-carry')?.textContent.includes('存为文档')");
  await mouse("mouseReleased", ear.x, ear.y);
  await said("已完成：存为文档");
  assert.equal(documents(), before + 1);
});

test("words dragged out of a page in the side panel go where they are let go, and in that panel stay where they were", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { evaluate, waitFor, mouse, pressWords, carry, chip, box } = b, said = "东门十七点半开放", owner = '[data-side-body^="plugin:system.shelf/"] iframe[data-side-frame]';
  const shelf = () => evaluate<string[]>("molisWorkRequest('/api/platform/shelf/', { method: 'GET' }).then(shelf => shelf.materials.map(item => item.name))");
  await evaluate(`molisWorkRequest('/api/platform/shelf/items', { body: { text: '${said}，志愿者先到露台集合。', title: '集合说明' } }).then(() => true)`);
  const kept = await shelf();
  await evaluate("document.querySelector('[data-side-tools] [data-side-plugin^=\"system.shelf\"]').click()");
  const side = await pluginFrameBrowser(t, b, undefined, owner);
  await side.waitFor("document.querySelector('[data-shelf-item]')?.getClientRects().length");
  await side.evaluate("[...document.querySelectorAll('[data-shelf-item]')].find(item => item.innerText.includes('集合说明')).click()");
  const words = `[...document.querySelectorAll('[data-shelf-preview] p')].find(line => line.textContent.includes('${said}'))`;
  await side.waitFor(`${words}?.getClientRects().length`);
  /** Selects them, waits until the side tool shows its bar beside them, and presses on them. */
  const take = async (part: string) => {
    const at = await side.evaluate<{ x: number; y: number }>(`(() => {
      const text = ${words}.firstChild; getSelection().removeAllRanges(); getSelection().setBaseAndExtent(text, 0, text, ${part.length});
      const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 };
    })()`);
    await waitFor(`document.querySelector('${owner}').contentDocument.querySelector('.mw-ctx:not([hidden]) button[data-key]')`);
    const [outer, inner] = await evaluate<{ left: number; top: number }[]>(`(() => { const owner = document.querySelector('${owner}'); return [owner, owner.contentDocument.querySelector('iframe[data-plugin-frame]')].map(frame => { const { left, top } = frame.getBoundingClientRect(); return { left, top }; }); })()`);
    const from = { x: outer!.left + inner!.left + at.x, y: outer!.top + inner!.top + at.y };
    await pressWords(from);
    return from;
  };
  // Without a pointer: M on the bar, which stands in the side tool's own document, lists the places in the workbench around it.
  await side.evaluate(`(() => { const text = ${words}.firstChild; getSelection().setBaseAndExtent(text, 0, text, 4); })()`);
  await waitFor(`document.querySelector('${owner}').contentDocument.querySelector('.mw-ctx:not([hidden]) button[data-key]')`);
  await evaluate(`(() => { const owner = document.querySelector('${owner}'); owner.focus(); owner.contentDocument.querySelector('.mw-ctx:not([hidden]) button[data-key]').focus(); })()`);
  await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "m", code: "KeyM", windowsVirtualKeyCode: 77 }, b.sessionId);
  await waitFor("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].some(item => item.textContent === '发送给助理')");
  await evaluate("document.querySelector('.mw-carry-ways').hidePopover()");
  await side.evaluate("getSelection().removeAllRanges()");

  const from = await take(said), near = { x: from.x + 40, y: from.y + 160 };
  await carry(from, near);
  await waitFor("document.querySelector('.mw-carry')");
  assert.equal(await evaluate("document.querySelectorAll('[data-dropping]').length"), 0);
  await mouse("mouseReleased", near.x, near.y);
  await waitFor(clean);
  assert.deepEqual([await shelf(), await evaluate("document.querySelectorAll('.placement-toast').length")], [kept, 0]);

  const part = said.slice(0, -1);
  await carry(await take(part), box);
  await chip(part);
  await waitFor("document.querySelector('[data-carry-place=\"box\"]')?.hasAttribute('data-dropping')");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.deepEqual(await shelf(), kept);
});

test("a whole document goes into a work item and out again, and the Shelf says it takes words only", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { id, projectId, evaluate, waitFor, mouse, carry, place, box } = b, api = `/projects/${projectId}/api/mainline`;
  const held = () => evaluate<number>(`molisWorkRequest('${api}/holds/list', { body: { subject: { kind: 'pages_document', id: '${id}' } } }).then(answer => answer.targets.length)`);
  await evaluate(`molisWorkRequest('${api}/items/create', { body: { name: '场地' } }).then(() => true)`);
  const from = await evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('.tab-item[data-item-id="${id}"] .tab-item-trigger').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
  await mouse("mousePressed", from.x, from.y);
  await carry(from, box);
  const refusing = await place("shelf");
  assert.deepEqual(await evaluate(cells), ["发送给助理", "置物架 仅支持文本", "添加到事项"]);
  await carry(box, refusing);
  await waitFor("document.querySelector('.mw-carry[data-refused]')?.textContent.includes('仅支持文本')");
  const to = await place("work-item");
  await carry(refusing, to);
  await waitFor("!document.querySelector('.mw-carry[data-refused]')");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor(`[...document.querySelectorAll('.placement-toast')].some(card => card.innerText.includes('已添加到这个事项')) && ${clean}`);
  assert.equal(await held(), 1);
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  for (let turn = 0; turn < 50 && await held(); turn++) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(await held(), 0, "taken back out");

  // More open items than one answer holds (50): each can still be chosen, down to the last.
  await evaluate(`(async () => { for (let n = 1; n <= 51; n++) await molisWorkRequest('${api}/items/create', { body: { name: '第' + n + '件' } }); return true; })()`);
  await mouse("mousePressed", from.x, from.y);
  await carry(from, to);
  await waitFor("document.querySelector('[data-carry-place=\"work-item\"]').hasAttribute('data-dropping')");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor("document.querySelectorAll('.mw-carry-ways button').length === 52");
  const last = await evaluate<{ inside: boolean; name: string }>(`(() => {
    const menu = document.querySelector('.mw-carry-ways'), button = [...menu.querySelectorAll('button')].at(-1);
    button.scrollIntoView({ block: 'nearest' });
    const { top, bottom } = button.getBoundingClientRect(), name = button.textContent;
    button.click();
    return { inside: top >= 0 && bottom <= innerHeight, name };
  })()`);
  assert.equal(last.inside, true, "a long list scrolls inside the window");
  for (let turn = 0; turn < 50 && !await held(); turn++) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(await held(), 1, last.name);

  // Open the same document from its menu. The choice made by dragging is already checked.
  await b.right.waitFor("document.querySelector('.placement-bar[data-kind]')?.checkVisibility() && !document.querySelector('.placement-read-error')");
  await b.right.click(".placement-bar");
  const add = '[data-placement-action="put-in-item"]';
  await waitFor(`document.querySelector('${add}:enabled')?.checkVisibility()`);
  await b.click(add);
  const boxes = "[data-hold-list] input[name=item]";
  await waitFor(`document.querySelectorAll('${boxes}').length === 52`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${boxes}:checked')].map(box => box.parentElement.textContent)`), [last.name]);
  await b.click(boxes + ":checked");
  await waitFor(`!document.querySelector('${boxes}:disabled')`);
  assert.equal(await held(), 0);
  await b.click("[data-hold-close]");
});

test("a goal let go in a document beside the work goes in as a link that leads back to it", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { id, pages, homeDirectory, projectId, evaluate, waitFor, mouse, carry } = b;
  const menu = async (tab: string, action: string) => {
    await evaluate(`(() => { const tab = document.querySelector('${tab}'), r = tab.getBoundingClientRect(); tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })); })()`);
    await waitFor(`document.querySelector('[data-tab-menu-action="${action}"]')`);
    await evaluate(`document.querySelector('[data-tab-menu-action="${action}"]').click()`);
  };
  const goalTab = ".tab-item[data-tab-kind=\"item\"]:not([data-item-id=\"" + id + "\"])", beside = `[data-side-panel] iframe[data-plugin-frame="${pages}"]`;
  const goal = await evaluate<{ id: string; title: string }>(`(() => { const tab = document.querySelector('${goalTab}'); return { id: tab.dataset.itemId, title: tab.querySelector('.tab-item-trigger').textContent.trim() }; })()`);
  // Without a pointer: the goal's own tab lists the open document.
  await menu(goalTab, "put");
  await waitFor("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].some(item => item.textContent === '入场指引 · 作为链接插入')");
  await evaluate("document.querySelector('.mw-carry-ways').hidePopover()");
  await menu(`.tab-item[data-item-id="${id}"]`, "to-side");
  const document_ = await pluginFrameBrowser(t, b, pages, undefined, beside);
  await document_.waitFor("document.querySelectorAll('.ProseMirror p').length === 2 && innerWidth > 200");
  const line = await document_.evaluate<{ x: number; y: number }>("(() => { const range = document.createRange(), words = document.querySelector('.ProseMirror p').firstChild; range.setStart(words, 2); range.setEnd(words, 3); const r = range.getBoundingClientRect(); return { x: r.left + 1, y: r.top + r.height / 2 }; })()");
  const frame = await evaluate<{ left: number; top: number }>(`(() => { const { left, top } = document.querySelector('${beside}').getBoundingClientRect(); return { left, top }; })()`);
  const from = await evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('${goalTab} .tab-item-trigger').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`), to = { x: frame.left + line.x, y: frame.top + line.y };
  // Its owner takes a while to say whether it takes one: it says so, with the hand free again, and nothing said of a point on the way is said now.
  await evaluate(`(() => { const { fetch } = window; window.held = []; window.fetch = function (...given) {
    const answer = fetch.apply(this, given);
    return String(given[0]?.url ?? given[0]).includes('/contextual/candidates') ? new Promise(resolve => window.held.push(() => resolve(answer))) : answer;
  }; window.answerNow = () => { window.fetch = fetch; for (const go of window.held.splice(0)) go(); }; })()`);
  await mouse("mousePressed", from.x, from.y);
  await carry(from, to);
  await mouse("mouseReleased", to.x, to.y);
  await b.chip("正在添加…");
  assert.equal(await evaluate("document.querySelector('html.is-carrying, .mw-carry-row, .mw-carry[data-refused]')"), null);
  await evaluate("window.answerNow()");
  await document_.waitFor("document.querySelector('.pages-landing-link')");
  await waitFor(clean);
  await document_.evaluate("document.querySelector('.pages-pop .mw-btn--ghost').click()");
  await document_.waitFor("!document.querySelector('.pages-landing-link')");

  await mouse("mousePressed", from.x, from.y);
  await carry(from, to);
  await b.chip("添加到此处");
  await mouse("mouseReleased", to.x, to.y);
  await document_.waitFor("document.querySelector('.pages-landing-link')");
  assert.equal(await document_.evaluate("document.querySelector('.pages-landing-link').textContent"), goal.title);
  await document_.evaluate("document.querySelector('.pages-pop .mw-btn--primary').click()");
  await document_.waitFor("document.querySelector('.ProseMirror p a')");
  const store = openPagesStore(homeDirectory, projectId!);
  try {
    assert.deepEqual((store.get(id).body as unknown as { content: { content: unknown }[] }).content[0]!.content, [{ type: "text", text: "东门" },
      { type: "text", marks: [{ type: "link", attrs: { href: `/projects/${projectId}/?openObject=goal&openItem=${encodeURIComponent(goal.id)}` } }], text: goal.title }, { type: "text", text: "开放。" }]);
  } finally { store.close(); }
});

test("a card in a plugin's page is the object it lists", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { id, pages, origin, projectId, evaluate, waitFor, navigate, command, sessionId, mouse, carry, box } = b, frame = `[data-tab-pane="right"] iframe[data-plugin-frame="${pages}"]`;
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${pages}` }, sessionId));
  const list = await pluginFrameBrowser(t, b, pages, undefined, frame), row = `document.querySelector('button[data-page-id="${id}"]')`;
  await list.waitFor(`${row}?.getClientRects().length`);
  const at = await list.evaluate<{ x: number; y: number }>(`(() => { const r = ${row}.querySelector('strong').getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; })()`);
  const edge = await evaluate<{ left: number; top: number }>(`(() => { const { left, top } = document.querySelector('${frame}').getBoundingClientRect(); return { left, top }; })()`), from = { x: edge.left + at.x, y: edge.top + at.y };
  await mouse("mousePressed", from.x, from.y);
  await carry(from, box);
  await b.chip("入场指引");
  await b.chip("加入「助理」的输入框（暂不发送）");
  await mouse("mouseReleased", box.x, box.y);
  await waitFor(`${taken} === 1 && ${clean}`);
  assert.equal(await list.evaluate(`Boolean(${row}?.getClientRects().length)`), true, "letting go is not a press on the card");
});

test("something of the person's own let go on publishing waits there, and is sent to no project until they say which", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { pages, homeDirectory, origin, web, evaluate, waitFor, navigate, command, sessionId, mouse, carry, place, box } = b;
  await enablePersonalPlugin(web, pages);
  const store = openPagesStore(homeDirectory, "personal");
  let mine: string;
  try { mine = store.create({ title: "我的草稿", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "先写给自己看。" }] }] } }).id; } finally { store.close(); }
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/personal/?openPlugin=${pages}&openItem=${mine}` }, sessionId));
  const tab = `document.querySelector('.tab-item[data-item-id="${mine}"] .tab-item-trigger')`;
  // The strip is drawn once more while the page opens: pressing on a tab before that is letting it go again.
  await (await pluginFrameBrowser(t, b, pages)).waitFor("document.querySelector('.ProseMirror')?.innerText.includes('先写给自己看')");
  const from = await evaluate<{ x: number; y: number }>(`(() => { const r = ${tab}.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
  await mouse("mousePressed", from.x, from.y);
  await carry(from, box);
  const to = await place("publish");
  await carry(box, to);
  await waitFor("document.querySelector('[data-carry-place=\"publish\"]').hasAttribute('data-dropping')");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor(`${clean} && document.querySelector('[data-bar-panel="publish"]').innerText.includes('我的草稿')`);
  assert.deepEqual(await evaluate("[document.querySelectorAll('[data-bar-panel=\"publish\"] input:checked').length, document.querySelector('[data-publish=\"send\"]').disabled]"), [0, true]);
});

test("what is let go on a requirement is shown first, then attached to look at: the requirement still waits for the person", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t);
  if (!b) return;
  const { id, goals, projectId, evaluate, waitFor, mouse, carry, command, sessionId } = b, api = `/projects/${projectId}/api/acceptance`;
  const goal = await evaluate<string>(`document.querySelector('.tab-item[data-tab-kind="item"]:not([data-item-id="${id}"])').dataset.itemId`), subject = JSON.stringify({ provider_id: goals, subject: { kind: "goal", id: goal } });
  await evaluate(`molisWorkRequest('${api}/requirements', { body: { subject: ${subject}, requirements: [{ id: 'r1', statement: '东门有指示牌', requires_person: true }] } }).then(() => true)`);
  const stands = () => evaluate<unknown[]>(`molisWorkRequest('${api}/read', { body: { subjects: [${subject}] } }).then(({ views: [{ requirements: [one], counts }] }) => [one.attached.map(item => item.title), one.person, one.decision, one.satisfied, counts.accepted])`);
  await evaluate(`document.dispatchEvent(new CustomEvent('molis:acceptance-review-requested', { detail: { subject: ${subject} } }))`);
  await waitFor("document.querySelector('[data-requirement=\"r1\"]')?.getClientRects().length");
  const middle = (selector: string) => evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 80), y: r.top + Math.min(r.height / 2, 24) }; })()`);
  const from = await middle(`.tab-item[data-item-id="${id}"] .tab-item-trigger`), to = await middle('[data-requirement="r1"]');
  await mouse("mousePressed", from.x, from.y);
  await carry(from, to);
  await b.chip("作为这条要求的依据附上");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor("document.querySelector('[data-requirement=\"r1\"]').innerText.includes('附上：入场指引')");
  assert.deepEqual(await stands(), [[], "pending", null, false, 0], "nothing is attached before the person says so");
  await evaluate("document.querySelector('[data-acceptance-attach]').click()");
  await waitFor("document.querySelector('[data-acceptance-evidence]')?.innerText.includes('入场指引') && !document.querySelector('[data-acceptance-attach]')");
  assert.deepEqual(await stands(), [["入场指引"], "pending", null, false, 0]);

  // A file from another app becomes a version of the project's own first; one named like a key is not taken into it (C-03).
  const folder = await mkdtemp(join(tmpdir(), "molis-evidence-")), photo = join(folder, "现场照片.txt"), secret = join(folder, ".env");
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(photo, "东门的牌子"); await writeFile(secret, "TOKEN=1");
  const drop = async (path: string, until: string) => {
    // A refusal said above the list moves it down.
    const at = await middle('[data-requirement="r1"]');
    for (const type of ["dragEnter", "dragOver", "dragOver", "drop"]) {
      await command("Input.dispatchDragEvent", { type, ...at, data: { items: [], files: [path], dragOperationsMask: 1 } }, sessionId);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await waitFor(until);
  };
  // What the person is writing in the column stays while evidence is let go on it, attached, or taken off again.
  const wrote = "document.querySelector('[data-acceptance-new]')?.value === '西门也要有'";
  await evaluate("document.querySelector('[data-acceptance-add]').click()");
  await waitFor("document.querySelector('[data-acceptance-new]')");
  await evaluate("document.querySelector('[data-acceptance-new]').value = '西门也要有'");
  await drop(photo, "document.querySelector('[data-requirement=\"r1\"]').innerText.includes('附上：现场照片.txt')");
  assert.equal(await evaluate(wrote), true);
  await evaluate("document.querySelector('[data-acceptance-attach-cancel]').click()");
  await waitFor(`!document.querySelector('[data-acceptance-attach]') && ${wrote}`);
  await drop(photo, "document.querySelector('[data-requirement=\"r1\"]').innerText.includes('附上：现场照片.txt')");
  await evaluate("document.querySelector('[data-acceptance-attach]').click()");
  await waitFor(`document.querySelectorAll('[data-acceptance-evidence]').length === 2 && ${wrote}`);
  await drop(secret, "document.querySelector('.work-reqs [role=alert]')?.innerText.includes('.env')");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-acceptance-attach]'))"), false);
  // One put there before is taken off while another waits to be attached: that one still waits.
  await drop(photo, "document.querySelector('[data-requirement=\"r1\"]').innerText.includes('附上：现场照片.txt')");
  await evaluate("document.querySelector('[data-acceptance-detach]').click()");
  await waitFor(`document.querySelectorAll('[data-acceptance-evidence]').length === 1 && document.querySelector('[data-acceptance-attach]:not([disabled])') && ${wrote}`);
  assert.deepEqual(await stands(), [["现场照片"], "pending", null, false, 0]);
});

test("files from another app go where the bar says, each for itself, and a page with no use for them asks where", { timeout: 180_000 }, async t => {
  const b = await sideBySide(t, ["todo"]);
  if (!b) return;
  const { pages, projectId, homeDirectory, right, frameAt, evaluate, waitFor, command, sessionId } = b;
  const from = await mkdtemp(join(tmpdir(), "molis-dropped-"));
  t.after(() => rm(from, { recursive: true, force: true }));
  const made = async (name: string, text: string) => { const path = join(from, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); return path; };
  const route = await made("路线.md", "# 路线\n\n东门 17:30"), empty = await made("空的.md", ""), zip = await made("压缩.zip", "PK");
  await made("资料/地图/东门.txt", "东门");
  await made("密钥/.env", "TOKEN=1");
  const shelf = () => evaluate<string[]>("molisWorkRequest('/api/platform/shelf/', { method: 'GET' }).then(shelf => shelf.materials.map(item => item.name))");
  const todos = () => { const store = openTodoStore(homeDirectory, undefined, projectId!); try { return store.list({ actor: "user", actorId: "test" }).map(item => item.title); } finally { store.close(); } };
  const documents = () => { const store = openPagesStore(homeDirectory, projectId!); try { return store.list().length; } finally { store.close(); } };
  const said = (...words: string[]) => waitFor(`[...document.querySelectorAll('.placement-toast')].some(card => ${JSON.stringify(words)}.every(word => card.innerText.includes(word)))`);
  const back = () => evaluate("[...document.querySelectorAll('.placement-toast button')].filter(button => button.textContent === '撤销').at(-1).click()");
  const settled = async (what: () => Promise<unknown> | unknown, wanted: unknown) => {
    for (let turn = 0; turn < 50 && JSON.stringify(await what()) !== JSON.stringify(wanted); turn++) await new Promise(resolve => setTimeout(resolve, 40));
    assert.deepEqual(await what(), wanted);
  };
  const drag = (type: string, paths: readonly string[], at: { x: number; y: number }) => command("Input.dispatchDragEvent", { type, x: at.x, y: at.y, data: { items: [], files: paths, dragOperationsMask: 1 } }, sessionId);
  const frame = await frameAt(pages), line = await right.evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('.ProseMirror p').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()");
  const page = { x: frame.left + line.x, y: frame.top + line.y };
  // A browser says again and again that files are over the page; the row stays for as long as it does.
  const hold = async (paths: readonly string[], at: { x: number; y: number }, until: string) => {
    for (let turn = 0; turn < 60; turn++) {
      await drag("dragOver", paths, at);
      const found = await evaluate<{ x: number; y: number } | null>(`(() => { const node = ${until}, r = node?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Not shown while files are over the window: ${until}; the row is ${await evaluate("document.querySelector('.mw-carry-row')?.outerHTML ?? null")}`);
  };
  const letGo = async (paths: readonly string[], name: string) => {
    const cell = `[...document.querySelectorAll('.mw-carry-row:not([hidden]) [data-carry-place]')].find(cell => cell.innerText.trim() === '${name}')`;
    await drag("dragEnter", paths, page);
    const to = await hold(paths, page, cell);
    await hold(paths, to, `[${cell}].find(cell => cell?.hasAttribute('data-dropping'))`);
    await drag("drop", paths, to);
    await waitFor(`!document.querySelector('.mw-carry-row') && ${clean}`);
  };
  const kept = await shelf(), had = documents();

  await letGo([route], "置物架");
  await said("已添加到置物架");
  assert.deepEqual(await shelf(), ["路线.md", ...kept]);
  await back();
  await settled(shelf, kept);

  // One is made, one stays on the Shelf because the plugin has no use for it, and one could not be read at all.
  await letGo([route, zip, empty], "文档");
  await said("已添加到「文档」");
  await said("已保留在置物架中", "压缩.zip");
  await said("未能添加到「文档」：空的.md", "文件为空");
  assert.deepEqual([documents(), await shelf()], [had + 1, ["压缩.zip", "路线.md", ...kept]]);
  await back();
  await settled(shelf, ["压缩.zip", ...kept]);
  assert.equal(documents(), had);

  // A folder comes whole; one that holds a credential is kept from plugins, by its name too (C-03).
  await letGo([join(from, "资料")], "待办");
  await said("已添加到「待办」");
  assert.deepEqual([todos(), await shelf()], [["资料"], ["资料", "压缩.zip", ...kept]]);
  await letGo([join(from, "密钥")], "待办");
  await said("已保留在置物架中", "密钥");
  assert.deepEqual([todos(), await shelf()], [["资料"], ["密钥", "资料", "压缩.zip", ...kept]]);

  // Between two of the places, or where there is nothing at all, it goes nowhere and stays the workbench's: left to the browser, the file would be opened instead of it.
  await evaluate("window.addEventListener('dragover', event => { setTimeout(() => { window.overRow = [event.defaultPrevented, Boolean(event.target.closest('.mw-carry-row')), Boolean(event.target.closest('[data-carry-place]'))]; }); }, true)");
  await drag("dragEnter", [zip], page);
  await hold([zip], page, "document.querySelector('.mw-carry-row:not([hidden]) [data-carry-place]')");
  const gap = await evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('.mw-carry-row').getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; })()");
  // The first step onto another part only enters it; the ones after that are over it.
  for (let turn = 0; turn < 50 && !await evaluate("Boolean(window.overRow?.[1])"); turn++) { await drag("dragOver", [zip], gap); await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.deepEqual(await evaluate("window.overRow"), [true, true, false]);
  const corner = await evaluate<{ x: number; y: number }>("({ x: innerWidth - 3, y: innerHeight - 3 })");
  for (let turn = 0; turn < 50 && await evaluate("window.overRow[1]"); turn++) { await drag("dragOver", [zip], corner); await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.deepEqual(await evaluate("window.overRow"), [true, false, false]);
  await drag("dragCancel", [zip], gap);
  await waitFor("!document.querySelector('.mw-carry-row')");

  await letGo([route], "发送给助理");
  await waitFor("document.querySelector('[data-assistant-composer]').innerText.includes('路线.md')");

  // Let go on the document, which has no use for it: the same places as a list, and the page keeps its words.
  await drag("dragEnter", [zip], page);
  await hold([zip], page, "document.querySelector('.mw-carry-row:not([hidden])')");
  await drag("drop", [zip], page);
  await waitFor("document.querySelectorAll('.mw-carry-ways [role=menuitem]').length === 4");
  await evaluate("[...document.querySelectorAll('.mw-carry-ways [role=menuitem]')].find(item => item.textContent === '待办').click()");
  await settled(() => todos().sort(), ["压缩.zip", "资料"].sort());
  assert.equal(await right.evaluate("document.querySelector('.ProseMirror').innerText.includes('压缩')"), false);
  await drag("dragEnter", [join(from, "资料")], page);
  await hold([join(from, "资料")], page, "document.querySelector('.mw-carry-row:not([hidden])')");
  await drag("drop", [join(from, "资料")], page);
  await said("此处不支持拖入文件夹");
});
