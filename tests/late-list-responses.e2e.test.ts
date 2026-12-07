import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openCogniaStore } from "./fixtures/plugin-home-stores.js";
import { openJellyStore } from "./fixtures/plugin-home-stores.js";
import { TODO_ACTION_PERMISSIONS, todoOrganizeActions } from "@molis-ai/molis-work-plugin-todo";
import { jellyActions } from "@molis-ai/molis-work-plugin-jelly";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// specs/visual-ui-experience VUX-31「旧响应不覆盖新状态」: a list that is filtered, searched or paged shows what was asked last.
// The earlier question's answer is held back in Chrome (a real request, nothing mocked) while the person asks again; when it arrives late it changes nothing, the control keeps what was chosen last, and a late page of an older question is
// not added to the new list. Each test counts the reads it saw, so a list that stopped asking could not pass.

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
interface Held { requestId: string; url: string }

/** Chrome holds the real request (or, at the "Response" stage, the answer the Host already gave) until the test lets it go; `seen` is every one of them, in the order they came. */
async function holdReads(browser: Browser, patterns: string[], stage: "Request" | "Response" = "Request") {
  const seen: string[] = [], held: Held[] = [];
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    const request = event.request as { url: string; postData?: string };
    const line = request.url + (request.postData ? " " + request.postData : "");
    seen.push(line); held.push({ requestId: String(event.requestId), url: line });
  });
  await browser.command("Fetch.enable", { patterns: patterns.map((urlPattern) => ({ urlPattern, requestStage: stage })) }, browser.sessionId);
  const release = async (one: Held) => { held.splice(held.indexOf(one), 1); await browser.command("Fetch.continueRequest", { requestId: one.requestId }, browser.sessionId); };
  return {
    seen,
    /** The first held request whose url (and body) has `part`, once it has been sent. */
    async next(part: string, ms = 10_000): Promise<Held> {
      for (const until = Date.now() + ms; ;) {
        const one = held.find((candidate) => candidate.url.includes(part));
        if (one) return one;
        if (Date.now() > until) throw new Error(`No request with ${part} was sent; seen ${JSON.stringify(seen)}`);
        await pause(25);
      }
    },
    release,
    /** Held now. */
    pending: () => [...held],
    /** The first `count` held requests whose url has `part`, once they have been sent. */
    async every(part: string, count: number, ms = 10_000): Promise<Held[]> {
      for (const until = Date.now() + ms; ;) {
        const found = held.filter((candidate) => candidate.url.includes(part));
        if (found.length >= count) return found.slice(0, count);
        if (Date.now() > until) throw new Error(`Fewer than ${count} requests with ${part} were sent; seen ${JSON.stringify(seen)}`);
        await pause(25);
      }
    },
    /** Lets the first held request whose url (and body) has `part` go. */
    async answer(part: string) { const one = await this.next(part); await release(one); },
    async close() { for (const one of [...held]) await release(one); off(); await browser.command("Fetch.disable", {}, browser.sessionId); },
  };
}

const typed = (selector: string, text: string) => `(() => { const input = document.querySelector(${JSON.stringify(selector)}); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`;
/** The window goes behind others and comes back: views that revalidate on becoming visible read again (no timer). */
const showAgain = (browser: Browser) => browser.evaluate(`(() => {
  const show = shown => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !shown });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => shown ? 'visible' : 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  show(false); show(true);
  delete document.hidden; delete document.visibilityState;
})()`);
const wide = (browser: Browser) => browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
const openPlugin = async (browser: Browser, plugin: string) => browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${plugin}` }, browser.sessionId));

test("VUX-31: Todo shows the view chosen last when an earlier view answers late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  // Todo runs in its own isolated frame: the page is read and driven there; its reads still go through this page's Host.
  const { evaluate, waitFor } = await pluginFrameBrowser(t, browser, "todo");
  await wide(browser); await openPlugin(browser, "todo");
  await waitFor("!!document.querySelector('[data-todo-quick-input]') && document.querySelector('[data-todo-loading]').hidden", 20_000);
  // One item is due today, the other has no day: each view lists exactly one of them.
  for (const title of ["今天写甲报告", "写乙报告"]) {
    await evaluate(`(() => { const input = document.querySelector('[data-todo-quick-input]'); input.value = ${JSON.stringify(title)}; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-todo-quick]').requestSubmit(); })()`);
    await waitFor(`document.querySelector('[data-todo-quick-input]').value === ''`, 10_000);
  }
  const view = (name: string) => evaluate(`document.querySelector('[data-todo-view="${name}"]').click()`);
  const shown = () => evaluate<string[]>("[...document.querySelectorAll('[data-todo-row]')].map((row) => row.textContent.includes('甲') ? '甲' : row.textContent.includes('乙') ? '乙' : '?')");
  const pressed = () => evaluate<string[]>("[...document.querySelectorAll('[data-todo-view][aria-pressed=true]')].map((button) => button.dataset.todoView)");
  await view("all"); await waitFor("document.querySelectorAll('[data-todo-row]').length === 2", 10_000);
  const hold = await holdReads(browser, ["*e09bb1cc-e709-492a-a1f8-b27ed89514c8/items?view=*"]);
  try {
    await view("today"); await hold.next("view=today");
    await view("unscheduled"); await hold.answer("view=unscheduled");
    await waitFor("document.querySelectorAll('[data-todo-row]').length === 1 && document.querySelector('[data-todo-view=unscheduled]').getAttribute('aria-pressed') === 'true'", 10_000);
    assert.deepEqual(await shown(), ["乙"], "the second view shows its own rows");
    await hold.answer("view=today"); await pause(800);
    assert.deepEqual(await shown(), ["乙"], "the first view's late answer does not replace the rows");
    assert.deepEqual(await pressed(), ["unscheduled"], "the control keeps the view chosen last");
    assert.deepEqual(hold.seen.map((line) => /view=(\w+)/.exec(line)![1]), ["today", "unscheduled"], "each view was read once");
  } finally { await hold.close(); }
  // What the late answer would have shown, so the check above could have failed.
  await view("today"); await waitFor("document.querySelectorAll('[data-todo-row]').length === 1", 10_000);
  assert.deepEqual(await shown(), ["甲"]);
});

test("VUX-31: Todo shows the search typed last when an earlier search answers late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  // Todo runs in its own isolated frame: the page is read and driven there; its reads still go through this page's Host.
  const { evaluate, waitFor } = await pluginFrameBrowser(t, browser, "todo");
  await wide(browser); await openPlugin(browser, "todo");
  await waitFor("!!document.querySelector('[data-todo-quick-input]') && document.querySelector('[data-todo-loading]').hidden", 20_000);
  for (const title of ["今天写甲报告", "今天写乙报告"]) {
    await evaluate(`(() => { const input = document.querySelector('[data-todo-quick-input]'); input.value = ${JSON.stringify(title)}; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-todo-quick]').requestSubmit(); })()`);
    await waitFor(`[...document.querySelectorAll('[data-todo-row]')].some((row) => row.textContent.includes(${JSON.stringify(title.slice(-3))}))`, 10_000);
  }
  const shown = () => evaluate<string[]>("[...document.querySelectorAll('[data-todo-row]')].map((row) => row.textContent.includes('甲') ? '甲' : row.textContent.includes('乙') ? '乙' : '?')");
  const hold = await holdReads(browser, ["*e09bb1cc-e709-492a-a1f8-b27ed89514c8/items?view=*"]);
  try {
    await evaluate(typed("[data-todo-search]", "甲")); await hold.next("q=%E7%94%B2");
    await evaluate(typed("[data-todo-search]", "乙")); await hold.next("q=%E4%B9%99");
    // A search reads open and closed todos in one paged read.
    await hold.answer("view=search&q=%E4%B9%99");
    await waitFor("document.querySelectorAll('[data-todo-row]').length === 1", 10_000);
    assert.deepEqual(await shown(), ["乙"]);
    await hold.answer("q=%E7%94%B2"); await pause(800);
    assert.deepEqual(await shown(), ["乙"], "the first search's late answer does not replace the rows");
    assert.equal(await evaluate("document.querySelector('[data-todo-search]').value"), "乙", "the box keeps what was typed last");
    assert.equal(hold.seen.length, 2, "the late answer started nothing more: one read for each search: " + JSON.stringify(hold.seen));
  } finally { await hold.close(); }
});

test("VUX-31: Cognia shows the search typed last when an earlier search answers late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { homeDirectory, projectId } = browser;
  const { evaluate, waitFor } = await pluginFrameBrowser(t, browser, "cognia");
  // Cognia keeps a library in each space (batch 108): the materials go into the project the page opens.
  const store = openCogniaStore(homeDirectory, projectId!);
  try { for (const title of ["甲资料", "乙资料"]) store.createMaterial({ title, body: title + "的正文" }); } finally { store.close(); }
  await wide(browser); await openPlugin(browser, "cognia");
  await waitFor("document.querySelectorAll('[data-cognia-id]').length === 2", 20_000);
  const shown = () => evaluate<string[]>("[...document.querySelectorAll('[data-cognia-id]')].map((row) => row.textContent.includes('甲') ? '甲' : '乙')");
  const hold = await holdReads(browser, ["*1057ecf4-58a6-4c70-9d49-8f55c16483f6/library?*"]);
  try {
    await evaluate(typed("[data-cognia-search]", "甲资料")); await hold.next("q=%E7%94%B2");
    await evaluate(typed("[data-cognia-search]", "乙资料")); await hold.answer("q=%E4%B9%99");
    await waitFor("document.querySelectorAll('[data-cognia-id]').length === 1", 10_000);
    assert.deepEqual(await shown(), ["乙"]);
    await hold.answer("q=%E7%94%B2"); await pause(800);
    assert.deepEqual(await shown(), ["乙"], "the first search's late answer does not replace the rows");
    assert.equal(await evaluate("document.querySelector('[data-cognia-search]').value"), "乙资料");
    assert.equal(hold.seen.length, 2, JSON.stringify(hold.seen));
  } finally { await hold.close(); }
  await evaluate(typed("[data-cognia-search]", "")); await waitFor("document.querySelectorAll('[data-cognia-id]').length === 2", 10_000);
});

/** The pieces of the project's knowledge: a file imported into the 成果库 is one (the same door a person uses). */
async function importPieces(browser: Browser, count: number, words = (n: number) => `资料${n}`) {
  const origin = `${browser.origin}/projects/${browser.projectId}`;
  const send = async (n: number) => {
    const response = await fetch(origin + "/api/artifacts/import", { method: "POST", body: JSON.stringify({ source: "file", filename: `${words(n)}.md`, content: `# ${words(n)}\n\n${words(n)}的正文。` }),
      headers: { "content-type": "application/json", origin: browser.origin, "x-molis-work-control-token": browser.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    assert.ok(response.ok, `${n}: ${response.status} ${await response.clone().text()}`);
  };
  for (let from = 0; from < count; from += 8) await Promise.all(Array.from({ length: Math.min(8, count - from) }, (_, offset) => send(from + offset)));
}

const ROWS = "document.querySelectorAll('[data-knowledge-list] .knowledge-row').length";
/** The 项目资料 page, opened on a project with more pieces than one page (200) holds. */
async function openKnowledgePage(t: Parameters<typeof openGoalBrowser>[0]) {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return null;
  const { evaluate, waitFor, navigate, command, sessionId, origin, projectId } = browser;
  await importPieces(browser, 205);
  await wide(browser);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/settings/knowledge` }, sessionId));
  await waitFor(`${ROWS} === 200 && !document.querySelector('[data-knowledge-more]').hidden`, 60_000);
  const choose = (state: string) => evaluate(`(() => { const select = document.querySelector('[data-knowledge-filter=state]'); select.value = ${JSON.stringify(state)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  return { browser, choose, rows: () => evaluate<number>(ROWS), moreHidden: () => evaluate<boolean>("document.querySelector('[data-knowledge-more]').hidden") };
}

test("VUX-31: the project knowledge page shows the state chosen last when an earlier state answers late", { timeout: 300_000 }, async (t) => {
  const page = await openKnowledgePage(t); if (!page) return;
  const { browser, choose, rows, moreHidden } = page, { evaluate, waitFor } = browser;
  const hold = await holdReads(browser, ["*/api/knowledge/overview?*"]);
  try {
    await choose("pending"); await hold.next("offset=0&state=pending");
    await choose("failed"); await hold.answer("offset=0&state=failed");
    await waitFor(`${ROWS} === 0 && document.querySelector('[data-knowledge-more]').hidden`, 10_000);
    await hold.answer("offset=0&state=pending"); await pause(800);
    assert.equal(await rows(), 0, "the first state's late answer does not replace the list");
    assert.equal(await evaluate("document.querySelector('[data-knowledge-filter=state]').value"), "failed", "the control keeps the state chosen last");
    assert.equal(await moreHidden(), true);
    assert.deepEqual(hold.seen.map((line) => /offset=\d+(&state=\w+)?/.exec(line)![0]), ["offset=0&state=pending", "offset=0&state=failed"], "each state was read once");
  } finally { await hold.close(); }
  // What the late answer would have shown, so the check above could have failed.
  await choose("pending"); await waitFor(`${ROWS} === 200`, 20_000);
});

test("VUX-31: the project knowledge page does not add a late page of the earlier list to the list of another state", { timeout: 300_000 }, async (t) => {
  const page = await openKnowledgePage(t); if (!page) return;
  const { browser, choose, rows, moreHidden } = page, { evaluate, waitFor } = browser;
  const hold = await holdReads(browser, ["*/api/knowledge/overview?*"]);
  try {
    await evaluate("document.querySelector('[data-knowledge-more]').click()"); await hold.next("offset=200");
    await choose("failed"); await hold.answer("offset=0&state=failed");
    await waitFor(`${ROWS} === 0`, 10_000);
    await hold.answer("offset=200"); await pause(800);
    assert.equal(await rows(), 0, "a late page of the earlier list is not added to the new one");
    assert.equal(await moreHidden(), true);
    assert.equal(hold.seen.length, 2, JSON.stringify(hold.seen));
  } finally { await hold.close(); }
  // The same page without the other state in the way is added, and it is the end of the list.
  await choose(""); await waitFor(`${ROWS} === 200 && !document.querySelector('[data-knowledge-more]').hidden`, 20_000);
  await evaluate("document.querySelector('[data-knowledge-more]').click()");
  await waitFor(`${ROWS} > 200 && document.querySelector('[data-knowledge-more]').hidden`, 20_000);
});

test("VUX-31: the search palette shows the words typed last when an earlier search answers late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, origin, projectId } = browser;
  await importPieces(browser, 2, (n) => ["alphaone", "betatwo"][n]!);
  await wide(browser);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click("[data-global-search-open]");
  await waitFor("document.querySelector('[data-global-search-dialog]').open");
  const shown = () => evaluate<string[]>("[...document.querySelectorAll('[data-global-search-hit].is-content .global-search-hit-title')].map((node) => node.textContent)");
  // The index is filled in the background: ask until both pieces are found, before anything is held.
  for (const word of ["alphaone", "betatwo"]) {
    await evaluate(typed("[data-global-search]", word));
    await waitFor(`[...document.querySelectorAll('[data-global-search-hit].is-content .global-search-hit-title')].some((node) => node.textContent.includes(${JSON.stringify(word)}))`, 30_000);
  }
  const hold = await holdReads(browser, ["*/api/search/query"]);
  try {
    await evaluate(typed("[data-global-search]", "alphaone")); await hold.next('"query":"alphaone"');
    await evaluate(typed("[data-global-search]", "betatwo"));
    assert.deepEqual(await shown(), [], "B27-UI-02 / BL-112: prior content disappears before the new request returns");
    await hold.answer('"query":"betatwo"');
    await waitFor("[...document.querySelectorAll('[data-global-search-hit].is-content .global-search-hit-title')].some((node) => node.textContent.includes('betatwo'))", 10_000);
    await hold.answer('"query":"alphaone"'); await pause(800);
    const titles = await shown();
    assert.ok(titles.length && titles.every((title) => title.includes("betatwo")), "the first words' late answer does not replace the hits: " + JSON.stringify(titles));
    assert.equal(await evaluate("document.querySelector('[data-global-search]').value"), "betatwo");
    assert.equal(hold.seen.length, 2, JSON.stringify(hold.seen));
  } finally { await hold.close(); }
});

test("B27-UI-01/02 · BL-112: a late search result keeps the tool under the pointer until the person changes intent", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded");
  if (!browser) return;
  const { command, sessionId, evaluate, navigate, waitFor, click, origin, projectId } = browser;
  const proof = "dataset search proof";
  await importPieces(browser, 1, () => proof);
  await wide(browser);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  const input = "[data-global-search]";
  const dialog = "document.querySelector('[data-global-search-dialog]')";
  const tool = '[data-global-search-kind="plugin"][data-global-search-id="dataset"]';
  const content = "[data-global-search-hit].is-content";
  await click("[data-global-search-open]");
  await evaluate(typed(input, "dataset"));
  await waitFor(`document.querySelector('${content}')?.textContent.includes('${proof}')`, 30_000);
  const hold = await holdReads(browser, ["*/api/search/query"], "Response");
  const reads = "performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/api/search/query')).length";
  const move = (point: { x: number; y: number }) => command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
  const press = async (key: string, windowsVirtualKeyCode: number) => {
    const keyData = { key, code: key, windowsVirtualKeyCode };
    await command("Input.dispatchKeyEvent", { ...keyData, type: "keyDown", ...(key === "Enter" ? { text: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { ...keyData, type: "keyUp" }, sessionId);
  };
  const freshSearch = async () => {
    await move({ x: 1, y: 1 });
    if (!await evaluate(`${dialog}.open`)) await click("[data-global-search-open]");
    await evaluate(typed(input, ""));
    await evaluate(typed(input, "dataset"));
    const pending = await hold.next('"query":"dataset"');
    assert.equal(await evaluate(`!!document.querySelector('${tool}') && !document.querySelector('${content}')`), true, "the tool is usable while content is outstanding");
    return pending;
  };
  const afterAnswer = async (pending: Held) => {
    const before = await evaluate<number>(reads);
    await hold.release(pending);
    await waitFor(`${reads} > ${before}`);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  };
  try {
    for (const intent of ["leave", "new words", "click", "keyboard"]) {
      const pending = await freshSearch();
      const point = await evaluate<{ x: number; y: number }>(`(() => {
        const row = document.querySelector('${tool}');
        window.aimedSearchRow = row;
        const rect = row.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await move(point);
      await afterAnswer(pending);
      assert.equal(await evaluate(`document.elementFromPoint(${point.x}, ${point.y})?.closest('${tool}') === window.aimedSearchRow && window.aimedSearchRow.getAttribute('aria-selected') === 'true'`), true, "the same node remains selected and under the pointer");
      assert.equal(await evaluate(`document.querySelector('${content}') === null`), true, "the late content waits");
      if (intent === "leave") {
        await move({ x: 1, y: 1 });
        await waitFor("document.querySelector('[data-global-search-hit]')?.classList.contains('is-content')");
      } else if (intent === "new words") {
        await evaluate(typed(input, "unrelatedterm"));
        assert.equal(await evaluate(`document.querySelector('${tool}, ${content}') === null`), true, "the old term disappears immediately");
        await hold.answer('"query":"unrelatedterm"');
        await waitFor("document.querySelector('.global-search-empty')");
      } else if (intent === "click") {
        for (const type of ["mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, sessionId);
        await waitFor(`!${dialog}.open && document.body.dataset.desktopSurface === 'dataset'`);
      } else {
        await press("ArrowDown", 40);
        await waitFor("document.querySelector('[data-global-search-hit]')?.matches('.is-content[aria-selected=true]')");
        await press("Enter", 13);
        await waitFor(`!${dialog}.open && document.querySelector('[data-artifact-detail] .artifact-detail h1')?.textContent.includes('${proof}')`, 15_000);
      }
    }

    const oldScope = await freshSearch();
    await click('[data-global-search-scope-option="personal"]');
    await afterAnswer(oldScope);
    assert.equal(await evaluate(`document.querySelector('${content}') === null`), true, "a previous scope's late response does not repopulate the list");
    await hold.answer('"scope":"personal"');
    await waitFor("document.querySelector('.global-search-empty')");
    assert.equal(await evaluate(`document.querySelector('${content}') === null`), true);
  } finally { await hold.close(); }
});

test("VUX-31: the search palette does not add a late page of the earlier words to the new hits", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, origin, projectId } = browser;
  await importPieces(browser, 25, (n) => `gammathree${n}`);
  await importPieces(browser, 1, () => "betatwo");
  await wide(browser);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click("[data-global-search-open]");
  await waitFor("document.querySelector('[data-global-search-dialog]').open");
  const titles = () => evaluate<string[]>("[...document.querySelectorAll('[data-global-search-hit].is-content .global-search-hit-title')].map((node) => node.textContent)");
  await evaluate(typed("[data-global-search]", "gammathree"));
  await waitFor("document.querySelectorAll('[data-global-search-hit].is-content').length >= 20 && !!document.querySelector('[data-global-search-more]')", 30_000);
  const hold = await holdReads(browser, ["*/api/search/query"]);
  try {
    await evaluate("document.querySelector('[data-global-search-more]').click()"); await hold.next('"cursor"');
    await evaluate(typed("[data-global-search]", "betatwo")); await hold.answer('"query":"betatwo"');
    await waitFor("[...document.querySelectorAll('[data-global-search-hit].is-content .global-search-hit-title')].every((node) => node.textContent.includes('betatwo')) && document.querySelectorAll('[data-global-search-hit].is-content').length > 0", 10_000);
    await hold.answer('"cursor"'); await pause(800);
    const now = await titles();
    assert.ok(now.length && now.every((title) => title.includes("betatwo")), "the late page of the earlier words is not added: " + JSON.stringify(now));
    assert.equal(hold.seen.length, 2, JSON.stringify(hold.seen));
  } finally { await hold.close(); }
});

// K3: the slash menu is the unified composer's now. The lists it draws from (capabilities, methods) are read once, when the
// person first comes to the input, not once per word typed; so a late answer has nothing later to overwrite. What is checked:
// one read each however much is typed while they are out, and once they are in "/" lists what they hold.
test("VUX-31: the Assistant's slash menu reads its lists once, however much is typed while they answer late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { evaluate, waitFor, navigate, command, sessionId, origin, projectId } = browser;
  await wide(browser);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("!!document.querySelector('[data-assistant-composer] .mw-composer__input')", 20_000);
  const input = "[data-assistant-composer] .mw-composer__input";
  const slash = `(() => { const input = document.querySelector(${JSON.stringify(input)}); input.focus(); input.value = '/'; input.setSelectionRange(1, 1); input.dispatchEvent(new InputEvent('input', { bubbles: true, data: '/', inputType: 'insertText' })); })()`;
  const menu = () => evaluate<{ hidden: boolean; commands: string[] }>("(() => { const pop = document.querySelector('[data-assistant-composer] [data-compose-menu]'); return { hidden: pop.hidden, commands: [...pop.querySelectorAll('[data-composer-command] .mw-menu__shortcut')].map((node) => node.textContent) }; })()");
  const hold = await holdReads(browser, ["*/api/assistant/capabilities", "*/api/assistant/methods"]);
  try {
    await evaluate(`document.querySelector(${JSON.stringify(input)}).focus()`);
    const first = await hold.next("/api/assistant/capabilities"), methods = await hold.next("/api/assistant/methods");
    await evaluate(typed(input, "/zzzzqq")); await evaluate(typed(input, "整理")); await evaluate(typed(input, ""));
    await pause(400);
    assert.equal(hold.seen.length, 2, "typing while the lists are out asks for nothing more: " + JSON.stringify(hold.seen));
    await hold.release(first); await hold.release(methods);
    await evaluate(slash);
    await waitFor("!document.querySelector('[data-assistant-composer] [data-compose-menu]').hidden && [...document.querySelectorAll('[data-assistant-composer] [data-compose-menu] [data-composer-command] .mw-menu__shortcut')].some((node) => node.textContent === '/用')", 10_000);
    const open = await menu();
    // A row is the command's name, what it does, and its `/word` where a shortcut stands (the menu as batch 11 drew it).
    assert.ok(open.commands.includes("/用"), "the late lists are in the menu once they came: " + JSON.stringify(open.commands));
    assert.equal(hold.seen.length, 2, JSON.stringify(hold.seen));
  } finally { await hold.close(); }
});

test("VUX-31: the side panel's file list does not add a late page to the list that was read again", { timeout: 300_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, origin, projectId } = browser;
  // One page of a file source is 500 entries.
  await importPieces(browser, 505, (n) => `旧资料${n}`);
  await wide(browser);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  // 07-1 S4b: the bar's side button is gone; the side opens from its current glyph in the titlebar.
  await click("[data-side-tabs] [data-side-tab][aria-selected=true]"); await click("[data-side-tab=files]");
  await waitFor("!!document.querySelector('[data-side-files-more]')", 30_000);
  const newRows = () => evaluate<number>("[...document.querySelectorAll('[data-side-file]')].filter((row) => row.textContent.includes('新资料')).length");
  // The page after the first is asked for, and the Host answers at once; the answer is held on its way to the page.
  const hold = await holdReads(browser, ["*/api/side/files/entries?*"], "Response");
  try {
    await evaluate("document.querySelector('[data-side-files-more]').click()"); const stale = await hold.next("cursor=");
    await importPieces(browser, 5, (n) => `新资料${n}`);
    await evaluate("document.querySelector('[data-side-files-action=refresh]').click()");
    // The list is read again in one request (N52); only the late page is kept back.
    for (const until = Date.now() + 20_000; await newRows() === 0; await pause(50)) {
      for (const one of hold.pending()) if (one !== stale) await hold.release(one);
      assert.ok(Date.now() < until, "the list was read again: " + JSON.stringify(hold.seen));
    }
    const before = await newRows();
    await hold.release(stale); await pause(800);
    assert.equal(await newRows(), before, "the late page does not take back the list that was read again");
    assert.ok(before > 0);
    assert.equal(hold.seen.filter((line) => line.includes("cursor=")).length, 1, "the page after the first was read once: " + JSON.stringify(hold.seen));
  } finally { await hold.close(); }
});

const civilToday = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; };

test("VUX-31: Jelly keeps what a command returned when the re-read after the Assistant's change answers late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, null); if (!browser) return;
  const { evaluate, waitFor } = await pluginFrameBrowser(t, browser, "jelly");
  const today = civilToday(), at = new Date().toISOString();
  const store = openJellyStore(browser.homeDirectory, browser.projectId!);
  try {
    store.write((rows) => { for (const [id, title] of [["late-a", "写周报"], ["late-b", "订会议室"]] as const) rows.insert("item", { id, title, kind: "task", category_id: "uncategorized", notes: "",
      start_date: today, end_date: today, start_time: null, end_time: null, time_zone: "Asia/Shanghai", reminder_minutes: null, completed_at: null, revision: 1, created_at: at, updated_at: at }); });
  } finally { store.close(); }
  await wide(browser); await openPlugin(browser, "jelly");
  await waitFor("!!document.querySelector('[data-jelly-page] [data-jelly-day]')", 20_000);
  await evaluate("document.querySelector('[data-jelly-mode=list]').click()");
  await waitFor("document.querySelectorAll('[data-jelly-toggle]').length === 2", 10_000);
  const done = () => evaluate<string[]>("[...document.querySelectorAll('.jelly-row[data-done] .jelly-row-open .jelly-cut')].map((node) => node.textContent)");
  // Every Jelly read and write is one action call on the same address: the Host answers each at once, and the answers are held on their way to the page.
  const hold = await holdReads(browser, ["*/api/host/plugin-page-actions"], "Response");
  try {
    // The Assistant adds an item for another day: Jelly's change notice makes the open calendar read again.
    assert.ok(browser.localHost);
    await browser.localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: browser.projectId! })).invoke(
      { actor_id: "assistant", project_id: browser.projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [...jellyActions.createItem.action.permissions] },
      jellyActions.createItem, { item: { title: "下个月的事", start_date: "2099-01-01" } });
    const stale = await hold.next("jelly.calendar.list");
    /** Lets every held answer but the stale read through until `ready` holds. */
    const until = async (ready: string) => {
      for (const end = Date.now() + 10_000; !(await evaluate<boolean>(ready)); await pause(50)) {
        for (const one of hold.pending()) if (one !== stale) await hold.release(one);
        assert.ok(Date.now() < end, `${ready}; seen ${JSON.stringify(hold.seen)}`);
      }
    };
    // The person ticks an item meanwhile: the command and the read after it are the newer calendar.
    await evaluate("document.querySelector('[data-jelly-toggle=late-a]').click()");
    await until("document.querySelectorAll('.jelly-row[data-done]').length === 1");
    assert.deepEqual(await done(), ["写周报"]);
    const seen = hold.seen.length;
    await hold.release(stale); await pause(800);
    assert.deepEqual(await done(), ["写周报"], "the earlier read's late answer does not take the tick back");
    assert.equal(hold.seen.length, seen, "the late answer started nothing more: " + JSON.stringify(hold.seen.slice(seen)));
    // The next command carries the newer revision, so it is accepted rather than turned away as a conflict.
    await evaluate("document.querySelector('[data-jelly-toggle=late-b]').click()");
    await until("document.querySelectorAll('.jelly-row[data-done]').length === 2");
    assert.deepEqual((await done()).sort(), ["写周报", "订会议室"]);
  } finally { await hold.close(); }
});

/** Todo with an organize result of three candidates waiting in 整理结果, opened on that view. */
async function openTodoReview(t: Parameters<typeof openGoalBrowser>[0]) {
  const answer = JSON.stringify({ candidates: [
    { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true }, due: { date: null, time: null, phrase: null }, evidence: [{ material: 1, excerpt: "请周五前发新版方案" }] },
    { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, phrase: null }, waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    { ref: "c3", kind: "suggestion", title: "今天催小李确认预算", why: "预算确认影响周五交付", owner: { who: "你", stated: false }, due: { date: null, phrase: null }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
  ], reference_only: [] });
  const browser = await openGoalBrowser(t, true, undefined, async () => answer); if (!browser) return null;
  const frame = await pluginFrameBrowser(t, browser, "todo");
  await browser.localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: browser.projectId! })).invoke({ actor_id: "assistant", project_id: browser.projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [...TODO_ACTION_PERMISSIONS] }, todoOrganizeActions.extract,
    { title: "整理：张总的邮件", materials: [{ title: "张总：新版方案", text: "小王你好，请周五前发新版方案，预算等小李确认。" }] });
  await wide(browser); await openPlugin(browser, "todo");
  await frame.waitFor("!document.querySelector('[data-todo-view=review]').hidden", 20_000);
  await frame.evaluate("document.querySelector('[data-todo-view=review]').click()");
  await frame.waitFor("document.querySelectorAll('[data-todo-candidate]').length === 3", 10_000);
  return { browser, ...frame };
}

test("VUX-31: Todo's organize results keep the decision made when an earlier read of them answers late", { timeout: 120_000 }, async (t) => {
  const page = await openTodoReview(t); if (!page) return;
  const { browser, evaluate, waitFor } = page;
  const pending = () => evaluate<number>("document.querySelectorAll('[data-todo-candidate-ignore]').length");
  const hold = await holdReads(browser, ["*e09bb1cc-e709-492a-a1f8-b27ed89514c8/organize"], "Response");
  try {
    // A read of the results begins (the page was shown again); its answer is the results before any decision.
    await showAgain(browser);
    const stale = await hold.next("e09bb1cc-e709-492a-a1f8-b27ed89514c8/organize");
    await evaluate("document.querySelector('[data-todo-candidate-ignore]').click()");
    // Ignoring reads the results again, and that answer is the one that shows the decision.
    const [, fresh] = await hold.every("e09bb1cc-e709-492a-a1f8-b27ed89514c8/organize", 2);
    await hold.release(fresh!);
    await waitFor("document.querySelectorAll('[data-todo-candidate-ignore]').length === 2", 10_000);
    await hold.release(stale); await pause(800);
    assert.equal(await pending(), 2, "the earlier read's late answer does not bring the ignored candidate back");
    assert.equal(hold.seen.length, 2, JSON.stringify(hold.seen));
  } finally { await hold.close(); }
});

test("VUX-31: Todo's reminders keep the one just acknowledged when an earlier read answers late", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { evaluate, waitFor } = await pluginFrameBrowser(t, browser, "todo");
  const everything = { projectId: browser.projectId, projectIds: [], actor: "user" as const, actorId: "test" };
  const store = openTodoStore(browser.homeDirectory, undefined, browser.projectId!);
  try { for (const title of ["交报销单", "给妈妈打电话"]) store.create({ title, remind_at: new Date(Date.now() - 5 * 60_000).toISOString() }, everything); } finally { store.close(); }
  await wide(browser); await openPlugin(browser, "todo");
  await waitFor("document.querySelectorAll('[data-todo-reminder]').length === 2", 20_000);
  const hold = await holdReads(browser, ["*e09bb1cc-e709-492a-a1f8-b27ed89514c8/reminders"], "Response");
  try {
    await showAgain(browser);
    const stale = await hold.next("e09bb1cc-e709-492a-a1f8-b27ed89514c8/reminders");
    await evaluate("document.querySelector('[data-todo-reminder-ack]').click()");
    const [, fresh] = await hold.every("e09bb1cc-e709-492a-a1f8-b27ed89514c8/reminders", 2);
    await hold.release(fresh!);
    await waitFor("document.querySelectorAll('[data-todo-reminder]').length === 1", 10_000);
    await hold.release(stale); await pause(800);
    assert.equal(await evaluate("document.querySelectorAll('[data-todo-reminder]').length"), 1, "the earlier read's late answer does not bring the acknowledged reminder back");
  } finally { await hold.close(); }
});
