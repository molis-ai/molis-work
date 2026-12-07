import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginImageTarget } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeSqlitePath, peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { withConnectorConnections } from "./connector-connection-store.js";
import { connectorBindingUseId } from "./connector-lifecycle.js";

export const imagePortErrors = defineErrorCodes("host", {
  image_target_invalid: "invalid", image_connection_unavailable: "conflict", image_connection_changed: "conflict",
  image_provider_failed: "upstream", image_runtime_unavailable: "unavailable", image_timeout: "timeout", image_not_sent: "conflict", image_too_large: "invalid",
});
/** Same accepted endpoint boundary as image providers: no userinfo, query or fragment. */
export function imageBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw imagePortErrors.image_target_invalid("图片服务地址无效"); }
  if (url.username || url.password || url.search || url.hash || url.protocol !== "https:") {
    throw imagePortErrors.image_target_invalid("图片服务地址必须是 HTTPS，不含凭据、查询参数或片段");
  }
  return url.href.replace(/\/+$/u, "");
}

/** Pure metadata projection: never calls assertTarget (which pins an origin). */
export function imageConnectionSnapshot(home: string, namespace: string, target: PluginImageTarget) {
  const base = imageBaseUrl(target.base_url), origin = new URL(base).origin;
  const bound = existsSync(homeSqlitePath(home, "connectors")) ? withConnectorConnections(home, store => {
    const binding = store.binding("home", namespace, target.slot_id);
    const selected = binding && store.get(binding.connection_id);
    const sealed = selected?.credential_ref ? runWithMolisWorkHome(home, () => peekSealedEntry(selected.credential_ref!)) : null;
    const targetOrigin = selected ? store.targetOrigin(selected.connection_id) : null;
    return { binding, selected, sealed, targetOrigin };
  }) : null;
  const { binding = null, selected = null, sealed = null, targetOrigin = null } = bound ?? {};
  // Only a keyed connection the person pinned through the connection card (or a unified ModelProviderRecord's model-api connection) is usable; nothing bound is never usable (decision 98).
  const available = !!selected && selected.service_id === "model-api" && selected.enabled && !selected.disconnected_at && !!sealed
    && (!targetOrigin || targetOrigin === origin);
  const authorization_id = available ? connectorBindingUseId(home, selected.connection_id, { scope_id: "home", plugin_id: namespace, slot_id: target.slot_id }) : null;
  const revision = createHash("sha256").update(JSON.stringify([binding?.connection_id ?? null, selected?.updated_at ?? null,
    selected?.enabled ?? null, selected?.disconnected_at ?? null, targetOrigin, sealed, authorization_id])).digest("hex");
  return { connection_id: binding?.connection_id ?? null, available, has_key: available, revision, authorization_id,
    ...(!available ? { reason: "所选图像连接不可用，请检查服务连接" } : {}) };
}

/** Discovery only checks sealed-key presence, as the Images picker has always done. */
export function imageConnectionViews(home: string): readonly ConnectorConnectionView[] {
  if (!existsSync(homeSqlitePath(home, "connectors"))) return [];
  return withConnectorConnections(home, store => store.list("model-api").map(row => {
    const target = store.targetOrigin(row.connection_id);
    const present = row.credential_ref && runWithMolisWorkHome(home, () => peekSealedEntry(row.credential_ref!));
    return { connection_id: row.connection_id, service_id: row.service_id, display_name: row.display_name, account_label: row.account_label,
      auth_method: row.auth_method, source: row.source, enabled: row.enabled,
      state: !row.enabled || row.disconnected_at ? "disconnected" : present ? "connected" : "reauth_required",
      ...(target ? { target_origin: target } : {}) };
  }));
}
