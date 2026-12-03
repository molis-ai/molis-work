import type { PluginModelSelection } from "./plugin-model.js";

/** A signed package may select a model already enabled by the person. */
export type PluginModelConfigurationInput = PluginModelSelection;
/** The package's model settings as the Host shows them to it: the enabled providers by name and model, never an endpoint, a connection or a credential. */
export interface PluginModelConfigurationView {
  configured: boolean;
  source: 'selection' | 'provider' | 'environment' | 'none';
  selection?: PluginModelSelection;
  effective_selection?: PluginModelSelection;
  providers: Array<{ provider_id: string; name: string; enabled: boolean; has_credential: boolean; models: Array<{ model_id: string; display_name: string; enabled: boolean }> }>;
}

/** A Home package's own model settings, derived by the Host from the package's `effects.modelSettings` (BL-491). */
export interface PluginModelConfigurationClient {
  /** Only this consumer's selected provider/model names, also usable during availability discovery. */
  selection(): PluginModelSelection | undefined;
  read(): Promise<PluginModelConfigurationView>;
  save(input: PluginModelConfigurationInput): Promise<PluginModelConfigurationView>;
}
