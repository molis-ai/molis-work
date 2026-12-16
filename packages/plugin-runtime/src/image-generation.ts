import { platformRefusal } from "./plugin-refusal-door.js";
import { isImageModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginImageConnectionState, PluginImageGenerationClient, PluginImageGenerationDeclaration, PluginImageGenerationRequest, PluginImageTarget, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { currentPluginAction, inPluginInstance, type PluginActionScope, type PluginInstance } from "./action-scope.js";

const errors = defineErrorCodes("plugin", {
  image_action_required: "forbidden", image_permission_undeclared: "forbidden", image_concurrent_required: "forbidden", image_input_invalid: "invalid", image_connection_changed: "conflict",
});
export interface PluginImageGenerationDispatch {
  readonly signal: AbortSignal;
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
}
export interface PluginImageGenerationPort {
  templates: PluginImageGenerationClient["templates"];
  connections(): readonly ConnectorConnectionView[];
  inspect(target: PluginImageTarget): PluginImageConnectionState;
  bind(target: PluginImageTarget, connectionId: string): void;
  unbind(slotId: string): void;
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
 */
export function createPluginImageGenerationClient(manifest: Pick<PluginManifest, "permissions">, port: PluginImageGenerationPort,
  gate: PluginImageGenerationGate, declaration: PluginImageGenerationDeclaration): PluginImageGenerationClient {
  const declared = new Set(manifest.permissions.map(entry => entry.permission));
  const permissions = Object.freeze({ read: declaration.read_permission, write: declaration.write_permission, generate: declaration.generate_permission });
  const permit = (permission: string) => {
    gate.assertActive();
    if (!declared.has(permission)) throw errors.image_permission_undeclared("Plugin does not declare the required image permission", { key: "common.error.forbidden" });
    gate.requireGrant(permission);
  };
  const action = (required: readonly string[], command = false, checkAuthority = true) => {
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, gate)) throw errors.image_action_required("Image service requires an active action of this instance", { key: "common.error.forbidden" });
    for (const permission of required) {
      permit(permission);
      if (!scope.definition.action.permissions.includes(permission)) throw errors.image_permission_undeclared("Action does not declare the required image permission", { key: "common.error.forbidden" });
    }
    if (command && scope.definition.operation !== "command") throw errors.image_action_required("Changing an image connection requires a command", { key: "common.error.forbidden" });
    scope.signal?.throwIfAborted();
    if (checkAuthority) requireSynchronous(scope.caller.assert_authority_current?.(), "Final image authority check must be synchronous");
    return scope;
  };
  const read = (generationAllowed = false) => {
    const scope = currentPluginAction();
    const permission = generationAllowed && scope?.definition.action.permissions.includes(permissions.generate) ? permissions.generate
      : generationAllowed && scope?.definition.action.permissions.includes(permissions.write) ? permissions.write : permissions.read;
    // Availability can read metadata during the kernel authority check; never recursively re-enter that check.
    if (scope) action([permission], false, false);
    else permit(permission); // Discovery sees metadata; it cannot dispatch or mutate a binding.
  };
  const current = (scope: PluginActionScope, required: readonly string[]) => {
    // Caller abort first, then the instance's own grant/active errors, then activation revocation (`scope.signal`, C-09).
    scope.caller.signal?.throwIfAborted();
    for (const permission of required) permit(permission);
    scope.signal?.throwIfAborted();
    requireSynchronous(scope.caller.assert_authority_current?.(), "Final image authority check must be synchronous");
  };
  return Object.freeze({
    templates() { read(); return port.templates(); },
    connections() { read(); return port.connections(); },
    inspect(target: PluginImageTarget) { read(true); return port.inspect(copyTarget(target)); },
    async bind(target: PluginImageTarget, connectionId: string) {
      const copied = copyTarget(target), id = text(connectionId);
      const scope = action([permissions.write], true);
      await scope.caller.beforeEffect(); current(scope, [permissions.write]);
      port.bind(copied, id);
    },
    async unbind(slotId: string) {
      const id = text(slotId), scope = action([permissions.write], true);
      await scope.caller.beforeEffect(); current(scope, [permissions.write]);
      port.unbind(id);
    },
    async generate(request: PluginImageGenerationRequest, options: { readonly signal?: AbortSignal } = {}) {
      const copied = copyRequest(request), required = [permissions.generate, "model:invoke"];
      const scope = action(required);
      const { caller, definition } = scope;
      if (definition.action.scheduling !== "concurrent") throw errors.image_concurrent_required("Image generation requires a concurrent action", { key: "common.error.forbidden" });
      const signal = AbortSignal.any([scope.signal, options.signal].filter(value => value !== undefined));
      const assertCurrent = () => { caller.signal?.throwIfAborted(); options.signal?.throwIfAborted(); current(scope, required); };
      const beforeEffect = async () => { assertCurrent(); await caller.beforeEffect(); assertCurrent(); };
      await beforeEffect();
      const original = port.inspect(copied);
      let result: Awaited<ReturnType<PluginImageGenerationClient["generate"]>>;
      try {
        result = await port.generate(copied, { signal, beforeEffect, assertCurrent });
      } catch (error) {
        if (scope.signal?.aborted && !caller.signal?.aborted && !options.signal?.aborted) assertCurrent();
        throw error;
      }
      await beforeEffect();
      const state = port.inspect(copied);
      if (!original.authorization_id || !state.available || state.authorization_id !== original.authorization_id) throw platformRefusal(errors.image_connection_changed("Image generation authorization is no longer current", { key: "workbench.plugin-runtime.error.image-account-changed" }));
      return result;
    },
  });
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw errors.image_input_invalid("Invalid image service parameter", { key: "common.error.invalid" });
  return value.trim();
}
function copyTarget(target: PluginImageTarget): PluginImageTarget {
  if (!target || typeof target !== "object") throw errors.image_input_invalid("Missing image service target", { key: "common.error.invalid" });
  return { slot_id: text(target.slot_id), base_url: text(target.base_url) };
}
function copyRequest(request: PluginImageGenerationRequest): PluginImageGenerationRequest {
  if (!isImageModelApiFormat(request?.protocol)) throw errors.image_input_invalid("Unsupported image protocol", { key: "common.error.invalid" });
  if (request.protocol === "gemini-images" && request.size || request.protocol === "openai-images" && request.aspect_ratio) throw errors.image_input_invalid("Image dimensions do not match the protocol", { key: "common.error.invalid" });
  return { ...copyTarget(request), expected_revision: text(request.expected_revision), protocol: request.protocol,
    model: text(request.model), prompt: text(request.prompt),
    ...(request.size ? { size: text(request.size) } : {}), ...(request.aspect_ratio ? { aspect_ratio: text(request.aspect_ratio) } : {}) };
}
