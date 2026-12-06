import { createPagesSyncContent } from "./sync-content.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionSyncContext, PluginSyncBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { syncTupleLocation } from "@molis-ai/molis-work-plugin-sdk";
import { pagesCollection } from "./replication.js";
export function syncBindings(context: PartitionSyncContext): PluginSyncBinding[] {
  const scope=context.sync??context.copy;
  if(!scope)return [];
  const service=context.services?.sync;
  if(!service)throw new ActionError("actions.unredeemed","个人空间同步服务未提供");
  const definition=pagesCollection(context.project_id!);
  return [{collection_id:"documents",replica:service.collection("documents",definition),
    copy:direction=>service.collectionCopy("documents",definition,direction),
    content:createPagesSyncContent({spaceId:scope.spaceId,authorize:()=>scope.assertActive()}),
    locate:syncTupleLocation("pages",true,2,true)}];
}
