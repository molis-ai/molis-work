import type {SyncSelectionIdentity} from '@molis-ai/molis-work-contracts/modules/sync-replication';
/** Exact owner and collection identity; no display-name, format-version or array-position inference. */
export const syncNamespace=(s:SyncSelectionIdentity)=>JSON.stringify([s.plugin_uuid,s.collection_id]);
