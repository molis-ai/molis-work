import { ActionError, actionErrorFromAvailability, type ActionAvailability, type ActionErrorKind, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";

/**
 * The one answer to "which registration does this reference mean" (batch 113 W1-f). Several providers may register the same
 * `capability_id` and version; a reference that names its provider finds that one exactly, and one that does not finds the only
 * visible provider or gets every candidate back. Nothing here picks for the caller: no order, no source and no label decides.
 */
export interface ActionCandidate {
  readonly provider_id: string;
  readonly plugin_id?: string;
  readonly title: string;
  readonly official?: boolean;
  readonly summary?: string;
}

export type ActionResolution =
  | { readonly kind: "found"; readonly descriptor: HostCapabilityDescriptor }
  | { readonly kind: "ambiguous"; readonly candidates: readonly ActionCandidate[] }
  | { readonly kind: "refused"; readonly code: string; readonly reason: string; readonly error_kind?: ActionErrorKind; readonly text_key?: string; readonly text_args?: TextArgs };

export interface ActionResolutionSource {
  /** Every registration with this exact identity and version, in any project. */
  candidates(reference: { readonly capability_id: string }, projectId?: string | null): readonly HostCapabilityDescriptor[];
  /** Registrations withdrawn because a system provider holds their identity (`CapabilityRegistry`), for saying so to a caller that names them. */
  withdrawn?(reference: { readonly capability_id: string }): readonly HostCapabilityDescriptor[];
}

/** Why a registration a caller named is gone when a system provider took its identity: the platform's actions are never shared. */
export const SYSTEM_IDENTITY_REASON = "The platform reserves this action identity";

export interface ActionResolutionReference {
  readonly capability_id: string;
  readonly provider_id?: string;
  /** A directory row passed back (`ActionView`) names its provider here. */
  readonly provider?: { readonly provider_id?: string };
  /** A registration passed back (`HostCapabilityDescriptor`) names its provider here. */
  readonly action_provider?: { readonly provider_id?: string };
}

/**
 * The provider a reference names: its own `provider_id`, or the provider of the directory row or registration a caller passes back.
 * A caller that found one provider's action and hands that row back means that provider, so another provider registering the same
 * id later neither takes the call over nor makes it ambiguous.
 */
export function referencedProviderId(reference: ActionResolutionReference): string | undefined {
  return reference.provider_id ?? reference.provider?.provider_id ?? reference.action_provider?.provider_id;
}

const visibleIn = (descriptor: HostCapabilityDescriptor, projectId: string | null | undefined) =>
  !descriptor.action_provider?.project_id || descriptor.action_provider.project_id === projectId;

/** Which registrations a caller may see (`callerSees`): an ambiguity names only these, never a provider hidden from the caller. */
export type ActionCandidateFilter = (descriptor: HostCapabilityDescriptor) => boolean;

/**
 * Whether a reference names one registration is decided on what the caller's project has registered, so a caller's permissions never
 * re-route a call that names no provider. Who the candidates are is told only of those `seen` lets the caller see: an ambiguity is
 * never a way to learn another provider's id or title.
 */
export function resolveAction(registry: ActionResolutionSource, context: { readonly project_id?: string | null },
  reference: ActionResolutionReference, seen?: ActionCandidateFilter, registrations?: "offered"): ActionResolution {
  const all = registry.candidates(reference, context.project_id);
  const providerId = referencedProviderId(reference);
  const named = providerId === undefined ? all : all.filter(descriptor => descriptor.action_provider?.provider_id === providerId);
  const visible = named.filter(descriptor => visibleIn(descriptor, context.project_id) && !(registrations === "offered" && descriptor.action_provider?.call_refusal));
  if (visible.length === 1) return { kind: "found", descriptor: visible[0]! };
  // A registration only another project can see is, for this caller, not there: the same code, text and path as one that
  // exists nowhere, so no answer tells a caller what another project has registered.
  if (!visible.length) return MISSING;
  // A call without a provider must remain unambiguous. Only offered providers may appear in the list of candidates.
  const offered = visible.filter(descriptor => !descriptor.action_provider?.call_refusal);
  const refusal = visible[0]?.action_provider?.call_refusal;
  if (!offered.length && refusal) return !seen || visible.some(seen) ? {
    kind: "refused", code: refusal.code, reason: refusal.reason,
    ...(refusal.kind && { error_kind: refusal.kind }), ...(refusal.text_key && { text_key: refusal.text_key }),
    ...(refusal.text_args && { text_args: refusal.text_args }),
  } : MISSING;
  const shown = seen ? offered.filter(seen) : offered;
  // Several providers, none of which this caller may see: to the caller there is nothing there, the same answer as a capability that
  // exists nowhere, so an ambiguity with no one to name never tells a caller that hidden providers registered this identity.
  if (!shown.length) return MISSING;
  return { kind: "ambiguous", candidates: sortedCandidates(shown.map(descriptor => actionCandidate(descriptor.action_provider, descriptor.action?.description))) };
}

const MISSING = Object.freeze({ kind: "refused" as const, code: "actions.missing" as const, reason: "Action not registered", text_key: "common.error.not-found" });

/** One provider as a candidate: its identity, plugin and name, optional display-only official badge, and summary. */
export function actionCandidate(provider: Pick<ActionProvider, "provider_id" | "plugin_id" | "title" | "official" | "summary"> | undefined, summary?: string): ActionCandidate {
  const description = summary ?? provider?.summary;
  return {
    provider_id: provider?.provider_id ?? "",
    ...(provider?.plugin_id ? { plugin_id: provider.plugin_id } : {}),
    title: provider?.title ?? "",
    ...(provider?.official ? { official: true } : {}),
    ...(description ? { summary: description } : {}),
  };
}

/** Candidates in provider-id order only: no source, label or registration order decides which comes first. */
export function sortedCandidates(candidates: readonly ActionCandidate[]): ActionCandidate[] {
  return [...candidates].sort((left, right) => compareCodeUnits(left.provider_id, right.provider_id));
}

export function ambiguityError(candidates: readonly ActionCandidate[]): ActionError {
  return new ActionError("actions.provider_ambiguous", "Multiple providers match the reference", { text_key: "common.error.same-name-choice", details: { candidates } });
}

/** The found registration, or the visible error: a reference with several providers names none of them (`actions.provider_ambiguous`). */
export function requireResolvedAction(resolution: ActionResolution): HostCapabilityDescriptor {
  if (resolution.kind === "found") return resolution.descriptor;
  throw resolutionError(resolution);
}

export function resolutionError(resolution: Exclude<ActionResolution, { kind: "found" }>): ActionError {
  if (resolution.kind === "ambiguous") return ambiguityError(resolution.candidates);
  return actionErrorFromAvailability({
    available: false,
    code: resolution.code,
    reason: resolution.reason,
    ...(resolution.error_kind !== undefined ? { kind: resolution.error_kind } : {}),
    ...(resolution.text_key !== undefined ? { text_key: resolution.text_key } : {}),
    ...(resolution.text_args !== undefined ? { text_args: resolution.text_args } : {}),
  });
}

/**
 * A reference whose named provider is gone while another provider now has the same identity: a different capability of the same
 * name, never substituted for it, and said so (`actions.provider_changed`) instead of "not found".
 */
export function providerReplaced(registry: ActionResolutionSource, context: { readonly project_id?: string | null },
  reference: ActionResolutionReference, resolution: ActionResolution): boolean {
  return resolution.kind === "refused" && resolution.code === "actions.missing" && referencedProviderId(reference) !== undefined
    && resolveAction(registry, context, { capability_id: reference.capability_id }).kind !== "refused";
}

/** Why a reference resolves to no registration a caller may run: the provider changed, or the resolution's own reason. */
export function referenceError(registry: ActionResolutionSource, context: { readonly project_id?: string | null },
  reference: ActionResolutionReference, resolution: Exclude<ActionResolution, { kind: "found" }>): ActionError {
  const providerId = referencedProviderId(reference);
  if (resolution.kind === "refused" && providerId !== undefined && registry.withdrawn?.(reference)
    .some(descriptor => descriptor.action_provider?.provider_id === providerId && visibleIn(descriptor, context.project_id))) {
    return new ActionError("actions.missing", SYSTEM_IDENTITY_REASON, { text_key: "workbench.scene.owner_disabled" });
  }
  return providerReplaced(registry, context, reference, resolution)
    ? new ActionError("actions.provider_changed", "Referenced action provider changed", { text_key: "workbench.kernel.error.provider-changed" }) : resolutionError(resolution);
}

/** The same answer as an availability, for a check that reports instead of throwing (a dependency, a directory row). */
export function resolutionAvailability(resolution: Exclude<ActionResolution, { kind: "found" }>): ActionAvailability & { available: false } {
  return resolution.kind === "ambiguous"
    ? { available: false, code: "actions.provider_ambiguous", reason: "Multiple providers match the reference", text_key: "common.error.same-name-choice" }
    : { available: false, code: resolution.code, reason: resolution.reason,
      ...(resolution.error_kind && { kind: resolution.error_kind }), ...(resolution.text_key && { text_key: resolution.text_key }),
      ...(resolution.text_args && { text_args: resolution.text_args }) };
}
