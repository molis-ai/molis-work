import { ActionError, type ActionAvailability, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";

/**
 * The one answer to "which registration does this reference mean" (batch 113 W1-f). Several providers may register the same
 * `capability_id` and version; a reference that names its provider finds that one exactly, and one that does not finds the only
 * visible provider or gets every candidate back. Nothing here picks for the caller: no order, no source and no label decides.
 */
export interface ActionCandidate {
  readonly provider_id: string;
  readonly plugin_id?: string;
  readonly title: string;
  readonly summary?: string;
}

export type ActionResolution =
  | { readonly kind: "found"; readonly descriptor: HostCapabilityDescriptor }
  | { readonly kind: "ambiguous"; readonly candidates: readonly ActionCandidate[] }
  | { readonly kind: "refused"; readonly code: "actions.missing" | "actions.scope_mismatch"; readonly reason: string };

export interface ActionResolutionSource {
  /** Every registration with this exact identity and version, in any project. */
  candidates(reference: { readonly capability_id: string; readonly version: number }): readonly HostCapabilityDescriptor[];
}

export interface ActionResolutionReference {
  readonly capability_id: string;
  readonly version: number;
  readonly provider_id?: string;
}

const visibleIn = (descriptor: HostCapabilityDescriptor, projectId: string | null | undefined) =>
  !descriptor.action_provider?.project_id || descriptor.action_provider.project_id === projectId;

export function resolveAction(registry: ActionResolutionSource, context: { readonly project_id?: string | null },
  reference: ActionResolutionReference): ActionResolution {
  const all = registry.candidates(reference);
  const named = reference.provider_id === undefined ? all : all.filter(descriptor => descriptor.action_provider?.provider_id === reference.provider_id);
  const visible = named.filter(descriptor => visibleIn(descriptor, context.project_id));
  if (visible.length === 1) return { kind: "found", descriptor: visible[0]! };
  if (!visible.length) {
    return named.length ? { kind: "refused", code: "actions.scope_mismatch", reason: "能力属于其他项目" }
      : { kind: "refused", code: "actions.missing", reason: "能力未注册或版本已失效" };
  }
  return { kind: "ambiguous", candidates: sortedCandidates(visible.map(descriptor => actionCandidate(descriptor.action_provider, descriptor.action?.description))) };
}

/** One provider as a candidate: its identity, plugin and name, and what its action says it does. */
export function actionCandidate(provider: Pick<ActionProvider, "provider_id" | "plugin_id" | "title"> | undefined, summary?: string): ActionCandidate {
  return {
    provider_id: provider?.provider_id ?? "",
    ...(provider?.plugin_id ? { plugin_id: provider.plugin_id } : {}),
    title: provider?.title ?? "",
    ...(summary ? { summary } : {}),
  };
}

/** Candidates in provider-id order only: no source, label or registration order decides which comes first. */
export function sortedCandidates(candidates: readonly ActionCandidate[]): ActionCandidate[] {
  return [...candidates].sort((left, right) => left.provider_id < right.provider_id ? -1 : left.provider_id > right.provider_id ? 1 : 0);
}

export function ambiguityError(candidates: readonly ActionCandidate[]): ActionError {
  return new ActionError("actions.provider_ambiguous", "同名能力有多个提供方，请指明 provider_id", { details: { candidates } });
}

/** The found registration, or the visible error: a reference with several providers names none of them (`actions.provider_ambiguous`). */
export function requireResolvedAction(resolution: ActionResolution): HostCapabilityDescriptor {
  if (resolution.kind === "found") return resolution.descriptor;
  throw resolutionError(resolution);
}

export function resolutionError(resolution: Exclude<ActionResolution, { kind: "found" }>): ActionError {
  if (resolution.kind === "ambiguous") return ambiguityError(resolution.candidates);
  return new ActionError(resolution.code, resolution.reason);
}

/**
 * A reference whose named provider is gone while another provider now has the same identity: a different capability of the same
 * name, never substituted for it, and said so (`actions.provider_changed`) instead of "not found".
 */
export function providerReplaced(registry: ActionResolutionSource, context: { readonly project_id?: string | null },
  reference: ActionResolutionReference, resolution: ActionResolution): boolean {
  return resolution.kind === "refused" && resolution.code === "actions.missing" && reference.provider_id !== undefined
    && resolveAction(registry, context, { capability_id: reference.capability_id, version: reference.version }).kind !== "refused";
}

/** Why a reference resolves to no registration a caller may run: the provider changed, or the resolution's own reason. */
export function referenceError(registry: ActionResolutionSource, context: { readonly project_id?: string | null },
  reference: ActionResolutionReference, resolution: Exclude<ActionResolution, { kind: "found" }>): ActionError {
  return providerReplaced(registry, context, reference, resolution)
    ? new ActionError("actions.provider_changed", "能力提供方已变化，原引用不能自动替换") : resolutionError(resolution);
}

/** The same answer as an availability, for a check that reports instead of throwing (a dependency, a directory row). */
export function resolutionAvailability(resolution: Exclude<ActionResolution, { kind: "found" }>): ActionAvailability & { available: false } {
  return resolution.kind === "ambiguous"
    ? { available: false, code: "actions.provider_ambiguous", reason: "同名能力有多个提供方，请指明 provider_id" }
    : { available: false, code: resolution.code, reason: resolution.reason };
}
