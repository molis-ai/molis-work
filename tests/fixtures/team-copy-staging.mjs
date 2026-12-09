import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {existingPartitionPluginHost,partitionPluginScope} from '@molis-ai/molis-work-app-local-host';
import {artifactOriginalPath} from '@molis-ai/molis-work-module-artifacts';
import {pagesManifest} from '@molis-ai/molis-work-plugin-pages';
import {todoManifest} from '@molis-ai/molis-work-plugin-todo';
import {goalsManifest} from '@molis-ai/molis-work-plugin-goals';
import {goalEntryActions} from '@molis-ai/molis-work-plugin-goals/contract';
import {bindActionClient} from '@molis-ai/molis-work-contracts/platform/actions';

export async function assertFreshEditorReady(host,ref,project){
  const caller=await host.localPersonContext(ref);
  const actions=bindActionClient(host.actionClient(ref),()=>caller);
  const snapshot=await actions.invoke(goalEntryActions.snapshot,{});
  assert.equal(snapshot.board.project_id,project.project_id);
  assert.deepEqual(snapshot.goals,[]);
  const db=new DatabaseSync(project.database_path,{readOnly:true});
  try{
    const guards=db.prepare("SELECT tbl_name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'team_exclude_*'").all();
    assert.ok(guards.length>0);
    for(const {tbl_name} of guards){
      assert.match(tbl_name,/^[a-z][a-z0-9_]*_replica_changes$/);
      assert.equal(db.prepare('SELECT count(*) AS n FROM "'+tbl_name+'"').get().n,0);
    }
  }finally{db.close();}
}

export function stageState(home,id){
  const db=new DatabaseSync(join(home,'team-project-copies.db'),{readOnly:true});
  try{return db.prepare('SELECT value,restored FROM team_copy_items WHERE journal=? AND key=?').get('team_copy',JSON.stringify([id]));}
  finally{db.close();}
}

export function assertColdCopy(home,id,digest){
  const row=stageState(home,id);
  assert.ok(row,'a pending copy must have reached the receiver');
  assert.equal(row.restored,0);
  const envelope=JSON.parse(row.value);
  assert.ok(envelope.entries.some(e=>e.owner===pagesManifest.plugin_uuid));
  assert.ok(envelope.originals.some(file=>file.digest===digest));
  assert.equal(existsSync(artifactOriginalPath(home,id,digest)),false);
  for(const manifest of [goalsManifest,pagesManifest,todoManifest]){
    const port=existingPartitionPluginHost(home)?.copyOwner(manifest.plugin_uuid);
    assert.equal(port?.record()?.grants.includes('storage:private')??false,false);
    if(manifest.databases?.partition)assert.equal(existsSync(partitionPluginScope(home,id,manifest.plugin_uuid,'check').libraryPath()),false);
  }
}

export async function awaitCopyRestore(home,id){
  const end=performance.now()+20000;
  do{if(stageState(home,id)?.restored===1)return;await delay(100);}while(performance.now()<end);
  assert.fail('locally enabled project copy did not restore automatically');
}
