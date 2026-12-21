import { ACTION_ERROR_CODE } from '@molis-ai/molis-work-contracts/platform/actions';
import { syncNamespace, type PersonalSync } from '@molis-ai/molis-work-module-sync-replication';
import { partitionEnablementSyncSelection, PLATFORM_SYNC_COLLECTIONS, projectCatalogSyncSelection } from './platform-sync-catalog.js';
import { readWorkbenchText, readSyncReason } from '@molis-ai/molis-work-host-base';

export const projectCatalogTitle = () => readWorkbenchText('workbench.settings-sync.project-catalog');
export const partitionEnablementTitle = () => readWorkbenchText('workbench.settings-sync.partition-enablement');
const PLATFORM_COLLECTION_TITLES: Readonly<Record<string, () => string>> = {
  'workbench.settings-sync.collection.artifacts-library': () => readWorkbenchText('workbench.settings-sync.collection.artifacts-library'),
  'workbench.settings-sync.collection.artifacts-process': () => readWorkbenchText('workbench.settings-sync.collection.artifacts-process'),
  'workbench.settings-sync.collection.publishing': () => readWorkbenchText('workbench.settings-sync.collection.publishing'),
  'workbench.settings-sync.collection.characters': () => readWorkbenchText('workbench.settings-sync.collection.characters'),
  'workbench.settings-sync.collection.project-approvals': () => readWorkbenchText('workbench.settings-sync.collection.project-approvals'),
  'workbench.settings-sync.collection.project-guidance': () => readWorkbenchText('workbench.settings-sync.collection.project-guidance'),
  'workbench.settings-sync.collection.acceptance': () => readWorkbenchText('workbench.settings-sync.collection.acceptance'),
  'workbench.settings-sync.collection.appearance': () => readWorkbenchText('workbench.settings-sync.collection.appearance'),
  'workbench.settings-sync.collection.surfaces': () => readWorkbenchText('workbench.settings-sync.collection.surfaces'),
  'workbench.settings-sync.collection.home-layouts': () => readWorkbenchText('workbench.settings-sync.collection.home-layouts'),
  'workbench.settings-sync.collection.prompt-overrides': () => readWorkbenchText('workbench.settings-sync.collection.prompt-overrides'),
  'workbench.settings-sync.collection.blueprints': () => readWorkbenchText('workbench.settings-sync.collection.blueprints'),
  'workbench.settings-sync.collection.judgment-rules': () => readWorkbenchText('workbench.settings-sync.collection.judgment-rules'),
  'workbench.settings-sync.collection.person-settings': () => readWorkbenchText('workbench.settings-sync.collection.person-settings'),
  'workbench.settings-sync.collection.attention': () => readWorkbenchText('workbench.settings-sync.collection.attention'),
};
const catalogTitles = new Map<string, () => string>([
  [syncNamespace(projectCatalogSyncSelection), projectCatalogTitle],
  [syncNamespace(partitionEnablementSyncSelection), partitionEnablementTitle],
  ...PLATFORM_SYNC_COLLECTIONS.flatMap(row => {
    const read = PLATFORM_COLLECTION_TITLES[row.title_key];
    return read ? [[syncNamespace(row.selection), read] as const] : [];
  }),
]);

type PluginWords = (namespace: string) => import('@molis-ai/molis-work-ui-host').PluginTextReader | null;
type Status = ReturnType<PersonalSync['status']>;
type Problems = Status['error'];
type PresentedProblems = {error: string | null; problems: Problems};
type Collection = Status['collections'][number];
type PresentedItem<T> = T & {reason_code: string};
type PresentedCollection = Collection & {
  conflicts: PresentedItem<Collection['conflicts'][number]>[];
  failures: PresentedItem<Collection['failures'][number]>[];
};

export function presentSyncProblems(problems: Problems, pluginWords: PluginWords): PresentedProblems {
  const error = problems?.map(({code, collection, namespace, details}) => {
    const plugin = namespace ? () => pluginWords(namespace) : undefined;
    const message = readSyncReason(code, {count: details?.count, collection_id: details?.collection_id, plugin});
    const reasons = details?.reasons?.map(reason => readSyncReason(reason, {plugin})) ?? [];
    return [(namespace && catalogTitles.get(namespace)?.()) || collection, message, ...reasons].filter(Boolean).join(' · ');
  }).join('\n') ?? null;
  return {error, problems};
}

export function presentSyncReason<T extends {reason: string; waiting?: boolean}>(item: T, plugin: () => ReturnType<PluginWords>) {
  const code = ACTION_ERROR_CODE.test(item.reason) ? item.reason : 'sync.unavailable';
  return {...item, reason_code: code, reason: readSyncReason(code, {waiting: item.waiting, plugin})};
}

export function presentSyncStatus(status: Status, pluginWords: PluginWords): Omit<Status, 'error' | 'collections'> & PresentedProblems & {collections: PresentedCollection[]} {
  const collections = status.collections.map(row => {
    const plugin = () => pluginWords(syncNamespace(row.selection));
    return {...row, title: catalogTitles.get(syncNamespace(row.selection))?.() ?? row.title, conflicts: row.conflicts.map(item => presentSyncReason(item, plugin)),
      failures: row.failures.map(item => presentSyncReason(item, plugin))};
  });
  return {...status, ...presentSyncProblems(status.error, pluginWords), collections};
}
