import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { seedDemoBoard} from "@molis-ai/molis-work-app-local-host";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Issue } from "@molis-ai/molis-work-plugin-issues";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { ISSUES_API, ISSUES_PAGE, issueView } from "./fixtures/issue-browser.js";
import { issueModel } from "./fixtures/issue-model.js";

const create = (title: string, type: "bug" | "experience" | "feature", description: string) => ({ title, type, description });

// Batch 108: Issues runs in the personal space, not as a Home plugin with its own page and its start/stop buttons. When the Home's plugin
// ledger (where its installation is kept) cannot be read, the space's page is the "暂不可用" card with the plugins the space had saved; it
// writes nothing and the bad file is kept as it is.
test("ISSUE-01 a plugin ledger this version cannot read shows the card in the personal space, runs no plugin and keeps the file", { timeout: 60_000 }, async t => {
  let ledger = "";
  const browser = await openGoalBrowser(t, "empty", async path => { seedDemoBoard(path); await seedDemoGoals(path); }, null, undefined, undefined, {
    prepareHome: async home => {
      const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
      try { catalog.addProjectPlugin({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: "issues", actor_id: "browser-test" }); } finally { catalog.close(); }
      const { personalStorageSpace, releaseHeldHomeSqlite } = await import("@molis-ai/molis-work-storage");
      ledger = join(home, "home", "home.db"); mkdirSync(dirname(ledger), { recursive: true });
      const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
      const db = new DatabaseSync(ledger);
      try {
        db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } finally { db.close(); }
      releaseHeldHomeSqlite(home);
    },
  });
  if (!browser) return;
  const { origin, sessionId, command, navigate, waitFor } = browser;
  const original = await readFile(ledger);
  const open = () => navigate(() => command("Page.navigate", { url: `${origin}${ISSUES_PAGE}` }, sessionId));
  await open();
  await waitFor("document.body.hasAttribute('data-home-plugin-store-unavailable') && Boolean(document.querySelector('[data-owner-unavailable]'))");
  assert.ok(await browser.evaluate("Boolean(document.querySelector('[data-stored-project-plugin=issues]'))"), "the space's saved plugins are still listed");
  assert.equal(await browser.evaluate("document.querySelectorAll('iframe[data-plugin-frame]').length"), 0, "no plugin runs while its ledger is unreadable");
  await open();
  await waitFor("Boolean(document.querySelector('[data-owner-unavailable]'))");
  assert.deepEqual(await readFile(ledger), original, "opening the page again writes nothing to the refused file");
  // A ledger from a newer version stays refused for as long as this Work runs (the card says to install the newer one); the Home plugins'
  // retry button is the Home plugin page's (tests/status-ring.e2e.test.ts, tests/home-plugin-locale.test.ts).
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-home-lifecycle]'))"), false, "a partition plugin has no Home start/stop button");
});

test("ISSUE-06 ISSUE-18 a record opens read-only; edits save or cancel; a conflict merges the person's changes; delete asks first", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "empty"); if (!b) return;
  const v = await issueView(t, b, "issue-page");
  t.after(async () => { if (t.error) await v.shot("failure"); });
  await v.viewport(1440, 940); await v.go("/projects/personal/?openPlugin=issues"); await v.until("$('[data-issues=workbench]')?.dataset.ready === 'true'");
  const first = await v.api<Issue>("/projects/personal/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973/create", create("切换项目后记录应保留", "bug", "切换项目，原来的记录还在。"));
  await v.api("/projects/personal/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973/create", create("列表需要按类型筛选", "feature", "希望列表可以只看 Bug。"));
  await v.until("d.querySelectorAll('.issues-row').length === 2");
  assert.match(await v.ask<string>("$('.issues-row').textContent"), /列表需要按类型筛选功能需求 · 刚刚/, "newest first, with its type and age");
  await v.shot("list-light-1440");
  await v.press(`[data-issue-id="${first.id}"]`);
  await v.until("!$('[data-issue-detail]').hidden && $('[data-issue-title]').textContent === '切换项目后记录应保留'");
  assert.deepEqual(await v.ask("({ type: $('[data-issue-type]').textContent, text: $('[data-issue-text]').textContent, edit: !$('[data-issue-edit]').hidden, editor: $('[data-issue-editor]').hidden, focus: d.activeElement === $('[data-issue-back]') })"),
    { type: "Bug", text: "切换项目，原来的记录还在。", edit: true, editor: true, focus: true });
  assert.match(await v.ask<string>("$('[data-issue-source]').textContent"), /手动记录/);
  await v.shot("detail-light-1440");
  // Escape goes back to the list from a record; it never edits.
  await v.escape(); await v.until("$('[data-issue-detail]').hidden && d.activeElement?.dataset.issueId === " + JSON.stringify(first.id));
  await v.press(`[data-issue-id="${first.id}"]`); await v.press("[data-issue-edit]");
  await v.until("!$('[data-issue-editor]').hidden && d.activeElement === $('[data-issue-editor] [name=title]')");
  await v.type("，并且换项目后还在");
  await v.press("[data-issue-cancel]");
  await v.until("$('[data-issue-editor]').hidden && $('[data-issue-title]').textContent === '切换项目后记录应保留'");
  assert.equal((await v.read(first.id)).version, 1, "cancel writes nothing");
  await v.press("[data-issue-edit]"); await v.press("[data-issue-editor] [data-type=experience]");
  await v.press("[data-issue-save]");
  await v.until("$('[data-issue-editor]').hidden && $('[data-issue-type]').textContent === '体验问题'");
  assert.equal((await v.read(first.id)).type, "experience");
  // Leaving with unsaved changes asks; keeping them stays in the editor.
  await v.press("[data-issue-edit]"); await v.press("[data-issue-editor] [name=description]"); await v.type(" 补一句。");
  await v.press("[data-issue-back]"); await v.until("$('[data-issue-dialog]').open");
  await v.press("[data-issue-dialog] [value=cancel]"); await v.until("!$('[data-issue-dialog]').open && !$('[data-issue-editor]').hidden");
  // Someone else saves first: their title stays, this person's words go on top, nothing is written until saved again.
  await v.api("/projects/personal/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973/update", { id: first.id, expected_version: 2, title: "别处改过的标题" });
  await v.press("[data-issue-save]");
  await v.until("$('[data-issue-flag]').textContent.includes('已合并你的修改')");
  assert.deepEqual(await v.ask("({ title: $('[data-issue-editor] [name=title]').value, text: $('[data-issue-editor] [name=description]').value })"),
    { title: "别处改过的标题", text: "切换项目，原来的记录还在。 补一句。" });
  assert.equal((await v.read(first.id)).version, 3);
  await v.shot("conflict-merged");
  await v.press("[data-issue-save]"); await v.until("$('[data-issue-editor]').hidden");
  const merged = await v.read(first.id);
  assert.deepEqual([merged.title, merged.description, merged.version], ["别处改过的标题", "切换项目，原来的记录还在。 补一句。", 4]);
  // A write whose answer is lost says it may have happened, and keeps the edit.
  await v.press("[data-issue-edit]"); await v.press("[data-issue-editor] [name=title]"); await v.type("！");
  await v.ask("(d.defaultView.issueFetch = d.defaultView.fetch, d.defaultView.fetch = (url, init) => String(url).endsWith('/update') ? Promise.reject(new TypeError('offline')) : d.defaultView.issueFetch(url, init), true)");
  await v.press("[data-issue-save]");
  await v.until("$('[data-issue-toast] span').textContent.includes('可能已经生效')");
  assert.equal(await v.ask("$('[data-issue-editor] [name=title]').value"), "别处改过的标题！");
  await v.ask("(d.defaultView.fetch = d.defaultView.issueFetch, true)");
  await v.press("[data-issue-cancel]");
  // Delete asks once; cancelling keeps the record, confirming removes it and returns to writing.
  await v.press("[data-issue-delete]"); await v.until("$('[data-issue-dialog]').open && $('[data-issue-dialog] p').textContent.startsWith('别处改过的标题')");
  await v.press("[data-issue-dialog] [value=cancel]"); await v.until("!$('[data-issue-dialog]').open");
  assert.equal((await v.list()).items.length, 2);
  await v.press("[data-issue-delete]"); await v.press("[data-issue-dialog] [value=confirm]");
  await v.until("$('[data-issue-detail]').hidden && d.querySelectorAll('.issues-row').length === 1 && d.activeElement === $('[data-issue-composer] [name=description]')");
  assert.equal((await v.list()).items.length, 1);
  for (const [width, theme] of [[390, "dark"], [1024, "light"]] as const) {
    await v.viewport(width, 844); await b.evaluate(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.resolvedTheme='${theme}'`);
    assert.equal(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await v.shot(`list-${theme}-${width}`);
  }
});

test("ISSUE-09 ISSUE-27 screenshots: six join a capture, a seventh and a mislabeled file are refused without losing the draft", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty"); if (!b) return;
  const v = await issueView(t, b, "issue-page");
  await v.viewport(1440, 940); await v.go("/projects/personal/?openPlugin=issues"); await v.until("$('[data-issues=workbench]')?.dataset.ready === 'true'");
  await v.press("[data-issue-composer] [name=description]"); await v.type("一次贴六张截图");
  for (let index = 0; index < 6; index++) { await v.paste(`第${index + 1}张.png`, 200 + index); await v.until(`d.querySelectorAll('[data-issue-thumbs] img').length === ${index + 1}`); }
  assert.equal(await v.ask("$('[data-issue-composer] [data-issue-tip]').textContent"), "6 / 6 张截图");
  await v.paste("第七张.png"); await v.until("$('[data-issue-composer] [data-issue-tip]').textContent === '每条最多 6 张截图'");
  assert.equal(await v.ask("d.querySelectorAll('[data-issue-thumbs] img').length"), 6);
  await v.press("[data-issue-thumbs] figure:nth-child(2) [data-remove]");
  await v.until("d.querySelectorAll('[data-issue-thumbs] img').length === 5 && d.activeElement === $('[data-issue-composer] [data-issue-pick]')");
  // A JPEG named PNG decodes in a browser, but its declared type must match its bytes to be saved: refused at once.
  await v.ask(`(async () => { const c = d.createElement('canvas'); c.width = 20; c.height = 20; const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
    const t = new DataTransfer(); t.items.add(new File([blob], '改名的.png', { type: 'image/png' }));
    $('[data-issue-composer] [name=description]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true })); return true; })()`);
  await v.until("$('[data-issue-composer] [data-issue-tip]').textContent === '图片无法读取，请重新选择有效的图片。'");
  assert.deepEqual(await v.ask("({ shots: d.querySelectorAll('[data-issue-thumbs] img').length, text: $('[data-issue-composer] [name=description]').value })"), { shots: 5, text: "一次贴六张截图" });
  // Preview fits the window. A screenshot that already shows at its own pixels offers no 原始尺寸 (it would change nothing);
  // zoomed in from the keyboard, the button comes back to fit it again. It closes with Escape back to its thumbnail.
  await v.ask("(window.issuePreviewLoaded = new Promise(resolve => $('[data-issue-picture] img').addEventListener('load', () => resolve(true), { once: true })), true)");
  await v.press("[data-issue-thumbs] figure:first-child [data-preview]"); await v.until("$('[data-issue-preview]').open");
  await v.ask("window.issuePreviewLoaded");
  await v.until("$('[data-issue-picture] img').complete && $('[data-issue-picture] img').naturalWidth > 0 && $('[data-issue-picture]').dataset.zoom === 'fit' && $('[data-issue-zoom]').hidden");
  assert.equal(await v.ask("($('[data-issue-picture]').dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true })), $('[data-issue-picture]').dataset.zoom)"), "zoomed", "the zoom key changes the view synchronously");
  try { await v.until("$('[data-issue-picture]').dataset.zoom === 'zoomed' && !$('[data-issue-zoom]').hidden && $('[data-issue-zoom]').textContent === '适应窗口'"); }
  catch (error) { throw new Error(JSON.stringify(await v.ask("({ zoom: $('[data-issue-picture]').dataset.zoom, button: $('[data-issue-zoom]').outerHTML, image: $('[data-issue-picture] img').style.cssText })")), { cause: error }); }
  await v.escape(); await v.until("!$('[data-issue-preview]').open && d.activeElement?.matches('[data-issue-thumbs] figure:first-child [data-preview]')");
});

test("ISSUE-10 ISSUE-43 dropped screenshots preview, save and reopen; a late import joins nothing", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, undefined, undefined, undefined, {
    prepareHome: async homeDirectory => { await issueModel(t, homeDirectory); },
  }); if (!b) return;
  const v = await issueView(t, b, "issue-page");
  await v.viewport(1440, 940); await v.go("/projects/personal/?openPlugin=issues"); await v.until("$('[data-issues=workbench]')?.dataset.ready === 'true'");
  await v.frame.evaluate("window.issueScreen = 0; if(!navigator.mediaDevices)Object.defineProperty(navigator, 'mediaDevices', {value:{}}); navigator.mediaDevices.getDisplayMedia = async () => { issueScreen++; throw Error('screen access must not be requested'); }");
  const pngUrl = await b.evaluate<string>("(() => { const c = document.createElement('canvas'); c.width = 64; c.height = 32; c.getContext('2d').fillRect(0, 0, 64, 32); return c.toDataURL('image/png'); })()");
  const files = [join(b.homeDirectory, "第一张.png"), join(b.homeDirectory, "第二张.png")];
  for (const file of files) await writeFile(file, Buffer.from(pngUrl.split(",")[1]!, "base64"));
  const { x, y } = await v.point("[data-issue-composer] [name=description]");
  // Browser-native file drag supplies FileList and MIME metadata, without constructing a DOM drop event.
  for (const type of ["dragEnter", "dragOver", "drop"]) await b.command("Input.dispatchDragEvent", { type, x, y, data: { items: [], files, dragOperationsMask: 1 } }, b.sessionId);
  await v.until("d.querySelectorAll('[data-issue-thumbs] img').length === 2");
  assert.deepEqual(await v.ask("[...d.querySelectorAll('[data-issue-thumbs] img')].map(i => i.alt)"), ["第一张.png", "第二张.png"]);
  assert.equal(await v.frame.evaluate("issueScreen"), 0, "adding pictures never asks for the screen");
  await v.press("[data-issue-thumbs] [data-preview]");
  await v.until("$('[data-issue-preview]').open && $('[data-issue-preview] img').naturalWidth === 64");
  await v.escape();
  await v.press("[data-issue-composer] [name=description]"); await v.type("截图拖入后保存并重开，图片应保持完整。");
  await v.send();
  await v.until("$('[data-issue-list] .issues-row') && !$('[data-issue-list] [data-state=organizing]')", 20_000);
  const [captured] = (await v.list()).items;
  assert.ok(captured);
  const expectedImages = files.map(path => ({ name: path.split("/").at(-1), data_url: pngUrl }));
  assert.deepEqual((await v.read(captured.id)).images, expectedImages, "the dropped bytes, names and order are persisted");
  await v.go("/projects/personal/?openPlugin=issues"); await v.press(`[data-issue-id="${captured.id}"]`);
  await v.until("d.querySelectorAll('[data-issue-view-shots] img').length === 2");
  await v.press("[data-issue-view-shots] [data-preview]");
  await v.until("$('[data-issue-preview]').open && $('[data-issue-preview] img').naturalWidth === 64");
  assert.equal(await v.ask("$('[data-issue-preview] img').src"), pngUrl);
  await v.escape(); await v.press("[data-issue-back]");

  const saved = await v.api<Issue>("/projects/personal/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973/create", create("已有记录", "bug", "原文"));
  await v.go("/projects/personal/?openPlugin=issues"); await v.press(`[data-issue-id="${saved.id}"]`); await v.press("[data-issue-edit]");
  await v.frame.evaluate("const decode = createImageBitmap; window.createImageBitmap = file => new Promise(resolve => { window.issueFinish = () => decode(file).then(resolve); })");
  await v.frame.frameCommand("Page.setInterceptFileChooserDialog", { enabled: true });
  await v.press("[data-issue-editor] [data-issue-pick]");
  await v.frame.setFiles("[data-issue-files]", [files[0]!]);
  await v.until("$('[data-issue-editor] [data-issue-tip]').textContent === '正在读取截图…'");
  // I5-ISSUE-INTERLEAVE-01: wait for the real decoder to enter its held promise before cancelling the record.
  await v.until("typeof window.issueFinish === 'function'");
  await v.press("[data-issue-cancel]"); await v.press("[data-issue-back]");
  await v.frame.evaluate("window.issueFinish()"); await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await v.ask("d.querySelectorAll('[data-issue-edit-shots] img').length"), 0, "a late picture does not join a record the person left");
  assert.equal((await v.read(saved.id)).images.length, 0);
});

test("ISSUE-06 SLIM-20 hidden Issue views catch up when shown, targeted reads and late replies respect the mount", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty"); if (!browser) return;
  const v = await issueView(t, browser);
  const first = await browser.web.post<Issue>(ISSUES_API + "/create", create("第一条", "bug", "查看详情"));
  const second = await browser.web.post<Issue>(ISSUES_API + "/create", create("第二条", "feature", "更新列表"));
  browser.setFrameInitScript(`window.molisWorkbenchPluginFactories = new Proxy({}, { set(factories, key, mount) {
    factories[key] = key !== 'issues' ? mount : host => {
      const handlers = new Set(), traces = new WeakMap(), subscribe = host.onRefresh.bind(host), request = window.molisWorkRequest;
      const probe = window.issueRefresh = { handlers, root: host.root, parent: host.root.parentElement, hiddenReads: [],
        mount: () => mount(host),
        send: (target, signal = new AbortController().signal) => Promise.all([...handlers].map(handler =>
          handler({ trigger: target ? 'invalidated' : 'manual', target, signal }))),
        async reads(target) {
          const { signal } = new AbortController(), paths = [];
          traces.set(signal, paths);
          await probe.send(target, signal);
          return paths;
        } };
      host.onRefresh = handler => {
        handlers.add(handler);
        const off = subscribe(handler);
        return () => { handlers.delete(handler); off(); };
      };
      window.molisWorkRequest = Object.assign((path, init) => {
        const tail = path.split('/').at(-1);
        traces.get(init?.signal)?.push(tail);
        if (document.body.hidden) probe.hiddenReads.push(tail);
        if (tail === 'list' && probe.hold) {
          probe.hold.entered.resolve(init.signal);
          return probe.hold.reply.promise;
        }
        // Use real one-row pages so two records exercise the page's Load more control.
        if (tail === 'list' || tail.startsWith('list?cursor=')) path += (tail === 'list' ? '?' : '&') + 'page_size=1';
        return request(path, init);
      }, request);
      mount(host);
    };
    return true;
  } });`);
  await v.go(ISSUES_PAGE);
  const row = (id: string) => `[data-issue-id="${id}"]`;
  const loadRest = async () => {
    await v.until("!$('[data-issue-more]').hidden");
    await v.press("[data-issue-more]");
    await v.until(`$('[data-issue-more]').hidden && $(${JSON.stringify(row(first.id))}) && $(${JSON.stringify(row(second.id))})`);
    assert.deepEqual(await v.ask("[...d.querySelectorAll('[data-issue-list] [data-issue-id]')].map(button => button.dataset.issueId).sort()"), [first.id, second.id].sort());
  };
  await loadRest();

  await browser.evaluate("document.querySelector('[data-work-surface=issues]').hidden = true");
  await v.until("d.body.hidden");
  await browser.web.post(ISSUES_API + "/update", { id: second.id, expected_version: 1, title: "隐藏期间已改" });
  assert.equal(await v.ask(`$(${JSON.stringify(row(second.id) + " b")}).textContent`), "第二条");
  await browser.evaluate("document.querySelector('[data-work-surface=issues]').hidden = false");
  await v.until(`$(${JSON.stringify(row(second.id) + " b")}).textContent === "隐藏期间已改"`);
  assert.deepEqual(await v.ask("issueRefresh.hiddenReads"), []);

  const target = (id: string) => JSON.stringify({ topics: ["self"], subjects: [{ kind: "issue", id }] });
  const reads = (id: string) => v.ask(`issueRefresh.reads(${target(id)})`);
  await v.press(row(first.id));
  await v.until("!$('[data-issue-detail]').hidden");
  assert.deepEqual(await reads(second.id), [], "another issue does not reread the open detail");
  assert.deepEqual(await reads(first.id), ["read?id=" + first.id]);
  await browser.web.post(ISSUES_API + "/update", { id: first.id, expected_version: 1, title: "详情也已改" });
  await v.until("$('[data-issue-title]').textContent === '详情也已改'");
  await v.press("[data-issue-back]");
  await v.until(`$(${JSON.stringify(row(first.id) + " b")}).textContent === "详情也已改"`);

  await v.ask("(issueRefresh.root.remove(), true)");
  await v.until("issueRefresh.handlers.size === 0");
  assert.deepEqual(await reads(first.id), [], "unmount releases the refresh subscription");
  await v.ask(`(issueRefresh.root.querySelector('[data-issue-list]').replaceChildren(), issueRefresh.parent.append(issueRefresh.root),
    issueRefresh.mount(), issueRefresh.mount(), true)`);
  await loadRest();
  assert.deepEqual(await reads(first.id), ["list?id=" + first.id], "one mounted listener reads just the affected summary");

  assert.deepEqual(await v.ask(`(async () => {
    const before = $('[data-issue-list]').innerHTML, controller = new AbortController();
    const hold = issueRefresh.hold = { entered: Promise.withResolvers(), reply: Promise.withResolvers() };
    const done = issueRefresh.send(undefined, controller.signal);
    const forwarded = await hold.entered.promise;
    controller.abort();
    hold.reply.resolve({ items: [], next_cursor: null });
    await done;
    delete issueRefresh.hold;
    return [forwarded === controller.signal, $('[data-issue-list]').innerHTML === before];
  })()`), [true, true], "an aborted read cannot replace the visible rows even if its reply arrives");

  await v.press(row(first.id));
  await v.press("[data-issue-edit]");
  await v.press("[data-issue-editor] [name=description]");
  await v.type(" 留在编辑器");
  const draft = await v.ask<string>("$('[data-issue-editor] [name=description]').value");
  assert.ok(draft.includes("留在编辑器"));
  await browser.web.post(ISSUES_API + "/update", { id: first.id, expected_version: 2, title: "编辑期间已改" });
  assert.deepEqual(await reads(first.id), []);
  assert.equal(await v.ask("$('[data-issue-editor] [name=description]').value"), draft);
  await v.press("[data-issue-cancel]");
  await v.until("$('[data-issue-title]').textContent === '编辑期间已改'");
  await browser.web.post(ISSUES_API + "/delete", { id: first.id, expected_version: 3 });
  await v.until("$('[data-issue-detail]').hidden && !$('[data-issue-gone]').hidden");
  assert.equal(await v.ask(`$(${JSON.stringify(row(first.id))}) === null && Boolean($(${JSON.stringify(row(second.id))}))`), true);
});
