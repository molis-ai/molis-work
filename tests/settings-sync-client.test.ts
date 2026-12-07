import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';
import { SYNC_SETTINGS_CLIENT_SCRIPT } from '@molis-ai/molis-work-app-workbench';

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

test('T6 a count-only SSE refresh keeps the inputs and history; changing project discards a late conflict page', async () => {
  const root = new Element();
  const selection = { plugin_id:'notes', publisher_id:'example', publisher_signature:'signed', collection_id:'items', schema_version:1 };
  const conflict = (key: string) => ({key,reason:'changed'});
  const collection = {selection, title:'Notes', pending:1, decisionCount:101, waitingCount:0, conflicts:[conflict('first')],
    nextConflict:{key:'first',waiting:false,snapshot:'snap'}, partitions:[{id:'a',title:'A'},{id:'b',title:'B'}]};
  const status = { available:true, device:{automatic:false}, policy:{spaceId:'s',revision:1,selections:[selection]},
    progress:{selected:1}, collections:[collection], unavailable:[] };
  const requests: URL[] = [];
  const first = Promise.withResolvers<unknown>();
  let refresh: () => void;
  runInNewContext(SYNC_SETTINGS_CLIENT_SCRIPT,{
    document:{querySelector:(s:string)=>s==='[data-sync-settings]'?root:null,createElement:()=>new Element(),addEventListener(){}},
    molisWorkObserveSync(reader:{refresh():void}){refresh=reader.refresh;},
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
  const fields=root.querySelector('[data-sync-fields]'),history=root.querySelector('[data-sync-history]');
  const originalRow=fields.children.at(-1)!,summary=history.children[0];
  const conflicts=root.querySelector('[data-sync-conflicts]'),label=conflicts.children[0]!,body=conflicts.children[1]!;
  const select=label.children[0]!;
  collection.pending=3;
  refresh!(); await settle();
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
  Object.assign(collection, {inactivePlugin:'Notes',pending:0,decisionCount:0,conflicts:[],nextConflict:null});
  Object.assign(status.progress, {inactive:1,complete:false});
  refresh!(); await settle();
  assert.equal(root.querySelector('[data-sync-status]').textContent,'workbench.sync-indicator.waiting-plugin');
  assert.equal(fields.children.at(-1)!.children[1]!.textContent,'workbench.settings-sync.enable-plugin');
  assert.equal(root.querySelector('[data-sync-selection-unavailable]').hidden,true);
  Object.assign(collection, {inactivePlugin:null});
  Object.assign(status.progress, {inactive:0,complete:true});
  refresh!(); await settle();
  assert.match(fields.children.at(-1)!.children[1]!.textContent,/pending-upload/);
});
