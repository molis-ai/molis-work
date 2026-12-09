import { EXTERNAL_SESSIONS_BASELINE, EXTERNAL_SESSIONS_STORE } from '@molis-ai/molis-work-service-sessions';
import { openBaselineHomeSqlite } from '@molis-ai/molis-work-storage';
import { openAcceptance } from '@molis-ai/molis-work-module-acceptance';
import { projectApprovalRules, projectReviewDecisions } from '@molis-ai/molis-work-service-permissions';
import { openCharacters } from '@molis-ai/molis-work-module-characters';
import { FeedOutRuleStore } from '@molis-ai/molis-work-plugin-feed';
import { fromProjectConnection } from '@molis-ai/molis-work-plugin-feed/store';
import { createHash } from 'node:crypto';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { ASSISTANT_PLUGIN_ID } from '@molis-ai/molis-work-contracts/services/assistant';
import { APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions } from '@molis-ai/molis-work-contracts/platform/ui';
import { createAppearanceOwner } from '@molis-ai/molis-work-service-appearance';
import { createFunctionsService } from '@molis-ai/molis-work-module-judgment-rules';
import { createSurfaceCorrections } from '@molis-ai/molis-work-service-surfaces';
import { blueprintActions } from '@molis-ai/molis-work-contracts/services/blueprints';
import { createProjectGuidance } from '@molis-ai/molis-work-module-projects';
import { LocalSqliteJournal } from '@molis-ai/molis-work-storage';
import { canonicalJsonText } from '@molis-ai/molis-work-plugin-sdk';
import { homeAgentDefinitions, LocalProjectDatabase, readHomePluginInstallations } from '@molis-ai/molis-work-app-local-host';
import { openPersonSettings } from '@molis-ai/molis-work-service-person-settings';
import { imagesManifest, IMAGES_CONNECTIONS_SETTING } from '@molis-ai/molis-work-plugin-images';
import { openTodoStore } from './plugin-sync-stores.ts';
import { person } from './home-runtime.ts';
import assert from 'node:assert/strict';

const titles = ['First', 'Return', 'Remote', 'Local'];
const noop = () => {};
const slot = {kind:'home'};
const prompt = ASSISTANT_PLUGIN_ID + '/assistant-base';

export function blueprint(name) {
  const title = {literal:name};
  return {
    title, purpose:{audience:title, work:title, inputs:title, outputs:title, first_result:title},
    parts:[{part_id:'note', layer:'personal', required:false, proposal:{kind:'content',type:'notes.outline.v1',body:{}}}],
    steps:[{step_id:'next', title, part_ids:['note']}],
    example_task:{title, input:title, step_ids:['next'], result:{part_id:'note', location:title}},
  };
}

export function platformOwners({host, home, projectId, project}, keep) {
  const db = keep(new LocalProjectDatabase(project.database_path)).db;
  const rules = keep(createFunctionsService({home, credential:() => null}));
  const drafts = bindActionClient(host.homeActionClient(), () => person([]));
  const readDraft = async id => (await drafts.invoke(blueprintActions.draftRead, {draft_id:id})).draft;
  const prompts = homeAgentDefinitions(home);
  const surfaces = createSurfaceCorrections(db, {actor_id:LOCAL_PERSON_ACTOR_ID, audience:'user'});
  const pin = title => surfaces.correct({slot, subject:{kind:'goal', id:'saved-goal'}, correction:'pin',
    position:titles.indexOf(title) + 2, expected_revision:surfaces.read(slot).revision},
    {beforeEffect:async () => {}, current:noop}, () => new Date().toISOString());
  const guidance = createProjectGuidance({db, journal:new LocalSqliteJournal(db), now:() => new Date(),
    requestHash:value => createHash('sha256').update(canonicalJsonText(value)).digest('hex')});
  let operation = 0;
  const write = {reason:'Scope', confirmation_summary:'Confirmed', user_confirmed:true, kind:'constraint'};
  const appearance = keep(createAppearanceOwner(home, {locale:{defaultLocale:'en', isSupported:value => value === 'en',
    readFailed:noop, writeFailed:noop, writeSucceeded:noop}, listenerFailed:noop}));
  const dispatcher = new ActionService();
  keep({close:dispatcher.registerProvider(appearance.provider())});
  const client = bindActionClient(dispatcher, () => ({...person([APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION]), actor_id:'alice'}));
  const styles = titles.map((_, index) => ({skin:{id:index % 2 ? 'folio' : 'soft-workbench', revision:1},
    font:index < 2 ? {policy:'pinned',scheme:{id:'system-sans',revision:1}} : {policy:'follow-skin'}, mono:null}));
  const apply = title => client.invoke(appearanceSelectionActions.apply, {choice:{kind:'selection',selection:styles[titles.indexOf(title)]}});
  const settings = keep(openPersonSettings(home));
  const preference = imagesManifest.person_settings;
  const [install] = readHomePluginInstallations(home, id => id === imagesManifest.plugin_uuid ? imagesManifest : undefined, {pluginId:imagesManifest.plugin_uuid});
  assert.ok(install);
  const plugin = {install_id:install.install_id, plugin_id:imagesManifest.plugin_uuid};
  const me = {...person([]), actor_id:LOCAL_PERSON_ACTOR_ID};
  const set = title => settings.set(me, plugin, preference, IMAGES_CONNECTIONS_SETTING, {label:title});
  settings.set(me, plugin, preference, 'pending_deletes', ['local-only-' + home.split('/').at(-1)]);
  const todo = keep(openTodoStore(home, undefined, projectId)), user = {actor:'user',actorId:'alice'};
  const personalTodo = keep(openTodoStore(home));
  const characters = keep(openCharacters(home, LOCAL_PERSON_ACTOR_ID)).service;
  const feed = new FeedOutRuleStore(fromProjectConnection(db));
  return {
    records:{
      create:title => characters.create({title, instructions:'Respect decisions', host_tools:null}).character_id,
      read:key => characters.get(key).title,
      edit:(key,title) => characters.update(key, {title, instructions:'Respect decisions', host_tools:null}),
      adopt: () => characters.transaction(() => characters.roles.adopt(projectId, {
        layer:'project', request_id:'role-adoption', selection:{kind:'create'},
        origin:{source:{kind:'draft',draft_id:'source-blueprint',revision:1},part_id:'review-role'},
        template:{title:{literal:'Review role'},instructions:'Read the report',host_tools:null},
      }, content => characters.insertSaved(content))),
      receipt: () => characters.roles.read(projectId, [{by:'request',layer:'project',request_id:'role-adoption'}])[0],
      choose: member_id => characters.roles.resolve(projectId, {kind:'project',member_id}),
      withdraw: member_id => characters.roles.setMemberState(projectId,member_id,'removed'),
      remove:key => characters.setState(key,'tombstoned'),
      missing:key => characters.roles.personalRole(key) === null && characters.get(key).state === 'tombstoned',
    },
    capture_rules:{
      create:name => feed.create(projectId, {name, match:{contains:'release'}, enabled:false}).rule_id,
      read:key => {
        const rule = feed.get(projectId,key);
        assert.equal(rule.enabled, false);
        return rule.name;
      },
      edit:(key,name) => feed.saveUpdate(feed.prepareUpdate(projectId,key,{name}),feed.get(projectId,key).revision),
      remove:key => feed.delete(projectId,key),
      missing:key => !db.prepare('SELECT 1 FROM feed_out_rules WHERE rule_id=?').get(key),
    },
    todo_items:{
      create:title => todo.create({title}, user).item.id,
      read:key => todo.get(key, user).title,
      edit:(key,title) => todo.update(key, {title}, user),
      remove:key => todo.delete(key, user),
      missing:key => todo.find(key) === null,
      setStatus:(key,status) => todo.setStatus(key,status,user),
      link:(key,subject) => todo.link(key,{add:{kind:'goal',subject,title:'Linked goal'}},user),
      inspect:key => ({item:todo.get(key,user),history:todo.history(key,user)}),
      createPersonal:title => personalTodo.create({title},user).item.id,
      personalItems:() => personalTodo.list(user),
      projectItems:() => todo.list(user),
    },
    conversation_tasks:{
      create:title => {
        const now = new Date().toISOString();
        db.prepare('INSERT INTO schedule_conversation_tasks (task_id,title,instructions,hour,minute,notify_important,enabled,archived,unread,job_id,last_run_at,last_error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run('task-1',title,'Check progress',9,0,1,0,0,0,null,null,null,now,now);
        return 'task-1';
      },
      read:key => {
        const task = db.prepare('SELECT title,enabled,job_id FROM schedule_conversation_tasks WHERE task_id=?').get(key);
        assert.equal(task.enabled, 0);
        assert.equal(task.job_id, null);
        return task.title;
      },
      edit:(key,title) => db.prepare('UPDATE schedule_conversation_tasks SET title=?,updated_at=? WHERE task_id=?').run(title,new Date().toISOString(),key),
      remove:key => db.prepare('DELETE FROM schedule_conversation_tasks WHERE task_id=?').run(key),
      missing:key => !db.prepare('SELECT 1 FROM schedule_conversation_tasks WHERE task_id=?').get(key),
    },
    guidance:{
      create:content => guidance.add(projectId, 'alice', {...write, content, source_refs:[], idempotency_key:'edit-' + (++operation) + '-' + content}).entry.guidance_id,
      read:key => guidance.read(projectId).entries.find(entry => entry.guidance_id === key).content,
      edit:(guidance_id,content) => guidance.update(projectId, 'alice', {...write, guidance_id, action:'edit', content, idempotency_key:'edit-' + (++operation) + '-' + content}),
    },
    appearance:{
      create:apply,
      read:async () => {
        const {selection} = await client.invoke(appearanceSelectionActions.get, {});
        return titles[styles.findIndex(style => style.skin.id === selection.skin.id && style.font.policy === selection.font.policy)];
      },
      edit:(_,title) => apply(title),
    },
    surfaces:{
      create:pin,
      read:() => titles[surfaces.read(slot).corrections[0].position - 2],
      edit:(_,title) => pin(title),
    },
    prompt_overrides:{
      create:title => prompts.save(prompt, title, 'alice'),
      read:() => prompts.prompt(prompt).body,
      edit:(_,title) => prompts.save(prompt, title, 'alice'),
      remove:() => prompts.reset(prompt, 'alice'),
      missing:() => !prompts.prompt(prompt).user,
    },
    blueprints:{
      create:async title => (await drafts.invoke(blueprintActions.draftSave,{blueprint:blueprint(title),expected_revision:null})).draft.source.draft_id,
      read:async key => (await readDraft(key)).blueprint.title.literal,
      edit:async (draft_id,title) => drafts.invoke(blueprintActions.draftSave,{draft_id,expected_revision:(await readDraft(draft_id)).source.revision,blueprint:blueprint(title)}),
      remove:async draft_id => assert.deepEqual(await drafts.invoke(blueprintActions.draftDelete,{draft_id}),{removed:true}),
      missing:async key => !(await drafts.invoke(blueprintActions.library,{})).drafts.some(row => row.source.draft_id === key),
    },
    judgment_rules:{
      create:name => rules.createChoice({name, function_key:'qa_rule'}).id,
      read:() => rules.getByKey('qa_rule').name,
      edit:(key,name) => rules.update(key,{name}),
      remove:key => rules.delete(key),
      missing:() => rules.getByKey('qa_rule') === null,
    },
    person_settings:{
      create:set,
      read:() => settings.get(me, plugin.install_id, preference, IMAGES_CONNECTIONS_SETTING)?.value.label,
      edit:(_,title) => set(title),
      remove:() => assert.equal(settings.remove(me, plugin.install_id, preference, IMAGES_CONNECTIONS_SETTING), true),
      missing:() => settings.get(me, plugin.install_id, preference, IMAGES_CONNECTIONS_SETTING) === null,
    },
  };
}

export function reviewOwners(t, {projectId, project}) {
  const store = new LocalProjectDatabase(project.database_path);
  t.after(() => store.close());
  const rules = projectApprovalRules(store.db, projectId);
  const decisions = projectReviewDecisions(store.db,projectId);
  const now = () => new Date().toISOString();
  const acceptance = openAcceptance(store.db,projectId,{now,vouched:id=>decisions.findCommitted(id)!==null});
  const subject = {provider_id:'e4f33757-f554-470b-ba29-2d5b10310fb8', subject:{kind:'task',id:'review'}};
  const actor = {project_id:projectId, actor_id:'alice', person:true, session:null};
  const entry = {source:'web',conversation_ref:'review-fixture',message_ref:'accept-delivery'};
  const authority = {actor_id:actor.actor_id,source:{kind:'person',actor_id:actor.actor_id,entry}};
  const controls = {beforeEffect:async () => {},assertCurrent:noop};
  const noEvidence = {artifactReadable:async()=>false,checkRun:async()=>'none',stopped:()=>false};
  const view = () => acceptance.read(actor,{subjects:[subject]}).views[0];
  const accept = input => {
    const request = {reference:{owner:{kind:'trusted-decision',scope:'project',project_id:projectId,provider_id:'system.acceptance'},
      id:'accept-review-v1',version:'reviewed-delivery-v1'},choice_id:'accept_all',request_key:'accept-review-v1'};
    const owner = {kind:'system',scope:'project',project_id:projectId,provider_id:'system.acceptance'};
    const target = {owner,subject:subject.subject,version:input.version};
    const review={publisher_signature:'system:system.acceptance',review:{target,
      requirements:input.accepts.map(item=>({id:item.id,version:String(item.version),target,evidence:[],disposition:'accepted'}))}};
    return store.db.transaction(()=>{
      const decision=decisions.commit(request,authority,input,review,now(),noop).record;
      acceptance.decide(actor,input,decision.decision_id);
      return decision;
    }).immediate();
  };
  return {
    approvals: {
      write:reason => rules.change({kind:'set', expected_revision:rules.read().revision, scope:{kind:'project_default'},
        requires_person:true, reason}, 'alice', now(), controls),
      read:() => rules.read(false).rules.map(r => r.reason),
      withdraw:async () => {
        const {revision,rules:[rule]}=rules.read(false);
        await rules.change({kind:'withdraw',expected_revision:revision,id:rule.id,reason:'Requirement withdrawn'},'alice',now(),controls);
        return rule.id;
      },
      rule:id=>rules.read().rules.find(rule=>rule.id===id),
      decision:id=>decisions.findCommitted(id),
    },
    acceptance: {
      write:statement => acceptance.set(actor, {subject, requirements:[{id:'r1', statement, requires_person:true}]}),
      read:() => view().requirements.map(r => r.statement),
      withdraw:() => acceptance.set(actor,{subject,requirements:[]}),
      view,
      extend:statement=>acceptance.set(actor,{subject,requirements:[{id:'r1',statement,requires_person:true},{id:'r2',statement:'Read the appendix',requires_person:true}]}),
      check:async () => {
        await acceptance.deliver(actor,{subject,version:'delivery-v1'},noEvidence);
        return acceptance.report(actor,{subject,reports:[{requirement_id:'r1',verdict:'supports',checked:{version:'delivery-v1'},method:'Read report',observed:'Main result present'}]},noEvidence);
      },
      decide:(id,version,delivery='delivery-v1')=>accept({subject,version:delivery,accepts:[{id,version}],returns:[]}),
    },
  };
}

export function seedSessionIndex(home, projectId, title, folder) {
  const db = openBaselineHomeSqlite(home, EXTERNAL_SESSIONS_STORE, EXTERNAL_SESSIONS_BASELINE);
  try {
    db.prepare('INSERT INTO external_sessions (session_key,entry_id,location_key,native_id,seen_via,title,directory_path,reported_project_id,last_activity_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run('qa', 'sample', 'local', 'sample-session', 'scan', title, folder, projectId, new Date().toISOString());
  } finally { db.close(); }
}
