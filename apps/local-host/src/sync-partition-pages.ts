import { AsyncLocalStorage } from 'node:async_hooks';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { partitionedReplica } from '@molis-ai/molis-work-module-sync-replication';
import { registerPartitionConflictPages } from '@molis-ai/molis-work-sync-journal';

const filter = new AsyncLocalStorage<string>();
export function withConflictPartition<T>(id: string | null, run: () => T): T {
  return id === null ? run() : filter.run(id, run);
}
export function pagedPartitionedReplica(options: Parameters<typeof partitionedReplica>[0] & { singlePartitionBinaryOrder?: boolean; partitionTitle?(id: string): string }) {
  return registerPartitionConflictPages(partitionedReplica(options), {
    ...options,
    partitions() {
      const allowed = options.partitions(), id = filter.getStore();
      if (id === undefined) return allowed;
      if (!allowed.includes(id)) throw new ActionError('actions.forbidden', 'Project sync collection unavailable', { text_key: 'common.error.forbidden' });
      return [id];
    },
  });
}
