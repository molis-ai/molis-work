import type {
  PluginAppContribution,
  PluginManifest,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";

import type { PluginEventContract } from "./event-contract.js";

/** One activated Plugin instance, resolved lazily when work arrives for it. */
export interface PluginActiveInstance {
  install_id: string;
  /** False once the Host revoked or stopped this instance mid-flight. */
  active(): boolean;
  contribution: PluginAppContribution;
  /** The exact redeemed definition and activation, available only while this offer is current. */
  source?(): PluginContributionSource | undefined;
}

export interface PluginContributionSource {
  readonly manifest: PluginManifest;
  readonly activation: PluginStartContext;
}

/**
 * The Host side that coordination services (events, wiring) depend on.
 *
 * They never reach into lifecycle state themselves: enabling, activation,
 * isolation and revocation stay with whoever owns the Plugin set.
 */
export interface PluginHostLifecycle {
  manifest(pluginId: string): PluginManifest | undefined;
  contract(pluginId: string): PluginEventContract | undefined;
  /**
   * The Plugin's enablement epoch. It stays stable across a restart, so work
   * already queued survives one; only revoking the Plugin invalidates it.
   * `undefined` means the Plugin is not enabled and must receive nothing.
   */
  generation(pluginId: string): number | undefined;
  /**
   * Durable identity from Runtime; unlike generation(), it survives Host restart. `holds` answers, at the moment it is asked, whether the
   * installation holds a permission: the Host's permission service decides (`PluginRuntimeApi.holds`), never a list kept on the record.
   */
  installation(pluginId: string): { install_id: string; installation_generation: string; manifest_digest: string; running: boolean; holds(permission: string): boolean } | undefined;
  enabledPluginIds(): readonly string[];
  /** Passive observation: never starts, enables, recovers or creates an owner store. */
  activeInstance?(pluginId: string): PluginActiveInstance | undefined;
  ensureStarted(pluginId: string): Promise<PluginActiveInstance | undefined>;
}
