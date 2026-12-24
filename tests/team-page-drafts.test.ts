import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import '@molis-ai/molis-work-app-local-host';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {ensureStorageSpace, homeSqlitePath, readSqliteStore, releaseHeldHomeSqlite, teamStorageSpace} from '@molis-ai/molis-work-storage';
import {teamPageDraft, recoverPageDrafts} from '../apps/local-host/dist/team-page-drafts.js';
import {pendingTeamDrafts} from '../apps/local-host/dist/team-spaces.js';
import {insertedText} from '../apps/local-host/dist/team-page-drafts.js';

test('T2 page drafts CAS within the authorized installation, recover only authored text, and disappear on submission',t=>{
  const home=mkdtempSync(join(tmpdir(),'team-page-drafts-'));
  t.after(()=>{releaseHeldHomeSqlite(home);rmSync(home,{recursive:true,force:true});});
  ensureStorageSpace(home,teamStorageSpace('https://auth.test','work','t'));
  const owner={actor_id:LOCAL_PERSON_ACTOR_ID,plugin_id:'test',install_id:'install',project_id:'p'};
  const key='form-draft:record', value=JSON.stringify({at:'now',fields:{title:'first SHARED second',desc:'added quality',extra:'untouched'},original:{title:'SHARED',desc:'quality'}});
  assert.deepEqual(teamPageDraft(home,owner,{key,expected:null,value,typedFields:[{name:"title",base:"SHARED"},{name:"desc",base:"quality"}]}),{swapped:true});
  assert.deepEqual(teamPageDraft(home,owner,{key,expected:null,value:'clobber'}),{swapped:false});
  assert.deepEqual(teamPageDraft(home,owner,{key}),{value});
  assert.deepEqual(teamPageDraft(home,{...owner,install_id:'other'},{key}),{value:null});
  assert.throws(()=>teamPageDraft(home,{...owner,actor_id:'agent'},{key}),{code:'actions.forbidden',text_key:'common.error.forbidden'});
  teamPageDraft(home,owner,{key:'opaque',value:JSON.stringify({fromTeam:'no data copied'})});
  teamPageDraft(home,owner,{key:'raw',value:'new original',typedBase:'original'});
  const recovery=()=>readSqliteStore(homeSqlitePath(home,'home'), db=>recoverPageDrafts(db).map(draft=>draft.text).sort());
  assert.deepEqual(recovery(),['added ','first  second','new ']);
  const next = JSON.stringify({fields:{title:'first SHARED second again',desc:'added quality today'}});
  assert.deepEqual(teamPageDraft(home,owner,{key,value:next,expected:value,typedFields:[
    {name:'title',base:'first SHARED second'},{name:'desc',base:'added quality'}]}),{swapped:true});
  assert.deepEqual(recovery(),['added  today','first  second again','new ']);
  const again=next.replace('today','today!');
  teamPageDraft(home,owner,{key,value:again,expected:next,typedFields:[{name:'desc',base:'added quality'}]});
  assert.deepEqual(recovery(),['added  today!','first  second again','new ']);
  teamPageDraft(home,owner,{key,expected:again,value:null});
  assert.deepEqual(recovery(),['new ']);
});

test('T7 recovery refuses a Home or database owned by another tenant', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-draft-ownership-')));
  const recipient = join(root, 'recipient'), foreign = join(root, 'foreign');
  t.after(() => {
    releaseHeldHomeSqlite(recipient);
    releaseHeldHomeSqlite(foreign);
    rmSync(root, { recursive: true, force: true });
  });
  const tenant = teamStorageSpace('https://auth.test', 'work', 'recipient');
  const otherTenant = teamStorageSpace('https://auth.test', 'work', 'foreign');
  ensureStorageSpace(recipient, tenant);
  ensureStorageSpace(foreign, otherTenant);
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: 'test', install_id: 'install', project_id: 'p' };
  teamPageDraft(recipient, owner, { key: 'note', value: 'my draft', typedBase: '' });
  teamPageDraft(foreign, owner, { key: 'note', value: 'other tenant pending draft', typedBase: '' });
  releaseHeldHomeSqlite(recipient);
  releaseHeldHomeSqlite(foreign);
  assert.deepEqual([...pendingTeamDrafts(recipient, tenant.spaceId)].map(draft => draft.text), ['my draft']);
  assert.throws(() => [...pendingTeamDrafts(foreign, tenant.spaceId)], /SPACE_OWNERSHIP_MISMATCH/);
  copyFileSync(homeSqlitePath(foreign, 'home'), homeSqlitePath(recipient, 'home'));
  assert.throws(() => [...pendingTeamDrafts(recipient, tenant.spaceId)], /SPACE_OWNERSHIP_MISMATCH/);
  assert.deepEqual([...pendingTeamDrafts(foreign, otherTenant.spaceId)].map(draft => draft.text), ['other tenant pending draft']);
});

test("every window's new conversation is recovered: its messages whole, its draft without what the team's page filled in", t => {
  const home = mkdtempSync(join(tmpdir(), 'team-held-drafts-'));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  ensureStorageSpace(home, teamStorageSpace('https://auth.test', 'work', 'held'));
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: 'assistant', install_id: 'install', project_id: 'p' };
  teamPageDraft(home, owner, { key: 'molis.assistant.new-drafts', value: JSON.stringify([
    { id: 'zero', text: 'next words', from: 'a', draft: true, base: '' }, { id: 'one', text: '  first\n\nkept ', from: 'a' }, { id: 'two', text: 'second', from: 'b' },
    { id: 'three', text: 'Team text: my part', from: 'b', draft: true, base: 'Team text: ' }, { id: 'four', text: 'Only team text', from: 'c', draft: true },
  ]) });
  const recovered = readSqliteStore(homeSqlitePath(home, 'home'), db => recoverPageDrafts(db));
  assert.deepEqual(recovered.map(draft => draft.text), ['next words', '  first\n\nkept ', 'second', 'my part']);
  assert.equal(new Set(recovered.map(draft => draft.key)).size, 4);
});

test('recovered text keeps a mid-sentence edit whole, in any language, never a few of its letters', () => {
  for (const [next, previous, typed] of [
    ['Deploy on Tuesday after review.', 'Deploy on Monday.', 'Tuesday after review'],
    ['火曜日のレビュー後にデプロイする。', '月曜日にデプロイする。', '火曜日のレビュー後'],
    ['周二评审后再发布。', '周一发布。', '评审后再'],
  ]) {
    const kept = insertedText(next, previous);
    assert.ok(kept.includes(typed), `${JSON.stringify(kept)} keeps ${typed}`);
  }
  assert.equal(insertedText('same', 'same'), '');
});

test('draft recovery uses whole words in the final text, including internal and edge insertions', () => {
  for (const [base, next, expected] of [
    ['Ship Monday at noon', 'Ship Tuesday at noon', 'Tuesday'],
    ['Meet Monday', 'Meet Wednesday', 'Wednesday'],
    ['color', 'colour', 'colour'],
    ['book', 'books', 'books'],
    ['work', 'rework', 'rework'],
    ['🌿 Color pending', '🌿 Colour pending', 'Colour'],
    ['Ship Monday at noon in color.', 'Ship Tuesday at noon in colour.', 'Tuesdaycolour'],
    ['plan a workshop', 'work a shift', 'workshift'],
    ['🌿book', '🌱book', '🌱'],
    ['Shared words', '+Shared words!', '+!'],
    ['Shared words', 'Shared', ''],
    ['shared', 'shared', ''],
  ] as const) assert.equal(insertedText(next, base), expected, next);
});

test('room drafts isolate opaque operations, update only surviving author spans and acknowledge one id',t=>{
  const home=mkdtempSync(join(tmpdir(),'team-room-drafts-'));
  t.after(()=>{releaseHeldHomeSqlite(home);rmSync(home,{recursive:true,force:true});});
  ensureStorageSpace(home,teamStorageSpace('https://auth.test','work','t'));
  const owner={actor_id:LOCAL_PERSON_ACTOR_ID,plugin_id:'external',install_id:'v1',project_id:'p',realtime:true};
  const read={key:'document',room:true};
  const save=(update:unknown)=>teamPageDraft(home,owner,{...read,value:JSON.stringify(update)});
  const operation=(id:string)=>({id,type:'op',ai:false,value:{private:'shared quote'}});
  const first=crypto.randomUUID(), second=crypto.randomUUID();
  const edits=(id:string,from:number,text:string)=>({id,spans:[{field:'body',from,text}]});
  const recovery=()=>readSqliteStore(homeSqlitePath(home,'home'), db=>recoverPageDrafts(db).map(draft=>draft.text));
  assert.throws(()=>teamPageDraft(home,{...owner,realtime:false},read), {code:"actions.input_invalid"});
  save({append:operation(first),edits:[edits(first,3,'甲撤销')]});
  save({append:operation(second),edits:[edits(first,3,'甲'),edits(second,4,'乙')]});
  assert.deepEqual(recovery(),['甲乙']);
  const readValue = (answer: ReturnType<typeof teamPageDraft>) => {
    assert.ok("value" in answer);
    return answer.value;
  };
  assert.deepEqual(JSON.parse(String(readValue(teamPageDraft(home,{...owner,install_id:'v2'},read)))),[]);
  save({ack:first});
  save({ack:first});
  assert.deepEqual(recovery(),['乙']);
  assert.deepEqual(JSON.parse(String(readValue(teamPageDraft(home,owner,read)))).map((row:{op:{id:string}})=>row.op.id),[second]);
  const bot=crypto.randomUUID();
  assert.throws(()=>save({append:{...operation(bot),ai:true},edits:[edits(bot,3,'AI')]}), {code:'actions.input_invalid'});
  save({ack:second});
  assert.deepEqual(recovery(),[]);
});
