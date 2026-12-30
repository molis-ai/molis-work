import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";

// The plugin the person tries is the draft's own (batch 114-2): what the team made better of it takes its place by itself, as far as the person agreed
// to when they started. The Studio says when a version is good enough; whether it may go in, and putting it in, is the installation service's.

/** How the last try to put a better version in place went. A version that went in leaves nothing to say. */
export type StudioRenewal =
  | { readonly state: "renewing" }
  /** It wants something the person has not agreed to, so the install sheet is theirs to answer. */
  | { readonly state: "asks_more" }
  /** It did not take over: what they were trying goes on as it was, but for `lost`, when that could not be put back either. `reason` is in the person's language. */
  | { readonly state: "kept"; readonly reason: string; readonly lost?: true };

export interface StudioTrialVersion { readonly build_uuid: string; readonly plugin_uuid: string; readonly bundle: PluginPackageBundle }

export interface StudioTrialPort {
  /** Whether the installed copy is this very version. */
  current(version: StudioTrialVersion): boolean;
  /** Puts it in the place of the one on trial. Throws when the trial, the agreement or the draft no longer stands: then there is nothing to tell. */
  renew(version: StudioTrialVersion, call: { readonly locale: string | null; assertCurrent(): void }): Promise<StudioRenewal | null>;
}
