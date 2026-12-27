import { browserExport, browserModule, settingsModule } from "./fixtures/workbench-browser-module.js";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';
import { renderMolisWorkKnowledgeClientScript, settingsClientAsset } from '@molis-ai/molis-work-app-workbench';
import { SYNC_SETTINGS_CLIENT_SCRIPT } from '@molis-ai/molis-work-app-workbench/testing';
import { numberArg } from '@molis-ai/molis-work-plugin-sdk/ui';
import { SYNC_INDICATOR_SCRIPT } from '../apps/workbench/dist/page-assets.js';
import { pageText } from './fixtures/page-text.js';

const PLUGIN_MEMBERSHIP_FACTORY_SCRIPT = browserExport("shell/plugin-membership", "createMembership");

// Run the served sync module against the page double. settings-modules.e2e exercises the real import and repeat bind.
function startSync(context: {document: object; [key:string]:unknown}) {
  const program = settingsClientAsset("/assets/molis-work-settings-sync.js");
  assert.ok(program);
  const page = createContext(context);
  const { mount } = runInContext(settingsModule(program), page);
  mount(runInContext("document.querySelector('[data-sync-settings]')", page));
}

class Element {
  dataset = {}; style = {}; classList = { remove() {} };
  children: Element[] = [];
  hidden = false; disabled = false; checked = false; isConnected = true; textContent = ''; value = '';
  listeners = new Map<string, () => void>();
  nodes = new Map<string, Element>();
  addEventListener(type: string, run: () => void) { this.listeners.set(type,run); }
  querySelector(selector: string) {
    if (!this.nodes.has(selector)) this.nodes.set(selector,new Element());
    return this.nodes.get(selector)!;
  }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  attributes = new Map<string, string>();
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  removeAttribute(key: string) { this.attributes.delete(key); }
  getClientRects() { return [{}]; }
  contains() { return false; }
}

test('D-13 unchecking a project reports its effective access under the all-projects switch', async () => {
  for (const [allProjects, initiallySelected] of [[true, true], [true, false], [false, true]] as const) {
    const root = new Element(), requests: unknown[] = [];
    let selected: boolean = initiallySelected;
    const receipts: { text: string; undo?: () => void }[] = [];
    const crossSpace = settingsClientAsset("/assets/molis-work-settings-crossSpace.js");
    assert.ok(crossSpace);
    runInNewContext(settingsModule(crossSpace) + ".mount(document.querySelector('[data-personal-cross-space]'));", {
      document: { querySelector: () => root, createElement: () => new Element() },
      window: Object.assign(new EventTarget(), { molisToast(text: string, options: { undo?: () => void }) {
        receipts.push({ text, ...options });
      } }), CustomEvent,
      t: { text: (key: string, args?: { name?: string }) => [key, args?.name].filter(Boolean).join(' ') },
      async molisWorkRequest(path: string, request: { method: string; body?: { project_enabled: boolean } }) {
        assert.equal(path, '/api/settings/personal/cross-space');
        if (request.method === 'POST') { requests.push(structuredClone(request.body)); selected = request.body!.project_enabled; }
        return { enabled: true, all_projects: allProjects, projects: [{ project_id: 'alpha', display_name: 'Alpha', enabled: selected }] };
      },
    });
    await settle();
    const box = () => root.querySelector('[data-cross-space-projects]').children[0]!.children[0]!;
    assert.equal(box().checked, true);
    box().checked = false;
    box().listeners.get('change')!();
    await settle();
    assert.deepEqual(requests, [{ project_id: 'alpha', project_enabled: false }]);
    assert.equal(box().checked, allProjects);
    const message = allProjects ? 'still-allowed-space' : 'revoked-space';
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.text, 'workbench.cross-space.' + message + ' Alpha');
    assert.equal(Boolean(receipts[0]!.undo), initiallySelected);
    if (initiallySelected) {
      receipts[0]!.undo!();
      await settle();
      assert.equal(selected, true);
    }
  }
});

test('undoing a cross-space revocation preserves a later change to another project', async () => {
  const root = new Element();
  const projects = [
    { project_id: 'alpha', display_name: 'Alpha', enabled: true },
    { project_id: 'beta', display_name: 'Beta', enabled: false },
  ];
  const receipts: { undo?: () => void }[] = [];
  const crossSpace = settingsClientAsset("/assets/molis-work-settings-crossSpace.js");
  assert.ok(crossSpace);
  runInNewContext(settingsModule(crossSpace) + '.mount(root)', {
    root, document: { createElement: () => new Element() }, CustomEvent, t: { text: pageText('en') },
    window: Object.assign(new EventTarget(), { molisToast(_text: string, options: { undo?: () => void }) { receipts.push(options); } }),
    async molisWorkRequest(_path: string, { body }: { body?: { project_id: string; project_enabled: boolean } }) {
      if (body) projects.find(p => p.project_id === body.project_id)!.enabled = body.project_enabled;
      return { enabled: true, all_projects: false, projects: structuredClone(projects) };
    },
  });
  await settle();
  const change = async (index: number, checked: boolean) => {
    const box = root.querySelector('[data-cross-space-projects]').children[index]!.children[0]!;
    box.checked = checked;
    box.listeners.get('change')!();
    await settle();
  };
  await change(0, false);
  await change(1, true);
  assert.deepEqual(projects.map(p => p.enabled), [false, true]);
  assert.equal(receipts.length, 1, 'enabling Beta leaves the Alpha undo visible');
  receipts[0]!.undo!();
  await settle();
  assert.deepEqual(projects.map(p => p.enabled), [true, true]);
});

test('T6 a count-only shell sync event keeps the inputs and history without polling; changing project discards a late conflict page', async () => {
  const root = new Element();
  const selection = { plugin_uuid:'notes', collection_id:'items'};
  const conflict = (key: string) => ({key,reason:'changed'});
  const collection = {selection, title:'Notes', pending:1, decisionCount:101, waitingCount:0, conflicts:[conflict('first')],
    nextConflict:{key:'first',waiting:false,snapshot:'snap'}, partitions:[{id:'a',title:'A'},{id:'b',title:'B'}]};
  const status = { available:true, device:{automatic:false}, policy:{spaceId:'s',revision:1,selections:[selection]},
    progress:{selected:1}, collections:[collection], unavailable:[] };
  const requests: URL[] = [];
  const first = Promise.withResolvers<unknown>();
  let reader: { frame?: (frame: { kind: string; topic?: string }) => void; status?: (state: string) => void } | undefined;
  let closed = false;
  let intervals = 0;
  const docListeners = new Map<string, Set<() => void>>();
  startSync({
    document:{
      hidden: false,
      querySelector:(s:string)=>s==='[data-sync-settings]'?root:null,
      createElement:()=>new Element(),
      addEventListener(type:string, fn:()=>void){ (docListeners.get(type) ?? docListeners.set(type, new Set()).get(type)!).add(fn); },
      removeEventListener(type:string, fn:()=>void){ docListeners.get(type)?.delete(fn); },
    },
    setInterval(){ intervals++; },
    molisWorkSubscribeShellEvents(next: typeof reader) {
      reader = next;
      return { close() { closed = true; } };
    },
    t:{text:pageText('en')}, numberArg, URLSearchParams,
    async molisWorkRequest(path:string){
      const url=new URL(path,'http://localhost');
      if(url.pathname==='/api/sync')return structuredClone(status);
      requests.push(url);
      if(url.searchParams.get('partition')==='a')return first.promise;
      return {conflicts:[conflict('B result')],nextConflict:null};
    },
  });
  await settle();
  assert.equal(intervals, 0, 'sync settings must subscribe to shell events instead of starting a setInterval poll');
  assert.ok(reader?.frame, 'sync settings subscribes to shell events');
  const fields=root.querySelector('[data-sync-fields]'),history=root.querySelector('[data-sync-history]');
  const originalRow=fields.children.at(-1)!,summary=history.children[0];
  const conflicts=root.querySelector('[data-sync-conflicts]'),label=conflicts.children[0]!,body=conflicts.children[1]!;
  const select=label.children[0]!;
  collection.pending=3;
  // Unrelated platform topics are ignored; matching sync frames refresh in place.
  reader.frame!({ kind: 'platform', topic: 'appearance' }); await settle();
  assert.equal(originalRow.children[1]!.textContent, '1 pending upload · 101 conflicts');
  reader.frame!({ kind: 'platform', topic: 'sync' }); await settle();
  assert.equal(fields.children.at(-1),originalRow);
  assert.equal(history.children[0],summary);
  assert.equal(conflicts.children[1],body);
  assert.equal(originalRow.children[1]!.textContent, '3 pending uploads · 101 conflicts');
  select.value='a';select.listeners.get('change')!();
  select.value='b';select.listeners.get('change')!();
  await settle();
  assert.deepEqual(requests.map(url=>Object.fromEntries(url.searchParams)),['a','b'].map(partition=>({
    namespace:JSON.stringify(Object.values(selection)),partition,
  })));
  assert.equal(body.children.length,1);
  const winner=body.children[0];
  first.resolve({conflicts:[conflict('A result')],nextConflict:collection.nextConflict});
  await settle();
  assert.equal(body.children.length,1);
  assert.equal(body.children[0],winner);
  assert.equal(body.hidden,false);
  root.isConnected = false;
  reader.frame!({ kind: 'platform', topic: 'sync' });
  assert.equal(closed, true, 'disconnecting the settings root closes the shell event subscription');
  assert.equal(docListeners.get('visibilitychange')?.size ?? 0, 0);
});

test('sync progress, sizes and counts are whole sentences with the language\'s own digits', async () => {
  const state = { available:true, running:true, device:{automatic:false}, policy:{spaceId:'s',revision:1,selections:[]},
    collections:[], unavailable:[], transfer:{done:1_200_000,total:5_000_000}, quota:{usedBytes:1_234_567,limitBytes:1_000_000_000},
    progress:{selected:1,pending:2,conflicts:1,waiting:0,failures:1234,unavailable:0}, lastSuccess:'2026-12-13T08:00:00.000Z' };
  for (const [locale, status, quota] of [
    ['en', /^Syncing… 1\.2 \/ 5 MB · 2 pending uploads · 1 conflict · 1,234 items need attention · Last completed .*2026/u, 'Cloud storage 1.23 / 1,000 MB'],
    ['ja', /^同期中… 1\.2 \/ 5 MB · アップロード待ち 2 件 · 競合 1 件 · 対応が必要な項目 1,234 件 · 前回完了 .*2026/u, 'クラウド容量 1.23 / 1,000 MB'],
  ] as const) {
    const root = new Element();
    startSync( {
      document:{ hidden:false, querySelector:(s:string)=>s==='[data-sync-settings]'?root:null, createElement:()=>new Element(), addEventListener(){} },
      t:{text:pageText(locale)}, numberArg, URLSearchParams,
      async molisWorkRequest(){ return structuredClone(state); },
    });
    await settle();
    assert.match(root.querySelector('[data-sync-status]').textContent, status);
    assert.equal(root.querySelector('[data-sync-quota]').textContent, quota);
  }
});

test('the sync indicator says the running transfer as one sentence', async () => {
  const indicator = new Element() as Element & { title?: string };
  runInNewContext(SYNC_INDICATOR_SCRIPT, {
    document:{ hidden:false, querySelector:()=>indicator, querySelectorAll:()=>[indicator], addEventListener(){} },
    window:{ addEventListener(){} }, navigator:{ onLine:true }, AbortController,
    t:{text:pageText('en')}, numberArg,
    async molisWorkRequest(){ return { available:true, running:true, progress:{}, transfer:{done:1_200_000,total:5_000_000} }; },
  });
  await settle();
  assert.equal(indicator.title, 'View synchronization details · Syncing… 1.2 / 5 MB');
});

test('workbench client scripts avoid fixed polling loops and membership shell reloads', () => {
  assert.doesNotMatch(SYNC_SETTINGS_CLIENT_SCRIPT + settingsClientAsset("/assets/molis-work-settings-sync.js"), /\bsetInterval\s*\(/);
  const document = Object.assign(new EventTarget(), {
    querySelector: () => null, querySelectorAll: () => [],
  });
  const neverPoll = () => assert.fail("the assistant must not schedule interval polling");
  const { createNotifications } = browserModule("notifications/state", {
    document, window: { setInterval: neverPoll }, setInterval: neverPoll, performance, location: { hash: "" },
  });
  let paints = 0;
  const lifetime = new AbortController();
  createNotifications({ host: {}, session: { signal: lifetime.signal }, display: {}, panel: null, openObject: () => undefined, changed: () => paints++ });
  document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { notifications: { items: [], put_off: [] } } }));
  assert.equal(paints, 1);
  lifetime.abort();
  document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { notifications: { items: [], put_off: [] } } }));
  assert.equal(paints, 1, "the old account no longer repaints on attention changes");
  assert.doesNotMatch(PLUGIN_MEMBERSHIP_FACTORY_SCRIPT, /\blocation\.reload\s*\(/);
  assert.doesNotMatch(renderMolisWorkKnowledgeClientScript(), /\bsetInterval\s*\(/);
});
