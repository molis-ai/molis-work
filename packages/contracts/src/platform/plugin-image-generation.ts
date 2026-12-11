import type { ImageModelApiFormat, ImageModelTemplate } from "../modules/model-providers.js";
import type { ConnectorConnectionView } from "../services/connector-host.js";

/** A business slot in this installation's trusted Home connection namespace. */
export interface PluginImageTarget {
  readonly slot_id: string;
  readonly base_url: string;
}
export interface PluginImageConnectionState {
  readonly connection_id: string | null;
  readonly available: boolean;
  readonly has_key: boolean;
  readonly reason?: string;
  /** Opaque snapshot used before dispatch. Editing account metadata can change it. */
  readonly revision: string;
  /** Identifies the current use of this bound account. Cancellation by the connector invalidates it, including across a rebind to the same account. */
  readonly authorization_id: string | null;
}
export interface PluginImageGenerationRequest extends PluginImageTarget {
  readonly expected_revision: string;
  readonly protocol: ImageModelApiFormat;
  readonly model: string;
  readonly prompt: string;
  readonly size?: string;
  readonly aspect_ratio?: string;
}
export interface PluginImageGenerationClient {
  templates(): readonly ImageModelTemplate[];
  connections(): readonly ConnectorConnectionView[];
  /** Read-only: inspecting an address never pins a connection to it. */
  inspect(target: PluginImageTarget): PluginImageConnectionState;
  bind(target: PluginImageTarget, connection_id: string): Promise<void>;
  unbind(slot_id: string): Promise<void>;
  generate(request: PluginImageGenerationRequest, options?: { readonly signal?: AbortSignal }): Promise<{
    readonly images: readonly { readonly bytes: Uint8Array; readonly mime?: string }[];
    /** Connection revision used to send this request. Later edits to its metadata do not invalidate the pictures. */
    readonly revision: string;
  }>;
}
/**
 * What a plugin's Manifest declares (`image_generation`, PG-102), like any plugin's: the permissions that read, bind and generate.
 * Its slots are bound under a namespace the Host derives from the plugin's UUID (`pluginImageNamespace`); the plugin names none.
 */
export interface PluginImageGenerationDeclaration {
  readonly read_permission: string;
  readonly write_permission: string;
  readonly generate_permission: string;
}
