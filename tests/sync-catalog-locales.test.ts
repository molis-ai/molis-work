import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {syncError} from '@molis-ai/molis-work-sync-journal';
import {ActionError} from '@molis-ai/molis-work-contracts/platform/actions';
import { createPersonalCatalogRegistration, createPersonalEnablementRegistration, LocalPersonalSync, serveSpaceSync } from '@molis-ai/molis-work-app-local-host/testing';
import { runWithLocale } from '@molis-ai/molis-work-host-base';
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
  for (const [code, zh, en, ja] of [
    ['catalog.sync_enablement_invalid','启用记录格式无效','enablement record is invalid','有効化記録の形式'],
    ['catalog.sync_enablement_scope','启用记录的标识无效','invalid ID','記録の識別子'],
    ['catalog.sync_enablement_waiting','等待项目列表同步','Waiting for the project list to sync','一覧の同期を待っています'],
    ['catalog.sync_enablement_unavailable','插件启用清单暂不可用','enabled plugin list is unavailable','プラグインの一覧を利用できません'],
    ['catalog.sync_catalog_unavailable','暂时无法更新项目列表','project catalog is unavailable','プロジェクト一覧を利用できません'],
    ['catalog.sync_project_scope','项目资料不属于当前个人空间。','The project data does not belong to this Personal Space.','プロジェクトのデータはこの個人スペースに属していません。'],
  ] as const) {
    for (const [lang, words] of [['zh',zh],['en',en],['ja',ja]] as const) {
      const {status,data} = await settings(lang, async () => {throw new ActionError(code,'private diagnostic', { text_key: "" });});
      assert.equal(status,409);
      assert.equal(data.code,code);
      assert.ok(data.error.includes(words), data.error);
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
  for (const [lang,project,plugins] of [['en','Project details','Enabled plugins by space'],['ja','プロジェクト情報','各スペースで有効なプラグイン'],['zh','项目信息','各空间启用的插件']] as const) {
    const {status,data}=await settings(lang,async()=>service);
    assert.equal(status,200);
    for(const [index,registration] of registrations.entries()){
      const row=data.collections.find((r:{selection:{collection_id:string}})=>r.selection.collection_id===registration.selection.collection_id);
      assert.equal(row?.title,[project,plugins][index]);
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
