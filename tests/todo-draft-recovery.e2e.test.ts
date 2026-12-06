import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

const ORIGINAL_NOTES = "Line one\nLine two\nLine three\nLine four";

test("W2-18-TODO-DRAFT-01: failed save and empty title preserve every field and block navigation or follow-up writes; retry and explicit discard recover", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null);
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const child = await pluginFrameBrowser(t, browser, "todo");
  const { evaluate, waitFor, click } = child;
  const access = { actor: "user" as const, actorId: "web-user", projectId: projectId!, projectIds: [] };
  const setup = openTodoStore(homeDirectory, undefined, projectId!);
  const [first, second] = (() => { try { return [setup.create({ title: "保存原件", notes: "原说明" }, access).item, setup.create({ title: "另一件" }, access).item]; } finally { setup.close(); } })();
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=todo` }, sessionId));
  await waitFor("document.querySelector('[data-todo=workbench]') && document.querySelector('[data-todo-loading]').hidden", 10_000);
  await click('[data-todo-view="all"]');
  await waitFor(`document.querySelector('[data-todo-id="${first!.id}"]') && document.querySelector('[data-todo-id="${second!.id}"]')`);
  await click(`[data-todo-id="${first!.id}"]`);
  await waitFor("document.querySelector('[data-todo-field=title]')?.value === '保存原件'", 10_000);
  await evaluate(`(() => { window.todoRequest = window.molisWorkRequest; window.todoWrites = []; window.todoFailures = []; window.todoErrors = []; window.todoMode = '500';
    addEventListener('unhandledrejection', event => window.todoErrors.push(String(event.reason)));
    window.molisWorkRequest = Object.assign(async (url, options) => {
      if (options?.method === 'POST' && String(url).includes('/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/')) {
        window.todoWrites.push({ url: String(url), body: options.body || {} });
        if (String(url).endsWith('/items/' + ${JSON.stringify(first!.id)})) {
          if (window.todoMode === 'network') { window.todoFailures.push('network'); throw new TypeError('fixture offline'); }
          if (window.todoMode === '500') { window.todoFailures.push('500'); throw Object.assign(new Error('fixture save refused'), { code: 'fixture.save_refused', status: 500 }); }
          try { return await window.todoRequest(url, options); }
          catch (error) { window.todoFailures.push(String(error.status)); throw error; }
        }
      }
      return window.todoRequest(url, options);
    }, window.todoRequest);
    for (const [key,value] of [['title','保留输入'],['notes','尚未保存的说明'],['due_date','2026-10-30'],['due_time','11:00']]) {
      const control = document.querySelector('[data-todo-field="' + key + '"]'); control.value = value; control.dispatchEvent(new Event(control.type === 'date' || control.type === 'time' ? 'change' : 'input', { bubbles: true }));
    }
  })()`);
  await waitFor("document.querySelector('[data-todo-detail-note]')?.textContent.includes('fixture save refused')", 10_000);
  const fields = () => evaluate(`['title','notes','due_date','due_time'].map(key => document.querySelector('[data-todo-field="' + key + '"]').value)`);
  const retained = ["保留输入", "尚未保存的说明", "2026-10-30", "11:00"];
  // Todo's own placement buttons left with the placement field (batch 108); a move between partitions is the platform's placement.
  for (const mode of ["500", "network"]) for (const operation of ["back", "other", "complete", "link", "search", "batch", "quick"]) {
    await evaluate(`window.todoMode = ${JSON.stringify(mode)}`);
    const before = await evaluate<number>("window.todoWrites.length");
    await evaluate(`(() => {
      if (${JSON.stringify(operation)} === 'quick') { const input = document.querySelector('[data-todo-quick-input]'); input.value = '不应创建'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-todo-quick]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); return; }
      if (${JSON.stringify(operation)} === 'search' || ${JSON.stringify(operation)} === 'batch') {
        document.querySelector('[data-todo=workbench]').dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: ${JSON.stringify(operation === "batch" ? "batch:unrelated" : second!.id)} } })); return;
      }
      if (${JSON.stringify(operation)} === 'link') document.querySelector('[data-todo-pop-open="link"]').click();
      const selector = ${JSON.stringify(operation === "back" ? "[data-todo-back]" : operation === "other" ? `[data-todo-id="${second!.id}"]` : operation === "link" ? `[data-todo-link-pick="${second!.id}"]` : '[data-todo-status="done"]')};
      const button = document.querySelector(selector); if (!button) throw new Error('Missing Todo target: ' + selector); button.click();
    })()`);
    await waitFor(`window.todoWrites.length > ${before} && !document.querySelector('[data-todo-save-status]').textContent.includes('保存中')`);
    assert.deepEqual(await fields(), retained, operation);
    assert.equal(await evaluate("document.querySelector('[data-todo-stage-workspace]').hidden"), false, operation);
    assert.equal(await evaluate(`window.todoWrites.every(row => row.url.endsWith('/items/' + ${JSON.stringify(first!.id)}))`), true, operation);
  }
  const failed = openTodoStore(homeDirectory, undefined, projectId!);
  try { assert.deepEqual([failed.get(first!.id, access).title, failed.get(first!.id, access).notes, failed.get(first!.id, access).revision], [first!.title, first!.notes, first!.revision]); } finally { failed.close(); }
  await evaluate("window.todoMode = 'normal'; document.querySelector('[data-todo-back]').click()");
  await waitFor("document.querySelector('[data-todo-stage-workspace]').hidden", 10_000);
  const saved = openTodoStore(homeDirectory, undefined, projectId!);
  try { const item = saved.get(first!.id, access); assert.deepEqual([item.title,item.notes,item.due_date,item.due_time], retained); } finally { saved.close(); }
  await evaluate(`document.querySelector('[data-todo-id="${first!.id}"]').click()`);
  // Closing the detail only hides it and leaves the old values in the fields: wait until the reopen has read the item again.
  await waitFor("!document.querySelector('[data-todo-stage-workspace]').hidden && document.querySelector('[data-todo-field=title]').value === '保留输入'");
  // Roadmap item 75 (保存合并): was "a stale save is refused (HTTP 409), the input kept and every follow-up write blocked until
  // the person reloads". Now the line both changed is kept twice: the person's, then the other place's, marked.
  const concurrent = openTodoStore(homeDirectory, undefined, projectId!);
  try { concurrent.update(first!.id, { notes: "另一入口保存的说明" }, access); } finally { concurrent.close(); }
  await evaluate("const notes = document.querySelector('[data-todo-field=notes]'); notes.value = '冲突时保留的输入'; notes.dispatchEvent(new Event('input', { bubbles: true }));");
  const mergedNotes = "冲突时保留的输入\n另一入口保存的说明";
  await waitFor(`document.querySelector('[data-todo-field=notes]').value === ${JSON.stringify(mergedNotes)} && document.querySelector('[data-todo-save-status]').dataset.mwState === 'saved'`, 10_000);
  assert.equal(await evaluate("window.todoFailures.includes('409')"), false);
  const merged = openTodoStore(homeDirectory, undefined, projectId!);
  try { const item = merged.get(first!.id, access); assert.equal(item.notes, mergedNotes); assert.deepEqual(item.notes_marks, [{ start: 1, text: "另一入口保存的说明" }]); } finally { merged.close(); }
  await evaluate("const title = document.querySelector('[data-todo-field=title]'); title.value = ''; title.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-todo-back]').click()");
  // Said where it is: under the title, whose frame turns red; nothing else on the page is taken away.
  await waitFor("!document.querySelector('[data-todo-title-error]').hidden && document.querySelector('[data-todo-title-error]').textContent.includes('标题不能是空的') && document.querySelector('[data-todo-field=title]').getAttribute('aria-invalid') === 'true'");
  assert.equal(await evaluate("document.querySelector('[data-todo-field=title]').value"), "");
  assert.equal(await evaluate("document.querySelector('[data-todo-stage-workspace]').hidden"), false);
  await evaluate("document.querySelector('[data-todo-reload]').closest('details').open = true");
  await click("[data-todo-reload]");
  await waitFor("document.querySelector('[data-todo-confirm]').open");
  assert.equal(await evaluate("document.querySelector('[data-todo-field=title]').value"), "");
  await click('[data-todo-confirm] [value="cancel"]');
  await waitFor("!document.querySelector('[data-todo-confirm]').open");
  assert.equal(await evaluate("document.querySelector('[data-todo-field=title]').value"), "");
  await evaluate("document.querySelector('[data-todo-reload]').closest('details').open = true");
  await click("[data-todo-reload]");
  await waitFor("document.querySelector('[data-todo-confirm]').open");
  await click("[data-todo-confirm] [data-confirm-ok]");
  await waitFor("document.querySelector('[data-todo-field=title]').value === '保留输入'");
  assert.deepEqual(await evaluate("window.todoErrors"), []);
  // Explicit delete waits for the already-dispatched save to settle, even when that save fails.
  await evaluate(`(() => { window.deleteOrder = []; window.molisWorkRequest = Object.assign(async (url, options) => {
    if (options?.method === 'POST' && String(url).endsWith('/items/' + ${JSON.stringify(first!.id)})) {
      window.deleteOrder.push('save-start'); await new Promise(resolve => { window.deleteSaveRelease = resolve; });
      window.deleteOrder.push('save-end'); throw Object.assign(new Error('fixture pending save failed'), { code: 'fixture.save_refused', status: 500 });
    }
    if (options?.method === 'POST' && String(url).endsWith('/delete')) window.deleteOrder.push('delete');
    return window.todoRequest(url, options);
  }, window.todoRequest); const notes = document.querySelector('[data-todo-field=notes]'); notes.value = '明确删除的草稿'; notes.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor("typeof window.deleteSaveRelease === 'function'", 10_000);
  await evaluate("document.querySelector('[data-todo-delete]').closest('details').open = true");
  await click("[data-todo-delete]"); await waitFor("document.querySelector('[data-todo-confirm]').open");
  await click("[data-todo-confirm] [data-confirm-ok]");
  assert.deepEqual(await evaluate("window.deleteOrder"), ["save-start"]);
  await evaluate("window.deleteSaveRelease()");
  await waitFor("document.querySelector('[data-todo-stage-workspace]').hidden", 10_000);
  assert.deepEqual(await evaluate("window.deleteOrder"), ["save-start", "save-end", "delete"]);
  const deletedOwner = openTodoStore(homeDirectory, undefined, projectId!);
  try { assert.throws(() => deletedOwner.get(first!.id, access), { code: "todo.not_found" }); assert.equal(deletedOwner.get(second!.id, access).status, "open"); } finally { deletedOwner.close(); }
  assert.deepEqual(await evaluate("window.todoErrors"), []);
  await evaluate("window.molisWorkRequest = window.todoRequest");
});

// Roadmap item 75 (保存合并): was "two tabs refuse a stale Todo edit, then reload and save without a leftover conflict" (HTTP 409).
test("QA-034: two tabs merge a stale Todo edit by line; a line both changed is kept twice and marked, the other title kept beside", { timeout: 300_000 }, async t => {
  const b = await openGoalBrowser(t, true, undefined, null);
  assert.ok(b?.projectId);
  const projectId = b.projectId;
  const primary = await pluginFrameBrowser(t, b, "todo");
  const other = await b.openPage();
  const secondary = await pluginFrameBrowser(t, { ...b, sessionId: other.sessionId, evaluate: other.evaluate.bind(other) }, "todo");
  await other.viewport(1440, 900);
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, b.sessionId);
  const access = { actor: "user" as const, actorId: "web-user", projectId, projectIds: [] };
  const store = openTodoStore(b.homeDirectory, undefined, b.projectId!);
  const [id, neighbourId] = (() => {
    try {
      return [store.create({ title: "Two-tab Todo", notes: ORIGINAL_NOTES }, access).item.id,
        store.create({ title: "Another Todo" }, access).item.id];
    } finally { store.close(); }
  })();
  const read = () => {
    const owner = openTodoStore(b.homeDirectory, undefined, b.projectId!);
    try { return owner.get(id!, access); } finally { owner.close(); }
  };
  const url = `${b.origin}/projects/${projectId}/?openPlugin=todo`;
  const row = `[data-todo-id="${id}"]`;
  const detail = "[data-todo-stage-workspace]";
  const detailNote = "[data-todo-detail-note]";
  const listNote = "[data-todo-note]";
  const title = "[data-todo-field=title]";
  const notes = "[data-todo-field=notes]";
  const ownerRoute = `/items/${id}`;
  const calls: { method: string; route: string; body?: string }[] = [];
  const todoRoute = (url: string) => url.split("/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8")[1];
  t.after(b.on("Network.requestWillBeSent", (event, session) => {
    if (session !== b.sessionId) return;
    const request = event.request as { url: string; method: string; postData?: string };
    const route = todoRoute(request.url);
    if (route) calls.push({ method: request.method, route, body: request.postData });
  }));
  await b.command("Network.enable", {}, b.sessionId);
  const postsAfter = (index: number) => calls.slice(index).filter(call => call.method === "POST").map(call => call.route);
  /**
   * Holds this tab's next read of the record until `release`: coming back to the front, the tab catches up on the other tab's change,
   * and holding that one read keeps what this tab last read, as a tab that is edited before its catch-up arrives does. The save and the
   * reads after it pass.
   */
  const holdRecordReads = async () => {
    const held: string[] = [];
    const off = b.on("Fetch.requestPaused", (event, session) => {
      if (session !== b.sessionId) return;
      const requestId = String(event.requestId), method = (event.request as { method: string }).method;
      if (method === "GET" && !held.length) held.push(requestId);
      else void b.command("Fetch.continueRequest", { requestId }, b.sessionId);
    });
    await b.command("Fetch.enable", { patterns: [{ urlPattern: `*/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8${ownerRoute}*`, requestStage: "Request" }] }, b.sessionId);
    return async () => {
      off();
      await b.command("Fetch.disable", {}, b.sessionId);
      for (const requestId of held.splice(0)) await b.command("Fetch.continueRequest", { requestId }, b.sessionId).catch(() => undefined);
    };
  };
  const waitForSaveRefusal = async (status: number, attempt: () => Promise<unknown>) => {
    const seen = Promise.withResolvers<void>();
    const off = b.on("Network.responseReceived", (event, session) => {
      const response = event.response as { url: string; status: number };
      if (session === b.sessionId && todoRoute(response.url) === ownerRoute && response.status === status) seen.resolve();
    });
    const timer = setTimeout(() => seen.reject(new Error(`Expected the Host to refuse the draft with HTTP ${status}`)), 10_000);
    try { await Promise.all([attempt(), seen.promise]); }
    finally { clearTimeout(timer); off(); }
    await primary.waitFor(`document.querySelector('[data-todo-save-status]').dataset.mwState === 'unsaved' && !document.querySelector('${detailNote}').hidden`);
  };
  const selectFromHost = (itemId: string) => b.evaluate(`document.querySelector('[data-work-surface=todo]').dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: ${JSON.stringify(itemId)} } }))`);
  const watchUnreadable = () => b.evaluate(`window.unreadableTodos = []; document.addEventListener('molis-work:item-unreadable', event => window.unreadableTodos.push(event.detail.itemId));`);
  const valueIs = (selector: string, value: string) => `document.querySelector(${JSON.stringify(selector)})?.value === ${JSON.stringify(value)}`;
  const detailOpen = (value: string) => `!document.querySelector('${detail}')?.hidden && ${valueIs(title, value)}`;
  const noError = (selector: string) => `(() => { const note = document.querySelector('${selector}');
    const message = note.querySelector('[data-todo-note-text], [data-todo-detail-note-text]') ?? note;
    return note.hidden && !note.classList.contains('is-error') && !message.textContent.trim();
  })()`;
  // The workbench remembers the record last open on the Todo page and reopens it after a reload, quietly
  // (apps/workbench/src/scripts/client/tab-workspace-plugins.ts `reopenRecord`): it clicks the row once Todo lists it, or asks Todo to
  // open it 1.5 s later when the row is in another view. Each journey here opens the record from the list itself, so before each page
  // load it forgets that record (the two tabs share it), as going back to the list does. Racing the reopen made the 390 journeys
  // depend on the machine: at phone width the reopened record takes the list's place, and on CI the 1.5 s ask came before the test
  // reached the list, so its clicks met a hidden list (QA-034 at 390).
  const forgetReopenedRecord = () => b.evaluate(`localStorage.removeItem(${JSON.stringify(`molis-work-plugin-records:${projectId}`)})`);
  const openItem = async (frame: typeof primary, expectedTitle: string, beforeOpen?: () => Promise<unknown>) => {
    await frame.waitFor("document.querySelector('[data-todo-loading]')?.hidden");
    await frame.click('[data-todo-view="unscheduled"]');
    await frame.waitFor(`document.querySelector(${JSON.stringify(row)})`);
    await beforeOpen?.();
    await frame.click(row);
    await frame.waitFor(detailOpen(expectedTitle));
  };
  const editFields = (frame: typeof primary, values: Record<string, string>) => frame.evaluate(`(() => {
    for (const [name,value] of Object.entries(${JSON.stringify(values)})) {
      const field = document.querySelector('[data-todo-field="' + name + '"]');
      field.value = value; field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  })()`);
  const shots = new URL("../.impeccable/qa/review/batch27-todo-recovery/", import.meta.url);
  await mkdir(shots, { recursive: true });
  const capture = async (name: string) => {
    const { data } = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, b.sessionId);
    await writeFile(new URL(`${name}.png`, shots), Buffer.from(data, "base64"));
  };
  const confirm = "[data-todo-confirm]";
  const confirmOk = `${confirm} [data-confirm-ok]`;
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));

  for (const locale of ["zh", "en", "ja"]) {
    await b.command("Network.setCookie", { name: "molis_work_locale", value: locale, url: b.origin, path: "/" }, b.sessionId);
    for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
      await b.setViewport(width, height);
      for (const theme of ["light", "dark"]) {
        const variant = `${width}-${locale}-${theme}`;
        await t.test(variant, async () => {
          // Each journey starts from the same text, written as a whole by the owner.
          const reset = openTodoStore(b.homeDirectory, undefined, b.projectId!);
          try { reset.update(id!, { title: "Two-tab Todo", notes: ORIGINAL_NOTES }, access); } finally { reset.close(); }
          const before = read();
          await b.command("Page.bringToFront", {}, b.sessionId);
          await b.evaluate(`localStorage.setItem('molis-work:theme', '${theme}')`);
          await forgetReopenedRecord();
          await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
          await openItem(primary, before.title);
          assert.equal(await b.evaluate("document.documentElement.dataset.resolvedTheme"), theme);
          await other.command("Page.bringToFront");
          await forgetReopenedRecord();
          await other.command("Page.navigate", { url });
          await openItem(secondary, before.title);
          const winner = `Other tab title ${before.revision + 1}`;
          await editFields(secondary, { title: winner, notes: "Line one\nLine two\nLine three (other tab)\nLine four" });
          await secondary.waitFor(`document.querySelector('[data-todo-editor-heading]')?.textContent === ${JSON.stringify(winner)}`);
          assert.equal(read().revision, before.revision + 1);

          // The first tab still holds what it read: its save lands on the other tab's and merges by line.
          const release = await holdRecordReads();
          await b.command("Page.bringToFront", {}, b.sessionId);
          const mine = `My title ${before.revision}`;
          const saveStart = calls.length;
          await editFields(primary, { title: mine, notes: "Line one (mine)\nLine two\nLine three (mine)\nLine four" });
          const merged = "Line one (mine)\nLine two\nLine three (mine)\nLine three (other tab)\nLine four";
          try { await primary.waitFor(`document.querySelector('[data-todo-save-status]').dataset.mwState === 'saved' && ${valueIs(notes, merged)} && ${valueIs(title, mine)}`); }
          finally { await release(); }
          assert.deepEqual(postsAfter(saveStart), [ownerRoute], "one save, no refusal and no retry");
          // The page's save always says what it read; without it the save would replace the other tab's text as a whole.
          const sent = JSON.parse(calls.slice(saveStart).find(call => call.method === "POST")!.body!) as Record<string, unknown>;
          assert.deepEqual([sent.read_revision, sent.read_title, sent.read_notes], [before.revision, before.title, before.notes]);
          const saved = read();
          assert.deepEqual([saved.title, saved.other_title, saved.notes, saved.notes_marks], [mine, winner, merged, [{ start: 3, text: "Line three (other tab)\n" }]]);
          const shown = await primary.evaluate<{ title: string[]; notes: string[]; quiet: boolean; fits: boolean }>(`(() => {
            const mark = document.querySelector('[data-todo-notes-marks] .mw-note'); const box = mark?.getBoundingClientRect();
            return {
              title: [...document.querySelectorAll('[data-todo-title-other] .mw-note')].map(note => note.textContent),
              notes: [...document.querySelectorAll('[data-todo-notes-marks] .mw-note')].map(note => note.textContent),
              quiet: ${noError(detailNote)},
              fits: !!box && box.width > 0 && box.height > 0 && mark.scrollWidth <= mark.clientWidth + 1,
            };
          })()`);
          assert.equal(shown.title.length, 1);
          assert.ok(shown.title[0]!.includes(winner), "the other tab's title is kept beside the field");
          assert.equal(shown.notes.length, 1);
          assert.ok(shown.notes[0]!.includes("Line three (other tab)") && shown.notes[0]!.includes("4"), "the other tab's line is marked where it stands");
          assert.equal(shown.quiet, true, "a merge is not an error");
          assert.equal(shown.fits, true, "the mark fits its width");
          await capture(`${variant}-merged`);

          // Taking out the other tab's line drops its mark at once; writing the title again clears the other title.
          await editFields(primary, { notes: "Line one (mine)\nLine two\nLine three (mine)\nLine four" });
          await primary.waitFor("!document.querySelector('[data-todo-notes-marks] .mw-note')");
          await editFields(primary, { title: `${mine} (final)` });
          await primary.waitFor(`document.querySelector('[data-todo-save-status]').dataset.mwState === 'saved' && ${valueIs(title, `${mine} (final)`)} && !document.querySelector('[data-todo-title-other] .mw-note')`);
          const settled = read();
          assert.deepEqual([settled.title, settled.other_title, settled.notes_marks], [`${mine} (final)`, null, []]);
        });
      }
    }
  }

  await t.test("a real missing draft cannot mark a different selected record unreadable", async () => {
    const titleBefore = read().title;
    await other.command("Page.bringToFront");
    await forgetReopenedRecord();
    await other.command("Page.navigate", { url });
    await openItem(secondary, titleBefore);
    await secondary.click(`${detail} .plugin-stage-more > summary`);
    await secondary.click("[data-todo-delete]");
    await secondary.waitFor(`document.querySelector('${confirm}')?.open`);
    await secondary.click(confirmOk);
    await secondary.waitFor(`document.querySelector('${detail}')?.hidden`);

    // As above, the tab is edited before its catch-up read of the removed record arrives.
    const release = await holdRecordReads();
    try {
      await b.command("Page.bringToFront", {}, b.sessionId);
      await waitForSaveRefusal(404, () => editFields(primary, { title: "Keep my removed draft" }));
      await watchUnreadable();
      const refused = calls.length;
      await waitForSaveRefusal(404, () => selectFromHost(neighbourId!));
      assert.deepEqual(postsAfter(refused), [ownerRoute]);
      assert.equal(calls.slice(refused).some(call => call.route === `/items/${neighbourId}`), false);
      assert.deepEqual(await b.evaluate("window.unreadableTodos"), []);
      assert.ok(await primary.evaluate(`${detailOpen("Keep my removed draft")} && ${noError(listNote)}`));
    } finally { await release(); }
  });
});
