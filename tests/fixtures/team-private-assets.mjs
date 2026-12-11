import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { ASSISTANT_PLUGIN_ID } from '@molis-ai/molis-work-contracts/services/assistant';
import { homeAgentDefinitions, syncDocumentFiles, memoryRuntimePolicy, prologueMemoryBackend } from '@molis-ai/molis-work-app-local-host';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { APPEARANCE_HOME_TABLES } from '@molis-ai/molis-work-service-appearance';
import { AdoptionStore } from '@molis-ai/molis-work-service-blueprints';
import { createFunctionsService } from '@molis-ai/molis-work-module-judgment-rules';
import { openPersonSettings } from '@molis-ai/molis-work-service-person-settings';
import { IMAGES_CONNECTIONS_SETTING, imagesManifest } from '@molis-ai/molis-work-plugin-images';
import { createPrologueNodeAdapter } from '@molis-ai/molis-work-service-agent-host';
import { MemoryService } from '@molis-ai/molis-work-service-memory';
import { sameProjectBoards } from './board-permission.ts';
import { acquireStorageOwner, createAtomicFileDocument, readStorageSpace, createLazyFileSecretStore, openMemoryLedger, withHomeTransaction } from '@molis-ai/molis-work-storage';
import { blueprint, seedSessionIndex } from './personal-sync-platform-owners.mjs';
import { openTestShelfFiles, testShelfRoot } from '../shelf-direct-actions.ts';
import { openShelfStore, SHELF_DOCUMENT_PATH } from '@molis-ai/molis-work-module-shelf';
import { SHELF_OWNER_FILES } from '@molis-ai/molis-work-module-shelf/surface';

export function personalShelf(home) {
  const root = testShelfRoot(home);
  const authorize = () => {};
  const document = createAtomicFileDocument(join(root, SHELF_DOCUMENT_PATH), authorize);
  return openShelfStore(root, openTestShelfFiles(home), {}, undefined, {
    spaceId:readStorageSpace(home).spaceId, authorize,
    storage:{...document, files:syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize)},
  });
}

export function privateMarkers() {
  const names = ['appearance','prompt_overrides','blueprints','judgment_rules','person_settings',
    'shelf','memory','directory','key','session'];
  return Object.fromEntries(names.map(name => [name, name + '-' + randomUUID()]));
}

export async function seedPrivateAssets(home, project, root, m) {
  const actor = {actor_id:LOCAL_PERSON_ACTOR_ID, audience:'user', project_id:null};
  // An installed skin may be absent on another device. Its persisted definition ID is user data.
  withHomeTransaction(home, APPEARANCE_HOME_TABLES, db => {
    const selection = {skin:{id:m.appearance, revision:1}, font:{policy:'follow-skin'}, mono:null};
    db.prepare('INSERT OR REPLACE INTO appearance_selection VALUES(1, ?, NULL, ?)').run(JSON.stringify(selection), new Date().toISOString());
    assert.equal(JSON.parse(db.prepare('SELECT selection_json FROM appearance_selection').get().selection_json).skin.id, m.appearance);
  });
  const prompt = ASSISTANT_PLUGIN_ID + '/assistant-base';
  const definitions = homeAgentDefinitions(home);
  definitions.save(prompt, m.prompt_overrides, LOCAL_PERSON_ACTOR_ID);
  assert.equal(definitions.prompt(prompt).body, m.prompt_overrides);
  const blueprints = new AdoptionStore(home);
  const {draft} = blueprints.saveDraft(actor, {blueprint:blueprint(m.blueprints), expected_revision:null}, 'en');
  assert.equal(blueprints.draft(actor, draft.source.draft_id).blueprint.title.literal, m.blueprints);
  const rules = createFunctionsService({home, credential:() => null});
  try {
    rules.createChoice({name:m.judgment_rules, function_key:'qa_rule'});
    assert.equal(rules.getByKey('qa_rule').name, m.judgment_rules);
  } finally { rules.close(); }
  const settings = openPersonSettings(home);
  try {
    const owner = {install_id:randomUUID(), plugin_id:imagesManifest.plugin_uuid};
    settings.set(actor, owner, imagesManifest.person_settings, IMAGES_CONNECTIONS_SETTING, {label:m.person_settings});
    assert.equal(settings.get(actor, owner.install_id, imagesManifest.person_settings, IMAGES_CONNECTIONS_SETTING).value.label, m.person_settings);
  } finally { settings.close(); }
  mkdirSync(testShelfRoot(home), {recursive:true,mode:0o700});
  const shelf = personalShelf(home);
  const item = await shelf.admitFile({filename:'private.txt', bytes:Buffer.from(m.shelf)});
  assert.equal(shelf.readFile(item.item_id).bytes.toString(), m.shelf);
  const storageRoot = join(home, 'agent-runtime'), storageOwner = acquireStorageOwner(storageRoot);
  const ledger = openMemoryLedger({homeDirectory:home, storageOwner});
  let adapter, service;
  try {
    const policy = memoryRuntimePolicy(() => ({alive:() => true,
      prefsFor:(scope, id) => service.prefsFor(actor.actor_id, scope, id), forgettingPhase:() => service.forgettingPhase(),
      owners:id => ledger.owners(id), candidateOwners:id => ledger.candidateOwners(id),
      projectExists:async id => id === project.project_id, deletingProject:() => undefined}));
    adapter = await createPrologueNodeAdapter({app:{appId:'io.molis.work',appVersion:'1.0.0'}, storageRoot, storageOwner,
      boardPermission:sameProjectBoards, memory:policy, modelConfiguration:async () => { throw Error('unexpected inference'); }});
    const backend = prologueMemoryBackend(async () => adapter.memory);
    service = new MemoryService({ledger, backend});
    const caller = {...actor, consumer:'ui', person:true, current_scene:'common', purpose:'management', operation_id:randomUUID()};
    await service.write(caller, {scope:'personal', kind:'fact', text:m.memory});
    assert.ok((await backend.withCaller(caller).list('personal', actor.actor_id)).some(row => row.text === m.memory));
  } finally { await adapter?.close(); ledger.close(); storageOwner.release(); }
  const folder = join(root, m.directory);
  mkdirSync(folder);
  await withMolisWorkProjectCatalog({homeDirectory:home}, catalog => {
    const grant = catalog.addWorkspaceProject({canonical_path:folder, project_id:project.project_id, actor_id:actor.actor_id, user_confirmed:true});
    assert.equal(grant.canonical_path, folder);
  });
  const secrets = createLazyFileSecretStore(home);
  secrets.put('private-model', m.key);
  assert.equal(secrets.get('private-model'), m.key);
  const sessions = join(home,'external-sessions','fixture');
  mkdirSync(sessions, {recursive:true});
  writeFileSync(join(sessions,'transcript.jsonl'), JSON.stringify({text:m.session}));
  seedSessionIndex(home, project.project_id, m.session, sessions);
  assert.equal(JSON.parse(readFileSync(join(sessions, 'transcript.jsonl'), 'utf8')).text, m.session);
}

export function assertNoPrivateAssets(markers, bytes, location) {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  for (const [kind, marker] of Object.entries(markers)) {
    for (const value of [marker, Buffer.from(marker).toString('base64'), Buffer.from(marker).toString('hex')]) {
      assert.equal(data.includes(value), false, kind + ' appeared in ' + location);
    }
  }
}

export function inspectHome(home, inspect) {
  for (const entry of readdirSync(home, {withFileTypes:true})) {
    const path = join(home, entry.name);
    inspect(Buffer.from(entry.name), path);
    if (entry.isDirectory()) inspectHome(path, inspect);
    if (entry.isFile()) inspect(readFileSync(path), path);
  }
}
