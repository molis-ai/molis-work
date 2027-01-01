import type { AttentionSurfaceEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ContextRelationType } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ActionError, defineErrorCodes, requireSynchronous, type ActionCallContext, type ActionSubject, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginLifecycleState } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FormKind, PresentationBlockAnswer, PresentationBlockInput, PresentationDeclaration, PresentationOverview, PresentationStartForm, PresentationValues, PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef, UiSlotDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import type { HomeLayout, SurfaceGroup, SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isIsoTimestamp, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import type { TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { HomeLayouts } from "./home-layouts.js";
import type { SurfaceCorrections } from "./stores.js";
import type { SurfaceFallbackProof, SurfaceSubjectReader, startDeadline } from "./values.js";

export const surfaceErrors = defineErrorCodes("surfaces", {
  compose_failed: "internal",
  slot_unknown: "not_found",
  mount_not_declared: "not_found",
  /** The home layout changed again after the change that is to be taken back. */
  layout_changed: "conflict",
});

export interface SurfacePlugin {
  plugin_id: string;
  /** Whose words the plugin's declarations and answers name, keyed how: `pluginTextOwner` of the Manifest the Host read this plugin from. */
  text_owner: TextOwner;
  install_id: string;
  scope: "project" | "home";
  revision: string;
  state: PluginLifecycleState;
  presentation?: PresentationDeclaration;
  slots: readonly UiSlotDescriptor[];
  /** Only for an installation visible on this project's home. The Host supplies these facts from the same catalog read. */
  home?: SurfaceHomePlugin;
}

export interface SurfaceHomePlugin extends Omit<SurfaceInstallationRef, "scope" | "install_id"> {
  readonly order: number;
  /** The installation should be available here but has no current activation (not a deliberate switch-off). */
  readonly unavailable?: true;
  /** Off here for as long as the person is only trying it in their own space. */
  readonly on_trial?: true;
  /** Only the actual stage selected by the Host. */
  readonly stage_view_id?: string;
  /** Only real input forms whose contribution binds this exact action in this installation. */
  readonly forms?: ReadonlyArray<PresentationStartForm & { readonly action: ExactActionReference }>;
  readonly enable?:
    | { readonly kind: "project_membership"; readonly action: ExactActionReference; readonly expected_revision: string }
    | { readonly kind: "project_installation"; readonly action: ExactActionReference }
    | { readonly kind: "home_plugin_settings" };
}

export interface SurfaceHomePorts {
  /** A protected display read can extend the same time and in-flight budget through its final field projection. */
  readonly deadline?: ReturnType<typeof startDeadline>;
  /** `wanted`: how many of its objects the home has a place for. */
  overview(action: ActionView, signal: AbortSignal, assertCurrent: () => void, wanted: number): Promise<PresentationOverview>;
  acceptsEmptyInput(action: ActionView): boolean;
  /** Synchronous recheck of the original visible directory, release identities, routes and member revision. */
  retainCatalog(plugins: readonly SurfacePlugin[]): () => void;
  hiddenAboveLabel(count: number): OwnedTextRef;
}

export interface SurfaceActionDirectory {
  readonly views: readonly ActionView[];
  /** Only these exact rows, proved against their original registrations during discovery. */
  retain(views: readonly ActionView[]): () => void;
}

export interface SurfaceRelation {
  derived: ActionSubject;
  origin: ActionSubject;
  type: ContextRelationType;
  revision: number;
}

interface SurfaceCallPorts {
  catalog(): readonly SurfacePlugin[] | Promise<readonly SurfacePlugin[]>;
  readonly corrections: SurfaceCorrections;
  current(): void;
  beforeEffect(): Promise<void>;
}

export interface SurfaceComposePorts extends SurfaceCallPorts {
  readonly caller: Pick<ActionCallContext, "actor_id" | "project_id" | "audience" | "plugin_install_id" | "calling_plugin_uuid" | "allowed_actions">
    & Partial<Pick<ActionCallContext, "principal" | "delegated_by" | "judgment_use" | "host_plugin" | "calling_install_id" | "delegated_action">>;
  readonly signal?: AbortSignal;
  /** The workbench shares the position's read deadline with its final display-field projection. */
  readonly deadline?: ReturnType<typeof startDeadline>;
  retainCatalog?(plugins: readonly SurfacePlugin[]): () => void;
  keepPosition?(forms: readonly FormKind[], pin: boolean): void;
  /** Keep independently proved current references before grouping and relation merging. */
  keepCurrentSubjects?(subjects: readonly ActionSubject[]): void;
  /** The protected consumer keeps this request's proof and verifies its actual opening route. */
  keepFallback?(proof: SurfaceFallbackProof): boolean;
  /** One protected discussion read may show several independent message parts. The action still receives their union. */
  readonly discussion?: {
    views: readonly { subjects: readonly ActionSubject[]; expanded?: true }[];
    keep(groups: readonly SurfaceGroup[], reasons: readonly (OwnedTextRef | undefined)[]): void;
  };
  readonly home?: SurfaceHomePorts;
  /** Optional home layout reader for Cut 1b: when supplied, Home reads per-row overrides from `home_layouts` instead of `surface_corrections`. */
  homeLayout?(): HomeLayout | null;
  discover(): SurfaceActionDirectory | Promise<SurfaceActionDirectory>;
  values(action: ActionView, input: PresentationValuesInput, signal: AbortSignal, assertCurrent: () => void): Promise<PresentationValues>;
  subject: SurfaceSubjectReader;
  /** Keep the readable entries when one source cannot be read. A complete empty list is a separate answer. */
  attention(onIncomplete?: () => void): readonly AttentionSurfaceEntry[];
  relations(candidates: readonly PlacedObject[]): readonly SurfaceRelation[];
  diagnostic?(event: "values_unavailable" | "overview_unavailable" | "block_unavailable" | "action_missing", details: { plugin_id?: string; provider_id?: string; ref?: string; reason?: string }): void;
}

export interface SurfaceBlockPorts extends Pick<SurfaceComposePorts, "caller" | "signal" | "catalog" | "current" | "beforeEffect" | "discover" | "diagnostic"> {
  block(action: ActionView, input: PresentationBlockInput, signal: AbortSignal, assertCurrent: () => void): Promise<PresentationBlockAnswer>;
}

export interface SurfaceCorrectPorts extends SurfaceCallPorts {
  homeLayouts?: Pick<HomeLayouts, "correct">;
  now(): string;
}

export const subjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
export const viewRef = (view: ActionView) => `${view.capability_id}`;
export const viewKey = (view: ActionView) => JSON.stringify([viewRef(view), view.provider.provider_id]);
export const viewRevision = (view: ActionView) => [viewKey(view), view.provider.kind, view.provider.plugin_install_id, view.provider.project_id, view.action.scope,
  view.availability.available ? true : [view.availability.code, view.availability.kind]];

export const invalidInput = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
export const isValidTimestamp = isIsoTimestamp;

export function readFailureReason(error: unknown): string {
  if (typeof errorCode(error) === "string") return String(errorCode(error));
  return error instanceof Error ? error.name : "error";
}

export function checkCurrent(ports: Pick<SurfaceComposePorts, "signal" | "current">): void {
  ports.signal?.throwIfAborted();
  requireSynchronous(ports.current());
}
