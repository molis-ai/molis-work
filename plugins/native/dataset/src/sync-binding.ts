import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionSyncContext, PluginSyncBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createSyncJsonContent, syncTupleLocation } from "@molis-ai/molis-work-plugin-sdk";
import { datasetAggregates } from "./replication.js";

/** Business graphs belong to this plugin; the platform owns transport journals and library authority. */
export function syncBindings(context: PartitionSyncContext): PluginSyncBinding[] {
  const scope = context.sync ?? context.copy;
  if (!scope) return [];
  const service = context.services?.sync;
  if (!service) throw new ActionError("actions.unredeemed", "个人空间同步服务未提供");
  return [{ collection_id: "datasets", replica: service.aggregate("datasets", datasetAggregates),
    content: createSyncJsonContent({ spaceId: scope.spaceId, authorize: () => scope.assertActive() }),
    locate: syncTupleLocation("dataset", true, 2, false),
    copy: direction => service.copy("datasets", datasetAggregates, direction),
  }];
}
