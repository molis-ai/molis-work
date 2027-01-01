import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { assertLayoutClean } from "./fixtures/layout-audit.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore, openTodoStore } from "./fixtures/plugin-home-stores.js";

// 119-2: words in hand become a to-do (or several, or part of a document) from where they are: shown first, made on one press, taken back whole.
const PAGES = builtinPluginUuid("pages"), TODO = builtinPluginUuid("todo");
const LINES = ["17:30 在露台集合，领工作牌和手电筒", "18:00 两位同事去东门"];
/** The first paragraph's words, selected as a person does: three clicks, one right after the other. */
async function threeClicks({ command, sessionId }: Pick<NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, "command" | "sessionId">, frame: Awaited<ReturnType<typeof pluginFrameBrowser>>) {
  const at = await frame.point("[data-pages-editor] .ProseMirror > p");
  await Promise.all([1, 2, 3].flatMap(clickCount => ["mousePressed", "mouseReleased"].map(type =>
    command("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount }, sessionId))));
}
const PANEL = "document.querySelector('.mw-make')", CARD = "document.querySelector('.placement-toast')";

test("selected words open what will be made, with what it needs; made on one press, moved, split, added to a document and taken back", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["pages", "todo", "inbox", "feed"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate, setViewport } = browser;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const frame = await pluginFrameBrowser(t, browser, PAGES);
  const pages = <T>(read: (store: ReturnType<typeof openPagesStore>) => T): T => { const store = openPagesStore(homeDirectory, projectId!); try { return read(store); } finally { store.close(); } };
  const todos = () => { const store = openTodoStore(homeDirectory, undefined, projectId!); try { return store.list({ actor: "user", actorId: "test" }); } finally { store.close(); } };
  const paragraphs = (lines: readonly string[]) => ({ type: "doc" as const, content: lines.map((text, at) => ({ type: "paragraph", attrs: { id: `p${at}` }, content: [{ type: "text", text }] })) });
  const [from, into] = pages(store => [store.create({ title: "志愿者提醒", body: paragraphs(LINES) }).id, store.create({ title: "入场指引", body: paragraphs(["原有的一段"]) }).id]);
  const previous = pages(store => store.create({ title: "车辆调度", body: paragraphs(["只供查找"]) }));
  const shot = async (name: string) => {
    if (!process.env.BL_SCREENSHOT_DIR) return;
    const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(`${process.env.BL_SCREENSHOT_DIR}/make-${name}.png`, Buffer.from(data, "base64"));
  };
  const press = async (key: "Enter" | "Escape") => {
    const base = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
    await command("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", ...base, text: "\r" } : { type: "rawKeyDown", ...base }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
  };
  /** In a low window the panel lies over the bar, as any open dialog does: what is inside it is looked at. */
  const clean = async (where: string) => { await evaluate(`${PANEL}.setAttribute("data-audit-scope", "")`); await assertLayoutClean(evaluate, where); };
  const act = (name: string) => evaluate(`${PANEL}.querySelector('[data-make=${name}]').click()`);
  const lead = `${PANEL}?.querySelector('.mw-make__lead')`;
  const pressCard = (label: string) => evaluate(`[...${CARD}.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  const move = async () => { await pressCard("移动到…"); await waitFor(lead); };
  const undoTodos = async () => {
    await pressCard("撤销");
    await waitFor(`${CARD}?.textContent.includes('已撤销')`);
    assert.equal(todos().length, 0);
  };
  const editTitle = (value: string) => evaluate(`(() => { const field = ${lead}; field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event("input", { bubbles: true })); field.focus(); })()`);
  const open = async (locale: "zh" | "en" | "ja" = "zh", all = true) => {
    const where = encodeURIComponent(`/projects/${projectId}/?openPlugin=${PAGES}&openItem=${from}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${where}` }, sessionId));
    await select(all, locale);
  };
  const select = async (all: boolean, locale: "zh" | "en" | "ja" = "zh") => {
    await frame.waitFor("document.querySelectorAll('.ProseMirror > p').length >= 2");
    if (!all) await threeClicks(browser, frame);
    else {
      await frame.click("[data-pages-editor] .ProseMirror > p");
      await frame.evaluate(`(() => {
        const editor = document.querySelector('.ProseMirror'), range = document.createRange();
        editor.focus();
        range.setStart(editor.firstElementChild, 0); range.setEnd(editor.lastElementChild, editor.lastElementChild.childNodes.length);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      })()`);
    }
    await openPanel(locale);
  };
  const openPanel = async (locale: "zh" | "en" | "ja" = "zh") => {
    const entry = "[...document.querySelectorAll('.mw-ctx:not([hidden]) button[data-key^=\"intake.\"]')][0]";
    await waitFor(entry);
    const fee = pageText(locale)("workbench.make.selection-cost");
    assert.ok(await evaluate(`(() => {
      const note = ${entry}.querySelector('.mw-ctx__badge');
      return note?.checkVisibility() && note.innerText.includes(${JSON.stringify(fee)}) &&
        note.scrollWidth <= note.clientWidth && note.scrollHeight <= note.clientHeight;
    })()`), `drafting scope and possible charge visible before choosing in ${locale}`);
    await evaluate(`${entry}.click()`);
    // With no model the bar offers the directory's first entry; the panel puts the same words into any other.
    const todo = `[...${PANEL}?.querySelectorAll('[data-make=to]') ?? []].find(item => item.title === ${JSON.stringify(pageText(locale, "todo")("todo.intake.todo.verb"))})`;
    await waitFor(todo);
    if (await evaluate(`${todo}.getAttribute('aria-pressed') === 'false'`)) await evaluate(`${todo}.click()`);
    await waitFor(`${todo}?.getAttribute('aria-pressed') === 'true' && ${lead}?.value`);
  };

  // Shown before anything is made: the words, what it needs, and that no model is chosen.
  await open("zh", false);
  assert.equal(await evaluate(`${lead}.value`), LINES[0]);
  assert.deepEqual(await evaluate(`[...${PANEL}.querySelectorAll('.mw-make__need')].map(row => [row.querySelector('label').textContent, row.dataset.state, row.querySelector('small')?.textContent])`), [["截止日期", "blank", "留空表示不设截止日期"]]);
  await waitFor(`${PANEL}.textContent.includes('还未配置模型')`);
  assert.equal(todos().length, 0);
  await clean("the creation panel");
  await shot("one-zh");
  // Another entry shows its own name for the same words, and what the person gave the first is there when they come back to it.
  const to = (title: string) => evaluate(`[...${PANEL}.querySelectorAll('[data-make=to]')].find(item => item.title === ${JSON.stringify(title)}).click()`);
  const due = `${PANEL}?.querySelector('[data-field=due_date]')`;
  await evaluate(`(() => { const field = ${due}; field.value = "2026-12-25"; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await to("存为文档");
  await waitFor(`${lead}?.dataset.field === 'title' && ${lead}.value === ${JSON.stringify(LINES[0])}`);
  assert.equal(await evaluate(`Boolean(${PANEL}.querySelector('[data-make=split]'))`), false, "a destination without multiple never shows split");
  await to("添加为待办");
  await waitFor(`${due}?.value === '2026-12-25'`);
  // Escape puts it away and the words are still selected where they were.
  await press("Escape");
  await waitFor(`!${PANEL}`);
  assert.equal(await frame.evaluate("getSelection().toString()"), LINES[0]);
  await waitFor("document.querySelector('.mw-ctx:not([hidden]) button[data-key^=\"intake.\"]')");

  // An empty name cannot be made. What the person writes is what is made, with where it came from.
  await openPanel();
  await editTitle("");
  assert.equal(await evaluate(`${PANEL}.querySelector('[data-make=make]').disabled`), true);
  await editTitle("领工作牌");
  await press("Enter");
  await waitFor(`${CARD}?.textContent.includes('领工作牌')`, 20_000);
  assert.deepEqual(todos().map(item => [item.title, item.sources[0]?.subject?.id]), [["领工作牌", from]]);

  // 「移动到…」: the first is taken back only once the second is made — both for another creation entry and for attaching to an existing object.
  await move();
  assert.equal(todos().length, 1);
  await to("添加到收件箱");
  await waitFor(`${lead}?.value && ${PANEL}.querySelector('[data-make=to][aria-pressed=true]').title === '添加到收件箱'`);
  await act("make");
  await waitFor(`${CARD}?.textContent.includes('添加到收件箱')`, 20_000);
  assert.equal(todos().length, 0);

  // 「移动到…」→「加到已有的…」(`put()`): undoes the first item once added to an existing document.
  await select(false);
  await editTitle("待转移到文档");
  await press("Enter");
  await waitFor(`${CARD}?.textContent.includes('待转移到文档')`, 20_000);
  assert.equal(todos().length, 1);
  await move();
  await act("attach");
  await waitFor(`document.activeElement?.matches('[data-make-find]')`);
  await command("Input.insertText", { text: "入场指引" }, sessionId);
  await waitFor(`${PANEL}.querySelector('[data-make=take]')?.textContent.includes('入场指引')`, 30_000);
  await act("take");
  await waitFor(`${CARD}?.textContent.includes('入场指引')`, 20_000);
  assert.equal(todos().length, 0, "put() under 改放到 must undo the original todo once added");

  // One passage, two things: each can be left out, and all are taken back together.
  // A date the model gave that is not a date is shown with its line, and stays there to be corrected.
  await open("zh");
  await evaluate(`{ const send = window.fetch;
    window.fetch = async (input, init) => {
      if (!String(input?.url ?? input).includes("/api/contextual/draft") || !JSON.parse(init.body).complete) return send(input, init);
      const out = await (await send(input, init)).json();
      if (window.__down) return new Response(JSON.stringify({ ...out, fallback: { reason: "failed", message: "" } }), { status: 200, headers: { "content-type": "application/json" } });
      delete out.fallback;
      if (out.items?.length === 1) out.items.push(structuredClone(out.items[0]));
      const value = window.__impossibleDay ? "2026-02-29" : "下周五";
      for (const draft of out.items ?? [out]) { delete draft.fallback; draft.basis = "model"; draft.input.due_date = value; Object.assign(draft.form.find(item => item.field === "due_date"), { value, state: "missing" }); }
      return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
    }; }`);
  await act("split");
  const dates = `[...${PANEL}.querySelectorAll('.mw-make__item [data-field=due_date]')]`;
  await waitFor(`${dates}.length === 2 && ${PANEL}.querySelectorAll('.mw-make__item').length === 2`);
  assert.deepEqual(await evaluate(`${dates}.map(field => [field.value, field.closest('.mw-make__need').querySelector('small').textContent])`), [["", "下周五"], ["", "下周五"]]);
  assert.ok(await evaluate(`${PANEL}.innerText.includes(${JSON.stringify(pageText("zh")("workbench.make.selection-cost"))})`));
  await clean("several to be made");
  // The words have the whole line: what is under them starts no further left and ends no further right.
  assert.ok(await evaluate(`[...${PANEL}.querySelectorAll('.mw-make__item')].every(item => { const [words, need] = ['input[data-field=title]', '.mw-make__need'].map(at => item.querySelector(at).getBoundingClientRect()); return Math.abs(words.left - need.left) < 1 && Math.abs(words.right - need.right) < 1; })`));
  await shot("many-zh");
  await evaluate(`(() => { const field = ${dates}[0]; field.value = "2026-12-25"; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await act("make");
  await waitFor(`${CARD}?.textContent.includes('已创建 2 项')`, 20_000);
  assert.deepEqual(todos().map(item => [item.title, item.due_date ?? null]).sort(), [[LINES[0], "2026-12-25"], [LINES[1], null]].sort());
  await undoTodos();

  // Move one entry into two. The actual owner refuses the second write, then accepts just that item on retry.
  await select(true);
  const initial = "志愿者两项安排";
  await evaluate(`(() => { const field = ${lead}; field.value = ${JSON.stringify(initial)}; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await act("make");
  await waitFor(`${CARD}?.textContent.includes(${JSON.stringify(initial)})`);
  await evaluate(`[...${CARD}.querySelectorAll('button')].find(button => button.textContent === '移动到…').click()`);
  await waitFor(lead);
  await act("split");
  await waitFor(`${dates}.length === 2`);
  await evaluate(`{ const send = window.fetch;
    window.__attempts = [];
    window.fetch = (input, init) => {
      if (!String(input?.url ?? input).includes("/api/contextual/make")) return send(input, init);
      const body = JSON.parse(init.body);
      window.__attempts.push(body.inputs.map(row => row.title));
      if (window.__attempts.length === 1) delete body.inputs[1].title;
      return send(input, { ...init, body: JSON.stringify(body) });
    }; }`);
  await act("make");
  await waitFor(`${lead}?.value === ${JSON.stringify(LINES[1])} && ${PANEL}.innerText.includes(${JSON.stringify(pageText("zh")("workbench.make.move-progress", { made: 1, left: 1 }))})`);
  assert.deepEqual(todos().map(item => item.title).sort(), [initial, LINES[0]].sort());
  await clean("one left to create on a move");
  assert.equal(await evaluate(`${PANEL}.querySelector('[data-make=make]').textContent.trim()`), pageText("zh")("workbench.make.again"));
  await act("make");
  await waitFor(`${CARD}?.textContent.includes('已创建 2 项')`);
  assert.deepEqual(await evaluate("window.__attempts"), [LINES, [LINES[1]]]);
  assert.deepEqual(todos().map(item => item.title).sort(), [...LINES].sort());
  await evaluate(`[...${CARD}.querySelectorAll('button')].find(button => button.textContent === '撤销').click()`);
  await waitFor(`${CARD}?.textContent.includes('已撤销')`);
  assert.equal(todos().length, 0);

  // One line the model finds two things in is split even after it was edited; put together again, the edit is back.
  await select(false);
  await evaluate(`(() => { const field = ${due}; field.value = "2026-12-25"; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await act("split");
  await waitFor(`${PANEL}.querySelectorAll('.mw-make__item').length === 2`);
  await act("one");
  await waitFor(`!${PANEL}.querySelector('.mw-make__item') && ${due}?.value === '2026-12-25'`);
  // So is one the model could not read at first, asked again after an edit.
  await evaluate("window.__down = true");
  await act("split");
  await waitFor(`${PANEL}.querySelector('[data-make=again]')`);
  await evaluate(`(() => { const field = ${due}; field.value = "2026-12-26"; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await evaluate("window.__down = false; window.__impossibleDay = true");
  await act("again");
  await waitFor(`${PANEL}.querySelectorAll('.mw-make__item').length === 2`);
  assert.deepEqual(await evaluate(`${dates}.map(field => [field.value, field.closest('.mw-make__need').querySelector('small')?.textContent])`), [["", "2026-02-29"], ["", "2026-02-29"]]);
  await act("one");
  await waitFor(`!${PANEL}.querySelector('.mw-make__item') && ${due}?.value === '2026-12-26'`);

  // Move into two to-dos. The owner rejects the second, then commits it but loses its reply.
  await open("zh");
  const original = "志愿者两项安排";
  await editTitle(original);
  await act("make");
  await waitFor(`${CARD}?.textContent.includes(${JSON.stringify(original)})`);
  await move();
  await act("split");
  const titles = `[...${PANEL}.querySelectorAll('.mw-make__item [data-field=title]')]`;
  await waitFor(`${titles}.length === 2`);
  assert.deepEqual(await evaluate(`${titles}.map(field => field.value)`), LINES);
  await evaluate(`{ const send = window.fetch;
    window.__attempts = [];
    window.fetch = async (input, init) => {
      if (!String(input?.url ?? input).includes("/api/contextual/make")) return send(input, init);
      const body = JSON.parse(init.body), turn = window.__attempts.push(body.inputs.map(({ title, request_id }) => ({ title, request_id })));
      if (turn === 1) delete body.inputs[1].title;
      if (turn === 3) delete body.inputs[0].title;
      if (turn === 4) window.fetch = send;
      const response = await send(input, { ...init, body: JSON.stringify(body) });
      if (turn === 2 && response.ok) { await response.text(); throw new TypeError("Lost receipt"); }
      return response;
    }; }`);
  await act("make");
  await waitFor(`${lead}?.value === ${JSON.stringify(LINES[1])} && ${PANEL}.innerText.includes(${JSON.stringify(pageText("zh")("workbench.make.move-progress", { made: 1, left: 1 }))})`);
  assert.deepEqual(todos().map(item => item.title).sort(), [original, LINES[0]].sort());
  await clean("one left to create on a move");
  await act("make");
  await waitFor(`${PANEL}?.getAttribute("aria-busy") === "false" && window.__attempts.length === 2`);
  const committed = todos();
  assert.deepEqual(committed.map(item => item.title).sort(), [original, ...LINES].sort());
  // This row may match the first. A rejected edit must not lose its previous request.
  await editTitle(LINES[0]!);
  await to("添加为待办");
  assert.equal(await evaluate(`${lead}?.value`), LINES[0]);
  await act("make");
  await waitFor(`${PANEL}?.getAttribute("aria-busy") === "false" && window.__attempts.length === 3`);
  assert.deepEqual(todos().map(item => item.id).sort(), committed.map(item => item.id).sort());
  await editTitle(LINES[1]!);
  await act("make");
  await waitFor(`${CARD}?.textContent.includes('已创建 2 项')`);
  const attempts = await evaluate<{ title: string; request_id: string }[][]>("window.__attempts");
  assert.deepEqual(attempts.map(rows => rows.map(row => row.title)), [LINES, [LINES[1]], [LINES[0]], [LINES[1]]]);
  assert.deepEqual(attempts[1], attempts[0]!.slice(1));
  assert.deepEqual(attempts[3], attempts[1]);
  assert.equal(new Set(attempts.flat().map(row => row.request_id)).size, 3);
  assert.deepEqual(todos().map(item => item.id).sort(), committed.filter(item => item.title !== original).map(item => item.id).sort());
  await undoTodos();

  // Added to a document found by name, at its end, with where it came from.
  await open("zh", false);
  await act("attach");
  await waitFor(`document.activeElement?.matches('[data-make-find]')`);
  const before = pages(store => store.get(into!)).version;
  await command("Input.insertText", { text: "车辆调度" }, sessionId);
  await waitFor(`${PANEL}.querySelector('[data-make=take]')?.textContent.includes('车辆调度')`, 30_000);
  // Change the query and press Return within the same turn, before the new search can answer.
  assert.ok(await evaluate(`(() => {
    const field = ${PANEL}.querySelector('[data-make-find]');
    field.value = "入场指引";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return document.activeElement === field && !${PANEL}.querySelector('[data-make=take]');
  })()`));
  await waitFor(`${PANEL}.querySelector('[data-make=take]')?.textContent.includes('入场指引')`, 30_000);
  await shot("attach-zh");
  await act("take");
  await waitFor(`${CARD}?.textContent.includes('入场指引')`, 20_000);
  const current = pages(store => store.get(into!));
  assert.ok(current.version > before);
  assert.equal(pages(store => store.get(previous.id)).version, previous.version);
  const body = JSON.stringify(current.body);
  assert.ok(body.includes("原有的一段") && body.includes(LINES[0]!) && body.includes("志愿者提醒"), body);

  for (const [locale, width, theme] of [["en", 1024, "dark"], ["ja", 390, "light"]] as const) {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await setViewport(width, 844, width < 760);
    await open(locale, false);
    await clean(`the creation panel in ${locale} at ${width}px`);
    assert.ok(await evaluate(`(() => { const at = ${PANEL}.getBoundingClientRect(); return at.left >= 0 && at.right <= innerWidth && at.top >= 0 && at.bottom <= innerHeight; })()`));
    await shot(`one-${locale}-${width}-${theme}`);
  }
});

test("the same words selected again bring the bar back after something was made from them, in a page too busy to tell of each click", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["pages", "todo"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate } = browser;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const frame = await pluginFrameBrowser(t, browser, PAGES), store = openPagesStore(homeDirectory, projectId!), words = LINES[0]!;
  const id = (() => { try { return store.create({ title: "志愿者提醒", body: { type: "doc", content: [{ type: "paragraph", attrs: { id: "p" }, content: [{ type: "text", text: words }] }] } }).id; } finally { store.close(); } })();
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${PAGES}&openItem=${id}` }, sessionId));
  await frame.waitFor(`document.querySelector('.ProseMirror > p')?.textContent === ${JSON.stringify(words)}`);
  const entry = "document.querySelector('.mw-ctx:not([hidden]) button[data-key^=\"intake.\"]')", lead = `${PANEL}?.querySelector('.mw-make__lead')`;
  for (const name of ["first", "second", "third"]) {
    // All three clicks arrive while the page is still busy with the first press.
    await frame.evaluate("document.addEventListener('pointerdown', () => { const until = performance.now() + 300; while (performance.now() < until); }, { once: true, capture: true })");
    await threeClicks(browser, frame);
    await frame.waitFor(`getSelection().toString().trim() === ${JSON.stringify(words)}`);
    await waitFor(entry);
    await evaluate(`${entry}.click()`);
    await waitFor(`${lead}?.value`);
    await evaluate(`(() => { const field = ${lead}; field.value = ${JSON.stringify(name)}; field.dispatchEvent(new Event("input", { bubbles: true })); ${PANEL}.querySelector('[data-make=make]').click(); })()`);
    await waitFor(`${CARD}?.textContent.includes(${JSON.stringify(name)}) && !${PANEL} && !${entry}`, 20_000);
  }
});

test("a plugin's own page makes one from a sentence: drafted first, made on the second Enter, and the line it was written in is empty again", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["pages", "todo"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate } = browser;
  const frame = await pluginFrameBrowser(t, browser, TODO);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await frame.waitFor("document.querySelector('[data-todo-quick-draft]')?.checkVisibility()");
  await frame.click("[data-todo-quick-input]");
  await command("Input.insertText", { text: "把海报发给印刷厂" }, sessionId);
  await frame.click("[data-todo-quick-draft]");
  await waitFor(`${PANEL}?.querySelector('.mw-make__lead')?.value === '把海报发给印刷厂'`);
  assert.equal(await evaluate(`${PANEL}.querySelector('[data-make-say]').value`), "把海报发给印刷厂");
  assert.equal(await evaluate(`Boolean(${PANEL}.querySelector('[data-make=split]'))`), true, "single-line sentence for Todo (multiple: true) shows split button");
  await evaluate(`${PANEL}.querySelector('.mw-make__lead').focus()`);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId);
  await waitFor(`${CARD}?.textContent.includes('把海报发给印刷厂')`, 20_000);
  await frame.waitFor("document.querySelector('[data-todo-quick-input]').value === ''");
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  try { assert.deepEqual(store.list({ actor: "user", actorId: "test" }).map(item => item.title), ["把海报发给印刷厂"]); } finally { store.close(); }
});

test("the model's answer comes while the person is writing: words being composed stay theirs, untouched fields fill in, and asking again keeps both", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { projectPlugins: ["pages", "todo"] });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate } = browser;
  const frame = await pluginFrameBrowser(t, browser, TODO);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await frame.waitFor("document.querySelector('[data-todo-quick-draft]')?.checkVisibility()");
  // What a model would add is held back until the test lets it go; the first one asked again fails.
  await evaluate(`{ const send = window.fetch; window.__fail = false;
    window.fetch = async (input, init) => {
      if (!String(input?.url ?? input).includes("/api/contextual/draft") || !JSON.parse(init.body).complete) return send(input, init);
      const draft = await (await send(input, init)).json();
      await new Promise(done => { window.__answer = done; });
      if (window.__fail) draft.fallback = { reason: "failed", message: "" };
      else {
        delete draft.fallback; draft.basis = "model"; draft.input.title = "模型起的名字"; draft.input.due_date = "2026-12-25";
        for (const field of draft.form) { field.value = draft.input[field.field]; field.state = "ready"; }
        if (window.__untitled) draft.form = draft.form.filter(field => field.field !== "title");
      }
      return new Response(JSON.stringify(draft), { status: 200, headers: { "content-type": "application/json" } });
    }; }`);
  const lead = `${PANEL}?.querySelector('.mw-make__lead')`, due = `${PANEL}?.querySelector('[data-field=due_date]')`;
  const start = async () => {
    await frame.click("[data-todo-quick-input]");
    await frame.click("[data-todo-quick-draft]");
    await waitFor(`${lead}?.value && window.__answer`);
    await evaluate(`(() => { const field = ${lead}; field.focus(); field.setSelectionRange(field.value.length, field.value.length); })()`);
  };
  const answer = () => evaluate("(() => { const go = window.__answer; window.__answer = undefined; go(); })()");

  await frame.click("[data-todo-quick-input]");
  await command("Input.insertText", { text: "海报" }, sessionId);
  await start();
  await command("Input.imeSetComposition", { text: "yin shua", selectionStart: 8, selectionEnd: 8 }, sessionId);
  await answer();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await evaluate(`${lead}.value`), "海报yin shua", "still being composed, in the same field");
  await command("Input.insertText", { text: "印刷" }, sessionId);
  await waitFor(`${due}?.value === '2026-12-25'`);
  assert.equal(await evaluate(`${lead}.value`), "海报印刷", "the person's words, not the letters they were composed from and not the model's");
  assert.equal(await evaluate(`document.activeElement === ${lead}`), true);

  // Escape puts the panel away once the IME post-composition tail clears; it opens again, this time with a model that fails. Asking again keeps what was written since.
  const closeDeadline = Date.now() + 5_000;
  while (await evaluate(`Boolean(${PANEL})`)) {
    assert.ok(Date.now() < closeDeadline, "Escape should close the creation panel once the IME tail clears");
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    if (await evaluate(`!${PANEL}`)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await waitFor(`!${PANEL}`);
  await evaluate("window.__fail = true");
  await start();
  await answer();
  await waitFor(`${PANEL}?.querySelector('[data-make=again]')`);
  await command("Input.insertText", { text: "发出去" }, sessionId);
  await evaluate("window.__fail = false");
  await evaluate(`${PANEL}.querySelector('[data-make=again]').click()`);
  await waitFor("window.__answer");
  assert.equal(await evaluate(`${lead}.value`), "海报发出去");
  await answer();
  await waitFor(`${due}?.value === '2026-12-25'`);
  assert.equal(await evaluate(`${lead}.value`), "海报发出去");

  // An answer that comes while the date is being filled in waits for the person to leave it: a press makes what the page shows.
  const make = async (title: string) => {
    await evaluate(`${PANEL}.querySelector('[data-make=make]').click()`);
    await waitFor(`${CARD}?.textContent.includes(${JSON.stringify(title)})`, 20_000);
    await waitFor(`!${PANEL}`);
    await frame.waitFor("document.querySelector('[data-todo-quick-input]').value === ''");
  };
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor(`!${PANEL}`);
  await start();
  await evaluate(`${due}.focus()`);
  await answer();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await evaluate(`${lead}.value`), "海报");
  await make("海报");

  // What the person wrote in stays, even where the model's reading no longer asks for it.
  await evaluate("window.__untitled = true");
  await frame.click("[data-todo-quick-input]");
  await command("Input.insertText", { text: "传单" }, sessionId);
  await start();
  await command("Input.insertText", { text: "印两百份" }, sessionId);
  await answer();
  await waitFor(`${due}?.value === '2026-12-25'`);
  assert.equal(await evaluate(`${lead}.value`), "传单印两百份");
  await make("传单印两百份");
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  try { assert.deepEqual(store.list({ actor: "user", actorId: "test" }).map(item => [item.title, item.due_date ?? null]).sort(), [["传单印两百份", "2026-12-25"], ["海报", null]].sort()); } finally { store.close(); }
});
