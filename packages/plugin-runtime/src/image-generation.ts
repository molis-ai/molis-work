import { platformRefusal } from "./lifecycle.js";
import { defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginImageGenerationClient, type PluginImageGenerationDeclaration, type PluginImageGenerationRequest, type PluginImageModelSelection, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginAction, inPluginInstance, type PluginActionScope, type PluginInstance } from "./action-scope.js";

const errors = defineErrorCodes("plugin", {
  image_action_required: "forbidden", image_permission_undeclared: "forbidden", image_concurrent_required: "forbidden", image_input_invalid: "invalid", image_model_changed: "conflict",
});
export interface PluginImageGenerationDispatch {
  readonly signal: AbortSignal;
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
}
/** The Host's side: the person's image models, and the one place a request for a picture is sent from. */
export interface PluginImageGenerationPort extends Pick<PluginImageGenerationClient, "models" | "inspect"> {
  generate(request: PluginImageGenerationRequest, dispatch: PluginImageGenerationDispatch): ReturnType<PluginImageGenerationClient["generate"]>;
}
export interface PluginImageGenerationGate extends PluginInstance {
  assertActive(): void;
  requireGrant(permission: string): void;
}

/**
 * The actual action scope supplies authority; request fields never supply identity. The installation holds each permission and the
 * action declares it; who called the action is not asked for it here (batch 113 P3, row 25): the gateway asks a person, Agent or
 * client for what the action declares, and another plugin of the space reaches it on the space's default like any action.
 * Listing the models needs either of `model:read` and `model:invoke`, as the text model's list does.
 */
export function createPluginImageGenerationClient(manifest: Pick<PluginManifest, "permissions">, port: PluginImageGenerationPort,
  gate: PluginImageGenerationGate, declaration: PluginImageGenerationDeclaration): PluginImageGenerationClient {
  const declared = new Set(manifest.permissions.map(entry => entry.permission)), required = [declaration.generate_permission, "model:invoke"];
  const permit = (permission: string) => {
    if (!declared.has(permission)) throw errors.image_permission_undeclared("Plugin does not declare the required image permission", { key: "common.error.forbidden" });
    gate.requireGrant(permission);
  };
  const read = () => {
    gate.assertActive();
    let refusal: unknown;
    for (const permission of ["model:read", "model:invoke"]) {
      if (!declared.has(permission)) continue;
      try { gate.requireGrant(permission); return; } catch (error) { refusal = error; }
    }
    throw refusal ?? platformRefusal(pluginErrors.grant_denied("Plugin lacks both model:read and model:invoke grants", { key: "workbench.plugin-runtime.error.permission-required" }));
  };
  const generating = (): PluginActionScope => {
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, gate)) throw errors.image_action_required("Image generation requires an active action of this instance", { key: "common.error.forbidden" });
    gate.assertActive();
    for (const permission of required) {
      permit(permission);
      if (!scope.definition.action.permissions.includes(permission)) throw errors.image_permission_undeclared("Action does not declare the required image permission", { key: "common.error.forbidden" });
    }
    if (scope.definition.action.scheduling !== "concurrent") throw errors.image_concurrent_required("Image generation requires a concurrent action", { key: "common.error.forbidden" });
    return scope;
  };
  const current = (scope: PluginActionScope) => {
    // Caller abort first, then the instance's own grant/active errors, then activation revocation (`scope.signal`, C-09).
    scope.caller.signal?.throwIfAborted();
    gate.assertActive();
    for (const permission of required) permit(permission);
    scope.signal?.throwIfAborted();
    requireSynchronous(scope.caller.assert_authority_current?.(), "Final image authority check must be synchronous");
  };
  return Object.freeze({
    models() { read(); return port.models(); },
    inspect(model: PluginImageModelSelection) { const copied = copySelection(model); read(); return port.inspect(copied); },
    async generate(request: PluginImageGenerationRequest, options: { readonly signal?: AbortSignal } = {}) {
      const copied = copyRequest(request), scope = generating(), { caller } = scope;
      const signal = AbortSignal.any([scope.signal, options.signal].filter(value => value !== undefined));
      const assertCurrent = () => { options.signal?.throwIfAborted(); current(scope); };
      const beforeEffect = async () => { assertCurrent(); await caller.beforeEffect(); assertCurrent(); };
      await beforeEffect();
      const { authorization_id } = port.inspect(copied.model);
      let result: Awaited<ReturnType<PluginImageGenerationClient["generate"]>>;
      try {
        result = await port.generate(copied, { signal, beforeEffect, assertCurrent });
      } catch (error) {
        if (scope.signal?.aborted && !caller.signal?.aborted && !options.signal?.aborted) assertCurrent();
        throw error;
      }
      await beforeEffect();
      if (!authorization_id || port.inspect(copied.model).authorization_id !== authorization_id) throw platformRefusal(errors.image_model_changed("Image generation authorization is no longer current", { key: "workbench.plugin-runtime.error.image-account-changed" }));
      return result;
    },
  });
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw errors.image_input_invalid("Invalid image generation parameter", { key: "common.error.invalid" });
  return value.trim();
}
function copySelection(model: PluginImageModelSelection): PluginImageModelSelection {
  if (!model || typeof model !== "object") throw errors.image_input_invalid("Missing image model", { key: "common.error.invalid" });
  return { provider_id: text(model.provider_id), model_id: text(model.model_id) };
}
function copyRequest(request: PluginImageGenerationRequest): PluginImageGenerationRequest {
  return { model: copySelection(request?.model), expected_revision: text(request.expected_revision), prompt: text(request.prompt),
    ...(request.size ? { size: text(request.size) } : {}), ...(request.aspect_ratio ? { aspect_ratio: text(request.aspect_ratio) } : {}) };
}
