import { ACTION_ERROR_CODE } from '@molis-ai/molis-work-contracts/platform/actions';
import { syncNamespace, type PersonalSync } from '@molis-ai/molis-work-module-sync-replication';
import { partitionEnablementSyncSelection, projectCatalogSyncSelection } from './platform-sync-catalog.js';
import { readWorkbenchText, readSyncReason } from './ui-error-words.js';

export const projectCatalogTitle = () => readWorkbenchText('workbench.settings-sync.project-catalog');
export const partitionEnablementTitle = () => readWorkbenchText('workbench.settings-sync.partition-enablement');
const catalogTitles = new Map([
  [syncNamespace(projectCatalogSyncSelection), projectCatalogTitle],
  [syncNamespace(partitionEnablementSyncSelection), partitionEnablementTitle],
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
