import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {AssistantService, AssistantStore, ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME} from '@molis-ai/molis-work-app-local-host/testing';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {ensureStorageSpace, homeSqlitePath, openBaselineHomeSqlite, readSqliteStore, releaseHeldHomeSqlite, teamStorageSpace} from '@molis-ai/molis-work-storage';
import {recoverAssistantDrafts} from '../apps/local-host/dist/assistant/assistant-store.js';
import {insertedText} from '@molis-ai/molis-work-host-base';
import {heldDraftTexts, recoverPageDrafts, teamPageDraft} from '../apps/local-host/dist/team-page-drafts.js';
import {pendingTeamDrafts} from '../apps/local-host/dist/team-spaces.js';
import {assistantModule} from './fixtures/assistant-browser-module.js';
import {personalSpace} from './fixtures/assistant-partition.js';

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
