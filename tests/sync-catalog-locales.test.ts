import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {syncError} from '@molis-ai/molis-work-sync-journal';
import {ActionError} from '@molis-ai/molis-work-contracts/platform/actions';
import { createPersonalCatalogRegistration, createPersonalEnablementRegistration, LocalPersonalSync, serveSpaceSync } from '@molis-ai/molis-work-app-local-host/testing';
import { readWorkbenchText, runWithLocale } from '@molis-ai/molis-work-host-base';
import {parsePluginSyncDeclaration} from '@molis-ai/molis-work-plugin-sdk';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {ensureStorageSpace, personalStorageSpace} from '@molis-ai/molis-work-storage';

const space = personalStorageSpace('https://auth.example.test','work','alice');

async function settings(language: 'zh' | 'en' | 'ja', service: () => Promise<LocalPersonalSync>) {
  let status = 0, body = '';
  const response = {writeHead(code: number) {status = code;}, end(data: string) {body = data;}};
  await runWithLocale(language, () => serveSpaceSync({request: {method: 'GET'} as IncomingMessage, response: response as ServerResponse,
    url: new URL('http://localhost/api/sync'), spaceId: space.spaceId, local: false, service}));
  return {status, data: JSON.parse(body)};
}

test('the sync API presents catalog refusals in the request language', async () => {
  for (const [code, key] of [
    ['catalog.sync_enablement_invalid','workbench.sync-error.enablement-invalid'],
    ['catalog.sync_enablement_scope','workbench.sync-error.enablement-scope'],
    ['catalog.sync_enablement_waiting','workbench.sync-error.enablement-waiting'],
    ['catalog.sync_enablement_unavailable','workbench.sync-error.enablement-unavailable'],
    ['catalog.sync_catalog_unavailable','workbench.sync-error.catalog-unavailable'],
    ['catalog.sync_project_scope','workbench.sync-error.project-scope'],
  ] as const) {
    const words = new Set<string>();
    for (const lang of ['zh','en','ja'] as const) {
      const {status,data} = await settings(lang, async () => {throw new ActionError(code,'private diagnostic', { text_key: "" });});
      assert.equal(status,409);
      assert.equal(data.code,code);
      assert.equal(data.error,readWorkbenchText(key,lang));
      assert.ok(!JSON.stringify(data).includes('private diagnostic'));
      assert.ok(!words.has(data.error), 'Each locale has its own translation');
      words.add(data.error);
    }
  }
});

test('the same catalog registrations are named in the language of each sync settings request', async t => {
  const home=mkdtempSync(join(tmpdir(),'sync-catalog-titles-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  ensureStorageSpace(home,space);
  await withMolisWorkProjectCatalog({homeDirectory:home},()=>{});
  const registrations=[createPersonalCatalogRegistration,createPersonalEnablementRegistration].map(create =>
    create(home,space.spaceId,'alice',()=>{},withMolisWorkProjectCatalog));
  const service=new LocalPersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',registrations,
    authority:{assertCurrent(){},signal:new AbortController().signal,accessToken:async()=>'test'}},
    {home,check(){},available:()=>'',projectJournals:new Set()});
  t.after(()=>service.close());
  for (const lang of ['en','ja','zh'] as const) {
    const titles=['workbench.settings-sync.project-catalog','workbench.settings-sync.partition-enablement'].map(key=>readWorkbenchText(key,lang));
    const {status,data}=await settings(lang,async()=>service);
    assert.equal(status,200);
    for(const [index,registration] of registrations.entries()){
      const row=data.collections.find((r:{selection:{collection_id:string}})=>r.selection.collection_id===registration.selection.collection_id);
      assert.equal(row?.title,titles[index]);
    }
  }
});

test('the sync declaration requires protocol 1 and a nonempty list, without a 100 collection cap', async () => {
  const collections=Array.from({length:101},(_,index)=>({id:'c'+index,title:'List '+index,schema_version:1,requires:[]}));
  const sync={protocol_version:1,collections};
  assert.equal(parsePluginSyncDeclaration(sync).collections.length,101);
  for (const [input,key,reason] of [
    [{...sync,protocol_version:2},'workbench.sync-error.collection-count-invalid','sync.collection_count_invalid'],
    [{...sync,collections:[]},'workbench.sync-error.collection-count-invalid','sync.collection_count_invalid'],
    [{...sync,collections:[{...collections[0],title:''}]},'workbench.sync-error.collection-declaration-invalid','sync.collection_declaration_invalid'],
  ] as const) {
    for(const lang of ['zh','en','ja'] as const){
      const {status,data}=await settings(lang,async()=>{
        parsePluginSyncDeclaration(input);
        throw new Error('Expected the declaration to be refused');
      });
      assert.equal(status,409);
      assert.equal(data.details.reason,reason);
      assert.equal(data.error,readWorkbenchText(key,lang));
    }
  }
});

test('journal refusals expose a stable code with its own words in every settings language', async () => {
  for (const [reason, zh, en, ja] of [
    ["invalid", "同步日志记录格式无效。", "The sync journal record is invalid.", "同期履歴の記録形式が正しくありません。"],
    ["unsupported", "同步日志不支持此操作。", "The sync journal does not support this operation.", "同期履歴はこの操作に対応していません。"],
    ["scope", "这条同步记录不属于当前位置。", "This sync record belongs to a different location.", "この同期記録は別の場所に属しています。"],
    ["conflict", "同步记录已变更，请重新查看后再试。", "The sync record has changed. Review it and try again.", "同期記録が変更されました。内容を確認して再試行してください。"],
    ["dependencies", "正在等待关联记录同步。", "Waiting for related records to sync.", "関連する記録の同期を待っています。"],
    ["busy", "同步记录正在更改，请稍后再试。", "The sync record is being updated. Try again shortly.", "同期記録を更新中です。しばらくしてから再試行してください。"],
    ["limit", "同步记录过大，无法处理。", "The sync record is too large to process.", "同期記録が大きすぎるため処理できません。"],
    ["unavailable", "同步日志暂不可用。", "The sync journal is unavailable.", "現在、同期履歴を利用できません。"],
  ] as const) {
    const refusal = syncError(reason,'sync.apply_failed');
    assert.equal(refusal.code,'sync_journal.sync_' + reason);
    assert.equal(refusal.details?.reason,'sync.apply_failed');
    for (const [lang,words] of [['zh',zh],['en',en],['ja',ja]] as const) {
      // A saved failure can carry just the journal code, without its more specific live reason.
      const response=await settings(lang,async()=>{throw new ActionError(refusal.code,'private diagnostic', { text_key: "" });});
      assert.equal(response.status,409);
      assert.equal(response.data.error,words);
    }
  }
});
