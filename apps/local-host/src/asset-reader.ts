import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetUuid, BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { capability, permissionScopeKey, permissionSubjectOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { spaceSubjectKey } from "@molis-ai/molis-work-service-permissions";
import { assetBlobErrors, openAssetBlobStore } from "@molis-ai/molis-work-storage";

export interface AssetReaderPorts {
  readonly homeDirectory: string;
  readonly permissions: () => Pick<UnifiedPermissionService, "check" | "revocationSignal"> | undefined;
}

/**
 * The one way to an asset's bytes (batch 111-1, C-11): the store says which partition they belong to, the permission service says whether this
 * caller may read them from the space it works in, and only then are they opened. The answer is asked again each time the handle is read, and a
 * read under way stops when the caller's call ends or the publishing is taken back (C-09).
 */
export function openAssetBlob(ports: AssetReaderPorts, caller: ActionCallContext, assetUuid: AssetUuid): BlobHandle {
  const store = openAssetBlobStore(ports.homeDirectory);
  const admitted = () => {
    const record = store.record(assetUuid);
    if (!record) throw assetBlobErrors.not_found("找不到这份资产");
    const permissions = ports.permissions(), here = caller.project_id;
    if (!permissions) throw new ActionError("actions.service_unavailable", "权限服务不可用，不能读取这份内容", { kind: "unavailable" });
    const read = capability.assetRead(assetUuid);
    const decision = here === null ? undefined : permissions.check({
      scope: { kind: "partition", partitionId: here }, subject: permissionSubjectOf(caller.principal), caller, capability: read,
      assetPartition: record.partition_id, effect: "read",
    });
    if (here === null || decision?.verdict !== "allow") throw new ActionError("actions.forbidden", "这份内容没有发布到当前空间", { kind: "forbidden" });
    return { record, permissions, here, read };
  };
  const { asset_uuid, sha256, size, media_type, local } = admitted().record;
  async function* stream(): AsyncIterable<Uint8Array> {
    const { permissions, here, read } = admitted(), done = new AbortController();
    const revoked = permissions.revocationSignal({ scopeKey: permissionScopeKey({ kind: "partition", partitionId: here }), subjectKey: spaceSubjectKey(here), capability: read }, done.signal);
    try {
      yield* store.stream(assetUuid, AbortSignal.any([revoked, ...(caller.signal ? [caller.signal] : [])]));
    } catch (error) {
      if (revoked.aborted) throw new ActionError("actions.forbidden", "这份内容已被发布人撤回", { kind: "forbidden" });
      throw error;
    } finally { done.abort(); }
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
