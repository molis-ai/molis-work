import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {ensureStorageSpace, teamStorageSpace, openReadOnlyHomeSqlite} from '@molis-ai/molis-work-storage';
import {teamPageDraft, recoverPageDrafts, TEAM_PAGE_DRAFT_STORE} from '../apps/local-host/dist/team-page-drafts.js';

test('T2 page drafts CAS within the authorized installation, recover only authored text, and disappear on submission',t=>{
  const home=mkdtempSync(join(tmpdir(),'team-page-drafts-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  ensureStorageSpace(home,teamStorageSpace('https://auth.test','work','t'));
  const owner={actor_id:LOCAL_PERSON_ACTOR_ID,plugin_id:'test',install_id:'install',project_id:'p'};
  const key='form-draft:record', value=JSON.stringify({at:'now',fields:{title:'first SHARED second',desc:'added quality',extra:'untouched'},original:{title:'SHARED',desc:'quality'}});
  assert.deepEqual(teamPageDraft(home,owner,{key,expected:null,value,typedFields:[{name:"title",base:"SHARED"},{name:"desc",base:"quality"}]}),{swapped:true});
  assert.deepEqual(teamPageDraft(home,owner,{key,expected:null,value:'clobber'}),{swapped:false});
  assert.deepEqual(teamPageDraft(home,owner,{key}),{value});
  assert.deepEqual(teamPageDraft(home,{...owner,install_id:'other'},{key}),{value:null});
  assert.throws(()=>teamPageDraft(home,{...owner,actor_id:'agent'},{key}),/当前团队页面/);
  teamPageDraft(home,owner,{key:'opaque',value:JSON.stringify({fromTeam:'no data copied'})});
  teamPageDraft(home,owner,{key:'raw',value:'new original',typedBase:'original'});
  const recovery=()=>{
    const db=openReadOnlyHomeSqlite(home,TEAM_PAGE_DRAFT_STORE);
    try{return recoverPageDrafts(db).map(draft=>draft.text).sort();}finally{db.close();}
  };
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
