import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from '@molis-ai/molis-work-contracts/platform/actions';
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { ProjectPluginInstalledView } from '@molis-ai/molis-work-contracts/platform/plugin-trust';
import type { SurfaceInstallationRef } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import { pluginInstallActions } from '@molis-ai/molis-work-app-local-host';
import { fixture, person, ref } from './home-sandbox.js';
import { newPublisher, signedPackage } from './code-package.js';
import { projectInstallation } from './signed-package-host.js';
import { serveTestHost, type TestProject } from './test-home.js';
import { partitionInstallation } from './home-runtime.js';
import { setInstallGrant } from './runtime-grants.js';

export const BACKGROUND_ID = '4dbb4476-dd90-443e-b89d-a4263be9ddf3';
/** Every permission the package declares; a person's call carries them all unless a test takes one away. */
export const BACKGROUND_PERMISSIONS = ['jobs:read', 'jobs:write', 'owner-files:read', 'owner-files:write', 'storage:private'];
/** The package's actions, by the part after `bgjobs.`. */
export const BACKGROUND_ACTIONS = { list: 'bgjobs.list', launch: 'bgjobs.launch', status: 'bgjobs.status', cancel: 'bgjobs.cancel', release: 'bgjobs.release',
  inspect: 'bgjobs.inspect', queryStart: 'bgjobs.query-start' } as const;
const STORE = 'background-jobs';
const schema = `CREATE TABLE jobs(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, execution_id TEXT NOT NULL DEFAULT '', runs INTEGER NOT NULL DEFAULT 0);
CREATE TABLE starts(seq INTEGER PRIMARY KEY, job_id TEXT NOT NULL); CREATE TABLE parents(id INTEGER PRIMARY KEY);
CREATE TABLE results(id TEXT PRIMARY KEY, text TEXT NOT NULL, parent INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED);`;

const text = { type: 'string' }, jobInput = { type: 'object', properties: { job_id: text }, required: ['job_id'] };
const jobOutput = { type: 'object', properties: { job_id: text, state: text, last_state: text, execution_id: text, cancelled: { type: 'boolean' } },
  required: ['job_id', 'state', 'last_state', 'execution_id', 'cancelled'] };

type Declared = NonNullable<PluginManifest['actions']>[number];

function declaredActions(): Declared[] {
  const action = (id: string, operation: 'query' | 'command', permissions: string[], input: Record<string, unknown>, output: Record<string, unknown>,
    extra: Partial<Declared['action']> = {}): Declared => ({
    capability_id: id, version: 1, operation, action: { title: id, description: `The background fixture's ${id}.`, kind: operation === 'query' ? 'query' : 'operation',
      effect: operation === 'query' ? 'read' : 'local_write', scope: 'project', audiences: ['user', 'agent', 'workflow', 'mcp'], permissions, subject_kinds: [],
      input_schema: input, output_schema: output, ...extra } });
  return [
    action(BACKGROUND_ACTIONS.list, 'query', ['jobs:read'], { type: 'object', properties: {} }, { type: 'array' }),
    // The launcher: a concurrent command that declares the job its run keeps, and every permission the run's writes need.
    action(BACKGROUND_ACTIONS.launch, 'command', ['jobs:read', 'jobs:write', 'owner-files:write', 'storage:private'],
      { type: 'object', properties: { text }, required: ['text'] }, jobOutput, { scheduling: 'concurrent',
        background_job: { status: { capability_id: BACKGROUND_ACTIONS.status, version: 1 }, id: 'job_id', input: 'job_id', state: 'state', done: ['done'], failed: ['failed'] } }),
    action(BACKGROUND_ACTIONS.status, 'query', ['jobs:read'], jobInput, jobOutput),
    action(BACKGROUND_ACTIONS.cancel, 'command', ['jobs:read'], { type: 'object', properties: { job_id: text, execution_id: text }, required: ['job_id', 'execution_id'] }, jobOutput),
    action(BACKGROUND_ACTIONS.release, 'command', ['storage:private'], jobInput, { type: 'boolean' }),
    action(BACKGROUND_ACTIONS.inspect, 'query', ['jobs:read'], { type: 'object', properties: {} }, text),
    action(BACKGROUND_ACTIONS.queryStart, 'query', ['jobs:read'], jobInput, text),
  ];
}

/**
 * The code: a launch keeps a `jobs` row, starts its run with `services.background` and keeps the run's handle in this worker's memory
 * (a restart forgets it). What a status reports is the plugin's own: a run it cannot see finish is 待核对, never replayed or marked failed.
 */
const CODE = `const A = ${JSON.stringify(BACKGROUND_ACTIONS)};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export default {
  start(context) {
    const { database: db, storage, background, ownerFiles } = context.services;
    const runs = new Map();
    let seq = 0;
    const row = (id, confirmed = false, cancelled = false) => {
      const r = db.get('SELECT * FROM jobs WHERE job_id=?', [id]);
      if (!r) return { job_id: id, state: 'missing', last_state: 'missing', execution_id: '', cancelled };
      return { job_id: id, state: confirmed || ['done', 'failed'].includes(r.state) ? r.state : '待核对', last_state: r.state, execution_id: r.execution_id, cancelled };
    };
    async function work(control, input) {
      await db.transaction(() => control.beforeEffect(), tx => {
        tx.run("UPDATE jobs SET state='running', runs=runs+1 WHERE job_id=?", [input.job_id]);
        tx.run('INSERT INTO starts(job_id) VALUES (?)', [input.job_id]);
      });
      if (input.mode === 'hold') while (storage.get('release:' + input.job_id) === null) await wait(50);
      await db.transaction(() => control.beforeEffect(), tx => {
        tx.run('INSERT INTO results(id,text) VALUES (?,?)', [input.job_id + ':a', 'first']);
        if (input.mode === 'commit-fail') tx.run('INSERT INTO results(id,text,parent) VALUES (?,?,42)', [input.job_id + ':b', 'second']);
        else tx.run('INSERT INTO results(id,text) VALUES (?,?)', [input.job_id + ':b', 'second']);
      });
      await ownerFiles.write(async writer => { await control.beforeEffect(); writer.writeFile('data/' + input.job_id + '.txt', new TextEncoder().encode('done'), 'create'); });
      await db.transaction(() => control.beforeEffect(), tx => tx.run("UPDATE jobs SET state='done' WHERE job_id=?", [input.job_id]));
      return true;
    }
    return { kind: 'app', views: [], actions: [
      { capability_id: A.list, version: 1, handle: () => db.all('SELECT * FROM jobs ORDER BY job_id') },
      { capability_id: A.launch, version: 1, async handle(caller, input) {
        const cmd = JSON.parse(input.text);
        await db.transaction(() => caller.beforeEffect(), tx => tx.run('INSERT INTO jobs(job_id,state) VALUES (?,?)', [cmd.job_id, 'pending']));
        if (cmd.mode === 'pending') return row(cmd.job_id, true);
        const execution_id = 'run-' + (++seq) + '-' + Date.now().toString(36);
        const handle = await background.start(control => work(control, { job_id: cmd.job_id, mode: cmd.mode ?? 'fast' }));
        runs.set(execution_id, handle);
        const forget = () => { runs.delete(execution_id); };
        handle.result.then(forget, forget);
        // 'race': the run finishes before the launcher records its acceptance, which is one conditional update and so keeps 'done'.
        if (cmd.mode === 'race') await handle.result;
        await db.transaction(() => caller.beforeEffect(), tx =>
          tx.run("UPDATE jobs SET state=CASE WHEN state='pending' THEN 'accepted' ELSE state END, execution_id=? WHERE job_id=?", [execution_id, cmd.job_id]));
        return row(cmd.job_id, true);
      } },
      { capability_id: A.status, version: 1, handle: (_caller, input) => row(input.job_id) },
      { capability_id: A.cancel, version: 1, handle: (_caller, input) => {
        const run = runs.get(input.execution_id);
        if (run) { run.cancel(); runs.delete(input.execution_id); }
        return row(input.job_id, false, !!run);
      } },
      { capability_id: A.release, version: 1, async handle(caller, input) { await caller.beforeEffect(); storage.set('release:' + input.job_id, 'true'); return true; } },
      { capability_id: A.inspect, version: 1, handle: () => JSON.stringify({ jobs: db.all('SELECT * FROM jobs ORDER BY job_id'),
        results: db.all('SELECT * FROM results ORDER BY id'), starts: db.all('SELECT job_id FROM starts ORDER BY seq').map(r => r.job_id), running: runs.size }) },
      { capability_id: A.queryStart, version: 1, async handle(_caller, input) {
        try { await background.start(async () => input.job_id); return 'unexpected'; } catch (error) { return error.code; }
      } },
    ] };
  },
};
`;

/** The signed code package: a partition library for its jobs, a `data` directory of owner files, and one launcher that keeps background runs. */
export function signedBackgroundPackage(publisher = newPublisher(), options: { version?: string; id?: string } = {}): PluginPackageBundle {
  return signedPackage(publisher, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = CODE;
    return { ...manifest, name: 'Background jobs',
      permissions: BACKGROUND_PERMISSIONS.map(permission => ({ permission, reason: 'Keep and run background jobs' })),
      actions: declaredActions(),
      databases: { partition: { store_name: STORE, version: 1, schema, read_permission: 'jobs:read', write_permission: 'jobs:write' } },
      owner_files: { store_name: 'files', entries: [{ name: 'data', kind: 'directory' }], read_permission: 'owner-files:read', write_permission: 'owner-files:write' },
    } as PluginManifest;
  }, { pluginId: options.id ?? BACKGROUND_ID, version: options.version });
}

/**
 * Batch 109-3: the background package is installed into a project through that project's own doors, so it runs in that partition and keeps
 * its jobs in the partition's own library (`<partition root>/libraries/<store>.db`); its owner files are `<partition root>/plugin-files/<installation>/files/`.
 */
export async function backgroundRig(t: TestContext) {
  const h = await fixture(t);
  let served = await serveTestHost(null,{home:h.home,host:h.host}); t.after(()=>served.close());
  const main = await served.createProject('Background jobs');
  const client = (project: TestProject = main) => h.host.actionClient(project.reference);
  const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:main.project_id,audience:'user', principal: { kind: "human", entry: "workbench" },permissions:BACKGROUND_PERMISSIONS,...extra});
  const install = async (bundle: PluginPackageBundle, project: TestProject = main) => {
    const preview = await client(project).invoke(person(project.project_id),ref(pluginInstallActions.preview),{bundle}) as {preview_id:string;runtime_scope:string};
    const installed = await client(project).invoke(person(project.project_id),ref(pluginInstallActions.confirm),{preview_id:preview.preview_id,consent:true});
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
  const call = (id: keyof typeof BACKGROUND_ACTIONS,input: unknown,who=caller(),project: TestProject = main) =>
    client(project).invoke(who,{capability_id:BACKGROUND_ACTIONS[id],version:1},input);
  const root = (project: TestProject = main) => partitionRoot(realpathSync(h.home),project.project_id);
  const dbPath = (project: TestProject = main) => join(root(project),'libraries',STORE+'.db');
  const read = (sql: string,parameters: string[]=[],project: TestProject = main) => {const db=new DatabaseSync(dbPath(project),{readOnly:true});try{return db.prepare(sql).all(...parameters)}finally{db.close()}};
  /** One file the package wrote into its `data` directory in this partition. */
  const ownerFile = async (name: string) => join(root(),'plugin-files',(await installation()).install_id,'files','data',name);
  const until = async (check:()=>boolean|Promise<boolean>) => {const deadline=Date.now()+15000;while(!await check()){assert.ok(Date.now()<deadline,'background condition completed');await new Promise(resolve=>setTimeout(resolve,40))}};
  return {h,main,client,caller,install,installation,control,set,call,read,ownerFile,until,dbPath,project:(name:string)=>served.createProject(name),
    deleteProject:(projectId:string)=>served.web.post(`/api/settings/projects/${projectId}/delete`,{delete_confirmed:true,idempotency_key:'background398-'+projectId}),
    launch:(job_id:string,mode='fast',who=caller(),project: TestProject = main)=>call('launch',{text:JSON.stringify({job_id,mode})},who,project),
    status:(job_id:string)=>call('status',{job_id}) as Promise<{job_id:string;state:string;last_state:string;execution_id:string;cancelled:boolean}>,
    inspect:async()=>JSON.parse(await call('inspect',{}) as string) as {jobs:Array<{job_id:string;state:string;runs:number}>;results:unknown[];starts:string[];running:number},
    async reopen(){await served.close();await h.reopen();served=await serveTestHost(null,{home:h.home,host:h.host})}};
}
