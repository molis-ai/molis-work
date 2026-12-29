import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {AssistantService, AssistantStore, ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME} from '@molis-ai/molis-work-app-local-host/testing';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import type {UiPageDrafts} from '@molis-ai/molis-work-contracts/platform/ui';
import {DraftStore} from '@molis-ai/molis-work-plugin-sdk/page-drafts';
import {ensureStorageSpace, homeSqlitePath, openBaselineHomeSqlite, readSqliteStore, releaseHeldHomeSqlite, teamStorageSpace} from '@molis-ai/molis-work-storage';
import {recoverAssistantDrafts} from '../horizontal/assistant/dist/assistant-store.js';
import {insertedText} from '@molis-ai/molis-work-host-base';
import {heldDraftTexts, recoverPageDrafts, teamPageDraft} from '../apps/local-host/dist/team-page-drafts.js';
import {pendingTeamDrafts} from '../apps/local-host/dist/team-spaces.js';
import {installFormDrafts, loadForm, reconcileEdits, rememberForm, rememberOperation} from '../plugins/native/git/src/browser/form-drafts.js';
import type {GitPage} from '../plugins/native/git/src/browser/page.js';
import {pressLine, writing, written, type WritingPage} from '../plugins/native/git/src/browser/pull-writes.js';
import {NO_REVIEW} from '../plugins/native/git/src/browser/pull-writes-view.js';
import {conflictKey} from '../plugins/native/git/src/browser/types.js';
import {formDrafts} from '../plugins/native/goals/src/browser/form-drafts.js';
import {assistantModule} from './fixtures/assistant-browser-module.js';
import {personalSpace} from './fixtures/assistant-partition.js';
import {browserModule} from './fixtures/workbench-browser-module.js';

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

test("every window's new conversation is recovered: both drafts and held messages recover only what was typed over their base", t => {
  const home = mkdtempSync(join(tmpdir(), 'team-held-drafts-'));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  ensureStorageSpace(home, teamStorageSpace('https://auth.test', 'work', 'held'));
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: 'assistant', install_id: 'install', project_id: 'p' };
  teamPageDraft(home, owner, { key: 'molis.assistant.new-drafts', value: JSON.stringify([
    { id: 'zero', text: 'next words', from: 'a', draft: true, base: '' },
    { id: 'one', text: '  first\n\nkept ', from: 'a', base: '' },
    { id: 'two', text: 'second', from: 'b', base: '' },
    { id: 'three', text: 'Team text: my part', from: 'b', draft: true, base: 'Team text: ' },
    { id: 'four', text: 'Only team text', from: 'c', draft: true },
    { id: 'five', text: 'Team held: added part', from: 'b', base: 'Team held: ' },
    { id: 'six', text: 'Only team held', from: 'c' },
  ]) });
  const recovered = readSqliteStore(homeSqlitePath(home, 'home'), db => recoverPageDrafts(db));
  assert.deepEqual(recovered.map(draft => draft.text), ['next words', '  first\n\nkept ', 'second', 'my part', 'added part']);
  assert.equal(new Set(recovered.map(draft => draft.key)).size, 5);
});

test('assistant new-draft preserves recovery base across saved restore, in-flight typing before failed send, and untouched prefill', async () => {
  const { createDrafts } = assistantModule('drafts', { crypto, EventTarget });
  let stored: string | null = null;
  const input = Object.assign(new EventTarget(), { value: '' });
  const session = { signal: new AbortController().signal, works: [] };
  const api = async (_path: string, _method: string, body: { value?: string | null; expected?: string | null }) => {
    if (!('value' in body)) return { value: stored };
    if ('expected' in body && stored !== body.expected) return { swapped: false, value: stored };
    stored = body.value ?? null;
    return { swapped: true, value: stored };
  };
  let currentDraft: ReturnType<ReturnType<typeof createDrafts>['draftFor']> | null = null;
  const drafts = createDrafts({
    newDraftKey: () => 'molis.assistant.new-drafts:p',
    workAddress: (p: string) => p,
    store: { get: () => null, set: () => {} },
    windows: { id: 'win-1', tab: 'tab-1', others: async () => new Set() },
    host: { teamComposerDrafts: true, route: (p: string) => p, translate: (k: string) => k },
    api,
    session,
    getDraft: () => currentDraft,
    input,
  });
  const draft = currentDraft = drafts.draftFor(null);

  // 1. In-flight typing overwrites both saved and previous before failed send calls held.keep.
  await draft.capture!('Team base: ', undefined);
  await draft.capture!('Team base: my edit', 'Team base: ');
  const doneSend = drafts.sending(draft);
  await draft.capture!('first', '');
  await draft.capture!('second', 'first');
  doneSend();
  await draft.held!.keep({ id: 'held-with-base', text: 'Team base: my edit' });
  const afterHeld = JSON.parse(stored!) as Array<{ id: string; text: string; base?: string; draft?: true }>;
  assert.equal(afterHeld.find(one => one.id === 'held-with-base')?.base, 'Team base: ');

  // 2. Untouched team prefill sent and held after in-flight typing must carry no base.
  await draft.capture!('Untouched team text', undefined);
  const doneUntouched = drafts.sending(draft);
  await draft.capture!('typing one', '');
  await draft.capture!('typing two', 'typing one');
  doneUntouched();
  await draft.held!.keep({ id: 'held-untouched', text: 'Untouched team text' });
  const afterUntouched = JSON.parse(stored!) as Array<{ id: string; text: string; base?: string }>;
  assert.equal('base' in afterUntouched.find(one => one.id === 'held-untouched')!, false);

  // 3. Restored draft held directly (present in saved, not previous) keeps its base.
  await draft.sent!();
  stored = JSON.stringify([{ id: 'from-store', text: 'Team saved: own', from: 'win-1', tab: 'tab-1', draft: true, base: 'Team saved: ' }]);
  assert.equal(await draft.read(), 'Team saved: own');
  await draft.held!.keep({ id: 'held-from-saved', text: 'Team saved: own' });
  const afterSaved = JSON.parse(stored!) as Array<{ id: string; text: string; base?: string }>;
  assert.equal(afterSaved.find(one => one.id === 'held-from-saved')?.base, 'Team saved: ');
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

test('P1-15 recoverAssistantDrafts recovers only user-authored deltas for work drafts and held_drafts and fails closed without base', t => {
  const home = mkdtempSync(join(tmpdir(), 'team-assistant-drafts-'));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  ensureStorageSpace(home, teamStorageSpace('https://auth.test', 'work', 'assistant-base'));
  const db = openBaselineHomeSqlite(home, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE);
  t.after(() => db.close());
  const store = new AssistantStore(db);
  const service = new AssistantService(store, {
    personalSpace,
    host: async () => { throw new Error('no runtime'); },
    authority: async () => { throw new Error('no authority'); },
  }, LOCAL_PERSON_ACTOR_ID);
  const project_ref = { project_id: 'p1', storage_key: 'p1' };
  const recover = () => recoverAssistantDrafts(db, heldDraftTexts).map(row => [row.key, row.text]).sort();

  // Work A: programmatic prefill without base fails closed; user edit and remount preserve original shared base.
  const workA = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: 'A', scope: 'p1', origin: null, project_ref });
  service.saveDraft(workA.work_id, 'Team shared text');
  assert.deepEqual(recover(), [], 'untouched team prefill without base must recover nothing');

  service.saveDraft(workA.work_id, 'Team shared text my note', undefined, 'Team shared text');
  assert.deepEqual(recover(), [[workA.work_id, ' my note']]);

  // Remounted view only knows the previously saved draft as its local view base; server preserves original draft_base.
  service.saveDraft(workA.work_id, 'Team shared text my note today', undefined, 'Team shared text my note');
  assert.deepEqual(recover(), [[workA.work_id, ' my note today']]);

  // Holding that remounted draft also preserves the original shared baseline, not just the post-remount delta.
  service.changeHeldDrafts(workA.work_id, { keep: { id: 'held-remount', text: 'Team shared text my note today', base: 'Team shared text my note' } });
  assert.deepEqual(recover(), [
    [workA.work_id, ' my note today'],
    [`${workA.work_id}:held:0`, ' my note today'],
  ]);

  // Overwriting the box programmatically without a base clears draft_base (fail closed), leaving held untouched.
  service.saveDraft(workA.work_id, 'Other team prefill');
  assert.deepEqual(recover(), [[`${workA.work_id}:held:0`, ' my note today']]);

  // Clearing the draft clears draft_base and draft_view_base.
  service.saveDraft(workA.work_id, '');
  assert.equal(store.get(LOCAL_PERSON_ACTOR_ID, workA.work_id).draft_base, undefined);
  assert.equal(store.get(LOCAL_PERSON_ACTOR_ID, workA.work_id).draft_view_base, undefined);

  // Work B: held_drafts recover delta when base is present, and recover nothing when base is absent.
  const workB = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: 'B', scope: 'p1', origin: null, project_ref });
  service.changeHeldDrafts(workB.work_id, { keep: { id: 'untouched', text: 'Only team held' } });
  service.changeHeldDrafts(workB.work_id, { keep: { id: 'edited', text: 'Team held: added', base: 'Team held: ' } });
  assert.deepEqual(recover(), [
    [`${workA.work_id}:held:0`, ' my note today'],
    [`${workB.work_id}:held:1`, 'added'],
  ].sort());

  // Work C: direct store.update changing draft without draft_base does not inherit an earlier draft's empty base.
  const workC = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: 'C', scope: 'p1', origin: null, project_ref });
  store.update(LOCAL_PERSON_ACTOR_ID, workC.work_id, null, { draft: 'own first', draft_base: '' }, false);
  store.update(LOCAL_PERSON_ACTOR_ID, workC.work_id, null, { draft: 'Team replaced without base' }, false);
  assert.equal(store.get(LOCAL_PERSON_ACTOR_ID, workC.work_id).draft_base, undefined);
  assert.deepEqual(recover(), [
    [`${workA.work_id}:held:0`, ' my note today'],
    [`${workB.work_id}:held:1`, 'added'],
  ].sort());
});

test('P1-15 assistant promote() and createWorkDraft carry team recovery base for drafts and held messages and omit base for untouched prefills', async () => {
  const { createDrafts } = assistantModule('drafts', { crypto, EventTarget });
  let newDraftStored: string | null = null;
  const draftCalls: Array<{ route: string; body: Record<string, unknown> }> = [];
  const heldCalls: Array<{ route: string; body: Record<string, unknown> }> = [];
  const revisions = new Map<string, number>();
  const input = Object.assign(new EventTarget(), { value: '' });
  const session = {
    signal: new AbortController().signal,
    works: [
      { work_id: 'work-1', draft: '', draft_revision: 1, revision: 1, held_drafts: [] },
      { work_id: 'work-2', draft: '', draft_revision: 1, revision: 1, held_drafts: [] },
    ],
  };
  const api = async (_path: string, _method: string, body: Record<string, unknown>, route?: string) => {
    if (route === '/api/assistant/composer-draft') {
      if (!('value' in body)) return { value: newDraftStored };
      if ('expected' in body && newDraftStored !== body.expected) return { swapped: false, value: newDraftStored };
      newDraftStored = (body.value as string | null) ?? null;
      return { swapped: true, value: newDraftStored };
    }
    const id = route!.match(/\/works\/([^/]+)\//)?.[1]!;
    const nextRev = (revisions.get(id) ?? 1) + 1;
    revisions.set(id, nextRev);
    const work = session.works.find(row => row.work_id === id)!;
    if (route!.endsWith('/draft')) {
      draftCalls.push({ route: route!, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown> });
      work.draft = String(body.draft ?? '');
      work.draft_revision = nextRev;
      work.revision = nextRev;
      return { work: { ...work } };
    }
    if (route!.endsWith('/held-draft')) {
      heldCalls.push({ route: route!, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown> });
      const change = body.held as { keep?: { id: string; text: string; base?: string }; drop?: string };
      if (change.keep) work.held_drafts = [...work.held_drafts.filter((one: { id: string }) => one.id !== change.keep!.id), change.keep as never];
      else if (change.drop) work.held_drafts = work.held_drafts.filter((one: { id: string }) => one.id !== change.drop);
      return { work: { ...work } };
    }
    throw new Error('Unexpected route: ' + route);
  };

  let currentDraft: ReturnType<ReturnType<typeof createDrafts>['draftFor']> | null = null;
  const drafts = createDrafts({
    newDraftKey: () => 'molis.assistant.new-drafts:p',
    workAddress: (p: string) => p,
    store: { get: () => null, set: () => {} },
    windows: { id: 'win-1', tab: 'tab-1', others: async () => new Set() },
    host: { teamComposerDrafts: true, route: (p: string) => p, translate: (k: string) => k },
    api,
    session,
    getDraft: () => currentDraft,
    input,
  });
  drafts.worksArrived();

  // 1) New conversation -> promote("work-1"): preserves base on both held messages and unsent draft, omits base on untouched held prefill.
  const fresh = currentDraft = drafts.draftFor(null);
  await fresh.capture!('Team held: ', undefined);
  await fresh.capture!('Team held: my note', 'Team held: ');
  await fresh.held!.keep({ id: 'h-edited', text: 'Team held: my note' });
  await fresh.capture!('Untouched held', undefined);
  await fresh.held!.keep({ id: 'h-untouched', text: 'Untouched held' });
  await fresh.capture!('First message', '');
  const doneSend = drafts.sending(fresh);
  await fresh.capture!('Team next: ', undefined);
  await fresh.capture!('Team next: typed', 'Team next: ');
  input.value = 'Team next: typed';
  fresh.left = 'Team next: typed';
  doneSend();
  drafts.promote('work-1', undefined, (error: unknown) => { throw error; });
  await fresh.heldMoved;
  await drafts.writing.get('work-1')?.promise;

  assert.deepEqual(draftCalls.at(-1), {
    route: '/works/work-1/draft',
    body: { draft: 'Team next: typed', base: 'Team next: ' },
  });
  const promotedEdited = heldCalls.find(call => (call.body.held as { keep?: { id: string } }).keep?.id === 'h-edited');
  const promotedUntouched = heldCalls.find(call => (call.body.held as { keep?: { id: string } }).keep?.id === 'h-untouched');
  assert.deepEqual(promotedEdited?.body, { held: { keep: { id: 'h-edited', text: 'Team held: my note', base: 'Team held: ' } } });
  assert.deepEqual(promotedUntouched?.body, { held: { keep: { id: 'h-untouched', text: 'Untouched held' } } });
  assert.equal('base' in (promotedUntouched!.body.held as { keep: Record<string, unknown> }).keep, false);

  // 2) Existing work ("work-2"): programmatic prefill has no base, edited draft records base, and failed send keeps sendingBase across in-flight typing.
  draftCalls.length = 0;
  heldCalls.length = 0;
  const existing = currentDraft = drafts.draftFor('work-2');
  await existing.capture!('Team text', undefined);
  assert.deepEqual(draftCalls.at(-1)?.body, { draft: 'Team text' });
  assert.equal('base' in draftCalls.at(-1)!.body, false);

  await existing.capture!('Team text + own', 'Team text');
  assert.deepEqual(draftCalls.at(-1)?.body, { draft: 'Team text + own', base: 'Team text' });

  drafts.going.set('work-2', { text: 'Team text + own', mount: null });
  await existing.prepare!('Team text + own');
  await existing.capture!('in-flight one', '');
  await existing.capture!('in-flight two', 'in-flight one');
  drafts.going.delete('work-2');
  await existing.held!.keep({ id: 'w-edited', text: 'Team text + own' });
  assert.deepEqual(heldCalls.at(-1)?.body, { held: { keep: { id: 'w-edited', text: 'Team text + own', base: 'Team text' } } });

  // Untouched prefill on existing work must carry no base when held after in-flight typing.
  await existing.capture!('Untouched work prefill', undefined);
  drafts.going.set('work-2', { text: 'Untouched work prefill', mount: null });
  await existing.prepare!('Untouched work prefill');
  await existing.capture!('after one', '');
  await existing.capture!('after two', 'after one');
  drafts.going.delete('work-2');
  await existing.held!.keep({ id: 'w-untouched', text: 'Untouched work prefill' });
  assert.deepEqual(heldCalls.at(-1)?.body, { held: { keep: { id: 'w-untouched', text: 'Untouched work prefill' } } });
  assert.equal('base' in (heldCalls.at(-1)!.body.held as { keep: Record<string, unknown> }).keep, false);
});

test('P1-15: trackTeamInputs, childDrafts, Goals KeptForm/plan:* and Git form-drafts recover only trusted typed deltas with zero team-prefill leakage', async t => {
  const prevGlobals = {
    t: Reflect.get(globalThis, 't'),
    document: Reflect.get(globalThis, 'document'),
    window: Reflect.get(globalThis, 'window'),
    HTMLElement: Reflect.get(globalThis, 'HTMLElement'),
    HTMLFormElement: Reflect.get(globalThis, 'HTMLFormElement'),
    HTMLSelectElement: Reflect.get(globalThis, 'HTMLSelectElement'),
    HTMLInputElement: Reflect.get(globalThis, 'HTMLInputElement'),
    HTMLTextAreaElement: Reflect.get(globalThis, 'HTMLTextAreaElement'),
  };
  const home = mkdtempSync(join(tmpdir(), 'team-draftstore-t7-'));
  t.after(() => {
    releaseHeldHomeSqlite(home);
    rmSync(home, { recursive: true, force: true });
    for (const [key, value] of Object.entries(prevGlobals)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Reflect.set(globalThis, key, value);
    }
  });
  ensureStorageSpace(home, teamStorageSpace('https://auth.test', 'work', 't7-draftstore'));

  let docOrder = 0;
  class StubElement {
    readonly tagName: string;
    readonly dataset: Record<string, string> = {};
    readonly attributes = new Set<string>();
    readonly children: StubElement[] = [];
    readonly listeners = new Map<string, Set<(event: unknown) => void>>();
    readonly order = ++docOrder;
    parent: StubElement | null = null;
    className = '';
    readonly classList = {
      toggle: (name: string, force?: boolean) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const next = force ?? !set.has(name);
        if (next) set.add(name); else set.delete(name);
        this.className = [...set].join(' ');
        return next;
      },
      add: (name: string) => { this.classList.toggle(name, true); },
      remove: (name: string) => { this.classList.toggle(name, false); },
      contains: (name: string) => this.className.split(/\s+/).includes(name),
    };
    hidden = false;
    inert = false;
    title = '';
    innerHTML = '';
    textContent = '';
    focus(): void {}
    setAttribute(name: string, value = ''): void { this.attributes.add(name); if (name === 'name') this.name = value; }
    removeAttribute(name: string): void { this.attributes.delete(name); }
    hasAttribute(name: string): boolean { return this.attributes.has(name); }
    id = '';
    type = '';
    name = '';
    value = '';
    defaultValue = '';
    checked = false;
    defaultChecked = false;
    disabled = false;
    readOnly = false;
    isConnected = true;
    ownerDocument: unknown = null;
    constructor(tagName: string) { this.tagName = tagName.toUpperCase(); }
    append(...nodes: Array<StubElement | string>): void {
      for (const node of nodes) {
        if (node instanceof StubElement) {
          node.parent = this;
          node.ownerDocument = this.ownerDocument;
          this.children.push(node);
        }
      }
    }
    replaceChildren(...nodes: Array<StubElement | string>): void {
      for (const child of this.children) child.parent = null;
      this.children.length = 0;
      this.append(...nodes);
    }
    toggleAttribute(name: string, force?: boolean): boolean {
      const next = force ?? !this.attributes.has(name);
      if (next) this.attributes.add(name); else this.attributes.delete(name);
      return next;
    }
    compareDocumentPosition(other: StubElement): number {
      return this.order < other.order ? 4 : this.order > other.order ? 2 : 0;
    }
    addEventListener(type: string, listener: (event: unknown) => void, options?: { signal?: AbortSignal }): void {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
      options?.signal?.addEventListener('abort', () => set.delete(listener));
    }
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      this.listeners.get(type)?.delete(listener);
    }
    dispatchBubble(event: { type: string; target: StubElement; isTrusted: boolean; bubbles: boolean }): void {
      const path: StubElement[] = [];
      for (let node: StubElement | null = this; node; node = node.parent) path.push(node);
      Object.defineProperty(event, 'composedPath', { value: () => path, configurable: true });
      for (const node of path) {
        for (const listener of node.listeners.get(event.type) ?? []) listener(event);
        if (!event.bubbles) break;
      }
    }
    matches(selector: string): boolean {
      return selector.split(',').some(part => {
        const s = part.trim();
        if (s === '[data-goal-view]') return 'goalView' in this.dataset;
        if (s === '[data-event-form]') return 'eventForm' in this.dataset;
        if (s === '[data-goal-tree-decision-form]') return 'goalTreeDecisionForm' in this.dataset;
        if (s === '[data-create-form]') return 'createForm' in this.dataset;
        if (s === '[data-goal-trash-form]') return 'goalTrashForm' in this.dataset;
        if (s === '[data-closure-deliverables]') return 'closureDeliverables' in this.dataset;
        if (s === '[data-form-status]') return 'formStatus' in this.dataset;
        if (s === '[data-cited-selection]') return 'citedSelection' in this.dataset;
        if (s === '.type-field-row') return this.className.split(/\s+/).includes('type-field-row');
        if (s === '[name="request_id"]') return this.name === 'request_id';
        if (s === '[name="version"]') return this.name === 'version';
        if (s === 'input[name]') return this.tagName === 'INPUT' && Boolean(this.name);
        if (s === 'textarea[name]') return this.tagName === 'TEXTAREA' && Boolean(this.name);
        if (s === 'select[name]') return this.tagName === 'SELECT' && Boolean(this.name);
        if (/^[a-z]+$/.test(s)) return this.tagName === s.toUpperCase();
        const place = /^\[data-git-place="(\d+)"\] (.+)$/.exec(s);
        if (place) return this.matches(place[2]!) && this.closest('[data-git-place]')?.dataset.gitPlace === place[1];
        const dataMatch = /^\[data-git-([a-z-]+)\]$/.exec(s);
        if (dataMatch) {
          const camel = 'git' + dataMatch[1]!.replace(/(^|-)([a-z])/g, (_, __, ch: string) => ch.toUpperCase());
          return camel in this.dataset;
        }
        const pullMatch = /^\[data-pull-([a-z-]+)\]$/.exec(s);
        if (pullMatch) {
          const camel = 'pull' + pullMatch[1]!.replace(/(^|-)([a-z])/g, (_, __, ch: string) => ch.toUpperCase());
          return camel in this.dataset;
        }
        return false;
      });
    }
    closest(selector: string): StubElement | null {
      for (let node: StubElement | null = this; node; node = node.parent) if (node.matches(selector)) return node;
      return null;
    }
    querySelectorAll(selector: string): StubElement[] {
      const found: StubElement[] = [];
      const walk = (node: StubElement) => {
        for (const child of node.children) {
          if (child.matches(selector)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
    querySelector(selector: string): StubElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  }
  class StubInputElement extends StubElement {
    constructor(type = 'text', name = '', value = '') {
      super('input');
      this.type = type; this.name = name; this.value = value; this.defaultValue = value;
    }
  }
  class StubTextAreaElement extends StubElement {
    constructor(name = '', value = '') {
      super('textarea');
      this.name = name; this.value = value; this.defaultValue = value;
    }
  }
  class StubSelectElement extends StubElement {
    options: Array<{ value: string; selected: boolean; defaultSelected: boolean }> = [];
    selectedIndex = 0;
    constructor(name = '') { super('select'); this.name = name; }
  }
  class StubFormElement extends StubElement {
    readonly elements = {
      namedItem: (name: string) => this.querySelectorAll('input[name], textarea[name], select[name]').find(el => el.name === name) ?? null,
    };
    constructor() { super('form'); }
  }

  const makeDocument = () => {
    const captureListeners = new Map<string, Set<(event: unknown) => void>>();
    const doc = {
      body: { inert: false },
      createElement: (tag: string) => new StubElement(tag),
      addEventListener(type: string, listener: (event: unknown) => void) {
        const set = captureListeners.get(type) ?? new Set();
        set.add(listener);
        captureListeners.set(type, set);
      },
      removeEventListener(type: string, listener: (event: unknown) => void) {
        captureListeners.get(type)?.delete(listener);
      },
      emitCapture(event: { type: string; target: StubElement; isTrusted: boolean; bubbles: boolean }) {
        for (const listener of captureListeners.get(event.type) ?? []) listener(event);
      },
    };
    return doc;
  };

  type PortMessage = { data: unknown };
  const portPair = () => {
    const listenersA = new Set<(event: PortMessage) => void>();
    const listenersB = new Set<(event: PortMessage) => void>();
    const portA = {
      postMessage(data: unknown) { queueMicrotask(() => { for (const fn of listenersB) fn({ data }); }); },
      addEventListener(type: string, fn: (event: PortMessage) => void) { if (type === 'message') listenersA.add(fn); },
    };
    const portB = {
      postMessage(data: unknown) { queueMicrotask(() => { for (const fn of listenersA) fn({ data }); }); },
      addEventListener(type: string, fn: (event: PortMessage) => void) { if (type === 'message') listenersB.add(fn); },
    };
    return { portA, portB };
  };

  const settled = async () => {
    for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve));
  };

  const mountTeamFrame = (owner: { actor_id: string; plugin_id: string; install_id: string; project_id: string }) => {
    const doc = makeDocument();
    const ac = new AbortController();
    const cleanups: Array<() => void> = [];
    const scope = {
      get alive() { return !ac.signal.aborted; },
      signal: ac.signal,
      assertCurrent() { if (ac.signal.aborted) throw new Error('aborted'); },
      own(fn: () => void) { cleanups.push(fn); },
    };
    const { childDrafts, pageDrafts } = browserModule('plugin-frame/frame-io', {
      document: doc,
      HTMLInputElement: StubInputElement,
      HTMLTextAreaElement: StubTextAreaElement,
      navigator: { locks: { request: (_name: string, fn: () => unknown) => fn() } },
      AbortController,
      Event,
      CustomEvent,
      Promise,
      Set,
      Map,
      WeakMap,
      WeakSet,
      Object,
      Array,
      JSON,
      Error,
      Symbol,
      queueMicrotask,
      setTimeout,
      clearTimeout,
    }) as {
      childDrafts: (port: unknown, s: unknown, team: boolean) => UiPageDrafts;
      pageDrafts: (port: unknown, s: unknown, prefix: string, teamRequest: (body: Record<string, unknown>) => Promise<unknown>) => (msg: unknown) => Promise<void>;
    };
    const { portA, portB } = portPair();
    const onParentDraft = pageDrafts(portB, scope, 'team-frame:', async body => teamPageDraft(home, owner, body));
    portB.addEventListener('message', event => {
      const data = event.data as { type?: string };
      if (data?.type === 'draft') void onParentDraft(data);
    });
    const drafts = childDrafts(portA, scope, true);
    const typeInto = (field: StubElement, next: string, trusted = true) => {
      doc.emitCapture({ type: 'beforeinput', target: field, isTrusted: trusted, bubbles: true });
      field.value = next;
      const inputEvent = { type: 'input', target: field, isTrusted: trusted, bubbles: true };
      doc.emitCapture(inputEvent);
      field.dispatchBubble(inputEvent);
    };
    const dispose = () => { ac.abort(); for (const fn of cleanups) fn(); };
    return { doc, drafts, typeInto, signal: ac.signal, dispose };
  };

  Reflect.set(globalThis, 't', Object.assign((key: string) => key, { text: (key: string) => key }));
  Reflect.set(globalThis, 'HTMLElement', StubElement);
  Reflect.set(globalThis, 'HTMLFormElement', StubFormElement);
  Reflect.set(globalThis, 'HTMLSelectElement', StubSelectElement);
  Reflect.set(globalThis, 'HTMLInputElement', StubInputElement);
  Reflect.set(globalThis, 'HTMLTextAreaElement', StubTextAreaElement);
  Reflect.set(globalThis, 'window', {});

  const recoverByPlugin = (pluginId: string) =>
    readSqliteStore(homeSqlitePath(home, 'home'), db =>
      recoverPageDrafts(db).filter(draft => draft.owner === pluginId).map(draft => [draft.key, draft.text]).sort());

  // 1) Goals KeptForm (single + repeated controls + untouched team prefill + remount) AND Goals plan:* JSON string
  const goalsOwner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: 'goals', install_id: 'inst-g', project_id: 'proj-1' };
  // Goal, event, template, template version, request and answer version identify a draft.
  const agreementDraft = 'form:["goal-1","agreement",null,null,null,null]';
  const makeGoalsDom = (doc: ReturnType<typeof makeDocument>) => {
    const root = new StubElement('div');
    root.ownerDocument = doc;
    root.dataset.goalView = 'goal-1';
    const form = new StubFormElement();
    form.dataset.eventForm = 'agreement';
    const status = new StubElement('div');
    status.dataset.formStatus = '';
    status.hidden = true;
    const outcome = new StubTextAreaElement('outcome', 'Ship Monday');
    const summary = new StubTextAreaElement('summary', 'Team secret summary');
    const reason = new StubTextAreaElement('reason', '');
    const row0 = new StubElement('div'); row0.className = 'type-field-row';
    const fieldName0 = new StubInputElement('text', 'field_name', 'Team A');
    row0.append(fieldName0);
    const row1 = new StubElement('div'); row1.className = 'type-field-row';
    const fieldName1 = new StubInputElement('text', 'field_name', 'Team B');
    row1.append(fieldName1);
    form.append(status, outcome, summary, reason, row0, row1);

    const planForm = new StubFormElement();
    planForm.dataset.goalTreeDecisionForm = '';
    planForm.dataset.goalTreeProposalId = 'prop-1';
    const planText = new StubTextAreaElement('reason', 'Team context: ');
    planForm.append(planText);

    const planQuotedForm = new StubFormElement();
    planQuotedForm.dataset.goalTreeDecisionForm = '';
    planQuotedForm.dataset.goalTreeProposalId = 'prop-quoted';
    const planQuotedText = new StubTextAreaElement('reason', '');
    planQuotedForm.append(planQuotedText);

    root.append(form, planForm, planQuotedForm);
    return { root, form, outcome, summary, reason, fieldName0, fieldName1, planForm, planText, planQuotedForm, planQuotedText };
  };

  {
    const frame = mountTeamFrame(goalsOwner);
    Reflect.set(globalThis, 'document', frame.doc);
    const dom = makeGoalsDom(frame.doc);
    const goals = formDrafts({ root: dom.root as never, drafts: frame.drafts, signal: frame.signal, failed: () => undefined });

    // Untrusted synthetic input on summary MUST NOT leak team prefill or untrusted text.
    frame.typeInto(dom.summary, 'Team secret summary injected', false);
    // Trusted edits on outcome, reason, and second repeated field_name row.
    frame.typeInto(dom.outcome, 'Ship Tuesday');
    frame.typeInto(dom.reason, 'My own reason');
    frame.typeInto(dom.fieldName1, 'Team B mine');
    // Plan reason: programmatic/untrusted edit first (must not recover), then trusted edit over team prefill.
    frame.typeInto(dom.planText, 'Team context: untrusted', false);
    await settled();
    assert.equal(recoverByPlugin('goals').some(([k]) => k!.includes('plan:prop-1')), false, 'untrusted plan edit must not recover');
    dom.planText.value = 'Team context: ';
    frame.typeInto(dom.planText, 'Team context: approve with caveats');
    // Literal quotes inside a DraftStore JSON string must survive verbatim (Decision 91).
    frame.typeInto(dom.planQuotedText, '"quoted note"');
    // Literal quotes inside a raw string (non-DraftStore) must also survive verbatim.
    const rawField = new StubTextAreaElement('raw_note', '');
    frame.typeInto(rawField, '"literal quotes"');
    await frame.drafts.write('raw-note:1', '"literal quotes"');
    await settled();

    assert.deepEqual(recoverByPlugin('goals'), [
      [JSON.stringify(['inst-g', agreementDraft, '\0["field_name",1]']), ' mine'],
      [JSON.stringify(['inst-g', agreementDraft, 'outcome']), 'Tuesday'],
      [JSON.stringify(['inst-g', agreementDraft, 'reason']), 'My own reason'],
      [JSON.stringify(['inst-g', 'plan:prop-1', null]), 'approve with caveats'],
      [JSON.stringify(['inst-g', 'plan:prop-quoted', null]), '"quoted note"'],
      [JSON.stringify(['inst-g', 'raw-note:1', null]), '"literal quotes"'],
    ].sort());

    void goals;
    frame.dispose();
  }

  // Reload/remount continuation for Goals KeptForm AND Goals plan:* JSON string
  {
    const frame = mountTeamFrame(goalsOwner);
    Reflect.set(globalThis, 'document', frame.doc);
    const dom = makeGoalsDom(frame.doc);
    const goals = formDrafts({ root: dom.root as never, drafts: frame.drafts, signal: frame.signal, failed: () => undefined });
    await goals.restore(dom.form as never);
    await goals.restorePlans(dom.root as never);
    assert.equal(dom.outcome.value, 'Ship Tuesday');
    assert.equal(dom.planText.value, 'Team context: approve with caveats');

    // Edit outcome & planText further after reload without touching reason or fieldName1.
    frame.typeInto(dom.outcome, 'Ship Tuesday evening');
    frame.typeInto(dom.planText, 'Team context: approve with caveats please');
    await settled();

    assert.deepEqual(recoverByPlugin('goals'), [
      [JSON.stringify(['inst-g', agreementDraft, '\0["field_name",1]']), ' mine'],
      [JSON.stringify(['inst-g', agreementDraft, 'outcome']), 'Tuesday evening'],
      [JSON.stringify(['inst-g', agreementDraft, 'reason']), 'My own reason'],
      [JSON.stringify(['inst-g', 'plan:prop-1', null]), 'approve with caveats please'],
      [JSON.stringify(['inst-g', 'plan:prop-quoted', null]), '"quoted note"'],
      [JSON.stringify(['inst-g', 'raw-note:1', null]), '"literal quotes"'],
    ].sort());

    // Programmatic overwrite of plan:prop-quoted without trusted input fails closed (even after identical re-save).
    const planStore = new DraftStore(frame.drafts);
    await planStore.read('plan:prop-quoted');
    await planStore.write('plan:prop-quoted', '"quoted note"');
    assert.equal(recoverByPlugin('goals').some(([k, text]) => k!.includes('plan:prop-quoted') && text === '"quoted note"'), true);
    await planStore.write('plan:prop-quoted', 'Replaced by team text');
    assert.equal(recoverByPlugin('goals').some(([k]) => k!.includes('plan:prop-quoted')), false, 'programmatic overwrite drops prior typed_base');

    frame.dispose();
  }

  // 2) Git form-drafts (`git.edit.v1:<ws>`): programmatic prefill zero-leak, trusted deltas, commit reconcile clear, and reused-element baseline reset
  const gitOwner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: 'git', install_id: 'inst-git', project_id: 'proj-1' };
  {
    const frame = mountTeamFrame(gitOwner);
    Reflect.set(globalThis, 'document', frame.doc);
    const root = new StubElement('div');
    root.ownerDocument = frame.doc;
    const message = new StubTextAreaElement('', ''); message.dataset.gitCommitMessage = '';
    const prTitle = new StubTextAreaElement('', ''); prTitle.dataset.gitPrTitle = '';
    const prBody = new StubTextAreaElement('', ''); prBody.dataset.gitPrBody = '';
    const prBase = new StubSelectElement(''); prBase.dataset.gitPrBase = '';
    const prDraft = new StubInputElement('checkbox', '', ''); prDraft.dataset.gitPrDraft = '';
    const conflictText = new StubTextAreaElement('', ''); conflictText.dataset.gitConflictText = '';
    const draftStatus = new StubElement('div'); draftStatus.dataset.gitDraftStatus = '';
    const draftNote = new StubElement('span'); draftNote.dataset.gitDraftNote = '';
    const draftRetry = new StubElement('button'); draftRetry.dataset.gitDraftRetry = '';
    root.append(message, prTitle, prBody, prBase, prDraft, conflictText, draftStatus, draftNote, draftRetry);

    const page = {
      workspace: 'ws-1',
      generation: 1,
      formDraft: null,
      conflictDraft: null,
      drafts: null,
      message,
      conflictText,
      resultSelection: { kind: 'list' },
      host: { drafts: frame.drafts },
      lifetime: {
        get alive() { return !frame.signal.aborted; },
        visible: true,
        signal: frame.signal,
        listen(target: EventTarget, name: string, cb: (event: Event) => void) {
          target.addEventListener(name, cb, { signal: frame.signal });
        },
      },
      q: (selector: string) => root.querySelector(selector)!,
      hooks: { paintFoot() {}, openConflict: async () => {}, refresh: async () => {} },
    } as unknown as GitPage;

    installFormDrafts(page);
    assert.equal(message.name, 'message');
    assert.equal(prTitle.name, 'prTitle');
    assert.equal(prBody.name, 'prBody');
    assert.equal(await loadForm(page, 'ws-1', 1), true);

    // Programmatic team prefills (MERGE_MSG + branch name) must recover nothing on their own.
    message.value = "Merge branch 'secret-team'";
    prTitle.value = 'feature/secret-team';
    rememberForm(page);
    await settled();
    assert.deepEqual(recoverByPlugin('git'), [], 'programmatic Git prefills must never leak');

    // Trusted user edits over team prefills recover only typed deltas.
    frame.typeInto(message, "Merge branch 'secret-team' - resolved");
    frame.typeInto(prTitle, 'feature/secret-team: add T7 tests');
    frame.typeInto(prBody, 'Verified locally');
    await settled();
    assert.deepEqual(recoverByPlugin('git'), [
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'message']), ' - resolved'],
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'prBody']), 'Verified locally'],
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'prTitle']), ': add T7 tests'],
    ].sort());

    // Succeeded commit reconciliation clears committed message from recovery while keeping unsent PR fields.
    await rememberOperation(page, 'op-1', { action: 'commit', message: "Merge branch 'secret-team' - resolved" });
    await reconcileEdits(page, [{ operation_id: 'op-1', review_id: 'rev-1', tool: 'git.commit', outcome: 'succeeded', requested_at: '2026-12-27T00:00:00.000Z' }]);
    await settled();
    assert.equal(message.value, '');
    assert.deepEqual(recoverByPlugin('git'), [
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'prBody']), 'Verified locally'],
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'prTitle']), ': add T7 tests'],
    ].sort());

    // Reused DOM textarea: new programmatic team prefill + new user suffix must reset baseline to the new prefill.
    message.value = "Merge branch 'next-secret'";
    rememberForm(page);
    await settled();
    assert.equal(recoverByPlugin('git').some(([k]) => k!.includes('"message"')), false, 'new programmatic prefill on reused textarea must not recover');
    frame.typeInto(message, "Merge branch 'next-secret' ok");
    await settled();
    assert.deepEqual(recoverByPlugin('git'), [
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'message']), ' ok'],
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'prBody']), 'Verified locally'],
      [JSON.stringify(['inst-git', 'git.edit.v1:ws-1', 'prTitle']), ': add T7 tests'],
    ].sort());

    frame.dispose();
  }

  // 2b) P1-11: Git ConflictDraft (whole-file + custom block) & ReviewDraft (summary + inline jot) T7 recovery
  {
    const conflictOwner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: 'git-conflict', install_id: 'inst-git-c', project_id: 'proj-1' };
    const frame = mountTeamFrame(conflictOwner);
    Reflect.set(globalThis, 'document', frame.doc);
    const root = new StubElement('div');
    root.ownerDocument = frame.doc;
    const message = new StubTextAreaElement('', ''); message.dataset.gitCommitMessage = '';
    const prTitle = new StubTextAreaElement('', ''); prTitle.dataset.gitPrTitle = '';
    const prBody = new StubTextAreaElement('', ''); prBody.dataset.gitPrBody = '';
    const prBase = new StubSelectElement(''); prBase.dataset.gitPrBase = '';
    const prDraft = new StubInputElement('checkbox', '', ''); prDraft.dataset.gitPrDraft = '';
    const conflictText = new StubTextAreaElement('', ''); conflictText.dataset.gitConflictText = '';
    const places = new StubElement('ol'); places.dataset.gitConflictPlaces = '';
    const earlier = new StubElement('div'); earlier.dataset.gitConflictEarlier = '';
    const conflictChanged = new StubElement('div'); conflictChanged.dataset.gitConflictChanged = '';
    const conflictLeft = new StubElement('span'); conflictLeft.dataset.gitConflictLeft = '';
    const conflictState = new StubElement('span'); conflictState.dataset.gitConflictState = '';
    const conflictRaw = new StubElement('button'); conflictRaw.dataset.gitConflictRaw = '';
    conflictRaw.append(new StubElement('span'));
    const conflictResolve = new StubElement('button'); conflictResolve.dataset.gitConflictResolve = '';
    const conflictKeepEdit = new StubElement('button'); conflictKeepEdit.dataset.gitConflictKeepEdit = '';
    const conflictUseDisk = new StubElement('button'); conflictUseDisk.dataset.gitConflictUseDisk = '';
    const draftStatus = new StubElement('div'); draftStatus.dataset.gitDraftStatus = '';
    const draftNote = new StubElement('span'); draftNote.dataset.gitDraftNote = '';
    const draftRetry = new StubElement('button'); draftRetry.dataset.gitDraftRetry = '';
    const pullsBox = new StubElement('div'); pullsBox.dataset.gitPulls = '';
    root.append(message, prTitle, prBody, prBase, prDraft, conflictText, places, earlier, conflictChanged, conflictLeft, conflictState, conflictRaw, conflictResolve, conflictKeepEdit, conflictUseDisk, draftStatus, draftNote, draftRetry, pullsBox);

    const disk = 'head\n<<<<<<< ours\nteam-ours\n=======\nteam-theirs\n>>>>>>> theirs\ntail\n';
    const page = {
      workspace: 'ws-c',
      generation: 1,
      busy: false,
      waiting: null,
      summary: { merging: false },
      formDraft: null,
      conflictDraft: null,
      conflictSides: { ours: 'ours', theirs: 'theirs' },
      drafts: null,
      message,
      conflictText,
      body: root,
      resultSelection: { kind: 'conflict', path: 'src/a.ts' },
      host: { drafts: frame.drafts, root },
      lifetime: {
        get alive() { return !frame.signal.aborted; },
        visible: true,
        signal: frame.signal,
        listen(target: EventTarget, name: string, cb: (event: Event) => void) {
          target.addEventListener(name, cb, { signal: frame.signal });
        },
      },
      q: (selector: string) => root.querySelector(selector)!,
      hooks: { paintFoot() {}, openConflict: async () => {}, refresh: async () => {}, prepare: async () => {} },
    } as unknown as GitPage;

    const { installConflicts } = await import('../plugins/native/git/src/browser/diff.js');
    installFormDrafts(page);
    installConflicts(page);
    assert.equal(conflictText.name, 'conflictText');

    // Open conflict: programmatic disk prefill and choosing ours/theirs must recover NOTHING.
    const cKey = await conflictKey('ws-c', 'src/a.ts');
    const cEntry = await page.drafts!.read(cKey);
    page.conflictDraft = { path: 'src/a.ts', entry: cEntry as never, disk, revision: 'r1' };
    conflictText.value = disk;

    const placeRow = new StubElement('li'); placeRow.dataset.gitPlace = '0';
    const takeOurs = new StubElement('button'); takeOurs.dataset.gitTake = 'ours';
    placeRow.append(takeOurs);
    places.append(placeRow);
    takeOurs.dispatchBubble({ type: 'click', target: takeOurs, isTrusted: true, bubbles: true });
    await settled();
    assert.deepEqual(recoverByPlugin('git-conflict'), [], 'choosing ours/theirs must not leak team conflict code');

    // Custom block edit in [data-git-own] recovers ONLY the user-typed delta, never ours/theirs.
    const ownArea = new StubTextAreaElement('conflictOwn', 'team-ours\nteam-theirs');
    ownArea.id = 'git-conflict-own-0';
    ownArea.dataset.gitOwn = '';
    const ownUse = new StubElement('button'); ownUse.dataset.gitOwnUse = '';
    placeRow.append(ownArea, ownUse);
    frame.typeInto(ownArea, 'team-ours\nteam-theirs\nmy custom fix');
    ownUse.dispatchBubble({ type: 'click', target: ownUse, isTrusted: true, bubbles: true });
    await settled();
    const afterCustom = recoverByPlugin('git-conflict');
    assert.equal(afterCustom.some(([, text]) => text!.includes('my custom fix')), true, 'custom conflict edit recovers user-typed text');
    assert.equal(afterCustom.some(([, text]) => text!.includes('team-ours') || text!.includes('team-theirs')), false, 'team conflict sides never leak');

    // Whole-file edit in conflictText recovers ONLY the user-typed delta over disk.
    conflictText.value = disk;
    frame.typeInto(conflictText, disk + '// my whole-file note\n');
    await settled();
    assert.deepEqual(recoverByPlugin('git-conflict'), [
      [JSON.stringify(['inst-git-c', cKey, 'conflictText']), '// my whole-file note\n'],
    ]);

    // ReviewDraft (summary + inline jot): recovers only trusted typed text and clears when emptied.
    const reviewState = {
      workspace: 'ws-c',
      open: 42,
      detail: { number: 42, state: 'open', mine: false, head_sha: 'abc123' },
      talk: null,
      fixes: null,
      review: { ...NO_REVIEW },
      sends: [],
      posted: null,
      clock: 0,
      card: null,
      trouble: null,
      checking: null,
      behind: false,
      cardElement: { now: null },
      asking: { now: null },
    };
    const on = {
      page,
      state: reviewState,
      current: () => true,
      draw() {},
      reveal() {},
      again: async () => {},
    } as unknown as WritingPage;

    const summaryArea = new StubTextAreaElement('summary', '');
    summaryArea.dataset.pullSummary = '';
    const jotArea = new StubTextAreaElement('note', '');
    jotArea.id = 'git-pull-note:src/a.ts:after:10';
    jotArea.dataset.pullJot = '';
    pullsBox.append(summaryArea, jotArea);

    // Synthetic/untrusted summary input recovers nothing.
    frame.typeInto(summaryArea, 'untrusted summary', false);
    written(on, summaryArea as unknown as HTMLTextAreaElement);
    await settled();
    assert.equal(recoverByPlugin('git-conflict').some(([k]) => k!.includes('pull-review:ws-c:42')), false, 'untrusted review summary must not recover');

    // Trusted summary + inline jot both recover cleanly.
    summaryArea.value = '';
    frame.typeInto(summaryArea, 'Looks good overall');
    written(on, summaryArea as unknown as HTMLTextAreaElement);
    pressLine(on, { path: 'src/a.ts', line: 10, side: 'after' });
    frame.typeInto(jotArea, 'Check null handling here');
    written(on, jotArea as unknown as HTMLTextAreaElement);
    writing(on, 'jot-keep', '', false);
    await settled();
    assert.deepEqual(
      recoverByPlugin('git-conflict').filter(([k]) => k!.includes('pull-review:ws-c:42')),
      [
        [JSON.stringify(['inst-git-c', 'pull-review:ws-c:42', '\0["note","git-pull-note:src/a.ts:after:10"]']), 'Check null handling here'],
        [JSON.stringify(['inst-git-c', 'pull-review:ws-c:42', 'summary']), 'Looks good overall'],
      ].sort(),
    );

    frame.dispose();
  }

  // 3) Server validation: typedJson requires typedBase and a valid JSON string value.
  assert.throws(() => teamPageDraft(home, goalsOwner, { key: 'bad-1', value: '"ok"', typedJson: true }), { code: 'actions.input_invalid' });
  assert.throws(() => teamPageDraft(home, goalsOwner, { key: 'bad-2', value: '{"not":"string"}', typedBase: '', typedJson: true }), { code: 'actions.input_invalid' });
  assert.throws(() => teamPageDraft(home, goalsOwner, { key: 'bad-3', value: 'not-json', typedBase: '', typedJson: true }), { code: 'actions.input_invalid' });
});
