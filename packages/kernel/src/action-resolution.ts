import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, actionErrorFromAvailability, type ActionAvailability, type ActionErrorKind, type ActionProvider, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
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
function referencedProviderId(reference: ActionResolutionReference): string | undefined {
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

/** One provider as a candidate: its identity, plugin and name, and summary. */
export function actionCandidate(provider: Pick<ActionProvider, "provider_id" | "plugin_id" | "title" | "summary"> | undefined, summary?: string): ActionCandidate {
  const description = summary ?? provider?.summary;
  return {
    provider_id: provider?.provider_id ?? "",
    ...(provider?.plugin_id ? { plugin_id: provider.plugin_id } : {}),
    title: provider?.title ?? "",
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

export function actionKey(reference: ActionReference): string {
  return `${reference.capability_id}`;
}

/**
 * One caller's directory looked up as `resolveAction` resolves the registry (batch 113 W1-f): a reference naming its provider finds that
 * row; one naming none finds the only row of that identity, and several providers name none of them (`actions.provider_ambiguous`).
 * A reference whose provider is gone gets a row that now has its identity (the first by provider id), so the caller's own provider check
 * says the provider changed instead of "not found", as `ActionService` does; it is never run in its place. The directory is indexed once,
 * on the first lookup.
 */
export function actionDirectoryLookup(directory: readonly ActionView[]): (reference: ActionReference) => ActionView | undefined {
  let byKey: Map<string, ActionView[]> | undefined;
  return reference => {
    if (!byKey) {
      byKey = new Map();
      for (const row of directory) {
        const rows = byKey.get(actionKey(row));
        if (rows) rows.push(row); else byKey.set(actionKey(row), [row]);
      }
    }
    const rows = byKey.get(actionKey(reference)) ?? [];
    if (reference.provider_id !== undefined) {
      return rows.find(row => row.provider.provider_id === reference.provider_id)
        ?? rows.reduce<ActionView | undefined>((first, row) => !first || row.provider.provider_id < first.provider.provider_id ? row : first, undefined);
    }
    if (rows.length > 1) throw ambiguityError(sortedCandidates(rows.map(row => actionCandidate(row.provider, row.action.description))));
    return rows[0];
  };
}

/**
 * One directory pass: every action's availability is asked within it, so what those checks read (a provider's own state,
 * the configured model) is read once and shared. Nothing is kept outside a pass, so a call, or the next directory, reads afresh.
 *
 * Backed by `AsyncLocalStorage` so concurrent async discovery passes stay isolated from one another and `ExtensionHost` worker
 * callbacks (`HostCall` snapshot) inherit the exact pass that dispatched them.
 */
type Sync<T> = () => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never);
type Pass = WeakMap<object, Map<unknown, unknown>>;
const DIRECTORY_PASS_SLOT = Symbol.for("molis.work.directory-pass.v1");
function directoryPassStorage(): AsyncLocalStorage<Pass | undefined> {
  const existing = Reflect.get(globalThis, DIRECTORY_PASS_SLOT) as AsyncLocalStorage<Pass | undefined> | undefined;
  if (existing) return existing;
  const created = new AsyncLocalStorage<Pass | undefined>();
  Object.defineProperty(globalThis, DIRECTORY_PASS_SLOT, { value: created, enumerable: false, writable: false, configurable: false });
  return created;
}
const passStorage = directoryPassStorage();

/** A nested directory shares the reads of its enclosing pass. */
export function inDirectoryPass<T>(run: Sync<T>): T {
  return passStorage.getStore() ? run() : inCheckPass(run);
}

export function inDirectoryPassAsync<T>(run: () => Promise<T>): Promise<T> {
  return passStorage.getStore() ? run() : inCheckPassAsync(run);
}

/** Each invocation gate starts a fresh pass even when called from a listing. */
export function inCheckPass<T>(run: Sync<T>): T {
  return passStorage.run(new WeakMap(), run);
}

export function inCheckPassAsync<T>(run: () => Promise<T>): Promise<T> {
  return passStorage.run(new WeakMap(), run);
}

/**
 * A check made right before a side effect (C-09) reads what is current, never an answer a directory pass kept: it runs outside any pass,
 * and its parts do not share reads either, since a caller's check between them may stop a provider or revoke a grant synchronously. A
 * directory pass only saves reads while listing.
 */
export function outsideDirectoryPass<T>(run: Sync<T>): T {
  if (passStorage.getStore() === undefined) return run();
  return passStorage.run(undefined, run);
}

/** `read()` once per pass for `scope` and `key`; outside a pass, every time. A read that throws is not kept. */
export function rememberInDirectoryPass<T>(scope: object, key: unknown, read: () => T): T {
  const current = passStorage.getStore();
  if (!current) return read();
  const answers = current.get(scope) ?? current.set(scope, new Map()).get(scope)!;
  if (answers.has(key)) return answers.get(key) as T;
  const value = read();
  answers.set(key, value);
  return value;
}
