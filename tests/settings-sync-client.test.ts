import { browserBundle, browserExport, browserModule, settingsModule } from "./fixtures/workbench-browser-module.js";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';
import { renderMolisWorkKnowledgeClientScript, settingsClientAsset } from '@molis-ai/molis-work-app-workbench';
import { SYNC_SETTINGS_CLIENT_SCRIPT } from '@molis-ai/molis-work-app-workbench/testing';
import { numberArg } from '@molis-ai/molis-work-plugin-sdk/ui';
import { SYNC_INDICATOR_SCRIPT } from '../apps/workbench/dist/page-assets.js';
import { createServer } from "node:http";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText, pageTextScript } from './fixtures/page-text.js';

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
  getClientRects() { return this.hidden ? [] : [{}]; }
  click() { assert.equal(this.disabled, false); this.listeners.get('click')!(); }
  dispatch(type: string, target: Element = this) {
    Reflect.apply(this.listeners.get(type)!, this, [{ target, preventDefault() {} }]);
  }
  choose(value: string) { assert.equal(this.disabled, false); this.value = value; this.dispatch('change'); }
  contains() { return false; }
}

async function crossSpacePage(all: boolean, alpha: boolean, withBeta = false) {
  const root = new Element(), writes: unknown[] = [];
  const receipts: { text: string; undo?: () => void }[] = [];
  const projects = [{ project_id: 'alpha', display_name: 'Alpha', enabled: alpha }];
  if (withBeta) projects.push({ project_id: 'beta', display_name: 'Beta', enabled: false });
  const crossSpace = settingsClientAsset("/assets/molis-work-settings-crossSpace.js");
  assert.ok(crossSpace);
  runInNewContext(settingsModule(crossSpace) + '.mount(root)', {
    root, document: { createElement: () => new Element() }, CustomEvent,
    window: Object.assign(new EventTarget(), { molisToast(text: string, options: { undo?: () => void }) { receipts.push({ text, ...options }); } }),
    t: { text: pageText('en') },
    async molisWorkRequest(path: string, { method, body }: { method: string; body?: { project_id?: string; project_enabled?: boolean; all_projects?: boolean } }) {
      assert.equal(path, '/api/settings/personal/cross-space');
      if (method === 'POST') {
        writes.push(structuredClone(body));
        if (body!.project_enabled !== undefined) projects.find(p => p.project_id === body!.project_id)!.enabled = body!.project_enabled;
        all = body!.all_projects ?? all;
      }
      return { enabled: true, all_projects: all, projects: structuredClone(projects) };
    },
  });
  await settle();
  const box = (index = 0) => root.querySelector('[data-cross-space-projects]').children[index]!.children[0]!;
  const change = async (index: number, checked: boolean) => {
    const input = box(index);
    input.checked = checked;
    input.dispatch('change');
    await settle();
  };
  return { root, writes, receipts, projects, box, change };
}

test('D-13 unchecking a project reports its effective access under the all-projects switch', async () => {
  for (const [allProjects, initiallySelected] of [[true, true], [true, false], [false, true]] as const) {
    const { projects, box, change, receipts, writes } = await crossSpacePage(allProjects, initiallySelected);
    assert.equal(box().checked, true);
    await change(0, false);
    assert.deepEqual(writes, [{ project_id: 'alpha', project_enabled: false }]);
    assert.equal(box().checked, allProjects);
    const message = allProjects ? 'workbench.cross-space.still-allowed-space' : 'workbench.cross-space.revoked-space';
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.text, pageText('en')(message, { name: 'Alpha' }));
    assert.equal(Boolean(receipts[0]!.undo), initiallySelected);
    if (initiallySelected) {
      receipts[0]!.undo!();
      await settle();
      assert.equal(projects[0]!.enabled, true);
    }
  }
});

test('a later change of access mode leaves no hidden single-project grant from an earlier undo', async () => {
  const { root, writes, change, projects, receipts } = await crossSpacePage(false, true);
  await change(0, false);
  const restore = receipts[0]?.undo;
  assert.ok(restore);
  const include = root.querySelector('[data-cross-space-all-projects]');
  include.checked = true;
  include.dispatch('change');
  await settle();
  restore();
  await settle();
  assert.deepEqual(writes, [{ project_id: 'alpha', project_enabled: false }, { all_projects: true }]);
  assert.equal(projects[0]!.enabled, false);
});

test('undoing a cross-space revocation preserves a later change to another project', async () => {
  const { projects, receipts, change } = await crossSpacePage(false, true, true);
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
  select.choose('a');
  select.choose('b');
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

const find = (el: Element, label: string): Element | undefined =>
  el.textContent === label ? el : el.children.map(child => find(child, label)).find(Boolean);

async function syncPage<Body>(
  request: (path: string, init: { method: string; body?: Body }) => Promise<unknown>,
  locale: 'zh' | 'en' = 'en',
  retain?: (page: { dispose(): void }) => void,
) {
  const root = Object.assign(new Element(), { querySelectorAll: (): Element[] => [] });
  const text = pageText(locale);
  let notify!: () => void, closed = 0;
  const opened: Element[] = [];
  class DialogElement extends Element {
    constructor(readonly tag: string) { super(); }
    showModal() { opened.push(this); }
    close() { this.listeners.get('close')!(); }
    remove() { this.isConnected = false; }
    focus() {}
    querySelectorAll(tag: string) {
      return this.children.filter(child => child instanceof DialogElement && child.tag === tag);
    }
  }
  const { mount } = browserModule('settings/sync/entry', {
    document: {
      hidden: false, body: new Element(), createElement: (tag: string) => new DialogElement(tag), addEventListener() {},
      querySelector: () => null, querySelectorAll: () => opened.filter(el => el.isConnected),
    },
    MutationObserver: class { disconnect() {} }, crypto, numberArg, URLSearchParams, t: { text },
    molisBusy: (_button: Element, work: () => Promise<void>) => work(),
    molisWorkRequest: Object.assign(request, { show(el: Element, error: Error) { el.textContent = error.message; } }),
    molisWorkSubscribeShellEvents({ frame }: { frame: (event: object) => void }) {
      notify = () => frame({ kind: 'platform', topic: 'sync' });
      return { close: () => closed++ };
    },
  });
  const show = () => mount(root, retain);
  show();
  await settle();
  return { root, opened, text, show, notify, closed: () => closed,
    conflicts: root.querySelector('[data-sync-conflicts]'), retry: root.querySelector('[data-sync-retry]'),
    error: root.querySelector('[data-sync-error]'), status: root.querySelector('[data-sync-status]'),
    automatic: root.querySelector('[data-sync-automatic]') };
}

test('PCSYNC-16 a late conflict comparison never covers the chosen version or reopens on cancel', async () => {
  const selection = { plugin_uuid: 'notes', collection_id: 'items' };
  const collection = { selection, title: 'Notes', pending: 0, decisionCount: 2, waitingCount: 0,
    conflicts: ['A','B'].map(key => ({ key, title: key, reason: 'changed' })), nextConflict: null };
  const status = { available: true, device: {}, policy: { spaceId: 's', revision: 1, selections: [selection] },
    collections: [collection], unavailable: [], progress: { selected: 1, conflicts: 2 } };
  const compare = (key: string) => ({ key, revision: key === 'A' ? 2 : 3, state: key.toLowerCase().repeat(64), local: 'mine ' + key, remote: 'cloud ' + key });
  for (const action of ['confirm','cancel','failure','old pause']) {
    const late = Promise.withResolvers<unknown>();
    const writes: unknown[] = [];
    const request = async (path: string, init: { method: string; body?: unknown }) => {
      if (init.method !== 'GET') writes.push([path, structuredClone(init.body)]);
      if (!path.startsWith('/api/sync/conflict?')) return status;
      return new URL(path, 'http://localhost').searchParams.get('key') === 'A' ? late.promise : compare('B');
    };
    const { opened, conflicts, error, text } = await syncPage(request);
    const rows = conflicts.children;
    assert.equal(rows.length, 2);
    for (const row of rows) find(row, text('workbench.settings-sync.compare-versions'))!.click();
    await settle();
    assert.ok(find(opened[0]!, 'mine B'));
    const confirm = action === 'confirm' || action === 'old pause';
    if (!confirm) find(opened[0]!, text('common.control.cancel'))!.click();
    if (action === 'failure') late.reject(new Error('A failed'));
    else if (action === 'old pause') late.resolve({ available: false, reason: 'Earlier pause' });
    else late.resolve(compare('A'));
    await settle();
    if (confirm) {
      assert.equal(opened.at(-1)!.isConnected,true);
      find(opened.at(-1)!, text('workbench.settings-sync.keep-local-version'))!.click();
    }
    await settle();
    assert.deepEqual(writes, confirm ? [['/api/sync/resolve', {
      namespace: JSON.stringify(['notes','items']), key: 'B', choice: 'local', revision: 3, state: 'b'.repeat(64),
    }]] : []);
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.isConnected, false);
    assert.equal(error.hidden, true);
  }
});

const conflictPage = (title: string, key = title) => ({ conflicts: [{ key, title, reason: 'changed' }], nextConflict: null });
function moreConflicts(body: Element) {
  const more = body.children.at(-1)!;
  Object.assign(more, { before(...nodes: Element[]) { body.children.splice(-1, 0, ...nodes); } });
  return more;
}

const conflictCollection = (name: string) => ({
  selection: { plugin_uuid: name, collection_id: 'items' }, title: name,
  pending: 0, decisionCount: 101, waitingCount: 0,
  partitions: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }],
  conflicts: [{ key: 'first', title: 'First', reason: 'changed' }],
  nextConflict: { key: 'first', waiting: false, snapshot: 'original' },
});
const conflictStatus = (...names: string[]) => {
  const collections = names.map(conflictCollection);
  return { available: true, device: {}, policy: { spaceId: 's', revision: 1, selections: collections.map(c=>c.selection) },
    progress: { selected: collections.length }, unavailable: [], collections };
};

test('PCSYNC-16 a current sync pause clears the list and retries only the status, a superseded pause does neither', async () => {
  const status = conflictStatus('Notes');
  const old = Promise.withResolvers<unknown>(), paths: string[] = [];
  const request = async (path: string) => {
    paths.push(path.split('?')[0]!);
    if (path === '/api/sync') return status;
    if (paths.length === 2) return old.promise;
    if (paths.length === 3) return conflictPage('Beta', 'active');
    return { available: false, reason: 'Paused now' };
  };
  const { conflicts: rows, retry, status: line } = await syncPage(request);
  const select = rows.children[0]!.children[0]!;
  select.choose('a'); select.choose('b');
  await settle();
  old.resolve({ available: false, reason: 'Earlier pause' });
  await settle();
  assert.ok(find(rows, 'Notes · Beta'));
  assert.equal(retry.hidden,true);
  select.choose('a');
  await settle();
  assert.equal(rows.children.length,0);
  assert.equal(line.textContent, 'Paused now');
  assert.equal(retry.hidden,false);
  retry.click();
  await settle();
  assert.ok(find(rows,'Notes · First'));
  assert.deepEqual(paths,['/api/sync','/api/sync/conflicts','/api/sync/conflicts','/api/sync/conflicts','/api/sync']);
});

test('PCSYNC-16 project filters and pages in separate collections do not supersede each other', async () => {
  for (const paging of [false, true]) {
    const status = conflictStatus('Notes','Plans');
    const first = Promise.withResolvers<unknown>(), reads: URL[] = [];
    const { conflicts } = await syncPage(async path => {
      if (path === '/api/sync') return status;
      reads.push(new URL(path,'http://localhost'));
      return reads.length === 1 ? first.promise : conflictPage('In Beta');
    });
    const [notes, noteRows, plans, planRows] = conflicts.children;
    if (paging) moreConflicts(noteRows!).click();
    else notes!.children[0]!.choose('a');
    plans!.children[0]!.choose('b');
    await settle();
    first.resolve(conflictPage('In Alpha'));
    await settle();
    assert.deepEqual(reads.map(url=>Object.fromEntries(url.searchParams)), [
      { namespace: '["Notes","items"]', ...(paging ? { after:'first', waiting:'false', snapshot:'original' } : { partition:'a' }) },
      { namespace: '["Plans","items"]', partition:'b' },
    ]);
    assert.ok(find(noteRows!, 'Notes · In Alpha'));
    assert.ok(find(planRows!, 'Plans · In Beta'));
    assert.equal(notes!.children[0]!.value, paging ? '' : 'a');
    assert.equal(plans!.children[0]!.value, 'b');
  }
});

test('PCSYNC-16 paging remains available when a sync finishes before or after a stale page', async () => {
  for (const during of [true, false]) {
    const status = conflictStatus('Notes');
    const page = Promise.withResolvers<unknown>(), action = Promise.withResolvers<unknown>();
    const paths: string[] = [];
    const { root, conflicts } = await syncPage(async path => {
      if (path === '/api/sync') return status;
      paths.push(path.split('?')[0]!);
      return path === '/api/sync/run' ? action.promise : page.promise;
    });
    const body = conflicts.children[1]!;
    const more = moreConflicts(body);
    root.querySelectorAll = () => [more];
    more.click();
    assert.equal(more.disabled, true);
    root.querySelector('[data-sync-run]').click();
    const result = conflictPage('Next', 'next');
    if (during) { page.resolve(result); await settle(); assert.equal(more.disabled, true); }
    action.resolve(status);
    await settle();
    if (!during) { page.resolve(result); await settle(); }
    assert.equal(find(body,'Notes · Next'), undefined);
    assert.equal(more.disabled, false);
    more.click();
    await settle();
    assert.ok(find(body,'Notes · Next'));
    assert.deepEqual(paths,['/api/sync/conflicts','/api/sync/run','/api/sync/conflicts']);
  }
});

test('PCSYNC-16 sync refresh keeps an available project filter and retries it without showing unrelated rows', async () => {
  for (const action of ['refresh','rename','removed','space','other','in flight']) {
    const status = conflictStatus('Notes');
    const fresh = status.collections[0]!, requests: string[] = [], late = Promise.withResolvers<unknown>();
    const { root, conflicts, notify, text } = await syncPage(async path => {
      if (path === '/api/sync' || path === '/api/sync/run') return structuredClone(status);
      requests.push(new URL(path,'http://localhost').searchParams.get('partition')!);
      if (requests.length === 1) return action === 'in flight' ? late.promise : conflictPage('Before');
      if (requests.length === 2 && action === 'refresh') throw Error('Offline');
      return conflictPage('After');
    });
    const select = () => conflicts.children.at(-2)!.children[0]!, body = () => conflicts.children.at(-1)!;
    select().choose('a');
    await settle();
    if (action === 'in flight') root.querySelector('[data-sync-run]').click();
    else {
      fresh.conflicts[0]!.title = 'Another project';
      if (action === 'rename') fresh.title = 'New name';
      if (action === 'space') status.policy.spaceId = 'another';
      if (action === 'other') fresh.selection.plugin_uuid = 'Other';
      if (action === 'removed') fresh.partitions[0] = { id: 'new', title: 'Alpha' };
      notify();
    }
    await settle();
    if (['removed','space','other'].includes(action)) {
      assert.deepEqual(requests,['a']);
      assert.equal(select().value,'');
      assert.ok(find(body(),'Notes · Another project'));
      continue;
    }
    assert.equal(select().value,'a');
    assert.deepEqual(requests,['a','a']);
    assert.equal(find(body(),'Notes · Another project'),undefined);
    if (action === 'refresh') {
      assert.ok(find(body(),'Offline'));
      find(body(), text('common.control.retry'))!.click();
      await settle();
      assert.deepEqual(requests,['a','a','a']);
    }
    late.resolve(conflictPage('Old'));
    await settle();
    assert.ok(find(body(),fresh.title + ' · After'));
    assert.equal(find(body(),'Notes · Old'),undefined);
    assert.equal(body().hidden,false);
  }
});

test('PCSYNC-20 a late project list cannot reopen a dismissed trash dialog or replace the latest result', async () => {
  const first = Promise.withResolvers<unknown>(), second = Promise.withResolvers<unknown>();
  const hidden = Promise.withResolvers<unknown>();
  const item = (recycled: boolean) => ({ items: [{ project_id: 'p', display_name: 'Review', canChange: true, recycled }] });
  const requests: string[] = [];
  const replies = [() => first.promise, () => second.promise, () => item(true), () => hidden.promise,
    () => Promise.reject(new Error('offline')), () => item(false)];
  const read = async (path: string, init: { method: string }) => {
    if (path === '/api/sync') return conflictStatus();
    requests.push(init.method + ' ' + path);
    return replies.shift()!();
  };
  const { root, opened, text, error } = await syncPage(read);
  const open = () => root.querySelector('[data-sync-projects]').click();
  open(); open(); open();
  await settle();
  assert.ok(find(opened[0]!, 'Restore project'));
  find(opened[0]!, text('common.control.cancel'))!.click();
  assert.equal(opened[0]!.isConnected, false);
  first.resolve(item(false));
  second.reject(new Error('old request'));
  await settle();
  assert.equal(opened.length, 1);
  assert.equal(error.hidden, true);
  open();
  root.hidden = true;
  hidden.resolve(item(true));
  await settle();
  assert.equal(opened.length, 1);
  root.hidden = false;
  open();
  await settle();
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, 'offline');
  open();
  await settle();
  assert.ok(find(opened[1]!, 'Move to trash'));
  assert.deepEqual(requests, Array(6).fill('GET /api/settings/projects/recycle'));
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

function collectionForm(root: Element) {
  const form = root.querySelector('[data-sync-form]'), fields = root.querySelector('[data-sync-fields]');
  const box = () => fields.children.at(-1)!.children[0]!.children[0]!;
  Object.assign(form, { requestSubmit: () => form.dispatch('submit') });
  Object.assign(fields, { querySelectorAll: (selector: string) => selector !== 'input:checked' || box().checked ? [box()] : [] });
  const choose = (checked: boolean) => {
    Object.assign(box(), { checked, matches: () => false });
    form.dispatch('change', box());
  };
  return { form, box, choose };
}

test('retrying device sync must not submit the draft policy or send a pending document', async t => {
  const { personalSyncFixture, pagesSyncSelection } = await import('./fixtures/personal-sync-coordinator.js');
  const fixture = personalSyncFixture(t);
  const client = fixture.clients[0]!;
  fixture.withStore(0, store => store.create({ title: '仅保留在本机' }));
  await client.setDevice(true);
  assert.deepEqual(client.policy().selections, []);
  const paths: string[] = [];
  const attempts: unknown[] = [];
  const retried = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  const issue = async (path: string, options: { method: string; body?: { automatic?: boolean } }) => {
    if (options.method !== 'GET') {
      paths.push(path);
      attempts.push(structuredClone(options.body));
      if (paths.length === 1) throw new Error('device write interrupted');
      try {
        if (path === '/api/sync/policy') await client.save(options.body);
        else if (path === '/api/sync/device') await client.setDevice(options.body?.automatic);
        else assert.fail('unexpected action ' + path);
      } finally { (paths.length === 2 ? retried : saved).resolve(); }
    }
    return { available: true, ...client.status() };
  };
  let dispose!: () => void;
  const { root, automatic, notify, show, retry, closed, text } = await syncPage(issue, 'zh', page => { dispose = page.dispose; });
  const { form, box, choose } = collectionForm(root);
  root.querySelectorAll = () => [automatic, box()];
  const visible = (shown: boolean) => { root.isConnected = automatic.isConnected = box().isConnected = shown; };
  assert.equal(automatic.checked, true);
  assert.equal(box().checked, false);
  choose(true);
  automatic.checked = false;
  automatic.dispatch('change');
  assert.equal(automatic.disabled, true);
  visible(false);
  notify();
  await settle();
  assert.equal(closed(), 0);
  visible(true);
  show();
  assert.equal(automatic.disabled, false);
  assert.equal(automatic.checked, true);
  assert.equal(retry.hidden, false);
  retry.click();
  await retried.promise;
  await settle();
  assert.deepEqual({
    paths, selections: client.policy().selections, uploads: fixture.events.length,
    onDevice: client.status().device.automatic, draft: box().checked,
  }, {
    paths: ['/api/sync/device', '/api/sync/device'], selections: [], uploads: 0, onDevice: false, draft: true,
  });
  assert.deepEqual(attempts, [{ automatic: false }, { automatic: false }]);
  form.dispatch('submit');
  assert.equal(box().disabled, true);
  visible(false);
  await saved.promise;
  await settle();
  visible(true);
  show();
  assert.equal(automatic.disabled, false);
  assert.equal(box().disabled, false);
  assert.equal(box().checked, true);
  assert.equal(root.querySelector('[data-sync-reload]').textContent, text('workbench.settings-sync.reload'));
  assert.equal(paths.at(-1), '/api/sync/policy');
  assert.deepEqual(client.policy().selections, [pagesSyncSelection]);
  assert.equal(fixture.events.length, 0);
  await settle();
  await client.setDevice(true);
  notify();
  await settle();
  assert.equal(automatic.checked, true);
  dispose();
  assert.equal(closed(), 1);
});

test('when sync pauses after a device retry, the next retry only checks the status', async () => {
  const requests: string[] = [];
  const { automatic, show, retry, status, text } = await syncPage(async (path, { method }) => {
    requests.push(method + ' ' + path);
    if (requests.length === 2) throw new Error('connection lost');
    if (requests.length === 3) return { available: false, reason: '服务暂时不可用' };
    return { available: true, device: { automatic: false }, policy: { spaceId: 'personal', revision: 1, selections: [] },
      collections: [], unavailable: [], progress: { selected: 0 } };
  }, 'zh');
  automatic.checked = true;
  automatic.dispatch('change');
  await settle();
  assert.equal(retry.textContent, text('workbench.settings-sync.retry-enable'));
  retry.click();
  await settle();
  assert.equal(status.textContent, '服务暂时不可用');
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, text('common.control.retry'));
  retry.click();
  await settle();
  assert.deepEqual(requests, ['GET /api/sync', 'PUT /api/sync/device', 'PUT /api/sync/device', 'GET /api/sync']);
  assert.equal(automatic.checked, false);
  assert.equal(retry.hidden, true);
  show(); await settle();
  assert.deepEqual(requests.slice(4), ['GET /api/sync']);
});

test('sync retries respect an unchecked collection until its new scope is saved or discarded', async t => {
  const { personalSyncFixture, pagesSyncSelection } = await import('./fixtures/personal-sync-coordinator.js');
  for (const waiting of [true, false]) {
    const fixture = personalSyncFixture(t);
    const client = fixture.clients[0]!;
    await client.save({...client.policy(), selections:[pagesSyncSelection]});
    fixture.withStore(0, store => store.create({ title: '待上传的私人文档' }));
    const paths: string[] = [];
    let run: Promise<void> | undefined;
    const { root, error, conflicts, text } = await syncPage(async (path, options) => {
      if (options.method !== 'GET') {
        paths.push(path);
        if (path === '/api/sync/run') { run = client.run(); await run; }
      }
      const status = client.status();
      const problem = {key:'other', reason:'blocked', waiting, direction:'upload'};
      return { available:true, ...status, collections:status.collections.map(row => ({
        ...row, waitingCount:+waiting, conflicts:waiting ? [problem] : [], failures:waiting ? [] : [problem],
      })) };
    }, 'zh');
    const { box, choose } = collectionForm(root);
    const selected = box();
    assert.equal(selected.checked, true);
    choose(false);
    const button = conflicts.children.at(-1)!.children.at(-1)!;
    button.click();
    await settle();
    await run;
    assert.deepEqual({paths, uploads:fixture.events.length}, {paths:[], uploads:0});
    assert.equal(selected.checked, false);
    assert.equal(error.textContent, text('workbench.settings-sync.save-before-syncing'));
    root.querySelector('[data-sync-reload]').click();
    await settle();
    assert.equal(selected.checked, true);
    assert.equal(box().checked, true);
    button.click();
    await settle();
    await run;
    assert.deepEqual(paths,[waiting ? '/api/sync/run' : '/api/sync/retry-item']);
    if (waiting) assert.equal(fixture.events.length,1);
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
  assert.equal(indicator.title, 'View sync details · Syncing… 1.2 / 5 MB');
});

function syncIndicator(locale: 'en' | 'zh' | 'ja') {
  const text = pageText(locale), events = new EventTarget(), online = { onLine: true };
  const indicator = Object.assign(new Element(), { title: '' });
  const requests: PromiseWithResolvers<unknown>[] = [];
  let refresh!: () => void;
  browserModule('settings/sync/indicator', {
    document: { hidden: false, querySelector: () => indicator, querySelectorAll: () => [indicator], addEventListener() {} },
    window: events, navigator: online, AbortController, t: { text }, numberArg,
    molisWorkSubscribeShellEvents({ frame }: { frame: (value: object) => void }) {
      refresh = () => frame({ kind: 'platform', topic: 'sync' });
    },
    molisWorkRequest() { const read = Promise.withResolvers<unknown>(); requests.push(read); return read.promise; },
  });
  const connect = (onLine: boolean) => {
    online.onLine = onLine;
    events.dispatchEvent(new Event(onLine ? 'online' : 'offline'));
  };
  return { text, indicator, label: indicator.querySelector('[data-sync-indicator-label]'), requests, refresh, connect };
}

test('a late sync receipt cannot replace an offline indicator until another check succeeds', async () => {
  const { text, label, requests, connect } = syncIndicator('ja');
  const complete = { available: true, progress: { complete: true } };
  connect(false);
  requests[0]!.resolve(complete);
  await settle();
  assert.equal(label.textContent, text('workbench.sync-indicator.offline'));
  assert.equal(requests.length, 1);
  connect(true);
  requests[1]!.resolve(complete);
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(label.textContent, text('workbench.sync-indicator.synced-last-check'));
});

test('PCSYNC-27 reconnect checks immediately and keeps the previous completion time until a current result arrives', async () => {
  for (const locale of ['zh','en','ja'] as const) {
    const { text, indicator, label, requests, refresh, connect } = syncIndicator(locale);
    const last = '2026-12-13T08:00:00.000Z';
    const stamp = text('workbench.sync-indicator.last-completed', { time: { kind: 'date', at: last, style: 'datetime-with-seconds' } });
    requests[0]!.resolve({ available: true, lastSuccess: last, progress: { complete: true } });
    await settle();
    for (const late of ['done','failed','paused']) {
      refresh();
      const old = requests.at(-1)!;
      connect(false);
      assert.equal(label.textContent,text('workbench.sync-indicator.offline'));
      assert.ok(indicator.title.includes(stamp));
      connect(true);
      const current = requests.at(-1)!;
      assert.notEqual(current,old);
      if (late === 'failed') old.reject(Error('Late'));
      else old.resolve(late === 'paused' ? { available: false, expired: true } : { available: true, progress: { complete: true } });
      await settle();
      assert.equal(label.textContent,text('workbench.settings-sync.loading'));
      assert.ok(indicator.title.includes(stamp));
      current.resolve({ available: true, lastSuccess: last, progress: { conflicts: 1 } });
      await settle();
      assert.equal(label.textContent,text('workbench.sync-indicator.sync-conflict'));
    }
    assert.equal(requests.length,7);
  }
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

test('cloud history opens readable drafts and pins, preserves the inspected base and refuses stale and expired choices', {timeout:120000}, async t=>{
  const site=createServer((_req,res)=>{res.setHeader('content-type','text/html; charset=utf-8');res.end('<main><section></section></main>');});
  await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));
  t.after(()=>{site.closeAllConnections();site.close();});
  const address=site.address();
  assert.ok(address && typeof address==='object');
  const browser=await ChromeHarness.start('sync-history',{executable:requiredHeadlessTestBrowser()});
  t.after(()=>browser.close());
  for(const lang of ['zh','en','ja'] as const){
    const context=await browser.context();
    try {
      const page=await context.page(), text=pageText(lang);
      await page.viewport(390,740);
      await page.command('Page.navigate',{url:'http://127.0.0.1:'+address.port});
      await page.wait("location.hostname==='127.0.0.1' && document.readyState==='complete'");
      await page.evaluate(`(()=>{
        ${pageTextScript(lang)}
        const root=document.querySelector('section'),problem=document.createElement('p');
        const {dialogs}=${browserBundle("browser/settings/sync/dialogs")};
        const {historyViews}=${browserBundle("browser/settings/sync/storage")};
        const currentRevision=7,createdAt=Date.UTC(2027,0,1),key='opaque-key';
        const old={revision:2,createdAt,current:false,action:'write',pinned:false,retainedUntil:createdAt+90*86400000};
        Date.now=()=>createdAt;
        const copy={...old,revision:1,pinned:true,retainedUntil:null};
        const space=()=>'one';
        Object.assign(globalThis,{
          active:()=>Array.from(document.querySelectorAll('dialog[open]')).at(-1),
          choose:index=>active().querySelectorAll('.sync-row button')[index].click(),
          restore:()=>active().querySelector('footer button').click(),
          molisBusy:(_button,run)=>run(),
          molisWorkRequest:{show:(target,failure)=>{target.textContent=failure.message;target.hidden=false}},
          molisToast:message=>globalThis.done=message,
          conflict:true,expired:true,posted:[]
        });
        const request=async(path,body)=>{
          if(path.startsWith('/history/keys?'))return {items:[{key,currentRevision,retainedAt:createdAt,canPreview:true}]};
          if(path.startsWith('/history?'))return {items:[old,copy]};
          if(path.endsWith('&label=1'))return {title:'New title'};
          if(path.startsWith('/history/version?')){
            if(expired)throw Error('expired-choice');
            return {...(path.endsWith('revision=1')?copy:old),key,currentRevision,preview:{title:'A <B>',content:'<img src=x> & words'}};
          }
          if(path==='/history/restore'){
            posted.push(body);
            if(conflict)throw Error('new-head');
            return {available:true};
          }
          throw Error(path);
        };
        historyViews({root,space,request,read:path=>request(path),act:run=>run()},dialogs(root,problem,space)).cloudHistory({
          title:'Drafts',selection:{plugin_uuid:'fixture',collection_id:'drafts'}
        });
      })()`);
      await page.wait("active()?.innerText.includes('New title')");
      await page.evaluate('choose(0)');
      await page.wait('active().querySelectorAll(".sync-row").length===2');
      const labels=await page.evaluate<string>('active().innerText');
      assert.ok(labels.includes(text('workbench.settings-sync-history.pinned')));
      assert.ok(labels.includes(text('workbench.settings-sync.keep-until',{time:{kind:'date',at:new Date(Date.UTC(2027,3,1)).toISOString(),style:'datetime-with-seconds'}})));
      await page.evaluate('choose(0)');
      await page.wait("active().innerText.includes('expired-choice')");
      assert.equal(await page.evaluate('!!document.querySelector("pre")'),false);
      await page.evaluate('expired=false;choose(0)');
      await page.wait('!!active().querySelector("pre")');
      assert.deepEqual(await page.evaluate('[active().querySelector("pre").textContent,!!active().querySelector("img"),active().innerText.includes("A <B>")]'),['<img src=x> & words',false,true]);
      assert.ok((await page.evaluate<string>('active().innerText')).includes(text('workbench.settings-sync-history.restore-explanation')));
      await page.evaluate('restore()');
      await page.wait("active().innerText.includes('new-head')");
      assert.deepEqual(await page.evaluate('[posted[0].sourceRevision,posted[0].revision,globalThis.done??null]'),[2,7,null]);
      await page.evaluate("Date.now=()=>Date.UTC(2027,3,1);document.dispatchEvent(new Event('visibilitychange'))");
      await page.wait("!active().querySelector('pre')");
      assert.ok((await page.evaluate<string>('active().innerText')).includes(text('workbench.settings-sync-history.expired')));
      await page.evaluate('choose(0)');
      await page.wait('!!active().querySelector("pre")');
      assert.ok((await page.evaluate<string>('active().innerText')).includes(text('workbench.settings-sync-history.pinned')));
      await page.evaluate('conflict=false;restore()');
      await page.wait('!!globalThis.done && !active()');
      assert.equal(await page.evaluate('globalThis.done'),text('workbench.settings-sync-history.restored'));
      assert.deepEqual(await page.evaluate('[posted[1].sourceRevision,posted[1].revision,posted[0].operationId===posted[1].operationId]'),[1,7,false]);
    } finally {await context.close();}
  }
});
