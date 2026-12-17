import type { CheckerResult } from "@prologue/sdk";
import type { AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";

/** Trusted session identity, read by the adapter; never supplied in checker parameters. */
type OwnedCheckScope = AgentSessionView["owner"] & { session_id: string };

/**
 * A Host domain can prove a narrow read grant from its durable owner record after a restart. This is an App port,
 * never a plugin/model registration API. Both authorization and reading must be side-effect-free and model-free.
 */
export interface OwnedConditionChecker {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
  checkParams(params: unknown): string | undefined;
  /** Recheck ownership and current grants at registration and before and after every read. Throws to refuse. */
  authorize(scope: OwnedCheckScope, params: unknown): Promise<void>;
  read(scope: OwnedCheckScope, params: unknown, signal: AbortSignal): Promise<{
    status: "pending" | "satisfied" | "failed" | "unknown"; note?: string; source?: { ref: string };
  }>;
}

export function ownedConditionChecks(checkers: readonly OwnedConditionChecker[], owner: (sessionId: string) => Promise<AgentSessionView["owner"] | undefined>) {
  const entries = new Map(checkers.map(checker => [checker.id, checker]));
  if (entries.size !== checkers.length || checkers.some(checker => !/^molis\.[a-z][a-z0-9-]*$/.test(checker.id)
    || ["molis.action-query", "molis.file-present"].includes(checker.id))) throw new Error("Duplicate or invalid host checker name");
  const scopeOf = async (sessionId: string): Promise<OwnedCheckScope> => {
    const identity = await owner(sessionId);
    if (!identity) throw agentErrors.collaboration_check_refused("Cannot verify the wait owner's session", { key: "common.error.forbidden" });
    return { ...identity, session_id: sessionId };
  };
  return {
    entries,
    async authorized(id: string, sessionId: string, params: unknown): Promise<boolean> {
      try { await entries.get(id)!.authorize(await scopeOf(sessionId), params); return true; }
      catch { return false; }
    },
    async check(id: string, sessionId: string, params: unknown, signal: AbortSignal): Promise<CheckerResult> {
      const checker = entries.get(id)!;
      let scope: OwnedCheckScope;
      const denied: CheckerResult = { status: "unknown", refused: { code: agentErrors.collaboration_check_refused("Wait checker authorization refused", { key: "common.error.forbidden" }).code } };
      try { scope = await scopeOf(sessionId); await checker.authorize(scope, params); }
      catch { signal.throwIfAborted(); return denied; }
      signal.throwIfAborted();
      let result: CheckerResult;
      try { result = await checker.read(scope, params, signal); }
      catch { signal.throwIfAborted(); return { status: "unknown" }; }
      try { await checker.authorize(scope, params); }
      catch { signal.throwIfAborted(); return denied; }
      signal.throwIfAborted();
      // The SDK repeats its note in the model's next turn. The owner's UI note may contain an account or display name.
      return { status: result.status, source: result.source };
    },
  };
}
