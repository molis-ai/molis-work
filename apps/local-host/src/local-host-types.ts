import type { HostCapabilityInvocation, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionSelection, CallContext, CallDescription, CallObservation, CallOutcome, SubjectOfferChoiceView } from "@molis-ai/molis-work-kernel";
import type { ActionAvailability, ActionCallContext, ActionClient, ActionDefinition, ActionExecutionContext, ActionProvider, ActionReference, ActionSceneClient, ActionSceneDefinition, ActionSceneUsage, ActionSceneView, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";

/** Host composition can project a subset of its directory without changing the caller's authority. */
export interface HostActionClient extends ActionClient {
  discoverMatching?(caller: ActionCallContext, select: ActionSelection): ReturnType<ActionClient["discover"]>;
  /** Resolve an explicit target for a Host-bound call, including its current refusal. */
  resolveForCall?: ActionClient["discoverOne"];
}

/** Host-internal scene client supporting narrow single-scene lookup without changing public contracts. */
export interface HostSceneClient extends ActionSceneClient {
  discoverScenes(
    context: ActionCallContext,
    judgment?: ActionReference,
    reference?: { readonly scene_id: string; readonly version: number; readonly provider_id?: string },
  ): readonly ActionSceneView[] | Promise<readonly ActionSceneView[]>;
}

/** Host adapters that pin an owner before calling must use invocation resolution. */
export function resolveForCall(client: HostActionClient, caller: ActionCallContext, reference: ActionReference) {
  return client.resolveForCall ? client.resolveForCall(caller, reference) : client.discoverOne(caller, reference);
}

/** Standalone consumers can select from the ordinary client's authorized directory. */
export async function matchingActions(client: HostActionClient, caller: ActionCallContext, select: ActionSelection): Promise<readonly ActionView[]> {
  if (client.discoverMatching) return client.discoverMatching(caller, select);
  return (await client.discover(caller)).filter(view => select(view, view.provider));
}

/** `client` narrowed to the actions `select` keeps: the listing, and a lookup of one, show only those. */
export function selectedActionClient(client: HostActionClient, select: ActionSelection): ActionClient {
  return {
    invoke: client.invoke,
    discover: caller => matchingActions(client, caller, select),
    discoverOne: async (caller, reference) => {
      const view = await client.discoverOne(caller, reference);
      return view && select(view, view.provider) ? view : undefined;
    },
  };
}

export interface LocalHostRuntimeFactory<Runtime> {
  open(reference: LocalHostProjectReference): Runtime | Promise<Runtime>;
  close(runtime: Runtime, reference: LocalHostProjectReference): void | Promise<void>;
}

export type ActionAvailabilityCheck = (context: ActionCallContext, action: ActionView) => ActionAvailability | Promise<ActionAvailability>;
/** What an action the Host registers runs: its project's runtime, the input, and the call's own fences. */
export type HostCapabilityHandler<Runtime, Input, Output> = (runtime: Runtime, input: Input, invocation: HostCapabilityInvocation) => Output | Promise<Output>;
/** What one discovery reads once and shares across its actions' dependency checks. */
type SceneReference = Pick<ActionSceneDefinition, "scene_id" | "version"> & { readonly provider_id?: string };
export interface DiscoveryPass {
  actions(): (reference: ActionReference) => ActionView | undefined | Promise<ActionView | undefined>;
  /** The visible rows whose input and output types some role names, in directory order. */
  withRoles(roles: readonly NonNullable<ActionView["action"]["required_roles"]>[number][]): readonly ActionView[] | Promise<readonly ActionView[]>;
  /** The one scene a reference means, or none; a reference several providers answer throws `actions.provider_ambiguous`. */
  scene(reference: SceneReference): ActionSceneView | undefined | Promise<ActionSceneView | undefined>;
  bindings(reference: SceneReference): Promise<readonly ActionSceneUsage[]>;
  choices(): readonly SubjectOfferChoiceView[] | Promise<readonly SubjectOfferChoiceView[]>;
}
export type ActionAvailabilityPolicy = ActionAvailabilityCheck & {
  /** One directory read may share a snapshot; invocation and effect checks always use the live function. */
  snapshotForDiscovery?(context: ActionCallContext): ActionAvailabilityCheck | Promise<ActionAvailabilityCheck>;
};

export interface LocalHostOptions<Runtime> {
  runtimeFactory: LocalHostRuntimeFactory<Runtime>;
  /** Synchronous lifecycle fence; does not grant project access. */
  assertProjectAvailable?(projectId: string): void;
  instanceId?: string;
  /** Identities the platform's own providers register later (a project's platform, when it opens): plugins are refused them from the start (`CapabilityRegistry.reserve`). */
  reservedSystemActions?: Iterable<{ readonly capability_id: string }>;
  /** Scene identities the platform's own providers register later: a plugin is refused a scene of one of them from the start (`ActionService.reserveScenes`). */
  reservedSystemScenes?: Iterable<{ readonly scene_id: string; readonly version: number }>;
  sceneAvailability?(context: ActionCallContext, scene: ActionSceneView): ActionAvailability | Promise<ActionAvailability>;
  actionAvailability?: ActionAvailabilityPolicy;
  /**
   * Whether a plugin calling as itself may use another provider's action: the Host's permission service (`actionPermission`), asked on
   * admission and before each effect. Absent, every such call is refused (batch 113 P 0a).
   */
  pluginPermits?(caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean;
  /** Additional input-specific authority; receives the verified caller and registered definition, never a plugin-supplied contract. */
  inputAuthority?(caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown): import("@molis-ai/molis-work-contracts/platform/actions").ActionInputAuthority | undefined;
  /** Throws to refuse a provider before it is registered: nothing is registered or written for a refused one. */
  admitActionProvider?(provider: ActionProvider, scenes?: readonly ActionSceneDefinition[]): void;
  /**
   * An evaluation room's alone (`evaluation/room.ts`): a platform action whose answers the question holds returns those. Its declaration, the
   * checks and reviews on its calls and their records stay the platform's; only what it gives back is the question's. Undefined: its own handler.
   */
  recordedAnswer?(provider: ActionProvider, definition: ActionDefinition): ((input: unknown, caller: ActionExecutionContext) => unknown) | undefined;
  /** Registration and withdrawal both change a provider's offers. Only registration supplies its scenes. */
  actionProvidersChanged?(provider: ActionProvider, scenes: readonly ActionSceneDefinition[] | undefined, offersChanged: boolean): void;
  /** Every call, once, as it ended (a handler's result or failure, or a refusal before any handler), with its caller and the operation's call id; never its input or result. */
  actionSettled?(caller: CallContext, action: CallDescription, outcome: CallOutcome): void;
  /** The collection exit: every call, once, with its input, result and timing (specs/observation-collection/contract-design.md §4). Must not throw. */
  actionObserved?(caller: CallContext, action: CallDescription, observation: CallObservation): void;
}
