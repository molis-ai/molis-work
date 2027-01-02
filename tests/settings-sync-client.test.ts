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
  dataset = {}; style = { setProperty() {}, removeProperty() {} }; classList = { remove() {} };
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
  const fields=root.querySelector('[data-sync-fields]'),history=root.querySelector('[data-sync-versions]');
  const originalRow=fields.children.at(-1)!,summary=history.children[0];
  const conflicts=root.querySelector('[data-sync-conflicts]'),label=conflicts.children[0]!,body=conflicts.children[1]!;
  const select=label.children[0]!;
  collection.pending=3;
  // Unrelated platform topics are ignored; matching sync frames refresh in place.
  reader.frame!({ kind: 'platform', topic: 'appearance' }); await settle();
  assert.equal(originalRow.querySelector('[data-sync-count]').textContent, '1 pending upload · 101 conflicts');
  reader.frame!({ kind: 'platform', topic: 'sync' }); await settle();
  assert.equal(fields.children.at(-1),originalRow);
  assert.equal(history.children[0],summary);
  assert.equal(conflicts.children[1],body);
  assert.equal(originalRow.querySelector('[data-sync-count]').textContent, '3 pending uploads · 101 conflicts');
  collection.pending=0;
  collection.decisionCount=0;
  reader.frame!({ kind: 'platform', topic: 'sync' }); await settle();
  assert.equal(originalRow.querySelector('[data-sync-count]').textContent, '');
  collection.waitingCount=2;
  reader.frame!({ kind: 'platform', topic: 'sync' }); await settle();
  assert.equal(originalRow.querySelector('[data-sync-count]').textContent, pageText('en')('workbench.settings-sync.waiting-linked-assets', {count:numberArg(2, 'decimal')}));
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
    ['en', /^Syncing… 1\.2 \/ 5 MB · 2 pending uploads · 1 conflict · 1,234 items need attention · Last completed .*2026/u, '1.23 / 1,000 MB'],
    ['ja', /^同期中… 1\.2 \/ 5 MB · アップロード待ち 2 件 · 競合 1 件 · 対応が必要な項目 1,234 件 · 前回完了 .*2026/u, '1.23 / 1,000 MB'],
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
  assert.equal(indicator.title, 'View sync details · Syncing… 1.2 / 5 MB');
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
        historyViews({root,space,request,act:run=>run()},dialogs(root,problem,space)).cloudHistory({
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
