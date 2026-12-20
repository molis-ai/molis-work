import type { ChildPromptDispatch } from "../model-dispatch.js";
import { childSetup } from "./prologue-child-setup.js";
import type { Runtime } from "@prologue/sdk";
import type { PrologueApprovalBridge } from "./prologue-approvals.js";
import type { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import type { PrologueCredentialBridge } from "./prologue-credentials.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { createPrologueMcpLibrary } from "./prologue-mcp.js";
import type { createPrologueMemory } from "./prologue-memory.js";
import type { createSessionMessages } from "./prologue-messages.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import type { createWorkGraphs } from "./prologue-work-graphs.js";
import type { createConfirmedPlanBoards } from "./prologue-confirmed-plan.js";
import type { PrologueSurfaces } from "./prologue-surfaces.js";
import type { createPrologueWaits } from "./prologue-waits.js";
import type { PrologueStartInput } from "./prologue.js";
import type { DispatchGuards, PrologueNodeAdapterOptions, RoundState } from "./prologue-node-kit.js";
import type { SessionIndexStore } from "./prologue-session-index.js";
import type { WorkDelegationStore } from "../delegations.js";
import type { RoundResourceExpiry } from "./prologue-round-resources.js";

/** What every stage of a round is given: the runtime, the Host's ports and the live state, and the shapes the stages hand each other. */

export interface RunDeps {
  readonly runtime: Runtime;
  /** Per-invocation commit checks (prologue-effects): the SDK's writes in a call re-check the caller first. */
  readonly effects: PrologueEffects;
  readonly memoryAuthority: ReturnType<typeof import("./prologue-memory-authority.js").createPrologueMemoryAuthority>;
  readonly options: PrologueNodeAdapterOptions;
  readonly state: RoundState;
  readonly index: SessionIndexStore;
  readonly dispatchGuards: DispatchGuards;
  readonly surfaces: () => PrologueSurfaces | undefined;
  readonly mcpLibrary: ReturnType<typeof createPrologueMcpLibrary>;
  readonly platformMemory: ReturnType<typeof createPrologueMemory>;
  readonly credentials: PrologueCredentialBridge;
  readonly stepBoards: ReturnType<typeof createConfirmedPlanBoards>;
  readonly conversationBoards: ConversationBoards;
  readonly workGraphs: ReturnType<typeof createWorkGraphs>;
  readonly messages: ReturnType<typeof createSessionMessages>;
  readonly waitsPort: ReturnType<typeof createPrologueWaits>;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  readonly approvals: PrologueApprovalBridge | undefined;
  readonly delegations: WorkDelegationStore;
  /** A round's large tool outputs go back to the pool a while after the round ends. */
  readonly roundResources: RoundResourceExpiry;
  /** Tracks ephemeral compaction model runs so `assertDirectoriesIdle` never flags them as ownerless writes (P1-14). */
  readonly trackTextRun?: import("./prologue-inference.js").TrackTextRun;
  /** The runtime's own repeat notices, as the person's switch stood when the Home started the runtime; absent: the runtime's default (on). */
  readonly repeatNotice?: boolean;
}

export type Started = Awaited<ReturnType<Runtime["startAgentRun"]>>;

export type Session = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;

export type ChildRole = NonNullable<PrologueStartInput["subagents"]>[number];

export type ChildDispatches = {
  readonly prepared: Map<string, ReturnType<ChildPromptDispatch>>;
  readonly runs: Map<string, ReturnType<ChildPromptDispatch>["sent"]>;
};

export type ChildMaterials = Awaited<ReturnType<typeof childSetup>>["childMaterials"];
