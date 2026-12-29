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

test('a later change of access mode leaves no hidden single-project grant from an earlier undo', async () => {
  const root = new Element(), writes: unknown[] = [];
  let all = false, selected = true, restore: (() => void) | undefined;
  const crossSpace = settingsClientAsset("/assets/molis-work-settings-crossSpace.js");
  assert.ok(crossSpace);
  runInNewContext(settingsModule(crossSpace) + '.mount(root)', {
    root, document: { createElement: () => new Element() }, CustomEvent, t: { text: pageText('en') },
    window: Object.assign(new EventTarget(), { molisToast(_text: string, options: { undo?: () => void }) { restore = options.undo; } }),
    async molisWorkRequest(_path: string, { body }: { body?: { project_enabled?: boolean; all_projects?: boolean } }) {
      if (body) {
        writes.push(structuredClone(body));
        selected = body.project_enabled ?? selected;
        all = body.all_projects ?? all;
      }
      return { enabled: true, all_projects: all, projects: [{ project_id: 'alpha', display_name: 'Alpha', enabled: selected }] };
    },
  });
  await settle();
  const box = root.querySelector('[data-cross-space-projects]').children[0]!.children[0]!;
  box.checked = false;
  box.listeners.get('change')!();
  await settle();
  assert.ok(restore);
  const include = root.querySelector('[data-cross-space-all-projects]');
  include.checked = true;
  include.listeners.get('change')!();
  await settle();
  restore();
  await settle();
  assert.deepEqual(writes, [{ project_id: 'alpha', project_enabled: false }, { all_projects: true }]);
  assert.equal(selected, false);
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

function syncDialogs() {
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
  const find = (el: Element, label: string): Element | undefined =>
    el.textContent === label ? el : el.children.map(child => find(child, label)).find(Boolean);
  const realm = {
    document: { body: new Element(), createElement: (tag: string) => new DialogElement(tag), querySelector: () => null, addEventListener() {} },
    MutationObserver: class { disconnect() {} }, crypto, numberArg, URLSearchParams,
    molisBusy: (_button: Element, work: () => Promise<void>) => work(),
  };
  return { opened, find, realm };
}

test('PCSYNC-16 a late conflict comparison never covers the chosen version or reopens on cancel', async () => {
  const text = pageText('en');
  const selection = { plugin_uuid: 'notes', collection_id: 'items' };
  const collection = { selection, title: 'Notes', pending: 0, decisionCount: 2, waitingCount: 0,
    conflicts: ['A','B'].map(key => ({ key, title: key, reason: 'changed' })), nextConflict: null };
  const status = { available: true, device: {}, policy: { spaceId: 's', revision: 1, selections: [selection] },
    collections: [collection], unavailable: [], progress: { selected: 1, conflicts: 2 } };
  const compare = (key: string) => ({ key, revision: key === 'A' ? 2 : 3, state: key.toLowerCase().repeat(64), local: 'mine ' + key, remote: 'cloud ' + key });
  for (const action of ['confirm','cancel','failure','old pause']) {
    const root = Object.assign(new Element(), { querySelectorAll: () => [] });
    const { opened, find, realm } = syncDialogs();
    const late = Promise.withResolvers<unknown>();
    const writes: unknown[] = [];
    const request = async (path: string, init: { method: string; body?: unknown }) => {
      if (init.method !== 'GET') writes.push([path, structuredClone(init.body)]);
      if (!path.startsWith('/api/sync/conflict?')) return status;
      return new URL(path, 'http://localhost').searchParams.get('key') === 'A' ? late.promise : compare('B');
    };
    browserModule('settings/sync/entry', { ...realm, t: { text },
      document: { ...realm.document, querySelectorAll: () => opened.filter(el => el.isConnected) },
      molisWorkRequest: Object.assign(request, { show(el: Element, error: Error) { el.textContent = error.message; } }),
    }).mount(root);
    await settle();
    const rows = root.querySelector('[data-sync-conflicts]').children;
    assert.equal(rows.length, 2);
    for (const row of rows) find(row, text('workbench.settings-sync.compare-versions'))!.listeners.get('click')!();
    await settle();
    assert.ok(find(opened[0]!, 'mine B'));
    const confirm = action === 'confirm' || action === 'old pause';
    if (!confirm) find(opened[0]!, text('common.control.cancel'))!.listeners.get('click')!();
    if (action === 'failure') late.reject(new Error('A failed'));
    else if (action === 'old pause') late.resolve({ available: false, reason: 'Earlier pause' });
    else late.resolve(compare('A'));
    await settle();
    if (confirm) {
      assert.equal(opened.at(-1)!.isConnected,true);
      find(opened.at(-1)!, text('workbench.settings-sync.keep-local-version'))!.listeners.get('click')!();
    }
    await settle();
    assert.deepEqual(writes, confirm ? [['/api/sync/resolve', {
      namespace: JSON.stringify(['notes','items']), key: 'B', choice: 'local', revision: 3, state: 'b'.repeat(64),
    }]] : []);
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.isConnected, false);
    assert.equal(root.querySelector('[data-sync-error]').hidden, true);
  }
});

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
  const { realm, find } = syncDialogs(), root = new Element(), status = conflictStatus('Notes');
  const old = Promise.withResolvers<unknown>(), paths: string[] = [];
  const request = async (path: string) => {
    paths.push(path.split('?')[0]!);
    if (path === '/api/sync') return status;
    if (paths.length === 2) return old.promise;
    if (paths.length === 3) return { conflicts: [{ key: 'active', title: 'Beta', reason: 'changed' }], nextConflict: null };
    return { available: false, reason: 'Paused now' };
  };
  browserModule('settings/sync/entry', { ...realm, t: { text: pageText('en') }, molisWorkRequest: request,
    document: { ...realm.document, querySelectorAll: () => [] },
  }).mount(root);
  await settle();
  const rows = root.querySelector('[data-sync-conflicts]'), select = rows.children[0]!.children[0]!;
  const change = (value: string) => { select.value = value; select.listeners.get('change')!(); };
  change('a'); change('b');
  await settle();
  old.resolve({ available: false, reason: 'Earlier pause' });
  await settle();
  assert.ok(find(rows, 'Notes · Beta'));
  const retry = root.querySelector('[data-sync-retry]');
  assert.equal(retry.hidden,true);
  change('a');
  await settle();
  assert.equal(rows.children.length,0);
  assert.equal(root.querySelector('[data-sync-status]').textContent,'Paused now');
  assert.equal(retry.hidden,false);
  retry.listeners.get('click')!();
  await settle();
  assert.ok(find(rows,'Notes · First'));
  assert.deepEqual(paths,['/api/sync','/api/sync/conflicts','/api/sync/conflicts','/api/sync/conflicts','/api/sync']);
});

test('PCSYNC-16 project filters and pages in separate collections do not supersede each other', async () => {
  for (const paging of [false, true]) {
    const root = new Element(), { realm, find } = syncDialogs(), status = conflictStatus('Notes','Plans');
    const first = Promise.withResolvers<unknown>(), reads: URL[] = [];
    const page = (title: string) => ({ conflicts: [{ key: title, title, reason: 'changed' }], nextConflict: null });
    browserModule('settings/sync/entry', { ...realm, t: { text: pageText('en') },
      async molisWorkRequest(path: string) {
        if (path === '/api/sync') return status;
        reads.push(new URL(path,'http://localhost'));
        return reads.length === 1 ? first.promise : page('In Beta');
      },
    }).mount(root);
    await settle();
    const [notes, noteRows, plans, planRows] = root.querySelector('[data-sync-conflicts]').children;
    const filter = (label: Element, value: string) => {
      const select = label.children[0]!;
      select.value = value;
      select.listeners.get('change')!();
    };
    if (paging) {
      const more = noteRows!.children.at(-1)!;
      Object.assign(more, { before(...nodes: Element[]) { noteRows!.children.splice(-1,0,...nodes); } });
      more.listeners.get('click')!();
    } else filter(notes!, 'a');
    filter(plans!, 'b');
    await settle();
    first.resolve(page('In Alpha'));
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
    const root = new Element(), { realm, find } = syncDialogs(), status = conflictStatus('Notes');
    const page = Promise.withResolvers<unknown>(), action = Promise.withResolvers<unknown>();
    const paths: string[] = [];
    browserModule('settings/sync/entry', { ...realm, t: { text: pageText('en') },
      async molisWorkRequest(path: string) {
        if (path === '/api/sync') return status;
        paths.push(path.split('?')[0]!);
        return path === '/api/sync/run' ? action.promise : page.promise;
      },
    }).mount(root);
    await settle();
    const body = root.querySelector('[data-sync-conflicts]').children[1]!;
    const more = body.children.at(-1)!;
    Object.assign(root, { querySelectorAll: () => [more] });
    Object.assign(more, { before(...nodes: Element[]) { body.children.splice(-1,0,...nodes); } });
    more.listeners.get('click')!();
    assert.equal(more.disabled, true);
    root.querySelector('[data-sync-run]').listeners.get('click')!();
    const result = { conflicts: [{ key: 'next', title: 'Next', reason: 'changed' }], nextConflict: null };
    if (during) { page.resolve(result); await settle(); assert.equal(more.disabled, true); }
    action.resolve(status);
    await settle();
    if (!during) { page.resolve(result); await settle(); }
    assert.equal(find(body,'Notes · Next'), undefined);
    assert.equal(more.disabled, false);
    more.listeners.get('click')!();
    await settle();
    assert.ok(find(body,'Notes · Next'));
    assert.deepEqual(paths,['/api/sync/conflicts','/api/sync/run','/api/sync/conflicts']);
  }
});

test('PCSYNC-16 sync refresh keeps an available project filter and retries it without showing unrelated rows', async () => {
  for (const action of ['refresh','rename','removed','space','other','in flight']) {
    const root = Object.assign(new Element(), { querySelectorAll: () => [] });
    const { realm, find } = syncDialogs(), status = conflictStatus('Notes');
    const fresh = status.collections[0]!, requests: string[] = [], late = Promise.withResolvers<unknown>();
    let update!: () => void;
    const page = (title: string) => ({ conflicts: [{ key: title, title, reason: 'changed' }], nextConflict: null });
    const issue = Object.assign(async (path: string) => {
      if (path === '/api/sync' || path === '/api/sync/run') return structuredClone(status);
      requests.push(new URL(path,'http://localhost').searchParams.get('partition')!);
      if (requests.length === 1) return action === 'in flight' ? late.promise : page('Before');
      if (requests.length === 2 && action === 'refresh') throw Error('Offline');
      return page('After');
    }, { show(error: Element, failure: Error) { error.textContent = failure.message; } });
    browserModule('settings/sync/entry', { ...realm, t: { text: pageText('en') }, molisWorkRequest: issue,
      document: { ...realm.document, querySelectorAll: () => [] },
      molisWorkSubscribeShellEvents({ frame }: { frame: (value: object) => void }) {
        update = () => frame({ kind: 'platform', topic: 'sync' });
      },
    }).mount(root);
    await settle();
    const conflicts = root.querySelector('[data-sync-conflicts]');
    const select = () => conflicts.children.at(-2)!.children[0]!, body = () => conflicts.children.at(-1)!;
    select().value = 'a';
    select().listeners.get('change')!();
    await settle();
    if (action === 'in flight') root.querySelector('[data-sync-run]').listeners.get('click')!();
    else {
      fresh.conflicts[0]!.title = 'Another project';
      if (action === 'rename') fresh.title = 'New name';
      if (action === 'space') status.policy.spaceId = 'another';
      if (action === 'other') fresh.selection.plugin_uuid = 'Other';
      if (action === 'removed') fresh.partitions[0] = { id: 'new', title: 'Alpha' };
      update();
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
      find(body(),pageText('en')('common.control.retry'))!.listeners.get('click')!();
      await settle();
      assert.deepEqual(requests,['a','a','a']);
    }
    late.resolve(page('Old'));
    await settle();
    assert.ok(find(body(),fresh.title + ' · After'));
    assert.equal(find(body(),'Notes · Old'),undefined);
    assert.equal(body().hidden,false);
  }
});

test('PCSYNC-20 a late project list cannot reopen a dismissed trash dialog or replace the latest result', async () => {
  const root = new Element(), text = pageText('en');
  const first = Promise.withResolvers<unknown>(), second = Promise.withResolvers<unknown>();
  const hidden = Promise.withResolvers<unknown>();
  const item = (recycled: boolean) => ({ items: [{ project_id: 'p', display_name: 'Review', canChange: true, recycled }] });
  const requests: string[] = [];
  const replies = [() => first.promise, () => second.promise, () => item(true), () => hidden.promise,
    () => Promise.reject(new Error('offline')), () => item(false)];
  const read = async (path: string, init: { method: string }) => {
    if (path === '/api/sync') return { available: true, device: {}, policy: { spaceId: 's', revision: 1, selections: [] },
      collections: [], unavailable: [], progress: { selected: 0 } };
    requests.push(init.method + ' ' + path);
    return replies.shift()!();
  };
  const { opened, find, realm } = syncDialogs();
  root.getClientRects = () => root.hidden ? [] : [{}];
  browserModule('settings/sync/entry', {
    ...realm, t: { text },
    molisWorkRequest: Object.assign(read, { show(el: Element, error: Error) { el.textContent = error.message; } }),
  }).mount(root);
  await settle();
  const open = root.querySelector('[data-sync-projects]').listeners.get('click')!;
  const error = root.querySelector('[data-sync-error]');
  open(); open(); open();
  await settle();
  assert.ok(find(opened[0]!, 'Restore project'));
  find(opened[0]!, text('common.control.cancel'))!.listeners.get('click')!();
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

test('retrying device sync must not submit the draft policy or send a pending document', async t => {
  const { personalSyncFixture, pagesSyncSelection } = await import('./fixtures/personal-sync-coordinator.js');
  const fixture = personalSyncFixture(t);
  const client = fixture.clients[0]!;
  fixture.withStore(0, store => store.create({ title: '仅保留在本机' }));
  await client.setDevice(true);
  assert.deepEqual(client.policy().selections, []);
  const root = new Element();
  const paths: string[] = [];
  const attempts: unknown[] = [];
  const retried = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  const form = root.querySelector('[data-sync-form]');
  const fields = root.querySelector('[data-sync-fields]');
  const automatic = root.querySelector('[data-sync-automatic]');
  const retry = root.querySelector('[data-sync-retry]');
  const box = () => fields.children.at(-1)!.children[0]!.children[0]!;
  const dispatch = (el: Element, name: string, target: Element) => Reflect.apply(el.listeners.get(name)!, el, [{ target, preventDefault() {} }]);
  Object.assign(root, { querySelectorAll: () => [] });
  Object.assign(form, { requestSubmit: () => dispatch(form, 'submit', form) });
  Object.assign(fields, { querySelectorAll: (selector: string) => selector !== 'input:checked' || box().checked ? [box()] : [] });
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
  const realm = {
    document: { hidden: false, createElement: () => new Element(), querySelector: () => null, addEventListener() {} },
    t: { text: pageText('zh') }, numberArg, URLSearchParams, molisWorkRequest: Object.assign(issue, { show() {} }),
  };
  browserModule('settings/sync/entry', realm).mount(root);
  await settle();
  assert.equal(automatic.checked, true);
  assert.equal(box().checked, false);
  box().checked = true;
  Object.assign(box(), { matches: () => false });
  dispatch(form, 'change', box());
  automatic.checked = false;
  dispatch(automatic, 'change', automatic);
  await settle();
  assert.equal(automatic.checked, true);
  assert.equal(retry.hidden, false);
  retry.listeners.get('click')!();
  await retried.promise;
  await settle();
  assert.deepEqual({
    paths, selections: client.policy().selections, uploads: fixture.events.length,
    onDevice: client.status().device.automatic, draft: box().checked,
  }, {
    paths: ['/api/sync/device', '/api/sync/device'], selections: [], uploads: 0, onDevice: false, draft: true,
  });
  assert.deepEqual(attempts, [{ automatic: false }, { automatic: false }]);
  dispatch(form, 'submit', form);
  await saved.promise;
  await settle();
  assert.equal(paths.at(-1), '/api/sync/policy');
  assert.deepEqual(client.policy().selections, [pagesSyncSelection]);
  assert.equal(fixture.events.length, 0);
});

test('when sync pauses after a device retry, the next retry only checks the status', async () => {
  const root = new Element(), text = pageText('zh'), requests: string[] = [];
  Object.assign(root, { querySelectorAll: () => [] });
  const automatic = root.querySelector('[data-sync-automatic]');
  const retry = root.querySelector('[data-sync-retry]');
  const issue = async (path: string, { method }: { method: string }) => {
    requests.push(method + ' ' + path);
    if (requests.length === 2) throw new Error('connection lost');
    if (requests.length === 3) return { available: false, reason: '服务暂时不可用' };
    return { available: true, device: { automatic: false }, policy: { spaceId: 'personal', revision: 1, selections: [] },
      collections: [], unavailable: [], progress: { selected: 0 } };
  };
  browserModule('settings/sync/entry', {
    document: { hidden: false, createElement: () => new Element(), querySelector: () => null, querySelectorAll: () => [], addEventListener() {} },
    t: { text }, numberArg, URLSearchParams, molisWorkRequest: Object.assign(issue, { show() {} }),
  }).mount(root);
  await settle();
  automatic.checked = true;
  Reflect.apply(automatic.listeners.get('change')!, automatic, [{ target: automatic }]);
  await settle();
  assert.equal(retry.textContent, text('workbench.settings-sync.retry-enable'));
  retry.listeners.get('click')!();
  await settle();
  assert.equal(root.querySelector('[data-sync-status]').textContent, '服务暂时不可用');
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, text('common.control.retry'));
  retry.listeners.get('click')!();
  await settle();
  assert.deepEqual(requests, ['GET /api/sync', 'PUT /api/sync/device', 'PUT /api/sync/device', 'GET /api/sync']);
  assert.equal(automatic.checked, false);
  assert.equal(retry.hidden, true);
});

test('sync retries respect an unchecked collection until its new scope is saved or discarded', async t => {
  const { personalSyncFixture, pagesSyncSelection } = await import('./fixtures/personal-sync-coordinator.js');
  for (const waiting of [true, false]) {
    const fixture = personalSyncFixture(t);
    const client = fixture.clients[0]!;
    await client.save({...client.policy(), selections:[pagesSyncSelection]});
    fixture.withStore(0, store => store.create({ title: '待上传的私人文档' }));
    const root = new Element(), form = root.querySelector('[data-sync-form]'), fields = root.querySelector('[data-sync-fields]');
    const paths: string[] = [];
    let run: Promise<void> | undefined;
    Object.assign(root, { querySelectorAll: () => [] });
    const issue = async (path: string, options: { method: string }) => {
      if (options.method !== 'GET') {
        paths.push(path);
        if (path === '/api/sync/run') { run = client.run(); await run; }
      }
      const status = client.status();
      const problem = {key:'other', reason:'blocked', waiting, direction:'upload'};
      return { available:true, ...status, collections:status.collections.map(row => ({
        ...row, waitingCount:+waiting, conflicts:waiting ? [problem] : [], failures:waiting ? [] : [problem],
      })) };
    };
    browserModule('settings/sync/entry', {
      document:{hidden:false,createElement:()=>new Element(), querySelector:()=>null, addEventListener(){}},
      t:{text:pageText('zh')},numberArg,URLSearchParams,molisWorkRequest:Object.assign(issue,{show(){}}),
    }).mount(root);
    await settle();
    const box = fields.children.at(-1)!.children[0]!.children[0]!;
    assert.equal(box.checked, true);
    Object.assign(fields, { querySelectorAll: () => [box] });
    Object.assign(box, {checked:false, matches:()=>false});
    Reflect.apply(form.listeners.get('change')!, form, [{target:box}]);
    const button = root.querySelector('[data-sync-conflicts]').children.at(-1)!.children.at(-1)!;
    button.listeners.get('click')!();
    await settle();
    await run;
    assert.deepEqual({paths, uploads:fixture.events.length}, {paths:[], uploads:0});
    assert.equal(box.checked,false);
    assert.equal(root.querySelector('[data-sync-error]').textContent,pageText('zh')('workbench.settings-sync.save-before-syncing'));
    root.querySelector('[data-sync-reload]').listeners.get('click')!();
    await settle();
    assert.equal(box.checked,true);
    button.listeners.get('click')!();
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

test('a late sync receipt cannot replace an offline indicator until another check succeeds', async () => {
  const indicator = new Element();
  const reply = Promise.withResolvers<unknown>();
  const online = { onLine: true };
  const events = new EventTarget();
  let reads = 0;
  browserModule('settings/sync/indicator', {
    document: { hidden: false, querySelector: () => indicator, querySelectorAll: () => [indicator], addEventListener() {} },
    window: events, navigator: online, AbortController, t: { text: pageText('ja') }, numberArg,
    molisWorkRequest() { reads++; return reply.promise; },
  });
  online.onLine = false;
  events.dispatchEvent(new Event('offline'));
  reply.resolve({available:true, progress:{complete:true}});
  await settle();
  const label = indicator.querySelector('[data-sync-indicator-label]');
  assert.equal(label.textContent, pageText('ja')('workbench.sync-indicator.offline'));
  assert.equal(reads, 1);
  online.onLine = true;
  events.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(reads, 2);
  assert.equal(label.textContent, pageText('ja')('workbench.sync-indicator.synced-last-check'));
});

test('PCSYNC-27 reconnect checks immediately and keeps the previous completion time until a current result arrives', async () => {
  for (const locale of ['zh','en','ja'] as const) {
    const text = pageText(locale), events = new EventTarget(), online = { onLine: true };
    const indicator = Object.assign(new Element(), { title: '' });
    const label = indicator.querySelector('[data-sync-indicator-label]');
    const last = '2026-12-13T08:00:00.000Z';
    const stamp = text('workbench.sync-indicator.last-completed', { time: { kind: 'date', at: last, style: 'datetime-with-seconds' } });
    const requests: ReturnType<typeof Promise.withResolvers<unknown>>[] = [];
    let refresh!: () => void;
    browserModule('settings/sync/indicator', {
      document: { hidden: false, querySelector: () => indicator, querySelectorAll: () => [indicator], addEventListener() {} },
      window: events, navigator: online, AbortController, t: { text }, numberArg,
      molisWorkSubscribeShellEvents({ frame }: { frame: (value: object) => void }) {
        refresh = () => frame({ kind: 'platform', topic: 'sync' });
      },
      molisWorkRequest() { const read = Promise.withResolvers<unknown>(); requests.push(read); return read.promise; },
    });
    requests[0]!.resolve({ available: true, lastSuccess: last, progress: { complete: true } });
    await settle();
    for (const late of ['done','failed','paused']) {
      refresh();
      const old = requests.at(-1)!;
      online.onLine = false;
      events.dispatchEvent(new Event('offline'));
      assert.equal(label.textContent,text('workbench.sync-indicator.offline'));
      assert.ok(indicator.title.includes(stamp));
      online.onLine = true;
      events.dispatchEvent(new Event('online'));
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
