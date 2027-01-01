import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AttentionDispositions } from "@molis-ai/molis-work-service-attention";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { observePageRefresh, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// One Chrome for the file; each test still gets its own Home and browser context (#2459).
const chrome = sharedGoalChrome();

test("Recent shows an Inbox title once and keeps a distinct summary", { timeout: 60_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "inbox"], chrome });
  if (!b) return;
  const feed = createLocalFeedApplication(b.store.db);
  const { source } = await createLocalFeedSourceService(b.store.db, b.projectId!).register({
    kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "example-news" },
  });
  const quote = "周五前确认第二版报价", terms = "报价说明", detail = "单价已含运费";
  for (const [externalId, title, summary] of [["quote", quote, quote], ["terms", terms, detail]] as const) {
    const { item } = feed.ingestItem({ source, externalId, title, summary, body: null, occurredAt: new Date().toISOString(), attention: false });
    feed.ensureInboxEntryForFeedItem(b.projectId!, item.item_id, "manual");
  }
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  const row = (title: string) => `[...document.querySelectorAll('[data-home-recent]')].find(el => el.innerText.includes(${JSON.stringify(title)}))`;
  await b.waitFor(`!!(${row(quote)} && ${row(terms)})`);
  assert.equal((await b.evaluate<string>(`${row(quote)}.innerText`)).split(quote).length - 1, 1);
  assert.ok((await b.evaluate<string>(`${row(terms)}.innerText`)).includes(detail));
});

test("BL-003 opening the receipt for an Inbox task names its tab from the created item and retains its source", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "inbox", "todo"], chrome });
  if (!b) return;
  const { store, projectId, command, sessionId, origin } = b;
  const feed = createLocalFeedApplication(store.db);
  const { source } = await createLocalFeedSourceService(store.db, projectId!).register({
    kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "example-news" },
  });
  const title = "周五前确认第二版报价";
  const { item } = feed.ingestItem({ source, externalId: "quote", title, summary: title, body: null, occurredAt: new Date().toISOString(), attention: false });
  feed.ensureInboxEntryForFeedItem(projectId!, item.item_id, "manual");
  const inboxId = builtinPluginUuid("inbox"), inbox = await pluginFrameBrowser(t, b, inboxId);
  const todo = await pluginFrameBrowser(t, b, builtinPluginUuid("todo"));
  const url = origin + "/projects/" + projectId + "/?openPlugin=" + inboxId;
  await b.setViewport(780, 493);
  await b.navigate(() => command("Page.navigate", { url }, sessionId));
  await inbox.waitFor("document.querySelector('[data-inbox-row]')?.checkVisibility()");
  await inbox.click("[data-inbox-row]");
  const make = "[data-inbox-detail] [data-context-intake=todo]";
  await inbox.waitFor(`document.querySelector('${make}')?.checkVisibility()`);
  // The title is the entire brief here. The owner's card is available on demand without repeating the title in the preview.
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-detail] details').open"), false);
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-detail] .inbox-summary')"), null);
  // The workbench draws the card outside the frame. It must stay inside the message scroller and leave the actions above it clickable.
  const checkOriginal = async () => {
    if (!await inbox.evaluate("document.querySelector('[data-inbox-detail] details').open")) {
      await inbox.click("[data-inbox-detail] summary");
    }
    await inbox.waitFor("document.querySelector('[data-inbox-origin-slot]')?.getBoundingClientRect().height > 0");
    const edge = await inbox.evaluate<{ top: number; bottom: number }>("document.querySelector('.inbox-scroll').getBoundingClientRect().toJSON()");
    await b.waitFor(`(() => {
      const frame = document.querySelector('iframe[data-plugin-frame="${inboxId}"]');
      const card = document.querySelector('[data-framed-area]:has(.surface-slot-body)');
      const holder = card?.getBoundingClientRect(), content = card?.firstElementChild?.getBoundingClientRect();
      if (!frame || !holder?.height || !content?.height || !card.innerText.includes(${JSON.stringify(title)})) return false;
      const start = frame.getBoundingClientRect().top + frame.clientTop;
      return Math.abs(holder.top - Math.max(start + ${edge.top}, content.top)) <= 1
        && Math.abs(holder.bottom - Math.min(start + ${edge.bottom}, content.bottom)) <= 1;
    })()`);
    const why = ".surface-slot-body [data-surface-correction-reason]";
    assert.ok(await b.evaluate(`document.querySelector('${why} p')?.innerText.trim()`), "show why the source is here");
    assert.equal(await b.evaluate(`!!document.querySelector('${why} small')`), false, "no settings notice on an unchanged reference");
  };
  await checkOriginal();
  await inbox.click(make);
  const open = ".placement-toast .mw-toast__action--primary";
  await b.waitFor(`document.querySelector('${open}')?.checkVisibility()`);
  await b.click(open);
  await todo.waitFor(`document.querySelector('[data-todo-stage-workspace]')?.innerText.includes(${JSON.stringify(title)})`);
  const label = "document.querySelector('[data-tab-kind=item][aria-current] .tab-item-trigger')?.ariaLabel";
  assert.equal(await b.evaluate(label), title);
  await todo.waitFor("document.querySelector('[data-todo-sources] button')?.checkVisibility()");
  await todo.click("[data-todo-sources] button");
  await inbox.waitFor(`document.querySelector('${make}')?.checkVisibility()`);
  assert.equal(await b.evaluate(label), title);
  await b.setViewport(1280, 900);
  await inbox.waitFor("innerHeight > 493");
  await checkOriginal();
  const original = await pluginFrameBrowser(t, b, builtinPluginUuid("feed"));
  await inbox.click("[data-inbox-detail] [data-inbox-open-feed]");
  await original.waitFor(`document.querySelector('[data-feed-detail="${item.item_id}"] h1')?.checkVisibility()`);
  assert.equal(await b.evaluate(label), title, "opening the original names the new tab after the message");
});

test("Inbox can recreate a task after its creation is undone in the task history", { timeout: 150_000 }, async t => {
  const project = await inboxProject(t, ["todo"]);
  if (!project) return;
  const { b, keys, inboxId, seeded } = project;
  const { origin, projectId, sessionId, command } = b;
  const inbox = await pluginFrameBrowser(t, b, inboxId);
  const todo = await pluginFrameBrowser(t, b, builtinPluginUuid("todo"));
  const title = seeded[0]![0], key = keys.get(title)!.key;
  const row = `[data-inbox-row][data-inbox-entry-key="${key}"]`;
  const control = `[data-inbox-detail="${key}"] [data-context-intake=todo]`;
  const tasks = () => {
    const store = openTodoStore(b.homeDirectory, undefined, projectId!);
    try { return store.list({ actor: "user", actorId: "test" }).filter(item => item.title === title).map(item => item.id); }
    finally { store.close(); }
  };
  const openList = async () => {
    await b.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${inboxId}` }, sessionId));
    await inbox.waitFor("document.querySelector('[data-inbox-view=open]')?.checkVisibility()");
  };
  const returnToInbox = async () => {
    await openList();
    await inbox.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
    await inbox.click(row);
    await inbox.waitFor(`document.querySelector('${control} [data-context-create]')?.checkVisibility()`);
  };
  const create = async () => {
    await inbox.click(control);
    await inbox.waitFor(`document.querySelector('${control} [data-context-created]')?.checkVisibility()`);
    const ids = tasks();
    assert.equal(ids.length, 1);
    return ids[0];
  };
  await returnToInbox();
  const first = await create();
  await inbox.click(control);
  await todo.waitFor("document.querySelector('[data-todo-history-fold]')?.checkVisibility()");
  assert.deepEqual(tasks(), [first], "viewing opens the original task");
  await todo.click("[data-todo-history-fold] > summary");
  await todo.click("[data-todo-revert]");
  await todo.waitFor("document.querySelector('[data-todo-stage-workspace]').hidden");
  assert.deepEqual(tasks(), []);
  await returnToInbox();
  assert.deepEqual(tasks(), [], "reloading the source never recreates it");
  const second = await create();
  assert.notEqual(second, first);

  // Handling the source must not turn a narrow menu into a way to create a second task.
  await inbox.click(`[data-inbox-detail="${key}"] [data-inbox-action=done]`);
  await inbox.waitFor(`document.querySelector('${row}')?.dataset.inboxStatus === 'done'`);
  await b.setViewport(390, 844);
  await openList();
  await inbox.click("[data-inbox-view=done]");
  const showMore = async (entry: string) => {
    await inbox.click(`[data-inbox-row][data-inbox-entry-key="${entry}"] .inbox-title`);
    await inbox.click(`[data-inbox-detail="${entry}"] [data-inbox-more]`);
    await inbox.waitFor("document.querySelector('[data-inbox-overflow]:popover-open [data-inbox-original-choice]')?.checkVisibility()");
  };
  const [other] = seeded.find(([, status]) => status === "done")!;
  await showMore(keys.get(other)!.key);
  await inbox.waitFor("document.activeElement?.hasAttribute('data-inbox-original-choice')");
  assert.equal(await inbox.evaluate("document.querySelector('[data-inbox-overflow]:popover-open [data-context-intake]')?.checkVisibility() ?? false"), false);
  await inbox.click("[data-inbox-detail]:not([hidden]) [data-inbox-collapse]");
  await showMore(key);
  await inbox.waitFor(`document.querySelector('${control} [data-context-created]')?.checkVisibility()`);
  await inbox.click(control);
  await todo.waitFor("document.querySelector('[data-todo-history-fold]')?.checkVisibility()");
  assert.deepEqual(tasks(), [second]);
});

test("91B-2 Inbox: views and search share their counts, the list picks by keyboard, handling takes effect at once with undo, the reading page moves on, and a refused write leaves it as it was", { timeout: 150_000 }, async t => {
  const project = await inboxProject(t);
  if (!project) return;
  const { b, keys, seeded, inboxId } = project;
  b.observePageClient(inboxId, observePageRefresh);
  const { command, sessionId, origin, projectId, store } = b;
  /** The person's handling, as the platform records it (the owner's own row is not written). */
  const handled = (title: string) => { const entry = keys.get(title)!; return new AttentionDispositions(store.db).get(projectId!, entry.owner, entry.id)?.status ?? "open"; };
  const { click, evaluate, waitFor, frameCommand } = await pluginFrameBrowser(t, b, inboxId);
  const press = async (key: string, code: string, keyCode: number, modifiers = 0) => {
    await command("Input.dispatchKeyEvent", { type: key === "Enter" ? "keyDown" : "rawKeyDown", modifiers, key, code, windowsVirtualKeyCode: keyCode, ...(key === "Enter" ? { text: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: keyCode }, sessionId);
  };
  const shownTitles = () => evaluate<string[]>("[...document.querySelectorAll('[data-inbox-row]')].filter(row => !row.hidden).map(row => row.dataset.frameAssetTitle)");
  const counts = () => evaluate<string>("[...document.querySelectorAll('[data-inbox-view]')].map(button => button.textContent.trim()).join(' ')");
  const focused = () => evaluate<string>("(document.activeElement?.closest('[data-inbox-row]')?.dataset.frameAssetTitle ?? '') + (document.activeElement?.matches('[data-inbox-done]') ? ' ✓' : '')");
  const search = (value: string) => evaluate(`(() => { const field = document.querySelector('[data-inbox-search]'); field.focus(); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const openDetail = (title: string) => `document.querySelector('[data-inbox-detail="${keys.get(title)!.key}"]:not([hidden])')?.checkVisibility()`;
  const toast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
  /** The workbench's toast says it, with 撤销; the pointer rests on it so it stays while the page is checked (it pauses under the pointer). */
  const toastSays = async (words: string) => {
    await b.waitFor(`${toast}?.classList.contains('is-visible') && ${toast}.textContent.includes(${JSON.stringify(words)}) && ${toast}.querySelector('[data-toast-action]')`, 10_000);
    const at = await b.evaluate<{ x: number; y: number }>(`(() => { const box = ${toast}.getBoundingClientRect(); return { x: box.x + 8, y: box.y + box.height / 2 }; })()`);
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }, sessionId);
  };

  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${inboxId}` }, sessionId));
  await waitFor("document.querySelectorAll('[data-inbox-row]').length === 6");
  // Added in one moment, the entries keep Inbox's own order; the checks follow the order on the page.
  const order = await shownTitles();
  const [first, second] = order;

  // 「待处理」 by default; every view says how many it holds; one list box, one Tab stop.
  assert.deepEqual([...order].sort(), seeded.filter(([, status]) => status === "open").map(([title]) => title).sort());
  assert.equal(await counts(), "待处理4 已处理1 已忽略1 全部6");
  assert.deepEqual(await evaluate("[document.querySelector('[data-inbox-rows]').getAttribute('role'), document.querySelector('[data-inbox-rows]').getAttribute('aria-multiselectable')]"), ["listbox", "true"]);
  await waitFor("[...document.querySelectorAll('[data-inbox-row]')].filter(row => !row.hidden && row.tabIndex === 0).length === 1");

  // A search counts in every view; finding nothing here says where it is and goes there.
  await search("发票");
  await waitFor("!document.querySelector('[data-inbox-empty]').hidden");
  assert.equal(await counts(), "待处理0 已处理1 已忽略0 全部1");
  assert.deepEqual(await evaluate("['[data-inbox-empty-title]', '[data-inbox-empty-text]', '[data-inbox-empty-go]'].map(selector => document.querySelector(selector).textContent)"),
    ["「待处理」里没有「发票」", "「已处理」里有 1 条。", "查看「已处理」中的 1 条"]);
  assert.equal(await evaluate("document.querySelector('[data-inbox-search-clear]').hidden"), false);
  assert.ok(await evaluate("document.querySelector('[data-inbox-empty-go]')?.checkVisibility()"));
  await click("[data-inbox-empty-go]");
  await waitFor("document.querySelector('[data-inbox-view=done]').getAttribute('aria-pressed') === 'true' && document.querySelector('[data-inbox-empty]').hidden");
  assert.deepEqual(await shownTitles(), ["发票抬头变更通知"]);
  assert.equal(await evaluate("[...document.querySelectorAll('[data-inbox-row]')].filter(row => !row.hidden).every(row => row.hasAttribute('data-dimmed'))"), true);
  await search("");
  await click("[data-inbox-view=open]");
  await waitFor(`document.querySelectorAll('[data-inbox-row]:not([hidden])').length === 4`);

  // In explicit multi-select, a plain click picks a row. Select all stays within this search and clearing writes nothing.
  await click("[data-inbox-multi]");
  await click("[data-inbox-row]:not([hidden]) .inbox-title");
  const picked = () => evaluate<string[]>("[...document.querySelectorAll('[data-inbox-row][aria-selected=true]')].map(row => row.dataset.frameAssetTitle)");
  assert.deepEqual(await picked(), [first]);
  assert.equal(await evaluate("document.querySelector('[data-inbox-row]:not([hidden]) [data-inbox-pick]').checked"), true);
  await search(second);
  assert.deepEqual(await picked(), []);
  await click("[data-inbox-batch-action=all]");
  assert.deepEqual(await picked(), [second]);
  await click("[data-inbox-batch-action=clear]");
  assert.deepEqual(await picked(), []);
  await search("");
  await click("[data-inbox-multi]");
  assert.equal(handled(first), "open");
  assert.equal(handled(second), "open");

  // Picking: Space, Shift+↓, ⌘/Ctrl+A, Esc; picking writes nothing.
  await evaluate("document.querySelector('[data-inbox-row]:not([hidden])').focus()");
  await press(" ", "Space", 32);
  await waitFor("document.querySelector('[data-inbox-batch-count]')?.textContent === '已选 1 条'");
  await press("ArrowDown", "ArrowDown", 40, 8);
  await waitFor("document.querySelector('[data-inbox-batch-count]').textContent === '已选 2 条'");
  await press("a", "KeyA", 65, 2);
  await waitFor("document.querySelector('[data-inbox-batch-count]').textContent === '已选 4 条'");
  // A search narrows the batch too. Clearing the search cannot put unseen entries back into that batch.
  await search(second);
  assert.deepEqual(await shownTitles(), [second]);
  await search("");
  assert.deepEqual(await shownTitles(), order);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-inbox-row][aria-selected=true]')].map(row => row.dataset.frameAssetTitle)"), [second]);
  assert.equal(await evaluate("document.querySelector('[data-inbox-batch-count]').textContent"), "已选 1 条");
  await evaluate("document.querySelector('[data-inbox-row][aria-selected=true]').focus()");
  await press("Escape", "Escape", 27);
  await waitFor("document.querySelector('[data-inbox-batch]').hidden && !document.querySelector('[data-inbox-row][aria-selected=true]')");
  assert.equal(handled(first), "open");

  // The row's mark: → reaches it, Enter handles the entry; the row leaves 「待处理」 with the keyboard on the next one's mark.
  await evaluate("document.querySelector('[data-inbox-row]:not([hidden])').focus()");
  await press("ArrowRight", "ArrowRight", 39);
  assert.equal(await focused(), first + " ✓");
  await press("Enter", "Enter", 13);
  await toastSays(`已处理「${first}」`);
  await waitFor("document.querySelectorAll('[data-inbox-row]:not([hidden])').length === 3");
  assert.equal(handled(first), "done");
  assert.equal(await focused(), second + " ✓");
  assert.equal(await counts(), "待处理3 已处理2 已忽略1 全部6");
  // 撤销 on the workbench's toast puts it back where it was.
  await b.click("[data-toast-action]");
  await waitFor(`document.querySelectorAll('[data-inbox-row]:not([hidden])').length === 4`);
  assert.deepEqual(await shownTitles(), order);
  assert.equal(handled(first), "open");

  // UXP-06 (Inbox). After undo, Enter restores focus to the title. Actions stay above the title and the message fills the pane to the bottom.
  await click("[data-inbox-view=open]");
  await evaluate("document.querySelector('[data-inbox-row]:not([hidden])').focus()");
  await press("Enter", "Enter", 13);
  await waitFor(openDetail(first));
  assert.equal(await evaluate("document.querySelector('[data-inbox-detail]:not([hidden]) [data-inbox-position]').textContent"), "1 / 4");
  const detail = `[data-inbox-detail="${keys.get(first)!.key}"]`;
  assert.deepEqual(await evaluate(`(() => {
    const detail = document.querySelector('${detail}');
    const title = detail.querySelector('h1');
    const heading = title.getBoundingClientRect(), column = title.closest('.inbox-col').getBoundingClientRect();
    const message = detail.querySelector('.inbox-scroll').getBoundingClientRect();
    const buttons = [...detail.querySelectorAll('.inbox-actions > button')].filter(button => button.checkVisibility());
    const boxes = buttons.map(button => button.getBoundingClientRect());
    return {
      primary: [...document.querySelectorAll('.mw-btn--primary')].filter(button => button.checkVisibility()).map(button => button.dataset.inboxAction),
      order: buttons.map(button => button.dataset.inboxAction || button.dataset.contextIntake || (button.matches('[data-inbox-more]') ? 'more' : button.getAttribute('aria-haspopup'))),
      fullTitle: heading.width > 0 && ['left', 'right', 'width'].every(edge => Math.abs(heading[edge] - column[edge]) < 1),
      aligned: Math.abs(boxes.at(-1).right - heading.right) < 1 && boxes.every((box, i) => box.top === boxes[0].top && (!i || box.left >= boxes[i - 1].right)),
      aboveMessage: boxes.every(box => box.top >= detail.getBoundingClientRect().top && box.bottom <= message.top && message.top <= heading.top),
      noFooter: !detail.querySelector('footer') && Math.abs(message.bottom - detail.getBoundingClientRect().bottom) < 1,
    };
  })()`), { primary: ["done"], order: ["todo", "menu", "done", "more"], fullTitle: true, aligned: true, aboveMessage: true, noFooter: true });
  assert.equal(await evaluate("document.activeElement?.tagName"), "H1");
  await press("ArrowDown", "ArrowDown", 40);
  await waitFor(openDetail(second));
  await press("ArrowUp", "ArrowUp", 38);
  await waitFor(openDetail(first));
  // Escape closes just the AI menu and leaves focus on its trigger. The next press can still return to the list.
  await click(`${detail} .inbox-ai`);
  await waitFor("document.activeElement?.dataset.inboxComposeMode === 'compose'");
  await press("ArrowDown", "ArrowDown", 40);
  assert.equal(await evaluate("document.activeElement?.dataset.inboxComposeMode"), "verify");
  await evaluate("window.notifyPageRefresh()");
  await waitFor("document.activeElement?.closest(':popover-open') && document.activeElement.dataset.inboxComposeMode === 'verify'");
  await press("Escape", "Escape", 27);
  await waitFor(`${openDetail(first)} && document.activeElement?.matches('[aria-haspopup=menu][aria-expanded=false]')`);
  assert.equal(handled(first), "open");
  // UXP-09. Immediate undo returns to the first entry. After browsing, even the same second entry is the person's choice.
  for (const browse of [false, true]) {
    await click(`${detail} [data-inbox-action=done]`);
    await waitFor(`${openDetail(second)} && document.querySelector('[data-inbox-detail]:not([hidden]) [data-inbox-position]').textContent === '1 / 3'`);
    assert.equal(handled(first), "done");
    await toastSays(`已处理「${first}」`);
    if (browse) {
      await press("ArrowDown", "ArrowDown", 40);
      await waitFor(openDetail(order[2]!));
      await press("ArrowUp", "ArrowUp", 38);
      await waitFor(openDetail(second));
    }
    await b.click("[data-toast-action]");
    await waitFor(`${openDetail(browse ? second : first)} && document.querySelector('[data-inbox-detail]:not([hidden]) [data-inbox-position]').textContent === '${browse ? 2 : 1} / 4'`);
    assert.equal(handled(first), "open");
  }
  await click('[data-inbox-detail]:not([hidden]) [data-inbox-step="-1"]');
  await waitFor(openDetail(first));

  // IPRV-04. After stepping away and back, the second entry is the person's own choice.
  const step = (by: number) => click(`[data-inbox-detail]:not([hidden]) [data-inbox-step="${by}"]`);
  await click(`${detail} [data-inbox-action=done]`);
  await waitFor(openDetail(second));
  await toastSays(`已处理「${first}」`);
  await step(1);
  await waitFor(openDetail(order[2]!));
  await step(-1);
  await waitFor(openDetail(second));
  await b.click("[data-toast-action]");
  await waitFor(`${openDetail(second)} && document.querySelector('[data-inbox-detail]:not([hidden]) [data-inbox-position]').textContent === '2 / 4'`);
  assert.equal(handled(first), "open");
  await step(-1);
  await waitFor(openDetail(first));

  // Inbox refuses: nothing moves, the page says why, and the entry still waits.
  const pattern = { patterns: [{ urlPattern: "*/entries/*/status*" }] };
  await command("Fetch.enable", pattern, sessionId);
  await frameCommand("Fetch.enable", pattern);
  const refuse = b.on("Fetch.requestPaused", (params, session) => {
    const answer = { requestId: params.requestId, errorReason: "ConnectionFailed" };
    void (session && session !== sessionId ? frameCommand("Fetch.failRequest", answer) : command("Fetch.failRequest", answer, sessionId));
  });
  try {
    await click(`${detail} [data-inbox-more]`);
    await click(`${detail} [data-inbox-action=dismissed]`);
    await waitFor(`!document.querySelector('${detail} [data-inbox-action-status]').hidden && document.querySelector('${detail} [data-inbox-action-status]').textContent.trim()`);
    assert.equal(await evaluate(openDetail(first)), true);
    assert.equal(handled(first), "open");
  } finally {
    refuse();
    await command("Fetch.disable", {}, sessionId);
    await frameCommand("Fetch.disable", {});
  }

  // Esc goes back to the list, onto the row that was open.
  await evaluate(`document.querySelector('${detail} h1').focus()`);
  await press("Escape", "Escape", 27);
  await waitFor("document.querySelector('[data-inbox-stage-workspace]').hidden");
  assert.equal(await focused(), first);
  // 「全部」 says which rows were handled or ignored; they step back and keep their marks.
  await click("[data-inbox-view=all]");
  await waitFor("document.querySelectorAll('[data-inbox-row]:not([hidden])').length === 6");
  assert.deepEqual((await evaluate<string[]>("[...document.querySelectorAll('[data-inbox-row][data-dimmed] .inbox-closed-tag')].map(tag => tag.checkVisibility() && tag.textContent)")).sort(), ["已处理", "已忽略"].sort());
});

async function inboxProject(t: TestContext, extra: string[] = []) {
  // An empty goal board, no sample goals: this project holds only the Feed messages below.
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "inbox", ...extra], chrome });
  if (!b) return;
  const { projectId, store } = b;
  const inboxId = builtinPluginUuid("inbox");
  const feed = createLocalFeedApplication(store.db);
  const { source } = await createLocalFeedSourceService(store.db, projectId!).register({
    kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "example-news" },
  });
  const seeded: Array<[string, "open" | "done" | "dismissed"]> = [
    ["法务提醒：数据处理协议第 7 条需要重新确认", "open"], ["研究报告：中小团队 AI 工具采用率一年翻番", "open"],
    ["供应商通知：12 月 28 日机房迁移", "open"], ["客户来信：希望下周三前拿到第二版报价", "open"],
    ["发票抬头变更通知", "done"], ["市场活动邀约：年终设计沙龙", "dismissed"],
  ];
  const keys = new Map<string, { key: string; owner: string; id: string }>();
  seeded.forEach(([title, status], index) => {
    const { item } = feed.ingestItem({ source, externalId: "inbox-e2e-" + index, title, summary: title, body: null, occurredAt: new Date(Date.now() - (index + 1) * 3_600_000).toISOString(), attention: false });
    const { entry } = feed.ensureInboxEntryForFeedItem(projectId!, item.item_id, "manual");
    if (status !== "open") feed.setInboxEntryStatus(projectId!, entry.entry_id, status);
    keys.set(title, { key: attentionEntryKey(entry), owner: entry.owner_plugin_uuid, id: entry.entry_id });
  });
  return { b, keys, seeded, inboxId };
}

// DGT-04
test("Directory tools find a handled Inbox entry and open the existing new-entry panel", { timeout: 90_000 }, async t => {
  // Handled entries also read the project's document receipts in the detail.
  const project = await inboxProject(t, ["pages"]);
  if (!project) return;
  const { b, keys, inboxId, seeded } = project;
  // Both groups are visible in split view. Terms for one must never reach the other.
  const feedId = builtinPluginUuid("feed");
  const { groups } = await b.web.post<{ groups: { plugin: string; sections: { rows: { title: string }[] }[] }[] }>(
    `/projects/${b.projectId}/api/directory/list`, {
      plugins: [inboxId, feedId], queries: [
        { plugin: feedId, search: "发票" },
        { plugin: inboxId, search: "客户", filters: [{ id: "status", value: "open" }] },
      ],
    });
  const titles = (id: string) => groups.find(group => group.plugin === id)?.sections.flatMap(s => s.rows.map(r => r.title));
  assert.deepEqual(titles(feedId), ["发票抬头变更通知"]);
  assert.deepEqual(titles(inboxId), ["客户来信：希望下周三前拿到第二版报价"]);
  const view = await pluginFrameBrowser(t, b, inboxId);
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${inboxId}` }, b.sessionId));
  await view.waitFor("document.querySelectorAll('[data-inbox-row]').length === 6");
  // DGT-05. The full Inbox page shares its directory and search head with Feed.
  await view.waitFor("document.querySelector('[data-slot=directory-page] [data-inbox-search]')?.checkVisibility()");
  const searchPage = (value: string) => view.evaluate(`(() => {
    const field = document.querySelector('[data-inbox-search]');
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return [...document.querySelectorAll('[data-inbox-row]:not([hidden])')].map(row => row.dataset.frameAssetTitle).sort();
  })()`);
  const waiting = seeded.filter(([, status]) => status === "open").map(([title]) => title).sort();
  for (const search of ["研究库", "手动加入"]) {
    assert.deepEqual(await searchPage(search), waiting);
    const page = await b.web.post<{ groups: typeof groups }>(
      `/projects/${b.projectId}/api/directory/list`, { plugins: [inboxId], queries: [{ plugin: inboxId, search }] });
    assert.deepEqual(page.groups[0]!.sections.flatMap(section => section.rows.map(item => item.title)).sort(), waiting);
  }
  await searchPage("");
  const group = `[data-dir-owner="${inboxId}"]`, row = `[data-directory-plugin="${inboxId}"][data-directory-row]`;
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelectorAll('${row}').length === 4`);
  await b.click(group + " [data-dir-search]");
  await b.command("Input.insertText", { text: "发票" }, b.sessionId);
  await b.waitFor(`!document.querySelector('${row}') && document.querySelector('${group} [data-dir-query]')?.value === '发票'`);
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="done"]');
  await b.waitFor(`document.querySelector('${row}')?.title === "发票抬头变更通知"`);
  await b.click(row);
  const key = keys.get("发票抬头变更通知")!.key;
  await view.waitFor(`document.querySelector('[data-inbox-detail="${key}"]')?.checkVisibility()`);
  const receipts = await b.web.get<{ items: unknown[] }>(`/projects/${b.projectId}/api/plugins/${inboxId}/pages?entry_key=${encodeURIComponent(key)}`);
  assert.deepEqual(receipts.items, []);
  assert.equal(await view.evaluate(`document.querySelector('[data-inbox-entry-results="${key}"]')?.textContent.trim()`), "");
  // DGT-06. Open the full page with the exact terms that found this handled entry.
  await b.click(`.mw-text-dir__group[data-directory-place="${inboxId}"]`);
  await view.waitFor(`document.querySelector('[data-inbox-search]')?.value === '发票'
    && document.querySelector('[data-inbox-view="done"]')?.ariaPressed === 'true'
    && document.querySelector('[data-inbox-row][data-inbox-entry-key="${key}"]')?.checkVisibility()
    && !document.querySelector('[data-inbox-detail="${key}"]').checkVisibility()`);
  assert.equal(await view.evaluate("[...document.querySelectorAll('[data-inbox-row]')].filter(row => row.checkVisibility()).length"), 1);
  await b.click(group + " [data-dir-add]");
  await b.waitFor("document.querySelector('.mw-make [data-make-say]')?.checkVisibility()");
  assert.equal(await view.evaluate("document.querySelectorAll('[data-inbox-row]').length"), 6);
});

test("IPRV-01 Inbox keeps the actual status, actions and undo when reads fail after reopening", { timeout: 90_000 }, async t => {
  const project = await inboxProject(t);
  if (!project) return;
  const { b, keys, seeded, inboxId } = project;
  const [title] = seeded.find(([, status]) => status === "done")!;
  const { key, id, owner } = keys.get(title)!;
  const handled = () => new AttentionDispositions(b.store.db).get(b.projectId!, owner, id)?.status;
  // Fail only the list reads. Both writes and their notifications still use the real project.
  b.observePageClient(inboxId, `const { invokeAction } = host, { readData } = host.view;
    window.failedReads = 0;
    const unavailable = () => { window.failedReads++; throw new Error("offline"); };
    host.invokeAction = async (ref, ...args) => window.offline && ref.capability_id === "inbox.stage.read" ? unavailable() : invokeAction(ref, ...args);
    host.view.readData = async (...args) => window.offline ? unavailable() : readData(...args);`);
  const view = await pluginFrameBrowser(t, b, inboxId);
  await b.setViewport(1024, 840);
  const url = b.origin + "/projects/" + b.projectId + "/?openPlugin=" + inboxId;
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  await view.waitFor("document.querySelectorAll('[data-inbox-row]').length === 6");
  await view.click("[data-inbox-view=done]");
  await view.click('[data-inbox-row][data-inbox-entry-key="' + key + '"]');
  const detail = '[data-inbox-detail="' + key + '"] ';
  const reopen = detail + "[data-inbox-action=open]";
  const handle = detail + "[data-inbox-action=done]";
  const counts = () => view.evaluate<string[]>("[...document.querySelectorAll('[data-inbox-view-count]')].map(el => el.textContent.trim())");
  await view.waitFor("document.querySelector('" + reopen + "')?.checkVisibility()");
  await view.evaluate("window.offline = true");
  await view.click(reopen);
  await view.waitFor("window.failedReads && document.querySelector('" + handle + "')?.checkVisibility()");
  assert.equal(handled(), "open");
  assert.deepEqual(await counts(), ["5", "0", "1", "6"]);
  await b.waitFor("document.querySelector('[data-toast-action]')?.checkVisibility()");
  await b.click("[data-toast-action]");
  await view.waitFor("document.querySelector('" + reopen + "')?.checkVisibility()");
  assert.equal(handled(), "done");
  assert.deepEqual(await counts(), ["4", "1", "1", "6"]);
  assert.equal(await view.evaluate("document.querySelector('" + detail + "h1').textContent"), title);
});
