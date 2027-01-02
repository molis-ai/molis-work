import { copyTabBeside, openGlobalSearch } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { pageText } from "./fixtures/page-text.js";
import { observePageRefresh } from "./fixtures/plugin-frame-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { LocalHostHttpClient } from '@molis-ai/molis-work-test-kit/local-host-http';
import { openGoalBrowser, sharedGoalChrome } from './fixtures/goal-browser.js';

const chrome = sharedGoalChrome();
import { seedBoard } from './fixtures/goal-application.js';
import { createLocalFeedApplication, createLocalFeedSourceService } from './fixtures/feed-library.js';
import { feedDatabaseOf } from './fixtures/feed-assembly.js';
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from './fixtures/review-evidence.js';

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type Snapshot = { project: string; hostHasGoalData: boolean; same: boolean; bodySame: boolean; visible: boolean; top: boolean;
  surface: string; collection: string; mobile: string; mode: string; task: string; source: string; selected: string; dirty: boolean;
  menuOpen: boolean; expanded: string | null; railOpen: string; dialogHidden: boolean; choicesHidden: boolean; setupHidden: boolean;
  graphPresent: boolean; graphLoaded: string; syncing: boolean; tabFeed: boolean; membership: number; attention: number[] };
type PublicState = { project?: { project_id: string }; snapshot: { cursor: number; board: { project_id: string } }; goals: { goal: { goal_id: string } }[] };
const limits = { post: 15_000, cursor: 10_000, natural: 30_000, hold: 5_000, commit: 5_000 };
const railAdd = '[data-feed-source-menu] [data-feed-source-rail] [data-feed-add-toggle]';

function http(b: Browser) {
  return new LocalHostHttpClient({ origin: b.origin, controlToken: b.controlToken,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(init?.method === 'POST' ? limits.post : 1000) }) });
}
type Child = Awaited<ReturnType<typeof pluginFrameBrowser>>;
const children = new WeakMap<Browser, Child>();
const child = (b: Browser) => { const value = children.get(b); assert.ok(value); return value; };
async function page(b: Browser, t: TestContext, width = 390, height = 640) {
  const view = await pluginFrameBrowser(t, b, builtinPluginUuid("feed"));
  children.set(b, view);
  await b.setViewport(width, height, false);
  await b.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, b.sessionId);
  b.observePageClient(builtinPluginUuid("feed"), `window.t403Reads={total:0,pending:0,holdNext:false,held:false};
    ${observePageRefresh}
      t403Reads.host=host;const read=host.view.readData;host.view.readData=async(...args)=>{
        const item=t403Reads.holdItem && !args[0]?.object && JSON.parse(args[0]?.input?.filter || "{}").item_id;
        const hold=t403Reads.holdNext || (item && item===t403Reads.holdItem);
        if(hold){t403Reads.holdNext=false;t403Reads.holdItem=null;t403Reads.heldItem=item;}
        t403Reads.total++;t403Reads.pending++;
        const released=hold?new Promise(resolve=>t403Reads.release=resolve):null;
        try{const page=await read(...args);if(hold){t403Reads.held=true;await released;}return page;}
        finally{t403Reads.pending--;if(hold){t403Reads.held=false;t403Reads.release=null;}}
      };`);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${builtinPluginUuid("feed")}` }, b.sessionId));
  await b.waitFor(`document.body.dataset.desktopSurface==='${builtinPluginUuid("feed")}' && document.querySelector('[data-work-surface="${builtinPluginUuid("feed")}"]')?.dataset.uiClientState==='ready'`);
  await view.waitFor("document.querySelector('[data-feed-workbench]')?.dataset.selectedSource==='all' && t403Reads.pending===0");
  await b.evaluate(`(() => {
    const body=document.body; let membership=0,attention=[];
    const onMember=()=>membership++,onAttention=e=>attention.push(e.detail.board_cursor);
    document.addEventListener('molis-work:plugins-changed',onMember);document.addEventListener('molis-work:attention',onAttention);
    window.__feedOwnerTest={snapshot(){const workspace=document.querySelector('[data-workspace]');return {
      project:location.pathname.split('/')[2]||'',hostHasGoalData:!!document.querySelector('#molis-work-data'),bodySame:body===document.body&&body.isConnected,visible:!document.hidden,top:window===top,
      surface:body.dataset.desktopSurface,collection:body.dataset.boardView,mobile:workspace.dataset.mobileView,mode:workspace.dataset.workspaceMode,source:'',selected:history.state?.goalId||'',dirty:!!document.querySelector('[data-live-dirty=true],[data-record-menu][open],[data-event-form][aria-busy=true]'),
      graphPresent:!!document.querySelector('[data-goal-momentum]'),graphLoaded:document.querySelector('[data-goal-momentum]')?.dataset.loaded||'',syncing:!!document.querySelector('[data-document-pane]')?.classList.contains('is-syncing'),tabFeed:!!document.querySelector('[data-tab-id][aria-current][data-plugin="${builtinPluginUuid("feed")}"]'),membership,attention:[...attention]};},stop(){document.removeEventListener('molis-work:plugins-changed',onMember);document.removeEventListener('molis-work:attention',onAttention);delete window.__feedOwnerTest;}};
  })()`);
  await view.evaluate(`(() => {
    const root=document.querySelector('[data-feed-workbench]'),menu=root.querySelector('[data-feed-source-menu]'),summary=menu.querySelector('summary'),add=root.querySelector(${JSON.stringify(railAdd)}),dialog=root.querySelector('[data-feed-sources-dialog]');
    let previousRows=null,readAt=0;
    window.__feedMenuTest={snapshot(){return {same:root===document.querySelector('[data-feed-workbench]')&&menu===root.querySelector('[data-feed-source-menu]')&&add===root.querySelector(${JSON.stringify(railAdd)})&&dialog===root.querySelector('[data-feed-sources-dialog]')&&[root,menu,add,dialog].every(x=>x.isConnected),
      task:root.dataset.selectedSource,menuOpen:menu.open,expanded:menu.querySelector('summary').getAttribute('aria-expanded'),railOpen:root.dataset.railOpen,dialogHidden:dialog.hidden,choicesHidden:dialog.querySelector('[data-feed-source-choices]').hidden,setupHidden:dialog.querySelector('[data-feed-source-setup]').hidden};},
      selectedTask(id){return root.querySelector('[data-feed-task-toggle="'+CSS.escape(id)+'"]').getAttribute('aria-current');},
      refresh(){if(t403Reads.pending)throw Error('A Feed read is already pending');previousRows=root.querySelector('[data-feed-rows]');readAt=t403Reads.total;t403Reads.holdNext=true;window.notifyPageRefresh();},
      refreshState(){return {reads:t403Reads.total-readAt,pending:t403Reads.pending,held:t403Reads.held,replaced:!!previousRows&&!previousRows.isConnected&&previousRows!==root.querySelector('[data-feed-rows]'),documentFocused:document.hasFocus(),control:document.activeElement===summary?'summary':document.activeElement===add?'add':null};},
      stop(){t403Reads.holdNext=false;t403Reads.release?.();delete window.__feedMenuTest;}};
  })()`);
}
const snapshot = async (b: Browser): Promise<Snapshot> => ({ ...await b.evaluate<Snapshot>('window.__feedOwnerTest.snapshot()'), ...await child(b).evaluate<Snapshot>('window.__feedMenuTest.snapshot()') });
const native = (b: Browser, selector: string) => child(b).click(selector === 'summary' ? '[data-feed-source-menu] > summary' : selector);
const stopPage = async (b: Browser) => { await child(b).evaluate('window.__feedMenuTest?.stop()'); await b.evaluate('window.__feedOwnerTest?.stop()'); };
async function shot(b: Browser, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const dir = reviewEvidenceUrl('feed-source-menu-refresh/'); await mkdir(dir, { recursive: true });
  const image = await b.command<{ data: string }>('Page.captureScreenshot', { format: 'png' }, b.sessionId, 1500);
  await writeFile(new URL(name + '.png', dir), Buffer.from(image.data, 'base64'));
}

/** Observe all stage reads, including the first one. Only the visible Feed may refresh here. */
function refreshGate(b: Browser) {
  const errors: unknown[] = [], requests = new Set<string>();
  let active = false, refreshes = 0, initializedAt = 0;
  const command = (method: string) => b.command(method, {}, b.sessionId, 1000);
  const fail = (message: string) => { errors.push(new Error(message)); };
  const route = (url: string) => {
    const value = new URL(url); if (value.origin !== b.origin) return null;
    const prefix = `/projects/${b.projectId}`;
    if (value.pathname === prefix + '/api/stage/' + builtinPluginUuid('goals')) return 'goals';
    if (value.pathname === prefix + '/api/attention' || value.pathname === prefix + '/api/board/cursor') return 'event';
    if (value.pathname === prefix + '/' || value.pathname.startsWith(prefix + '/goals/')) return 'fallback';
    return null;
  };
  const stops = [
    b.on('Network.requestWillBeSent', (event, session) => {
      if (session !== b.sessionId) return; const request = event.request as { url: string; method: string }; const kind = route(request.url); if (!kind) return;
      requests.add(String(event.requestId));
      if (kind === 'goals') refreshes++;
      if (active && kind === 'fallback') fail('Refresh fallback/navigation polluted the case');
    }),
    b.on('Network.loadingFailed', (event, session) => { if (active && session === b.sessionId && requests.has(String(event.requestId))) fail('A required network read failed'); }),
    b.on('Runtime.consoleAPICalled', (event, session) => { if (active && session === b.sessionId && ['warning', 'warn', 'error'].includes(String(event.type))) fail('Browser warning/error during refresh'); }),
    b.on('Runtime.exceptionThrown', (_event, session) => { if (active && session === b.sessionId) fail('Browser exception during refresh'); }),
    b.on('Page.frameNavigated', (event, session) => { if (active && session === b.sessionId && !(event.frame as { parentId?: string }).parentId) fail('Navigation during refresh'); }),
    b.on('Runtime.executionContextsCleared', (_event, session) => { if (active && session === b.sessionId) fail('Page context destroyed'); }),
    b.on('Target.detachedFromTarget', event => { if (active && event.sessionId === b.sessionId) fail('Page session detached'); }),
  ];
  return {
    check() { if (initializedAt) assert.ok(performance.now() - initializedAt < 90_000, 'Initialized experiment exceeded its overall budget'); if (errors.length) throw new AggregateError(errors, 'Refresh observations failed: ' + errors.map(String).join(', ')); },
    async start() { await command('Network.enable'); await command('Runtime.enable'); },
    control() { initializedAt = performance.now(); active = true; assert.equal(refreshes, 0, 'No refresh may predate the control'); },
    count() { return refreshes; },
    async close() {
      active = false;
      for (const stop of stops) { try { stop(); } catch (error) { errors.push(error); } }
      try { await stopPage(b); } catch (error) { errors.push(error); }
      this.check();
    },
  };
}

async function cursorAfter(client: LocalHostHttpClient, prefix: string, before: number) {
  const deadline = performance.now() + limits.cursor;
  for (;;) {
    const state = await client.get<{ observed_event_cursor: number }>(prefix + '/api/board/cursor');
    if (state.observed_event_cursor > before) return state.observed_event_cursor;
    assert.ok(performance.now() < deadline, 'Public cursor did not catch up'); await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function browser(t: TestContext) { const b = await openGoalBrowser(t, 'seeded', seedBoard, null, undefined, undefined, { chrome, requireChrome: true }); assert.ok(b, 'A dedicated Chrome is required'); return b; }

test('RAC-2840: an unrelated Goal write advances cursor with zero host refresh bleed, preserves the current source menu, and appears when Goals opens', { timeout: 120_000 }, async t => {
  const b = await browser(t), client = http(b), prefix = `/projects/${b.projectId}`;
  await page(b, t);
  const c0 = (await client.get<{ observed_event_cursor: number }>(prefix + '/api/board/cursor')).observed_event_cursor;
  const gate = refreshGate(b), failures: unknown[] = [];
  let createdGoalId = '', targetCursor = c0;
  try {
    await gate.start(); gate.control(); const initial = await snapshot(b);
    assert.equal(initial.project, b.projectId); assert.equal(initial.hostHasGoalData, false, 'Goals data stays inside its opaque srcdoc iframe');
    assert.equal(initial.collection, 'current'); assert.equal(initial.selected, ''); assert.equal(initial.graphPresent, false);
    assert.ok(initial.same && initial.bodySame && initial.visible && initial.top && !initial.dirty); assert.equal(initial.task, 'all'); assert.equal(initial.menuOpen, false, 'Restore must not open a closed menu');
    await native(b, 'summary'); await child(b).waitFor('window.__feedMenuTest.snapshot().menuOpen'); await native(b, railAdd);
    await child(b).waitFor('!window.__feedMenuTest.snapshot().dialogHidden && !window.__feedMenuTest.snapshot().choicesHidden');
    await native(b, '[data-feed-sources-close]'); await child(b).waitFor('window.__feedMenuTest.snapshot().dialogHidden');
    assert.equal(gate.count(), 0); gate.check();
    await native(b, 'summary'); await child(b).waitFor('window.__feedMenuTest.snapshot().menuOpen'); const open = await snapshot(b); assert.ok(open.same && open.bodySame); gate.check();
    createdGoalId = randomUUID();
    await client.post(prefix + `/api/plugins/${builtinPluginUuid("goals")}/goals`, { goal_id: createdGoalId, title: 'An unrelated Goal', outcome: 'Refresh the collection', why: 'Keep the current menu', business_logic: 'Public write', priority: 10, acceptance_criteria: ['Visible in the next public snapshot'] });
    targetCursor = await cursorAfter(client, prefix, c0); assert.ok(targetCursor > c0);
    await b.evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await b.waitFor(`window.__feedOwnerTest.snapshot().attention.some(cursor => Number(cursor) >= ${targetCursor})`, limits.natural);
    const after = await snapshot(b); gate.check();
    assert.equal(after.project, b.projectId); assert.equal(after.hostHasGoalData, false);
    assert.ok(after.same && after.bodySame && after.visible && after.top && after.tabFeed && !after.dirty);
    assert.equal(after.surface, builtinPluginUuid("feed")); assert.equal(after.mobile, 'document'); assert.equal(after.graphPresent, false); assert.notEqual(after.graphLoaded, 'true');
    assert.equal(after.task, 'all'); assert.equal(after.source, open.source);
    assert.equal(after.membership, open.membership, 'writing the Goal preserves the membership state observed immediately before the write');
    assert.equal(gate.count(), 0, 'A hidden Goals frame cannot trigger a page read');
    assert.equal(after.dialogHidden, true);
    assert.equal(after.menuOpen, true, 'RAC-2840: unrelated Goal write must preserve the current source menu');
    assert.equal(after.expanded, 'true'); assert.equal(after.railOpen, 'true');
    await native(b, railAdd); await child(b).waitFor('!window.__feedMenuTest.snapshot().dialogHidden && !window.__feedMenuTest.snapshot().choicesHidden');
    await native(b, '[data-feed-choose-kind="source:custom-rss"]'); await child(b).waitFor('!window.__feedMenuTest.snapshot().setupHidden && window.__feedMenuTest.snapshot().choicesHidden');
    await native(b, '[data-feed-sources-close]'); await child(b).waitFor('window.__feedMenuTest.snapshot().dialogHidden');
    assert.equal((await snapshot(b)).menuOpen, false); assert.equal(gate.count(), 0); gate.check();
  } catch (error) { failures.push(error); try { await shot(b, 'refresh-failed'); } catch (captureError) { failures.push(captureError); } }
  finally { try { await gate.close(); } catch (error) { failures.push(error); } }
  if (!failures.length) {
    // Opening Goals afterward mounts its srcdoc iframe and shows the new Goal in #molis-work-data.
    await b.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
    await b.goals.clientReady();
    await b.goals.waitFor(`(()=>{const el=document.querySelector('#molis-work-data');if(!el)return false;const state=JSON.parse(el.textContent||'null');return state&&state.snapshot?.cursor>=${targetCursor}&&state.goals.some(x=>x.goal.goal_id===${JSON.stringify(createdGoalId)});})()`, limits.natural);
    const goalState = await b.goals.evaluate<PublicState>("JSON.parse(document.querySelector('#molis-work-data').textContent)");
    assert.equal(goalState.project?.project_id || goalState.snapshot.board.project_id, b.projectId);
    assert.ok(goalState.snapshot.cursor >= targetCursor);
    assert.ok(goalState.goals.some(row => row.goal.goal_id === createdGoalId));
  }
  if (failures.length) throw new AggregateError(failures, 'RAC-2840 source-menu refresh failed');
});

test('RAC-2841: explicitly reselecting all, selecting a source and reselecting that source close the menu', { timeout: 60_000 }, async t => {
  const b = await browser(t), failures: unknown[] = [];
  try {
    const result = await http(b).post<{ source: { source_id: string } }>(`/projects/${b.projectId}/api/plugins/${builtinPluginUuid("feed")}/sources`, { kind: 'configured', integration_id: 'custom-rss', values: { feed_url: 'https://example.com/feed.xml' }, name: 'Menu source' });
    await page(b, t);
    for (const id of ['all', result.source.source_id, result.source.source_id]) {
      await native(b, 'summary'); await child(b).waitFor('window.__feedMenuTest.snapshot().menuOpen');
      await native(b, `[data-feed-source-menu] [data-feed-task-toggle=${JSON.stringify(id)}]`);
      await child(b).waitFor(`(()=>{const s=window.__feedMenuTest.snapshot();return !s.menuOpen&&s.expanded==='false'&&s.railOpen==='false'&&s.task===${JSON.stringify(id)};})()`); const state = await snapshot(b);
      assert.equal(state.task, id); assert.equal(state.expanded, 'false'); assert.equal(state.railOpen, 'false'); assert.equal(state.dialogHidden, true);
      assert.equal(await child(b).evaluate(`window.__feedMenuTest.selectedTask(${JSON.stringify(id)})`), 'page');
    }
  } catch (error) { failures.push(error); try { await shot(b, 'selection-failed'); } catch (captureError) { failures.push(captureError); } }
  finally { try { await stopPage(b); } catch (error) { failures.push(error); } }
  if (failures.length) throw new AggregateError(failures, 'RAC-2841 explicit source selection failed');
});

for (const plugin of ['feed', 'inbox'] as const) {
  test(`${plugin} keeps its list after a failed refresh, reports the error and can refresh again`, async t => {
    const b = await browser(t), id = builtinPluginUuid(plugin);
    const frame = await pluginFrameBrowser(t, b, id);
    const selector = plugin === 'feed' ? '[data-feed-list]' : '[data-inbox-list]';
    b.observePageClient(id, `${observePageRefresh}
      const read = host.view.readData;
      window.failRead = false;
      window.successfulReads = 0;
      host.view.readData = async query => {
        if (window.failRead) throw new Error('Unable to refresh');
        const page = await read(query);
        window.successfulReads++;
        return page;
      };`);
    await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${id}` }, b.sessionId));
    await frame.waitFor(`document.querySelector('${selector}') && window.notifyPageRefresh`);
    await b.evaluate('window.ownerBeforeRefresh = document.body');
    await frame.evaluate(`(async () => {
      window.retainedList = document.querySelector('${selector}');
      window.failRead = true;
      await window.notifyPageRefresh();
    })()`);
    // A background failure stays with the list so it cannot displace the workbench's Undo.
    const notice = plugin === 'feed' ? '[data-feed-refresh-error]' : '[data-inbox-refresh-error]';
    const kept = plugin === 'inbox' ? pageText("zh", "inbox")("inbox.client.list-refresh-failed-input-kept")
      : await frame.evaluate("!!document.querySelector('[data-feed-entry-id]')")
        ? pageText("zh", "feed")("feed.factory.previous-list")
        : pageText("zh", "feed")("feed.factory.list-refresh-failed-input-kept");
    await frame.waitFor(`(() => {
      const node = document.querySelector("${notice}");
      return node?.checkVisibility() && node.textContent.includes(${JSON.stringify(kept)});
    })()`);
    assert.equal(await frame.evaluate(`document.querySelector('${selector}') === window.retainedList && window.retainedList.isConnected`), true);
    assert.equal(await frame.evaluate(`(async () => {
      window.failRead = false;
      const before = window.successfulReads;
      await window.notifyPageRefresh();
      return window.successfulReads > before && !!document.querySelector('${selector}');
    })()`), true);
    assert.equal(await frame.evaluate(`document.querySelector('${notice}').hidden`), true);
    if (plugin === 'feed') {
      await frame.evaluate(`(() => {
        window.failRead = true;
        const search = document.querySelector('[data-feed-search]');
        search.value = "物流 3";
        search.dispatchEvent(new InputEvent("input", { bubbles: true }));
      })()`);
      await frame.waitFor(`document.querySelector('[data-feed-retry-list]')?.checkVisibility()
        && !document.querySelector('[data-feed-empty]').checkVisibility()
        && !document.querySelector('[data-feed-result-count]').checkVisibility()`);
      const before = await frame.evaluate<number>("window.failRead = false; window.successfulReads");
      await frame.click('[data-feed-retry-list]');
      await frame.waitFor(`window.successfulReads > ${before} && document.querySelector('[data-feed-refresh-error]').hidden
        && document.querySelector('[data-feed-search]').value === '物流 3'
        && document.querySelector('[data-feed-result-count]').checkVisibility()
        && document.querySelector('[data-feed-no-results]').checkVisibility()`);
    }
    assert.equal(await b.evaluate('document.body === window.ownerBeforeRefresh'), true);
  });
}

test('129-2 Feed keeps the next Tab stop when a source selection finishes after the key press', async t => {
  const b = await browser(t);
  const { source } = await http(b).post<{ source: { source_id: string } }>(`/projects/${b.projectId}/api/plugins/${builtinPluginUuid("feed")}/sources`,
    { kind: 'configured', integration_id: 'custom-rss', values: { feed_url: 'https://example.com/feed.xml' }, name: 'Review source' });
  await page(b, t);
  const frame = child(b);
  try {
    await b.setViewport(1024, 780);
    await native(b, 'summary');
    await frame.waitFor('window.__feedMenuTest.snapshot().menuOpen && !t403Reads.pending');
    await frame.evaluate('t403Reads.holdNext=true');
    await native(b, `[data-feed-source-menu] [data-feed-task-toggle=${JSON.stringify(source.source_id)}]`);
    await frame.waitFor('t403Reads.held && !window.__feedMenuTest.snapshot().menuOpen', limits.hold);
    for (const type of ['rawKeyDown', 'keyUp']) await b.command('Input.dispatchKeyEvent', {
      type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
    }, b.sessionId);
    const control = await frame.evaluate<string>(`(() => {
      window.beforeTabRefresh = document.activeElement; window.rowsBeforeRefresh = document.querySelector('[data-feed-rows]');
      return document.activeElement.matches('[data-feed-current-sync]') ? 'sync' : document.activeElement.dataset.feedView;
    })()`);
    assert.ok(control);
    await frame.evaluate('t403Reads.release()');
    await frame.waitFor('!t403Reads.pending && !window.rowsBeforeRefresh.isConnected', limits.commit);
    assert.equal(await frame.evaluate(`document.hasFocus() && document.activeElement === window.beforeTabRefresh && document.activeElement.getClientRects().length > 0 &&
      (document.activeElement.matches('[data-feed-current-sync]') ? 'sync' : document.activeElement.dataset.feedView)`), control);
    assert.equal((await snapshot(b)).task, source.source_id);
  } finally { await stopPage(b); }
});

test('91B-0b Feed restores each tab’s filters through frame reuse, split and reload', async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const feed = createLocalFeedApplication(b.store.db, undefined, b.projectId!);
  const { source } = await createLocalFeedSourceService(b.store.db, b.projectId!).register({ kind: 'web_query', query: 'fruit' });
  const [orange, lemon] = ['oranges', 'lemons'].map(title => feed.ingestItem({
    source, externalId: title, title, summary: title, body: title, occurredAt: new Date().toISOString(), attention: false,
  }).item.item_id);
  await page(b, t);
  await b.setViewport(1680, 960, false);
  const pane = (index: number) => pluginFrameBrowser(t, b, plugin, undefined,
    `[data-tab-pane]:nth-of-type(${index}) [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  const left = await pane(1), right = await pane(2);
  // 91B-2: search reads the list once typing pauses, so the helper waits for that read rather than for the keystroke.
  const search = async (view: Child, text: string) => {
    const reads = await view.evaluate<number>('t403Reads.total');
    await view.click('[data-feed-search]');
    await view.evaluate("document.querySelector('[data-feed-search]').select()");
    await b.command('Input.insertText', { text }, b.sessionId);
    await view.waitFor(`t403Reads.total > ${reads} && t403Reads.pending === 0`);
  };
  const expectList = async (view: Child, text: string, item: string, quick: string) => {
    await view.waitFor(`document.querySelector('[data-feed-search]')?.value === '${text}' && t403Reads.pending === 0
      && document.querySelector('[data-feed-quick="${quick}"]')?.getAttribute('aria-pressed') === 'true'
      && document.querySelector('[data-feed-item-id="${item}"][data-feed-entry-id]')?.checkVisibility()`);
    assert.equal(await view.evaluate("document.querySelectorAll('[data-feed-list] > [data-feed-rows]').length"), 1);
    assert.equal(await view.evaluate("[...document.querySelectorAll('[data-feed-entry-id]')].every(row => row.closest('[data-feed-rows]') && !row.closest('[data-feed-source-menu]'))"), true);
    assert.deepEqual(await view.evaluate(`[...document.querySelectorAll('[data-feed-entry-id]')].filter(row => row.checkVisibility()).map(row => row.dataset.feedItemId)`), [item]);
  };
  // A short pane must keep the chosen sort option visible across the list redraw.
  await b.setViewport(1680, 420, false);
  await left.click('[data-feed-filter-trigger]');
  const byTitle = '[data-feed-filter-option=sort][data-feed-filter-value=title]';
  await left.evaluate(`document.querySelector('${byTitle}').scrollIntoView({ block: 'nearest' })`);
  const readsBeforeSort = await left.evaluate<number>("t403Reads.total");
  await left.click(byTitle);
  await left.waitFor(`t403Reads.total > ${readsBeforeSort} && document.querySelector('${byTitle}')?.ariaChecked === 'true' && t403Reads.pending === 0`);
  assert.equal(await left.evaluate(`(() => {
    const option = document.querySelector('${byTitle}'), r = option.getBoundingClientRect();
    return option === document.activeElement && option.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })()`), true);
  await b.setViewport(1680, 960, false);
  // Within this group the arrows move focus; only pressing the option changes the query.
  const previousSort = '[data-feed-filter-option=sort][data-feed-filter-value=source]';
  for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", {
    type, key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37,
  }, b.sessionId);
  await left.waitFor(`document.activeElement === document.querySelector('${previousSort}')`);
  assert.ok(await left.evaluate(`document.querySelector('${byTitle}').ariaChecked === 'true'`));
  const readsBeforeEnter = await left.evaluate<number>("t403Reads.total");
  for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", {
    type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}),
  }, b.sessionId);
  await left.waitFor(`t403Reads.total > ${readsBeforeEnter} && t403Reads.pending === 0 &&
    document.activeElement === document.querySelector('${previousSort}') && document.activeElement.ariaChecked === 'true'`);
  // Reset disables itself. After the asynchronous redraw the open panel must still handle Escape.
  await left.click('[data-feed-filter-value=github]');
  await left.waitFor("document.querySelector('[data-feed-filter-value=github]')?.ariaChecked === 'true' && t403Reads.pending === 0");
  const readsBeforeReset = await left.evaluate<number>("t403Reads.total");
  await left.click('[data-feed-filter-reset]');
  await left.waitFor(`t403Reads.total > ${readsBeforeReset} && t403Reads.pending === 0 && document.querySelector('[data-feed-filter-reset]').disabled`);
  for (const type of ['rawKeyDown', 'keyUp']) await b.command('Input.dispatchKeyEvent', {
    type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
  }, b.sessionId);
  await left.waitFor("document.querySelector('[data-feed-filter-panel]').hidden && document.activeElement.matches('[data-feed-filter-trigger]')");
  assert.equal(await left.evaluate("document.activeElement.getAttribute('aria-expanded')"), 'false');
  await search(left, 'oranges');
  await expectList(left, 'oranges', orange!, 'all');
  const original = await left.evaluate<string>('t403Reads.host.placeKey');
  await left.evaluate(`t403Reads.host.openItem("${plugin}", "${lemon}", "lemons")`);
  await left.waitFor(`t403Reads.host.placeKey !== '${original}' && document.querySelector('[data-feed-detail="${lemon}"]')?.checkVisibility()`);
  assert.equal(await left.evaluate("document.querySelector('[data-feed-search]').value"), '');
  await b.click(`[data-titlebar-tabs] [data-tab-id="${original}"] .tab-item-trigger`);
  await expectList(left, 'oranges', orange!, 'all');

  await copyTabBeside(b);
  await right.clientReady();
  await right.click('[data-feed-quick=unread]');
  await right.waitFor("t403Reads.pending === 0 && document.querySelector('[data-feed-quick=unread]').getAttribute('aria-pressed') === 'true'");
  await right.waitFor("document.activeElement?.dataset.feedQuick === 'unread'");
  await search(right, 'oranges');
  await expectList(right, 'oranges', orange!, 'unread');
  await search(left, 'lemons');
  await expectList(left, 'lemons', lemon!, 'all');
  await expectList(right, 'oranges', orange!, 'unread');
  await b.reloadPage();
  await expectList(left, 'lemons', lemon!, 'all');
  await expectList(right, 'oranges', orange!, 'unread');
});

test('91B-0b a Goal opened from Feed keeps its work view, an empty copy keeps its board and a late read cannot change the new choice', async t => {
  const b = await openGoalBrowser(t, 'user', undefined, null, undefined, undefined, { chrome, requireChrome: true, projectPlugins: ['feed', 'goals'] });
  assert.ok(b, 'A dedicated Chrome is required');
  const plugin = builtinPluginUuid('goals'), prefix = `/projects/${b.projectId}`;
  // Observe the first load: the browser can reuse Goals' immutable client module on reload.
  b.observePageClient(plugin, 'window.pageHost = host;');
  await page(b, t);
  await b.setViewport(1680, 960);
  const left = b.goals, right = await pluginFrameBrowser(t, b, plugin, undefined,
    `[data-tab-pane]:nth-of-type(2) [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  const work = (id: string) => `document.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === '${id}'
    && document.querySelector('[data-document-pane] [data-goal-view="${id}"]')?.checkVisibility()`;
  const board = (view: string) => `document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === '${view}'
    && document.querySelector('[data-goal-node-workspace]')?.hidden && document.querySelector('[data-goal-frame-surface]')?.hidden`;
  await child(b).evaluate(`t403Reads.host.openItem('${plugin}', 'CORE', 'Core', 'work')`);
  await left.waitFor(work('CORE'));
  await b.reloadPage();
  await left.waitFor(work('CORE'));
  await b.showGoalStageList();
  await left.click('[data-goal-stage-list] [data-select-goal=CORE]');
  await left.waitFor(work('CORE'));
  // Open the plugin itself beside CORE so the new view starts without a selected goal.
  await b.click('[data-titlebar-tabs] .tab-add-button');
  await b.click(`[data-plus-open="${plugin}"] + .tab-menu-beside`);
  await right.waitFor(board('list'));
  await right.click('[data-board-view-tab=kanban]');
  await right.waitFor(board('kanban'));
  await b.reloadPage();
  await left.waitFor(work('CORE'));
  await right.waitFor(board('kanban'));

  // Hold a real document reply while a new frame is selected without a replacement document read.
  const prior = await right.evaluate<string>("document.querySelector('[data-document-pane] [data-goal-view]')?.dataset.goalView");
  const delayed = prior === 'V1' ? 'WEB' : 'V1';
  await right.evaluate(`(() => {
    const read = pageHost.view.readData;
    pageHost.view.readData = async query => {
      const reply = await read(query);
      if (query.input?.route_kind === 'document' && query.input.goal_id === '${delayed}') await new Promise(resolve => { window.finishSearch = resolve; });
      return reply;
    };
  })()`);
  await b.evaluate(`document.dispatchEvent(new CustomEvent('molis-work:open-record', { cancelable: true,
    detail: { surface: '${plugin}', request: { reason: 'search', kind: 'goal', id: '${delayed}', text: 'absent phrase' },
      reply: shown => window.searchShown = shown } }))`);
  await right.waitFor("window.finishSearch");
  await b.evaluate(`document.querySelector('[data-tab-pane]:nth-of-type(2) [data-work-surface="${plugin}"]:not([hidden])')
    .dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: 'CORE', view: 'frame', intent: 'open' } }))`);
  const frame = "document.querySelector('[data-goal-frame-surface][data-frame-goal=CORE]')?.checkVisibility()";
  await right.waitFor(frame);
  await right.evaluate('finishSearch()');
  await b.waitFor('window.searchShown !== undefined');
  assert.equal(await b.evaluate('searchShown'), false);
  assert.equal(await right.evaluate(frame), true);
  assert.equal(await right.evaluate("document.querySelector('[data-document-pane] [data-goal-view]')?.dataset.goalView"), prior);
  assert.equal(await left.evaluate(work('CORE')), true);

  await http(b).post(`${prefix}/api/plugins/${plugin}/goals/CORE/archive`, { archived: true, reason: 'Check the collection link' });
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}${prefix}/archive/goals/CORE` }, b.sessionId));
  // The address opens in the focused pane. The restored split can have two Goals frames.
  const archive = await pluginFrameBrowser(t, b, plugin, undefined,
    `[data-tab-pane].is-focused [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  await archive.waitFor(`document.body.dataset.boardView === 'archive' && document.querySelector('[data-goal-view=CORE]')?.checkVisibility()`);
});

test('91B-0b a spark opened beside Feed shows the requested body on first mount and reload', async t => {
  const b = await openGoalBrowser(t, 'user', undefined, null, undefined, undefined, { chrome, requireChrome: true, projectPlugins: ['feed', 'lingguang'] });
  assert.ok(b, 'A dedicated Chrome is required');
  const plugin = builtinPluginUuid('lingguang'), path = `/projects/${b.projectId}/api/plugins/${plugin}/sparks`;
  const { spark } = await http(b).post<{ spark: { id: string } }>(path, { title: 'Morning', body: 'Light on the sill' });
  await http(b).post(path, { title: 'Evening', body: 'The other note' });
  await page(b, t);
  await b.setViewport(1680, 960);
  const right = await pluginFrameBrowser(t, b, plugin, undefined,
    `[data-tab-pane]:nth-of-type(2) [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  const editor = `document.querySelector('[data-lingguang-body]')?.checkVisibility()
    && document.querySelector('[data-lingguang-body]').value === 'Light on the sill'`;
  await child(b).evaluate(`t403Reads.host.openBeside('${plugin}', '${spark.id}', 'Morning')`);
  await right.waitFor(editor);
  await b.reloadPage();
  await right.waitFor(editor);
  // The two frames mount independently after a reload. Check both once Feed is ready too.
  await child(b).clientReady();
  assert.equal(await child(b).evaluate("document.querySelector('[data-feed-search]')?.checkVisibility()"), true);
  assert.equal(await right.evaluate(editor), true);
});

test('T405-17B5-UI-01: a real Feed refresh preserves retained menu focus and never takes focus back from the owner', { timeout: 120_000 }, async t => {
  const b = await browser(t), failures: unknown[] = [];
  type RefreshState = { reads: number; pending: number; held: boolean; replaced: boolean; documentFocused: boolean; control: string | null };
  const state = () => child(b).evaluate<RefreshState>('window.__feedMenuTest.refreshState()');
  const press = async (key: string, code: number) => {
    for (const type of ['rawKeyDown', 'keyUp'] as const) await b.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }, b.sessionId);
  };
  const refresh = async (whilePending?: () => Promise<void>) => {
    // Feed redraws only when its read brings a change: a source is added in the store first (the page has received no change notice yet).
    await createLocalFeedSourceService(b.store.db, b.projectId!).register({ kind: 'web_query', query: 'refresh ' + randomUUID() });
    await child(b).evaluate('window.__feedMenuTest.refresh()');
    await child(b).waitFor('window.__feedMenuTest.refreshState().held', limits.hold);
    const held = await state(); assert.equal(held.reads, 1); assert.equal(held.pending, 1); assert.equal(held.replaced, false);
    if (whilePending) await whilePending();
    await child(b).evaluate('t403Reads.release()');
    await child(b).waitFor('(()=>{const s=window.__feedMenuTest.refreshState();return s.replaced&&s.pending===0;})()', limits.commit);
    const after = await state(); assert.equal(after.reads, 1); assert.equal(after.held, false); assert.ok((await snapshot(b)).same);
    return after;
  };
  try {
    await page(b, t);
    // Native summary activation and Tab establish focus; no test focus is applied after replacement.
    for (const control of ['summary', 'add']) {
      await native(b, 'summary'); await child(b).waitFor('window.__feedMenuTest.snapshot().menuOpen');
      if (control === 'add') await press('Tab', 9);
      const before = await state(); assert.equal(before.documentFocused, true); assert.equal(before.control, control);
      const after = await refresh(control === 'summary' ? async () => {
        // VUX-29: Escape can return focus before the pending refresh commits its replacement.
        await press('Escape', 27); await child(b).waitFor('!window.__feedMenuTest.snapshot().menuOpen');
        assert.equal((await state()).control, 'summary');
      } : undefined);
      assert.equal(after.documentFocused, true); assert.equal(after.control, control, 'The same retained control must keep focus across detach and replacement');
      assert.equal((await snapshot(b)).menuOpen, control === 'add'); assert.equal((await snapshot(b)).dialogHidden, true);
      // The retained inner control must still reach the shared Escape handler after refresh, too.
      if (control === 'add') { await press('Escape', 27); await child(b).waitFor('!window.__feedMenuTest.snapshot().menuOpen'); }
      const closed = await state(); assert.equal(closed.documentFocused, true); assert.equal(closed.control, 'summary');
    }
    await native(b, 'summary'); await child(b).waitFor('window.__feedMenuTest.snapshot().menuOpen');
    assert.equal((await state()).control, 'summary');
    await refresh(async () => {
      await b.click('[data-bar-menu=projects]');
      assert.equal(await b.evaluate("document.hasFocus() && document.querySelector('[data-project-panel]').contains(document.activeElement)"), true);
      await b.evaluate("window.projectFocus = document.activeElement");
      assert.equal((await state()).documentFocused, false, 'The user moved focus out of the pending Feed document');
    });
    assert.equal(await b.evaluate("document.hasFocus()&&document.activeElement===window.projectFocus"), true, 'The resolved read must not steal focus from the owner');
    assert.equal((await state()).documentFocused, false); assert.equal((await snapshot(b)).menuOpen, true);
  } catch (error) { failures.push(error); try { await shot(b, 'focus-refresh-failed'); } catch (captureError) { failures.push(captureError); } }
  finally { try { await stopPage(b); } catch (error) { failures.push(error); } }
  if (failures.length) throw new AggregateError(failures, 'T405-17B5-UI-01 Feed refresh focus failed');
});

test('a Feed refresh that lands during a press on Help or while Help is open leaves its button in place', { timeout: 120_000 }, async t => {
  const b = await browser(t), help = '[data-feed-source-header] [data-mw-help-trigger]', dialog = "document.querySelector('[role=dialog].mw-help-card')";
  const read = async () => {
    await createLocalFeedSourceService(b.store.db, b.projectId!).register({ kind: 'web_query', query: 'refresh ' + randomUUID() });
    await child(b).evaluate('window.__feedMenuTest.refresh()');
    await child(b).waitFor('window.__feedMenuTest.refreshState().held', limits.hold);
    await child(b).evaluate('t403Reads.release()');
    await child(b).waitFor('window.__feedMenuTest.refreshState().pending===0', limits.commit);
  };
  const drawn = () => child(b).waitFor('window.__feedMenuTest.refreshState().replaced', limits.commit);
  try {
    await page(b, t, 1440, 900);
    const at = { ...await child(b).point(help), button: 'left', clickCount: 1 };
    await b.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...at }, b.sessionId);
    try {
      await read();
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(await child(b).evaluate('window.__feedMenuTest.refreshState().replaced'), false, 'nothing is drawn again under the press');
    }
    finally { await b.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at }, b.sessionId); }
    await child(b).waitFor(`${dialog}?.checkVisibility()`);
    await drawn();
    await read();
    await drawn();
    for (const type of ['rawKeyDown', 'keyUp']) await b.command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, b.sessionId);
    await child(b).waitFor(`!${dialog} && document.activeElement?.matches(${JSON.stringify(help)})`);
    assert.equal((await snapshot(b)).same, true);
  } finally { await stopPage(b); }
});

// #2475 M2 C-08: on the source's own page, deleting it together with its local history asks first, and the person's cancel sends no
// DELETE; keeping the history deletes at once, with no question, and says what was kept.
test('#2475 M2 C-08 a source page asks before deleting local history, a cancel deletes nothing, and keeping history deletes at once', { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, 'seeded', seedBoard, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(b, 'A dedicated Chrome is required');
  const projectId = b.projectId; assert.ok(projectId);
  const sources = createLocalFeedSourceService(b.store.db, projectId);
  const kept = (await sources.register({ kind: 'web_query', query: 'm2-keep-history', name: 'M2 keep history' })).source;
  const dropped = (await sources.register({ kind: 'web_query', query: 'm2-drop-history', name: 'M2 drop history' })).source;
  const lifecycle = (id: string) => {
    const row = feedDatabaseOf(b.store.db, projectId).prepare('SELECT status, config_json FROM feed_sources WHERE source_id = ?').get(id) as { status: string; config_json: string } | undefined;
    return row && { status: row.status, decision: (JSON.parse(row.config_json) as { _molis_work_lifecycle?: { history_decision?: string } })._molis_work_lifecycle?.history_decision ?? null };
  };
  const feed = builtinPluginUuid("feed");
  const main = await pluginFrameBrowser(t, b, feed);
  const preview = await pluginFrameBrowser(t, b, `${feed}:source-workbench`);
  b.observePageClient(feed, "window.feedHost = host;");
  await b.setViewport(1440, 960, false);
  await b.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, b.sessionId);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("feed")}` }, b.sessionId));
  await b.waitFor(`document.body.dataset.desktopSurface==='${builtinPluginUuid("feed")}' && document.querySelector('[data-work-surface="${builtinPluginUuid("feed")}"]')?.dataset.uiClientState==='ready'`);
  await main.waitFor("window.feedHost && document.querySelector('[data-feed-workbench]')?.checkVisibility()");
  const detail = (id: string) => `[data-source-detail="${id}"]`;
  let current = main;
  const open = async (id: string) => {
    await current.evaluate(`feedHost.openView({ surface: "source-workbench", id: ${JSON.stringify(id)} })`);
    await preview.waitFor(`document.querySelector('${detail(id)}')?.checkVisibility()`);
    current = preview;
    await preview.waitFor(`document.querySelector('${detail(id)} [data-source-delete=delete_local_history]')?.getClientRects().length>0`);
  };
  const dialog = "document.querySelector('dialog[data-page-dialog=confirm]')";

  await open(dropped.source_id);
  const local = `${detail(dropped.source_id)} [data-source-delete=delete_local_history]`;
  await preview.click(local);
  await preview.waitFor(`${dialog}?.open===true`);
  assert.deepEqual(lifecycle(dropped.source_id), { status: 'active', decision: null }, 'nothing is deleted while the question is open');
  await preview.click('dialog[data-page-dialog=confirm] button.mw-btn--ghost');
  await preview.waitFor(`!${dialog} && document.querySelector('${local}')?.disabled===false`);
  assert.deepEqual(lifecycle(dropped.source_id), { status: 'active', decision: null }, 'a cancelled question sends no DELETE');

  await open(kept.source_id);
  await preview.evaluate("window.m2Dialogs=0;new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)if(n instanceof HTMLDialogElement&&n.dataset.pageDialog)m2Dialogs++}).observe(document.body,{childList:true})");
  await b.evaluate("window.m2ToastBefore=document.querySelector('[data-toast]')?.textContent||''");
  await preview.click(`${detail(kept.source_id)} [data-source-delete=retain_history]`);
  await b.waitFor("(()=>{const toast=document.querySelector('[data-toast]');return !!toast&&!toast.hidden&&toast.getClientRects().length>0&&toast.textContent.trim()!==''&&toast.textContent!==m2ToastBefore})()");
  assert.equal(await preview.evaluate('m2Dialogs'), 0, 'keeping the history asks nothing');
  assert.deepEqual(lifecycle(kept.source_id), { status: 'disconnected', decision: 'retain_history' });

  await open(dropped.source_id);
  await preview.click(local);
  await preview.waitFor(`${dialog}?.open===true`);
  await preview.click('dialog[data-page-dialog=confirm] button[type=submit]');
  await preview.waitFor(`!${dialog}`);
  // The DELETE is in flight once the question closes; wait for Feed's own record rather than for a fixed time.
  for (const deadline = Date.now() + limits.commit; lifecycle(dropped.source_id)?.decision === null && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(lifecycle(dropped.source_id), { status: 'disconnected', decision: 'delete_local_history' }, 'the confirmed question deletes with the local history');
});

async function sourceArticle(b: Browser, name: string, title = name, tags?: string[]) {
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source } = await service.register({ kind: "web_query", query: name, name });
  const { item } = service.feed.ingestItem({ source, externalId: name, title, summary: name, body: name, tags,
    occurredAt: new Date().toISOString(), attention: false });
  return { name, source: source.source_id, item: item.item_id, record: source };
}

test("Feed keeps actions above a long read, and moves one command into More when the pane narrows", { timeout: 90_000 }, async t => {
  const b = await browser(t);
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source } = await service.register({ kind: "web_query", query: "运输安排", name: "展务组" });
  const body = ["取件", "装卸", "签收"].map(part =>
    "## " + part + "\n\n" + Array.from({ length: 20 }, (_, i) => part + "时核对第 " + (i + 1) + " 箱的运单编号。").join("\n\n")).join("\n\n");
  const { item } = service.feed.ingestItem({ source, externalId: "long", title: "运输与交接", summary: "", body, occurredAt: new Date().toISOString(), attention: false });
  await page(b, t, 1440, 880);
  const view = child(b);
  await view.click(`[data-feed-entry-id="${item.item_id}"]`);
  const article = `[data-feed-detail="${item.item_id}"]`, find = (selector: string) => `document.querySelector('${article} ${selector}')`;
  const more = "[data-feed-more] > summary", save = "[data-feed-action=save]", inbox = "[data-feed-action=inbox]";
  await view.waitFor(`t403Reads.pending===0 && document.querySelector('${article}')?.dataset.feedDetailRead==='read' && ${find(inbox)}?.checkVisibility() && ${find(".mw-reading-index__toggle")}?.checkVisibility()`);
  // A command moved out of a menu must also leave that menu's single Tab stop behind.
  await b.setViewport(390, 760, false);
  await view.waitFor(`${find(inbox)}.closest('[data-feed-more]')`);
  await view.click(`${article} ${more}`);
  await view.waitFor(`${find("[data-feed-action=archive]")}?.checkVisibility()`);
  for (const [key, windowsVirtualKeyCode] of [["End", 35], ["Escape", 27]] as const) {
    for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode }, b.sessionId);
    if (key === "End") await view.waitFor(`document.activeElement === ${find("[data-feed-action=archive]")}`);
  }
  await b.setViewport(1440, 880, false);
  await view.waitFor(`${find(inbox)}?.checkVisibility() && !${find(inbox)}.closest('[data-feed-more]')`);
  await view.evaluate(`${find(".mw-reading-index__toggle")}.focus({preventScroll:true})`);
  for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, b.sessionId);
  await view.waitFor(`document.activeElement === ${find(inbox)}`);
  await view.click(`${article} .mw-reading-index__toggle`);
  await view.click(`${article} .mw-reading-index__list button:nth-child(3)`);
  await view.waitFor(`document.activeElement.textContent === '装卸' && document.activeElement.closest('[data-feed-item-slot]').scrollTop > 0`);
  assert.ok(await view.evaluate(`document.activeElement.getBoundingClientRect().top >= ${find(".feed-reader-bar")}.getBoundingClientRect().bottom`), "the bar doesn't cover the selected section");
  for (const width of [600, 500, 390]) {
    await b.setViewport(width, 760, false);
    await view.waitFor(`innerWidth <= ${width} && ${find(save)}?.checkVisibility() && ${find(more)}?.checkVisibility()`);
    if (width === 500) {
      assert.ok(await view.evaluate(`(() => {
        const back = ${find("[data-feed-collapse]")};
        return back.querySelector("svg").checkVisibility() && !back.querySelector("span").checkVisibility()
          && back.getAttribute("aria-label")?.trim().length > 0;
      })()`), "With the chapter index beside it, Back keeps its icon and accessible name without taking space for a label");
    }
    assert.ok(await view.evaluate(`(() => {
      const back = ${find("[data-feed-collapse]")}.getBoundingClientRect(), save = ${find(save)}.getBoundingClientRect(), more = ${find(more)}.getBoundingClientRect();
      return back.left >= 0 && back.right <= save.left && save.right <= more.left && more.right <= innerWidth &&
        save.top >= 0 && save.top < 60 && document.querySelectorAll('${article} ${inbox}').length === 1 && document.documentElement.scrollWidth <= innerWidth;
    })()`), "Back, Save and More stay on screen at " + width);
  }
  await view.waitFor(`${find(inbox)}?.closest('[data-feed-more]') && !${find(inbox)}.checkVisibility()`);
  // The normal frame click centers the target by scrolling. Press the sticky controls where they already appear.
  const pressInPlace = async (selector: string) => {
    const frame = await b.evaluate<{ x: number; y: number }>(`document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("feed")}"]').getBoundingClientRect().toJSON()`);
    const point = await view.evaluate<{ x: number; y: number } | null>(`(() => {
      const control = ${find(selector)}, box = control.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return control.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`);
    assert.ok(point, selector + " must be reachable without scrolling");
    const at = { x: frame.x + point.x, y: frame.y + point.y, button: "left", clickCount: 1 };
    await b.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, b.sessionId);
    await b.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, b.sessionId);
  };
  const position = () => view.evaluate<number>(`${find(more)}.closest('[data-feed-item-slot]').scrollTop`);
  const reading = await position();
  assert.ok(reading > 0, "narrowing the pane keeps the article scrolled");
  await pressInPlace(more);
  await view.waitFor(`${find(inbox)}?.checkVisibility() && ${find("[data-feed-action=archive]")}?.checkVisibility()`);
  assert.equal(await position(), reading, "opening More preserves the reading position");
  for (const [key, windowsVirtualKeyCode, selector] of [["ArrowDown", 40, inbox], ["Escape", 27, more]] as const) {
    for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode }, b.sessionId);
    await view.waitFor(`document.activeElement === ${find(selector)}`);
    assert.equal(await position(), reading, key + " preserves the reading position");
  }
  assert.equal(await view.evaluate(`${find(inbox)}.checkVisibility()`), false);
  await pressInPlace(save);
  await view.waitFor(`${find("[data-feed-receipt=saved]")} && !${find(save)} && ${find(inbox)}?.checkVisibility()`);
  assert.equal(await position(), reading, "saving preserves the reading position");
  await view.click(`${article} [data-feed-collapse]`);
  await view.waitFor(`document.activeElement?.dataset.feedEntryId === '${item.item_id}'`);
});

// DGT-05
test("Feed shows the full directory in the page, then replaces it with the article and comes back", { timeout: 90_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const { item, source } = await sourceArticle(b, "研究库", "周一确认仓库交货日期");
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source: second } = await service.register({ kind: "web_query", query: "项目动态", name: "项目动态" });
  const at = Date.now();
  for (const [index, title] of ["同步会议纪要", "新一版交付计划", "打样进展", "客户反馈", "确认装箱清单", "核对三月预算"].entries()) {
    service.feed.ingestItem({ source: second, externalId: String(index), title, summary: title, body: title,
      occurredAt: new Date(at - (index + 1) * 60_000).toISOString(), attention: false });
  }
  await page(b, t, 1800, 1054);
  const view = child(b);
  const row = `[data-directory-plugin="${plugin}"][data-directory-row="${item}"]`;
  const list = "document.querySelector('[data-slot=directory-page][data-feed-list]')";
  const all = `${list}?.checkVisibility() && [...document.querySelectorAll('[data-feed-entry-id]')].filter(item => item.checkVisibility()).length === 7`;
  const article = `document.querySelector('[data-feed-detail="${item}"]')?.checkVisibility()`;
  await view.waitFor(all);
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  // The sidebar offers only a sample. All seven messages, even the older one, fit in the full page.
  assert.equal(await b.evaluate(`document.querySelectorAll('[data-directory-plugin="${plugin}"][data-directory-row]').length`), 6);
  await view.waitFor(all);
  assert.deepEqual(await view.evaluate(`(() => {
    const list = ${list}, search = list.querySelector('[data-feed-search]');
    return [list.offsetWidth === document.querySelector('[data-feed-workbench]').clientWidth,
      getComputedStyle(list).overflowY, getComputedStyle(list).overscrollBehaviorY,
      getComputedStyle(search).borderTopWidth, getComputedStyle(search).boxShadow, getComputedStyle(search).backgroundColor,
      search.closest('.mw-input-group')?.checkVisibility(), list.innerText.includes("核对三月预算")];
  })()`), [true, "auto", "contain", "0px", "none", "rgba(0, 0, 0, 0)", true, true]);
  await shot(b, "directory-before-reading");
  await view.click("[data-feed-search]");
  await b.command("Input.insertText", { text: "没有这个关键词" }, b.sessionId);
  await view.waitFor("document.querySelector('[data-feed-no-results]')?.checkVisibility() && !document.querySelector('[data-feed-empty-title]').checkVisibility()");
  await view.click("[data-feed-clear-filters]");
  await view.waitFor(all);
  const press = async (key: string, keyCode: number) => {
    const params = { key, code: key, windowsVirtualKeyCode: keyCode };
    // Activating a native button with Enter requires the carriage return.
    await b.command("Input.dispatchKeyEvent", { type: "keyDown", ...params, ...(key === "Enter" && { text: "\r", unmodifiedText: "\r" }) }, b.sessionId);
    await b.command("Input.dispatchKeyEvent", { type: "keyUp", ...params }, b.sessionId);
  };
  await view.evaluate(`document.querySelector('[data-feed-entry-id="${item}"]').focus()`);
  await view.waitFor(`document.activeElement.matches('[data-feed-entry-id="${item}"]')`);
  await press("Enter", 13);
  await view.waitFor(`${article} && !${list}.checkVisibility()
    && document.querySelector('[data-feed-detail="${item}"][data-feed-detail-read=read]')
    && document.activeElement.matches('[data-feed-entry-detail="${item}"] [data-feed-collapse]')`);
  assert.equal(await view.evaluate(`document.querySelector('[data-feed-detail="${item}"] .feed-detail-tags') === null`), true, "a source kind is not a personal tag");
  const frameLeft = await b.evaluate<number>(`document.querySelector('iframe[data-plugin-frame="${plugin}"]').getBoundingClientRect().left`);
  const center = await view.evaluate<number>(`(() => {
    const box = document.querySelector('[data-feed-detail="${item}"]').getBoundingClientRect();
    return (box.left + box.right) / 2;
  })()`);
  assert.ok(frameLeft > 0 && Math.abs(frameLeft + center - 900) <= 1, "the article stays on the window axis with the directory open");
  await shot(b, "directory-in-place");
  await press("Escape", 27);
  await view.waitFor(`${all} && document.activeElement.matches('[data-feed-entry-id="${item}"]')`);
  await b.click(row);
  await view.waitFor(`${article} && !${list}.checkVisibility()`);
  await view.click(`[data-feed-detail="${item}"] [data-open-source-record]`);
  await view.waitFor(`${list}?.checkVisibility() && document.querySelector('[data-feed-task-toggle="${source}"]')?.getAttribute("aria-current") === "page"`);
  await view.click("[data-feed-view=settings]");
  await view.waitFor(`document.querySelector('[data-feed-task-config="${source}"] [data-source-settings]')?.checkVisibility()`);
  assert.equal(await view.evaluate(`${list}.checkVisibility()`), false);
  await view.click("[data-feed-sources-close]");
  await b.click("[data-directory-toggle]");
  await view.waitFor(`${list}?.checkVisibility() && document.querySelector('[data-feed-rail-toggle]')?.checkVisibility()`);
});

// DGT-02
test("Directory tools search and filter Feed without a second list beside the reader", { timeout: 90_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const first = await sourceArticle(b, 'North & "West"', "晨报"), other = await sourceArticle(b, "South", "晚报", ["週末", "Review"]);
  await page(b, t, 1440, 900);
  const view = child(b);
  const group = `[data-dir-owner="${plugin}"]`;
  const row = (item: string) => `[data-directory-plugin="${plugin}"][data-directory-row="${item}"]`;
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelector('${row(first.item)}')?.checkVisibility()`);
  await view.waitFor("document.querySelector('[data-feed-list]')?.checkVisibility()");
  await b.click(group + " [data-dir-search]");
  await b.waitFor(`document.activeElement.matches('${group} [data-dir-query]')`);
  // The response redraws the input while the person has selected a query to replace it.
  await b.evaluate(`(() => {
    const field = document.activeElement;
    field.value = '晨报';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.setSelectionRange(0, 2, 'backward');
  })()`);
  await b.waitFor(`document.querySelector('${row(first.item)} mark')?.textContent === '晨报' && !document.querySelector('${row(other.item)}')`);
  assert.deepEqual(await b.evaluate("[document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection]"),
    [0, 2, "backward"]);
  await b.command("Input.insertText", { text: "晚报" }, b.sessionId);
  await b.waitFor(`!document.querySelector('${row(first.item)}') && document.querySelector('${row(other.item)}')?.checkVisibility()`);
  assert.equal(await b.evaluate("document.activeElement.value"), "晚报");
  assert.equal(await b.evaluate(`document.querySelector('${row(other.item)} mark')?.textContent`), "晚报");
  await b.click(row(other.item));
  const reading = `document.querySelector('[data-feed-detail="${other.item}"]')?.checkVisibility()`;
  await view.waitFor(`${reading} && !document.querySelector('[data-feed-list]').checkVisibility()`);
  const details = `document.querySelector('[data-feed-detail="${other.item}"]')`;
  assert.equal(await view.evaluate(details + ".querySelector('.feed-detail-meta span').textContent"), pageText("zh", "feed")("feed.sources.web-search"));
  assert.deepEqual(await view.evaluate(`[...${details}.querySelectorAll('.feed-detail-tags span')].map(node => node.textContent)`), ["週末", "Review"]);
  await shot(b, "directory-reader");
  await b.click(group + " [data-dir-close]");
  await b.waitFor(`document.querySelector('${row(first.item)}')?.checkVisibility()`);
  await b.click(group + " [data-dir-menu]");
  await b.waitFor(`document.querySelector('${group} [data-dir-field="source"]')?.checkVisibility()`);
  await shot(b, "directory-filter");
  await b.click(group + ' [data-dir-field="source"]');
  await b.click(group + ` [data-dir-value="${first.source}"]`);
  await b.waitFor(`document.querySelector('${row(first.item)}') && !document.querySelector('${row(other.item)}')`);
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="saved"]');
  const summary = new Intl.ListFormat("zh", { style: "narrow", type: "conjunction" }).format([pageText("zh", "feed")("feed.ui.saved"), first.name]);
  await b.waitFor(`document.querySelector('${group} [data-dir-edit]')?.title === ${JSON.stringify(summary)}`);
  assert.equal(await b.evaluate(`document.querySelector('${group} [data-dir-edit]').textContent`), summary);
  await b.click(group + ".mw-text-dir__summary [data-dir-clear]");
  await b.waitFor(`document.querySelector('${row(other.item)}')?.checkVisibility()`);
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="saved"]');
  await b.waitFor(`!document.querySelector('${row(first.item)}') && !document.querySelector('${row(other.item)}')
    && document.querySelector('${group} [data-dir-edit]')?.checkVisibility()`);
  assert.equal(await view.evaluate(reading), true);
  await b.waitFor(`document.querySelector('${group}').closest('section').querySelector('.mw-text-dir__note')?.checkVisibility()`);
  await shot(b, "directory-saved");
  await b.click("[data-directory-toggle]");
  await view.waitFor(`${reading} && !document.querySelector('[data-feed-list]').checkVisibility()`);
  await b.click("[data-directory-toggle]");
  await b.click(group + " [data-dir-add]");
  await view.waitFor("document.querySelector('[data-feed-choose-kind=\"source:custom-rss\"]')?.checkVisibility()");
});

// DGT-06
test("Feed opens the complete filtered page from the directory and reaches messages beyond both page sizes", { timeout: 120_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source } = await service.register({ kind: "web_query", query: "供应商", name: "采购" });
  const at = Date.now();
  for (let i = 0; i <= 200; i++) {
    const title = "交期确认 " + i;
    service.feed.ingestItem({ source, externalId: String(i), title, summary: title, body: title,
      occurredAt: new Date(at - i * 60_000).toISOString(), attention: false });
  }
  // None of the articles mention the new source name. Both searches must match its current name before paging.
  await service.update(source.source_id, { name: "物流动态" });
  await sourceArticle(b, "通知", "另一个来源的消息");
  await page(b, t, 1440, 900);
  const view = child(b);
  await b.click("[data-directory-toggle]");
  const group = `[data-dir-owner="${plugin}"]`, more = `[data-directory-more][data-directory-place="${plugin}"]`;
  await b.waitFor(`document.querySelector('${group} [data-dir-search]')?.checkVisibility()`);
  await b.click(group + " [data-dir-search]");
  await b.command("Input.insertText", { text: "物流" }, b.sessionId);
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="unread"]');
  await b.waitFor(`document.querySelector('${more}')?.checkVisibility()
    && document.querySelectorAll('[data-directory-plugin="${plugin}"][data-directory-row]').length === 60`);
  await b.click(more);
  const visible = "[...document.querySelectorAll('[data-feed-entry-id]')].filter(row => row.checkVisibility())";
  await view.waitFor(`document.querySelector('[data-feed-search]')?.value === '物流'
    && document.querySelector('[data-feed-quick=unread]')?.ariaPressed === 'true'
    && ${visible}.length === 200 && ${visible}.every(row => row.dataset.feedEntryTitle.startsWith('交期确认'))
    && document.querySelector('[data-feed-page]')?.checkVisibility()`);
  await view.evaluate("document.querySelector('[data-feed-page]').scrollIntoView({ block: 'center' })");
  await view.click("[data-feed-page]");
  await view.waitFor(`${visible}.length === 201 && !document.querySelector('[data-feed-page]').checkVisibility()`);
  const last = '[data-feed-entry-title="交期确认 200"]';
  await view.evaluate(`document.querySelector('${last}').scrollIntoView({ block: "center" })`);
  // Hold the read-mark refresh past Back. Its single row must not replace the full list or reset its scroll.
  const position = await view.evaluate<number>("document.querySelector('[data-feed-list]').scrollTop");
  assert.ok(position > 0);
  const itemId = await view.evaluate<string>(`document.querySelector('${last}').dataset.feedItemId`);
  await view.evaluate(`t403Reads.holdItem = ${JSON.stringify(itemId)}`);
  await view.click(last);
  await view.waitFor("t403Reads.held && document.querySelector('[data-feed-detail-read=read] h1')?.innerText === '交期确认 200'");
  assert.equal(await view.evaluate("t403Reads.heldItem"), itemId);
  await view.click("[data-feed-entry-detail]:not([hidden]) [data-feed-collapse]");
  await view.waitFor("document.querySelector('[data-feed-list]')?.checkVisibility()");
  await view.evaluate("t403Reads.release()");
  await view.waitFor(`t403Reads.pending === 0 && document.querySelector('[data-feed-search]')?.value === '物流'
    && document.querySelector('[data-feed-list]').scrollTop > 0 && ${visible}.length === 200`);
  assert.equal(await view.evaluate(`(() => {
    const list = document.querySelector('[data-feed-list]').getBoundingClientRect();
    const previous = document.querySelector('[data-feed-entry-title="交期确认 199"]').getBoundingClientRect();
    return previous.top >= list.top && previous.bottom <= list.bottom;
  })()`), true);
});

test("Opening an unread result preserves the reading position and updates the count in the directory", { timeout: 90_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const article = await sourceArticle(b, "研究库", "周五前确认第二版报价");
  await page(b, t, 1440, 900);
  const group = `[data-dir-owner="${plugin}"]`, row = `[data-directory-row="${article.item}"]`;
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="unread"]');
  const count = `document.querySelector('${group}.mw-text-dir__summary small')?.textContent`;
  await b.waitFor(`${count} === "1 条"`);
  await b.click(row);
  await child(b).waitFor(`document.querySelector('[data-feed-detail="${article.item}"]')?.checkVisibility()`);
  await b.waitFor(`${count} === "0 条" && document.querySelector('${row}')?.getAttribute('aria-current') === 'page'`);
  await shot(b, "unread");
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="unread"]');
  assert.equal(await b.evaluate(`document.querySelector('${row}')?.getAttribute("aria-current")`), "page");
  await b.click(group + " [data-dir-search]");
  await b.command("Input.insertText", { text: "报价" }, b.sessionId);
  await b.waitFor(`!document.querySelector('${row}')`);
  await b.click(group + ".mw-text-dir__summary [data-dir-clear]");
  await b.waitFor(`document.querySelector('${row} mark')?.textContent === '报价'`);

  // The installed plugin runs under its database permissions. Exercise a full page there as well.
  const feed = createLocalFeedApplication(b.store.db, undefined, b.projectId!);
  const { item: later } = feed.ingestItem({ source: article.record, externalId: "later", title: "报价更新", summary: "", body: "",
    occurredAt: new Date().toISOString(), attention: false });
  const { groups } = await b.web.post<{ groups: { sections: { rows: { id: string; retained?: boolean }[] }[]; more: number }[] }>(
    `/projects/${b.projectId}/api/directory/list`, {
      plugins: [plugin], limit: 1, queries: [{ plugin, opened: article.item, filters: [{ id: "status", value: "unread" }] }],
    });
  assert.equal(groups[0]?.more, 1);
  assert.deepEqual(groups[0]?.sections.flatMap(s => s.rows.map(r => [r.id, r.retained])), [[article.item, true]]);

  // Back from a directory item returns to the plugin tab. A read row then leaves the unread group.
  const next = `[data-directory-row="${later.item_id}"]`;
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="unread"]');
  await b.waitFor(`${count} === "1 条" && document.querySelector('${next}')?.checkVisibility()`);
  await b.click(next);
  await b.waitFor(`${count} === "0 条" && document.querySelector('${next}')?.getAttribute("aria-current") === "page"`);
  await child(b).click(`[data-feed-entry-detail="${later.item_id}"] [data-feed-collapse]`);
  await child(b).waitFor("document.querySelector('[data-feed-list]')?.checkVisibility()");
  await b.waitFor(`${count} === "0 条" && !document.querySelector('${next}')`);
});

test("Feed finds saved history after removing its source in both lists", { timeout: 90_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const kept = await sourceArticle(b, "原订阅", "已保存的报价附件");
  const feed = createLocalFeedApplication(b.store.db, undefined, b.projectId!);
  feed.setDisposition(b.projectId!, kept.item, "saved");
  feed.sources.retire(b.projectId!, kept.source, "retain_history");
  await page(b, t, 1440, 900);
  const view = child(b), group = `[data-dir-owner="${plugin}"]`;
  await view.click("[data-feed-quick=saved]");
  await view.waitFor(`document.querySelector('[data-feed-quick=saved]')?.getAttribute('aria-pressed') === 'true'
    && document.querySelector('[data-feed-item-id="${kept.item}"][data-feed-entry-id]')?.checkVisibility()`);
  await b.click("[data-directory-toggle]");
  await b.waitFor(`document.querySelector('${group} [data-dir-menu]')?.checkVisibility()`);
  await b.click(group + " [data-dir-menu]");
  await b.click(group + ' [data-dir-value="saved"]');
  await b.waitFor(`document.querySelector('${group}.mw-text-dir__summary small')?.textContent === "1 条"`);
  const row = `[data-directory-plugin="${plugin}"][data-directory-row="${kept.item}"]`;
  assert.equal(await b.evaluate(`document.querySelector('${row}')?.title`), "已保存的报价附件");
  await b.click(row);
  await view.waitFor(`document.querySelector('[data-feed-detail="${kept.item}"]')?.checkVisibility()`);
});

test("Feed reads the directory's article outside the current source and keeps it open when the directory closes", async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed");
  const first = await sourceArticle(b, "North"), other = await sourceArticle(b, "South");
  await page(b, t, 1440, 900);
  const view = child(b);
  await view.click("[data-feed-rail-toggle]");
  await view.click(`[data-feed-source-menu][open] [data-feed-task-toggle="${first.source}"]`);
  await view.waitFor(`document.querySelector('[data-feed-item-id="${first.item}"]')?.checkVisibility()
    && !document.querySelector('[data-feed-item-id="${other.item}"]')?.checkVisibility()`);
  const row = `[data-directory-list] [data-directory-plugin="${plugin}"][data-directory-row="${other.item}"]`;
  await b.setViewport(390, 800);
  await b.click("[data-directory-toggle]");
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'over'");
  await b.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await b.click(row);
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
  const detail = `document.querySelector('[data-feed-detail="${other.item}"]')`;
  await view.waitFor(`${detail}?.checkVisibility()`);
  assert.ok(await view.evaluate(`${detail}.innerText.includes('South')`));
  await view.click(`[data-feed-entry-detail="${other.item}"] [data-feed-collapse]`);
  await view.waitFor(`document.querySelector('[data-feed-list]')?.checkVisibility()
    && document.querySelector('[data-feed-entry-id="${first.item}"]')?.checkVisibility()
    && !document.querySelector('[data-feed-entry-id="${other.item}"]')?.checkVisibility()`);
  await shot(b, "directory-phone");
});

test("Global search opens the selected source in its owner's declared record view", { timeout: 90_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed"), projectId = b.projectId!;
  const first = await sourceArticle(b, "AlmanacOrion", "Article"), other = await sourceArticle(b, "IndigoShore", "Article");
  // Fixtures wrote directly to the provider. Rebuild the index through the running project before opening the palette.
  const host = b.localHost;
  assert.ok(host);
  const reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  await host.actionClient(reference).invoke(await host.localPersonContext(reference), searchActions.rebuild, { scope: "project" });
  await page(b, t, 1440, 900);
  const view = child(b);
  const expectSource = async (row: typeof first, previous: typeof first) => {
    // The menu changes before the reply with the new list arrives.
    await view.waitFor(`document.querySelector('[data-feed-task-toggle="${row.source}"]')?.getAttribute('aria-current') === 'page'
      && document.querySelector('[data-feed-entry-id][data-feed-item-id="${row.item}"]')?.checkVisibility()
      && !document.querySelector('[data-feed-item-id="${previous.item}"]')?.checkVisibility()`, 15_000);
    assert.deepEqual(await view.evaluate(`[...document.querySelectorAll('[data-feed-entry-id]')]
      .filter(entry => entry.checkVisibility()).map(entry => entry.dataset.feedItemId)`), [row.item]);
  };
  await view.click("[data-feed-rail-toggle]");
  await view.click(`[data-feed-source-menu][open] [data-feed-task-toggle="${other.source}"]`);
  await expectSource(other, first);
  const search = async (row: typeof first) => {
    await b.evaluate(openGlobalSearch);
    await b.waitFor("document.activeElement === document.querySelector('[data-global-search]')");
    await b.command("Input.insertText", { text: row.name }, b.sessionId);
    const hit = `[data-global-search-hit][data-global-search-kind="source"][data-global-search-id="${row.source}"]`;
    await b.waitFor(`document.querySelector('${hit}')?.checkVisibility()`, 15_000);
    await b.click(hit);
  };
  await search(first);
  await expectSource(first, other);
  assert.equal(await b.evaluate("document.body.dataset.desktopSurface"), plugin);

  // The live page refuses one request, then leaves the next in flight until its tab is closed.
  const notice = `[...document.querySelectorAll('.mw-toast.is-visible')].some(node =>
    node.checkVisibility() && node.innerText.includes(window.t.text('workbench.global-search.record-not-shown')))`;
  await view.evaluate(`t403Reads.host.onOpenRecord(() => false); true`);
  await search(other);
  await b.waitFor(notice);
  await b.waitFor(`!(${notice})`);
  await view.evaluate(`t403Reads.host.onOpenRecord(request => new Promise(() => { window.waitingFor = request.id; })); true`);
  await search(other);
  await view.waitFor("window.waitingFor === " + JSON.stringify(other.source));
  const tab = `[data-tab-kind="plugin"][data-plugin="${plugin}"]`;
  await b.click(tab + " [data-tab-close]");
  await b.waitFor(`!document.querySelector('${tab}') && !document.querySelector('[data-work-surface="${plugin}"] iframe[data-plugin-frame]')`);
  assert.equal(await b.evaluate(notice), false);
});

test("91B-2 Feed: the article takes the page, opening turns the row's ring to read, and 忽略 steps the row out and is undone from the workbench's toast", { timeout: 120_000 }, async t => {
  const b = await browser(t);
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source } = await service.register({ kind: "web_query", query: "reading", name: "Reading" });
  const at = Date.now();
  const [first, second, third] = ["Alpha note", "Bravo note", "Charlie note"].map((title, index) => service.feed.ingestItem({
    source, externalId: title, title, summary: "", body: title, occurredAt: new Date(at - index * 60_000).toISOString(), attention: false,
  }).item.item_id);
  await page(b, t, 1440, 900);
  const view = child(b);
  const row = (id: string) => `[data-feed-item-id="${id}"][data-feed-entry-id]`;
  await view.waitFor(`document.querySelector('${row(second!)}')?.checkVisibility()`);
  assert.equal(await view.evaluate(`document.querySelector('${row(second!)} svg.mw-state-ring').dataset.mwState`), "unread");
  const drawnRing = (family: string) => `document.querySelectorAll('${row(second!)} svg[data-ring-family="${family}"] [data-ring-segments] path[d]').length`;
  assert.equal(await view.evaluate(drawnRing("unread")), 12);

  // Opening marks the article read, and the row's ring says so in place; the record takes the full area until the list returns.
  await view.click(row(second!));
  await view.waitFor(`document.querySelector('[data-feed-detail="${second}"]')?.checkVisibility()
    && document.querySelector('${row(second!)} svg.mw-state-ring')?.dataset.mwState === 'read'`);
  assert.equal(await view.evaluate(drawnRing("read")), 12);
  assert.equal(await view.evaluate(`[document.querySelector('[data-feed-search]'), document.querySelector('${row(first!)}'), document.querySelector('${row(third!)}')].every(node => !node.checkVisibility())`), true,
    "the page shows one article without a second column");

  // 忽略 asks nothing: the row leaves where it stood, the count follows and the keyboard lands on the row that took its place.
  await view.click(`[data-feed-detail="${second}"] [data-feed-more] > summary`);
  await view.click(`[data-feed-detail="${second}"] [data-feed-action=archive]`);
  await view.waitFor(`!document.querySelector('${row(second!)}') && document.activeElement?.matches('${row(third!)}') && document.querySelector('[data-feed-detail="${second}"]')?.checkVisibility() === false`);
  assert.equal(await view.evaluate("[...document.querySelectorAll('[data-feed-entry-id]')].filter(node => node.checkVisibility()).length"), 2);
  const toast = "document.querySelector('[data-toast]')";
  const notice = pageText("zh", "feed")("feed.stage.ignored-title", { title: "Bravo note" });
  await b.waitFor(`${toast}?.textContent.includes(${JSON.stringify(notice)}) && ${toast}.querySelector('[data-toast-action]')`, 10_000);
  const ignored = feedDatabaseOf(b.store.db, b.projectId!).prepare("SELECT disposition FROM feed_items WHERE item_id = ?").get(second) as { disposition: string };
  assert.equal(ignored.disposition, "archived");

  // 撤销 brings it back to Feed, in its place, with the keyboard on it.
  await b.click("[data-toast-action]");
  await view.waitFor(`document.activeElement?.matches('${row(second!)}')`);
  assert.deepEqual(await view.evaluate("[...document.querySelectorAll('[data-feed-entry-id]')].filter(node => node.checkVisibility()).map(node => node.dataset.feedEntryTitle)"),
    ["Alpha note", "Bravo note", "Charlie note"]);
  const restored = feedDatabaseOf(b.store.db, b.projectId!).prepare("SELECT disposition FROM feed_items WHERE item_id = ?").get(second) as { disposition: string };
  assert.equal(restored.disposition, "inbox", "restored to Feed, where it was");
});

test("91B-2 Feed: a saved message that is ignored and then undone from the toast is saved again, not put back in Feed", { timeout: 120_000 }, async t => {
  const b = await browser(t);
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source } = await service.register({ kind: "web_query", query: "keeping", name: "Keeping" });
  const kept = service.feed.ingestItem({ source, externalId: "kept", title: "Kept note", summary: "", body: "Kept note", occurredAt: new Date().toISOString(), attention: false }).item.item_id;
  service.feed.setDisposition(b.projectId!, kept, "saved");
  const disposition = () => (feedDatabaseOf(b.store.db, b.projectId!).prepare("SELECT disposition FROM feed_items WHERE item_id = ?").get(kept) as { disposition: string }).disposition;
  await page(b, t, 1440, 900);
  const view = child(b);
  const row = `[data-feed-item-id="${kept}"][data-feed-entry-id]`;
  await view.waitFor(`document.querySelector('${row}')?.dataset.feedEntryStatus === 'saved'`);
  await view.click(row);
  const ignore = `[data-feed-detail="${kept}"] [data-feed-action=archive]`;
  // Opening also writes the read mark. Check that it kept the saved disposition before exercising the separate ignore/undo operation.
  const more = `[data-feed-detail="${kept}"] [data-feed-more] > summary`;
  await view.waitFor(`document.querySelector('${more}')?.checkVisibility()
    && document.querySelector('${row}')?.dataset.feedEntryRead === 'read'
    && document.querySelector('${row}')?.dataset.feedEntryStatus === 'saved'`);
  assert.equal(disposition(), "saved");
  await view.click(more);
  await view.waitFor(`document.querySelector('${ignore}')?.checkVisibility()`);
  await view.click(ignore);
  const toast = "document.querySelector('[data-toast]')";
  const notice = pageText("zh", "feed")("feed.stage.ignored-title", { title: "Kept note" });
  await b.waitFor(`${toast}?.textContent.includes(${JSON.stringify(notice)}) && ${toast}.querySelector('[data-toast-action]')`, 10_000);
  assert.equal(disposition(), "archived");
  await b.click("[data-toast-action]");
  await view.waitFor(`document.activeElement?.matches('${row}') && document.querySelector('${row}')?.dataset.feedEntryStatus === 'saved'`);
  assert.equal(disposition(), "saved", "back where it was");
});

test("Renaming a source preserves the original description and later edits from another client", { timeout: 120_000 }, async t => {
  const b = await browser(t), projectId = b.projectId!, plugin = builtinPluginUuid("feed");
  const service = createLocalFeedSourceService(b.store.db, projectId);
  const originalName = "Weekly\r\n  Reports";
  const query = "market\r\n  reports";
  const { source: { source_id } } = await service.register({ kind: "web_query", query, name: originalName });
  let description = "First line\r\n  第二行\r\n三行目";
  await service.update(source_id, { description });
  const host = b.localHost;
  assert.ok(host);
  const reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  const view = await pluginFrameBrowser(t, b, plugin);
  const panel = `[data-feed-task-config="${source_id}"]:not([hidden])`;
  const field = panel + " [data-source-config-field=name]", save = panel + " [data-source-config-save]";
  for (const [locale, width, name] of [["en", 390, "Daily report"], ["ja", 1024, "週報"], ["zh", 1440, "市场周报"]] as const) {
    const next = encodeURIComponent(`/projects/${projectId}/?openPlugin=${plugin}`);
    await b.setViewport(width, 920);
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=" + locale + "&next=" + next }, b.sessionId));
    await view.click("[data-feed-rail-toggle]");
    await view.click(`[data-feed-source-menu][open] [data-feed-task-toggle="${source_id}"]`);
    await view.click('button[data-feed-view="settings"]');
    await view.waitFor(`document.querySelector('${field}')?.checkVisibility()`);
    const text = pageText(locale, "feed");
    assert.equal(await view.evaluate(`document.querySelector('${save}').textContent.trim()`), text("feed.ui.save-source-settings"));
    if (locale === "en") assert.equal(await view.evaluate(`document.querySelector('${field}').value`), originalName.replaceAll("\r\n", "\n"));
    const fields = await view.evaluate(`Array.from(document.querySelectorAll('${panel} .feed-source-form [readonly]'), field =>
      [field.labels[0].querySelector('span').textContent, field.value])`);
    assert.deepEqual(fields, [[text("feed.ui.search-term"), query.replaceAll("\r\n", "\n")],
      [text("feed.ui.pull-scope"), text("feed.stage-ui.search-results")]]);
    assert.equal(await view.evaluate(`document.querySelector('${panel} [data-source-config-field=description]').value`), description.replaceAll("\r\n", "\n"));
    for (const theme of ["light", "dark"]) {
      await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
      await view.waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      assert.ok(await view.evaluate(`((el) => el.scrollWidth <= el.clientWidth)(document.querySelector('${panel} [data-source-settings]'))`));
      await shot(b, "settings-" + locale + "-" + theme);
    }
    await view.click(field);
    await view.evaluate(`document.querySelector('${field}').select()`);
    await b.command("Input.insertText", { text: name }, b.sessionId);
    await view.waitFor(`document.querySelector('${save}')?.disabled === false`);
    if (locale !== "en") {
      description = name + "\r\n  Updated by another client";
      await host.actionClient(reference).invoke(await host.localPersonContext(reference), feedSourceActions.update, { source_id, description });
    }
    await view.click(save);
    await b.waitFor(`document.querySelector('[data-toast]')?.textContent.includes(${JSON.stringify(text("feed.sources.source-settings-saved"))})`);
    const saved = service.feed.sources.get(projectId, source_id);
    assert.equal(saved.name, name);
    assert.equal(saved.config.query, query);
    assert.equal(saved.description, description);
  }
});

test("P1-9 Feed runs native reportValidity before locking source forms inert on Save Settings and Add Source", { timeout: 120_000 }, async t => {
  const b = await browser(t);
  const service = createLocalFeedSourceService(b.store.db, b.projectId!);
  const { source } = await service.register({ kind: "web_query", query: "initial-query", name: "Valid source" });
  await page(b, t, 1440, 900);
  const view = child(b);

  // 1. Save Source Settings: clearing required name and clicking Save validates while non-inert and focuses the invalid input.
  await view.click("[data-feed-rail-toggle]");
  await view.click(`[data-feed-source-menu][open] [data-feed-task-toggle="${source.source_id}"]`);
  await view.waitFor(`document.querySelector('[data-feed-workbench]')?.dataset.selectedSource === ${JSON.stringify(source.source_id)}`);
  await view.click('button[data-feed-view="settings"]');
  const configPanel = `[data-feed-task-config="${source.source_id}"]:not([hidden])`;
  const nameField = `${configPanel} [data-source-config-field="name"]`;
  const saveButton = `${configPanel} [data-source-config-save]`;
  await view.waitFor(`document.querySelector('${nameField}')?.checkVisibility()`);
  // Selecting the source reads the page again, and that read draws the settings anew: listen on the field that stays.
  await view.waitFor("t403Reads.pending === 0");
  await view.evaluate(`(() => {
    const dialog = document.querySelector('[data-feed-sources-dialog]');
    const panel = document.querySelector('${configPanel}');
    const settings = panel.querySelector('[data-source-settings]');
    const input = document.querySelector('${nameField}');
    window.__p19Settings = { invalid: [], inertMutations: 0 };
    input.addEventListener('invalid', () => {
      window.__p19Settings.invalid.push({
        inert: Boolean(input.closest('[inert]')),
        busy: dialog.hasAttribute('aria-busy'),
      });
    });
    const observer = new MutationObserver(() => { window.__p19Settings.inertMutations += 1; });
    for (const node of [dialog, panel, settings]) observer.observe(node, { attributes: true, attributeFilter: ['inert', 'aria-busy'] });
    window.__p19StopSettings = () => observer.disconnect();
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await view.waitFor(`document.querySelector('${saveButton}')?.disabled === false`);
  await view.click(saveButton);
  await view.waitFor("window.__p19Settings.invalid.length === 1");
  const settingsResult = await view.evaluate<{ invalid: Array<{ inert: boolean; busy: boolean }>; inertMutations: number; valid: boolean; focused: boolean; stillInert: boolean }>(`(() => {
    window.__p19StopSettings();
    const input = document.querySelector('${nameField}');
    const invalid = [...window.__p19Settings.invalid];
    return {
      invalid,
      inertMutations: window.__p19Settings.inertMutations,
      valid: input.checkValidity(),
      focused: document.activeElement === input,
      stillInert: Boolean(input.closest('[inert]')),
    };
  })()`);
  assert.deepEqual(settingsResult.invalid, [{ inert: false, busy: false }], "reportValidity must fire before inert/aria-busy");
  assert.equal(settingsResult.inertMutations, 0, "invalid Save Settings click must not toggle inert or aria-busy");
  assert.equal(settingsResult.valid, false);
  assert.equal(settingsResult.focused, true, "Chromium must focus the invalid required field");
  assert.equal(settingsResult.stillInert, false);

  // 2. Add Source: both clicking Add Source and dispatching submit validate while non-inert and focus the required URL input.
  await view.click("[data-feed-sources-close]");
  await view.waitFor("document.querySelector('[data-feed-sources-dialog]')?.hidden === true");
  await view.click("[data-feed-rail-toggle]");
  await view.click(railAdd);
  await view.waitFor("document.querySelector('[data-feed-choose-kind=\"source:custom-rss\"]')?.checkVisibility()");
  await view.click('[data-feed-choose-kind="source:custom-rss"]');
  const urlField = '[data-feed-add-form] [data-feed-setup-kind="source:custom-rss"] [data-feed-field="feed_url"]';
  await view.waitFor(`document.querySelector('${urlField}')?.checkVisibility()`);
  await view.evaluate(`(() => {
    const dialog = document.querySelector('[data-feed-sources-dialog]');
    const form = document.querySelector('[data-feed-add-form]');
    const input = document.querySelector('${urlField}');
    window.__p19Add = { invalid: [], inertMutations: 0 };
    input.addEventListener('invalid', () => {
      window.__p19Add.invalid.push({
        inert: Boolean(input.closest('[inert]')),
        busy: dialog.hasAttribute('aria-busy'),
      });
    });
    const observer = new MutationObserver(() => { window.__p19Add.inertMutations += 1; });
    for (const node of [dialog, form]) observer.observe(node, { attributes: true, attributeFilter: ['inert', 'aria-busy'] });
    window.__p19StopAdd = () => observer.disconnect();
  })()`);
  await view.click("[data-feed-source-register]");
  await view.waitFor("window.__p19Add.invalid.length === 1");
  assert.equal(await view.evaluate(`document.activeElement === document.querySelector('${urlField}')`), true);

  // Direct submit event exercises the submit handler's own reportValidity() path before beginSourceOperation.
  await view.evaluate(`(() => {
    document.querySelector('[data-feed-source-register]').focus();
    document.querySelector('[data-feed-add-form]').dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  })()`);
  await view.waitFor("window.__p19Add.invalid.length === 2");
  const addResult = await view.evaluate<{ invalid: Array<{ inert: boolean; busy: boolean }>; inertMutations: number; valid: boolean; focused: boolean; stillInert: boolean }>(`(() => {
    window.__p19StopAdd();
    const input = document.querySelector('${urlField}');
    const invalid = [...window.__p19Add.invalid];
    return {
      invalid,
      inertMutations: window.__p19Add.inertMutations,
      valid: input.checkValidity(),
      focused: document.activeElement === input,
      stillInert: Boolean(input.closest('[inert]')),
    };
  })()`);
  assert.deepEqual(addResult.invalid, [{ inert: false, busy: false }, { inert: false, busy: false }]);
  assert.equal(addResult.inertMutations, 0, "invalid Add Source submission must not toggle inert or aria-busy");
  assert.equal(addResult.valid, false);
  assert.equal(addResult.focused, true, "submit handler must focus the invalid required URL input");
  assert.equal(addResult.stillInert, false);

  // Confirm no server-side mutation occurred from either invalid submission.
  const rows = feedDatabaseOf(b.store.db, b.projectId!).prepare("SELECT source_id, name FROM feed_sources").all() as Array<{ source_id: string; name: string }>;
  assert.deepEqual(rows, [{ source_id: source.source_id, name: "Valid source" }]);
});
