import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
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
async function page(b: Browser, t: TestContext) {
  const view = await pluginFrameBrowser(t, b, builtinPluginUuid("feed"));
  children.set(b, view);
  await b.setViewport(390, 640, false);
  await b.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, b.sessionId);
  b.setFrameInitScript(`window.t403Reads={total:0,pending:0,holdNext:false,held:false};
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,value){target[key]=key==='${builtinPluginUuid("feed")}'?host=>{${observePageRefresh}
      t403Reads.host=host;const read=host.view.readDocument;host.view.readDocument=async(...args)=>{
        const hold=t403Reads.holdNext;t403Reads.holdNext=false;t403Reads.total++;t403Reads.pending++;
        const released=hold?new Promise(resolve=>t403Reads.release=resolve):null;
        try{const html=await read(...args);if(hold){t403Reads.held=true;await released;}return html;}
        finally{t403Reads.pending--;if(hold){t403Reads.held=false;t403Reads.release=null;}}
      };return value(host)}:value;return true}});`);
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
    let previousColumn=null,readAt=0;
    window.__feedMenuTest={snapshot(){return {same:root===document.querySelector('[data-feed-workbench]')&&menu===root.querySelector('[data-feed-source-menu]')&&add===root.querySelector(${JSON.stringify(railAdd)})&&dialog===root.querySelector('[data-feed-sources-dialog]')&&[root,menu,add,dialog].every(x=>x.isConnected),
      task:root.dataset.selectedSource,menuOpen:menu.open,expanded:menu.querySelector('summary').getAttribute('aria-expanded'),railOpen:root.dataset.railOpen,dialogHidden:dialog.hidden,choicesHidden:dialog.querySelector('[data-feed-source-choices]').hidden,setupHidden:dialog.querySelector('[data-feed-source-setup]').hidden};},
      selectedTask(id){return root.querySelector('[data-feed-task-toggle="'+CSS.escape(id)+'"]').getAttribute('aria-current');},
      refresh(){if(t403Reads.pending)throw Error('A Feed read is already pending');previousColumn=root.querySelector('[data-feed-column]');readAt=t403Reads.total;t403Reads.holdNext=true;window.notifyPageRefresh();},
      refreshState(){return {reads:t403Reads.total-readAt,pending:t403Reads.pending,held:t403Reads.held,replaced:!!previousColumn&&!previousColumn.isConnected&&previousColumn!==root.querySelector('[data-feed-column]'),documentFocused:document.hasFocus(),control:document.activeElement===summary?'summary':document.activeElement===add?'add':null};},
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

/** One real Response gate; callbacks fail the case, and cleanup attempts every remaining resource. */
function refreshGate(b: Browser) {
  const errors: unknown[] = [], tasks = new Set<Promise<void>>(), pending = new Set<string>(), requests = new Map<string, string>();
  let active = false, armed = false, refreshes = 0, initializedAt = 0, held: { id: string; networkId: string; at: number; status: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined, releasing: Promise<void> | undefined;
  let resolve!: () => void; const paused = new Promise<void>(r => { resolve = r; });
  const command = <T,>(method: string, params: Record<string, unknown> = {}) => b.command<T>(method, params, b.sessionId, 1000);
  const track = (work: Promise<void>) => { tasks.add(work); void work.catch(error => { errors.push(error); }).finally(() => tasks.delete(work)); };
  const fail = (message: string) => { errors.push(new Error(message)); };
  const route = (url: string) => {
    const value = new URL(url); if (value.origin !== b.origin) return null;
    const prefix = `/projects/${b.projectId}`;
    if (value.pathname === prefix + '/api/board/refresh') return { kind: 'refresh', exact: value.searchParams.get('view') === 'current' && !value.searchParams.has('goal_id') };
    if (value.pathname === prefix + '/api/attention') return { kind: 'attention', exact: true };
    if (value.pathname === prefix + '/api/board/cursor') return { kind: 'cursor', exact: true };
    if (value.pathname === prefix + '/' || value.pathname.startsWith(prefix + '/goals/')) return { kind: 'fallback', exact: true };
    return null;
  };
  const release = () => {
    if (!held) return Promise.reject(new Error('No held response'));
    if (!releasing) {
      clearTimeout(timer);
      releasing = command('Fetch.continueRequest', { requestId: held.id }).then(() => { pending.delete(held!.id); });
    }
    return releasing;
  };
  const stops = [
    b.on('Network.requestWillBeSent', (event, session) => {
      if (session !== b.sessionId) return; const request = event.request as { url: string; method: string }; const kind = route(request.url); if (!kind) return;
      requests.set(String(event.requestId), kind.kind);
      if (kind.kind === 'refresh') { refreshes++; if (active && (!armed || refreshes !== 1 || !kind.exact || request.method !== 'GET')) fail('Unexpected refresh request'); }
      if (active && kind.kind === 'fallback') fail('Refresh fallback/navigation polluted the case');
    }),
    b.on('Network.loadingFailed', (event, session) => { if (active && session === b.sessionId && requests.has(String(event.requestId))) fail('A required network read failed'); }),
    b.on('Runtime.consoleAPICalled', (event, session) => { if (active && session === b.sessionId && ['warning', 'warn', 'error'].includes(String(event.type))) fail('Browser warning/error during refresh'); }),
    b.on('Runtime.exceptionThrown', (_event, session) => { if (active && session === b.sessionId) fail('Browser exception during refresh'); }),
    b.on('Page.frameNavigated', (event, session) => { if (active && session === b.sessionId && !(event.frame as { parentId?: string }).parentId) fail('Navigation during refresh'); }),
    b.on('Runtime.executionContextsCleared', (_event, session) => { if (active && session === b.sessionId) fail('Page context destroyed'); }),
    b.on('Target.detachedFromTarget', event => { if (active && event.sessionId === b.sessionId) fail('Page session detached'); }),
    b.on('Fetch.requestPaused', (event, session) => {
      const id = String(event.requestId); pending.add(id); const request = event.request as { url: string; method: string }; const kind = route(request.url);
      if (session !== b.sessionId || !armed || held || kind?.kind !== 'refresh' || !kind.exact || request.method !== 'GET') {
        fail('Unexpected paused response'); track(command('Fetch.continueRequest', { requestId: id }).then(() => { pending.delete(id); })); return;
      }
      held = { id, networkId: String(event.networkId), at: performance.now(), status: Number(event.responseStatusCode) };
      timer = setTimeout(() => { fail('Response hold exceeded its budget'); track(release()); }, 4000); resolve();
    }),
  ];
  return {
    check() { if (initializedAt) assert.ok(performance.now() - initializedAt < 90_000, 'Initialized experiment exceeded its overall budget'); if (errors.length) throw new AggregateError(errors, 'Refresh observations failed: ' + errors.map(String).join(', ')); },
    async start() { await command('Network.enable'); await command('Runtime.enable'); },
    control() { initializedAt = performance.now(); active = true; assert.equal(refreshes, 0, 'No refresh may predate the control'); },
    async arm() { armed = true; await command('Fetch.enable', { patterns: [{ urlPattern: `${b.origin}/projects/${b.projectId}/api/board/refresh*`, requestStage: 'Response' }] }); },
    async response(goalId: string) {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([paused, new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('Natural refresh response was not observed')), limits.natural); })]); }
      finally { clearTimeout(deadline); }
      this.check(); assert.ok(held); assert.equal(held.status, 200); assert.equal(refreshes, 1); assert.equal(requests.get(held.networkId), 'refresh');
      const raw = await command<{ body: string; base64Encoded: boolean }>('Fetch.getResponseBody', { requestId: held.id });
      const html = raw.base64Encoded ? Buffer.from(raw.body, 'base64').toString() : raw.body;
      const match = /<script\b[^>]*id=["']molis-work-data["'][^>]*>([\s\S]*?)<\/script>/.exec(html); assert.ok(match);
      const state = JSON.parse(match[1]!) as PublicState;
      assert.equal(state.project?.project_id || state.snapshot.board.project_id, b.projectId); assert.ok(state.goals.some(row => row.goal.goal_id === goalId));
      return state.snapshot.cursor;
    },
    async release() { assert.ok(held); assert.ok(performance.now() - held.at < 3000, 'Leave margin before the hold deadline'); await release(); assert.ok(performance.now() - held.at < limits.hold); this.check(); },
    count() { return refreshes; },
    async close() {
      clearTimeout(timer); active = false;
      for (const id of [...pending]) { try { await command('Fetch.continueRequest', { requestId: id }); pending.delete(id); } catch (error) { errors.push(error); } }
      try { await command('Fetch.disable'); } catch (error) { errors.push(error); }
      for (const stop of stops) { try { stop(); } catch (error) { errors.push(error); } }
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([Promise.allSettled([...tasks]), new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('Callback cleanup exceeded its budget')), 1000); })]); }
      catch (error) { errors.push(error); } finally { clearTimeout(deadline); }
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
async function browser(t: TestContext) { const b = await openGoalBrowser(t, 'seeded', seedBoard, null, undefined, undefined, { chrome }); assert.ok(b, 'A dedicated Chrome is required'); return b; }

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
    assert.equal(gate.count(), 0, 'Hidden/unmounted Goals iframe must not bleed host /api/board/refresh calls');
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
    await b.evaluate(`document.querySelector('[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]')?.click()`);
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
  const search = async (view: Child, text: string) => {
    await view.click('[data-feed-search]');
    await view.evaluate("document.querySelector('[data-feed-search]').select()");
    await b.command('Input.insertText', { text }, b.sessionId);
  };
  const expectList = async (view: Child, text: string, item: string, quick: string) => {
    await view.waitFor(`document.querySelector('[data-feed-search]')?.value === '${text}' && t403Reads.pending === 0
      && document.querySelector('[data-feed-quick="${quick}"]')?.getAttribute('aria-pressed') === 'true'
      && document.querySelector('[data-feed-item-id="${item}"][data-feed-entry-id]')?.checkVisibility()`);
    assert.deepEqual(await view.evaluate(`[...document.querySelectorAll('[data-feed-entry-id]')].filter(row => row.checkVisibility()).map(row => row.dataset.feedItemId)`), [item]);
  };
  await search(left, 'oranges');
  await expectList(left, 'oranges', orange!, 'all');
  const original = await left.evaluate<string>('t403Reads.host.placeKey');
  await left.evaluate(`t403Reads.host.openItem("${plugin}", "${lemon}", "lemons")`);
  await left.waitFor(`t403Reads.host.placeKey !== '${original}' && document.querySelector('[data-feed-detail="${lemon}"]')?.checkVisibility()`);
  assert.equal(await left.evaluate("document.querySelector('[data-feed-search]').value"), '');
  await b.click(`[data-titlebar-tabs] [data-tab-id="${original}"] .tab-item-trigger`);
  await expectList(left, 'oranges', orange!, 'all');

  await b.click('[data-layout-open]');
  await b.click('[data-layout-split=right]');
  await right.clientReady();
  await right.click('[data-feed-quick=unread]');
  await right.waitFor("t403Reads.pending === 0 && document.querySelector('[data-feed-quick=unread]').getAttribute('aria-pressed') === 'true'");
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
  const b = await openGoalBrowser(t, 'user', undefined, null, undefined, undefined, { chrome, projectPlugins: ['feed', 'goals'] });
  if (!b) return;
  const plugin = builtinPluginUuid('goals'), prefix = `/projects/${b.projectId}`;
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
  await b.click('[data-layout-open]');
  await b.click('[data-layout-split=right]');
  await right.waitFor(board('list'));
  await right.click('[data-board-view-tab=kanban]');
  await right.waitFor(board('kanban'));
  b.setFrameInitScript(`window.molisWorkbenchPluginFactories = new Proxy({}, {set(target, key, factory) {
    target[key] = host => { window.pageHost = host; return factory(host); };
    return true;
  }});`);
  await b.reloadPage();
  await left.waitFor(work('CORE'));
  await right.waitFor(board('kanban'));

  // Hold a real document reply while a new frame is selected without a replacement document read.
  const prior = await right.evaluate<string>("document.querySelector('[data-document-pane] [data-goal-view]')?.dataset.goalView");
  const delayed = prior === 'V1' ? 'WEB' : 'V1';
  await right.evaluate(`(() => {
    const read = pageHost.readPageFragment;
    pageHost.readPageFragment = async (path, options) => {
      const reply = await read(path, options);
      if (path.includes('/goals/${delayed}/document')) await new Promise(resolve => { window.finishSearch = resolve; });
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
  await left.waitFor(`document.body.dataset.boardView === 'archive' && document.querySelector('[data-goal-view=CORE]')?.checkVisibility()`);
});

test('91B-0b a spark opened beside Feed shows the requested body on first mount and reload', async t => {
  const b = await openGoalBrowser(t, 'user', undefined, null, undefined, undefined, { chrome, projectPlugins: ['feed', 'lingguang'] });
  if (!b) return;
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
  assert.equal(await child(b).evaluate("document.querySelector('[data-feed-search]')?.checkVisibility()"), true);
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
      // At 390×640 the project's mark is still shown at the strip's right end (<960px, POLISH-05 as rewritten, POLISH-71) and keeps focus on press.
      await b.click('.navigator-project-selector');
      assert.equal(await b.evaluate("document.hasFocus()&&document.activeElement===document.querySelector('.navigator-project-selector')"), true);
      assert.equal((await state()).documentFocused, false, 'The user moved focus out of the pending Feed document');
    });
    assert.equal(await b.evaluate("document.hasFocus()&&document.activeElement===document.querySelector('.navigator-project-selector')"), true, 'The resolved read must not steal focus from the owner');
    assert.equal((await state()).documentFocused, false); assert.equal((await snapshot(b)).menuOpen, true);
  } catch (error) { failures.push(error); try { await shot(b, 'focus-refresh-failed'); } catch (captureError) { failures.push(captureError); } }
  finally { try { await stopPage(b); } catch (error) { failures.push(error); } }
  if (failures.length) throw new AggregateError(failures, 'T405-17B5-UI-01 Feed refresh focus failed');
});

// #2475 M2 C-08: on the source's own page, deleting it together with its local history asks first, and the person's cancel sends no
// DELETE; keeping the history deletes at once, with no question, and says what was kept.
test('#2475 M2 C-08 a source page asks before deleting local history, a cancel deletes nothing, and keeping history deletes at once', { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, 'seeded', seedBoard, null, undefined, undefined, { chrome }); if (!b) return;
  const projectId = b.projectId; assert.ok(projectId);
  const sources = createLocalFeedSourceService(b.store.db, projectId);
  const kept = (await sources.register({ kind: 'web_query', query: 'm2-keep-history', name: 'M2 keep history' })).source;
  const dropped = (await sources.register({ kind: 'web_query', query: 'm2-drop-history', name: 'M2 drop history' })).source;
  const lifecycle = (id: string) => {
    const row = feedDatabaseOf(b.store.db, projectId).prepare('SELECT status, config_json FROM feed_sources WHERE source_id = ?').get(id) as { status: string; config_json: string } | undefined;
    return row && { status: row.status, decision: (JSON.parse(row.config_json) as { _molis_work_lifecycle?: { history_decision?: string } })._molis_work_lifecycle?.history_decision ?? null };
  };
  const directory = await pluginFrameBrowser(t, b, `${builtinPluginUuid("feed")}:source-directory`), preview = await pluginFrameBrowser(t, b, 'sources');
  await b.setViewport(1440, 960, false);
  await b.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, b.sessionId);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("feed")}` }, b.sessionId));
  await b.waitFor(`document.body.dataset.desktopSurface==='${builtinPluginUuid("feed")}' && document.querySelector('[data-work-surface="${builtinPluginUuid("feed")}"]')?.dataset.uiClientState==='ready'`);
  // Feed's product entry opens its main surface; its separately declared source directory is shown in the real Host slot.
  await b.evaluate(`(() => {
    const workspace=document.querySelector('[data-workspace]');
    workspace.classList.remove('is-plugin-directory-empty','is-directory-collapsed');
    workspace.style.setProperty('--tree-width','240px');
    document.querySelector('#shell-directory-pane').dataset.desktopDirectory='sources';
    for(const section of document.querySelectorAll('[data-plugin-section]'))section.hidden=section.dataset.pluginSection!=='${builtinPluginUuid("feed")}';
    for(const panel of document.querySelectorAll('[data-directory-panel]'))panel.hidden=panel.dataset.directoryPanel!=='sources';
  })()`);
  const detail = (id: string) => `[data-source-detail="${id}"]`;
  const open = async (id: string) => {
    await directory.waitFor(`document.querySelector('[data-source-entry-id="${id}"]')?.getClientRects().length>0`);
    await directory.click(`[data-source-entry-id="${id}"]`);
    await preview.waitFor(`document.querySelector('${detail(id)}')?.hidden===false`);
    await preview.click(`${detail(id)} .source-runtime-actions summary`);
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

test("Global search opens the selected source in its owner's declared record view", { timeout: 90_000 }, async t => {
  const b = await browser(t), plugin = builtinPluginUuid("feed"), projectId = b.projectId!;
  const service = createLocalFeedSourceService(b.store.db, projectId);
  const create = async (name: string) => {
    const { source } = await service.register({ kind: "web_query", query: name, name });
    const { item } = service.feed.ingestItem({ source, externalId: name, title: "Article", summary: name, body: name,
      occurredAt: new Date().toISOString(), attention: false });
    return { name, source: source.source_id, item: item.item_id };
  };
  const first = await create("AlmanacOrion"), other = await create("IndigoShore");
  // Fixtures wrote directly to the provider. Rebuild the index through the running project before opening the palette.
  const host = b.localHost;
  assert.ok(host);
  const reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  await host.actionClient(reference).invoke(await host.localPersonContext(reference), searchActions.rebuild, { scope: "project" });
  const view = await pluginFrameBrowser(t, b, plugin);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + projectId + "/?openPlugin=" + plugin }, b.sessionId));
  await view.clientReady();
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
    await b.click("[data-global-search-open]");
    await b.waitFor("document.activeElement === document.querySelector('[data-global-search]')");
    await b.command("Input.insertText", { text: row.name }, b.sessionId);
    const hit = `[data-global-search-hit][data-global-search-kind="source"][data-global-search-id="${row.source}"]`;
    await b.waitFor(`document.querySelector('${hit}')?.checkVisibility()`, 15_000);
    await b.click(hit);
  };
  await search(first);
  await expectSource(first, other);
  assert.equal(await b.evaluate("document.body.dataset.desktopSurface"), plugin);

  // Hold the answer at the shell's boundary. The first refusal belongs to a live tab.
  const notice = `[...document.querySelectorAll('.mw-toast.is-visible')].some(node =>
    node.checkVisibility() && node.innerText.includes(window.t.text('workbench.global-search.record-not-shown')))`;
  const ask = async () => {
    await b.evaluate(`document.addEventListener('molis-work:open-record', event => {
      event.preventDefault();
      window.recordAnswer = event.detail.reply;
    }, { capture: true, once: true })`);
    await search(other);
    await b.waitFor("!!window.recordAnswer");
  };
  const refuse = () => b.evaluate("window.recordAnswer(false); delete window.recordAnswer");
  await ask();
  await refuse();
  await b.waitFor(notice);
  await b.waitFor(`!(${notice})`);

  // A page being disposed also settles its outstanding request as unshown.
  await ask();
  const tab = `[data-tab-kind="plugin"][data-plugin="${plugin}"]`;
  await b.click(tab + " [data-tab-close]");
  await b.waitFor(`!document.querySelector('${tab}') && !document.querySelector('[data-work-surface="${plugin}"] iframe[data-plugin-frame]')`);
  await refuse();
  assert.equal(await b.evaluate(notice), false);
});
