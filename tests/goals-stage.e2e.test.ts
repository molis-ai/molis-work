import assert from "node:assert/strict";
import test from "node:test";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { molisWorkHostProjectReference, openProjectVersionStores, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { boardSnapshot, goalApplicationFor, hostEventDecisionAuthority, seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { setTouchInput } from "./fixtures/touch-input.js";

const chrome = sharedGoalChrome();
/** The page's own handler as `window.refreshPage(topic)`, so that each refresh is over before the page is looked at. */
const refreshOnCall = `const register = host.onRefresh;
  host.onRefresh = handler => { window.refreshPage = topic => handler({ trigger: "invalidated", signal: host.scope.signal, target: { topics: [topic] } }); return register(handler); };`;

test("Goals frame draws its tree, dialogs, canvas, board, selected history and peer refresh from scoped reads", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const project_id = b.projectId!;
  const app = goalApplicationFor(b.store, project_id);
  const person = { project_id, actor_kind: "user" as const, actor_id: "goal-browser" };
  const create = (goal_id: string, title: string) => app.goalEvents.createIntent({
    ...person, goal_id, title, outcome: title, idempotency_key: "create-" + goal_id,
  });
  create("FIRST", "准备材料");
  create("SECOND", "整理访谈反馈");
  const note = app.goalEvents.recordNote({ ...person, goal_id: "SECOND", body: "保留原文 <b>访谈</b>", idempotency_key: "history" });
  const prefix = "/projects/" + project_id;
  const reads: { url: URL; method?: string }[] = [];
  b.server.on("request", request => {
    const url = new URL(request.url ?? "/", b.origin);
    if (url.pathname.endsWith("/api/stage/" + GOALS_PLUGIN_ID)) reads.push({ url, method: request.method });
  });
  b.observePageClient(GOALS_PLUGIN_ID, "window.goalFrame = host;");
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/" }, b.sessionId));
  await b.click(`[data-work-surface-open="${GOALS_PLUGIN_ID}"]`);
  const { goals } = b;
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded==='true'");
  assert.equal(await b.evaluate("document.querySelector('[data-goal-canvas-shell]')"), null);
  assert.deepEqual(await goals.evaluate(`[window.goalFrame.root === document.querySelector('[data-ui-client-root]'),
    window.goalFrame.view.initial.data.collection.goals.map(x => x.goal.goal_id).sort(),
    document.querySelectorAll('[data-goal-canvas-shell]').length, document.querySelectorAll('[data-create-dialog]').length]`),
    [true, ["FIRST", "SECOND"], 1, 1]);
  assert.deepEqual(await goals.evaluate("[window.goalFrame.view.initial.data.selected, document.querySelector('[data-goal-event-document]')]"), [null, null]);
  await goals.click("[data-goal-stage-chrome] [data-open-create]");
  await goals.waitFor("document.querySelector('[data-create-dialog]')?.open");
  for (const type of ["keyDown", "keyUp"]) {
    await goals.frameCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await goals.waitFor("!document.querySelector('[data-create-dialog]')?.open");
  // The plugin menu shows each plugin's start controls alongside the search results.
  await b.click("[data-bar-menu=plugins]");
  const tile = `[data-plugin-tile="${GOALS_PLUGIN_ID}"]`;
  const text = await b.evaluate<string>(`document.querySelector('${tile} .plugin-rail-item').title`);
  await b.click("[data-plugin-find]");
  await b.command("Input.insertText", { text }, b.sessionId);
  const start = tile + " [data-rail-start]";
  await b.waitFor(`document.querySelector('${start}')?.checkVisibility()`);
  await b.click(start);
  await goals.waitFor("document.querySelector('[data-create-dialog]')?.open && document.activeElement?.name === 'title'");
  assert.equal(boardSnapshot(b.store, project_id).goals.length, 2);
  await goals.click("[data-create-dialog] [data-close-create]");
  await goals.waitFor("!document.querySelector('[data-create-dialog]')?.open");
  for (const mode of ["canvas", "kanban", "list"]) {
    await goals.click(`[data-board-view-tab="${mode}"]`);
    await goals.waitFor(`document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView==='${mode}'`);
  }
  create("THIRD", "回访客户");
  notifyPluginPage(b, GOALS_PLUGIN_ID);
  await goals.waitFor(`document.querySelector('.tree-node[data-select-goal="THIRD"]')?.textContent.includes('回访客户')`);
  await goals.click('.tree-node[data-select-goal="SECOND"]');
  await goals.waitFor(`document.querySelector('[data-goal-event-document]')?.dataset.goalView==="SECOND"`);
  const entry = `[data-timeline-item="${note.event_id}"]`;
  assert.ok(await goals.evaluate("document.querySelector('[data-goal-event-document] [data-current-summary]')?.textContent.trim()"));
  await goals.waitFor(`document.querySelector('[data-goal-event-document] [data-event-timeline] ${entry}')?.checkVisibility()`);
  await goals.click(entry);
  await goals.waitFor("document.querySelector('[data-event-sheet]')?.textContent.includes('保留原文 <b>访谈</b>')");
  assert.equal(await goals.evaluate("document.querySelector('[data-event-sheet] b')"), null);
  assert.ok(reads.length > 0);
  assert.ok(reads.every(({ method, url }) => method === "GET" && url.pathname === prefix + "/api/stage/" + GOALS_PLUGIN_ID));
  for (const kind of ["momentum", "refresh"]) {
    assert.ok(reads.some(({ url }) => url.searchParams.get("route_kind") === kind), kind);
  }
  const doc = reads.find(({ url }) => url.searchParams.get("route_kind") === "document" && url.searchParams.get("goal_id") === "SECOND");
  assert.ok(doc);
  assert.deepEqual(Object.fromEntries(doc.url.searchParams), { route_kind: "document", goal_id: "SECOND", view: "current" });
});

for (const collection of ["archive", "trash"]) test(`the directory opens a current Goal from ${collection}`, { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals, origin, projectId, command, sessionId, navigate } = b;
  const project = "/projects/" + projectId;
  await b.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: origin + project + "/" + collection }, sessionId));
  // 91B-2: the archive and trash pages open on their whole list; a Goal there opens only when asked for.
  await goals.waitFor(`document.body.dataset.boardView === "${collection}" && document.querySelector('[data-goal-collection-fold="${collection}"] .tree-node[data-select-goal]')?.checkVisibility()
    && !document.querySelector('[data-goal-view]')`);
  const row = `[data-directory-list] [data-directory-plugin="${GOALS_PLUGIN_ID}"][data-directory-row]`;
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  const { id, title } = await b.evaluate<{ id: string; title: string }>(`(() => {
    const row = document.querySelector('${row}');
    return { id: row.dataset.directoryRow, title: row.title };
  })()`);
  assert.ok(id && title);
  const failed: number[] = [];
  b.server.on("request", (request, response) => {
    const { pathname } = new URL(request.url!, origin);
    if (pathname === project + "/api/goals/" + encodeURIComponent(id) + "/document") {
      response.once("finish", () => { if (response.statusCode >= 400) failed.push(response.statusCode); });
    }
  });
  await b.click(row);
  // 91B-2 (本人 12-18): a Goal opened from the directory is its detail, not its work frame, with the way back to Goals named.
  const heading = `[data-goal-event-document][data-goal-view="${id}"] .goal-doc-head h1`;
  await goals.waitFor(`document.body.dataset.boardView === 'current' && document.querySelector('${heading}')?.checkVisibility()`);
  assert.equal(await goals.evaluate(`document.querySelector('${heading}').textContent.trim()`), title);
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-frame-surface]').checkVisibility()"), false);
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-back-label]').textContent"), await goals.evaluate("t.text('goals.directory.name')"));
  assert.deepEqual(failed, []);
});

test("the narrow Goals toolbar leaves room for help next to the Japanese create label", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const project_id = b.projectId!;
  goalApplicationFor(b.store, project_id).goalEvents.createIntent({
    project_id, actor_kind: "user", actor_id: "goal-browser", goal_id: "TOOLS", title: "準備", outcome: "確認", idempotency_key: "create-tools",
  });
  await b.setViewport(390, 844);
  const next = "/projects/" + project_id + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=ja&next=" + encodeURIComponent(next) }, b.sessionId));
  const more = "#goals-page-more-button", help = "[data-goal-stage-chrome] [data-mw-help-trigger]";
  await b.goals.waitFor(`document.documentElement.lang === "ja" && document.querySelector('${more}')?.checkVisibility()`);
  // Repeat the same opening and keyboard return on touch, including the next toolbar layout.
  for (const width of [390, 336, 457]) {
    if (width !== 390) {
      await b.setViewport(width, 844);
      await setTouchInput(b, true, b.goals);
      await b.goals.waitFor(`innerWidth <= ${width} && innerWidth >= ${width - 16}`);
    }
    assert.equal(await b.goals.evaluate(`(() => {
      const box = document.querySelector('${more}').getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth;
    })()`), true);
    await b.goals.click(more);
    await b.goals.waitFor(`document.querySelector('${help}')?.checkVisibility()`);
    await b.goals.click(help);
    await b.goals.waitFor("document.querySelector('.mw-help-card')?.checkVisibility()");
    for (const type of ["keyDown", "keyUp"]) {
      await b.goals.frameCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    }
    await b.goals.waitFor(`!document.querySelector('.mw-help-card') && document.activeElement.matches('${more}')`);
  }
});

test("a title longer than a tab caption opens its Goal with the original text", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const project_id = b.projectId!;
  const title = "<b>打样</b> 🧭".padEnd(UI_ITEM_TITLE_LIMIT, "云") + "终";
  goalApplicationFor(b.store, project_id).goalEvents.createIntent({
    project_id, actor_kind: "user", actor_id: "goal-browser", goal_id: "LONG", title, outcome: "核对原文", idempotency_key: "long",
  });
  const url = b.origin + "/projects/" + project_id + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  const { goals } = b;
  await goals.clientReady();
  const row = "[data-goal-stage-list] .tree-node[data-select-goal=LONG]";
  await goals.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  assert.equal(await goals.evaluate(`document.querySelector('${row}').textContent`), title);
  // 91B-2: the row opens the Goal's page; its work frame opens from that page's 「···」 (a double click's second press would land on
  // the page the first one opened, which the click helper rightly refuses as covered).
  await goals.click(row);
  await goals.waitFor("document.querySelector('[data-goal-event-document][data-goal-view=LONG]')?.checkVisibility()");
  await goals.click("[data-goal-bar-end] [data-goal-more] > summary");
  await goals.click("[data-goal-open-frame=LONG]");
  const heading = "[data-goal-frame-surface][data-frame-goal=LONG] [data-frame-goal-title]";
  await goals.waitFor(`document.querySelector('${heading}')?.checkVisibility()`);
  assert.equal(await goals.evaluate(`document.querySelector('${heading}').textContent`), title);
});

for (const change of ["board", "update", "missing on board", "missing in document"]) {
  test(`Goals respects the latest ${change} while its first document is in flight`, { timeout: 90_000 }, async t => {
    const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
    assert.ok(b, "A dedicated Chrome is required");
    const project_id = b.projectId!;
    const { goalEvents } = goalApplicationFor(b.store, project_id);
    const person = { project_id, goal_id: "A", actor_kind: "user" as const, actor_id: "goal-browser" };
    goalEvents.createIntent({ ...person, title: "首次打开", outcome: "签收报告", idempotency_key: "first" });
    const missing = change === "missing on board" || change === "missing in document";
    b.observePageClient(GOALS_PLUGIN_ID, `
      const read = host.view.readData, register = host.onRefresh;
      const gone = host.recordGone, toast = host.showToast;
      window.documentErrors = [];
      host.recordGone = id => { window.documentErrors.push(id); gone(id); };
      host.showToast = (text, failed) => { if (failed === true) window.documentErrors.push("error"); toast(text, failed); };
      let first = true;
      host.view.readData = async query => {
        if (!first || query.input?.route_kind !== "document") return read(query);
        first = false;
        const page = await read(${missing} ? { ...query, input: { ...query.input, goal_id: "absent" } } : query);
        window.documentRefusal = page.data.route_error?.error;
        await new Promise(resolve => { window.releaseDocument = resolve; });
        return page;
      };
      host.onRefresh = handler => register(event => {
        if (event.target?.subjects?.some(subject => subject.id === "A")) window.targeted = true;
        return handler(event);
      });`);
    const { goals } = b;
    const url = b.origin + "/projects/" + project_id + "/?openPlugin=" + GOALS_PLUGIN_ID;
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded==='true'");
    await goals.click('.tree-node[data-select-goal="A"]');
    await goals.waitFor("!!window.releaseDocument");
    if (change === "missing in document") {
      await goals.evaluate("window.releaseDocument()");
      await goals.waitFor("!document.querySelector('[data-goal-document-loading]')");
      assert.deepEqual(await goals.evaluate("window.documentErrors"), ["A"]);
      await goals.waitFor(`window.documentRefusal && document.querySelector('[data-failure-toast].is-error.is-visible')?.innerText.includes(window.documentRefusal)`);
      return;
    }
    if (change === "board" || change === "missing on board") {
      await goals.click('[data-board-view-tab="kanban"]');
      const board = "document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'kanban'";
      await goals.waitFor(board);
      assert.equal(await goals.evaluate("!!document.querySelector('[data-goal-document-loading]')"), false);
      await goals.evaluate("window.releaseDocument()");
      await goals.waitFor("!document.querySelector('[data-goal-document-loading]')");
      assert.deepEqual(await goals.evaluate("window.documentErrors"), []);
      assert.equal(await goals.evaluate("!!document.querySelector('[data-failure-toast].is-visible')"), false);
      assert.deepEqual(await goals.evaluate(`[${board}, document.querySelector('[data-ui-client-root]').dataset.workspaceMode,
        document.querySelector('[data-goal-node-workspace]').checkVisibility()]`), [true, "graph", false]);
      return;
    }
    const note = goalEvents.recordNote({ ...person, body: "新交付物已收到", idempotency_key: "late-note" });
    const pages = pluginPagesFor(b.homeDirectory);
    const current = pages.refreshOwner(GOALS_PLUGIN_ID, project_id);
    assert.ok(current);
    pages.events.invalidate(current.owner, { topics: ["view:stage"], subjects: [{ kind: "goal", id: "A" }] });
    await goals.waitFor("window.targeted");
    await goals.evaluate("window.releaseDocument()");
    const entry = `[data-timeline-item="${note.event_id}"]`;
    await goals.waitFor(`document.querySelector('${entry}')?.checkVisibility()`);
    await goals.click(entry);
    await goals.waitFor("document.querySelector('[data-event-sheet]')?.textContent.includes('新交付物已收到')");
  });
}

test("a reused Goals frame restores each work tab after an asynchronous read and reload", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  await b.setViewport(1440, 900);
  const { goals } = b;
  b.observePageClient(GOALS_PLUGIN_ID, "window.goalFrame = host;");
  const url = b.origin + "/projects/" + b.projectId + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  await goals.waitFor("window.goalFrame");
  const work = (id: string) => goals.waitFor(`document.querySelector('[data-goal-event-document][data-goal-view="${id}"]')?.checkVisibility()
    && document.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === "${id}"`);
  const open = async (id: string) => {
    await goals.evaluate(`goalFrame.openItem(goalFrame.pluginId, "${id}", "${id}", "work")`);
    await work(id);
    assert.equal(await goals.evaluate("document.querySelector('[data-event-reader-root]').checkVisibility()"), false);
    if (!await goals.evaluate("document.querySelector('[data-goal-info]').open")) await goals.click("[data-goal-info] > summary");
    await goals.click("[data-event-reader=description]");
    await goals.click("#goal-factor-tab-relations-" + id);
  };
  await open("CORE");
  await goals.click("[data-relation-editor] > summary");
  await goals.click("#goal-factor-tab-rules-CORE");
  const original = () => goals.waitFor(`document.querySelector('#goal-factor-tab-rules-CORE')?.getAttribute('aria-selected') === 'true'
    && document.querySelector('[data-relation-editor]')?.open`);
  await original();
  await open("PLATFORM");
  await goals.waitFor("goalFrame.ownHash() === '#goal-factor-panel-relations-PLATFORM'");
  await b.click("[data-titlebar-tabs] [data-item-id=CORE] .tab-item-trigger");
  await work("CORE");
  await original();
  await b.reloadPage();
  await work("CORE");
  await original();
});

test("the creation dialog keeps its project and the same Goal reopens from its direct link and after reload", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals } = b;
  const project = b.projectId!;
  const base = b.origin + "/projects/" + project;
  const visit = (url: string) => b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  await visit(base + "/");
  await b.click(`[data-work-surface-open="${GOALS_PLUGIN_ID}"]`);
  await goals.clientReady();
  // With no Goal yet, the creation dialog opens automatically and focuses the title.
  await goals.waitFor("document.querySelector('[data-create-dialog]')?.open && document.activeElement?.name === 'title'");
  const title = "核对访谈记录";
  const outcome = "把反馈中的 <重要> 原文留给下一次讨论";
  await goals.evaluate(`(() => {
    const form = document.querySelector("[data-create-form]");
    for (const [name, value] of Object.entries(${JSON.stringify({ title, outcome })})) {
      const field = form.elements.namedItem(name);
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  })()`);
  await goals.click("[data-create-submit]");
  await goals.waitFor(`document.querySelector('[data-goal-event-document]')?.textContent.includes(${JSON.stringify(outcome)})`);
  const created = boardSnapshot(b.store, project).goals.filter(goal => goal.title === title);
  assert.equal(created.length, 1);
  assert.equal(created[0]!.outcome, outcome);
  const id = created[0]!.goal_id;
  await visit(base + "/goals/" + encodeURIComponent(id));
  for (const reload of [false, true]) {
    if (reload) await b.reloadPage();
    await goals.clientReady();
    await goals.waitFor(`document.querySelector('[data-goal-event-document]')?.dataset.goalView===${JSON.stringify(id)}`);
    assert.equal(await goals.evaluate("document.querySelector('[data-ui-client-root]').dataset.directGoal"), "true");
    assert.equal(await goals.evaluate("document.querySelector('[data-ui-client-root]').dataset.initialGoalId"), id);
    assert.equal(await goals.evaluate("document.querySelector('[data-goals-rules]').getAttribute('href')"),
      "/settings/authorizations?view=project-rules&project=" + encodeURIComponent(project));
    assert.equal(await goals.evaluate("document.querySelectorAll('[data-goal-canvas-shell]').length"), 1);
  }
  assert.equal(boardSnapshot(b.store, project).goals.filter(goal => goal.title === title).length, 1);
});

test("a restored Goal frame expands the pinned artifact version with a scoped structured read", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "pages"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals } = b;
  const project_id = b.projectId!;
  goalApplicationFor(b.store, project_id).goalEvents.createIntent({
    project_id, goal_id: "OFFER", actor_kind: "user", actor_id: "web-user", title: "确定报价", outcome: "签收报价单", idempotency_key: "offer",
  });
  assert.ok(b.localHost);
  const project = molisWorkHostProjectReference({ projectId: project_id, databasePath: b.databasePath });
  const caller = await b.localHost.localPersonContext(project);
  const actions = bindActionClient(b.localHost.actionClient(project), () => caller);
  const { document } = await actions.invoke(pagesActions.create, { title: "报价说明", markdown: "已确认的报价" });
  const { artifact } = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
  const version = artifact.version_uuid;
  const pinned = openProjectVersionStores(b.store).artifacts.query.getArtifactVersion(project_id, artifact);
  assert.ok(pinned);
  const prefix = "/projects/" + project_id;
  const reads: string[] = [];
  b.server.on("request", request => {
    if (request.headers["x-molis-work-fragment"] === "frame-block" && request.url) reads.push(request.url);
  });
  const frame = { camera: { x: 0, y: 0, z: 1 }, expanded: "pin",
    blocks: [{ id: "pin", kind: "artifact", itemId: version, title: "报价说明", x: 50, y: 50 }] };
  const key = "molis-work-frame-container:" + project_id + ":goal:OFFER";
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/" }, b.sessionId));
  await b.click(`[data-work-surface-open="${GOALS_PLUGIN_ID}"]`);
  await goals.clientReady();
  await goals.evaluate(`localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(frame))})`);
  await b.openGoalFrame('.tree-node[data-select-goal="OFFER"]');
  await goals.waitFor(`document.querySelector('[data-frame-block="pin"] [data-frame-reading="artifact"]')`);
  assert.deepEqual(await goals.evaluate(`(() => {
    const article = document.querySelector('[data-frame-block="pin"] [data-frame-reading="artifact"]');
    return [article.dataset.artifactId, article.dataset.artifactVersion, article.querySelector(".frame-reading-meta").textContent];
  })()`), [pinned.artifact_id, "1", "第 1 版 · 文档"]);
  assert.ok(reads.length > 0);
  assert.ok(reads.every(path => path === prefix + "/artifacts/versions/" + version));
});

test("long titles on a Goal keep the original progress link and the fixed version usable", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "pages"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { store, goals, projectId, localHost, homeDirectory } = b;
  assert.ok(localHost && projectId);
  const project = molisWorkHostProjectReference({ projectId, databasePath: b.databasePath });
  const caller = await localHost.localPersonContext(project);
  const actions = bindActionClient(localHost.actionClient(project), () => caller);
  const { document } = await actions.invoke(pagesActions.create, { title: "报价说明", markdown: "已确认的范围" });
  const title = "报价说明 " + "🗂".repeat(550);
  const plugin_id = builtinPluginUuid("pages");
  const { artifacts } = openProjectVersionStores(store);
  const release = installProducers(store.db, { plugin_id, artifact_types: ["io.molis.work.pages.document"] });
  let version_uuid: string;
  try {
    // A 成果 is a reference to its body, kept in the Home's store (batch 111-3b).
    version_uuid = (await keepLibraryVersion(homeDirectory, artifacts, {
      project_id: projectId, actor_id: "web-user", artifact_id: "fixed-input", version: 1, artifact_type_id: "io.molis.work.pages.document", schema_version: 1,
      producer: { plugin_id },
      payload: { title, body: { type: "doc", content: [] } },
      ...pinnedArtifact(title, { kind: "pages_document", id: document.id }),
    })).artifact.version_uuid;
  } finally { release(); }
  const { goalEvents } = goalApplicationFor(store, projectId);
  const at = { project_id: projectId, goal_id: "ORDER", actor_kind: "runtime" as const, actor_id: "runtime-1" };
  goalEvents.createIntent({ ...at, title: "签订合同", outcome: "确认订单", idempotency_key: "order" });
  const note = goalEvents.recordNote({ ...at, body: "确定报价", idempotency_key: "note" });
  goalEvents.recordProgress({ ...at, based_on_cursor: note.observed_event_cursor, idempotency_key: "progress", summary: "报价完成",
    source: { title, version_uuid, origin: { plugin_id, item_id: document.id } } });
  const scope = { kind: "personal" as const, id: projectId };
  createContextLedger(store.db, { authorize: () => true }).commands.put({ actor_id: "web-user", scope }, {
    key: "goal.input:ORDER:fixture", type: "goal.input", cause: "fixture",
    source: { module: "plugins", plugin_id: GOALS_PLUGIN_ID, object_type: "goal", id: "ORDER", version: null, scope },
    target: { module: "artifacts", id: version_uuid, version: null, scope },
  });
  goalApplicationFor(store, projectId).goalInputs.register({ binding_id: "waiting", project_id: projectId, goal_id: "ORDER", input_name: "客户来信",
    source_type: GOAL_PLUGIN_OBJECT_SOURCE, source_ref: goalPluginObjectRef({ kind: "note", id: "letter" }), snapshot_digest: null, state: "proposed", reason: "fixture",
    created_by: "runtime:maker:session", created_at: "2026-12-24T00:00:00.000Z" });

  const open = async () => {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + projectId + "/goals/ORDER" }, b.sessionId));
    await b.openGoalWork();
    if (await goals.evaluate("!document.querySelector('[data-goal-info]').open")) await goals.click("[data-goal-info] > summary");
  };
  await open();
  const button = "[data-current-summary] button[data-workbench-item-plugin]";
  await goals.waitFor(`document.querySelector('${button}')?.checkVisibility()`);
  assert.ok(await goals.evaluate(`document.querySelector('${button}').getAttribute("aria-label").includes(${JSON.stringify(title)})`));
  await goals.click(button);
  const pages = await pluginFrameBrowser(t, b, plugin_id);
  await pages.waitFor("document.querySelector('[data-pages-editor] .ProseMirror')?.textContent === '已确认的范围'", 15_000);
  await open();
  // A note left half-written: what the person does to the inputs meanwhile must not take it away.
  await goals.click("[data-record-menu] > summary");
  await goals.click("[data-event-form-open=note]");
  await goals.waitFor("document.activeElement?.name === 'note'");
  await goals.frameCommand("Input.insertText", { text: "还没写完的一段" });
  await goals.click("[data-event-form=note] [data-event-back]");
  await goals.click("[data-goal-materials-entry]");
  const link = "[data-event-reader-root] [data-placement-input-fixed] a";
  await goals.waitFor(`document.querySelector('${link}')?.checkVisibility()`);
  assert.equal(await goals.evaluate(`document.querySelector('${link}').textContent`), title);
  // One an assistant linked waits for the person. Accepting it here also settles the count on the Goal's closed row.
  const closedRow = (words: string) => goals.waitFor(`document.querySelector('[data-goal-materials-entry]')?.textContent === ${JSON.stringify(words)}`, 15_000);
  await closedRow("输入2 份，1 份待确认");
  const place = () => goals.evaluate<number>("document.querySelector('[data-reader-content]').scrollTop");
  await goals.click("[data-event-reader-root] [data-placement-input-accept]");
  const before = await place();
  await closedRow("输入2 份");
  assert.ok(before > 0 && Math.abs(await place() - before) < 80, "the list stays where the person pressed");
  await goals.waitFor(`!document.querySelector('[data-placement-input-accept]') && document.querySelector('${link}')?.checkVisibility()`);
  assert.equal(await goals.evaluate("document.querySelector('[data-event-form=note] [name=note]').value"), "还没写完的一段");
  await goals.click(link);
  const detail = "document.querySelector('[data-artifact-detail] [data-artifact-id]')";
  await b.waitFor(`document.body.dataset.desktopSurface === 'artifacts' && ${detail}?.checkVisibility() && ${detail}.querySelector('h1')`, 15_000);
  assert.deepEqual(await b.evaluate(`[${detail}.querySelector("h1").textContent, JSON.parse(${detail}.querySelector(".artifact-reference-label input").value).version_uuid]`), [title, version_uuid]);
});

test("library versions an agent proposes as a Goal's inputs wait beside the others; accepting one and declining another changes the list in place", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "pages"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { store, goals, projectId, localHost } = b;
  assert.ok(localHost && projectId);
  const project = molisWorkHostProjectReference({ projectId, databasePath: b.databasePath });
  const caller = await localHost.localPersonContext(project);
  const client = localHost.actionClient(project), person = bindActionClient(client, () => caller);
  const agent = bindActionClient(client, () => ({ ...caller, actor_id: "runtime:maker", audience: "agent" as const, principal: { kind: "assistant" as const } }));
  goalApplicationFor(store, projectId).goalEvents.createIntent({ project_id: projectId, goal_id: "ORDER", actor_kind: "user", actor_id: "web-user", title: "签订合同", outcome: "确认订单", idempotency_key: "order" });
  const pin = async (title: string) => {
    const { document } = await person.invoke(pagesActions.create, { title, markdown: title });
    return (await person.invoke(pagesActions.artifactPin, { subject_id: document.id })).artifact.version_uuid as string;
  };
  const kept = await pin("报价说明"), wanted = await pin("客户条款"), unwanted = await pin("旧版草稿"), handedIn = await pin("合同定稿");
  await person.invoke(goalsActions.artifactInputsAdd, { goal_id: "ORDER", reference: { version_uuid: kept } });
  for (const version_uuid of [wanted, unwanted]) {
    const { input } = await agent.invoke(goalsActions.artifactInputsAdd, { goal_id: "ORDER", reference: { version_uuid }, reason: "合同要引用它" });
    assert.equal(input.proposed, true);
  }
  await agent.invoke(goalsActions.deliverablesAdd, { goal_id: "ORDER", reference: { version_uuid: handedIn } });
  const links = async () => (await person.invoke(goalsActions.artifactInputsList, { goal_id: "ORDER" })).items.map(item => [item.reference.version_uuid, item.proposed] as const).sort();

  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + projectId + "/goals/ORDER" }, b.sessionId));
  await b.openGoalWork();
  if (await goals.evaluate("!document.querySelector('[data-goal-info]').open")) await goals.click("[data-goal-info] > summary");
  const closedRow = (words: string) => goals.waitFor(`document.querySelector('[data-goal-materials-entry]')?.textContent === ${JSON.stringify(words)}`, 15_000);
  await closedRow("输入3 份，2 份待确认");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-deliverables-entry]').textContent"), "交付物1 份待确认", "a deliverable only proposed is not counted as handed in");
  // A note left half-written, and the article it stands in: neither answer may draw the document again.
  await goals.click("[data-record-menu] > summary");
  await goals.click("[data-event-form-open=note]");
  await goals.waitFor("document.activeElement?.name === 'note'");
  await goals.frameCommand("Input.insertText", { text: "还没写完的一段" });
  await goals.click("[data-event-form=note] [data-event-back]");
  await goals.evaluate("document.querySelector('[data-goal-event-document]').dataset.sameArticle = 'yes'");
  await goals.click("[data-goal-materials-entry]");
  const link = (version_uuid: string) => `[data-event-reader-root] [data-workbench-item-id="/artifacts/versions/${version_uuid}"]`;
  const row = (version_uuid: string) => `document.querySelector('${link(version_uuid)}')?.closest("article")`;
  await goals.waitFor(`${row(wanted)}?.checkVisibility()`);
  const tags = (version_uuid: string) => goals.evaluate<string[]>(`[...${row(version_uuid)}.querySelectorAll(".goal-input-mode, button")].map(node => node.textContent)`);
  assert.deepEqual(await tags(kept), ["固定版本 v1", "移除"]);
  assert.deepEqual(await tags(wanted), ["固定版本 v1", "待确认", "认可这条输入", "移除"]);
  assert.deepEqual(await tags(unwanted), ["固定版本 v1", "待确认", "认可这条输入", "移除"]);
  assert.equal(await goals.evaluate(`document.querySelector('[data-goal-inputs] [data-workbench-item-id="/artifacts/versions/${handedIn}"]')`), null);

  const removeEdge = () => goals.evaluate<number>(`${row(wanted)}.querySelector("[data-placement-input-release]").getBoundingClientRect().right`);
  const edge = await removeEdge();
  await goals.click(`[data-event-reader-root] article:has([data-workbench-item-id="/artifacts/versions/${wanted}"]) [data-placement-input-accept]`);
  await closedRow("输入3 份，1 份待确认");
  assert.equal(await removeEdge(), edge, "the button beside the one that went stays where it was");
  assert.deepEqual(await tags(wanted), ["固定版本 v1", "已确认", "移除"]);
  assert.deepEqual(await links(), ([[kept, false], [wanted, false], [unwanted, true]] as const).toSorted());

  await goals.click(`[data-event-reader-root] article:has([data-workbench-item-id="/artifacts/versions/${unwanted}"]) [data-placement-input-release]`);
  await closedRow("输入2 份");
  assert.ok(await goals.evaluate(`!${row(unwanted)}`));
  assert.deepEqual(await links(), ([[kept, false], [wanted, false]] as const).toSorted());
  assert.deepEqual(await goals.evaluate("[document.querySelector('[data-goal-event-document]').dataset.sameArticle, document.querySelector('[data-event-form=note] [name=note]').value]"), ["yes", "还没写完的一段"]);

  // What the page changed in place is what a fresh page reads.
  await b.navigate(() => b.command("Page.reload", {}, b.sessionId));
  await b.openGoalWork();
  await closedRow("输入2 份");

  // Turned down and proposed once more, a version waits again.
  const propose = () => agent.invoke(goalsActions.artifactInputsAdd, { goal_id: "ORDER", reference: { version_uuid: unwanted }, reason: "合同要引用它" });
  await propose();
  await closedRow("输入3 份，1 份待确认");
  await goals.click("[data-goal-materials-entry]");
  await goals.click(`[data-event-reader-root] article:has([data-workbench-item-id="/artifacts/versions/${unwanted}"]) [data-placement-input-release]`);
  await closedRow("输入2 份");
  await propose();
  await closedRow("输入3 份，1 份待确认");
});

test("library versions an agent proposes as a Goal's deliverables wait for the person; accepting one and declining the other changes the page in place", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "pages"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { store, goals, projectId, localHost } = b;
  assert.ok(localHost && projectId);
  const project = molisWorkHostProjectReference({ projectId, databasePath: b.databasePath });
  const caller = await localHost.localPersonContext(project);
  const client = localHost.actionClient(project), person = bindActionClient(client, () => caller);
  const agent = bindActionClient(client, () => ({ ...caller, actor_id: "runtime:maker", audience: "agent" as const, principal: { kind: "assistant" as const } }));
  goalApplicationFor(store, projectId).goalEvents.createIntent({ project_id: projectId, goal_id: "ORDER", actor_kind: "user", actor_id: "web-user", title: "签订合同", outcome: "确认订单", idempotency_key: "order" });
  const pin = async (title: string) => {
    const { document } = await person.invoke(pagesActions.create, { title, markdown: title });
    return (await person.invoke(pagesActions.artifactPin, { subject_id: document.id })).artifact.version_uuid as string;
  };
  const wanted = await pin("合同定稿"), unwanted = await pin("旧版草稿");
  for (const version_uuid of [wanted, unwanted]) {
    const { deliverable } = await agent.invoke(goalsActions.deliverablesAdd, { goal_id: "ORDER", reference: { version_uuid }, reason: "合同写好了" });
    assert.equal(deliverable.proposed, true);
  }
  const links = async () => (await person.invoke(goalsActions.deliverablesList, { goal_id: "ORDER" })).items.map(item => [item.reference.version_uuid, item.proposed] as const).sort();

  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + projectId + "/goals/ORDER" }, b.sessionId));
  await b.openGoalWork();
  if (await goals.evaluate("!document.querySelector('[data-goal-info]').open")) await goals.click("[data-goal-info] > summary");
  const closedRow = (words: string) => goals.waitFor(`document.querySelector('[data-goal-deliverables-entry]:not([hidden])')?.textContent === ${JSON.stringify(words)}`, 15_000);
  await closedRow("交付物2 份待确认");
  // The completion form lists both; the person ticks the one they then turn down on the page.
  const box = (version_uuid: string) => `[...document.querySelectorAll('[data-event-form=closure] input[name=deliverable]')].find(input => JSON.parse(input.value).version_uuid === "${version_uuid}")`;
  const openClosure = async () => {
    await goals.click("[data-event-panel=requirements] [data-event-form-open=closure]");
    await goals.waitFor(`document.querySelector('[data-event-form=closure]')?.checkVisibility() && ${box(unwanted)}`);
  };
  await goals.click("[data-goal-deliverables-entry]");
  await openClosure();
  assert.deepEqual(await goals.evaluate(`[${box(wanted)}.checked, ${box(unwanted)}.checked]`), [false, false]);
  await goals.evaluate(`${box(unwanted)}.click()`);
  await goals.click("[data-event-form=closure] [data-event-back]");
  // A note left half-written, and the article it stands in: neither answer may draw the document again.
  await goals.click("[data-record-menu] > summary");
  await goals.click("[data-event-form-open=note]");
  await goals.waitFor("document.activeElement?.name === 'note'");
  await goals.frameCommand("Input.insertText", { text: "还没写完的一段" });
  await goals.click("[data-event-form=note] [data-event-back]");
  await goals.evaluate("document.querySelector('[data-goal-event-document]').dataset.sameArticle = 'yes'");
  await goals.click("[data-goal-deliverables-entry]");
  const link = (version_uuid: string) => `[data-goal-deliverables] [data-workbench-item-id="/artifacts/versions/${version_uuid}"]`;
  const row = (version_uuid: string) => `document.querySelector('${link(version_uuid)}')?.closest("article")`;
  await goals.waitFor(`${row(wanted)}?.checkVisibility()`);
  const tags = (version_uuid: string) => goals.evaluate<string[]>(`[...${row(version_uuid)}.querySelectorAll(".goal-input-mode, button")].map(node => node.textContent)`);
  for (const version_uuid of [wanted, unwanted]) assert.deepEqual(await tags(version_uuid), ["固定版本 v1", "待确认", "认可这份交付物", "移除"]);
  assert.equal(await goals.evaluate("document.querySelector('.artifact-embed')"), null, "a proposal is not drawn as handed in");

  const press = (version_uuid: string, button: "accept" | "release") => goals.click(`[data-goal-deliverables] article[data-version-uuid="${version_uuid}"] [data-placement-input-${button}]`);
  // On a narrow page the buttons stand under the name; the one beside the answer stays where it was there too.
  await b.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 860, deviceScaleFactor: 1, mobile: false }, b.sessionId);
  const removeEdge = () => goals.evaluate<number>(`${row(wanted)}.querySelector("[data-placement-input-release]").getBoundingClientRect().right`);
  await goals.waitFor(`${row(wanted)}.querySelector("[data-placement-input-accept]").getBoundingClientRect().top >= ${row(wanted)}.querySelector("div").getBoundingClientRect().bottom`);
  const edge = await removeEdge();
  await press(wanted, "accept");
  await closedRow("交付物已交付 1 份，1 份待确认");
  assert.equal(await removeEdge(), edge);
  assert.deepEqual(await tags(wanted), ["固定版本 v1", "已确认", "移除"]);
  assert.deepEqual(await links(), ([[wanted, false], [unwanted, true]] as const).toSorted());

  await press(unwanted, "release");
  await closedRow("交付物1 份");
  assert.ok(await goals.evaluate(`!${row(unwanted)}`));
  assert.deepEqual(await links(), [[wanted, false]]);
  assert.deepEqual(await goals.evaluate("[document.querySelector('[data-goal-event-document]').dataset.sameArticle, document.querySelector('[data-event-form=note] [name=note]').value]"), ["yes", "还没写完的一段"]);
  // The form follows the answers: what was accepted is ticked, and what was turned down no longer is.
  await openClosure();
  await goals.waitFor(`${box(wanted)}?.checked === true`);
  assert.equal(await goals.evaluate(`${box(unwanted)}.checked`), false);

  // What the page changed in place is what a fresh page reads.
  await b.navigate(() => b.command("Page.reload", {}, b.sessionId));
  await b.openGoalWork();
  await closedRow("交付物1 份");
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-goal-deliverables] .artifact-embed').length"), 1);

  // A Goal with nothing handed in and its only proposal turned down shows no deliverables at all.
  await person.invoke(goalsActions.deliverablesRemove, { goal_id: "ORDER", reference: { version_uuid: wanted } });
  await agent.invoke(goalsActions.deliverablesAdd, { goal_id: "ORDER", reference: { version_uuid: unwanted } });
  await closedRow("交付物1 份待确认");
  await goals.click("[data-goal-deliverables-entry]");
  await press(unwanted, "release");
  await goals.waitFor("document.querySelector('[data-goal-deliverables-entry]').hidden && document.querySelector('[data-goal-deliverables]').hidden");
  assert.deepEqual(await links(), []);
  // Proposed once more, the Goal reads word for word as it did before the answer; what the page changed in place counts too.
  await agent.invoke(goalsActions.deliverablesAdd, { goal_id: "ORDER", reference: { version_uuid: unwanted } });
  await closedRow("交付物1 份待确认");
});

for (const retryRead of [false, true]) test("the Goals frame confirms a tree and records a separate event decision through the project review port" +
  (retryRead ? " with a failed document read and retry" : ""), { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals, projectId: project_id } = b;
  assert.ok(project_id);
  const app = goalApplicationFor(b.store, project_id);
  const goal_id = "DECIDE";
  app.goalEvents.createIntent({ project_id, actor_kind: "user", actor_id: "browser-test", goal_id, title: "选定交付时间",
    outcome: "确认排期", idempotency_key: "create-goal" });
  app.goalEvents.requestDecision({ project_id, goal_id, actor_kind: "runtime", actor_id: "runtime:planner", idempotency_key: "ask",
    question: "沿用原排期吗？", options: [{ option_id: "keep", label: "沿用", impact: "按期交付" },
      { option_id: "move", label: "调整", impact: "重新排期" }], purpose: "suggestion", scope: { action: "confirm_schedule" } });
  const { proposal } = app.goalTreeSubmission.submitGoalTreeProposal({
    project_id, actor_id: "runtime:planner", submitted_session_id: "planning", summary: "补充交付准备",
    items: [{ item_id: "preparation", kind: "goal", operation: "create", payload: { title: "核对清单", outcome: "逐项核对", goal_id: "CHECK" },
      source_refs: ["runtime"], reason: "交付前核对", confidence: 1 }], idempotency_key: "add-check",
  });
  const prefix = "/projects/" + project_id;
  const reviews: string[] = [];
  b.server.on("request", request => {
    const path = new URL(request.url!, b.origin).pathname;
    if (request.method === "POST" && path.startsWith(prefix + "/api/project-approvals/")) reviews.push(path.split("/").at(-1)!);
  });
  b.observePageClient(GOALS_PLUGIN_ID, refreshOnCall);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/" }, b.sessionId));
  await b.showGoalStageList();
  const entry = '[data-goal-proposal-entry][id="' + proposal.proposal_id + '"]';
  await goals.click(entry + " > summary");
  await goals.click(entry + " button[value=confirm]");
  await goals.waitFor(`!document.querySelector('${entry}')`);
  assert.equal(app.goalEvents.readState(project_id, "CHECK").intent.title, "核对清单");
  assert.deepEqual(reviews, ["request", "decide"]);
  await b.openGoalWork(goal_id);
  const choose = "[data-goal-option][value=move]";
  await goals.click(choose);
  await goals.click("[data-goal-tab=requirements]");
  await goals.waitFor("document.querySelector('[data-event-reader-root]').checkVisibility() && !document.querySelector('[data-event-timeline]').checkVisibility()");
  await goals.click("[data-goal-tab=timeline]");
  await goals.waitFor(`document.querySelector('${choose}').checked && document.querySelector('[data-event-timeline]').checkVisibility()`);
  assert.deepEqual(reviews, ["request", "decide"]);
  assert.equal(app.goalEvents.readState(project_id, goal_id).pending_decisions.length, 1);
  await goals.click("[data-goal-bar-end] [data-event-form-open=decision]");
  const form = "[data-event-form=decision]";
  await goals.waitFor(`document.querySelector('${form} input[value=move]').checked`);
  await goals.click(form + " input[value=keep]");
  const conclusion = "按原排期交付 <周三>";
  await goals.evaluate(`(() => {
    const field = document.querySelector('${form} textarea[name=conclusion]');
    field.value = ${JSON.stringify(conclusion)};
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const submit = form + " button[type=submit]";
  if (!retryRead) await goals.click(submit);
  else {
    // Only the read following the confirmed write fails. The retry must never submit the decision again.
    const retry = form + " [data-retry-read]";
    const failure = { error: "Project is reconnecting", code: "fixture.project_unavailable",
      call_id: "a3bb70df-d8df-48a4-8243-7b431fd529cb", recovery: "reconnect" };
    await b.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/stage/" + GOALS_PLUGIN_ID + "*route_kind=document*" }] }, b.sessionId);
    try {
      for (const button of [submit, retry]) {
        const request = Promise.withResolvers<string>();
        const release = b.on("Fetch.requestPaused", event => request.resolve(String(event.requestId)));
        try {
          await goals.click(button);
          await b.command("Fetch.fulfillRequest", { requestId: await request.promise, responseCode: 503,
            responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(failure)).toString("base64") }, b.sessionId);
          await goals.waitFor(`document.querySelector('${retry}')?.checkVisibility() && !document.querySelector('[data-goal-document-loading]')`);
          assert.equal(await goals.evaluate(`document.querySelector('${form} [data-form-status]').innerText.includes(
            globalThis.t.text("goals.event-document-client.saved-retry-reading-will-not-write-another-record"))`), true);
          assert.equal(await goals.evaluate(`document.querySelector('${form} textarea[name=conclusion]').value`), conclusion);
          assert.deepEqual(reviews, ["request", "decide", "request", "decide"]);
          // What arrives meanwhile leaves the way to read again where it is.
          await goals.evaluate("document.activeElement?.blur(), window.refreshPage('self')");
          assert.equal(await goals.evaluate(`Boolean(document.querySelector('${retry}')?.checkVisibility())`), true);
        } finally { release(); }
      }
    } finally { await b.command("Fetch.disable", {}, b.sessionId); }
    await goals.click(retry);
  }
  // The timeline lists both the question and the answer. The person's words live in the latest event's detail.
  const decisions = "[data-timeline-item].is-decision";
  await goals.waitFor(`document.querySelectorAll('${decisions}').length === 2`);
  await goals.click(decisions);
  await goals.waitFor(`document.querySelector('[data-event-sheet]')?.innerText.includes(${JSON.stringify(conclusion)})`);
  const state = app.goalEvents.readState(project_id, goal_id);
  assert.equal(state.pending_decisions.length, 0);
  assert.deepEqual(state.current_decisions.map(row => [row.selected_option_id, row.conclusion]), [["keep", conclusion]]);
  assert.deepEqual(reviews, ["request", "decide", "request", "decide"]);
});

test("after a decision, a refresh with nothing new leaves the open Goal in place, and unsaved words outlive any refresh", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals } = b, project_id = b.projectId!;
  const { goalEvents } = goalApplicationFor(b.store, project_id);
  const goal = { project_id, goal_id: "DECIDE" }, runtime = { actor_kind: "runtime" as const, actor_id: "runtime:planner" };
  goalEvents.createIntent({ ...goal, actor_kind: "user", actor_id: "browser-test", title: "选定交付时间", outcome: "确认排期", idempotency_key: "create-goal" });
  goalEvents.requestDecision({ ...goal, ...runtime, idempotency_key: "ask", question: "沿用原排期吗？", purpose: "suggestion",
    scope: { action: "confirm_schedule" }, options: [{ option_id: "keep", label: "沿用", impact: "按期交付" }, { option_id: "move", label: "调整", impact: "重新排期" }] });
  b.observePageClient(GOALS_PLUGIN_ID, refreshOnCall);
  const refresh = async () => { for (const topic of ["self", "view:stage", "self"]) await goals.evaluate(`window.refreshPage("${topic}")`); };
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/" }, b.sessionId));
  await b.showGoalStageList();
  await b.openGoalWork(goal.goal_id);
  await goals.click("[data-event-form-open=decision]");
  await goals.click("[data-event-form=decision] input[value=keep]");
  const type = (form: string, words: string) => goals.evaluate(`(() => {
    const field = document.querySelector("[data-event-form=${form}] textarea");
    field.value = ${JSON.stringify(words)};
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await type("decision", "按原排期交付");
  await goals.click("[data-event-form=decision] button[type=submit]");
  const row = "[data-timeline-item].is-decision";
  await goals.waitFor(`document.querySelectorAll('${row}').length === 2`);
  await goals.evaluate(`void (window.rowOnShow = document.querySelector('${row}'))`);
  await refresh();
  assert.equal(await goals.evaluate("window.rowOnShow.isConnected"), true, "the row a person may be pressing is not replaced by the same row");

  await goals.click("[data-record-menu] > summary");
  await goals.click("[data-event-form-open=note]");
  const words = "还没存的话 <稍后再说>";
  await type("note", words);
  const written = () => goals.evaluate(`document.querySelector("[data-event-form=note]:not([hidden]) textarea")?.value`);
  await refresh();
  assert.equal(await written(), words);
  const note = goalEvents.recordNote({ ...goal, ...runtime, body: "新交付物已收到", idempotency_key: "late-note" });
  await refresh();
  assert.equal(await written(), words);
  // What came meanwhile was only put off: it is on the page once the form is left.
  await goals.click("[data-event-form=note] [data-event-back]");
  await goals.waitFor(`document.querySelector('[data-timeline-item="${note.event_id}"]')?.checkVisibility()`);
});

test("words left in a folded form outlive what is new on the Goal and the saving of another form, but not their own question", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "pages"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals, localHost } = b, project_id = b.projectId!;
  assert.ok(localHost);
  const project = molisWorkHostProjectReference({ projectId: project_id, databasePath: b.databasePath });
  const caller = await localHost.localPersonContext(project);
  const client = localHost.actionClient(project), person = bindActionClient(client, () => caller);
  const agent = bindActionClient(client, () => ({ ...caller, actor_id: "runtime:maker", audience: "agent" as const, principal: { kind: "assistant" as const } }));
  const { goalEvents } = goalApplicationFor(b.store, project_id);
  const goal = { project_id, goal_id: "FOLDED" }, runtime = { actor_kind: "runtime" as const, actor_id: "runtime:planner" };
  goalEvents.createIntent({ ...goal, actor_kind: "user", actor_id: "web-user", title: "签订合同", outcome: "确认订单", idempotency_key: "folded" });
  const ask = (key: string, question: string) => goalEvents.requestDecision({ ...goal, ...runtime, idempotency_key: key, question, purpose: "suggestion",
    scope: { action: "confirm_schedule" }, options: [{ option_id: "keep", label: "沿用", impact: "按期交付" }] });
  const template = (version: number, purpose: string) => goalEvents.configure({ ...goal, ...runtime, idempotency_key: "template-" + version, types: [{ type_id: "delivery", version, name: "交付", purpose,
    semantic_family: "delivery", source: { kind: "runtime", label: "计划" }, fields: [{ field_id: "piece", name: "交付了什么", purpose: "结果", format: "text", required: true }] }] });
  template(1, "可使用的结果");
  const first = ask("ask-1", "沿用原排期吗？");
  const propose = async (title: string) => {
    const { document } = await person.invoke(pagesActions.create, { title, markdown: title });
    const { version_uuid } = (await person.invoke(pagesActions.artifactPin, { subject_id: document.id })).artifact;
    await agent.invoke(goalsActions.deliverablesAdd, { goal_id: goal.goal_id, reference: { version_uuid }, reason: "写好了" });
    return version_uuid as string;
  };
  const ticked = await propose("合同定稿");
  b.observePageClient(GOALS_PLUGIN_ID, refreshOnCall);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/goals/" + goal.goal_id }, b.sessionId));
  await b.openGoalWork();
  const field = (form: string, name: string) => `document.querySelector('[data-event-form=${form}] [name=${name}]')`;
  const read = (form: string, name: string) => goals.evaluate<string>(`${field(form, name)}.value`);
  const box = (version_uuid: string) => `[...document.querySelectorAll('[data-event-form=closure] input[name=deliverable]')].find(input => JSON.parse(input.value).version_uuid === "${version_uuid}")`;
  // The buttons that open these forms stand in menus and panels of their own; what is tested is what the forms hold.
  const open = (form: string) => goals.evaluate(`document.querySelector('[data-event-form-open=${form}]').click()`);
  const fold = (form: string) => goals.click(`[data-event-form=${form}] [data-event-back]`);
  const write = async (form: string, name: string, words: string) => {
    await open(form);
    await goals.waitFor(`${field(form, name)}.checkVisibility()`);
    await goals.evaluate(`(() => { const field = ${field(form, name)}; field.value = ${JSON.stringify(words)}; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  };
  await write("note", "note", "还没写完的一段 <稍后再说>");
  await fold("note");
  await write("decision", "conclusion", "按原排期交付");
  await goals.click("[data-event-form=decision] input[value=keep]");
  await fold("decision");
  await write("type-edit", "purpose", "客户能直接用的结果");
  await fold("type-edit");
  await write("closure", "reason", "客户已经签字");
  await goals.waitFor(box(ticked));
  await goals.evaluate(`${box(ticked)}.click()`);
  await fold("closure");

  // Something new on the Goal draws it again, whichever way the page hears of it.
  const proposed = await propose("补充条款");
  for (const topic of ["view:stage", "self"]) {
    const { event_id } = goalEvents.recordNote({ ...goal, ...runtime, body: "新消息 " + topic, idempotency_key: "late-" + topic });
    await goals.evaluate(`window.refreshPage("${topic}")`);
    await goals.waitFor(`document.querySelector('[data-timeline-item="${event_id}"]')?.checkVisibility()`);
    assert.equal(await goals.evaluate("Boolean(document.querySelector('[data-event-form]:not([hidden])'))"), false, "a folded form stays folded");
    assert.deepEqual([await read("note", "note"), await read("decision", "conclusion"), await read("type-edit", "purpose"), await read("closure", "reason")],
      ["还没写完的一段 <稍后再说>", "按原排期交付", "客户能直接用的结果", "客户已经签字"]);
  }
  // What was chosen is kept with the words: an answer sent without its option would be another answer.
  assert.equal(await goals.evaluate("document.querySelector('[data-event-form=decision] input[value=keep]').checked"), true);
  // The closure form lists what was proposed meanwhile, and keeps the tick it had.
  await open("closure");
  await goals.waitFor(box(proposed));
  assert.deepEqual(await goals.evaluate(`[${box(ticked)}.checked, ${box(proposed)}.checked]`), [true, false]);
  await fold("closure");

  // Saving one form draws the Goal again: that form starts empty, the others keep their words.
  await write("progress", "summary", "等客户回信");
  await goals.click("[data-event-form=progress] button[type=submit]");
  await goals.waitFor(`document.querySelector('[data-event-form=progress]').hidden && ${field("progress", "summary")}.value === ""`);
  assert.deepEqual([await read("note", "note"), await read("decision", "conclusion"), await read("closure", "reason")],
    ["还没写完的一段 <稍后再说>", "按原排期交付", "客户已经签字"]);
  await open("note");
  await goals.click("[data-event-form=note] button[type=submit]");
  await goals.waitFor(`document.querySelector('[data-event-form=note]').hidden && ${field("note", "note")}.value === ""`);
  assert.deepEqual(goalEvents.readState(project_id, goal.goal_id).pending_decisions.map(one => one.request_id), [first.decision_request.request_id]);

  // The question was answered elsewhere and another is asked, and the template has a new version: the words were for the first ones.
  goalEvents.recordTrustedDecision({ ...goal, idempotency_key: "answer", authority: hostEventDecisionAuthority("web", project_id, "web-user", "answer"),
    request_id: first.decision_request.request_id, selected_option_id: "keep", conclusion: "沿用", effects: [], scope: { action: "confirm_schedule" } });
  ask("ask-2", "合同要不要加违约条款？");
  template(2, "可使用、已验收的结果");
  await goals.evaluate(`window.refreshPage("self")`);
  await goals.waitFor(`document.querySelector('[data-event-form=decision] .reader-lead')?.textContent === "合同要不要加违约条款？"`);
  assert.deepEqual([await read("decision", "conclusion"), await read("type-edit", "purpose"), await read("type-edit", "version"), await read("closure", "reason")],
    ["", "可使用、已验收的结果", "3", "客户已经签字"]);

  // A plan waiting on this Goal keeps the reason half written in it when another form is saved.
  await agent.invoke(goalsActions.treeSubmit, { root_goal_id: goal.goal_id, summary: "拆一个子目标", idempotency_key: "plan", items: [{ item_id: "child-item", kind: "goal", operation: "create",
    payload: { goal_id: "child-goal", title: "子目标", outcome: "结果" }, source_refs: ["runtime"], reason: "需要", confidence: 0.9 }] });
  await goals.evaluate(`window.refreshPage("self")`);
  const reason = "document.querySelector('[data-goal-decision-panel] [data-goal-tree-decision-form] [name=reason]')";
  await goals.waitFor(`${reason}?.checkVisibility()`);
  await goals.evaluate(`(() => { ${reason}.value = "先别拆"; ${reason}.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("[data-goal-decision-panel]").dataset.before = "yes"; })()`);
  await write("progress", "summary", "合同已寄出");
  await goals.click("[data-event-form=progress] button[type=submit]");
  await goals.waitFor("document.querySelector('[data-goal-decision-panel]:not([data-before])')");
  assert.equal(await goals.evaluate(`${reason}.value`), "先别拆");
});

test("what a form of a Goal holds comes back after another Goal and after a reload, and goes once it is sent or cleared", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals", "pages"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals, localHost } = b, project_id = b.projectId!;
  assert.ok(localHost);
  const project = molisWorkHostProjectReference({ projectId: project_id, databasePath: b.databasePath });
  const caller = await localHost.localPersonContext(project);
  const client = localHost.actionClient(project), person = bindActionClient(client, () => caller);
  const agent = bindActionClient(client, () => ({ ...caller, actor_id: "runtime:maker", audience: "agent" as const, principal: { kind: "assistant" as const } }));
  const { goalEvents } = goalApplicationFor(b.store, project_id);
  const goal = { project_id, goal_id: "KEPT" }, runtime = { actor_kind: "runtime" as const, actor_id: "runtime:planner" };
  for (const [goal_id, title] of [["KEPT", "签订合同"], ["OTHER", "上线新首页"]] as const)
    goalEvents.createIntent({ project_id, goal_id, actor_kind: "user", actor_id: "web-user", title, outcome: "做完", idempotency_key: goal_id });
  goalEvents.requestDecision({ ...goal, ...runtime, idempotency_key: "ask", question: "沿用原排期吗？", purpose: "suggestion",
    scope: { action: "confirm_schedule" }, options: [{ option_id: "keep", label: "沿用", impact: "按期交付" }, { option_id: "move", label: "调整", impact: "重新排期" }] });
  const { document: page } = await person.invoke(pagesActions.create, { title: "合同定稿", markdown: "合同定稿" });
  const { version_uuid } = (await person.invoke(pagesActions.artifactPin, { subject_id: page.id })).artifact;
  await agent.invoke(goalsActions.deliverablesAdd, { goal_id: goal.goal_id, reference: { version_uuid }, reason: "写好了" });
  await agent.invoke(goalsActions.treeSubmit, { root_goal_id: goal.goal_id, summary: "拆一个子目标", idempotency_key: "plan", items: [{ item_id: "child-item", kind: "goal", operation: "create",
    payload: { goal_id: "child-goal", title: "子目标", outcome: "结果" }, source_refs: ["runtime"], reason: "需要", confidence: 0.9 }] });
  b.observePageClient(GOALS_PLUGIN_ID, `const swap = host.drafts.compareAndSwap;
    host = { ...host, drafts: { ...host.drafts, compareAndSwap: (...write) => window.draftsRefused ? Promise.reject(new Error("The disk is full")) : swap(...write) } };`);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/goals/" + goal.goal_id }, b.sessionId));
  await b.openGoalWork("KEPT");
  const on = (form: string, rest = "") => `document.querySelector(${JSON.stringify(`[data-event-form=${form}]${rest && " " + rest}`)})`;
  const held = (form: string, rest: string) => goals.evaluate<string>(`${on(form, rest)}.value`);
  const open = async (form: string) => {
    await goals.evaluate(`document.querySelector('[data-event-form-open=${form}], [data-event-reader=${form}]').click()`);
    await goals.waitFor(`${on(form)}?.checkVisibility() && !document.querySelector('[data-event-form=${form}]').inert`);
  };
  const type = (field: string, words: string) => goals.evaluate(`(() => { const field = ${field}; field.value = ${JSON.stringify(words)}; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const back = (form: string) => goals.waitFor(`${on(form, "[data-form-draft-clear]")}?.checkVisibility()`);
  const tick = `[...document.querySelectorAll('[data-event-form=closure] input[name=deliverable]')].find(input => JSON.parse(input.value).version_uuid === "${version_uuid}")`;
  const reason = "document.querySelector('[data-goal-decision-panel] [data-goal-tree-decision-form] [name=reason]')";

  // A draft that cannot be kept is said, with the way to keep it after all; until then the text counts as unsaved.
  await open("note");
  await goals.evaluate("void (window.draftsRefused = true)");
  await type(on("note", "textarea"), "还没写完的一段 <稍后再说>");
  const unkept = "[...document.querySelectorAll('[data-failure-toast] button')].find(button => button.textContent === '重新保存')";
  const marked = "document.querySelector('[data-event-form=note]').hasAttribute('data-draft-kept')";
  const told = "document.querySelector('[data-failure-toast]').checkVisibility()";
  await goals.waitFor(`${unkept} && document.querySelector('[data-failure-toast]').textContent.includes('草稿保存失败，请先不要离开当前页面。') && !${marked}`);
  // Tried again in vain it is said again; kept after all, nothing is left lying over the form.
  await goals.evaluate(`void (window.firstTold = ${unkept})`);
  await goals.click("[data-failure-toast] [data-molis-failure-step]");
  await goals.waitFor(`${unkept} && ${unkept} !== window.firstTold && ${told} && !${marked}`);
  await goals.evaluate("void (window.draftsRefused = false)");
  await goals.click("[data-failure-toast] [data-molis-failure-step]");
  await goals.waitFor(`${marked} && !${told}`);
  await open("decision");
  await type(on("decision", "textarea"), "按原排期交付");
  await goals.click("[data-event-form=decision] input[value=keep]");
  await open("type");
  await type(on("type", "[name=name]"), "交付");
  await goals.click("[data-event-form=type] [data-add-type-field]");
  await type(on("type", ".type-field-row:last-child [name=field_name]"), "交付日期");
  await open("closure");
  await type(on("closure", "[name=reason]"), "客户已经签字");
  await goals.evaluate(`${on("closure", "[name=kind]")}.value = "cancel", ${on("closure", "[name=kind]")}.dispatchEvent(new Event("change", { bubbles: true }))`);
  await goals.waitFor(tick);
  await goals.evaluate(`${tick}.click()`);
  await type(reason, "先别拆");

  const other = async () => {
    await b.openGoalWork("OTHER");
    await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'OTHER'");
    await open("note");
    assert.equal(await held("note", "textarea"), "", "another Goal's form is its own");
    await b.openGoalWork("KEPT");
    await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'KEPT'");
  };
  const reload = async () => { await b.reloadPage(); await b.openGoalWork("KEPT"); };
  for (const leave of [other, reload]) {
    await leave();
    await goals.waitFor(`${reason}?.value === "先别拆"`);
    await open("note"); await back("note");
    assert.equal(await held("note", "textarea"), "还没写完的一段 <稍后再说>");
    await open("decision"); await back("decision");
    assert.deepEqual([await held("decision", "textarea"), await goals.evaluate(`${on("decision", "input[value=keep]")}.checked`)], ["按原排期交付", true]);
    await open("type"); await back("type");
    assert.deepEqual(await goals.evaluate("[...document.querySelectorAll('[data-event-form=type] :is([name=name], [name=field_name])')].map(field => field.value)"), ["交付", "内容", "交付日期"]);
    await open("closure"); await back("closure");
    assert.deepEqual([await held("closure", "[name=reason]"), await held("closure", "[name=kind]")], ["客户已经签字", "cancel"]);
    await goals.waitFor(`${tick}?.checked === true`);
  }

  // The answer to the note is lost after it was written: sent again after a reload it is the same note.
  await open("note");
  await b.command("Fetch.enable", { patterns: [{ urlPattern: "*/event-note*", requestStage: "Response" }] }, b.sessionId);
  const written = Promise.withResolvers<string>(), release = b.on("Fetch.requestPaused", event => written.resolve(String(event.requestId)));
  await goals.click("[data-event-form=note] button[type=submit]");
  await b.command("Fetch.failRequest", { requestId: await written.promise, errorReason: "ConnectionReset" }, b.sessionId);
  await goals.waitFor(`${on("note", "[data-form-status]")}.checkVisibility() && !document.querySelector('[data-event-form=note]').hasAttribute("aria-busy")`);
  release();
  await b.command("Fetch.disable", {}, b.sessionId);
  await reload();
  await open("note"); await back("note");
  await goals.click("[data-event-form=note] button[type=submit]");
  await goals.waitFor(`document.querySelector('[data-event-form=note]').hidden && ${on("note", "textarea")}.value === ""`);
  assert.equal(await goals.evaluate("[...document.querySelectorAll('[data-timeline-item]')].filter(item => item.textContent.includes('还没写完的一段')).length"), 1);

  // Sent, or cleared, it does not come back.
  await open("closure"); await back("closure");
  await goals.click("[data-event-form=closure] [data-form-draft-clear]");
  await goals.waitFor(`${on("closure")}.checkVisibility() && ${on("closure", "[name=reason]")}.value === "" && ${on("closure", "[name=kind]")}.value === "complete"`);
  await reload();
  for (const form of ["note", "closure"]) {
    await open(form);
    assert.equal(await goals.evaluate(`Boolean(${on(form, "[data-form-draft-clear]")})`), false);
  }
  assert.deepEqual([await held("note", "textarea"), await held("closure", "[name=reason]")], ["", ""]);
});

test("what the new-Goal dialog and the reason for the trash hold comes back after a reload, and goes once it is sent or cleared", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  assert.ok(b.localHost);
  const { goals } = b, project_id = b.projectId!, { goalEvents } = goalApplicationFor(b.store, project_id);
  for (const [goal_id, title] of [["SIGN", "签订合同"], ["LAUNCH", "上线新首页"]] as const)
    goalEvents.createIntent({ project_id, goal_id, actor_kind: "user", actor_id: "web-user", title, outcome: "做完", idempotency_key: goal_id });
  const project = molisWorkHostProjectReference({ projectId: project_id, databasePath: b.databasePath });
  const caller = await b.localHost.localPersonContext(project), actions = bindActionClient(b.localHost.actionClient(project), () => caller);
  // The size of the window the complete run has: what lies over a dialog shows here first.
  await b.command("Emulation.setDeviceMetricsOverride", { width: 780, height: 493, deviceScaleFactor: 1, mobile: false }, b.sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/goals/SIGN" }, b.sessionId));
  await b.openGoalWork("SIGN");
  const create = "[data-create-form]", trash = "[data-goal-trash-form]";
  const enter = (form: string, values: Record<string, string>) => goals.evaluate(`(() => { const form = document.querySelector(${JSON.stringify(form)});
    for (const [name, value] of Object.entries(${JSON.stringify(values)})) { const field = form.elements.namedItem(name); field.value = value;
      for (const type of field.matches("select") ? ["input", "change"] : ["input"]) field.dispatchEvent(new Event(type, { bubbles: true })); } })()`);
  const held = (form: string, names: readonly string[]) => goals.evaluate<string[]>(`${JSON.stringify(names)}.map(name => document.querySelector(${JSON.stringify(form)}).elements.namedItem(name).value)`);
  const said = (form: string) => `document.querySelector(${JSON.stringify(form + " [data-form-draft-clear]")})?.checkVisibility()`;
  const ready = (form: string) => goals.waitFor(`document.querySelector(${JSON.stringify(form)}).checkVisibility() && !document.querySelector(${JSON.stringify(form)}).inert && document.activeElement?.closest(${JSON.stringify(form)})`);
  // Opened with the mouse, as a person does: Chrome lets a page in a frame take the focus only after that.
  const openCreate = async () => { await b.showGoalStageList(); await goals.click("[data-goal-stage-chrome] [data-open-create]"); await ready(create); };
  const openTrash = async (id: string) => { await b.openGoalWork(id); await goals.click("[data-goal-node-workspace] .goal-more > summary"); await goals.click(`[data-open-goal-trash][data-goal-id="${id}"]`); await ready(trash); };
  const needs = "document.querySelector('[data-create-form] [name=dependency_goal_ids][value=LAUNCH]')";
  const shut = "document.querySelector('[data-create-dialog] [data-close-create]')";
  const made = (title: string) => boardSnapshot(b.store, project_id).goals.filter(goal => goal.title === title);

  // The dialog comes back whole: a parent or a prerequisite that went missing would make another Goal of it.
  await openCreate();
  const words = { title: "核对访谈记录 <初稿>", outcome: "原文留给下一次讨论", why: "上次漏了两条", parent_goal_id: "SIGN" }, names = Object.keys(words);
  await enter(create, words);
  await goals.evaluate(`${needs}.click()`);
  await b.reloadPage();
  await openCreate(); await goals.waitFor(said(create));
  assert.deepEqual(await held(create, names), Object.values(words));
  assert.equal(await goals.evaluate(`${needs}.checked && ${needs}.checkVisibility()`), true, "what came back is not hidden in the fold");
  // Closed, its choices are drawn again as Goals come and go; opened, the ones made are still made.
  await goals.evaluate(`${shut}.click()`);
  await actions.invoke(goalsActions.create, { title: "核对文案", outcome: "没有错别字", idempotency_key: "copy", parent_goal_id: "SIGN" });
  await goals.waitFor("document.querySelectorAll('[data-create-form] [name=dependency_goal_ids]').length === 3");
  await openCreate(); await goals.waitFor(said(create));
  assert.deepEqual([await held(create, names), await goals.evaluate(`${needs}.checked`)], [Object.values(words), true]);

  // The answer is lost after the Goal was made: sent again after a reload it is the same Goal.
  await b.command("Fetch.enable", { patterns: [{ urlPattern: "*/goals", requestStage: "Response" }] }, b.sessionId);
  const written = Promise.withResolvers<string>(), release = b.on("Fetch.requestPaused", event => written.resolve(String(event.requestId)));
  await goals.click("[data-create-submit]");
  await b.command("Fetch.failRequest", { requestId: await written.promise, errorReason: "ConnectionReset" }, b.sessionId);
  await goals.waitFor("document.querySelector('[data-create-error]').checkVisibility() && !document.querySelector('[data-create-submit]').disabled");
  release();
  await b.command("Fetch.disable", {}, b.sessionId);
  await b.reloadPage();
  await openCreate(); await goals.waitFor(said(create));
  await goals.click("[data-create-submit]");
  await goals.waitFor("!document.querySelector('[data-create-dialog]').open");
  assert.equal(made(words.title).length, 1);

  // Sent, it does not come back; closed, it does; cleared, it does not.
  await b.reloadPage();
  await openCreate();
  assert.deepEqual([await held(create, names), await goals.evaluate(`Boolean(${said(create)})`)], [["", "", "", ""], false]);
  await enter(create, { title: "先记一笔" });
  await goals.evaluate(`${shut}.click()`);
  await b.reloadPage();
  await openCreate(); await goals.waitFor(said(create));
  await goals.click(create + " [data-form-draft-clear]");
  await goals.waitFor(`!${said(create)}`);
  assert.deepEqual(await held(create, ["title"]), [""]);
  await b.reloadPage();
  await openCreate();
  assert.deepEqual([await held(create, ["title"]), await goals.evaluate(`Boolean(${said(create)})`)], [[""], false]);
  await goals.evaluate(`${shut}.click()`);

  // A reason belongs to its Goal.
  await openTrash("SIGN");
  await enter(trash, { reason: "客户改签了 <另一份>" });
  await b.reloadPage();
  await openTrash("LAUNCH");
  assert.deepEqual([await held(trash, ["reason"]), await goals.evaluate(`Boolean(${said(trash)})`)], [[""], false]);
  await goals.evaluate("document.querySelector('[data-close-goal-trash]').click()");
  await openTrash("SIGN"); await goals.waitFor(said(trash));
  assert.deepEqual(await held(trash, ["reason"]), ["客户改签了 <另一份>"]);
  await goals.click("[data-goal-trash-submit]");
  await goals.waitFor("!document.querySelector('[data-goal-trash-dialog]').open");
  assert.deepEqual(goalApplicationFor(b.store).goalsStore.db.prepare("SELECT goal_id, trash_reason FROM goal_trash_records").all().map(row => Object.values(row as object)), [["SIGN", "客户改签了 <另一份>"]]);
});

test("a Goal made elsewhere under the one that is open is on its page without a reload", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  assert.ok(b.localHost);
  const { goals } = b, project_id = b.projectId!;
  goalApplicationFor(b.store, project_id).goalEvents.createIntent({ project_id, goal_id: "LAUNCH", actor_kind: "user", actor_id: "web-user", title: "上线新首页", outcome: "周五对外可见", idempotency_key: "launch" });
  const project = molisWorkHostProjectReference({ projectId: project_id, databasePath: b.databasePath });
  const caller = await b.localHost.localPersonContext(project), actions = bindActionClient(b.localHost.actionClient(project), () => caller);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/" }, b.sessionId));
  await b.click(`[data-work-surface-open="${GOALS_PLUGIN_ID}"]`);
  await goals.clientReady();
  await goals.waitFor(`document.querySelector('.tree-node[data-select-goal="LAUNCH"]')`);
  await goals.click('.tree-node[data-select-goal="LAUNCH"]');
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.textContent.includes('周五对外可见')");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-event-document]').textContent.includes('核对文案')"), false);
  // The action names the new Goal and nothing else: the page has never heard of it, and it hangs from the one in front.
  await actions.invoke(goalsActions.create, { title: "核对文案", outcome: "没有错别字", idempotency_key: "copy", parent_goal_id: "LAUNCH" });
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.textContent.includes('核对文案')");
});

test("an entry of the Goal that is pressed while the page reads again opens, and what is new is there after it", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  assert.ok(b.localHost);
  const { goals } = b, project_id = b.projectId!;
  goalApplicationFor(b.store, project_id).goalEvents.createIntent({ project_id, goal_id: "LAUNCH", actor_kind: "user", actor_id: "web-user", title: "上线新首页", outcome: "周五对外可见", idempotency_key: "launch" });
  const project = molisWorkHostProjectReference({ projectId: project_id, databasePath: b.databasePath });
  const caller = await b.localHost.localPersonContext(project), actions = bindActionClient(b.localHost.actionClient(project), () => caller);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/" }, b.sessionId));
  await b.openGoalWork("LAUNCH");
  const entry = "[data-goal-event-document] [data-timeline-item]", shown = "document.querySelector('[data-goal-event-document]').textContent.includes('核对文案')";
  await goals.waitFor(`document.querySelector('${entry}')?.getAttribute('aria-expanded') === 'false'`);
  const read = Promise.withResolvers<void>();
  b.server.on("request", (request, response) => {
    if (/\/api\/stage\/.*route_kind=(document|refresh)/u.test(request.url ?? "")) response.on("finish", () => read.resolve());
  });
  const at = { ...await goals.point(entry), button: "left", clickCount: 1 };
  await b.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, b.sessionId);
  await actions.invoke(goalsActions.create, { title: "核对文案", outcome: "没有错别字", idempotency_key: "copy", parent_goal_id: "LAUNCH" });
  await read.promise;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await goals.evaluate(shown), false, "nothing is drawn again under the press");
  await b.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, b.sessionId);
  await goals.waitFor(`[...document.querySelectorAll('${entry}')].some(item => item.getAttribute('aria-expanded') === 'true')`);
  await goals.waitFor(shown);
});

// Merged from tests/goals.e2e.test.ts (using sharedGoalChrome)
test("switching from an active Goal to a trashed Goal clears the header action menu and returning restores it", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const { goals } = b;
  await b.setViewport(1440, 900);

  const currentUrl = b.origin + "/projects/" + b.projectId + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.navigate(() => b.command("Page.navigate", { url: currentUrl }, b.sessionId));
  await goals.clientReady();

  const opened = (id: string) => goals.waitFor(`document.querySelector('[data-goal-node-workspace]')?.checkVisibility()
    && document.querySelector('[data-goal-event-document][data-goal-view="${id}"]')?.checkVisibility()`);
  const barHasPlatformMenu = () => goals.evaluate<boolean>(
    `Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame="PLATFORM"]'))`,
  );
  const barChildCount = () => goals.evaluate<number>("document.querySelector('[data-goal-bar-end]').children.length");

  // 1. Open active Goal A ("PLATFORM") and confirm its action menu moved into [data-goal-bar-end].
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  assert.equal(await barHasPlatformMenu(), true, "active Goal A mounts its action menu in [data-goal-bar-end]");

  // 2. Re-entrant syncBar() while still viewing Goal A must keep the menu.
  await goals.evaluate(`(() => {
    const view = document.querySelector('[data-goal-view="PLATFORM"]');
    const marker = document.createElement('span');
    marker.dataset.reentrantProbe = 'true';
    view.append(marker);
    marker.remove();
  })()`);
  await goals.click("[data-goal-collapse]");
  await goals.waitFor("document.querySelector('.tree-node[data-select-goal=\"PLATFORM\"]')?.checkVisibility()");
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  assert.equal(await barHasPlatformMenu(), true, "re-entrant syncBar while still viewing Goal A must not clear [data-goal-bar-end]");

  // 3. Hidden-toggle switch: Active Goal A -> Trashed Goal B -> back to Active Goal A.
  await goals.click("[data-goal-bar-end] [data-goal-more] > summary");
  await goals.waitFor("Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more][open]'))");
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    const active = surface.querySelector('[data-goal-view="PLATFORM"]');
    const trashed = document.createElement('article');
    trashed.className = 'goal-document trash-goal-document';
    trashed.dataset.goalView = 'AUTO-CONNECT';
    trashed.innerHTML = '<header class="goal-doc-head"><h1>Trashed Goal B</h1></header>';
    active.hidden = true;
    surface.append(trashed);
  })()`);
  await goals.waitFor("document.querySelector('[data-document-pane] [data-goal-view]:not([hidden])')?.dataset.goalView === 'AUTO-CONNECT' && document.querySelector('[data-goal-bar-end]').children.length === 0");
  assert.equal(await barChildCount(), 0, "switching from active Goal A to trashed Goal B empties [data-goal-bar-end]");
  assert.equal(
    await goals.evaluate<boolean>("Boolean(document.querySelector('[data-document-pane] [data-goal-view=\"PLATFORM\"] .goal-doc-more > [data-goal-more]'))"),
    true,
    "Goal A's menu is returned to its .goal-doc-more slot while hidden",
  );
  assert.equal(
    await goals.evaluate<boolean>("Boolean(document.querySelector('[data-document-pane] [data-goal-view=\"PLATFORM\"] .goal-doc-more > [data-goal-more][open]'))"),
    false,
    "returning Goal A's menu to its slot closes any open dropdown",
  );

  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    surface.querySelector('.trash-goal-document[data-goal-view="AUTO-CONNECT"]').hidden = true;
    surface.querySelector('[data-goal-view="PLATFORM"]').hidden = false;
  })()`);
  await goals.waitFor(`Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame="PLATFORM"]'))`);
  assert.equal(await barHasPlatformMenu(), true, "returning from trashed Goal B to preserved active Goal A restores Goal A's menu");

  // 4. DOM-replacement switch: Active Goal A replaced by Trashed Goal B.
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    const trashed = document.createElement('article');
    trashed.className = 'goal-document trash-goal-document';
    trashed.dataset.goalView = 'AUTO-CONNECT';
    trashed.innerHTML = '<header class="goal-doc-head"><h1>Trashed Goal B</h1></header>';
    surface.replaceChildren(trashed);
  })()`);
  await goals.waitFor("document.querySelector('[data-document-pane] [data-goal-view]:not([hidden])')?.dataset.goalView === 'AUTO-CONNECT' && document.querySelector('[data-goal-bar-end]').children.length === 0");
  assert.equal(await barChildCount(), 0, "replacing active Goal A with trashed Goal B empties [data-goal-bar-end]");

  await goals.click("[data-goal-collapse]");
  await goals.waitFor("document.querySelector('.tree-node[data-select-goal=\"PLATFORM\"]')?.checkVisibility()");
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  await goals.waitFor(`Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame="PLATFORM"]'))`);
  assert.equal(await barHasPlatformMenu(), true, "reopening active Goal A after viewing a trashed Goal restores Goal A's menu");

  // 5. Same-ID in-place replacement.
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    const trashedSameId = document.createElement('article');
    trashedSameId.className = 'goal-document trash-goal-document';
    trashedSameId.dataset.goalView = 'PLATFORM';
    trashedSameId.innerHTML = '<header class="goal-doc-head"><h1>Trashed Goal A</h1></header>';
    surface.replaceChildren(trashedSameId);
  })()`);
  await goals.waitFor("document.querySelector('[data-document-pane] .trash-goal-document[data-goal-view=\"PLATFORM\"]') && document.querySelector('[data-goal-bar-end]').children.length === 0");
  assert.equal(await barChildCount(), 0, "replacing active Goal A with a trashed document of the same goal_id empties [data-goal-bar-end]");

  // 6. Real Trash collection view renders a trashed Goal with an empty [data-goal-bar-end].
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/trash" }, b.sessionId));
  const trashedRow = '[data-goal-stage-list] [data-goal-collection-fold="trash"] .tree-node[data-select-goal="AUTO-CONNECT"]';
  await goals.waitFor(`document.body.dataset.boardView === 'trash' && document.querySelector('${trashedRow}')?.checkVisibility()`);
  await goals.click(trashedRow);
  await goals.waitFor("document.querySelector('.trash-goal-document[data-goal-view=\"AUTO-CONNECT\"]')?.checkVisibility()");
  assert.equal(await barChildCount(), 0, "opening a trashed Goal on the trash page leaves [data-goal-bar-end] empty");
});
