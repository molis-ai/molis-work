import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import {
  LocalProjectDatabase, MolisWorkLocalHost, molisWorkHostProjectReference, openProjectVersionStores,
} from '@molis-ai/molis-work-app-local-host';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import { IMPORTED_DOCUMENT_TYPE } from '@molis-ai/molis-work-contracts/modules/artifacts';
import { ArtifactsModule, artifactOriginalPath, storeArtifactOriginal } from '@molis-ai/molis-work-module-artifacts';
import { createProjectGuidance } from '@molis-ai/molis-work-module-projects';
import { PAGES_SUBJECT_KIND, pagesActions } from '@molis-ai/molis-work-plugin-pages';
import { canonicalJsonText } from '@molis-ai/molis-work-plugin-sdk';
import { projectApprovalRules, projectReviewDecisions } from '@molis-ai/molis-work-service-permissions';
import { LocalSqliteJournal } from '@molis-ai/molis-work-storage';
import { GoalProjectApplication, boardSnapshot } from './goal-application.ts';
import { openPagesStore, openTodoSyncStore } from './plugin-sync-stores.ts';
import { prepareSyncTestHome } from './runtime-personal-sync.ts';

const actorId = 'alice';
const todoAccess = { actor: 'user', actorId };
export const projectCopyPlugins = ['goals', 'pages', 'todo'];
const noop = () => {};
export const projectCopyTitle = 'Portable project';
const draft = 'Unpublished draft';
const pageBodies = ['Initial document', 'Revised document'];
const guidanceBodies = ['Protect the originals', 'Preserve the original bytes'];
const approvalReason = 'A person must approve release';

function guidanceStore(store) {
  return createProjectGuidance({
    db: store.db, journal: new LocalSqliteJournal(store.db),
    requestHash: value => createHash('sha256').update(canonicalJsonText(value)).digest('hex'),
  });
}

export async function seedLocalProject(home, inputFile) {
  prepareSyncTestHome(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
    const withCatalog = host.configurePersonalPlanning(home, access.withCatalog);
    const project = await withCatalog({ homeDirectory: home }, async catalog => {
      const row = await catalog.createProject({ display_name: projectCopyTitle, actor_id: actorId });
      for (const plugin_id of projectCopyPlugins) {
        if (!catalog.listProjectPlugins(row.project_id).includes(plugin_id)) {
          catalog.addProjectPlugin({ project_id: row.project_id, plugin_id, actor_id: actorId });
        }
      }
      await catalog.createProject({ display_name: 'Unselected project', actor_id: actorId });
      return row;
    });
    const projectId = project.project_id;
    const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
    await host.withProject(reference, () => {}, { activatePlugins: true });
    const caller = await host.localPersonContext(reference);
    const actions = bindActionClient(host.actionClient(reference), () => caller);
    const pages = openPagesStore(home, projectId);
    let page;
    try {
      const folder = pages.createFolder({ title: 'Release documents' });
      page = pages.create({ title: 'Release brief', folder_id: folder.id });
    } finally { pages.close(); }
    for (const markdown of pageBodies) {
      await actions.invoke(pagesActions.update, { id: page.id, markdown });
      await actions.invoke(pagesActions.promote, { id: page.id });
    }
    await actions.invoke(pagesActions.update, { id: page.id, markdown: draft });
    const todos = openTodoSyncStore(home, projectId);
    try { todos.create({ title: 'Review release', notes: 'Check the attachment' }, todoAccess); }
    finally { todos.close(); }
    const original = await storeArtifactOriginal(home, projectId, inputFile);
    const decisionId = await host.withProject(reference, async ({ store }) => {
      const app = new GoalProjectApplication(store);
      const base = { project_id: projectId, actor_id: 'runtime', actor_kind: 'runtime' };
      for (const [goal_id, title] of [['parent', 'Release'], ['child', 'Documentation'], ['dependency', 'Verification']]) {
        app.goalEvents.createIntent({ ...base, goal_id, title, outcome: 'Outcome for ' + title, idempotency_key: goal_id });
      }
      for (const [target, type] of [['parent', 'part_of'], ['dependency', 'depends_on']]) {
        app.goals.commands.addRelation(projectId, { from_goal_id: 'child', to_goal_id: target, type, reason: 'Release plan' },
          { actor_id: actorId, idempotency_key: type });
      }
      const guidance = guidanceStore(store);
      const confirmed = { user_confirmed: true, source_refs: [], kind: 'constraint' };
      const { entry } = guidance.add(projectId, actorId, { ...confirmed, content: guidanceBodies[0], idempotency_key: 'guidance-initial' });
      guidance.update(projectId, actorId, {
        ...confirmed, guidance_id: entry.guidance_id, action: 'edit', content: guidanceBodies[1], idempotency_key: 'guidance-revision',
      });
      const approvals = projectApprovalRules(store.db, projectId), now = new Date().toISOString();
      await approvals.change({ kind: 'set', expected_revision: approvals.read().revision, scope: { kind: 'project_default' },
        requires_person: true, reason: approvalReason }, actorId, now, { beforeEffect: async () => {}, assertCurrent: noop });
      const owner = { project_id: projectId, scope: 'project', provider_id: 'system.acceptance' };
      const decision = store.db.transaction(() => projectReviewDecisions(store.db, projectId).commit({
        reference: { owner: { ...owner, kind: 'trusted-decision' }, id: 'original-release', version: 'original-v1' },
        choice_id: 'accept', request_key: 'original-release',
      }, { actor_id: actorId, source: { kind: 'person', actor_id: actorId, entry: {
        source: 'web', conversation_ref: 'source-review', message_ref: 'confirm-release',
      } } }, { version: 'original-v1' }, { publisher_signature: 'system:system.acceptance', review: {
        target: { owner: { ...owner, kind: 'system' }, subject: { kind: 'release', id: 'original' }, version: 'original-v1' },
        requirements: [],
      } }, now, noop)).immediate().record;
      const artifacts = new ArtifactsModule({ db: store.db, appendEvent: store.appendEvent.bind(store), eventCursor: store.eventCursor.bind(store) });
      artifacts.commands.registerVersion({
        project_id: projectId, artifact_id: 'original-attachment', version: 1, actor_id: actorId,
        artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1, origin: { kind: 'imported', file_name: 'release.bin' },
        title: 'Release archive', media_type: 'application/octet-stream',
        producer: { plugin_id: 'c12b8e72-eaf4-48a7-9f77-6407e2a7b45a', plugin_version: '1.0.0', binding_signature: 'synthetic' },
        content: { kind: 'inline', payload: { original_file: { filename: 'release.bin', mime: 'application/octet-stream', ...original } } },
      });
      return decision.decision_id;
    });
    return { project, digest: original.sha256, decisionId };
  } finally { await host.close(); }
}

export function readProject(home, project, digest) {
  const projectId = project.project_id;
  const pages = openPagesStore(home, projectId), todos = openTodoSyncStore(home, projectId);
  const store = new LocalProjectDatabase(project.database_path);
  try {
    const [page, ...otherPages] = pages.list();
    const [folder, ...otherFolders] = pages.listFolders();
    assert.equal(otherPages.length + otherFolders.length, 0);
    assert.ok(page, "copied project must contain its Pages document");
    assert.ok(folder, "copied project must contain its Pages folder");
    assert.equal(page.folder_id, folder.id);
    assert.equal(folder.title, 'Release documents');
    const artifacts = openProjectVersionStores(store).artifacts.query;
    const versions = artifacts.listArtifactVersions(projectId, page.artifact_id).sort((a, b) => a.version - b.version);
    const imported = artifacts.listArtifacts(projectId).find(row => row.origin.kind === 'imported');
    const goals = boardSnapshot(store, projectId);
    const app = new GoalProjectApplication(store);
    const histories = goals.goals.map(({ title, goal_id }) => [title, app.goalEvents.listEvents(projectId, goal_id, { limit: 20 }).events
      .map(event => [event.event_id, { kind: event.kind, type: event.type, operation: event.kind === 'system' ? event.payload.operation : null }])]).sort();
    return {
      page: pages.get(page.id), folderId: folder.id, versions, imported,
      attachment: readFileSync(artifactOriginalPath(home, projectId, digest)),
      todos: todos.list(todoAccess), goals: goals.goals, relations: goals.relations, histories,
      guidance: guidanceStore(store).read(projectId), rules: projectApprovalRules(store.db, projectId).read().rules,
      decisions: projectReviewDecisions(store.db, projectId).recent(20),
    };
  } finally { store.close(); todos.close(); pages.close(); }
}

export function verifyProjectContent(copied, original, bytes, {team = false} = {}) {
  assert.notEqual(copied.page.id, original.page.id);
  assert.notEqual(copied.folderId, original.folderId);
  assert.notEqual(copied.page.artifact_id, original.page.artifact_id);
  assert.equal(copied.page.artifact_version, 2);
  assert.match(JSON.stringify(copied.page.body), new RegExp(draft));
  assert.deepEqual(copied.versions.map(version => version.version), [1, 2]);
  assert.equal(copied.versions[1].supersedes_version, 1);
  for (const [index, version] of copied.versions.entries()) {
    assert.equal(version.origin.subject.kind, PAGES_SUBJECT_KIND);
    assert.equal(version.origin.subject.id, copied.page.id);
    assert.equal(version.metadata.page_id, copied.page.id);
    assert.equal(version.payload.page_id, copied.page.id);
    assert.match(JSON.stringify(version.payload.body), new RegExp(pageBodies[index]));
  }
  assert.equal(copied.imported.title, 'Release archive');
  assert.notEqual(copied.imported.artifact_id, original.imported.artifact_id);
  assert.deepEqual(copied.imported.payload, original.imported.payload);
  assert.deepEqual(copied.attachment, bytes);
  assert.equal(copied.todos.length, 1);
  assert.notEqual(copied.todos[0].id, original.todos[0].id);
  assert.equal(copied.todos[0].title, 'Review release');
  assert.equal(copied.todos[0].notes, 'Check the attachment');
  const titles = new Map(copied.goals.map(goal => [goal.goal_id, goal.title]));
  assert.deepEqual([...titles.values()].sort(), ['Documentation', 'Release', 'Verification']);
  assert.ok(original.goals.every(goal => !titles.has(goal.goal_id)));
  assert.deepEqual(copied.goals.map(goal => goal.outcome).sort(), original.goals.map(goal => goal.outcome).sort());
  assert.deepEqual(copied.relations.map(relation => [
    titles.get(relation.from_goal_id), relation.type, titles.get(relation.to_goal_id),
  ]).sort(), [['Documentation', 'depends_on', 'Verification'], ['Documentation', 'part_of', 'Release']]);
  assert.ok(copied.histories.every(([, events]) => events.length > 0));
  assert.deepEqual(copied.histories.map(([title, events]) => [title, events.map(([, type]) => type)]),
    original.histories.map(([title, events]) => [title, events.map(([, type]) => type)]));
  assert.ok(copied.histories.flatMap(([, events]) => events).every(([id]) =>
    !original.histories.some(([, sourceEvents]) => sourceEvents.some(([sourceId]) => sourceId === id))));
  assert.deepEqual(copied.guidance.revisions.map(row => [row.revision, row.content]).sort(),
    [[1, guidanceBodies[0]], [2, guidanceBodies[1]]]);
  assert.equal(copied.guidance.entries[0].content, guidanceBodies[1]);
  assert.notEqual(copied.guidance.entries[0].guidance_id, original.guidance.entries[0].guidance_id);
  if (team) {
    assert.deepEqual(copied.rules, []);
  } else {
    assert.equal(copied.rules.length, 1);
    assert.deepEqual([copied.rules[0].scope, copied.rules[0].requires_person, copied.rules[0].reason],
      [{ kind: 'project_default' }, true, approvalReason]);
    assert.notEqual(copied.rules[0].id, original.rules[0].id);
  }
  assert.deepEqual(copied.decisions, [], 'the original decision cannot authorize the copied project');
}
