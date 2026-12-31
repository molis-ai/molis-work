import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { COGNIA_PLUGIN_ID, type Draft, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { captureIndex } from "./fixtures/reading-index.js";

const chrome = sharedGoalChrome();
const row = (item: Material) => `[data-cognia-id="${item.id}"]`;
const entry = (item: Material) => `[data-directory-list] [data-directory-plugin="${COGNIA_PLUGIN_ID}"][data-directory-row="${item.id}"]`;
const current = `JSON.parse(document.querySelector('[data-assistant-context]')?.dataset.assistantContext || '{}').object`;
const visible = (selector: string) => `document.querySelector('${selector}')?.checkVisibility()`;
const back = "[data-cognia-action=back]";
const edit = "[data-cognia-action=edit-material]";
const body = "[data-cognia-editor] textarea[name=body]";
const reading = "document.querySelector('[data-cognia-reading]').innerText";
const shown = (item: Material) => `${visible(back)} && ${current}?.id === "${item.id}" && ${current}?.version?.startsWith("${item.revision}:")`;

async function libraryPage(t: TestContext, completion: Parameters<typeof openGoalBrowser>[3] = null) {
  requiredHeadlessTestBrowser();
  const browser = await openGoalBrowser(t, "user", undefined, completion, undefined, undefined, { chrome, projectPlugins: ["cognia"] });
  assert.ok(browser);
  const project = `/projects/${browser.projectId}/`;
  const library = project + `api/plugins/${COGNIA_PLUGIN_ID}/library`;
  const create = async (title: string) => (await browser.web.post<{ material: Material }>(library + "/materials", { title, body: "Notes about " + title })).material;
  const enter = async () => {
    await browser.setViewport(1440, 900);
    await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + project + "?openPlugin=" + COGNIA_PLUGIN_ID }, browser.sessionId));
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    return pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  };
  return { browser, library, create, enter };
}

test("Cognia keeps the untouched field's line breaks when editing a title or body", { timeout: 90_000 }, async t => {
  const { browser, library, enter } = await libraryPage(t);
  const title = "[data-cognia-editor] textarea[name=title]", save = "[data-cognia-save]";
  const original = { title: "冬季\r\n来源", body: "\r\n  首行\t末尾\r\n下一行\r\n" };
  const create = async () => (await browser.web.post<{ material: Material }>(library + "/materials", original)).material;
  const first = await create(), second = await create();
  const frame = await enter();
  for (const [material, selector, text] of [[first, title, "新标题"], [second, body, "新正文"]] as const) {
    await frame.waitFor(visible(row(material)));
    await frame.click(row(material));
    await frame.waitFor(shown(material));
    await frame.click(edit);
    await frame.waitFor(visible(body));
    assert.deepEqual(await frame.evaluate(`[document.querySelector('${title}').value, document.querySelector('${body}').value, document.querySelector('${save}').disabled]`),
      [original.title.replaceAll("\r\n", "\n"), original.body.replaceAll("\r\n", "\n"), true]);
    await frame.evaluate(`document.querySelector('${selector}').select()`);
    await frame.frameCommand("Input.insertText", { text });
    await frame.click(save);
    await frame.waitFor(shown({ ...material, revision: 2 }));
    const { material: saved } = await browser.web.get<{ material: Material }>(library + "/materials/" + material.id);
    assert.equal(saved.title, selector === title ? text : original.title);
    assert.equal(saved.body, selector === body ? text : original.body);
    if (selector === title) assert.equal(saved.hash, material.hash);
    await frame.click(back);
  }
});

test("Cognia keeps the material and its toolbar on the window axis when reading, editing and returning", { timeout: 120_000 }, async t => {
  const { browser, create, enter } = await libraryPage(t);
  const material = await create("Field notes");
  const frame = await enter();
  await browser.setViewport(1800, 990);
  await frame.waitFor(visible(row(material)));
  const directory = "[data-directory-toggle]", side = "[data-side-tools] [data-side-tool=files]";
  const position = async (target: string, width = 1800) => {
    await browser.evaluate(`new Promise(done => requestAnimationFrame(() => Promise.allSettled(document.getAnimations()
      .filter(a => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished)).then(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))))`);
    const origin = await browser.evaluate<number>(`document.querySelector('iframe[data-plugin-frame="${COGNIA_PLUGIN_ID}"]').getBoundingClientRect().left`);
    for (const selector of [target, ".cognia-pane .plugin-stage-detail-bar"]) {
      const box = await frame.evaluate<{ center: number; width: number; overflow: number }>(`(() => {
        const node = document.querySelector('${selector}'), rect = node.getBoundingClientRect();
        const pane = node.closest('.cognia-reading') ?? node;
        return { center: rect.left + rect.width / 2, width: rect.width, overflow: pane.scrollWidth - pane.clientWidth };
      })()`);
      const label = `${selector} at ${width}, frame left ${origin}: ${JSON.stringify(box)}`;
      assert.ok(Math.abs(origin + box.center - width / 2) <= 1, label);
      if (width === 1800) assert.equal(box.width, 700, label);
      assert.ok(box.width > 0 && box.overflow <= 1, label);
    }
  };
  await frame.click(row(material));
  await frame.waitFor(shown(material));
  const article = "[data-cognia-reading] .cognia-page", editor = "[data-cognia-editor] .cognia-page";
  await position(article);
  await browser.click(directory);
  await position(article);
  await frame.click(edit);
  await frame.waitFor(visible(body));
  await position(editor);
  await browser.click(side);
  await position(editor);
  await browser.click(directory);
  await position(editor);
  await frame.click(back);
  await frame.waitFor(shown(material));
  await position(article);
  await browser.click(side);
  await browser.setViewport(390, 844);
  await frame.waitFor("innerWidth <= 390");
  await position(article, 390);
  await frame.click(back);
  await frame.waitFor(visible(row(material)));
});

test("Cognia opens a directory material beyond the loaded page or outside the filter and returns to the same list", { timeout: 120_000 }, async t => {
  const { browser, create, enter } = await libraryPage(t);
  // The library shows its 50 newest materials first. The workbench directory can already see the next one.
  const archive: Material[] = [];
  for (let n = 0; n < 48; n++) archive.push(await create("River log " + n));
  const outside = await create("Forest"), slow = await create("Hillside"), inside = await create("Meadow");
  const frame = await enter();
  const more = "[data-cognia-action=more]";
  const selected = `[data-cognia-select="${inside.id}"]`;
  const read = async (item: Material) => {
    await browser.click(entry(item));
    await frame.waitFor(`${shown(item)} && ${visible("[data-cognia-heading]")}`);
    assert.equal(await frame.evaluate("document.querySelector('[data-cognia-heading]').textContent"), item.title);
    assert.ok((await frame.evaluate<string>(reading)).includes(item.body));
    assert.deepEqual(await frame.evaluate(current), { kind: "cognia_material", id: item.id, version: `${item.revision}:${item.hash}`, title: item.title });
  };
  const close = async () => {
    await frame.click(back);
    await frame.waitFor(`!${visible(back)} && !${current} && ${visible(row(inside))}`);
  };
  await frame.waitFor(`${visible(more)} && ${visible(row(outside))}`);
  const loaded = await frame.evaluate<string[]>("Array.from(document.querySelectorAll('[data-cognia-id]'), row => row.dataset.cogniaId)");
  const older = archive.find(item => !loaded.includes(item.id));
  assert.ok(older);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(visible(entry(older)));
  await read(older);
  await close();
  assert.equal(await frame.evaluate(visible(more)), true);
  assert.equal(await frame.evaluate(`document.querySelector('${row(older)}')`), null, "opening a material does not append its page");
  await frame.click(more);
  await frame.waitFor(visible(row(older)));

  await frame.click("[data-cognia-search]");
  await frame.frameCommand("Input.insertText", { text: inside.title });
  await frame.waitFor(`document.querySelectorAll('[data-cognia-id]').length === 1 && ${visible(row(inside))}`);
  await frame.click(selected);
  await read(outside);
  await close();
  const list = `[document.querySelector('[data-cognia-search]').value, document.querySelector('${selected}').checked,
    ...Array.from(document.querySelectorAll('[data-cognia-id]'), row => row.dataset.cogniaId)]`;
  assert.deepEqual(await frame.evaluate(list), [inside.title, true, inside.id]);
  const bar = "document.querySelector('[data-selection-bar]').checkVisibility()";
  assert.equal(await frame.evaluate(bar), true);
  // Escape in the bar, and its own button, let the choice go and give the focus back to the row.
  for (const leave of ["dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))", "click()"]) {
    await frame.evaluate(`{ const clear = document.querySelector('[data-selection-bar] [data-selection-clear]'); clear.focus(); clear.${leave}; }`);
    assert.deepEqual(await frame.evaluate(`[${bar}, document.querySelector('${selected}').checked, document.activeElement.closest('[data-cognia-id]')?.dataset.cogniaId]`), [false, false, inside.id]);
    await frame.click(selected);
    await frame.waitFor(bar);
  }

  // Deliver the real response after the next choice, even if the client has cancelled the request.
  const deliverAfter = async (item: Material, choose: () => Promise<void>) => {
    await frame.evaluate(`{
      const request = window.molisWorkRequest;
      window.delivered = false;
      window.releaseMaterial = undefined;
      window.molisWorkRequest = Object.assign(async (url, init) => {
        const result = await request(url, init);
        if (String(url).endsWith('/materials/${item.id}')) {
          window.molisWorkRequest = request;
          await new Promise(resolve => window.releaseMaterial = resolve);
          window.delivered = true;
        }
        return result;
      }, request);
    }`);
    await browser.click(entry(item));
    await frame.waitFor("typeof window.releaseMaterial === 'function'");
    try { await choose(); }
    finally { await frame.evaluate("window.releaseMaterial()"); }
    await frame.waitFor("window.delivered");
  };
  await deliverAfter(slow, () => read(inside));
  assert.equal(await frame.evaluate(current + "?.id"), inside.id);
  await deliverAfter(outside, close);
  assert.equal(await frame.evaluate(`!${current} && !${visible(back)}`), true);
  assert.deepEqual(await frame.evaluate(list), [inside.title, true, inside.id]);

  // A filter that hides a chosen row lets it go at once, before its answer comes, and it stays gone after.
  await frame.evaluate(`{ const domain = document.querySelector('[data-cognia-domain]'); domain.value = 'unclassified'; domain.dispatchEvent(new Event('change', { bubbles: true })); }`);
  assert.equal(await frame.evaluate(bar), false);
  await frame.waitFor(visible(row(inside)));
  assert.deepEqual(await frame.evaluate(list), [inside.title, false, inside.id]);
  assert.equal(await frame.evaluate(bar), false);
});

test("Cognia reads a material with the platform's Markdown and opens the one its link names", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t);
  const map = await create("Map");
  const { material: guide } = await browser.web.post<{ material: Material }>(library + "/materials", { title: "Guide", body: [
    "# Route", "", "- North", "  - Ford", "", "| Stop | Hours |", "| --- | --- |", "| Mill | 2 |", "",
    "Ask <your name> about [[Map|the map]] and [[Nowhere]].",
  ].join("\n") });
  const frame = await enter();
  await frame.waitFor(visible(row(guide)));
  await frame.click(row(guide));
  await frame.waitFor(shown(guide));
  const text = (selector: string) => frame.evaluate(`document.querySelector('.cognia-body ${selector}')?.textContent.trim()`);
  assert.equal(await text("h3"), "Route");
  assert.equal(await text("li li"), "Ford");
  assert.equal(await text("tbody td"), "Mill");
  assert.equal(await text(".cognia-lost"), "Nowhere");
  assert.ok((await frame.evaluate<string>(reading)).includes("Ask <your name> about the map and Nowhere."));
  const link = `.cognia-body [data-cognia-action=link][data-id="${map.id}"]`;
  assert.equal(await frame.evaluate(`document.querySelector('${link}').textContent`), "the map");
  await frame.click(link);
  await frame.waitFor(shown(map));
});

test("PTOC-05 Cognia indexes the rendered article and its links, without carrying chapters into raw text or editing", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t);
  await create("场地平面图");
  const maps = Array.from({ length: 30 }, (_, i) => `摊位布置图 ${i + 1}`);
  for (const map of maps) await create(map);
  const title = "冬日市集筹备手记";
  const notes = "早上先让餐车从北门进场，靠近河边的小路留给行人。下午风大，试吃桌移到长廊下。";
  const { material: guide } = await browser.web.post<{ material: Material }>(library + "/materials", { title, body: [
    "# " + title, "## 摊位和动线", "在 [[场地平面图]] 里标出餐车的进出口。", notes,
    "### 北门入口", ...Array(8).fill(notes), "## 雨天安排", ...Array(18).fill(notes), "## 闭市清点", notes, maps.map(map => `[[${map}]]`).join("、"),
  ].join("\n\n") });
  await browser.web.post(library + "/materials", { title: "志愿者交接", body: "明天先核对 [[" + title + "]]。" });
  const frame = await enter();
  await frame.waitFor(visible(row(guide)));
  await frame.click(row(guide));
  await frame.waitFor(shown(guide));
  const toggle = ".mw-reading-index__toggle", list = ".mw-reading-index__list";
  const reader = "document.querySelector('[data-cognia-reading]')";
  const current = `document.querySelector('${list} [aria-current]')?.textContent`;
  await frame.waitFor(`${current} === '摊位和动线'`);
  await frame.click(toggle);
  const links = await frame.evaluate<string[]>("[...document.querySelectorAll('.cognia-aside h2')].map(node => node.textContent)");
  assert.equal(links.length, 2);
  assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll('${list} button')].map(node => node.textContent)`),
    ["摊位和动线", "北门入口", "雨天安排", "闭市清点", ...links]);
  await captureIndex(browser, "cognia");
  await frame.click(list + " button:nth-child(3)");
  await frame.waitFor(`${current} === '雨天安排' && ${reader}.scrollTop > 0 && document.activeElement.textContent === '雨天安排'`);
  await frame.evaluate(`${reader}.scrollBy(0, 50)`);
  await frame.waitFor("getComputedStyle(document.querySelector('.cognia-aside')).position === 'sticky'");
  const lastLink = "document.querySelector('.cognia-aside section:last-child h2')";
  const articleTop = await frame.evaluate(`${reader}.scrollTop`);
  assert.ok(await frame.evaluate(`${lastLink}.getBoundingClientRect().top > ${reader}.getBoundingClientRect().bottom`));
  await frame.click(toggle);
  await frame.click(list + " button:last-child");
  await frame.waitFor(`document.activeElement === ${lastLink} && ${current} === ${JSON.stringify(links[1])} && (() => {
    const title = ${lastLink}.getBoundingClientRect(), side = document.querySelector('.cognia-aside').getBoundingClientRect();
    return title.top >= side.top && title.bottom <= Math.min(side.bottom, ${reader}.getBoundingClientRect().bottom);
  })()`);
  assert.equal(await frame.evaluate(`${reader}.scrollTop`), articleTop, "reading the links leaves the article in place");
  await frame.evaluate(`${reader}.scrollBy(0, 20)`);
  await frame.waitFor(`${current} === '雨天安排'`);
  await browser.setViewport(390, 844);
  await frame.waitFor(`${visible(".mw-reading-index__chapter")} && ${current} === '雨天安排'`);
  await frame.click(toggle);
  await frame.click(list + " button:last-child");
  await frame.waitFor(`document.activeElement.textContent === ${JSON.stringify(links[1])} && document.activeElement.getBoundingClientRect().bottom <= ${reader}.getBoundingClientRect().bottom`);
  assert.ok(await frame.evaluate(`${reader}.scrollWidth <= ${reader}.clientWidth`));
  await captureIndex(browser, "cognia-narrow");
  await browser.setViewport(1440, 900);
  const raw = async () => {
    await frame.click("[data-cognia-more] summary");
    await frame.click("[data-cognia-action=raw]");
  };
  await raw();
  await frame.waitFor(`!${visible(toggle)} && ${reading}.includes('## 雨天安排')`);
  await raw();
  await frame.waitFor(visible(toggle));
  await frame.click(edit);
  await frame.waitFor(visible(body));
  assert.equal(await frame.evaluate(visible(toggle)), false);
});

test("Cognia opens the editable current version from the directory while reading a fixed citation of the same material", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t, async (_data, options) => {
    if (options?.structured?.name === "knowledge_card") return organizedCard;
    assert.equal(options?.structured?.name, "cognia_answer");
    return JSON.stringify({ title: "River report", body: "## Survey details\n\nSurvey snapshot [S1]", cited: ["S1"] });
  });
  const original = await create("Survey");
  const { draft } = await browser.web.post<{ draft: Draft }>(library + "/ai", { mode: "synthesize", material_ids: [original.id] });
  const { material: report } = await browser.web.post<{ material: Material }>(`${library}/drafts/${draft.id}/save`, {});
  const { material: latest } = await browser.web.post<{ material: Material }>(`${library}/materials/${original.id}/update`,
    { title: original.title, body: "New river measurements", domain_id: null });
  assert.equal(latest.id, original.id);
  assert.equal(latest.revision, original.revision + 1);
  const { domain } = await browser.web.post<{ domain: { id: string } }>(library + "/domains", { name: "River studies" });

  const frame = await enter();
  await frame.waitFor(visible(row(report)));
  await frame.click(row(report));
  await frame.waitFor(visible(edit));
  await frame.click(edit);
  await frame.waitFor(visible(body));
  const extra = "Early field notes", picker = "[data-cognia-editor] select[name=domain_id]";
  await frame.evaluate(`(() => {
    const domain = document.querySelector('${picker}');
    domain.value = ${JSON.stringify(domain.id)};
    domain.dispatchEvent(new Event("change", { bubbles: true }));
    const field = document.querySelector('${body}');
    field.value += "\\n\\n${extra}";
    field.setSelectionRange(3, 8);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await frame.click('[data-mode="preview"]');
  assert.ok((await frame.evaluate<string>("document.querySelector('[data-cognia-editor] .cognia-body').innerText")).includes(extra));
  await frame.click('[data-mode="saved"]');
  assert.equal((await frame.evaluate<string>("document.querySelector('[data-cognia-editor] .cognia-body').innerText")).includes(extra), false);
  await frame.click('[data-mode="write"]');
  const cursor = `(() => { const f = document.querySelector('${body}'); return [f.selectionStart, f.selectionEnd, f.value.endsWith('${extra}')]; })()`;
  assert.deepEqual(await frame.evaluate(cursor), [3, 8, true]);
  await frame.click(".cognia-sources");
  const open = "#cognia-proof [data-cognia-action=reference]";
  await frame.waitFor(visible(open));
  await frame.click(open);
  await frame.waitFor(shown(original));
  await frame.click(back);
  await frame.waitFor(`${visible(body)} && ${visible(open)}`);
  await frame.click("#cognia-proof header button");
  assert.deepEqual(await frame.evaluate(cursor), [3, 8, true], "opening a fixed version keeps the draft and its selection");
  assert.equal(await frame.evaluate(`document.querySelector('${picker}').value`), domain.id);
  await frame.click(back);
  await frame.waitFor(shown(report));
  assert.equal((await frame.evaluate<string>(reading)).includes(extra), false);
  const citation = `[data-cognia-reading] aside [data-cognia-action=reference][data-id="${original.id}"][data-revision="${original.revision}"]`;
  await frame.waitFor(visible(citation));
  await frame.waitFor(visible(".mw-reading-index__toggle"));
  await frame.click(".mw-reading-index__toggle");
  await frame.click(".mw-reading-index__list button:last-child");
  await frame.waitFor("document.activeElement.matches('.cognia-aside h2')");
  await frame.click(citation);
  await frame.waitFor(shown(original));
  assert.equal(await frame.evaluate(visible(".mw-reading-index__toggle")), false);
  assert.equal(await frame.evaluate("document.hasFocus() && document.activeElement.matches('[data-cognia-heading]')"), true);
  assert.ok((await frame.evaluate<string>(reading)).includes(original.body));
  assert.equal(await frame.evaluate(visible(edit)), false);

  await browser.setViewport(390, 844);
  const directory = "document.querySelector('[data-workspace]').dataset.directory";
  await browser.waitFor(`${directory} === 'closed'`);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(visible(entry(latest)));
  await browser.click(entry(latest));
  await frame.waitFor(shown(latest));
  await browser.waitFor(`${directory} === 'closed'`);
  assert.equal(await browser.evaluate("document.activeElement.matches('[data-directory-toggle]')"), true);
  assert.ok((await frame.evaluate<string>(reading)).includes(latest.body));
  assert.equal(await frame.evaluate(visible(edit)), true);
  await frame.click(edit);
  await frame.waitFor(visible(body));
  assert.equal(await frame.evaluate(`document.querySelector('${body}').value`), latest.body);
});

test("Cognia keeps the reader opened from its list when the settings cover closes, until Back is pressed", { timeout: 90_000 }, async t => {
  const { browser, create, enter } = await libraryPage(t);
  const material = await create("Forest");
  const frame = await enter();
  await frame.waitFor(visible(row(material)));
  await frame.click(row(material));
  await frame.waitFor(shown(material));
  await browser.click('#mw-account-menu [data-directory-open="settings"]');
  await frame.waitFor("document.body.hidden");
  await frame.evaluate(`document.addEventListener("molis-work:select-item", event => {
    if (event.detail?.intent === "restore" && event.detail.itemId === null) window.paneRestored = true;
  }, true)`);
  await browser.click("[data-cover-close]");
  await frame.waitFor("!document.body.hidden && window.paneRestored");
  assert.equal(await frame.evaluate(shown(material)), true);
  assert.ok((await frame.evaluate<string>(reading)).includes(material.body));
  await frame.click(back);
  await frame.waitFor(`!${current} && !${visible(back)} && ${visible(row(material))}`);
});

test("D6 Cognia offers undo only for competing edits and undoes title and text together", { timeout: 90_000 }, async t => {
  const { browser, library, enter } = await libraryPage(t);
  const { material } = await browser.web.post<{ material: Material }>(library + "/materials", { title: "Trip", body: "\r\nTrain\r\nFriday" });
  const url = library + "/materials/" + material.id, frame = await enter();
  await frame.waitFor(visible(row(material)));
  await frame.click(row(material));
  const save = async (title: string, peer: { title: string; body: string }, revision: number, text?: string) => {
    await frame.waitFor(visible(edit));
    await frame.click(edit);
    await frame.waitFor(visible(body));
    await frame.evaluate(`(() => {
      for (const [name, value] of Object.entries(${JSON.stringify({ title, body: text })})) {
        const field = document.querySelector('[data-cognia-editor] textarea[name=' + name + ']');
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await browser.web.post(url + "/update", peer);
    await frame.click("[data-cognia-save]");
    await frame.waitFor(shown({ ...material, revision }));
    await frame.waitFor("document.querySelector('[data-cognia=workbench]').getAttribute('aria-busy') === 'false'");
  };
  const peerBody = "\r\nTrain\r\nSaturday";
  await save("Outing", { title: "Trip", body: peerBody }, 3);
  assert.equal((await browser.web.get<{ material: Material }>(url)).material.body, peerBody);
  assert.equal(await browser.evaluate("!!document.querySelector('[data-toast-action]')"), false);
  const mine = "\nBus\nSaturday";
  await save("Ride", { title: "Hike", body: "\nTrain\nSunday" }, 5, mine);
  const { material: merged } = await browser.web.get<{ material: Material }>(url);
  assert.deepEqual([merged.title, merged.body], ["Ride", "\nBus\nSunday"]);
  await browser.waitFor(visible("[data-toast-action]"));
  await browser.click("[data-toast-action]");
  await frame.waitFor(shown({ ...material, revision: 6 }));
  const { material: after } = await browser.web.get<{ material: Material }>(url);
  assert.deepEqual([after.title, after.body], ["Hike", mine]);
});

test("Cognia finishes a real save without overriding a newer directory choice or Back while the list refreshes", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t);
  const first = await create("Meadow"), other = await create("Forest");
  const frame = await enter();
  await frame.waitFor(visible(row(first)));
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(visible(entry(first)));
  await browser.click(entry(first));
  const saveWhile = async (item: Material, text: string, choose: () => Promise<void>) => {
    await frame.waitFor(shown(item));
    await frame.click(edit);
    await frame.waitFor(visible(body));
    await frame.click(body);
    await frame.evaluate(`document.querySelector('${body}').select()`);
    await frame.frameCommand("Input.insertText", { text });
    // Hold only the response to the first library GET after the editor closes. The write reaches the real store.
    await frame.evaluate(`{
      const request = window.molisWorkRequest;
      window.releaseList = undefined;
      window.molisWorkRequest = Object.assign(async (url, init) => {
        if (!String(url).includes('/library?') || !document.querySelector('[data-cognia-editor]').hidden) return request(url, init);
        window.molisWorkRequest = request;
        const result = await request(url, init);
        await new Promise(resolve => window.releaseList = resolve);
        return result;
      }, request);
    }`);
    await frame.click("[data-cognia-save]");
    await frame.waitFor("typeof window.releaseList === 'function'");
    try {
      const { material } = await browser.web.get<{ material: Material }>(`${library}/materials/${item.id}`);
      assert.equal(material.revision, item.revision + 1);
      assert.equal(material.body, text);
      await choose();
    } finally { await frame.evaluate("window.releaseList()"); }
    await frame.waitFor("document.querySelector('[data-cognia=workbench]').getAttribute('aria-busy') === 'false'");
  };
  await saveWhile(first, "Meadow survey", async () => {
    await browser.click(entry(other));
    await frame.waitFor(shown(other));
  });
  assert.equal(await frame.evaluate(shown(other)), true);
  assert.ok((await frame.evaluate<string>(reading)).includes(other.body));
  await saveWhile(other, "Forest survey", async () => {
    await frame.click(back);
    await frame.waitFor(`!${current} && !${visible(back)}`);
  });
  assert.equal(await frame.evaluate(`!${current} && !${visible(back)} && ${visible(row(other))}`), true);
  const { material: meadow } = await browser.web.get<{ material: Material }>(`${library}/materials/${first.id}`);
  await browser.click(entry(meadow));
  const latest = "Meadow survey, revised";
  await saveWhile(meadow, latest, async () => {
    await frame.click(edit);
    await frame.waitFor(visible(body));
    assert.equal(await frame.evaluate(`document.querySelector('${body}').value`), latest);
  });
  await frame.click(back);
  await frame.waitFor(`!${visible(body)} && ${shown({ ...meadow, revision: meadow.revision + 1 })}`);
  assert.ok((await frame.evaluate<string>(reading)).includes(latest));
});

test("words not saved yet survive leaving by the directory and a reload, and go only when the person says so", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t);
  const first = await create("Meadow"), other = await create("Forest");
  let frame = await enter();
  await frame.waitFor(visible(row(first)));
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(visible(entry(first)));
  await frame.click(row(first));
  await frame.waitFor(shown(first));
  const value = `document.querySelector('${body}')?.value`;
  const write = async (text: string) => {
    await frame.click(edit);
    await frame.waitFor(visible(body));
    await frame.evaluate(`document.querySelector('${body}').select()`);
    await frame.frameCommand("Input.insertText", { text });
  };
  await write("Half a thought");
  assert.equal(await frame.evaluate("JSON.parse(document.querySelector('[data-assistant-context]').dataset.assistantContext).unsaved"), true, "the Assistant is told the page holds more than the library");
  await browser.click(entry(other));
  await frame.waitFor(shown(other));
  await browser.click(entry(first));
  await frame.waitFor(shown(first));
  assert.ok((await frame.evaluate<string>(reading)).includes(first.body), "the library still has the saved version");
  await frame.click(edit);
  await frame.waitFor(`${value} === "Half a thought" && ${visible("[data-cognia-kept]")}`);
  // Nothing would be lost, so the browser has nothing to ask about.
  await browser.waitFor("[...document.querySelectorAll('[data-assistant-context]')].some(node => JSON.parse(node.dataset.assistantContext).draft_kept === true)");
  assert.equal(await browser.evaluate("window.dispatchEvent(new Event('beforeunload', { cancelable: true }))"), true);

  frame = await enter();
  await frame.waitFor(`${visible(row(first))} || ${visible(edit)}`);
  if (!await frame.evaluate(visible(edit))) await frame.click(row(first));
  await frame.waitFor(shown(first));
  await frame.click(edit);
  await frame.waitFor(`${value} === "Half a thought"`);
  const answer = async (label: string) => {
    await frame.click("[data-cognia-bar=editor] summary");
    await frame.click("[data-cognia-action=discard]");
    const button = `[...document.querySelectorAll('dialog[open] button')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`;
    await frame.waitFor(`Boolean(${button})`);
    await frame.evaluate(`${button}.click()`);
  };
  await answer("继续编辑");
  assert.equal(await frame.evaluate(value), "Half a thought");
  await answer("放弃修改");
  await frame.waitFor(`!${visible(body)} && ${shown(first)}`);
  await frame.click(edit);
  await frame.waitFor(visible(body));
  assert.equal(await frame.evaluate(value), first.body);
  assert.equal((await browser.web.get<{ material: Material }>(`${library}/materials/${first.id}`)).material.revision, first.revision);
});

test("D6 Cognia a draft survives a reload and merges with a later rename and line", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t);
  const item = await create("Ferry"), title = "新时刻表\nWinter", next = "First departure at 6";
  let frame = await enter();
  await frame.waitFor(visible(row(item)));
  await frame.click(row(item));
  await frame.waitFor(shown(item));
  await frame.click(edit);
  await frame.waitFor(visible(body));
  await frame.evaluate(`document.querySelector('${body}').select()`);
  await frame.frameCommand("Input.insertText", { text: next });
  await frame.waitFor("JSON.parse(document.querySelector('[data-assistant-context]').dataset.assistantContext).draft_kept === true");
  const path = library + "/materials/" + item.id;
  const { material: updated } = await browser.web.post<{ material: Material }>(path + "/update", { title, body: item.body + "\nLast at 9" });
  frame = await enter();
  await frame.waitFor(`${visible(row(item))} || ${visible(edit)}`);
  if (!await frame.evaluate(visible(edit))) await frame.click(row(item));
  await frame.waitFor(shown(updated));
  await frame.click(edit);
  await frame.waitFor(`document.querySelector('${body}')?.value === ${JSON.stringify(next)} && !document.querySelector('[data-cognia-save]').disabled`);
  await frame.click("[data-cognia-save]");
  await frame.waitFor(shown({ ...updated, revision: updated.revision + 1 }));
  const saved = (await browser.web.get<{ material: Material }>(path)).material;
  assert.deepEqual([saved.title, saved.body], [title, next + "\nLast at 9"]);
});

test("a sheet being written on is never taken by a read under way, saves once however often it is asked, and goes on with the words typed meanwhile", { timeout: 90_000 }, async t => {
  const { browser, library, create, enter } = await libraryPage(t);
  const slow = await create("Hillside");
  const frame = await enter();
  await frame.waitFor(visible(row(slow)));
  // Holds each answer whose address ends so until it is let go, and counts them.
  const hold = (ending: string) => frame.evaluate(`{
    const request = window.held?.request ?? window.molisWorkRequest;
    const held = window.held = { request, count: 0, release: undefined };
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const result = await request(url, init);
      if (!String(url).endsWith(${JSON.stringify(ending)})) return result;
      held.count++;
      await new Promise(resolve => held.release = resolve);
      return result;
    }, request);
  }`);
  const released = "typeof window.held.release === 'function'";
  const title = "[data-cognia-editor] textarea[name=title]", save = "[data-cognia-save]";
  const value = (selector: string) => `document.querySelector('${selector}')?.value`;
  const type = async (selector: string, text: string) => { await frame.click(selector); await frame.frameCommand("Input.insertText", { text }); };

  await hold(`/materials/${slow.id}`);
  await frame.click(row(slow));
  await frame.waitFor(released);
  await frame.click(".mw-page-head [data-cognia-action=add]");
  await frame.waitFor(visible(title));
  await type(title, "Ferry times");
  await frame.evaluate("window.held.release()");
  await type(body, "First boat at six.");
  assert.deepEqual(await frame.evaluate(`[${value(title)}, ${value(body)}, ${visible(body)}]`), ["Ferry times", "First boat at six.", true]);

  await hold("/library/materials");
  await frame.click(save);
  await frame.waitFor(released);
  const append = async (text: string) => {
    await frame.evaluate(`{ const field = document.querySelector('${body}'); field.focus(); field.setSelectionRange(field.value.length, field.value.length); }`);
    await frame.frameCommand("Input.insertText", { text });
  };
  await append(" Last one at nine.");
  assert.equal(await frame.evaluate(`document.querySelector('${save}').disabled`), true, "one save at a time");
  for (const kind of ["rawKeyDown", "keyUp"]) await frame.frameCommand("Input.dispatchKeyEvent", { type: kind, key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 4 });
  await frame.evaluate("window.held.release()");
  await frame.waitFor(`!document.querySelector('${save}').disabled`);
  const { items } = await browser.web.get<{ items: Material[] }>(library);
  const ferry = items.filter(item => item.title === "Ferry times");
  assert.deepEqual([await frame.evaluate("window.held.count"), ferry.length], [1, 1]);
  const [made] = ferry as [Material];
  assert.equal((await browser.web.get<{ material: Material }>(`${library}/materials/${made.id}`)).material.body, "First boat at six.");
  const whole = "First boat at six. Last one at nine.";
  assert.equal(await frame.evaluate(value(body)), whole);

  // The rest belongs to the material now: it is not on the next new sheet, and it is back on this one.
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(visible(entry(slow)));
  await browser.click(entry(slow));
  await frame.waitFor(shown(slow));
  await frame.click(back);
  await frame.click(".mw-page-head [data-cognia-action=add]");
  await frame.waitFor(visible(body));
  assert.deepEqual(await frame.evaluate(`[${value(title)}, ${value(body)}]`), ["", ""]);
  await frame.click(back);
  await frame.waitFor(visible(row(made)));
  const url = library + "/materials/" + made.id, prefix = "Board at Pier 2.\n";
  const { material: peer } = await browser.web.post<{ material: Material }>(url + "/update", { title: made.title, body: prefix + "First boat at six." });
  await frame.click(row(made));
  await frame.waitFor(shown(peer));
  await frame.click(edit);
  await frame.waitFor(`${value(body)} === ${JSON.stringify(whole)}`);

  // The saved version now includes a peer's line that the person did not see while continuing to write.
  const rename = async (title: string, body: string) =>
    (await browser.web.post<{ material: Material }>(url + "/update", { title, body })).material;
  const renamed = await rename("Island ferry", peer.body);
  await hold(`/materials/${made.id}/update`);
  await frame.click(save);
  await frame.waitFor(released);
  const rest = whole + "\nReturn next day.";
  await append("\nReturn next day.");
  await browser.click(entry(slow));
  await frame.waitFor(shown(slow));
  await browser.waitFor(visible(entry(made)));
  await browser.click(entry(made));
  await frame.waitFor(shown({ ...renamed, revision: renamed.revision + 1 }));
  await frame.click(edit);
  await frame.waitFor(`${value(body)} === ${JSON.stringify(rest)}`);
  assert.equal(await frame.evaluate(`document.querySelector('${save}').disabled`), true, "reopening continues the same save");
  await frame.evaluate("window.molisWorkRequest = window.held.request; window.held.release()");
  await frame.waitFor(`!document.querySelector('${save}').disabled && ${value(body)} === ${JSON.stringify(rest)}`);
  const { material: merged } = await browser.web.get<{ material: Material }>(url);
  assert.deepEqual([merged.revision, merged.title, merged.body], [renamed.revision + 1, renamed.title, prefix + whole]);
  await frame.click(back);
  await frame.waitFor(`${shown(merged)} && ${visible(edit)}`);
  assert.ok((await frame.evaluate<string>(reading)).includes(whole));
  // Reopen against the latest title: the other writer's earlier rename must not be in our draft.
  await frame.click(back);
  await frame.waitFor(visible(row(made)));
  const latest = await rename("Summer ferry", merged.body);
  await frame.click(row(made));
  await frame.waitFor(shown(latest));
  await frame.click(edit);
  await frame.waitFor(`${value(body)} === ${JSON.stringify(rest)}`);
  assert.equal(await frame.evaluate(value(title)), latest.title);
  await frame.click(save);
  await frame.waitFor(shown({ ...latest, revision: latest.revision + 1 }));
  const { material: final } = await browser.web.get<{ material: Material }>(url);
  assert.deepEqual([final.title, final.body], [latest.title, prefix + rest]);
});
