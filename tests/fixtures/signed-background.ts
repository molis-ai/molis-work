import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from '@molis-ai/molis-work-contracts/platform/actions';
import { SANDBOX_PACKAGE_FILES, type PluginDefinition, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxOperationContract, SandboxPluginContract, SandboxSchema } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { effectsFromContract, sandboxPluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import type { ProjectPluginInstalledView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import type { SurfaceInstallationRef } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import { pluginInstallActions } from '@molis-ai/molis-work-app-local-host';
import { fixture, operate, operationsOf, person, ref } from './home-sandbox.js';
import { newPublisher, signedPackage } from './sandbox-package.js';
import { projectInstallation } from './signed-package-host.js';
import { serveTestHost, type TestProject } from './test-home.js';
import { partitionInstallation } from './home-runtime.js';
import { setInstallGrant } from './runtime-grants.js';

export const BACKGROUND_ID = '4dbb4476-dd90-443e-b89d-a4263be9ddf3';
export const BACKGROUND_PERMISSIONS = ['storage:private', 'owner-files:read', 'owner-files:write', 'connections:use', 'materials:read', 'fixture:write'];
const state: SandboxSchema = { type: 'string', enum: ['pending', 'accepted', 'running', 'done', 'failed', '待核对', 'missing'] };
const object = (properties: Record<string, SandboxSchema>, required = Object.keys(properties)): SandboxSchema => ({ type: 'object', properties, required });
const text: SandboxSchema = { type: 'string' }, jobInput = object({ job_id: text });
const jobOutput = object({ job_id: text, state, last_state: text, execution_id: text, cancelled: { type: 'boolean' } });
const example = { job_id: 'example', state: 'pending', last_state: 'pending', execution_id: '', cancelled: false };
const metadata = { status: 'job.status', id: 'job_id', input: 'job_id', state: 'state', done: ['done'], failed: ['failed'] };
const schema = `CREATE TABLE jobs(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, execution_id TEXT NOT NULL DEFAULT '', pid INTEGER); CREATE TABLE parents(id INTEGER PRIMARY KEY); CREATE TABLE results(id TEXT PRIMARY KEY, text TEXT NOT NULL, parent INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED);`;

const BODY = `const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function row(sdk, id, confirmed = false, cancelled = false) {
  const [r] = await sdk.database.all('SELECT * FROM jobs WHERE job_id=?', [id]);
  if (!r) return {job_id:id,state:'missing',last_state:'missing',execution_id:'',cancelled};
  return {job_id:id,state:confirmed || ['done','failed'].includes(r.state) ? r.state : '待核对',last_state:r.state,execution_id:r.execution_id,cancelled};
}
export const operations = {
  'notes.list': async (_input,sdk) => [{id:String(process.pid),text:JSON.stringify(await sdk.database.all('SELECT * FROM jobs ORDER BY job_id'))}],
  'notes.add': async (input,sdk) => {
    const cmd=JSON.parse(input.text);
    await sdk.database.transaction([{sql:'INSERT INTO jobs(job_id,state) VALUES (?,?)',parameters:[cmd.job_id,'pending']}]);
    if(cmd.mode==='pending') return row(sdk,cmd.job_id,true);
    const answer=cmd.mode==='model-hold' ? (await sdk.model.complete({prompt_id:'summary',data:cmd.job_id})).text : undefined;
    const execution_id=await sdk.background.start(cmd.target ?? 'job.work',cmd.bad_input ?? {job_id:cmd.job_id,mode:cmd.mode ?? 'fast',...(answer===undefined?{}:{model_text:answer})});
    // BG-2: acceptance is one atomic conditional update, never a read followed by an unconditional accepted write.
    await sdk.database.transaction([{sql:"UPDATE jobs SET state=CASE WHEN state='pending' THEN 'accepted' ELSE state END, execution_id=? WHERE job_id=?",parameters:[execution_id,cmd.job_id]}]);
    return row(sdk,cmd.job_id,true);
  },
  'job.status': async (input,sdk) => row(sdk,input.job_id),
  'job.cancel': async (input,sdk) => row(sdk,input.job_id,false,await sdk.background.cancel(input.execution_id)),
  'job.cancel.other': async (input,sdk) => row(sdk,input.job_id,false,await sdk.background.cancel(input.execution_id)),
  'job.release': async (input,sdk) => {await sdk.storage.set('release:'+input.job_id,true);return true},
  'job.inspect': async (_input,sdk) => JSON.stringify({jobs:await sdk.database.all('SELECT * FROM jobs ORDER BY job_id'),results:await sdk.database.all('SELECT * FROM results ORDER BY id'),pid:process.pid}),
  'job.query-start': async (input,sdk) => {try {await sdk.background.start('job.work',{job_id:input.job_id,mode:'fast'});return 'unexpected'} catch(error) {return error.code}},
  'job.query-cancel': async (input,sdk) => {try {return String(await sdk.background.cancel(input.execution_id))} catch(error) {return error.code}},
  'job.work': async (input,sdk) => {
    await sdk.database.transaction([{sql:"UPDATE jobs SET state='running',pid=? WHERE job_id=?",parameters:[process.pid,input.job_id]}]);
    if(input.mode==='forge') throw Object.assign(new Error('untrusted worker outcome'),{outcome:'unknown'});
    if(input.mode==='hold'||input.mode==='model-hold') while(await sdk.storage.get('release:'+input.job_id)===null) await wait(100);
    if(input.mode==='dependency') await sdk.capability.call('fixture.bgwait',input.job_id);
    const statements=[{sql:'INSERT INTO results(id,text) VALUES (?,?)',parameters:[input.job_id+':a',input.model_text ?? 'first']}];
    statements.push(input.mode==='commit-fail' ? {sql:'INSERT INTO results(id,text,parent) VALUES (?,?,42)',parameters:[input.job_id+':b','second']} : {sql:'INSERT INTO results(id,text) VALUES (?,?)',parameters:[input.job_id+':b','second']});
    await sdk.database.transaction(statements);
    await sdk.ownerFiles.write([{op:'write',path:'data/'+input.job_id+'.txt',data_base64:'ZG9uZQ==',mode:'create'}]);
    if(['https','https-catch','https-write-catch','https-denied'].includes(input.mode)) {
      const write=input.mode==='https-write-catch';
      try {await sdk.connections.request('github',{url:input.mode==='https-denied'?'https://outside.t398.example/':'https://api.github.com/user',method:write?'POST':'GET',...(write?{body:'{}'}:{})})}
      catch(error){if(!['https-catch','https-write-catch'].includes(input.mode))throw error;try{await sdk.database.transaction([{sql:"UPDATE jobs SET state='failed' WHERE job_id=?",parameters:[input.job_id]}])}catch(refused){return true}return true}
    }
    if(input.mode==='materials') {const material=await sdk.materials.readDocuments([{file_name:'result.txt',data_base64:'QmFja2dyb3VuZCBtYXRlcmlhbCB3b3Jrcy4='}]);await sdk.database.transaction([{sql:'INSERT INTO results(id,text) VALUES (?,?)',parameters:[input.job_id+':material',JSON.stringify(material)]}]);}
    await sdk.database.transaction([{sql:"UPDATE jobs SET state='done' WHERE job_id=?",parameters:[input.job_id]}]);
    return true;
  },
};`;

export function signedBackgroundPackage(publisher = newPublisher(), options: { dependency?: boolean; statusDependency?: boolean; model?: boolean; version?: string; id?: string } = {}) {
  return signedPackage(publisher, (files, manifest) => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    const read = contract.operations[0]!, launch = contract.operations[1]!;
    read.effects = { database: ['read'] };
    launch.output = jobOutput; launch.examples = [{ input: { text: '{"job_id":"example"}' }, output: example }];
    launch.effects = { database: ['read', 'write'], background: ['job.work'],...(options.model?{model:['invoke']}: {}) }; launch.background_job = metadata;
    const op = (id: string, kind: 'command' | 'query', input: SandboxSchema, output: SandboxSchema, effects: SandboxOperationContract['effects'], sample: unknown): SandboxOperationContract =>
      ({ id, kind, ...(kind === 'command' ? { effect: 'local_write' as const } : {}), input, output, effects, errors: [], examples: [sample as SandboxOperationContract['examples'][number]] });
    contract.operations.push(
      op('job.status','query',jobInput,jobOutput,{database:['read'],...(options.statusDependency?{capabilities:['fixture.bgwait']}: {})},{input:{job_id:'example'},output:example}),
      ...['job.cancel','job.cancel.other'].map(id => ({...op(id,'command',object({job_id:text,execution_id:text}),jobOutput,
        {database:['read'],background:['job.work'],...(id.endsWith('other') && options.dependency ? {capabilities:['fixture.bgwait']} : {})},
        {input:{job_id:'example',execution_id:'handle'},output:example}),background_job:metadata})),
      op('job.release','command',jobInput,{type:'boolean'},{storage:['write']},{input:{job_id:'example'},output:true}),
      op('job.inspect','query',object({}),text,{database:['read']},{input:{},output:'{}'}),
      op('job.query-start','query',jobInput,text,{}, {input:{job_id:'example'},output:'sandbox.not_authorized'}),
      op('job.query-cancel','query',object({execution_id:text}),text,{}, {input:{execution_id:'handle'},output:'sandbox.not_authorized'}),
      op('job.work','command',object({job_id:text,mode:text,model_text:text},['job_id','mode']),{type:'boolean'}, {storage:['read'],database:['read','write'],ownerFiles:['write'],connections:['github'],materials:['read'],
        ...(options.dependency ? {capabilities:['fixture.bgwait']} : {})}, {input:{job_id:'example',mode:'fast'},output:true}),
    );
    Object.assign(manifest, sandboxPluginManifest({ pluginId: manifest.plugin_uuid, version: manifest.version, name: manifest.name, publisher: manifest.publisher, presentation: false,
      upgradesFrom:['1.0.0'], effects:effectsFromContract(contract),contract, partitionDatabase:{version:1,schema},ownerFiles:[{name:'data',kind:'directory'}],
      connections:{slots:[{slot_id:'github',service_id:'github',reason:'读取已绑定的测试账号'}]} }));
    files[SANDBOX_PACKAGE_FILES.contract]=JSON.stringify(contract); files[SANDBOX_PACKAGE_FILES.entrypoint]=BODY;
    if(options.model) files[SANDBOX_PACKAGE_FILES.prompts]=JSON.stringify([{id:'summary',title:'Controlled answer',purpose:'Hold one controlled provider result',body:'Return the controlled answer.'}]);
  }, {pluginId:options.id ?? BACKGROUND_ID,version:options.version});
}

/**
 * Batch 109-3: the signed background package is installed into a project through that project's own doors, so it runs in that partition and keeps
 * its jobs in the partition's own library (`<partition root>/libraries/<store>.db`); its owner files are `<partition root>/plugin-files/<installation>/`.
 */
export async function backgroundRig(t: TestContext, options: { dependencies?: PluginDefinition[] } = {}) {
  const h = await fixture(t,{pluginFixtures:options.dependencies ? {project:options.dependencies}:undefined});
  let served = await serveTestHost(null,{home:h.home,host:h.host}); t.after(()=>served.close());
  const main = await served.createProject('Background jobs');
  const client = (project: TestProject = main) => h.host.actionClient(project.reference);
  const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:main.project_id,audience:'user', principal: { kind: "human", entry: "workbench" },permissions:BACKGROUND_PERMISSIONS,...extra});
  const install = async (bundle: PluginPackageBundle, project: TestProject = main) => {
    const preview = await client(project).invoke(person(project.project_id),ref(pluginInstallActions.preview),{bundle}) as {preview_id:string;runtime_scope:string};
    const installed = await client(project).invoke(person(project.project_id),ref(pluginInstallActions.confirm),{preview_id:preview.preview_id,consent:true,pin_label:'Background publisher'});
    return {preview,installed};
  };
  /** The installation as the project's 插件 list shows it. */
  const installation = async (project: TestProject = main) =>
    ((await client(project).invoke(person(project.project_id),ref(pluginInstallActions.installed),{})) as {plugins:ProjectPluginInstalledView[]}).plugins.find(plugin=>plugin.plugin_id===BACKGROUND_ID)!;
  const base = `/projects/${main.project_id}/api/plugin-trust`;
  // An uninstall names the row's installation and an enable the row it showed, as the project's 插件 page does (BL-915, SCS-08).
  const control = async (action: string, keep_data?: boolean) => {
    const target = (await served.web.get<{plugins:Array<{plugin_id:string;uninstall_target?:Omit<SurfaceInstallationRef,'scope'>}>}>(base+'/overview')).plugins.find(row=>row.plugin_id===BACKGROUND_ID)?.uninstall_target;
    return served.web.post(`${base}/installed/${action}`,{plugin_id:BACKGROUND_ID,...(keep_data===undefined?{}:{keep_data}),
      ...(action==='uninstall'&&target?{target}:{}),...(action==='enable'&&target?{expected_installation:projectInstallation(target)}:{})});
  };
  /** One permission taken from or given back to the installation through the Runtime's own grant(): installing granted every declared one. */
  const set = async (permission: string,granted: boolean) => {const {platform,install}=await partitionInstallation(h.host,main,BACKGROUND_ID);await setInstallGrant(platform.runtime,install.install_id,permission,granted);};
  const call = async (id: string,input: unknown,who=caller()) => {const at=h.host.actionClient(main.reference);return operate(at,who,await operationsOf(at,who,BACKGROUND_ID),id,input)};
  const root = (project: TestProject = main) => partitionRoot(realpathSync(h.home),project.project_id);
  const dbPath = (project: TestProject = main) => join(root(project),'libraries','sbxdb-'+createHash('sha256').update(BACKGROUND_ID).digest('hex').slice(0,32)+'.db');
  const read = (sql: string,parameters: string[]=[],project: TestProject = main) => {const db=new DatabaseSync(dbPath(project),{readOnly:true});try{return db.prepare(sql).all(...parameters)}finally{db.close()}};
  /** One file the package wrote into its `data` directory in this partition. */
  const ownerFile = async (name: string) => join(root(),'plugin-files',(await installation()).install_id,'files','data',name);
  const until = async (check:()=>boolean|Promise<boolean>) => {const deadline=Date.now()+15000;while(!await check()){assert.ok(Date.now()<deadline,'background condition completed');await new Promise(resolve=>setTimeout(resolve,40))}};
  return {h,main,client,caller,install,installation,control,set,call,read,ownerFile,until,dbPath,project:(name:string)=>served.createProject(name),
    deleteProject:(projectId:string)=>served.web.post(`/api/settings/projects/${projectId}/delete`,{delete_confirmed:true,idempotency_key:'background398-'+projectId}),
    launch:(job_id:string,mode='fast',who=caller(),extra={})=>call('notes.add',{text:JSON.stringify({job_id,mode,...extra})},who),
    status:(job_id:string)=>call('job.status',{job_id}) as Promise<{job_id:string;state:string;last_state:string;execution_id:string;cancelled:boolean}>,
    async reopen(){await served.close();await h.reopen();served=await serveTestHost(null,{home:h.home,host:h.host})}};
}
