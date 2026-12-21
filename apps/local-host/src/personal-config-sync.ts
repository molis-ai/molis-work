import { syncOwnerConnection } from './sync-owner-connections.js';
import { databaseStamp, versionedSyncRegistration } from './sync-status-revision.js';
import { appearanceSyncRevision } from '@molis-ai/molis-work-service-appearance';
import { homeSqlitePath } from '@molis-ai/molis-work-storage';
import { ActionError, LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { attentionContentReplicationDefinition } from '@molis-ai/molis-work-module-attention-resumption';
import { FUNCTIONS_HOME_TABLES, judgmentConfigReplica } from '@molis-ai/molis-work-module-judgment-rules';
import { blueprintConfigReplica, BLUEPRINTS_HOME_TABLES } from '@molis-ai/molis-work-service-blueprints';
import { HOME_LAYOUT_JOURNAL, homeLayoutOwner, SURFACE_CONFIG_JOURNAL, surfaceConfigOwner } from '@molis-ai/molis-work-service-surfaces';
import { personSettingsChanged } from './partition-platform-services.js';
import { PERSON_SETTINGS_HOME_TABLES, personSettingsConfigReplica, type PersonSettingsInstallation } from './person-settings/index.js';
import { createSyncConflictState, createSyncJsonContent } from '@molis-ai/molis-work-plugin-sdk';
import { openHomeBlockDatabase, readStorageSpace } from '@molis-ai/molis-work-storage';
import { forwardConflictPages, stableScopeConflictPages, assertPortableConfig, personalConfigReplica } from '@molis-ai/molis-work-sync-journal';
import { createProjectContentReplicaFactory, validateProjectContentReplication } from '@molis-ai/molis-work-module-sync-replication';
import { syncNamespace, type SyncRegistration, type SyncSelection } from '@molis-ai/molis-work-module-sync-replication';
import type { SyncReplicaAdapter, SyncEvent } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { PROMPT_HOME_TABLES, promptEditsReplica } from '@molis-ai/molis-work-service-prompts';
import { homePrompts } from './agent-definitions/instructions.js';
import { PLATFORM_SYNC_COLLECTIONS } from './platform-sync-catalog.js';
import { ATTENTION_SYNC_JOURNAL } from './project-database-schema.js';
import { projectPlatformSyncRegistration } from './personal-project-approval-sync.js';
import { attentionChanged } from './attention-changes.js';
import { ATTENTION_OVERVIEW_SOURCE } from './partition-platform-services.js';
import { partitionChanged } from './partition-plugin-host.js';
import { appearanceForHome } from './ui-locale-memory.js';
import { liveObservation } from './observation-live.js';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';

type Policy = () => { revision: number; selections: readonly SyncSelection[] };
const ATTENTION_KIND = 'project_attention';
const attentionDefinition = attentionContentReplicationDefinition(assertPortableConfig);
const attentionReplica = createProjectContentReplicaFactory([attentionDefinition], ATTENTION_SYNC_JOURNAL, ATTENTION_KIND);

export function personalConfigRegistrations(context: { home: string; spaceId: string; actor: string; authorize(): void;
  catalog: LocalWebCatalogRunner; readCatalog?: SyncCatalogReader; selected: Policy;
  /** The Home's installations and their declared person settings; without it no setting is portable here, so none is sent or applied. */
  personSettings?: PersonSettingsInstallation; personSettingsRevision?(): string }): SyncRegistration[] {
  const { home, spaceId, actor, catalog, readCatalog, selected } = context;
  const check = () => {
    context.authorize();
    const space = readStorageSpace(home);
    if (space?.kind !== 'personal' || space.spaceId !== spaceId || space.ownerUserId !== actor) throw new ActionError('actions.forbidden', 'Configuration sync space mismatch', { text_key: 'common.error.forbidden' });
  };
  type HomeDatabase = ReturnType<typeof openHomeBlockDatabase>;
  const borrow = syncOwnerConnection<HomeDatabase>();
  const own = <T>(key: string, open: () => HomeDatabase, run: (db: HomeDatabase) => T): T => {
    check();
    const {db, release} = borrow(key, open);
    try { return run(db); } finally { release(); }
  };
  function homeConfig(owner: 'appearance' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings',
    open: <T>(authorize: () => void, run: (replica: SyncReplicaAdapter) => T) => T): SyncRegistration {
    const { selection, title } = PLATFORM_SYNC_COLLECTIONS.find(row => row.owner === owner)!;
    const namespace = syncNamespace(selection);
    const validateJournal = stableScopeConflictPages();
    const authority = () => {
      check();
      const policy = selected();
      if (!policy.selections.some(row => syncNamespace(row) === namespace))
        throw new ActionError('actions.forbidden', 'Personal configuration sync authorization changed', { text_key: 'workbench.sync-error.registration-changed' });
    };
    const settingsRevision = () => {
      check();
      if (owner === 'appearance') return appearanceSyncRevision(home);
      const grants = owner === 'person-settings' ? context.personSettingsRevision?.()
        : owner === 'prompt-overrides' ? homePrompts(home).generation : '';
      return grants == null ? null : JSON.stringify([grants, databaseStamp(homeSqlitePath(home, 'home'))]);
    };
    return versionedSyncRegistration({ selection, title, content: createSyncJsonContent({ spaceId, authorize: authority }),
      async refresh() { check(); },
      async prepare() { authority(); },
      withReplica(run) {
        const authorize = () => authority();
        authorize();
        return open(authorize, replica => {
          if (owner === 'blueprints' || owner === 'judgment-rules') validateJournal(namespace, replica);
          return run(replica);
        });
      },
    }, settingsRevision, authority);
  }
  return [
    homeConfig('appearance', (authorize, run) => run(appearanceForHome(home).replica(spaceId, actor, authorize))),
    homeConfig('prompt-overrides', (authorize, run) => own('prompt-overrides',
      () => openHomeBlockDatabase(home, PROMPT_HOME_TABLES),
      db => run(promptEditsReplica(db, actor, spaceId, authorize, homePrompts(home))))),
    homeConfig('blueprints', (authorize, run) => own('blueprints',
      () => openHomeBlockDatabase(home, BLUEPRINTS_HOME_TABLES),
      db => run(blueprintConfigReplica(db, actor, spaceId, authorize)))),
    homeConfig('judgment-rules', (authorize, run) => own('judgment-rules',
      () => openHomeBlockDatabase(home, FUNCTIONS_HOME_TABLES),
      db => run(judgmentConfigReplica(db, spaceId, authorize)))),
    // Only a preference a plugin installed here declares portable goes out or comes in (S-person-settings-private).
    homeConfig('person-settings', (authorize, run) => own('person-settings',
      () => openHomeBlockDatabase(home, PERSON_SETTINGS_HOME_TABLES),
      db => run(personSettingsObserved(home, personSettingsConfigReplica(db, spaceId, authorize, context.personSettings ?? (() => null), undefined, install => personSettingsChanged(home, install)))))),
    projectPlatformSyncRegistration({
      owner: 'surfaces', journal: SURFACE_CONFIG_JOURNAL, locate: projectLink,
      replica: (db, id, scope, authorize) => personalConfigReplica(db, SURFACE_CONFIG_JOURNAL, { spaceId: scope, authorize }, surfaceConfigOwner(db, id, actor)),
    }, home, spaceId, check, catalog, readCatalog, selected),
    // The person's home layout: only the person's own row, only to the person's own devices (batch 113 home cut 1).
    projectPlatformSyncRegistration({
      owner: 'home-layouts', journal: HOME_LAYOUT_JOURNAL, locate: projectLink,
      replica: (db, id, scope, authorize) => personalConfigReplica(db, HOME_LAYOUT_JOURNAL, { spaceId: scope, authorize }, homeLayoutOwner(db, id, actor)),
    }, home, spaceId, check, catalog, readCatalog, selected),
    projectPlatformSyncRegistration({
      owner: 'attention', journal: ATTENTION_KIND, locate: projectLink,
      onMutated: projectId => {
        partitionChanged(home, projectId, ATTENTION_OVERVIEW_SOURCE);
        attentionChanged(projectId);
      },
      replica: (db, projectId, scope, authorize, title) => {
        const replica = attentionReplica(db, {
          spaceId: scope, projectId, authorize, conflictState: createSyncConflictState,
          get title() {
            assertPortableConfig(title, 512);
            return title;
          },
        });
        const authorizeKey = (key: string, value?: unknown) => {
          authorize();
          if (key !== JSON.stringify([projectId, ATTENTION_KIND, projectId])) throw new ActionError('actions.forbidden', 'Attention item project mismatch', { text_key: 'common.error.forbidden' });
          if (value === undefined || value === null) return;
          assertPortableConfig(value, 512 * 1024);
          validateProjectContentReplication(value, [attentionDefinition], { spaceId: scope, projectId, authorize });
        };
        return forwardConflictPages(replica, { ...replica, authorizeKey,
          receive(event: SyncEvent, options) {
            authorizeKey(event.key, event.value);
            replica.receive(event, options);
          },
        });
      },
    }, home, spaceId, check, catalog, readCatalog, selected),
  ];
}

const projectLink = (project: string) => '/projects/' + encodeURIComponent(project) + '/';

/**
 * The person-settings channel in the work records (batch 108): one record per change received from another device and per upload the server
 * confirmed, with how it ended. Never the setting's key or value: those are the person's, and the synced row is their own history.
 */
export function personSettingsObserved(home: string, replica: SyncReplicaAdapter): SyncReplicaAdapter {
  const record = (stage: 'receive' | 'acknowledge', outcome: 'succeeded' | 'failed') => liveObservation(home)?.sink('home')
    .bind({ kind: 'background', entry: 'background', actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null })
    .record({ fact: 'home.person_settings_sync', outcome, stage, occurred_at: new Date().toISOString() });
  return new Proxy(replica, { get(target, property) {
    const value = Reflect.get(target, property, target) as unknown;
    if (typeof value !== 'function') return value;
    if (property !== 'receive' && property !== 'acknowledge') return value.bind(target);
    return (...args: unknown[]) => {
      try {
        const result = value.apply(target, args);
        record(property, 'succeeded');
        return result;
      } catch (error) {
        record(property, 'failed');
        throw error;
      }
    };
  } });
}
