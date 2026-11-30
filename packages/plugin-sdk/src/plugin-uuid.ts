// Minting the two identities of batch 113 (contract-identity-design §2.1, §2.6A): a plugin's UUID when it is created, packed or generated,
// and an asset's UUID when its owner creates it. Both are lowercase UUIDv4, which the contract's checks accept.
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { AssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";

export { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
export { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";

/** A new plugin UUID, minted once for a plugin and never changed after (an upgrade is a new plugin with a new UUID). */
export function mintPluginUuid(): PluginUuid {
  return globalThis.crypto.randomUUID();
}

/** A new asset UUID, minted by the asset's owner when it creates the asset. */
export function mintAssetUuid(): AssetUuid {
  return globalThis.crypto.randomUUID();
}
