import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fromProjectConnection } from "@molis-ai/molis-work-plugin-feed/store";
import { FeedAttachments } from "@molis-ai/molis-work-plugin-feed";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { feedDatabaseOf } from "./fixtures/feed-assembly.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { gitEditor } from "./fixtures/git-edit-drafts.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openDatasetStore, openLingguangStore, openPagesStore, openPptStore, openRiskDatabase, openTodoStore } from "./fixtures/plugin-home-stores.js";
import { hold, pageRead } from "./fixtures/plugin-press.js";
import { selectMatter } from "./fixtures/workbench-bar.js";

// The browser sends a click only when a press and its release reach the same element. Each case holds the mouse down on a row while
// the list is read again: nothing is drawn under the press, the release opens that row, and what is new is listed after it.

const chrome = sharedGoalChrome();
type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type Frame = Awaited<ReturnType<typeof pluginFrameBrowser>>;

interface Pressed {
  readonly plugin: string;
  readonly row: string;
  /** True in the page once the pressed row's own item is open. */
  readonly opened: string;
  /** True in the page once what was added is listed. */
  readonly listed: string;
  /** Where the page shows the list or the open item, never both: what leads back to the list. */
  readonly back?: string;
  /** The page reads through its plugin's actions, not its routes. */
  readonly actions?: true;
  add(): unknown;
}
async function pressWhileRead(t: TestContext, browser: Browser, frame: Frame, { plugin, row, opened, listed, back, actions, add }: Pressed): Promise<void> {
  await frame.waitFor(`document.querySelector(${JSON.stringify(row)})?.checkVisibility()`);
  const release = await hold(browser, frame, row), read = pageRead(t, browser, plugin, { actions });
  await add();
  notifyPluginPage(browser, plugin);
  await read();
  assert.equal(await frame.evaluate(listed), false, "nothing is drawn again under the press");
  await release();
  await frame.waitFor(opened);
  if (back) await frame.click(back);
  await frame.waitFor(listed);
}

const FIRST = "先来的这一条", SECOND = "后来的那一条";
const has = (list: string, text = SECOND) => `document.querySelector('${list}').textContent.includes(${JSON.stringify(text)})`;
const reads = (title: string, text = FIRST) => `(node => node.checkVisibility() && (node.value ?? node.textContent) === ${JSON.stringify(text)})(document.querySelector('${title}'))`;

async function openPlugin(t: TestContext, name: string) {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome });
  if (!browser) return null;
  const plugin = builtinPluginUuid(name), project = browser.projectId!;
  const enter = async (): Promise<Frame> => {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${project}/?openPlugin=${plugin}` }, browser.sessionId));
    await browser.surfaceReady(plugin);
    return pluginFrameBrowser(t, browser, plugin);
  };
  return { browser, plugin, project, home: browser.homeDirectory, enter };
}

/** One write to a plugin's library, the way another page or a tool leaves it there. */
const written = <S extends { close(): void }, T>(store: S, write: (store: S) => T): T => { try { return write(store); } finally { store.close(); } };

const SIMPLE: readonly { name: string; title: string; attr: string; list: string; heading: string; create(home: string, project: string, title: string): { id: string } }[] = [
  { name: "ppt", title: "a deck", attr: "data-ppt-id", list: "[data-ppt-rows]", heading: "[data-ppt-editor-title]",
    create: (home, project, title) => written(openPptStore(home, project), store => store.create({ title })) },
  { name: "dataset", title: "a table", attr: "data-dataset-id", list: "[data-dataset-rows]", heading: "[data-dataset-editor-title]",
    create: (home, project, title) => written(openDatasetStore(home, project), store => store.create({ title })) },
  { name: "lingguang", title: "a spark", attr: "data-lingguang-id", list: "[data-lingguang-rows]", heading: "[data-lingguang-editor-title]",
    create: (home, project, title) => written(openLingguangStore(home, project), store => store.create({ title, body: "想到的事" })) },
  { name: "pages", title: "a document", attr: "data-page-id", list: "[data-pages-rows]", heading: "[data-pages-editor-title]",
    create: (home, project, title) => written(openPagesStore(home, project), store => store.create({ title })) },
];
for (const { name, title, attr, list, heading, create } of SIMPLE) {
  test(`${title} pressed in the ${name} list while the list is read again opens, and what is new is listed after it`, { timeout: 90_000 }, async t => {
    const page = await openPlugin(t, name); if (!page) return;
    const { browser, plugin, project, home } = page, first = create(home, project, FIRST);
    await pressWhileRead(t, browser, await page.enter(), {
      plugin, row: `button[${attr}="${first.id}"]`, opened: reads(heading), listed: has(list), add: () => create(home, project, SECOND),
    });
  });
}

test("a material pressed in the Cognia library while it is read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "cognia"); if (!page) return;
  const { browser, plugin, project } = page;
  const create = async (title: string) => (await browser.web.post<{ material: { id: string } }>(`/projects/${project}/api/plugins/${plugin}/library/materials`, { title, body: "一段笔记" })).material;
  const first = await create(FIRST);
  await pressWhileRead(t, browser, await page.enter(), {
    plugin, row: `[data-cognia-id="${first.id}"]`, opened: reads("[data-cognia-heading]"), listed: has("[data-cognia-rows]"), add: () => create(SECOND),
  });
});

test("an issue pressed in the list while the list is read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "issues"); if (!page) return;
  const { browser, plugin, project } = page;
  const create = (title: string) => browser.web.post<{ id: string }>(`/projects/${project}/api/plugins/${plugin}/create`, { type: "bug", title, description: "一段经过" });
  const first = await create(FIRST);
  await pressWhileRead(t, browser, await page.enter(), {
    plugin, row: `button[data-issue-id="${first.id}"]`, opened: reads("[data-issue-title]"), listed: has("[data-issue-list]"), add: () => create(SECOND),
  });
});

test("a workflow pressed in the list while the list is read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "workflows"); if (!page) return;
  const { browser, plugin, project } = page;
  const create = async (title: string) => (await browser.web.post<{ workflow: { workflow_id: string } }>(`/projects/${project}/api/plugins/${plugin}/workflows`, { title, steps: [] })).workflow;
  const first = await create(FIRST);
  await pressWhileRead(t, browser, await page.enter(), {
    plugin, row: `[data-wf-open="${first.workflow_id}"]`, opened: reads("[data-wf-title]"), listed: has("[data-wf-list]"), add: () => create(SECOND),
  });
});

test("a risk pressed in the overview while the overview is read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "risk"); if (!page) return;
  const { browser, plugin, project, home } = page;
  const create = (id: string, title: string) => written(openRiskDatabase(home, project), db => {
    const at = new Date().toISOString();
    db.prepare(`INSERT INTO risk_items (risk_id,title,statement,impact,likelihood,treatment,owner_name,status,revision,created_by,created_at,updated_at,closed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, title, "可能发生的事", "high", "medium", "", null, "open", 1, "local-person", at, at, null);
  });
  create("r-first", FIRST);
  await pressWhileRead(t, browser, await page.enter(), {
    plugin, actions: true, row: '[data-risk-id="r-first"]', opened: `!!document.querySelector('.rk-two') && ${has("[data-risk-body]", FIRST)}`, back: "[data-rk-act=back]",
    listed: has("[data-risk-body]"), add: () => create("r-second", SECOND),
  });
});

const access = { actor: "user" as const, actorId: "test" };
const addTodo = (home: string, project: string, title: string) =>
  written(openTodoStore(home, undefined, project), store => store.inTransaction(() => store.create({ title }, access).item));

test("a todo pressed in the list while the list is read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "todo"); if (!page) return;
  const { browser, plugin, project, home } = page, first = addTodo(home, project, FIRST);
  await pressWhileRead(t, browser, await page.enter(), {
    plugin, row: `[data-todo-id="${first.id}"]`, opened: reads('[data-todo-field="title"]'), listed: has("[data-todo-rows]"), add: () => addTodo(home, project, SECOND),
  });
});

test("a todo pressed while the one ticked above it leaves the list opens, and the ticked one leaves after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "todo"); if (!page) return;
  const { browser, project, home } = page;
  for (const title of [FIRST, SECOND]) addTodo(home, project, title);
  const frame = await page.enter();
  await frame.waitFor("document.querySelectorAll('[data-todo-row]').length === 2");
  const [above, below] = await frame.evaluate<{ id: string; title: string }[]>("[...document.querySelectorAll('[data-todo-row]')].map(row => ({ id: row.dataset.todoRow, title: row.querySelector('.todo-title').textContent }))");
  // Todo's answer to the tick waits until the other row is held.
  await frame.evaluate(`{
    const send = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const answer = await send(url, init);
      if (String(url).split('?')[0].endsWith('/status')) await new Promise(resolve => window.answerTick = resolve);
      return answer;
    }, send);
  }`);
  await frame.click(`[data-todo-done="${above!.id}"]`);
  await frame.waitFor("typeof window.answerTick === 'function'");
  const release = await hold(browser, frame, `[data-todo-id="${below!.id}"]`);
  await frame.evaluate(`(() => {
    const still = document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.stepOutReady = still;
    if (!still) {
      const orig = window.setTimeout;
      window.setTimeout = function (fn, ms, ...args) {
        if (typeof ms === "number" && ms >= 100 && ms <= 500) {
          window.setTimeout = orig;
          return orig.call(this, (...a) => { fn(...a); queueMicrotask(() => { window.stepOutReady = true; }); }, ms, ...args);
        }
        return orig.call(this, fn, ms, ...args);
      };
    }
    window.answerTick();
  })()`);
  await frame.waitFor("window.stepOutReady === true");
  await frame.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const ticked = `!!document.querySelector('[data-todo-row="${above!.id}"]')`;
  assert.equal(await frame.evaluate(ticked), true, "no row moves from under the press");
  await release();
  await frame.waitFor(reads('[data-todo-field="title"]', below!.title));
  await frame.waitFor(`!${ticked}`);
});

test("a changed file pressed in Git while a file above it changes too opens, and the new one is listed after it", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root } = ctx, group = "[data-git-group=changes]";
  await writeFile(join(root, "two.txt"), "changed two\n");
  await frame.click("[data-git-refresh]");
  await frame.waitFor(has(group, "two.txt"), 30_000);
  await ctx.show();
  await pressWhileRead(t, browser, frame, {
    plugin: builtinPluginUuid("git"), row: `${group} [data-git-path]`, opened: reads("[data-git-title]", "two.txt"), listed: has(group, "one.txt"),
    add: () => writeFile(join(root, "one.txt"), "changed one\n"),
  });
});

test("a button of the open mail pressed while the mail is read again does what it says, and the new mail is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "feed"); if (!page) return;
  const { browser, plugin, project } = page, { db } = browser.store;
  const feed = createLocalFeedApplication(db, undefined, project), source = feed.sources.upsert({ ...accountSourceRecord("gmail", { status: "active" }), project_id: project });
  const arrive = (id: string, title: string) => feed.ingestItem({ source, externalId: `${source.source_id}:${id}`, title, summary: "请看附件", body: "请看附件", author: "陈默", kind: "message",
    occurredAt: new Date().toISOString(), attention: false, url: `https://mail.google.com/mail/u/0/#all/${id}`, signal: { signal_id: id, revision: 1 },
    attachments: [{ attachment_id: "1", name: "布景清单.txt", media_type: "text/plain", byte_length: 2_048 }] }).item.item_id;
  const first = arrive("one", FIRST), entry = `[data-feed-item-id="${first}"][data-feed-entry-id]`, ask = "[data-feed-attachment] [data-feed-attachment-action=ask]";
  new FeedAttachments({ feed, projectId: project, sql: fromProjectConnection(feedDatabaseOf(db, project)), files: undefined, connector: undefined, materials: undefined }).views(feed.getFeedItem(project, first));
  const frame = await page.enter();
  await frame.waitFor(`document.querySelector('${entry}')?.checkVisibility()`, 30_000);
  await frame.click(entry);
  await frame.waitFor(`document.querySelector('${ask}')?.checkVisibility()`);
  const listed = `[...document.querySelectorAll('[data-feed-entry-id]')].some(row => row.textContent.includes(${JSON.stringify(SECOND)}))`;
  // Opening a mail marks it read, and the page is read again for that: this one may still be waiting for the release.
  const release = await hold(browser, frame, ask), read = pageRead(t, browser, plugin, { some: false });
  arrive("two", SECOND);
  notifyPluginPage(browser, plugin);
  await read();
  assert.equal(await frame.evaluate(listed), false, "nothing is drawn again under the press");
  await release();
  await browser.waitFor("document.body.innerText.includes('引用：布景清单.txt')", 15_000);
  await frame.waitFor(listed);
});

/** The mouse held down on something of the workbench itself, outside any plugin's page. */
async function holdShell(browser: Browser, selector: string): Promise<() => Promise<unknown>> {
  await browser.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`);
  const at = { ...await browser.evaluate<{ x: number; y: number }>(`(async () => {
    for (let last = ''; ; ) {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(), now = [box.x, box.y].join();
      if (now === last) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      last = now;
    }
  })()`), button: "left", clickCount: 1 };
  await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, browser.sessionId);
  return () => browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, browser.sessionId);
}

test("a document pressed in the workbench's directory while its rows are read again opens, and what is new is listed after it", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "pages"); if (!page) return;
  const { browser, plugin, project, home } = page, first = written(openPagesStore(home, project), store => store.create({ title: FIRST }));
  await page.enter();
  const list = "[data-directory-list]", row = `${list} [data-directory-row="${first.id}"]`;
  if (!await browser.evaluate(`Boolean(document.querySelector('${list}')?.checkVisibility())`)) await browser.click("[data-directory-toggle]");
  const release = await holdShell(browser, row);
  const read = new Promise<void>(resolve => {
    const watch: Parameters<typeof browser.server.on>[1] = (request: { url?: string }, response: { on(event: "close", listener: () => void): void }) => {
      if (request.url?.endsWith("/api/directory/list")) response.on("close", resolve);
    };
    browser.server.on("request", watch);
    t.after(() => { browser.server.off("request", watch); });
  });
  written(openPagesStore(home, project), store => store.create({ title: SECOND }));
  notifyPluginPage(browser, plugin);
  await read;
  await browser.evaluate("new Promise(done => setTimeout(done, 300))");
  assert.equal(await browser.evaluate(has(list)), false, "nothing is drawn again under the press");
  await release();
  await browser.waitFor(`document.querySelector('[data-tab-kind="item"][aria-current]')?.textContent.includes(${JSON.stringify(FIRST)})`);
  await browser.waitFor(has(list));
});

test("a button of a matter's page pressed while the matters are read again does what it says", { timeout: 90_000 }, async t => {
  const page = await openPlugin(t, "pages"); if (!page) return;
  const { browser, project } = page, matters = `/projects/${project}/api/mainline/items/`;
  const { item: { item_id: id } } = await browser.web.post<{ item: { item_id: string } }>(matters + "create", { name: FIRST });
  await page.enter();
  await selectMatter(browser, id, FIRST);
  const menu = `[data-stop=now] [data-mt-menu="${id}"]`, named = `document.querySelector('[data-stop=now] .mt-title')?.textContent.includes(${JSON.stringify(SECOND)}) === true`;
  await browser.waitFor(`document.querySelector('${menu}')?.checkVisibility() && !!document.querySelector('[data-mt-ask="${id}"]')`);
  const release = await holdShell(browser, menu);
  await browser.web.post(matters + "rename", { item_id: id, name: SECOND });
  await browser.evaluate("new Promise(done => { document.addEventListener('molis-work:work-item-changed', () => setTimeout(done, 300), { once: true }); document.dispatchEvent(new Event('molis-work:plugins-changed')); })");
  assert.equal(await browser.evaluate(named), false, "nothing is drawn again under the press");
  await release();
  await browser.waitFor("!!document.querySelector('[data-choice]')");
  await browser.waitFor(named);
  await browser.evaluate("[...document.querySelectorAll('[data-choice]')].find(one => one.textContent.startsWith(t.text('workbench.mainline.remove-item'))).click()");
  await browser.waitFor("document.querySelector('.placement-toast .mw-toast__action')?.checkVisibility()");
  const { mainline } = await browser.web.post<{ mainline: { items: { item_id: string }[] } }>(matters + "view", {});
  assert.equal(mainline.items.some(one => one.item_id === id), false, "the matter is taken off");
});
