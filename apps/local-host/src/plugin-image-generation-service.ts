import { modelEndpointUrl, type ImageModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { type PluginDefinition, pluginErrors, type PluginImageGenerationClient, type PluginImageGenerationDeclaration, type PluginImageGenerationRequest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginImageGenerationClient, type PluginImageGenerationDispatch, type PluginImageGenerationPort } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { inferenceServiceUnavailableReason, isDispatchRefusal } from "@molis-ai/molis-work-service-agent-host";
import { withConnectorRequest } from "@molis-ai/molis-work-service-connectors";
import { homeKey } from "@molis-ai/molis-work-storage";
import type { PluginPlatformHome } from "./home-side.js";
import { configuredImageModels, imageModelAccess, onModelProvidersChanged, resolvePrologueInference } from "@molis-ai/molis-work-service-models";
import { onPluginAuthorityChanged } from "./permission-host.js";

const imagePortErrors = defineErrorCodes("host", {
  image_model_unavailable: "conflict", image_model_changed: "conflict", image_size_unsupported: "invalid",
  image_provider_failed: "upstream", image_runtime_unavailable: "unavailable", image_not_sent: "conflict", image_too_large: "invalid",
}, { image_model_unavailable: "open_model_settings" });

/**
 * A plugin's image generation, for every plugin alike: given when its Manifest declares `image_generation`, used only with the permission
 * that declaration names and `model:invoke`. What it generates with are the person's image models (Settings › Models); the plugin names one
 * and never learns its address or key, so no plugin can send a key to a place of its choosing (C-02).
 */
export function pluginImageGenerationFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  declaration: PluginImageGenerationDeclaration | undefined, assertActive: () => void): PluginImageGenerationClient | undefined {
  if (!home || !declaration) return undefined;
  const declared = new Set(definition.manifest.permissions.map(entry => entry.permission));
  for (const permission of [declaration.generate_permission, "model:invoke"]) {
    if (!permission || !declared.has(permission)) throw pluginErrors.declaration_invalid(`Plugin ${definition.manifest.plugin_uuid} did not declare image permission ${permission}`, { key: "common.error.invalid" });
  }
  return createPluginImageGenerationClient(definition.manifest, imageGenerationPort(home.directory, context),
    { install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission) }, declaration);
}

/** The models own what may be used and where it goes; agent-host owns every actual request. */
function imageGenerationPort(home: string, activation: PluginStartContext): PluginImageGenerationPort {
  return {
    models: () => configuredImageModels(home).map(({ provider, model, sizes, available, is_default }) => ({
      provider_id: provider.provider_id, model_id: model.model_id, provider_name: provider.display_name, model_name: model.display_name ?? model.model_id,
      api_format: provider.api_format as ImageModelApiFormat, ...(sizes ? { sizes } : {}), available, is_default,
    })),
    inspect: model => { const { available, revision, authorization_id } = imageModelAccess(home, model); return { available, revision, authorization_id }; },
    generate: (request, dispatch) => generate(home, request, dispatch, activation),
  };
}

const changed = () => imagePortErrors.image_model_changed("Image model changed before dispatch", { key: "workbench.plugin-image.error.changed" });
const withdrawn = () => imagePortErrors.image_model_changed("Image service or its key withdrawn during generation", { key: "workbench.plugin-image.error.disconnected" });

async function generate(home: string, request: PluginImageGenerationRequest, dispatch: PluginImageGenerationDispatch, activation: PluginStartContext) {
  const started = imageModelAccess(home, request.model), { target } = started;
  if (!target) throw imagePortErrors.image_model_unavailable("Image model has no usable key or address", { key: "workbench.plugin-image.error.unavailable" });
  if (started.revision !== request.expected_revision) throw changed();
  const { provider, connection_id } = target, protocol = provider.api_format as ImageModelApiFormat;
  if (protocol === "gemini-images" ? request.size : request.aspect_ratio) throw imagePortErrors.image_size_unsupported("Image dimensions do not match the model's protocol", { key: "common.error.invalid" });
  await dispatch.beforeEffect();
  if (imageModelAccess(home, request.model).revision !== started.revision) throw changed();
  // From here on the request goes by the address, protocol and model it started with; only a withdrawal of the service or its key stops it (C-09).
  const current = () => {
    dispatch.assertCurrent();
    if (imageModelAccess(home, request.model).authorization_id !== started.authorization_id) throw withdrawn();
  };
  const canonicalHome = homeKey(home);
  const run = async (signal: AbortSignal) => {
    // Decision 88 / Ruling 28 D8: no platform wall-clock timeout — image generation waits until cancelled, revoked, or completed. A changed
    // connection aborts `signal` (`withConnectorRequest`); a revocation, model provider change, or the plugin's stop re-checks at once (C-09).
    const lifetime = createExecutionLifetime({
      signal,
      watch: {
        check: current,
        subscribe: recheck => {
          const stopAuthority = onPluginAuthorityChanged(home, activation, recheck);
          const stopProviders = onModelProvidersChanged(changedHome => {
            if (homeKey(changedHome) === canonicalHome) recheck();
          });
          return () => { stopAuthority(); stopProviders(); };
        },
      },
      // Events cover Home revocations, model provider changes, connection changes (`withConnectorRequest`), and the activation's end;
      // this interval only polls the calling action's pure in-memory pull authority (`dispatch.assertCurrent`) without touching SQLite (C3-4).
      monitor: { intervalMs: 200, check: () => dispatch.assertCurrent() },
    });
    const beforeDispatch = async () => { lifetime.assertActive(); await dispatch.beforeEffect(); lifetime.assertActive(); current(); };
    try {
      const pending = (async () => {
        await beforeDispatch();
        const inference = await resolvePrologueInference(home);
        await beforeDispatch();
        return inference.generateImages({ protocol, endpoint: modelEndpointUrl(provider, request.model.model_id), model: request.model.model_id, prompt: request.prompt,
          ...(request.size ? { size: request.size } : {}), ...(request.aspect_ratio ? { aspect_ratio: request.aspect_ratio } : {}),
          signal: lifetime.signal, beforeDispatch, credential_ref: provider.credential_ref,
          resolveCredential: () => { lifetime.assertActive(); current(); return target.resolveCredential(); } });
      })();
      const images = await lifetime.wait(pending);
      await beforeDispatch();
      return { images };
    } catch (error) {
      lifetime.assertActive(); current();
      throw providerFailure(error);
    } finally { lifetime.dispose(); }
  };
  return withConnectorRequest(home, connection_id, dispatch.signal, run);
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
  if (isDispatchRefusal(error)) return imagePortErrors.image_not_sent("Image dispatch refused after a service or grant change", { key: "workbench.plugin-image.error.not-sent" });
  return imagePortErrors.image_provider_failed("Image generation failed without a provider status", { key: "workbench.plugin-image.error.generation-failed" });
}
