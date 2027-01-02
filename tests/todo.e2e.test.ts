import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { pageText } from "./fixtures/page-text.js";
import test, { type TestContext } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_ACTION_PERMISSIONS, TODO_BATCH_SUBJECT_KIND, todoActions, todoOrganizeActions } from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots, specEvidenceDirectory } from "./fixtures/review-evidence.js";
import { untilPasses } from "./fixtures/until-passes.js";
import { until } from "./fixtures/workbench-audit-browser.js";

// One Chrome for the file; each test still gets its own Home and browser context (#2459).
const chrome = sharedGoalChrome();
const enterText = (selector: string, value: string) => `(() => {
  const node = document.querySelector(${JSON.stringify(selector)});
  node.focus(); node.value = ${JSON.stringify(value)};
  node.dispatchEvent(new Event("input", { bubbles: true }));
})()`;

/** The model as quick entry asks it: what each line's date words mean. The page and Todo count the day. */
const QUICK_DATES: Record<string, unknown[]> = {
  "明天前给王总回电话": [{ phrase: "明天前", when: { kind: "days", offset: 1, time: null }, by: true }],
  "今天整理会议纪要": [{ phrase: "今天", when: { kind: "days", offset: 0, time: null } }],
  "今天交周报": [{ phrase: "今天", when: { kind: "days", offset: 0, time: null } }],
};
const lineWithSpacing = "明天  问问设计进展";
const wrappedDates = `  Here is the answer.\n${JSON.stringify({ dates: [{ phrase: "明天", when: { kind: "days", offset: 1 } }] })}\nAll done.  `;
const quickDatesModel = async (prompt: string) => {
  const { source, text: line, now, weekday } = parseFencedMaterials<{ source: string; text: string; now: string; weekday: string }>(prompt);
  assert.equal(source, "todo.quick-entry");
  assert.ok(now && weekday);
  return line === lineWithSpacing ? wrappedDates : JSON.stringify({ dates: QUICK_DATES[line] ?? [] });
};

async function openBatch(t: TestContext) {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!b) return;
  const todo = builtinPluginUuid("todo"), frame = await pluginFrameBrowser(t, b, todo);
  const access = { actor: "user" as const, actorId: "test" };
  const open = () => openTodoStore(b.homeDirectory, undefined, b.projectId!);
  const items = () => {
    const store = open();
    try { return store.list(access); } finally { store.close(); }
  };
  const store = open();
  try { for (const title of ["取物料", "核对发票"]) store.create({ title, planned_date: "2026-12-31" }, access); }
  finally { store.close(); }
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${todo}` }, b.sessionId));
  await frame.waitFor("document.querySelectorAll('[data-todo-row]').length === 2");
  const pick = async () => {
    for (const id of await frame.evaluate<string[]>("[...document.querySelectorAll('[data-todo-row]')].map(row => row.dataset.todoRow)")) {
      await frame.click(`[data-todo-row="${id}"] [data-todo-pick]`);
    }
  };
  return { b, frame, pick, items, dates: () => items().map(item => item.planned_date) };
}

test("Todo batch shift rejects repeated presses while saving and unlocks on error", { timeout: 90_000 }, async t => {
  const page = await openBatch(t);
  if (!page) return;
  const { b, frame, pick, dates } = page;
  await pick();
  const shift = "[data-todo-batch-action=shift]";
  const gate = await sendBarrier(b, [{ urlPattern: "*/api/plugins/*/batch*", requestStage: "Request" }], "POST");
  try {
    await frame.click(shift);
    const first = await gate.next();
    assert.equal(await frame.evaluate("document.querySelectorAll('[data-todo-batch-action]:enabled').length"), 0);
    assert.equal(await frame.evaluate("document.querySelector('[data-todo-batch]').ariaBusy"), "true");
    await gate.drop(first);
    await frame.waitFor("document.querySelector('[data-todo-note].is-error') && document.querySelector('[data-todo-batch-action=shift]:enabled')");
    assert.deepEqual(dates(), ["2026-12-31", "2026-12-31"]);
    const point = await frame.point(shift);
    await frame.click(shift);
    const second = await gate.next();
    for (const type of ["mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 2 }, b.sessionId);
    await gate.release(second);
    await frame.waitFor("document.querySelector('[data-todo-note] [data-todo-undo]')?.checkVisibility()");
  } finally { await gate.close(); }
  assert.deepEqual(dates(), ["2027-01-01", "2027-01-01"]);
  await frame.click("[data-todo-note] [data-todo-undo]");
  await frame.waitFor("document.querySelector('[data-todo-note-text]').textContent === '已撤销'");
  assert.deepEqual(dates(), ["2026-12-31", "2026-12-31"]);
});

for (const width of [1440, 390]) test(`Todo ${width}px: quick entry, views, complete and undo, batch, detail editing, delete`, { timeout: 120_000 }, async t => {
  // A5 / decision 70: this person works in a project with Todo enabled. All edits still use its real routes and store.
  const browser = await openGoalBrowser(t, "user", undefined, quickDatesModel, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
  const { evaluate, waitFor, click } = child;
  const all = () => { const store = openTodoStore(homeDirectory, undefined, projectId!); try { return store.list({ actor: "user", actorId: "test" }); } finally { store.close(); } };
  const byTitle = (title: string) => all().find(item => item.title === title);
  const output = new URL(`../${specEvidenceDirectory("specs/archive/todo-plugin/verification")}/`, import.meta.url);
  const screenshot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(output, { recursive: true });
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await writeFile(new URL(`todo-${name}-${width}.png`, output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const idle = () => waitFor("document.querySelector('[data-todo=workbench]').getAttribute('aria-busy') !== 'true'");
  const type = (selector: string, value: string) => evaluate(enterText(selector, value));
  const rowOf = (title: string) => `[data-todo-row="${byTitle(title)!.id}"]`;
  const noOverflow = async () => assert.ok((await browser.evaluate("document.documentElement.scrollWidth <= window.innerWidth") && await evaluate("document.documentElement.scrollWidth <= window.innerWidth")), "页面不应横向滚动");

  await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("todo")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("todo")) await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("todo")}"]`);
  await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("todo")}'`);
  await waitFor("document.querySelector('[data-todo-loading]').hidden && !document.querySelector('[data-todo-empty]').hidden");
  await child.clientReady();
  const searchMetrics = () => evaluate<{ focus: boolean; height: number; input: number; icon: number; fine: boolean; coarse: boolean }>(`(() => {
    const field = document.querySelector("[data-todo-search]");
    const group = field.closest(".mw-page-head__search");
    const box = group.getBoundingClientRect();
    const offset = element => {
      const rect = element.getBoundingClientRect();
      return rect.top + rect.height / 2 - box.top - box.height / 2;
    };
    return { focus: document.activeElement === field, height: box.height, input: offset(field), icon: offset(group.querySelector("svg")),
      fine: matchMedia("(pointer: fine)").matches, coarse: matchMedia("(pointer: coarse)").matches };
  })()`);
  const before = await searchMetrics();
  await click("[data-todo-search]");
  const after = await searchMetrics();
  assert.ok(after.focus, "Clicking the search input gives it focus");
  for (const metrics of [before, after]) {
    const measured = JSON.stringify(metrics);
    assert.ok(Math.abs(metrics.input) < 1 && Math.abs(metrics.icon) < 1, "Search field and icon stay centered " + measured);
    if (metrics.fine) assert.ok(Math.abs(metrics.height - 28) < 1, "Desktop search height " + measured);
    if (metrics.coarse) assert.ok(metrics.height >= 44, "Touch search height " + measured);
  }
  assert.equal(after.height, before.height);
  const prefix = "/api/plugins/" + builtinPluginUuid("todo") + "/";
  const reads: [string, string | null][] = [];
  const noteRead = ({ url }: { url?: string }) => {
    if (!url?.includes(prefix)) return;
    const { pathname, searchParams } = new URL(url, origin);
    reads.push([pathname.split(prefix)[1]!, searchParams.get("q")]);
  };
  browser.server.on("request", noteRead);
  await type("[data-todo-search]", "放映安排");
  await waitFor("document.querySelector('[data-todo-search-clear]').checkVisibility()");
  await click("[data-todo-search-clear]");
  await waitFor("document.activeElement?.matches('[data-todo-search]') && document.activeElement.value === ''");
  browser.server.off("request", noteRead);
  assert.deepEqual(reads, [["items", "放映安排"], ["items", null]]);
  assert.equal(await evaluate("document.querySelector('[data-todo-view=\"all\"]').getAttribute('aria-pressed')"), "true");
  await click('[data-todo-view="today"]');
  await waitFor("document.querySelector('[data-todo-empty-title]').textContent === '今天没有需要处理的待办'");
  assert.equal(await evaluate("document.querySelectorAll('[data-todo=workbench]').length"), 1);
  assert.equal(await evaluate("document.querySelectorAll('[data-todo-calendar] th').length"), 7);
  await noOverflow();
  await screenshot("empty");

  // Quick entry: once typing pauses the model reads the date words, shown before saving; the row lands in the view that answers it.
  await type("[data-todo-quick-input]", "明天前给王总回电话");
  await waitFor("document.querySelector('[data-todo-quick-parts]').textContent.includes('截止 明天')");
  assert.equal(await evaluate("document.querySelector('[data-todo-quick-submit]').disabled"), false);
  assert.equal(await evaluate(`document.querySelector('[data-todo-quick-input]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true, bubbles: true })
  )`), false, "Enter during composition must not submit");
  assert.equal(await evaluate("document.querySelector('[data-todo-quick-input]').value"), "明天前给王总回电话");
  await screenshot("quick-dates");
  await evaluate(`(() => {
    document.querySelector('[data-todo-quick-submit]').click();
    const box = document.querySelector('[data-todo-quick-input]');
    box.value = '下一件事';
    box.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("document.querySelector('[data-todo-note-text]').textContent.startsWith('已添加「明天前给王总回电话」')");
  assert.equal(await evaluate("document.querySelector('[data-todo-quick-input]').value"), "下一件事");
  await type("[data-todo-quick-input]", "");
  assert.match(String(await evaluate("document.querySelector('[data-todo-note-text]').textContent")), /即将到期/);
  // V-3: the item landed in another view, so the note offers a way there; it is not offered for an item already in view.
  assert.equal(await evaluate("!document.querySelector('[data-todo-note-view]').hidden && document.querySelector('[data-todo-note-view]').textContent"), "查看");
  await click("[data-todo-note-view]");
  await waitFor(`document.querySelector('[data-todo-view="upcoming"]').getAttribute('aria-pressed') === 'true' && document.querySelector('[data-todo-rows]').textContent.includes('明天前给王总回电话')`);
  assert.equal(await evaluate("document.querySelector('[data-todo-note-view]').hidden"), true, "taken, the offer goes away");
  await click('[data-todo-view="today"]');
  await waitFor(`document.querySelector('[data-todo-view="today"]').getAttribute('aria-pressed') === 'true'`);
  const call = byTitle("明天前给王总回电话")!;
  assert.equal(call.due_date !== null && call.planned_date === null, true);

  const chipped = () => waitFor("document.querySelector('[data-todo-quick-parts] .todo-chip') !== null");
  await type("[data-todo-quick-input]", "今天整理会议纪要");
  await chipped();
  await click("[data-todo-quick-submit]");
  await waitFor(`document.querySelector('[data-todo-rows]').textContent.includes('今天整理会议纪要')`);
  // The Host rejects prose around JSON. The person can read the whole answer and save the original line.
  await type("[data-todo-quick-input]", lineWithSpacing);
  await waitFor("Boolean(document.querySelector('[data-todo-quick-parts] details'))");
  await click("[data-todo-quick-parts] summary");
  assert.equal(await evaluate("document.querySelector('[data-todo-quick-parts] pre').textContent"), wrappedDates);
  await click("[data-todo-quick-submit]");
  await waitFor("Boolean(document.querySelector('[data-todo-note-text]').textContent.includes('明天  问问设计进展'))");
  const saved = byTitle(lineWithSpacing)!;
  assert.deepEqual([saved.title, saved.planned_date], [lineWithSpacing, null]);
  await type("[data-todo-quick-input]", "今天交周报");
  await chipped();
  await click("[data-todo-quick-submit]");
  await waitFor(`document.querySelector('[data-todo-rows]').textContent.includes('今天交周报')`);
  assert.equal(all().length, 4);
  await screenshot("today");

  // Complete from the row, then undo from the note.
  await click(`${rowOf("今天整理会议纪要")} [data-todo-done]`);
  await waitFor("document.querySelector('[data-todo-note-text]').textContent === '已完成「今天整理会议纪要」'");
  assert.equal(byTitle("今天整理会议纪要")!.status, "done");
  await click("[data-todo-undo]");
  await waitFor("document.querySelector('[data-todo-note-text]').textContent === '已撤销'");
  assert.equal(byTitle("今天整理会议纪要")!.status, "open");

  // Batch: two todos pushed back a day, then undone together.
  await click(`${rowOf("今天整理会议纪要")} [data-todo-pick]`);
  await click(`${rowOf("今天交周报")} [data-todo-pick]`);
  const beforeShift = byTitle("今天交周报")!.planned_date;
  assert.ok(beforeShift, "seeded today todo has a planned_date");
  const expectedShiftDate = new Date(`${beforeShift}T00:00:00Z`);
  expectedShiftDate.setUTCDate(expectedShiftDate.getUTCDate() + 1);
  const expectedShift = expectedShiftDate.toISOString().slice(0, 10);
  await waitFor("!document.querySelector('[data-todo-batch]').hidden && document.querySelector('[data-todo-batch-count]').textContent === '已选 2 项'");
  await screenshot("batch");
  await click("[data-todo-batch-action=shift]");
  const zh = pageText("zh", "todo");
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(zh("todo.note.batch-shift", { count: 2 }))}`);
  const shifted = byTitle("今天交周报")!.planned_date;
  assert.equal(shifted, expectedShift, "batch shift moves planned_date forward by exactly one calendar day");
  assert.equal(await evaluate("document.querySelector('[data-todo-batch]').hidden"), true);
  await click("[data-todo-undo]");
  await waitFor("document.querySelector('[data-todo-note-text]').textContent === '已撤销'");
  await waitFor(`document.querySelector('[data-todo-rows]').textContent.includes('今天交周报')`);

  // Views answer their questions.
  await click("[data-todo-view=unscheduled]");
  await waitFor("document.querySelector('[data-todo-rows]').textContent.includes('明天  问问设计进展') && !document.querySelector('[data-todo-rows]').textContent.includes('今天交周报')");
  await click("[data-todo-view=upcoming]");
  await waitFor("document.querySelector('[data-todo-rows]').textContent.includes('明天前给王总回电话')");

  // Detail: waiting on someone, a due date and notes save as the person types; history records it as theirs.
  await click(`${rowOf("明天前给王总回电话")} .todo-title`);
  await waitFor("!document.querySelector('[data-todo-stage-workspace]').hidden && document.querySelector('[data-todo-field=title]').value === '明天前给王总回电话'");
  assert.equal(await evaluate("JSON.parse(document.querySelector('[data-todo=workbench]').dataset.assistantContext).object.id"), call.id);
  // The overflow key is a summary, on the same line as the ordinary actions in a wide pane.
  const faces = await evaluate<number[]>(`[...document.querySelectorAll('[data-todo-pop-open=status], .todo-acts [data-todo-complete], .todo-more > summary')].map(el =>
    matchMedia('(pointer: coarse)').matches ? el.clientHeight : el.offsetHeight)`);
  assert.deepEqual(faces, [28, 28, 28], "status, complete and more");
  // One filled button on the screen, and it is 完成; the status is a chip whose menu holds the other statuses.
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-todo-stage-workspace] .mw-btn--primary')].filter(node => node.getClientRects().length).map(node => node.textContent.trim())"), ["完成"]);
  assert.equal(await evaluate("document.querySelector('[data-todo-state-name]').textContent"), "待处理");
  await click('[data-todo-pop-open="status"]');
  await waitFor("!document.querySelector('[data-todo-pop=status]').hidden && document.querySelector('[data-todo-pop-open=status]').getAttribute('aria-expanded') === 'true'");
  assert.equal(await evaluate("document.querySelector('[data-todo-pop=status] [aria-checked=true]').dataset.todoStatus"), "open");
  await click("[data-todo-pop=status] [data-todo-status=waiting]");
  // Who is being waited for is asked at once: the block arrives and the caret is in it.
  await waitFor("!document.querySelector('[data-todo-waiting]').hidden && document.activeElement?.matches(\"[data-todo-field='waiting.who']\")");
  assert.equal(await evaluate("document.querySelector('[data-todo-pop=status]').hidden"), true, "a choice closes the menu");
  const who = "采购\n王总", what = "回电时间\n\n再确认  文件";
  await type("[data-todo-field='waiting.who']", who);
  await type("[data-todo-field='waiting.what']", what);
  const address = "[data-todo-field='waiting.address']";
  await type(address, "wrong@");
  await click("[data-todo-back]");
  await waitFor(`document.querySelector(${JSON.stringify(address)}).getAttribute("aria-invalid") === "true"`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(address)}).value`), "wrong@");
  assert.equal(await evaluate("document.querySelector('[data-todo-stage-workspace]').hidden"), false);
  await type(address, "wang@venue.example");
  // Dates are picked in the page's own popover (no system date control): the row opens it, a choice takes effect at once.
  assert.equal(await evaluate("document.querySelectorAll('[data-todo-stage-workspace] :is(input[type=date], input[type=time], input[type=datetime-local], select)').length"), 0);
  assert.equal(await evaluate("document.querySelector('[data-todo-prop-value=planned]').textContent"), "未设置");
  await click('[data-todo-pop-open="planned"]');
  await waitFor("!document.querySelector('[data-todo-pop=date]').hidden");
  await click(`[data-todo-date-quick="${byTitle("明天前给王总回电话")!.due_date!}"]`);
  await waitFor("document.querySelector('[data-todo-pop=date]').hidden && document.querySelector('[data-todo-prop-value=planned]').textContent.startsWith('明天')");
  assert.match(String(await evaluate("document.querySelector('[data-todo-facts]').textContent")), /明天 截止.*剩余 1 天.*计划于 明天 处理/u);
  await type("[data-todo-field=notes]", "先确认方案版本");
  const waiting = await until(() => byTitle("明天前给王总回电话"), item => item?.notes === "先确认方案版本", "The edited Todo note was not saved");
  assert.ok(waiting);
  await waitFor("document.querySelector('[data-todo-save-status]').textContent === '已保存' && document.querySelector('[data-todo-state-name]').textContent === '等待他人'");
  await waitFor("document.querySelector('[data-todo-history]').textContent.includes('你修改了') && document.querySelector('[data-todo-history-summary]').textContent.includes('最近：你修改了')");
  assert.equal(await evaluate("document.querySelector('[data-todo-history-fold]').open"), false, "the history is one line until opened");
  assert.equal(waiting.status, "waiting");
  assert.deepEqual([waiting.waiting?.who, waiting.waiting?.what], [who, what]);
  assert.equal(waiting.notes, "先确认方案版本");
  assert.ok(waiting.edited_fields.includes("waiting") && waiting.edited_fields.includes("notes"));
  assert.equal(waiting.waiting?.contact?.address, "wang@venue.example");
  // Continue typing after the name has left the editor, before the reply gets back.
  for (const [first, next, who, email] of [
    [["who", "王经理"], ["address", "wang@venue.example"], "王经理", "wang@venue.example"],
    [["who", "李总"], ["what", "确认合同金额"], "李总", ""],
    [["address", "li@venue.example"], ["who", "陈总"], "陈总", ""],
  ] as const) {
    await evaluate(`new MutationObserver((_, observer) => {
      if (!document.querySelector('[data-todo-save-status][data-mw-state=saving]')) return;
      observer.disconnect();
      document.querySelector("[data-todo-field='waiting.${first[0]}']").dispatchEvent(new Event("change", { bubbles: true }));
      const node = document.querySelector("[data-todo-field='waiting.${next[0]}']");
      node.value = ${JSON.stringify(next[1])};
      node.dispatchEvent(new Event("input", { bubbles: true }));
    }).observe(document.querySelector('[data-todo-save-status]'), { attributes: true })`);
    await type(`[data-todo-field='waiting.${first[0]}']`, first[1]);
    await waitFor("document.querySelector('[data-todo-save-status]').dataset.mwState === 'saved'");
    const saved: typeof waiting.waiting = byTitle(waiting.title)!.waiting!;
    assert.deepEqual([saved.who, saved.contact?.address ?? "", await evaluate(`document.querySelector("${address}").value`)], [who, email, email]);
  }
  assert.equal(byTitle(waiting.title)!.waiting?.what, "确认合同金额");
  const multiline = "明天前给王总回电话\n\n再问  回电时间";
  await evaluate(`(() => { const field = document.querySelector('[data-todo-field=title]'); field.value = ${JSON.stringify(multiline)}; field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' })); })()`);
  await waitFor(`document.querySelector('[data-todo-field=title]').value === ${JSON.stringify(multiline)} && document.querySelector('[data-todo-save-status]').textContent === '已保存'`);
  assert.equal(byTitle(multiline)?.id, waiting.id);
  await noOverflow();
  await screenshot("detail");

  // Relation between two todos, read from both ends.
  await click('[data-todo-pop-open="link"]');
  await waitFor("!document.querySelector('[data-todo-pop=link]').hidden && document.activeElement?.matches('[data-todo-link-search]')");
  await click(`[data-todo-link-pick="${byTitle("今天交周报")!.id}"]`);
  await waitFor(`document.querySelector('[data-todo-links]').textContent.includes(${JSON.stringify(zh("todo.relation.blocked-by") + "今天交周报")}) && document.querySelector('[data-todo-pop=link]').hidden`);

  // Delete asks first and cannot be undone.
  await click("[data-todo-delete]");
  await waitFor("document.querySelector('[data-todo-confirm]').open");
  await click("[data-todo-confirm] [data-confirm-ok]");
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(`已删除「${multiline}」`)}`);
  assert.equal(byTitle(multiline), undefined);
  assert.equal(await evaluate("document.querySelector('[data-todo-stage-workspace]').hidden"), true);
  await idle();
  await noOverflow();
  await screenshot("after-delete");

  // Even after the last closed to-do leaves the list, it can be found by the same query and restored.
  const report = rowOf("今天交周报");
  await click("[data-todo-view=today]");
  await waitFor(`document.querySelector('${report} [data-todo-done]')?.checkVisibility()`);
  await click(`${report} [data-todo-done]`);
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(zh("todo.note.completed", { title: "今天交周报" }))}`);
  await click("[data-todo-view=closed]");
  await waitFor(`document.querySelector('${report} [data-todo-pick]')?.checkVisibility()`);
  await click(`${report} [data-todo-pick]`);
  await click("[data-todo-batch-action=archive]");
  await waitFor("!document.querySelector('[data-todo-empty]').hidden && document.querySelector('[data-todo-archived-only]').checkVisibility()");
  assert.ok(byTitle("今天交周报")!.archived_at);
  await type("[data-todo-search]", "周报");
  await waitFor("!document.querySelector('[data-todo-search-clear]').hidden");
  await click("[data-todo-archived-only]");
  await waitFor(`document.querySelector('${report}')?.checkVisibility() && document.querySelector('[data-todo-archived-only]').getAttribute('aria-pressed') === 'true'`);
  assert.equal(await evaluate("document.querySelector('[data-todo-search]').value"), "周报");
  await noOverflow();
  await click(`${report} .todo-title`);
  await waitFor(`document.querySelector('[data-todo-archive-here]')?.checkVisibility() && document.querySelector('[data-todo-archive-here-label]').textContent === ${JSON.stringify(zh("todo.action.restore"))}`);
  await click("[data-todo-archive-here]");
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(zh("todo.note.restored"))}`);
  await click("[data-todo-back]");
  await waitFor("document.querySelector('[data-todo-archived-only]')?.checkVisibility()");
  await click("[data-todo-archived-only]");
  await waitFor(`document.querySelector('${report}')?.checkVisibility() && document.querySelector('[data-todo-archived-only]').getAttribute('aria-pressed') === 'false'`);
  const restored = byTitle("今天交周报")!;
  assert.deepEqual([restored.status, restored.archived_at], ["done", null]);
  await noOverflow();
});

/** A project with just Todo enabled. Seed it as the person before loading the page. */
async function todoUser(t: TestContext, answer?: string) {
  const browser = await openGoalBrowser(t, "user", undefined, answer === undefined ? null : async () => answer,
    undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { projectId, databasePath, localHost, command, sessionId, navigate, origin } = browser;
  assert.ok(projectId && localHost);
  const project = molisWorkHostProjectReference({ databasePath, projectId });
  const caller = await localHost.localPersonContext(project), user = bindActionClient(localHost.actionClient(project), () => caller);
  const plugin = builtinPluginUuid("todo");
  const open = async (mode: "direct" | "strip" = "strip") => {
    const frame = await pluginFrameBrowser(t, browser, plugin);
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${plugin}` }, sessionId));
    if (mode === "strip") {
      const selector = `[data-work-surface-open="${plugin}"]`;
      await browser.waitFor(`document.querySelector('${selector}')`);
      if (await browser.evaluate("document.body.dataset.desktopSurface") !== plugin) await browser.click("[data-plugin-strip] " + selector);
    }
    return frame;
  };
  return { user, open };
}

const readBackAfterWrite = "window.todoRequests.readFailed && document.querySelector('[data-todo-note] [data-todo-read-back]')?.checkVisibility()";

/** Hold the write, fail the list read, or do both. Release restores the original client. */
function interceptTodo(write: "/delete" | "/batch" | "/apply", mode: "hold" | { failRead: "/items" | "/organize"; hold?: true }) {
  return `(() => {
    const request = window.molisWorkRequest, list = ${JSON.stringify(mode === "hold" ? null : mode.failRead)};
    const state = window.todoRequests = { writes: 0, readFailed: false };
    const held = new Promise(resolve => { state.send = resolve; state.release = () => { window.molisWorkRequest = request; resolve(); }; });
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const path = String(url).split("?")[0];
      if (init.method === "POST" && path.endsWith("${write}")) {
        state.writes++;
        if (${mode === "hold" || Boolean(mode.hold)}) await held;
      }
      if (list && init.method === "GET" && path.endsWith(list)) {
        // Do not let a background refresh repair the list during this check.
        if (init.signal) throw new DOMException("Aborted", "AbortError");
        state.readFailed = true;
        throw new Error("list unavailable");
      }
      return request(url, init);
    }, request);
  })()`;
}

test("Todo protects an edit made while a confirmed deletion is in flight", { timeout: 120_000 }, async t => {
  const project = await todoUser(t);
  if (!project) return;
  const { item } = await project.user.invoke(todoActions.create, { title: "确认报价" });
  const { evaluate, waitFor, click } = await project.open("direct");
  const row = `[data-todo-row="${item.id}"] .todo-title`;
  await waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await click(row);
  await waitFor("document.querySelector('.todo-more summary')?.checkVisibility()");
  await click(".todo-more summary");
  await click("[data-todo-delete]");
  await waitFor("document.querySelector('[data-todo-confirm]').open");
  await evaluate(interceptTodo("/delete", "hold"));
  try {
    await click("[data-todo-confirm] [data-confirm-ok]");
    await waitFor("window.todoRequests.writes > 0");
    await project.user.invoke(todoActions.update, { id: item.id, notes: "以最终报价为准" });
  } finally { await evaluate("window.todoRequests.release()"); }
  await waitFor("!document.querySelector('[data-todo-confirm]').open || document.querySelector('[data-todo-confirm] [role=alert]')?.checkVisibility()");
  const saved = await project.user.invoke(todoActions.get, { id: item.id });
  assert.equal(saved.item.notes, "以最终报价为准");
  assert.equal(saved.history.total, 2);
  assert.equal(await evaluate("document.querySelector('[data-todo-confirm]').open"), true);
  assert.ok((await evaluate<string>("document.querySelector('[data-todo-confirm] [role=alert]').textContent")).includes(pageText("zh", "todo")("todo.error.changed")));
});

test("Todo defers a selection only once while the batch is pending and keeps later picks", { timeout: 120_000 }, async t => {
  const page = await openBatch(t);
  if (!page) return;
  const { items, frame: { click, evaluate, waitFor } } = page;
  const [first, second] = items().map(item => item.id);
  const dates = () => {
    const rows = items();
    return [first, second].map(id => rows.find(row => row.id === id)?.planned_date);
  };
  await click(`[data-todo-row="${first}"] [data-todo-pick]`);
  await evaluate(`${interceptTodo("/batch", "hold")}; (() => {
    const shift = document.querySelector("[data-todo-batch-action=shift]");
    shift.click();
    shift.click();
  })()`);
  await waitFor("window.todoRequests.writes > 0");
  try {
    await click(`[data-todo-row="${second}"] [data-todo-pick]`);
    assert.equal(await evaluate("window.todoRequests.writes"), 1);
    assert.deepEqual(dates(), ["2026-12-31", "2026-12-31"]);
  } finally { await evaluate("window.todoRequests.release()"); }
  await waitFor("!document.querySelector('[data-todo-undo]').hidden");
  assert.deepEqual(dates(), ["2027-01-01", "2026-12-31"]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-todo-pick]:checked')].map(input => input.dataset.todoPick)"), [second]);
  assert.equal(await evaluate("document.querySelector('[data-todo-batch-action=shift]').disabled"), false);
  await click("[data-todo-undo]");
  await untilPasses(() => assert.deepEqual(dates(), ["2026-12-31", "2026-12-31"]), { timeout: 10_000 });
});

test("Todo keeps batch Undo and reports the saved change if the list read fails", { timeout: 120_000 }, async t => {
  const project = await todoUser(t);
  if (!project) return;
  const { item } = await project.user.invoke(todoActions.create, { title: "Send the quote", due_date: "2031-12-31" });
  const due = async () => (await project.user.invoke(todoActions.get, { id: item.id })).item.due_date;
  const { evaluate, waitFor, click } = await project.open();
  await waitFor("document.querySelector('[data-todo-pick]')");
  await click("[data-todo-pick]");
  await evaluate(interceptTodo("/batch", { failRead: "/items" }));
  await click("[data-todo-batch-action=shift]");
  await waitFor(readBackAfterWrite);
  assert.equal(await due(), "2032-01-01");
  assert.equal(await evaluate("window.todoRequests.writes"), 1);
  assert.equal(await evaluate("document.querySelector('[data-todo-undo]').hidden"), false);
  const zh = pageText("zh", "todo");
  assert.equal(await evaluate("document.querySelector('[data-todo-note-text]').textContent"),
    zh("todo.note.changed-refresh-failed", { result: zh("todo.note.batch-shift", { count: 1 }) }) + zh("common.directory-list.refresh"));
  await evaluate("window.todoRequests.release()");
  await click("[data-todo-undo]");
  await untilPasses(async () => assert.equal(await due(), item.due_date), { timeout: 10_000 });
});

test("91B-2 Todo list by keyboard: Space, Shift+↓, Ctrl+A and Esc pick rows; ticked rows leave with the keyboard on the next; a refused tick puts the row back", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const { click, evaluate, waitFor, frameCommand } = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
  const pad = (value: number) => String(value).padStart(2, "0");
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const titles = ["给王总回电话", "发出本周周报", "订下周的会议室", "交十二月的报销"];
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const access = { actor: "user" as const, actorId: "test" };
  try { store.inTransaction(() => { for (const title of titles) store.create({ title, planned_date: today }, access); }); } finally { store.close(); }
  const statusOf = (title: string) => {
    const read = openTodoStore(homeDirectory, undefined, projectId!);
    try { return read.list(access).find(item => item.title === title)?.status; } finally { read.close(); }
  };
  // Keys the person presses: trusted input, delivered to whatever has the focus in the frame.
  const press = async (key: string, code: string, keyCode: number, modifiers = 0) => {
    await command("Input.dispatchKeyEvent", { type: key === "Enter" ? "keyDown" : "rawKeyDown", modifiers, key, code, windowsVirtualKeyCode: keyCode, ...(key === "Enter" ? { text: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: keyCode }, sessionId);
  };
  const focusedTitle = () => evaluate<string>("document.activeElement?.closest('[data-todo-row]')?.querySelector('.todo-title')?.textContent ?? ''");
  const picked = () => evaluate<string[]>("[...document.querySelectorAll('[data-todo-row][aria-selected=true] .todo-title')].map(node => node.textContent)");

  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("todo")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("todo")) await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("todo")}"]`);
  await waitFor("document.querySelectorAll('[data-todo-row]').length === 4");
  assert.deepEqual(await evaluate("[document.querySelector('[data-todo-rows]').getAttribute('role'), document.querySelector('[data-todo-rows]').getAttribute('aria-multiselectable')]"), ["listbox", "true"]);
  assert.equal(await evaluate("document.querySelector('[data-todo-view=today]').textContent"), "今天 4");
  await click("[data-todo-view=today]");
  await waitFor("document.querySelector('[data-todo-view=today]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('[data-todo-row]').length === 4");
  // Created in one moment, the rows keep Todo's own order; the checks follow the order on the page.
  const order = await evaluate<string[]>("[...document.querySelectorAll('[data-todo-row] .todo-title')].map(node => node.textContent)");
  assert.deepEqual([...order].sort(), [...titles].sort());

  // One Tab stop on the list; Space picks, Shift+↓ picks a run, Esc lets go; nothing opens or changes on the way.
  await waitFor("[...document.querySelectorAll('[data-todo-row]')].filter(row => row.tabIndex === 0).length === 1");
  await click("[data-todo-summary]");
  await evaluate("document.querySelector('[data-todo-row]').focus()");
  await press(" ", "Space", 32);
  await waitFor("document.querySelector('[data-todo-batch-count]').textContent === '已选 1 项'");
  await press("ArrowDown", "ArrowDown", 40, 8);
  await press("ArrowDown", "ArrowDown", 40, 8);
  await waitFor("document.querySelector('[data-todo-batch-count]').textContent === '已选 3 项'");
  assert.deepEqual(await picked(), order.slice(0, 3));
  assert.equal(await focusedTitle(), order[2]);
  await press("Escape", "Escape", 27);
  await waitFor("document.querySelector('[data-todo-batch]').hidden");
  assert.deepEqual(await picked(), []);
  await press("a", "KeyA", 65, 2);
  await waitFor("document.querySelector('[data-todo-batch-count]').textContent === '已选 4 项'");
  await press("Escape", "Escape", 27);
  await waitFor("document.querySelector('[data-todo-batch]').hidden");
  // ⌘/Ctrl+click adds a row to the picked ones and opens no tab; the open todo stays closed.
  await evaluate(`document.querySelectorAll('[data-todo-row]')[1].querySelector('.todo-title').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))`);
  await waitFor("document.querySelector('[data-todo-batch-count]').textContent === '已选 1 项'");
  assert.equal(await evaluate("document.querySelector('[data-todo-stage-workspace]').hidden"), true);
  await press("Escape", "Escape", 27);
  // Shift+click on a box picks the run from the last row picked, and every box shows what is picked.
  await evaluate("document.querySelector('[data-todo-row]').focus()");
  await press(" ", "Space", 32);
  await evaluate(`document.querySelectorAll('[data-todo-row]')[2].querySelector('[data-todo-pick]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))`);
  await waitFor("document.querySelector('[data-todo-batch-count]').textContent === '已选 3 项'");
  await waitFor("[...document.querySelectorAll('[data-todo-row]')].every(row => row.querySelector('[data-todo-pick]').checked === (row.getAttribute('aria-selected') === 'true'))");
  await press("Escape", "Escape", 27);
  await waitFor("document.querySelector('[data-todo-batch]').hidden");
  assert.equal(statusOf(order[0]), "open", "picking writes nothing");

  // Ticking in a row: → reaches the done button, Enter ticks it; the row leaves 今天 and the keyboard is on the next one's.
  await evaluate("document.querySelector('[data-todo-row]').focus()");
  const topOf = (title: string) => evaluate<number>(`Math.round([...document.querySelectorAll('[data-todo-row]')].find(row => row.querySelector('.todo-title').textContent === ${JSON.stringify(title)}).getBoundingClientRect().top)`);
  const firstTop = await topOf(order[0]);
  await press("ArrowRight", "ArrowRight", 39);
  assert.equal(await evaluate("document.activeElement?.matches('[data-todo-done]')"), true);
  await press("Enter", "Enter", 13);
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === '已完成「${order[0]}」' && document.querySelectorAll('[data-todo-row]').length === 3`);
  assert.equal(statusOf(order[0]), "done");
  assert.equal(await evaluate("document.activeElement?.matches('[data-todo-done]')"), true);
  assert.equal(await focusedTitle(), order[1]);
  // The next row took the place of the ticked one: the note about it floats at the foot and pushes nothing down.
  assert.equal(await topOf(order[1]), firstTop);
  assert.equal(await evaluate("document.querySelector('[data-todo-view=today]').textContent"), "今天 3");
  // The list is read again after a tick. That read is held here, so the next tick is refused before this one has said it is done.
  // The frame may run in its own process, so its requests are held where they are sent from.
  const pattern = { patterns: [{ urlPattern: "*/items/*/status*" }, { urlPattern: "*/items?*" }] }, reads: (() => Promise<unknown>)[] = [];
  let refusing = false, holding = true;
  const refuse = browser.on("Fetch.requestPaused", (params, session) => {
    const { requestId } = params, { method } = params.request as { method: string };
    const say = (what: "Fetch.failRequest" | "Fetch.continueRequest", more = {}) => session && session !== sessionId ? frameCommand(what, { requestId, ...more }) : command(what, { requestId, ...more }, sessionId);
    if (method === "GET" && holding) reads.push(() => say("Fetch.continueRequest"));
    else void (refusing && method !== "GET" ? say("Fetch.failRequest", { errorReason: "ConnectionFailed" }) : say("Fetch.continueRequest"));
  });
  await command("Fetch.enable", pattern, sessionId);
  await frameCommand("Fetch.enable", pattern);
  await press("Enter", "Enter", 13);
  await waitFor(`document.querySelectorAll('[data-todo-row]').length === 2 && document.querySelector('[data-todo-view=today]').textContent === '今天 2'`);
  assert.equal(statusOf(order[1]), "done");
  assert.equal(await focusedTitle(), order[2]);

  // Todo refuses the next tick: the row is put back as a todo, says so, and the same press ticks it once Todo answers again.
  await untilPasses(() => assert.ok(reads.length, "the list is being read after the tick before"), { timeout: 10_000 });
  refusing = true;
  await press("Enter", "Enter", 13);
  // What went wrong is the platform's failure sentence; the row itself shows the todo is still open.
  const refusal = "!document.querySelector('[data-todo-note]').hidden && document.querySelector('[data-todo-note]').classList.contains('is-error')";
  await waitFor(refusal);
  // The tick before comes to its end now: what is said about the refused one stays.
  holding = false;
  for (const go of reads) await go();
  await evaluate("new Promise(done => setTimeout(done, 500))");
  assert.equal(await evaluate(refusal), true, "a refused tick is not covered by the one before it");
  assert.equal(statusOf(order[2]), "open");
  assert.deepEqual(await evaluate(`(() => { const row = [...document.querySelectorAll('[data-todo-row]')].find(node => node.textContent.includes(${JSON.stringify(order[2])})); const done = row.querySelector('[data-todo-done]');
    return [done.classList.contains('is-done'), row.hasAttribute('data-dimmed'), done.getAttribute('aria-label'), document.activeElement === done]; })()`), [false, false, `完成「${order[2]}」`, true]);
  refuse();
  await command("Fetch.disable", {}, sessionId);
  await frameCommand("Fetch.disable", {});
  await press("Enter", "Enter", 13);
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === '已完成「${order[2]}」' && document.querySelectorAll('[data-todo-row]').length === 1`);
  assert.equal(statusOf(order[2]), "done");

  // In 已完成 the done rows step back with their buttons at full strength.
  await click("[data-todo-view=closed]");
  await waitFor("document.querySelectorAll('[data-todo-row]').length === 3");
  assert.equal(await evaluate("[...document.querySelectorAll('[data-todo-row]')].every(row => row.hasAttribute('data-dimmed'))"), true);
});

test("113-B2 Todo continues the list and history, and an Assistant edit reaches the open detail", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, localHost } = browser;
  assert.ok(localHost);
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const access = { actor: "user" as const, actorId: "test" };
  let id: string;
  try {
    id = store.inTransaction(() => {
      for (let i = 0; i < 50; i++) store.create({ title: `先处理 ${i}`, due_date: "2020-01-01" }, access);
      const { item } = store.create({ title: "最后一项" }, access);
      for (let i = 1; i <= 50; i++) store.update(item.id, { notes: `第 ${i} 次校对` }, access);
      return item.id;
    });
  } finally { store.close(); }
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("todo")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("todo")) await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("todo")}"]`);
  await click("[data-todo-view=all]");
  const row = `[data-todo-row="${id}"]`;
  await waitFor("!document.querySelector('[data-todo-more]').hidden");
  assert.equal(await evaluate(`!!document.querySelector('${row}')`), false);
  await click("[data-todo-more]");
  await waitFor(`!!document.querySelector('${row}') && document.querySelector('[data-todo-more]').hidden`);
  await click(`${row} .todo-title`);
  await waitFor("document.querySelector('[data-todo-field=title]').value === '最后一项'");
  await click("[data-todo-history-fold] > summary");
  assert.equal(await evaluate("document.querySelector('[data-todo-history]').textContent.includes('创建')"), false);
  await click("[data-todo-history-more]");
  await waitFor("document.querySelector('[data-todo-history]').textContent.includes('创建') && document.querySelector('[data-todo-history-more]').hidden");

  const actions = localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: projectId! }));
  await actions.invoke({ actor_id: "assistant", project_id: projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [...TODO_ACTION_PERMISSIONS] },
    todoActions.update, { id, title: "已从助理更新" });
  await waitFor(`document.querySelector('[data-todo-field=title]').value === '已从助理更新' && document.querySelector('${row}')?.textContent.includes('已从助理更新')`);
  assert.equal(await evaluate("document.querySelector('[data-todo-history-fold]').open"), true);
});

test("Todo reminders and the project home: a due reminder shows once, later and got-it act on it, Recent shows Todo's declared events and its own section what is to be done", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
  const { evaluate, waitFor, click } = child;
  const everything = { actor: "user" as const, actorId: "test" };
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const now = Date.now();
  let dueId = "", missedId = "", overdueId = "";
  try {
    dueId = store.create({ title: "交报销单", remind_at: new Date(now - 5 * 60_000).toISOString() }, everything).item.id;
    missedId = store.create({ title: "给妈妈打电话", remind_at: new Date(now - 3 * 3_600_000).toISOString() }, everything).item.id;
    const yesterday = new Date(now - 86_400_000);
    overdueId = store.create({ title: "逾期的方案", due_date: `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}` }, everything).item.id;
  } finally { store.close(); }
  const output = new URL(`../${specEvidenceDirectory("specs/archive/todo-plugin/verification")}/`, import.meta.url);
  const screenshot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(output, { recursive: true });
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await writeFile(new URL(`todo-${name}-1440.png`, output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const read = (id: string) => { const opened = openTodoStore(homeDirectory, undefined, projectId!); try { return opened.get(id, everything); } finally { opened.close(); } };
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);

  // Todo declares reminder events for Recent, and what is to be done for a section of its own (118-3).
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  // Decision 88 / D8: Recent loads after the Home shell. Check the titles and their placement in the same render.
  const home = await until(() => browser.evaluate<{ ids: string[]; recent: string; listed: string[] } | null>(`(() => {
    const surface = document.querySelector('[data-work-surface=home]')?.cloneNode(true);
    if (!surface) return null;
    const rows = [...surface.querySelectorAll('[data-home-recent]')];
    const ids = rows.map(row => row.dataset.homeRecent), recent = rows.map(row => row.textContent).join(' ');
    return { ids, recent, listed: [...surface.querySelectorAll('[data-home-subject-kind=todo_item]')].map(row => row.dataset.homeSubjectId) };
  })()`), snapshot => [dueId, overdueId].every(id => snapshot?.ids.some(key => key.includes(id)) && snapshot.listed.includes(id)), "Home did not show the seeded Todo reminders");
  assert.ok(home);
  assert.match(home.recent, /交报销单/);
  assert.match(home.recent, /逾期的方案/);
  assert.equal(home.listed[0], overdueId, "what is late comes first");
  assert.equal(new Set(home.listed).size, home.listed.length, "each is listed once");
  await screenshot("home");

  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("todo")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("todo")) await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("todo")}"]`);
  await waitFor("!document.querySelector('[data-todo-reminders]').hidden && document.querySelectorAll('[data-todo-reminder]').length === 2");
  assert.match(String(await evaluate("document.querySelector('[data-todo-reminders]').textContent")), /未确认 ·/);
  await screenshot("reminders");
  await click(`[data-todo-reminder="${dueId}"] .todo-reminder-text button`);
  await waitFor("!document.querySelector('[data-todo-stage-workspace]').hidden && document.querySelector('[data-todo-field=title]').value === '交报销单'");
  await click("[data-todo-back]");
  await waitFor("document.querySelector('[data-todo-stage-workspace]').hidden");

  // Keep the original menu intact while the wall clock advances twenty minutes.
  const clickedAt = now + 20 * 60_000;
  await evaluate(`globalThis.originalDate = Date; globalThis.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [${clickedAt}])); }
    static now() { return ${clickedAt}; }
  };`);
  await click(`[data-todo-reminder="${dueId}"] .todo-reminder-later > summary`);
  await click(`[data-todo-reminder="${dueId}"] [data-todo-reminder-later]`);
  await waitFor("document.querySelector('[data-todo-note-text]').textContent.startsWith('将于')");
  await evaluate("globalThis.Date = globalThis.originalDate");
  assert.equal(Date.parse(read(dueId).remind_at!), clickedAt + 15 * 60_000);
  await waitFor("document.querySelectorAll('[data-todo-reminder]').length === 1");
  await click("[data-todo-reminder] [data-todo-reminder-ack]");
  await waitFor("document.querySelector('[data-todo-reminders]').hidden");
  assert.equal(read(overdueId).status, "open");
  await waitFor(`document.querySelector('[data-todo-row="${dueId}"] .todo-meta-part--remind')`);
  await waitFor(`document.querySelector('[data-todo-row="${missedId}"]')`);
  assert.ok(read(missedId).reminder_acknowledged_at);
  await waitFor(`!document.querySelector('[data-todo-row="${missedId}"] .todo-meta-part--remind')`);
});

test("Organizing results wait in Todo: the person ticks, edits, adds and ignores; nothing is added before they choose", { timeout: 120_000 }, async t => {
  const answer = JSON.stringify({
    candidates: [
      { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五中午前收到", owner: { who: "你", stated: true }, due: { phrase: "周五中午", when: { kind: "weekday", weekday: 5, time: "12:00" } },
        evidence: [{ material: 1, excerpt: "请周五中午前发新版方案" }], uncertain: ["发给谁没写，推测是张总"], depends_on: ["c2"] },
      { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, phrase: null },
        waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
      { ref: "c3", kind: "suggestion", title: "今天催小李确认预算", why: "预算确认影响周五交付", owner: { who: "你", stated: false }, due: { date: null, phrase: null },
        evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    ],
    reference_only: [{ summary: "下周团建改到周四（通知）", material: 1 }],
  });
  const browser = await openGoalBrowser(t, true, undefined, async () => answer, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, localHost } = browser;
  assert.ok(localHost);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
  const { evaluate, waitFor, click } = child;
  const everything = { actor: "user" as const, actorId: "test" };
  const items = () => { const store = openTodoStore(homeDirectory, undefined, projectId!); try { return store.list(everything); } finally { store.close(); } };
  // The Assistant's path: an agent asks Todo to organize; the result waits for the person.
  await localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: projectId! })).invoke({ actor_id: "assistant", project_id: projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [...TODO_ACTION_PERMISSIONS] }, todoOrganizeActions.extract,
    { title: "整理：张总的邮件", materials: [{ title: "张总：新版方案", received_at: "2026-09-28T09:00:00+08:00", text: "小王你好，请周五中午前发新版方案，预算等小李确认。另外，下周的团建改到周四，大家知悉。" }] });
  assert.equal(items().length, 0, "整理不会直接新建待办");
  const output = new URL(`../${specEvidenceDirectory("specs/archive/todo-plugin/verification")}/`, import.meta.url);
  const screenshot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(output, { recursive: true });
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await writeFile(new URL(`todo-${name}-1440.png`, output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("todo")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("todo")) await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("todo")}"]`);
  await waitFor("!document.querySelector('[data-todo-view=review]').hidden && document.querySelector('[data-todo-view=review]').textContent.includes('3')");
  await click("[data-todo-view=review]");
  await waitFor("document.querySelectorAll('[data-todo-candidate]').length === 3");
  assert.equal(await evaluate("document.querySelector('[data-todo-search]').checkVisibility()"), false);
  const zh = pageText("zh", "todo"), apply = zh("todo.review.apply-add", { count: 2 });
  assert.equal(await evaluate("document.querySelector('[data-todo-apply]').textContent"), apply);
  const review = String(await evaluate("document.querySelector('[data-todo-review]').textContent"));
  assert.ok(review.includes(zh("todo.review.reference-count", { count: 1 })));
  assert.ok(review.includes(zh("common.punctuation.quoted", { value: "请周五中午前发新版方案" })));
  assert.ok(await evaluate("document.querySelector('[data-todo-candidate] .todo-meta-part--due')?.textContent.includes('12:00')"));
  await screenshot("review");

  // Edit before adding, then add the two ticked ones.
  await click("[data-todo-candidate-edit-toggle]");
  await waitFor("document.querySelector('[data-todo-candidate-field=title]')");
  await evaluate(enterText("[data-todo-candidate-field=title]", "发送新版方案给张总"));
  await evaluate(`(() => { const node = document.querySelector('[data-todo-candidate-field=due_date]'); node.value = ''; node.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await click("[data-todo-candidate-edit-toggle]");
  await waitFor("!document.querySelector('[data-todo-candidate] .todo-meta-part--due')");
  await click("[data-todo-apply]");
  await waitFor(`document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(zh("todo.note.processed", { what: apply }))}`);
  assert.deepEqual(items().map(item => item.title).sort(), ["发送新版方案给张总", "等待小李确认预算"]);
  const added = items().find(item => item.title === "发送新版方案给张总")!;
  assert.deepEqual([added.due_date, added.due_time], [null, null]);
  await waitFor("document.querySelector('[data-todo-ignore-rest]') && !document.querySelector('[data-todo-ignore-rest]').hidden");
  await click("[data-todo-ignore-rest]");
  await waitFor(`document.querySelector('[data-todo-review]').textContent.includes(${JSON.stringify(zh("todo.review.none-title"))})`);
  await click("[data-todo-view=all]");
  await waitFor("document.querySelector('[data-todo-search]').checkVisibility() && document.querySelectorAll('[data-todo-row]').length === 2");
  assert.equal(items().length, 2);
});

test("Todo keeps a confirmed review and its undo when reloading the list fails", { timeout: 120_000 }, async t => {
  const answer = JSON.stringify({ reference_only: [], candidates: [
    { kind: "request", title: "Check totals", owner: { who: "Lee", stated: true }, evidence: [{ material: 1, excerpt: "Check totals" }] },
    { kind: "suggestion", title: "Send report", evidence: [{ material: 1, excerpt: "Send report" }] },
  ] });
  const project = await todoUser(t, answer);
  if (!project) return;
  const { batch } = await project.user.invoke(todoOrganizeActions.extract, { materials: [{ title: "Mail", text: "Check totals. Send report." }] });
  const { evaluate, waitFor, click } = await project.open();
  await waitFor("!document.querySelector('[data-todo-view=review]').hidden");
  await click("[data-todo-view=review]");
  await waitFor("document.querySelectorAll('[data-todo-candidate]').length === 2");
  const pending = '[data-todo-candidate="' + batch.candidates[1]!.candidate_id + '"]';
  const title = "[data-todo-candidate-field=title]", other = pending + " " + title;
  await click("[data-todo-candidate-edit-toggle]");
  await waitFor("document.querySelector('[data-todo-candidate-field=title]')");
  await evaluate(enterText(title, "Check final totals"));
  await evaluate(enterText("[data-todo-candidate-field=due_date]", "2030-05-03"));
  await evaluate(interceptTodo("/apply", { hold: true, failRead: "/organize" }));
  await click("[data-todo-apply]");
  await waitFor("window.todoRequests.writes === 1");
  await click(pending + " [data-todo-candidate-edit-toggle]");
  await waitFor(`document.querySelector(${JSON.stringify(other)})`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-todo-candidate-field=title]')].map(field => field.disabled)"), [true, false]);
  await evaluate(enterText(other, "Send final report"));
  await evaluate("window.todoRequests.send()");
  await waitFor(readBackAfterWrite);
  const tasks = async () => (await project.user.invoke(todoActions.list, { view: "all" })).items.map(item => [item.title, item.due_date]);
  assert.deepEqual(await tasks(), [["Check final totals", "2030-05-03"]]);
  assert.equal(await evaluate("window.todoRequests.writes"), 1);
  const selected = "document.querySelector('[data-todo-pick-candidate]').disabled";
  assert.equal(await evaluate("document.querySelector('[data-todo-undo]').hidden"), false);
  const zh = pageText("zh", "todo"), result = zh("todo.note.processed", { what: zh("todo.review.apply-add", { count: 1 }) });
  assert.equal(await evaluate("document.querySelector('[data-todo-note-text]').textContent"),
    zh("todo.note.changed-refresh-failed", { result }) + zh("common.directory-list.refresh"));
  assert.equal(await evaluate(selected), true);
  assert.equal(await evaluate("document.querySelector('[data-todo-apply]').disabled"), true);
  const edits = () => evaluate("[...document.querySelectorAll('[data-todo-candidate-field=title]')].map(field => field.value)");
  assert.deepEqual(await edits(), ["Send final report"]);
  assert.equal(await evaluate("document.querySelector('[data-todo-ignore-rest]').hidden"), false);
  assert.equal(await evaluate("document.querySelectorAll('[data-todo-candidate-ignore]:enabled').length"), 1);
  await click(pending + " [data-todo-pick-candidate]");
  await waitFor("!document.querySelector('[data-todo-apply]').disabled");
  assert.equal(await evaluate(selected), true);
  assert.equal(await evaluate("document.querySelector('[data-todo-ignore-rest]').hidden"), true);
  await evaluate("window.todoRequests.release()");
  await click("[data-todo-undo]");
  await waitFor("!document.querySelector('[data-todo-apply]').disabled && !" + selected);
  assert.deepEqual(await tasks(), []);
  assert.deepEqual(await edits(), ["Check final totals", "Send final report"]);
  assert.equal(await evaluate("document.querySelector('[data-todo-candidate-field=due_date]').value"), "2030-05-03");
  const current = (await project.user.invoke(todoOrganizeActions.get, { id: batch.batch_id })).batch;
  assert.ok(current.candidates.every(candidate => !candidate.decision));
});

test("Copied Todo batches keep edits, choices and Ignore on the batch the person selected", { timeout: 120_000 }, async t => {
  const answer = JSON.stringify({ reference_only: [], candidates: [{ kind: "request", title: "Check totals",
    owner: { who: "Lee", stated: true }, evidence: [{ material: 1, excerpt: "Check totals" }] }] });
  const project = await todoUser(t, answer);
  if (!project) return;
  const { batch } = await project.user.invoke(todoOrganizeActions.extract, { materials: [{ title: "Mail", text: "Check totals" }] });
  const kind = TODO_BATCH_SUBJECT_KIND;
  const { record } = await project.user.invoke(todoActions.placementExport, { subject: { kind, id: batch.batch_id } });
  const copy = await project.user.invoke(todoActions.placementPut, { kind, record, request_id: "review-copy" });
  assert.notEqual(copy.subject.id, batch.batch_id);

  const { evaluate, waitFor, click } = await project.open();
  await waitFor("!document.querySelector('[data-todo-view=review]').hidden");
  await click("[data-todo-view=review]");
  await waitFor("document.querySelectorAll('[data-todo-batch-review]').length === 2");
  // The batches have identical creation times. Use the displayed order to target the second copy.
  const order = await evaluate<string[]>("[...document.querySelectorAll('[data-todo-batch-review]')].map(section => section.dataset.todoBatchReview)");
  const section = (index: number) => '[data-todo-batch-review="' + order[index] + '"] ';
  await click(section(1) + "[data-todo-pick-candidate]");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-todo-pick-candidate]')].map(box => box.checked)"), [true, false]);

  await click(section(0) + "[data-todo-candidate-edit-toggle]");
  await waitFor("document.querySelector('[data-todo-candidate-field=title]')");
  assert.equal(await evaluate("document.querySelectorAll('[data-todo-candidate-field=title]').length"), 1);
  // Type in the first copy while a write to the second is in flight. Its refresh must not consume this edit or selection.
  await evaluate(interceptTodo("/apply", "hold"));
  await click(section(1) + "[data-todo-candidate-ignore]");
  await waitFor("window.todoRequests.writes === 1");
  const field = section(0) + "[data-todo-candidate-field=title]", title = "Check  invoices\nand receipts";
  await evaluate(enterText(field, title));
  await evaluate("document.activeElement.setSelectionRange(2, 5); window.todoRequests.release()");
  await waitFor("document.querySelectorAll('[data-todo-batch-review]').length === 1");
  assert.deepEqual(await evaluate(`[document.activeElement.matches(${JSON.stringify(field)}), document.activeElement.value,
    document.activeElement.selectionStart, document.activeElement.selectionEnd]`), [true, title, 2, 5]);
  const read = async (index: number) => (await project.user.invoke(todoOrganizeActions.get, { id: order[index]! })).batch.candidates[0]!.decision;
  assert.equal((await read(1))?.action, "ignored");
  assert.equal(await read(0), null);
  await click(section(0) + "[data-todo-apply]");
  await waitFor("document.querySelectorAll('[data-todo-batch-review]').length === 0");
  const saved = await project.user.invoke(todoActions.get, { id: (await read(0))!.item_id! });
  assert.equal(saved.item.title, title);
});

// Frontend flow walk V-4: the tab strip scrolls sideways to keep the chosen view in sight, and only the strip. Opening one organize
// result by its id puts that batch at the top of the review list; revealing the tab must not scroll the list back up over it.
test("390px: opening an organize result by id keeps that batch in view", { timeout: 120_000 }, async t => {
  const answer = JSON.stringify({
    candidates: [
      { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true }, due: { date: null, time: null, phrase: null },
        evidence: [{ material: 1, excerpt: "请周五前发新版方案" }] },
      { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, phrase: null },
        waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
      { ref: "c3", kind: "suggestion", title: "今天催小李确认预算", why: "预算确认影响周五交付", owner: { who: "你", stated: false }, due: { date: null, phrase: null },
        evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    ],
    reference_only: [],
  });
  const browser = await openGoalBrowser(t, true, undefined, async () => answer, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, localHost } = browser;
  assert.ok(localHost);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
  const { evaluate, waitFor, click } = child;
  for (const name of ["张总", "李主管", "赵经理", "陈老师", "周女士"]) {
    await localHost.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: projectId! })).invoke({ actor_id: "assistant", project_id: projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [...TODO_ACTION_PERMISSIONS] }, todoOrganizeActions.extract,
      { title: `整理：${name}的邮件`, materials: [{ title: `${name}：新版方案`, text: `${name}：请周五前发新版方案，预算等小李确认。` }] });
  }
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 700, deviceScaleFactor: 1, mobile: true }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface-open="${builtinPluginUuid("todo")}"]')`);
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== builtinPluginUuid("todo")) await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("todo")}"]`);
  await waitFor("!document.querySelector('[data-todo-view=review]').hidden");
  await click("[data-todo-view=review]");
  await waitFor("document.querySelectorAll('[data-todo-batch-review]').length === 5");
  const last = String(await evaluate("[...document.querySelectorAll('[data-todo-batch-review]')].pop().dataset.todoBatchReview"));
  // The result named by the Assistant or by search: Todo reloads the review list and brings that batch to the top.
  await evaluate(`(() => { document.querySelector('[data-todo=workbench]').dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: 'batch:${last}' } })); })()`);
  await waitFor(`document.querySelector('[data-todo=directory]').scrollTop > 0 &&
    document.querySelector('[data-todo-batch-review="${last}"]').getBoundingClientRect().top < document.querySelector('[data-todo=directory]').getBoundingClientRect().bottom`);
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const seen = await evaluate<{ scrolled: number; gap: number; below: number }>(`(() => { const list = document.querySelector('[data-todo=directory]'), box = list.getBoundingClientRect(),
    top = document.querySelector('[data-todo-batch-review="${last}"]').getBoundingClientRect().top; return { scrolled: list.scrollTop, gap: Math.round(top - box.top), below: Math.round(box.bottom - top) }; })()`);
  assert.ok(seen.scrolled > 0, `the list was scrolled down to the batch: ${JSON.stringify(seen)}`);
  assert.ok(seen.gap >= -1 && seen.below > 120, `the batch sits at the top of what the person sees, not scrolled away again: ${JSON.stringify(seen)}`);
});

test("the Assistant's work on a to-do that cannot be read is not taken for none: what was read stays, and nothing is handed over again", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser, todo = builtinPluginUuid("todo");
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  let id: string;
  try { id = store.create({ title: "复核交付" }, { actor: "user", actorId: "test" }).item.id; } finally { store.close(); }
  // No conversation runs here, so what the Assistant would list is stood in for.
  browser.observePageClient(todo, `
    window.reads = "off"; window.asked = 0; window.sent = []; window.works = [{ work_id: "w1", title: "复核交付", state: "waiting-input", results: [] }];
    window.addEventListener("molis:assistant-message", event => { if (event.detail.purpose === "delegate") window.sent.push(event.detail.work_id ?? "new"); });
    const real = host.invokeAction.bind(host);
    host = new Proxy(host, { get: (target, key) => key !== "invokeAction" ? Reflect.get(target, key, target) : async (ref, input) => {
      if (ref.capability_id !== "assistant.works.related") return real(ref, input);
      window.asked++;
      if (window.reads === "off") throw new Error("连不上服务");
      return { works: window.works };
    } });`);
  const page = await pluginFrameBrowser(t, browser, todo);
  const shown = () => page.evaluate<{ alert: string; work: boolean; delegate: boolean }>(`(() => { const seen = selector => { const node = document.querySelector(selector); return node?.checkVisibility() ? node.textContent.trim() : ""; };
    return { alert: seen("[data-todo-works-alert-text]"), work: !!seen("[data-todo-continue-work=w1]"), delegate: !!seen("[data-todo-delegate]") }; })()`);
  const asked = () => page.evaluate<number>("window.asked"), idle = "!document.querySelector('[data-todo-delegate]').disabled";
  const failed = "助理的工作刷新失败：连不上服务";
  await browser.setViewport(1440, 950);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${todo}` }, sessionId));
  await browser.surfaceReady(todo);
  await page.click("[data-todo-view=all]");
  await page.waitFor(`!!document.querySelector('[data-todo-row="${id}"]')`);
  await page.click(`[data-todo-row="${id}"] .todo-title`);
  await page.waitFor("document.querySelector('[data-todo-works-alert]').checkVisibility()");
  assert.deepEqual(await shown(), { alert: failed, work: false, delegate: true });

  let before = await asked();
  await page.click("[data-todo-delegate]");
  await page.waitFor(`window.asked > ${before} && ${idle}`);
  assert.deepEqual(await page.evaluate("window.sent"), [], "nothing is handed over while it is not known whether work is going on");

  await page.evaluate("window.reads = 'on'");
  await page.click("[data-todo-works-retry]");
  await page.waitFor("!document.querySelector('[data-todo-works-alert]').checkVisibility()");
  assert.deepEqual(await shown(), { alert: "", work: true, delegate: false });

  await page.evaluate("window.reads = 'off'");
  notifyPluginPage(browser, todo);
  await page.waitFor("document.querySelector('[data-todo-works-alert]').checkVisibility()");
  assert.deepEqual(await shown(), { alert: failed, work: true, delegate: false }, "the work read earlier stays");

  await page.evaluate("window.reads = 'on'; window.works = []");
  notifyPluginPage(browser, todo);
  await page.waitFor("document.querySelector('[data-todo-delegate]').checkVisibility()");
  assert.deepEqual(await shown(), { alert: "", work: false, delegate: true });

  // Begun elsewhere since: pressing goes on with that work.
  await page.evaluate("window.works = [{ work_id: 'w1', title: '复核交付', state: 'running', results: [] }]");
  before = await asked();
  await page.click("[data-todo-delegate]");
  await page.waitFor("window.sent.length > 0");
  assert.deepEqual(await page.evaluate("window.sent"), ["w1"]);
  assert.ok(await asked() > before);
});

test("Todo third receipt survives a list error, a refused undo and an uncertain undo", { timeout: 90_000 }, async t => {
  const page = await openBatch(t);
  if (!page) return;
  const { b, frame, pick, dates } = page;
  const shift = "[data-todo-batch-action=shift]", undo = "[data-todo-note] [data-todo-undo]", retry = "[data-todo-note] [data-todo-read-back]";
  const visible = (selector: string) => frame.waitFor(`document.querySelector('${selector}')?.checkVisibility()`);
  const missList = async (button: string) => {
    const gate = await sendBarrier(b, [{ urlPattern: "*/api/plugins/*/items*", requestStage: "Request" }], "GET");
    try {
      await frame.click(button);
      await gate.drop(await gate.next());
      await visible(retry);
    } finally { await gate.close(); }
    await visible(undo);
  };
  const refresh = async () => {
    await frame.click(retry);
    await frame.waitFor(`!document.querySelector('${retry}')`);
    await visible(undo);
  };
  await frame.evaluate(enterText("[data-todo-quick-input]", "确认东门放映时间"));
  await missList("[data-todo-quick-submit]");
  const added = pageText("zh", "todo")("todo.note.added", { title: "确认东门放映时间" });
  assert.ok((await frame.evaluate<string>("document.querySelector('[data-todo-note-text]').textContent")).includes(added));
  assert.equal(dates().length, 3);
  await refresh();
  assert.equal(dates().length, 3);
  await frame.click(undo);
  await frame.waitFor("document.querySelector('[data-todo-note-text]').textContent === '已撤销'");
  assert.deepEqual(dates(), ["2026-12-31", "2026-12-31"]);

  await pick(); await frame.click(shift); await visible(undo);
  await frame.click(undo);
  await frame.waitFor("document.querySelector('[data-todo-note-text]').textContent === '已撤销'");
  await pick();
  await missList(shift);
  assert.deepEqual(dates(), ["2027-01-01", "2027-01-01"]);
  await refresh();
  assert.deepEqual(dates(), ["2027-01-01", "2027-01-01"]);
  const refusal = await sendBarrier(b, [{ urlPattern: "*/api/plugins/*/revert*", requestStage: "Request" }], "POST");
  try {
    await frame.click(undo);
    const { requestId } = await refusal.next();
    await b.command("Fetch.fulfillRequest", { requestId, responseCode: 403,
            responseHeaders: [{ name: "Content-Type", value: "application/json" }],
            body: Buffer.from(JSON.stringify({ code: "actions.forbidden", error: "此次操作已被拒绝" })).toString("base64") }, b.sessionId);
    await frame.waitFor("document.querySelector('[data-todo-note].is-error')");
    await visible(undo);
  } finally { await refusal.close(); }
  const lost = await sendBarrier(b, [{ urlPattern: "*/api/plugins/*/revert*", requestStage: "Response" }], "POST");
  try {
    await frame.click(undo);
    await lost.drop(await lost.next());
    await visible(retry);
    assert.equal(await frame.evaluate(`document.querySelector('${undo}').hidden`), true);
  } finally { await lost.close(); }
  await frame.click(retry);
  await frame.waitFor(`!document.querySelector('${retry}')`);
  assert.deepEqual(dates(), ["2026-12-31", "2026-12-31"]);
});
