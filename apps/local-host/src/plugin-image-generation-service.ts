import { createHash } from "node:crypto";
import { modelEndpointUrl } from "@molis-ai/molis-work-contracts/services/models";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { type PluginDefinition, pluginErrors, type PluginImageGenerationClient, type PluginImageGenerationDeclaration, type PluginImageGenerationRequest, type PluginImageTarget, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { createPluginImageGenerationClient, type PluginImageGenerationDispatch, type PluginImageGenerationPort } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { inferenceServiceUnavailableReason, isDispatchRefusal } from "@molis-ai/molis-work-service-agent-host";
import { peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import {
  connectorBindingUseId, forgetConnectorPluginBindings, hasConnectorPluginBindings, hasConnectorsStore, withConnectorConnections, withConnectorRequest,
} from "@molis-ai/molis-work-service-connectors";
import type { PluginPlatformHome } from "./home-side.js";
import { imageModelTemplates, resolvePrologueInference } from "@molis-ai/molis-work-service-models";
import { onPluginAuthorityChanged } from "./permission-host.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

export const imagePortErrors = defineErrorCodes("host", {
  image_target_invalid: "invalid", image_connection_unavailable: "conflict", image_connection_changed: "conflict",
  image_provider_failed: "upstream", image_runtime_unavailable: "unavailable", image_not_sent: "conflict", image_too_large: "invalid",
});
/** Same accepted endpoint boundary as image providers: no userinfo, query or fragment. */
export function imageBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw imagePortErrors.image_target_invalid("Invalid image service URL", { key: "workbench.plugin-image.error.invalid-address" }); }
  if (url.username || url.password || url.search || url.hash || url.protocol !== "https:") {
    throw imagePortErrors.image_target_invalid("Image endpoint requires HTTPS without credentials, query or fragment", { key: "workbench.plugin-image.error.invalid-address" });
  }
  return url.href.replace(/\/+$/u, "");
}

type ConnectorStore = Parameters<Parameters<typeof withConnectorConnections>[1]>[0];

function imageSnapshotFromStore(home: string, namespace: string, target: { readonly slot_id: string; readonly base_url: string }, store: ConnectorStore | null) {
  const origin = new URL(target.base_url).origin;
  const binding = store?.binding("home", namespace, target.slot_id) ?? null;
  const selected = binding && store ? store.get(binding.connection_id) : null;
  const sealed = selected?.credential_ref ? runWithMolisWorkHome(home, () => peekSealedEntry(selected.credential_ref!)) : null;
  const targetOrigin = selected && store ? store.targetOrigin(selected.connection_id) : null;
  // Only a keyed connection the person pinned through the connection card (or a unified ModelProviderRecord's model-api connection) is usable; nothing bound is never usable (decision 98).
  const available = !!selected && selected.service_id === "model-api" && selected.enabled && !selected.disconnected_at && !!sealed
    && (!targetOrigin || targetOrigin === origin);
  const authorization_id = available ? connectorBindingUseId(home, selected.connection_id, { scope_id: "home", plugin_id: namespace, slot_id: target.slot_id }) : null;
  const revision = createHash("sha256").update(JSON.stringify([binding?.connection_id ?? null, selected?.updated_at ?? null,
    selected?.enabled ?? null, selected?.disconnected_at ?? null, targetOrigin, sealed, authorization_id])).digest("hex");
  return { connection_id: binding?.connection_id ?? null, available, has_key: available, revision, authorization_id };
}

/** Pure metadata projection: never calls assertTarget (which pins an origin). */
export function imageConnectionSnapshot(home: string, namespace: string, target: PluginImageTarget) {
  const normalized = { slot_id: target.slot_id, base_url: imageBaseUrl(target.base_url) };
  if (!hasConnectorsStore(home)) return imageSnapshotFromStore(home, namespace, normalized, null);
  return withConnectorConnections(home, store => imageSnapshotFromStore(home, namespace, normalized, store), true)
    ?? imageSnapshotFromStore(home, namespace, normalized, null);
}

/** Discovery only checks sealed-key presence, as the Images picker has always done. */
export function imageConnectionViews(home: string): readonly ConnectorConnectionView[] {
  if (!hasConnectorsStore(home)) return [];
  return withConnectorConnections(home, store => store.list("model-api").map(row => {
    const target = store.targetOrigin(row.connection_id);
    const present = row.credential_ref && runWithMolisWorkHome(home, () => peekSealedEntry(row.credential_ref!));
    return { connection_id: row.connection_id, service_id: row.service_id, display_name: row.display_name, account_label: row.account_label,
      auth_method: row.auth_method, source: row.source, enabled: row.enabled,
      state: !row.enabled || row.disconnected_at ? "disconnected" : present ? "connected" : "reauth_required",
      ...(target ? { target_origin: target } : {}) };
  }), true) ?? [];
}

/**
 * The namespace a plugin's image slots are bound under in `connectors.db` (scope `home`): derived by the Host from the plugin's UUID, never
 * from anything the plugin declares, so no plugin can bind under, read or use another plugin's image connections (RAC-2631).
 */
export const pluginImageNamespace = (pluginUuid: string): string => "imageconn-" + createHash("sha256").update(pluginUuid).digest("hex").slice(0, 32);

/**
 * A plugin's image generation, for every plugin alike: given when its Manifest declares `image_generation`, used only with the permissions
 * that declaration names, and bound under the namespace the Host derives from its UUID.
 */
export function pluginImageGenerationFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  declaration: PluginImageGenerationDeclaration | undefined, assertActive: () => void): PluginImageGenerationClient | undefined {
  if (!home || !declaration) return undefined;
  const declared = new Set(definition.manifest.permissions.map(entry => entry.permission));
  for (const permission of [declaration.read_permission, declaration.write_permission, declaration.generate_permission, "model:invoke"]) {
    if (!permission || !declared.has(permission)) throw pluginErrors.declaration_invalid(`Plugin ${definition.manifest.plugin_uuid} did not declare image permission ${permission}`, { key: "common.error.invalid" });
  }
  return createPluginImageGenerationClient(definition.manifest, pinnedImagePort(home.directory, pluginImageNamespace(definition.manifest.plugin_uuid), context),
    { install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission) }, declaration);
}

/** Every binding of a plugin's image slots, when it is uninstalled without keeping its data; the person's accounts stay. */
export function forgetPluginImageBindings(home: string, pluginUuid: string): void {
  forgetConnectorPluginBindings(home, "home", pluginImageNamespace(pluginUuid));
}


export function hasPluginImageBindings(home: string, pluginUuid: string): boolean {
  return hasConnectorPluginBindings(home, "home", pluginImageNamespace(pluginUuid));
}

/**
 * The image port a plugin's own code uses (RAC-2632, for every plugin alike). The person's port pins a connection to the first address it
 * is used at; plugin code must never be the first, or it could send the person's key to a place of its choosing (C-02). So here `bind` and
 * `generate` need the connection already pinned, by the person's own choice in the connection card, to the origin the call names, and refuse
 * otherwise without touching the connection's table.
 */
function pinnedImagePort(home: string, namespace: string, activation: PluginStartContext): PluginImageGenerationPort {
  const shared = createPluginImageGenerationPort(home, namespace, activation);
  return {
    ...shared,
    bind: (target, connectionId) => withConnectorConnections(home, store => {
      const selected = store.require(connectionId, "model-api");
      if (store.state(selected) !== "connected") throw imagePortErrors.image_connection_unavailable("Selected image connection is unavailable", { key: "workbench.plugin-image.error.unavailable" });
      requirePinnedTo(store.targetOrigin(connectionId), target.base_url);
      store.bind({ scopeId: "home", pluginId: namespace, slotId: target.slot_id, serviceId: "model-api", connectionId });
    }),
    generate: async (request, dispatch) => {
      const base = imageBaseUrl(request.base_url);
      const pinned = hasConnectorsStore(home) ? withConnectorConnections(home, store => {
        const connectionId = store.binding("home", namespace, request.slot_id)?.connection_id ?? null;
        return connectionId ? { connectionId, targetOrigin: store.targetOrigin(connectionId) } : null;
      }, true) ?? null : null;
      if (!pinned) throw imagePortErrors.image_connection_unavailable("No connection bound to the image slot", { key: "workbench.plugin-image.error.not-bound" });
      requirePinnedTo(pinned.targetOrigin, base);
      return shared.generate(request, dispatch);
    },
  };
}

/** Whether `pinned` (the origin the store says the connection is pinned to) is the origin of `baseUrl`; anything else refuses and changes nothing. */
function requirePinnedTo(pinned: string | null, baseUrl: string): void {
  const origin = new URL(imageBaseUrl(baseUrl)).origin;
  if (pinned === null) throw imagePortErrors.image_connection_unavailable("Image connection has no pinned origin", { key: "workbench.plugin-image.error.pin-required" });
  if (pinned !== origin) throw imagePortErrors.image_connection_unavailable("Image connection is pinned to another origin", { key: "workbench.plugin-image.error.wrong-address", args: { pinned, origin } });
}

/** Connector owner manages bindings; agent-host owns every actual model dispatch. */
export function createPluginImageGenerationPort(home: string, namespace: string, activation?: PluginStartContext): PluginImageGenerationPort {
  return {
    templates: imageModelTemplates,
    connections: () => imageConnectionViews(home),
    inspect(target) {
      const state = imageConnectionSnapshot(home, namespace, target);
      // The picker displays this live view's reason directly. Dispatch checks only the snapshot.
      return state.available ? state : { ...state, reason: readWorkbenchText("workbench.plugin-image.error.unavailable") };
    },
    bind: (target, connectionId) => withConnectorConnections(home, store => {
      const base = imageBaseUrl(target.base_url), selected = store.require(connectionId, "model-api");
      if (store.state(selected) !== "connected") throw imagePortErrors.image_connection_unavailable("Selected image connection is unavailable", { key: "workbench.plugin-image.error.unavailable" });
      store.assertTarget(connectionId, "model-api", base);
      store.bind({ scopeId: "home", pluginId: namespace, slotId: target.slot_id, serviceId: "model-api", connectionId });
    }),
    unbind: slotId => { if (hasConnectorsStore(home)) withConnectorConnections(home, store => store.unbind("home", namespace, slotId)); },
    generate: (request, dispatch) => generate(home, namespace, request, dispatch, activation),
  };
}

async function generate(home: string, namespace: string, request: PluginImageGenerationRequest, dispatch: PluginImageGenerationDispatch, activation: PluginStartContext | undefined) {
  const target = { slot_id: request.slot_id, base_url: imageBaseUrl(request.base_url) };
  const snapshot = imageConnectionSnapshot(home, namespace, target);
  if (!snapshot.available || !snapshot.connection_id || !snapshot.authorization_id || snapshot.revision !== request.expected_revision) throw imagePortErrors.image_connection_changed("Image connection changed before dispatch", { key: "workbench.plugin-image.error.changed" });
  // Only a keyed connection the person pinned through the connection card is ever used (decision 98).
  const connectionId = snapshot.connection_id;
  await dispatch.beforeEffect();
  dispatch.assertCurrent();
  // Pin only in this authorized effect, reusing one connectors.db borrow to verify the revision and capture the pinned snapshot.
  const pinned = withConnectorConnections(home, store => {
    const beforePin = imageSnapshotFromStore(home, namespace, target, store);
    if (beforePin.revision !== snapshot.revision) throw imagePortErrors.image_connection_changed("Image connection changed before dispatch", { key: "workbench.plugin-image.error.changed" });
    const hadOrigin = store.targetOrigin(connectionId);
    store.assertTarget(connectionId, "model-api", target.base_url);
    return hadOrigin === new URL(target.base_url).origin ? beforePin : imageSnapshotFromStore(home, namespace, target, store);
  });
  const current = () => {
    dispatch.assertCurrent();
    const state = imageConnectionSnapshot(home, namespace, target);
    if (!state.available || state.authorization_id !== snapshot.authorization_id) throw imagePortErrors.image_connection_changed("Image account disconnected or disabled during generation", { key: "workbench.plugin-image.error.disconnected" });
  };
  const run = async (signal: AbortSignal) => {
    // Decision 88 / Ruling 28 D8: no platform wall-clock timeout — image generation waits until cancelled, revoked, or completed. A changed
    // connection or binding aborts `signal` (`withConnectorRequest`); a revocation or the plugin's stop re-checks at once (C-09).
    const lifetime = createExecutionLifetime({ signal, watch: { check: current, subscribe: changed => onPluginAuthorityChanged(home, activation, changed) },
      // Events cover Home revocations, connection/binding changes (`withConnectorRequest`), and the activation's end;
      // this interval only polls the calling action's pure in-memory pull authority (`dispatch.assertCurrent`) without touching SQLite.
      monitor: { intervalMs: 200, check: () => dispatch.assertCurrent() } });
    const beforeDispatch = async () => { lifetime.assertActive(); await dispatch.beforeEffect(); lifetime.assertActive(); current(); };
    try {
      const pending = (async () => {
        await beforeDispatch();
        const inference = await resolvePrologueInference(home);
        await beforeDispatch();
        const endpoint = modelEndpointUrl({ base_url: target.base_url, api_format: request.protocol }, request.model);
        return inference.generateImages({ protocol: request.protocol, endpoint, model: request.model, prompt: request.prompt,
          ...(request.size ? { size: request.size } : {}), ...(request.aspect_ratio ? { aspect_ratio: request.aspect_ratio } : {}),
          signal: lifetime.signal, beforeDispatch, credential_ref: `image-generation:${target.slot_id}`,
          resolveCredential: () => { lifetime.assertActive(); current(); return withConnectorConnections(home, store => store.resolveToken(connectionId, "model-api")); } });
      })();
      const result = await lifetime.wait(pending);
      await beforeDispatch();
      return { images: result, revision: pinned.revision };
    } catch (error) {
      lifetime.assertActive(); current();
      throw providerFailure(error);
    } finally { lifetime.dispose(); }
  };
  return withConnectorRequest(home, connectionId, dispatch.signal, run, { scope_id: "home", plugin_id: namespace, slot_id: target.slot_id });
}

function providerFailure(error: unknown): Error {
  // The caller's own cap refused the batch before anything was copied: the pictures exist but are not delivered here (BL-918).
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (code === "agent.inference.image_too_large") return imagePortErrors.image_too_large("Generated images exceed delivery limits", { key: "workbench.plugin-image.error.delivery-limit" });
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
  if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) {
    return imagePortErrors.image_provider_failed(`Image provider returned HTTP ${status}`, { key: "workbench.plugin-image.error.provider-status", args: { status } });
  }
  if (inferenceServiceUnavailableReason(error) !== undefined) {
    if (code === "agent.storage_busy") return imagePortErrors.image_runtime_unavailable("Another process owns the inference service", { key: "workbench.plugin-image.error.service-busy" });
    return imagePortErrors.image_runtime_unavailable("Image inference service is unavailable", { key: "common.error.unavailable" });
  }
  if (isDispatchRefusal(error)) return imagePortErrors.image_not_sent("Image dispatch refused after a connection or grant change", { key: "workbench.plugin-image.error.not-sent" });
  return imagePortErrors.image_provider_failed("Image generation failed without a provider status", { key: "workbench.plugin-image.error.generation-failed" });
}
