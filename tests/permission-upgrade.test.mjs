import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync, writeFileSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

test('PERM-T03 old service -> new service, same Home, different processes',t=>{
  // Pin the writer to the pre-change service, independently of HEAD or the invoking branch.
  const baseline='535fb45516a7c8ead3e39a05e9bae25998de211d';
  const root=mkdtempSync(join(tmpdir(),'molis-perm-upgrade-')), home=join(root,'isolated-home');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(home,{mode:0o700});
  writeFileSync(join(root,'package.json'),'{"type":"module"}');
  symlinkSync(resolve('horizontal/permissions/node_modules'),join(root,'node_modules'),'dir');
  for(const stem of ['permission-service','permission-schema','permission-evaluate']){
    const file=stem+'.ts';
    writeFileSync(join(root,file),execFileSync('git',['show',baseline+':horizontal/permissions/src/'+file]));
  }
  const runner=join(root,'run.mjs');
  writeFileSync(runner,`
    import {registerHomeTables, withHomeDatabase, releaseHeldHomeSqlite} from '@molis-ai/molis-work-storage';
    const [mode,home,source]=process.argv.slice(2);
    const {createPermissionService}=await import(source+'/permission-service.'+(mode==='old'?'ts':'js'));
    const {PERMISSIONS_HOME_TABLES}=await import(source+'/permission-schema.'+(mode==='old'?'ts':'js'));
    registerHomeTables(PERMISSIONS_HOME_TABLES);
    const service=createPermissionService({
      host:{enabled:(subject)=>subject.kind!=='mcp',pathFloor:()=>undefined,holds:()=>false},
      database:work=>withHomeDatabase(home,PERMISSIONS_HOME_TABLES,l=>work(l.writer))});
    const scope={kind:'partition',partitionId:'p1'},caller={principal:{kind:'human',entry:'workbench'},project_id:'p1'};
    const subject={kind:'plugin',pluginUuid:'40b945a9-dae1-4560-a310-07a1620759c1'},subjectKey='plugin:'+subject.pluginUuid;
    if(mode==='old'){
      await service.recordActionGrant(caller,{scope,subjectKey,capability:'dir:read:stable',source:'os_picker'});
      await service.setDirectoryAccess(caller,'p1','stable','read-write');
      await service.setDirectoryAccess(caller,'p1','protected','read-only');
      await service.patchToggle(caller,{scope:{kind:'home'},subjectKey,capability:'local:files',enabled:false});
    }
    const check=(capability,effect)=>service.check({scope,subject,caller:{project_id:'p1',principal:{kind:'plugin',plugin_id:subject.pluginUuid}},capability,effect});
    const rows=(await service.listGrants({})).items;
    const result={rows,read:check('dir:read:stable','read'),write:check('dir:write:stable','local_write'),blocked:check('dir:write:protected','local_write')};
    releaseHeldHomeSqlite(home);
    console.log(JSON.stringify(result));
  `);
  function run(mode,src){return JSON.parse(execFileSync(process.execPath,['--import','tsx',runner,mode,home,pathToFileURL(src).href],{encoding:'utf8'}))}
  const old=run('old',root),now=run('new',resolve('horizontal/permissions/dist'));
  assert.equal(old.rows.length,4);
  assert.deepEqual(now.rows,old.rows);
  assert.deepEqual(now.read,old.read);
  assert.deepEqual(now.write,old.write);
  assert.deepEqual(now.blocked,old.blocked);
  assert.equal(now.read.verdict,'allow');
  assert.equal(now.write.verdict,'allow');
  assert.equal(now.blocked.verdict,'deny');
  assert.equal(now.rows.find(row=>row.capability==='local:files')?.effect,'deny');
});
