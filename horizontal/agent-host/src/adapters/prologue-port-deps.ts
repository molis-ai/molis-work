import type { Runtime } from "@prologue/sdk";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import type { ContinuationStarts } from "./prologue-collaboration.js";
import type { createPrologueRecovery } from "./prologue-recovery.js";
import type { RunDeps } from "./prologue-run-deps.js";
import type { PrologueEffects } from "./prologue-effects.js";
import type { createPrologueSchedule } from "./prologue-schedule.js";
import type { PrologueRuntimePort } from "./prologue.js";
import { agentErrors } from "../errors.js";
import type { NodeHost } from "./prologue-node-kit.js";

/** What the port's parts are given beside a round's own: the node host and the Home's long-lived services. */

export interface PortDeps extends RunDeps {
  readonly host: NodeHost;
  readonly starts: ContinuationStarts;
  readonly schedule: ReturnType<typeof createPrologueSchedule>;
  readonly effects: PrologueEffects;
  readonly recovery: ReturnType<typeof createPrologueRecovery>;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  readonly readQuestion: (run: AgentRunRef, id: string, revision: number) => ReturnType<Runtime["effects"]["pendings"]["read"]> extends Promise<infer P> ? Promise<NonNullable<P>> : never;
  readonly shutdown: PrologueRuntimePort["shutdown"];
}

/** The runtime's session behind one of ours, or the reason it cannot be read. */
export async function openSessionOf(deps: PortDeps, sessionId: string) {
  const index = await deps.index.read(sessionId), session = index && await deps.runtime.sessions.open(index.ref);
  if (!session) throw agentErrors.session_unknown("Cannot open the session for queued input", { key: "workbench.prologue.error.queue-unavailable" });
  return session;
}
