import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { LINGGUANG_PLUGIN_ID as id } from "@molis-ai/molis-work-plugin-lingguang";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { openSideTool } from "./fixtures/workbench-bar.js";

test("pasting notes with a link preserves the line break and reads nothing until a single address is confirmed", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["lingguang"], requireChrome: true });
  assert.ok(browser);
  const { navigate, command, sessionId, projectId, origin } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("The first gate leads to the station.");
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const link = `http://127.0.0.1:${address.port}/guide`;
  const paste = async (text: string) => {
    await stage.click("#lingguang-page-more-button");
    await stage.click("[data-lingguang-read-link]");
    const field = "[data-page-dialog=prompt] textarea";
    await browser.waitFor(`document.querySelector('${field}') === document.activeElement`);
    await browser.click(field);
    await command("Input.insertText", { text }, sessionId);
    assert.equal(await browser.evaluate(`document.querySelector('${field}').value`), text);
    await browser.click("[data-page-dialog=prompt] button[type=submit]");
  };
  for (const lang of ["zh", "en", "ja"] as const) {
    await navigate(() => command("Page.navigate", { url: origin + "/locale?lang=" + lang + "&next=" + encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`) }, sessionId));
    await stage.waitFor("document.querySelector('[data-lingguang-empty] strong')?.checkVisibility()");
    await paste(link + "\nEditorial notes");
    await stage.waitFor("document.querySelector('[data-lingguang-note].is-error')?.checkVisibility()");
    const note = await stage.evaluate<string>("document.querySelector('[data-lingguang-note]').textContent");
    assert.ok(note.includes(pageText(lang)("workbench.material.error.single-url")), note);
    assert.deepEqual(paths, []);
    assert.equal(await stage.evaluate("document.querySelectorAll('[data-lingguang-id]').length"), 0);
  }
  await paste(link);
  await stage.waitFor("document.querySelector('[data-lingguang-body]')?.value.includes('The first gate leads to the station.')");
  assert.deepEqual(paths, ["/guide"]);
});

test("PRR-12 RAC-135 Lingguang captures a spark in the stage and opens the saved text in the right panel", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["lingguang", "todo"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { navigate, command, sessionId, projectId, origin } = browser;
  const stage = await pluginFrameBrowser(t, browser, id);
  const side = await pluginFrameBrowser(t, browser, id, `[data-side-body="plugin:${id}/side"] iframe`);
  const url = `/projects/${projectId}/?openPlugin=${id}`;
  await browser.setViewport(1440, 900);
  const open = (locale: string) => navigate(() => command("Page.navigate", { url: origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(url) }, sessionId));
  await open("zh");
  await stage.waitFor("document.querySelector('[data-lingguang-empty] strong')?.checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelector('[data-lingguang-empty] strong').textContent"), pageText("zh", "lingguang")("lingguang.empty.title"));
  assert.ok(await stage.evaluate("!!document.querySelector('.mw-empty__mark use[href*=idea]')"));
  assert.equal(await stage.evaluate("document.querySelector('[data-lingguang-dispatch]').textContent"), "复制内容");
  assert.ok(await stage.evaluate("!!document.querySelector('dialog[data-lingguang-confirm]') && !!document.querySelector('[data-lingguang-brainstorm]')"));
  const create = ".mw-stage-tree .mw-page-head [data-lingguang-capture]";
  await stage.click(create);
  await stage.waitFor("document.querySelector('[data-lingguang-body]').checkVisibility()");
  assert.equal(await stage.evaluate("document.querySelector('[data-lingguang-to-other]').textContent"), pageText("zh", "lingguang")("lingguang.convert.other"));
  const text = "Light on the sill <b>today</b>";
  await stage.click("[data-lingguang-body]");
  await stage.frameCommand("Input.insertText", { text });
  await stage.waitFor("document.querySelector('[data-lingguang-save-status]').dataset.mwState === 'saved'");
  await open("en");
  await browser.click(`[data-side-tool="plugin:${id}/side"]`);
  await side.waitFor("document.querySelector('[data-lingguang-id]')?.checkVisibility()");
  assert.equal(await side.evaluate(`document.querySelector('${create}').textContent.trim()`), pageText("en", "lingguang")("lingguang.action.capture"));
  await side.click("[data-lingguang-id]");
  await side.waitFor(`document.querySelector('[data-lingguang-body]').value === ${JSON.stringify(text)}`);
  assert.deepEqual(await side.evaluate(`(() => {
    const bar = document.querySelector('.plugin-stage-detail-bar');
    const body = document.querySelector('[data-lingguang-body]').getBoundingClientRect();
    return [bar.getBoundingClientRect().top >= body.bottom, document.querySelector('[data-lingguang-keep-group] summary').offsetHeight,
      document.querySelector('[data-lingguang-title]').checkVisibility(), document.querySelector('[data-lingguang-editor-title]').checkVisibility()];
  })()`), [true, 28, true, false]);
  // Nothing in the bar runs past a side pane, and what is folded into its menu is reached with the keyboard.
  assert.deepEqual(await side.evaluate("[...document.querySelectorAll('.plugin-stage-detail-bar > *')].filter(part => part.checkVisibility()).filter(part => { const r = part.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).map(part => part.className)"), []);
  await side.evaluate("document.querySelector('[data-lingguang-keep-group] summary').focus()", undefined, "person");
  const press = async (key: string, code: number, text?: string) => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, ...(type === "keyDown" && text ? { text } : {}) }, sessionId); };
  await press("Enter", 13, "\r");
  await side.waitFor("document.querySelector('[data-lingguang-keep-group]').open");
  const menuFits = async () => {
    const clipped = await side.evaluate(`(() => {
      const menu = document.querySelector('.plugin-stage-detail-bar details[open] .plugin-stage-more-actions');
      if (!menu?.checkVisibility() || !menu.querySelector('button')) return ['missing menu'];
      return [menu, ...menu.querySelectorAll('button')].filter(node => node.checkVisibility()).flatMap(node => {
        const { left, right } = node.getBoundingClientRect();
        return left >= 0 && right > left && right <= innerWidth && node.scrollWidth <= node.clientWidth
          ? [] : [[node.tagName, left, right, innerWidth, node.scrollWidth, node.clientWidth]];
      });
    })()`);
    assert.deepEqual(clipped, [], "the open menu and each label fit the side frame without scrolling sideways");
  };
  await menuFits();
  for (let count = 0; count < 10 && !await side.evaluate("document.activeElement.matches('[data-lingguang-to-other]')"); count++) await press("Tab", 9);
  assert.equal(await side.evaluate("(el => { const r = el.getBoundingClientRect(); return el.matches('[data-lingguang-to-other]') && r.left >= 0 && r.right <= innerWidth; })(document.activeElement)"), true);
  // The workbench can share the side column between several tools. Size the real frame to
  // a short block and check the last item after scrolling within its menu.
  const frame = `[data-side-body="plugin:${id}/side"] iframe`;
  await browser.evaluate(`document.querySelector('${frame}').style.maxHeight = '184px'`);
  await side.waitFor("innerHeight > 0 && innerHeight <= 184 && innerWidth > 0 && innerWidth <= 420");
  const lastItem = async (selector: string) => {
    await menuFits();
    const state = await side.evaluate<{ visible: boolean; hit: boolean }>(`(() => {
      const item = document.querySelector('${selector}'), menu = item.closest('.plugin-stage-more-actions');
      item.scrollIntoView({block:'nearest', behavior:'instant'});
      const box = menu.getBoundingClientRect(), r = item.getBoundingClientRect();
      return { visible: box.top >= 0 && box.bottom <= innerHeight && r.top >= box.top && r.bottom <= box.bottom,
        hit: item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
        top: box.top, bottom: box.bottom, height: innerHeight, item: [r.top, r.bottom] };
    })()`);
    return state;
  };
  const keepLast = await lastItem("[data-lingguang-to-other]");
  const more = ".plugin-stage-detail-bar details:not([data-lingguang-keep-group])";
  await side.click(more + " > summary");
  await side.waitFor(`document.querySelector('${more}').open && !document.querySelector('[data-lingguang-keep-group]').open`);
  const moreLast = await lastItem("[data-lingguang-discard-current]");
  assert.ok([keepLast, moreLast].every(item => item.visible && item.hit), JSON.stringify({ keepLast, moreLast }));
  await browser.evaluate(`document.querySelector('${frame}').style.removeProperty('max-height')`);
  await side.waitFor("innerHeight > 184");
  await menuFits();
  await side.click("[data-lingguang-back]");
  await side.waitFor("document.querySelector('[data-lingguang-id]').checkVisibility()");
  await side.click("[data-lingguang-id]");
  await side.waitFor(`document.querySelector('[data-lingguang-body]').value === ${JSON.stringify(text)}`);
  const edited = "A new line written in the side panel.";
  await side.click("[data-lingguang-body]");
  await side.frameCommand("Input.insertText", { text: edited });
  const latest = await side.evaluate<string>("document.querySelector('[data-lingguang-body]').value");
  assert.ok(latest.includes(edited));
  await side.click("[data-lingguang-other-pane]");
  await stage.waitFor(`document.querySelector('[data-lingguang-body]').checkVisibility() && document.querySelector('[data-lingguang-body]').value === ${JSON.stringify(latest)}`);
});

test("Lingguang attaches only the current idea after a brainstorm on another idea", { timeout: 90_000 }, async t => {
  const answer = "Private reply for the first idea";
  const browser = await openGoalBrowser(t, "user", undefined, async () => answer, undefined, undefined, { projectPlugins: ["lingguang"], requireChrome: true });
  assert.ok(browser);
  const { web, projectId, navigate, command, origin, sessionId } = browser;
  const { click, waitFor, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, id);
  const create = async (title: string, body: string) => {
    const { spark } = await web.post<{ spark: { id: string } }>(`/projects/${projectId}/api/plugins/${id}/sparks`, { title, body });
    return `[data-lingguang-id="${spark.id}"]`;
  };
  const first = await create("Window", "South-facing"), second = await create("Lamp", "At sunset");
  const url = encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${url}` }, sessionId));
  await browser.surfaceReady(id);
  const visible = (selector: string) => waitFor(`document.querySelector('${selector}')?.checkVisibility()`);
  await visible(first);
  await click(first);
  await visible("[data-lingguang-brainstorm-current]");
  await click("[data-lingguang-brainstorm-current]");
  await visible("[data-lingguang-chat-input]");
  await frameCommand("Input.insertText", { text: "Private question for the first idea" });
  await click("[data-lingguang-chat] [type=submit]");
  await waitFor(`document.querySelector('[data-lingguang-messages] [data-role=assistant] p')?.textContent === ${JSON.stringify(answer)}`);
  await visible("[data-lingguang-chat] .lingguang-hint");
  assert.equal(await evaluate("document.querySelector('[data-lingguang-chat] .lingguang-hint').textContent"), pageText("en", "lingguang")("lingguang.chat.scope"));
  assert.equal(await evaluate("document.querySelector('.lingguang-talk-start').checkVisibility()"), false);
  await click("[data-lingguang-text]");
  await visible("[data-lingguang-body]");
  await click("[data-lingguang-back]");
  await visible(second);
  await click(second);
  await visible("[data-lingguang-ask-toggle]");
  await click("[data-lingguang-ask-toggle]");
  await evaluate(`window.addEventListener("molis:assistant-message", event => { window.handedOff = event.detail; event.stopImmediatePropagation(); }, { capture: true, once: true })`);
  await click("[data-lingguang-ask-bring]");
  await waitFor("!!window.handedOff");
  assert.deepEqual(await evaluate("window.handedOff.materials.map(item => item.text)"), ["Lamp\nAt sunset"]);
});

test("Lingguang edits one field at a time and keeps multiline instructions when attaching an idea", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["lingguang"], requireChrome: true });
  assert.ok(browser);
  const { web, projectId, navigate, command, origin, sessionId } = browser;
  const { click, waitFor, evaluate, frameCommand } = await pluginFrameBrowser(t, browser, id);
  const path = `/projects/${projectId}/api/plugins/${id}/sparks`;
  const url = encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`);
  type Idea = { id: string; title: string; body: string };
  for (const [locale, width] of [["zh", 1440], ["en", 1024], ["ja", 390]] as const) {
    const title = "Window light\r\n  窓辺の光", body = "星期四\r\n  15:30";
    const { spark } = await web.post<{ spark: Idea }>(path, { title, body });
    const read = async () => (await web.get<{ spark: Idea }>(path + "/" + spark.id)).spark;
    await browser.setViewport(width, 900);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${url}` }, sessionId));
    await browser.surfaceReady(id);
    const row = `[data-lingguang-id="${spark.id}"]`;
    await waitFor(`document.querySelector('${row}')?.checkVisibility()`);
    await click(row);
    const field = (name: string) => `document.querySelector('[data-lingguang-${name}]')`;
    await waitFor(`${field("body")}.checkVisibility()`);
    assert.equal(await evaluate(field("title") + ".value"), title.replace("\r\n", "\n"));
    const edit = locale === "en" ? "title" : "body";
    await click(`[data-lingguang-${edit}]`);
    await evaluate(`${field(edit)}.select()`);
    const next = edit === "title" ? "Compare two photos\n  朝と夕方" : "Compare two photos.\n  朝と夕方";
    await frameCommand("Input.insertText", { text: next });
    await waitFor(field("save-status") + ".dataset.mwState === 'saved'");
    const saved = await read();
    assert.deepEqual([saved.title, saved.body], edit === "title" ? [next, body] : [title, next]);
    await click("[data-lingguang-ask-toggle]");
    const request = "Which light is warmer?\n  比较颜色";
    await frameCommand("Input.insertText", { text: request });
    assert.equal(await evaluate(field("ask-input") + ".value"), request);
    const form = field("ask");
    assert.equal(await evaluate(form + ".querySelector('[data-lingguang-ask-note]').textContent"), pageText(locale, "lingguang")("lingguang.assistant.note"));
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
      await waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      assert.ok(await evaluate(`[...${form}.elements].every(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      })`));
      if (process.env.BL_SCREENSHOT_DIR) {
        await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
        await writeFile(join(process.env.BL_SCREENSHOT_DIR, `lingguang-${locale}-${theme}.png`), Buffer.from(shot.data, "base64"));
      }
    }
    await evaluate(`window.addEventListener("molis:assistant-message", event => { window.handedOff = event.detail; event.stopImmediatePropagation(); }, { capture: true, once: true })`);
    await click("[data-lingguang-ask-bring]");
    await waitFor("!!window.handedOff");
    assert.deepEqual(await evaluate("[window.handedOff.text, window.handedOff.materials.map(item => item.text)]"), ["", [saved.title + "\n" + saved.body]]);
    assert.equal(await evaluate(field("ask-input") + ".value"), request);
    await click("[data-lingguang-brainstorm-current]");
    await waitFor(field("chat-input") + ".checkVisibility()");
    const notice = await evaluate(`(() => {
      const input = ${field("chat-input")}, description = document.getElementById(input.getAttribute("aria-describedby"));
      const r = description.getBoundingClientRect(), send = input.form.querySelector('[type=submit]').getBoundingClientRect();
      return [description.textContent, description.checkVisibility(), r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= send.top, send.bottom <= innerHeight];
    })()`);
    assert.deepEqual(notice, [pageText(locale, "lingguang")("lingguang.chat.scope"), true, true, true]);
    await click("[data-lingguang-back]");
    await waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  }
});

test("91B-3 Lingguang: several sparks are picked in the list, a failed save is retried in place, and text and brainstorm are two views of one spark with nothing over what is being written", { timeout: 100_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["lingguang"] });
  assert.ok(browser);
  const { navigate, command, sessionId, projectId, origin } = browser;
  const { click, evaluate, frameCommand, waitFor } = await pluginFrameBrowser(t, browser, id);
  const text = pageText("en", "lingguang");
  const open = () => navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`)}` }, sessionId));
  const api = async (path: string, body?: unknown) => evaluate<any>(`(async () => (await fetch(${JSON.stringify(`/projects/${projectId}/api/plugins/${id}${path}`)}, { method: ${JSON.stringify(body ? "POST" : "GET")}, headers: molisWorkControlHeaders()${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ""} })).json())()`);
  const seen = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).checkVisibility()`;
  const left = (selector: string) => evaluate<number>(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().left`);
  const row = (spark: { id: string }) => `[data-lingguang-id="${spark.id}"]`;
  await browser.setViewport(1440, 900);
  await open();
  await waitFor(seen("[data-lingguang-empty]"));
  const { spark: lamp } = await api("/sparks", { title: "The lamp", body: "It had just come on." });
  const { spark: untitled } = await api("/sparks", { title: "", body: "Customers ask whether they can stop worrying" });
  await open();
  await waitFor(`document.querySelector('${row(lamp)}')?.checkVisibility()`);
  assert.equal(await evaluate(`document.querySelector('${row(untitled)} [data-lingguang-snippet]').textContent`), "", "a spark named after its own line is not said to have no body");

  const searchButton = ".mw-page-head [data-mw-open-directory]";
  assert.deepEqual(await evaluate(`['${searchButton}', '.mw-page-head [data-lingguang-capture]'].map(s => document.querySelector(s).offsetHeight)`), [28, 28]);
  await click(searchButton);
  await waitFor("document.activeElement.matches('[data-page-directory-query]')");
  await frameCommand("Input.insertText", { text: lamp.title });
  await waitFor(`document.querySelector('[data-page-directory-row]')?.textContent.includes(${JSON.stringify(lamp.title)}) && document.querySelectorAll('[data-page-directory-row]').length === 1`);
  await evaluate("document.querySelector('[data-page-directory-query]').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))");
  await waitFor(`document.querySelector('${row(lamp)}').checkVisibility()`);

  // Picked together, they are talked about together, and nothing on the bar acts on a spark that is not open.
  const pick = (spark: { id: string }) => evaluate(`document.querySelector('${row(spark)}').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`);
  await pick(lamp); await pick(untitled);
  await waitFor(seen("[data-lingguang-selection]"));
  assert.equal(await evaluate("document.querySelector('[data-selection-count]').textContent"), text("lingguang.list.selected", { count: 2 }));
  // P2-4: Escape on the selection bar and clicking [data-selection-clear] both clear picks and return keyboard focus to the first picked row.
  const press = async (key: string, code: number) => {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code }, sessionId);
  };
  const firstRowId = await evaluate<string>("document.querySelector('[data-lingguang-rows] [role=option]').getAttribute('data-lingguang-id')");
  await evaluate("document.querySelector('[data-lingguang-brainstorm]').focus()", undefined, "person");
  await waitFor("document.activeElement?.matches('[data-lingguang-brainstorm]')");
  await press("Escape", 27);
  await waitFor("!document.querySelector('[data-lingguang-selection]').checkVisibility()");
  assert.equal(await evaluate("document.activeElement?.getAttribute('data-lingguang-id')"), firstRowId);
  await pick(lamp);
  await waitFor(seen("[data-lingguang-selection]"));
  await click("[data-lingguang-selection] [data-selection-clear]");
  await waitFor("!document.querySelector('[data-lingguang-selection]').checkVisibility()");
  assert.equal(await evaluate("document.activeElement?.getAttribute('data-lingguang-id')"), lamp.id);

  await pick(lamp); await pick(untitled);
  await waitFor(seen("[data-lingguang-selection]"));
  await click("[data-lingguang-brainstorm]");
  await waitFor(seen("[data-lingguang-chat-input]"));
  assert.equal(await evaluate("document.querySelectorAll('[data-lingguang-context] article').length"), 2);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-lingguang-one]')].map(part => part.checkVisibility())"), [false, false, false, false]);
  await click("[data-lingguang-back]");

  await waitFor(`document.querySelector('${row(lamp)}')?.checkVisibility()`);
  await click(row(lamp));
  await waitFor(seen("[data-lingguang-body]"));
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`document.querySelector('[data-dir-owner="${id}"] [data-dir-search]')?.checkVisibility()`);
  await evaluate(`{
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (init?.method === "POST" && String(url).endsWith("/sparks/${lamp.id}")) {
        window.molisWorkRequest = request;
        await new Promise(resolve => window.releaseSparkSave = resolve);
      }
      return request(url, init);
    }, request);
  }`);
  const rename = async (text: string) => {
    await click("[data-lingguang-title]");
    await evaluate("document.querySelector('[data-lingguang-title]').select()");
    await frameCommand("Input.insertText", { text });
    await waitFor(`document.querySelector('[data-lingguang-title]').value === ${JSON.stringify(text)}`);
  };
  await rename("Lamp");
  await browser.click(`.mw-text-dir__group[data-directory-place="${id}"]`);
  await waitFor("typeof window.releaseSparkSave === 'function'");
  await rename("The lamp at dusk");
  await evaluate("window.releaseSparkSave()");
  await waitFor(`document.querySelector('${row(lamp)}')?.checkVisibility() && !${seen("[data-lingguang-body]")}`);
  assert.equal((await api("/sparks/" + lamp.id)).spark.title, "The lamp at dusk");
  await browser.click("[data-directory-toggle]");

  // A save that failed says so beside the title and goes again from there; the words stay in the field.
  await waitFor(`document.querySelector('${row(lamp)}')?.checkVisibility()`);
  await click(row(lamp));
  await waitFor(seen("[data-lingguang-body]"));
  await evaluate(`(() => { const original = window.molisWorkRequest; window.failSaves = true;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (window.failSaves && init?.method === 'POST' && new URL(url, 'http://plugin.invalid').pathname.endsWith(${JSON.stringify("/sparks/" + lamp.id)})) throw Object.assign(new Error('fixture save failed'), { code: 'actions.unavailable', status: 503, recovery: 'retry' });
      return original(url, init);
    }, original, { stream: (url, init) => new Promise((resolve, reject) => {
      window.sent = init.body.body;
      init.onProgress({ text_delta: '水' });
      init.onProgress({ text_delta: '流 <b> & **words**' });
      init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
    }) }); })()`);
  await click("[data-lingguang-body]");
  await evaluate("(body => body.setSelectionRange(body.value.length, body.value.length))(document.querySelector('[data-lingguang-body]'))");
  await frameCommand("Input.insertText", { text: " The street was still blue." });
  await waitFor("document.querySelector('[data-lingguang-save-status]').dataset.mwState === 'failed'");
  const written = "It had just come on. The street was still blue.";
  assert.equal(await evaluate("document.querySelector('[data-lingguang-body]').value"), written);
  await evaluate("window.failSaves = false");
  await click("[data-lingguang-save-status] [data-save-retry]");
  await waitFor("document.querySelector('[data-lingguang-save-status]').dataset.mwState !== 'failed'");
  await waitFor(`(async () => (await (await fetch(${JSON.stringify(`/projects/${projectId}/api/plugins/${id}/sparks/${lamp.id}`)}, { headers: molisWorkControlHeaders() })).json()).spark.body === ${JSON.stringify(written)})()`);
  await waitFor("!document.querySelector('[data-lingguang-note]').checkVisibility()");

  // The title is edited in place. Go to the other idea and back without borrowing a draft or moving the caret.
  const title = "[data-lingguang-title]", body = "[data-lingguang-body]";
  const switcher = async () => {
    const forward = await evaluate<boolean>("!document.querySelector('[data-lingguang-next]').disabled");
    await click(forward ? "[data-lingguang-next]" : "[data-lingguang-previous]");
    await waitFor(`document.querySelector('[data-lingguang-${forward ? "next" : "previous"}]').disabled`);
  };
  assert.equal(await left(title), await left(body));
  assert.equal(await evaluate("document.querySelector('[data-lingguang-editor-title]').checkVisibility()"), false);
  await evaluate("document.querySelector('[data-lingguang-body]').setSelectionRange(4, 9)");
  await click("[data-lingguang-ask-toggle]");
  await frameCommand("Input.insertText", { text: "Check the lamp" });
  await click("[data-lingguang-ask-cancel]");
  await switcher();
  assert.equal(await evaluate("document.querySelector('[data-lingguang-title]').value"), untitled.title);
  assert.equal(await evaluate("document.querySelector('[data-lingguang-ask-input]').value"), "");
  await browser.setViewport(390, 844);
  await waitFor("innerWidth <= 390");
  assert.deepEqual(await evaluate(`(() => {
    const controls = ['[data-lingguang-back]', '[data-lingguang-ask-toggle]', '[data-lingguang-keep-group] summary'];
    const rects = controls.map(s => document.querySelector(s).getBoundingClientRect());
    const title = document.querySelector('[data-lingguang-title]');
    return [rects.every(r => r.height === 28 && Math.abs(r.y - rects[0].y) < 1 && r.left >= 0 && r.right <= innerWidth),
      title.scrollHeight <= title.clientHeight + 1, title.scrollWidth <= title.clientWidth + 1,
      document.querySelector('[data-lingguang-reader]').scrollWidth <= innerWidth];
  })()`), [true, true, true, true]);
  await switcher();
  await click("[data-lingguang-ask-toggle]");
  assert.equal(await evaluate("document.querySelector('[data-lingguang-ask-input]').value"), "Check the lamp");
  await click("[data-lingguang-ask-cancel]");
  assert.deepEqual(await evaluate("((el) => [el.selectionStart, el.selectionEnd])(document.querySelector('[data-lingguang-body]'))"), [4, 9]);
  await browser.setViewport(1440, 900);
  await waitFor("innerWidth > 640");

  // The text and the talk stand on one edge, and what is half written survives looking at the other.
  const edge = await left("[data-lingguang-title]") + 12;
  await evaluate(`{
    const request = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const reply = await request(url, init);
      if (init?.method === "POST" && String(url).endsWith("/sparks/conversations")) {
        window.molisWorkRequest = request;
        await new Promise(resolve => window.releaseTalk = resolve);
      }
      return reply;
    }, request);
  }`);
  await click("[data-lingguang-brainstorm-current]");
  await waitFor("typeof window.releaseTalk === 'function'");
  await click("[data-lingguang-body]");
  await evaluate("(body => body.setSelectionRange(body.value.length, body.value.length))(document.querySelector('[data-lingguang-body]'))");
  const later = "\n  At the window.";
  await frameCommand("Input.insertText", { text: later });
  await evaluate("window.releaseTalk()");
  await waitFor(seen("[data-lingguang-chat-input]"));
  assert.equal((await api("/sparks/" + lamp.id)).spark.body, written + later);
  assert.ok(Math.abs(await left("[data-lingguang-chat-input]") - edge) <= 1.5);
  await frameCommand("Input.insertText", { text: "Which moment to keep?" });
  await click("[data-lingguang-text]");
  await waitFor(seen("[data-lingguang-body]"));
  assert.equal(await evaluate("document.querySelector('[data-lingguang-body]').value"), written + later);
  await click("[data-lingguang-brainstorm-current]");
  await waitFor(seen("[data-lingguang-chat-input]"));
  const input = "document.querySelector('[data-lingguang-chat-input]').value";
  assert.equal(await evaluate(input), "Which moment to keep?");
  await switcher();
  await click("[data-lingguang-brainstorm-current]");
  await waitFor(seen("[data-lingguang-chat-input]"));
  assert.equal(await evaluate(input), "");
  await switcher();
  await click("[data-lingguang-brainstorm-current]");
  await waitFor(seen("[data-lingguang-chat-input]"));
  assert.equal(await evaluate(input), "Which moment to keep?");

  // Sent: the words stand in the talk as the person's own, and Stop takes Send's place. Stopped: they are back in the box.
  const send = "[data-lingguang-chat] [type=submit]", stop = "[data-lingguang-chat-stop]", mine = "[data-lingguang-messages] [data-role=user]";
  await click(send);
  await waitFor("window.sent === 'Which moment to keep?'");
  assert.deepEqual(await evaluate(`(() => {
    const draft = document.querySelector('[data-lingguang-draft] p');
    return [draft.hasAttribute('data-streamed'), draft.textContent, !!draft.querySelector('b, strong'), !!document.querySelector('${mine} .mw-fresh')];
  })()`), [true, "水流 <b> & **words**", false, false]);
  assert.deepEqual(await evaluate(`[document.querySelector('${mine} strong').textContent, document.querySelector('${mine} p').textContent, ${input}, ${seen(send)}, ${seen(stop)}]`),
    [text("lingguang.handover.me"), "Which moment to keep?", "", false, true]);
  await click(stop);
  await waitFor(seen("[data-lingguang-note]"));
  assert.deepEqual(await evaluate(`[document.querySelector('[data-lingguang-note]').textContent, ${input}, document.querySelector('[data-lingguang-messages]').children.length]`),
    [text("lingguang.chat.stopped"), "Which moment to keep?", 0]);
  // The word about it lies under the line, not over it.
  const clear = `(() => { const send = document.querySelector('${send}'), r = send.getBoundingClientRect(), note = document.querySelector('[data-lingguang-note]').getBoundingClientRect();
    return [send.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)), note.top >= r.bottom, note.bottom <= innerHeight, document.documentElement.scrollWidth <= innerWidth]; })()`;
  assert.deepEqual(await evaluate(clear), [true, true, true, true]);
  await browser.setViewport(390, 844);
  assert.deepEqual(await evaluate(clear), [true, true, true, true]);
});

test("Lingguang keeps both menus readable and clickable when the side bar wraps", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["lingguang"], requireChrome: true });
  assert.ok(browser);
  const { web, projectId, command, sessionId, navigate, origin } = browser;
  const { spark } = await web.post<{ spark: { id: string } }>(`/projects/${projectId}/api/plugins/${id}/sparks`, { title: "Dawn", body: "Light on the sill" });
  const side = await pluginFrameBrowser(t, browser, id, `[data-side-body="plugin:${id}/side"] iframe`);
  await browser.setViewport(1440, 900);
  const url = encodeURIComponent(`/projects/${projectId}/?openPlugin=${id}`);
  for (const locale of ["en", "zh", "ja"]) {
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${url}` }, sessionId));
    await openSideTool(browser, `plugin:${id}/side`);
    const row = `[data-lingguang-id="${spark.id}"]`;
    await side.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
    await side.click(row);
    for (const [menu, action] of [
      ["[data-lingguang-keep-group]", "[data-lingguang-to-other]"],
      [".plugin-stage-more:not([data-lingguang-keep-group])", "[data-lingguang-discard-current]"],
    ]) {
      const summary = ".plugin-stage-detail-bar > " + menu + " > summary";
      await side.waitFor(`document.querySelector('${summary}')?.checkVisibility()`);
      await side.click(summary);
      await side.waitFor(`document.querySelector('${action}')?.checkVisibility()`);
      const clipped = await side.evaluate(`[...document.querySelectorAll('.plugin-stage-detail-bar details[open] button')]
        .filter(button => button.checkVisibility())
        .filter(button => {
          const r = button.getBoundingClientRect();
          return r.left < 0 || r.right > innerWidth || button.scrollWidth > button.clientWidth ||
            !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }).map(button => button.textContent)`);
      assert.deepEqual(clipped, [], locale + " " + menu);
      await side.click(summary);
    }
    await side.click("[data-lingguang-back]");
    await side.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  }
});
