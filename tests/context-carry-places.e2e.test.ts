import assert from "node:assert/strict";
import test from "node:test";
import { clean, sideBySide } from "./fixtures/carry-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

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
  await said("放上 Shelf 了");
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
  await said("已存为文档");
  assert.equal(documents(), before + 1);
  await back();
  await said("已撤销");
  assert.equal(documents(), before);

  // The plugin's own tab is the same place.
  const again = await take(title.slice(0, -2)), ear = await evaluate<{ x: number; y: number }>("(() => { const r = [...document.querySelectorAll('.tab-item[data-tab-kind=\"plugin\"]')].find(tab => tab.innerText.includes('Pages')).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  await carry(again, ear);
  await waitFor("document.querySelector('.mw-carry')?.textContent.includes('存为文档')");
  await mouse("mouseReleased", ear.x, ear.y);
  await said("已存为文档");
  assert.equal(documents(), before + 1);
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
  assert.deepEqual(await evaluate(cells), ["说给助理", "Shelf 只收文字", "放进事项"]);
  await carry(box, refusing);
  await waitFor("document.querySelector('.mw-carry[data-refused]')?.textContent.includes('只收文字')");
  const to = await place("work-item");
  await carry(refusing, to);
  await waitFor("!document.querySelector('.mw-carry[data-refused]')");
  await mouse("mouseReleased", to.x, to.y);
  await waitFor(`[...document.querySelectorAll('.placement-toast')].some(card => card.innerText.includes('已放进这件事项')) && ${clean}`);
  assert.equal(await held(), 1);
  await evaluate("[...document.querySelectorAll('.placement-toast button')].find(button => button.textContent === '撤销').click()");
  for (let turn = 0; turn < 50 && await held(); turn++) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(await held(), 0, "taken back out");
});
