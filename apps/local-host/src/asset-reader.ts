import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetUuid, BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { capability, permissionSubjectOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { assetBlobErrors, openAssetBlobStore } from "@molis-ai/molis-work-storage";

export interface AssetReaderPorts {
  readonly homeDirectory: string;
  readonly permissions: () => Pick<UnifiedPermissionService, "check"> | undefined;
}

/**
 * The one way to an asset's bytes (batch 111-1, C-11): the store says which partition they belong to, the permission service says whether this
 * caller may read them from the space it works in, and only then are they opened. The permission service is asked again before every piece is
 * handed out, so a read under way stops whichever way the right is lost: the publishing taken back, the spaces no longer shared, the plugin
 * turned off (C-09). It also stops when the caller's call ends.
 */
export function openAssetBlob(ports: AssetReaderPorts, caller: ActionCallContext, assetUuid: AssetUuid): BlobHandle {
  const store = openAssetBlobStore(ports.homeDirectory), here = caller.project_id;
  const assertReadable = (assetPartition: string) => {
    const permissions = ports.permissions();
    if (!permissions) throw new ActionError("actions.service_unavailable", "权限服务不可用，不能读取这份内容", { kind: "unavailable" });
    // A caller in no space is asked in the Home scope, where only the person acting directly passes.
    const decision = permissions.check({
      scope: here === null ? { kind: "home" } : { kind: "partition", partitionId: here }, subject: permissionSubjectOf(caller.principal), caller,
      capability: capability.assetRead(assetUuid), assetPartition, effect: "read",
    });
    if (decision.verdict !== "allow") throw new ActionError("actions.forbidden", "当前空间不能读取这份内容；它没有发布到这里，或已被撤回", { kind: "forbidden" });
  };
  const admitted = () => {
    const record = store.record(assetUuid);
    if (!record) throw assetBlobErrors.not_found("找不到这份资产");
    assertReadable(record.partition_id);
    return record;
  };
  const { asset_uuid, sha256, size, media_type, local } = admitted();
  async function* stream(): AsyncIterable<Uint8Array> {
    const { partition_id } = admitted();
    for await (const chunk of store.stream(assetUuid, caller.signal)) {
      assertReadable(partition_id);
      yield chunk;
    }
  }
  return {
    info: { asset_uuid, sha256, size, media_type, local },
    stream,
    async bytes() {
      const chunks: Uint8Array[] = [];
      for await (const chunk of stream()) chunks.push(chunk);
      return Buffer.concat(chunks);
    },
  };
}
