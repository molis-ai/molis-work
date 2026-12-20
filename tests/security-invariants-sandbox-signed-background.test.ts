import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { backgroundRig, signedBackgroundPackage, BACKGROUND_PERMISSIONS } from './fixtures/signed-background.js';
import { sandboxTimeout } from './fixtures/installed-package-host.js';

// RAC-2871..RAC-2877 (S-67): a signed code package installed into a project keeps its jobs in its own partition library and runs them with
// `services.background` from its ExtensionHost worker. A run is accepted only inside the package's concurrent launcher, holds the launcher's
// authority, and ends — writing nothing more — when it is cancelled, its caller's authority is withdrawn, the installation is disabled,
// regranted, replaced or uninstalled, or its project is deleted. What a job reports after a restart is the plugin's own: the platform never
// replays a run or marks one failed. The Host client's refusals one by one are tests/security-invariants-sandbox-background.test.ts.

type Job = {job_id:string;state:string;last_state:string;execution_id:string;cancelled:boolean};

test('RAC2871 RAC2877 a signed launcher returns a persistent job, its run may finish before the acceptance write, and the conditional acceptance keeps done', sandboxTimeout,async t=>{
  const r=await backgroundRig(t),pkg=signedBackgroundPackage(),signed=JSON.stringify(pkg.payload.manifest);
  await r.install(pkg);
  const answer=await r.launch('race','race') as Job;
  assert.equal(answer.state,'done');assert.equal(answer.job_id,'race');assert.notEqual(answer.execution_id,answer.job_id);assert.ok(answer.execution_id.length>8);
  assert.equal((await r.status('race')).state,'done');
  const proof=await r.inspect();assert.equal(proof.results.length,2);assert.deepEqual(proof.starts,['race'],'the run started once');
  assert.equal(JSON.stringify(pkg.payload.manifest),signed,'installing never rewrites the signed Manifest');
  await r.reopen();await r.launch('fresh');await r.until(async()=> (await r.status('fresh')).state==='done');
});

test('RAC2871 RAC2872 RAC2876 a quick query stays responsive during a run, the launcher refuses before pending without a permission its run needs, and restart reports only confirmed business state', sandboxTimeout,async t=>{
  const r=await backgroundRig(t);await r.install(signedBackgroundPackage());
  await assert.rejects(r.launch('no-caller','fast',r.caller({permissions:BACKGROUND_PERMISSIONS.filter(permission=>permission!=='owner-files:write')})), { code: "actions.forbidden" });
  assert.deepEqual(r.read('SELECT * FROM jobs'),[]);
  const run=await r.launch('waiting','hold') as Job;
  await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='waiting'")[0]?.state==='running');
  const started=Date.now();await r.call('list',{});assert.ok(Date.now()-started<3000,'a query answers while a run waits');
  const pending=await r.launch('pending','pending') as Job;assert.equal(pending.state,'pending');
  assert.equal((await r.status('waiting')).state,'待核对');assert.equal((await r.status('waiting')).last_state,'running');
  await r.reopen();
  for(const [id,last] of [['waiting','running'],['pending','pending']]){
    const status=await r.status(id!);assert.equal(status.state,'待核对');assert.equal(status.last_state,last);
  }
  assert.equal((await r.call('cancel',{job_id:'waiting',execution_id:run.execution_id}) as Job).cancelled,false,'a run does not survive a restart');
  assert.equal(r.read('SELECT * FROM results').length,0,'no run was replayed or marked failed');
  await r.call('release',{job_id:'waiting'});await r.call('release',{job_id:'pending'});
  await r.launch('done');await r.until(async()=> (await r.status('done')).state==='done');await r.reopen();assert.equal((await r.status('done')).state,'done');
  assert.deepEqual((await r.inspect()).starts,['waiting','done'],'after the restart and the releases, the old running and pending jobs never started again');
  assert.deepEqual(r.read("SELECT job_id, runs FROM jobs WHERE job_id IN ('waiting','pending') ORDER BY job_id").map(row=>({...row})),
    [{job_id:'pending',runs:0},{job_id:'waiting',runs:1}]);
  assert.equal(r.read("SELECT * FROM results WHERE id LIKE 'waiting:%' OR id LIKE 'pending:%'").length,0);
  assert.equal(r.read("SELECT * FROM jobs WHERE state='failed'").length,0);
});

test('RAC2873 an installed query cannot start a background run', sandboxTimeout,async t=>{
  const r=await backgroundRig(t);await r.install(signedBackgroundPackage());
  assert.equal(await r.call('queryStart',{job_id:'query'}),'plugin.background_undeclared');
  assert.deepEqual((await r.inspect()).starts,[]);assert.equal(r.read('SELECT * FROM results').length,0);
});

test('RAC2872 RAC2874 repeated enable keeps Runtime grant admission, and regrant restores the same signed package', sandboxTimeout,async t=>{
  const r=await backgroundRig(t);await r.install(signedBackgroundPackage());await r.set('owner-files:write',false);
  // A project's enable applies to a stopped installation only: a second one is refused and leaves the running one as it was.
  await r.control('disable');await r.control('enable');await assert.rejects(r.control('enable'), { code: "plugin.state_invalid" });await assert.rejects(r.launch('grant-denied'), { code: "actions.plugin_permission" });
  assert.deepEqual(r.read('SELECT * FROM jobs'),[],'the grant refusal precedes pending even after a repeated enable');
  await r.set('owner-files:write',true);await r.launch('regranted');await r.until(async()=> (await r.status('regranted')).state==='done');
});

test('RAC2874 RAC2876 deleting the project and a fresh installation generation stop background runs without replaying their persistent jobs', sandboxTimeout,async t=>{
  const r=await backgroundRig(t),pkg=signedBackgroundPackage();await r.install(pkg);
  const project=await r.project('Background deletion');await r.install(pkg,project);
  await r.launch('project','hold',r.caller({project_id:project.project_id}),project);
  await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='project'",[],project)[0]?.state==='running');
  const library=r.dbPath(project);await r.deleteProject(project.project_id);
  await r.until(()=>!existsSync(library));
  await new Promise(resolve=>setTimeout(resolve,300));assert.equal(existsSync(library),false,'the run that was held wrote nothing back after its project was deleted');
  const run=await r.launch('generation','hold') as Job;await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='generation'")[0]?.state==='running');
  const generation=(await r.installation()).installation_generation;
  await r.control('uninstall',true);await r.install(pkg);
  assert.notEqual((await r.installation()).installation_generation,generation);
  assert.equal((await r.call('cancel',{job_id:'generation',execution_id:run.execution_id}) as Job).cancelled,false);
  await r.call('release',{job_id:'generation'});
  await r.launch('independent');await r.until(async()=> (await r.status('independent')).state==='done');
  assert.equal((await r.status('generation')).state,'待核对');
  assert.equal(r.read("SELECT * FROM results WHERE id LIKE 'generation:%'").length,0,'the run of the earlier generation wrote nothing after it was replaced');
  assert.deepEqual((await r.inspect()).starts,['generation','independent']);
});

test('RAC2874 cancellation, grant withdrawal and disable stop runs without late records; the next explicitly authorized run starts afresh', sandboxTimeout,async t=>{
  const r=await backgroundRig(t);await r.install(signedBackgroundPackage());
  const first=await r.launch('cancel','hold') as Job;await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='cancel'")[0]?.state==='running');
  assert.equal((await r.call('cancel',{job_id:'cancel',execution_id:first.execution_id}) as Job).cancelled,true);
  assert.equal((await r.call('cancel',{job_id:'cancel',execution_id:first.execution_id}) as Job).cancelled,false,'a cancelled run is gone');
  await r.call('release',{job_id:'cancel'});
  await r.launch('revoke','hold');await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='revoke'")[0]?.state==='running');
  await r.set('owner-files:write',false);await r.call('release',{job_id:'revoke'});await r.set('owner-files:write',true);
  // Regrant before the worker resumes. Only a newly launched job may use this new grant.
  await r.launch('regrant','hold');await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='regrant'")[0]?.state==='running');
  await r.set('owner-files:write',false);await r.set('owner-files:write',true);await r.call('release',{job_id:'regrant'});
  await r.launch('disable','hold');await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='disable'")[0]?.state==='running');
  await r.control('disable');await r.control('enable');await r.call('release',{job_id:'disable'});
  await r.launch('new');await r.until(async()=> (await r.status('new')).state==='done');
  assert.deepEqual(r.read("SELECT id FROM results ORDER BY id").map(row=>row.id),['new:a','new:b'],'only the run that was let finish wrote');
  assert.equal(r.read("SELECT * FROM jobs WHERE state='failed'").length,0);
  for(const id of ['cancel','revoke','regrant','disable']) {
    assert.equal((await r.status(id)).state,'待核对');
    assert.equal(existsSync(await r.ownerFile(id+'.txt')),false);
  }
  assert.equal(readFileSync(await r.ownerFile('new.txt'),'utf8'),'done');
});

test('RAC2874 a grant switched off and straight back on ends the run at the withdrawal, and giving it back never lets that run write', sandboxTimeout,async t=>{
  const r=await backgroundRig(t);await r.install(signedBackgroundPackage());
  await r.launch('flicker','hold');await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='flicker'")[0]?.state==='running');
  await r.set('owner-files:write',false);await r.set('owner-files:write',true);
  await r.until(async()=> (await r.inspect()).running===0);
  await r.call('release',{job_id:'flicker'});
  await r.launch('after');await r.until(async()=> (await r.status('after')).state==='done');
  assert.deepEqual(r.read("SELECT id FROM results ORDER BY id").map(row=>row.id),['after:a','after:b'],'the withdrawn run wrote nothing, even with the grant back');
  assert.equal((await r.status('flicker')).state,'待核对');
});

test('RAC2874 cancelling one run or withdrawing its caller\'s authority leaves another executing run alone and permits the next', sandboxTimeout,async t=>{
  for(const reason of ['cancel','caller-authority'] as const)await t.test(reason,async s=>{
    const r=await backgroundRig(s);await r.install(signedBackgroundPackage());
    let authorized=true;const who=r.caller({assert_authority_current(){if(!authorized)throw new ActionError('actions.forbidden','Only B lost its retained caller authority', { text_key: "" })}});
    await r.launch('A','hold');await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='A'")[0]?.state==='running');
    const b=await r.launch('B','hold',who) as Job;await r.until(()=>r.read("SELECT state FROM jobs WHERE job_id='B'")[0]?.state==='running');
    if(reason==='cancel')assert.equal((await r.call('cancel',{job_id:'B',execution_id:b.execution_id}) as Job).cancelled,true);
    else authorized=false;
    await r.call('release',{job_id:'B'});await r.until(async()=> (await r.inspect()).running===1);
    await r.call('release',{job_id:'A'});await r.until(async()=> (await r.status('A')).state==='done');
    assert.equal(r.read("SELECT * FROM results WHERE id LIKE 'A:%'").length,2);assert.equal(r.read("SELECT * FROM results WHERE id LIKE 'B:%'").length,0);
    assert.equal((await r.status('B')).state,'待核对');
    await r.launch('C');await r.until(async()=> (await r.status('C')).state==='done');
    assert.deepEqual((await r.inspect()).starts,['A','B','C']);assert.equal(r.read("SELECT * FROM jobs WHERE state='failed'").length,0);
  });
});

test('RAC2875 a run whose COMMIT fails rolls back all of that transaction and leaves the job for the plugin to report', sandboxTimeout,async t=>{
  const r=await backgroundRig(t);await r.install(signedBackgroundPackage());
  await r.launch('fail','commit-fail');await r.until(async()=> (await r.inspect()).running===0);
  assert.equal(r.read("SELECT * FROM results WHERE id LIKE 'fail:%'").length,0,'neither row of the failed transaction was kept');
  const status=await r.status('fail');assert.equal(status.state,'待核对');assert.equal(status.last_state,'running');
  assert.equal(r.read("SELECT * FROM jobs WHERE state='failed'").length,0,'the platform marks nothing failed');
  await r.launch('after');await r.until(async()=> (await r.status('after')).state==='done');
});

test('RAC2877 a run reaches the partition library, storage and owner files; keep and reinstall preserve them, and discard removes owner files and the plugin-owned partition library', sandboxTimeout,async t=>{
  const r=await backgroundRig(t),pkg=signedBackgroundPackage();
  const installed=await r.install(pkg);assert.equal(installed.preview.runtime_scope,'project');
  await r.launch('files');await r.until(async()=> (await r.status('files')).state==='done');
  const file=await r.ownerFile('files.txt');assert.equal(readFileSync(file,'utf8'),'done');
  await r.control('uninstall',true);await r.install(pkg);assert.equal((await r.status('files')).state,'done');
  assert.equal(readFileSync(file,'utf8'),'done');await r.control('uninstall',false);assert.equal(existsSync(file),false);
  // Discarding the data takes the plugin's own partition library with it (BL-915 A, B27-UN-02): the reinstall starts from an empty one.
  await r.install(pkg);assert.equal((await r.status('files')).state,'missing');
});
