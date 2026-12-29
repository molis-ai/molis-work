import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { openGlobalSearch } from "./fixtures/workbench-bar.js";

/**
 * OCL-07, OCL-10 in the real palette (specs/observation-collection/spec.md; 91b.md #search-observation): one opening of the search is one
 * interaction; a candidate is recorded as presented once, when it is on the screen, so a page added by 「显示更多」 records only what is
 * new; what is chosen, even the last of a full page, is one of those candidates; closing without a choice is one dismissal.
 */
const chrome = sharedGoalChrome();
const PAGES = builtinPluginUuid("pages");

type Fact = { fact: string; stage?: string; work?: { work_ref: string }; subjects?: { kind: string; id: string; version?: string }[]; detail?: Record<string, unknown> };

test("OCL-07 OCL-10: the palette records each candidate once per opening, across a page added below, and the chosen one is among them", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!b) return;
  const api = `/projects/${b.projectId}/api/plugins/${PAGES}/pages`;
  for (let at = 1; at <= 26; at++) await b.web.post(api, { title: `Lantern route ${String(at).padStart(2, "0")}`, markdown: "Lantern route along the river." });
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__facts = []; (() => { const real = window.fetch; window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    if (/\\/api\\/observation\\/ui$/.test(url) && init && typeof init.body === "string") window.__facts.push(...JSON.parse(init.body).facts);
    return real.apply(this, arguments); }; })();` }, b.sessionId);
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.waitFor("document.querySelector('.mw-bar-circles')");
  const type = async (words: string) => {
    await b.evaluate(openGlobalSearch);
    await b.waitFor("document.querySelector('[data-global-search-dialog]').open");
    await b.evaluate(`(() => { const input = document.querySelector('[data-global-search]'); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  };
  const shown = "[...document.querySelectorAll('[data-global-search-hit].is-content')]";

  await type("Lantern route");
  await b.waitFor(`${shown}.length === 20 && document.querySelector('[data-global-search-more]')`, 30_000);
  await b.click("[data-global-search-more]");
  await b.waitFor(`${shown}.length === 26`, 30_000);
  // The last one of what is shown now.
  const last = await b.evaluate<string>(`${shown}.at(-1).dataset.globalSearchId`);
  await b.click(`[data-global-search-hit][data-global-search-id=${JSON.stringify(last)}]`);
  await b.waitFor("!document.querySelector('[data-global-search-dialog]').open");

  // A second opening, left without a choice.
  await type("Lantern route");
  await b.waitFor(`${shown}.length === 20`, 30_000);
  // The visible highlight follows the same keyboard choice when the results switch to taller rows.
  for (let step = 0; step < 3; step++) {
    for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 }, b.sessionId);
  }
  const choice = "document.querySelector('[data-global-search]').getAttribute('aria-activedescendant')";
  const selected = await b.evaluate<string>(choice);
  assert.ok(selected);
  for (const width of [1440, 390, 1440]) {
    await b.setViewport(width, 900);
    await b.waitFor(`(() => {
      const list = document.querySelector('[data-global-search-results]');
      const row = list.querySelector('[aria-selected=true]');
      if (!row || row.id !== ${JSON.stringify(selected)} || !list.hasAttribute('data-search-glide')) return false;
      const mark = getComputedStyle(list, '::before'), shift = new DOMMatrix(mark.transform);
      const hit = row.getBoundingClientRect(), box = list.getBoundingClientRect();
      return Math.abs(box.top + list.clientTop - list.scrollTop + shift.m42 - hit.top) < 1 &&
        Math.abs(parseFloat(mark.width) - hit.width) < 1 && Math.abs(parseFloat(mark.height) - hit.height) < 1;
    })()`);
    assert.equal(await b.evaluate(choice), selected);
  }
  await b.click("[data-global-search-close]");
  await b.waitFor("!document.querySelector('[data-global-search-dialog]').open");

  // The shell sends what it holds every two seconds.
  await b.waitFor("window.__facts.some(fact => fact.fact === 'ui.candidates' && fact.stage === 'dismissed')", 10_000);
  const all = await b.evaluate<Fact[]>("window.__facts.filter(fact => fact.fact === 'ui.candidates' && fact.detail?.list === 'search')");
  const refs = [...new Set(all.map(fact => fact.work!.work_ref))];
  assert.equal(refs.length, 2, "each opening is one interaction");
  const first = all.filter(fact => fact.work!.work_ref === refs[0]);
  const presented = first.filter(fact => fact.stage === "presented");
  const ids = presented.flatMap(fact => fact.subjects!.map(subject => subject.kind + ":" + subject.id));
  const pages = ids.filter(id => id.startsWith("pages_document:"));
  assert.equal(new Set(ids).size, ids.length, "no candidate is counted twice in one opening");
  assert.equal(pages.length, 26, "the 20 first shown and the 6 the next page added");
  assert.deepEqual(presented.map(fact => fact.detail!.more), [false, true]);
  assert.equal(presented[1]!.subjects!.filter(subject => subject.kind === "pages_document").length, 6, "the page added records only what is new");
  const chosen = first.filter(fact => fact.stage === "chosen");
  assert.equal(chosen.length, 1);
  assert.ok(ids.includes(chosen[0]!.subjects![0]!.kind + ":" + chosen[0]!.subjects![0]!.id), "what was chosen is one of the candidates");
  assert.equal(chosen[0]!.subjects![0]!.id, last);
  const second = all.filter(fact => fact.work!.work_ref === refs[1]);
  assert.deepEqual(second.map(fact => fact.stage), ["presented", "dismissed"]);
  assert.ok(!all.some(fact => /adopt|read/u.test(fact.stage ?? "")), "choosing is not adopting or reading");
});
