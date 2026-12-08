import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';
import { renderMolisWorkKnowledgeClientScript, SYNC_SETTINGS_CLIENT_SCRIPT } from '@molis-ai/molis-work-app-workbench';
import { ASSISTANT_NOTICES_PART } from '../apps/workbench/dist/scripts/client/assistant-notices.js';
import { PLUGIN_MEMBERSHIP_FACTORY_SCRIPT } from '../apps/workbench/dist/scripts/client/plugin-membership.js';

class Element {
  dataset = {}; style = {}; classList = { remove() {} };
  children: Element[] = [];
  hidden = false; disabled = false; isConnected = true; textContent = ''; value = '';
  listeners = new Map<string, () => void>();
  nodes = new Map<string, Element>();
  addEventListener(type: string, run: () => void) { this.listeners.set(type,run); }
  querySelector(selector: string) {
    if (!this.nodes.has(selector)) this.nodes.set(selector,new Element());
    return this.nodes.get(selector)!;
  }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  getClientRects() { return [{}]; }
  contains() { return false; }
}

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
  runInNewContext(SYNC_SETTINGS_CLIENT_SCRIPT,{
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
    t:{text:(key:string)=>key}, URLSearchParams,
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
  assert.match(originalRow.children[1]!.textContent,/1/);
  reader.frame!({ kind: 'platform', topic: 'sync' }); await settle();
  assert.equal(fields.children.at(-1),originalRow);
  assert.equal(history.children[0],summary);
  assert.equal(conflicts.children[1],body);
  assert.match(originalRow.children[1]!.textContent,/3/);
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

test('workbench client scripts avoid fixed polling loops and membership shell reloads', () => {
  assert.doesNotMatch(SYNC_SETTINGS_CLIENT_SCRIPT, /\bsetInterval\s*\(/);
  assert.doesNotMatch(ASSISTANT_NOTICES_PART, /\bsetInterval\s*\(/);
  assert.doesNotMatch(PLUGIN_MEMBERSHIP_FACTORY_SCRIPT, /\blocation\.reload\s*\(/);
  assert.doesNotMatch(renderMolisWorkKnowledgeClientScript(), /\bsetInterval\s*\(/);
});
