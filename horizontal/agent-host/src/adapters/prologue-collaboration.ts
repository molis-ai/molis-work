import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentContinuationStarter } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { CollaborationHost, ExactRef, Runtime } from "@prologue/sdk";
import { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";

/**
 * Molis's side of the SDK's collaboration: the check the Runtime asks for before each child it dispatches, and the Host's
 * answer when a continuation may start by itself. The boards, their cells, waits and continuations are the SDK's; where a
 * round stands is the conversation board's (prologue-conversation-board.ts).
 */

/** The continuations the runtime is asking the Host to start right now (it claimed them first), by runtime. */
const STARTING = new WeakMap<Runtime, ReadonlySet<string>>();
/**
 * Whether the runtime claimed this continuation to ask the Host to start it, and that ask still lasts: the round the Host
 * starts for it binds to it, as to an eligible one.
 */
export const hostStarting = (runtime: Runtime, key: string) => STARTING.get(runtime)?.has(key) === true;

/** Who owns a session: its project and installation (the session index's record). */
export type SessionOwnerOf = (sessionId: string) => Promise<{ project_id: string; plugin_id: string; install_id: string } | undefined>;

/**
 * The Host's side of the runtime's continuation starts (specs/work-line/spec.md, result return). The composition root serves
 * one starter; until it does, or after it withdraws it, every ask is answered `later` and the continuation stays eligible.
 */
export function createContinuationStarts(ownerOf: SessionOwnerOf) {
  let starter: AgentContinuationStarter | undefined;
  const starting = new Set<string>();
  return {
    starting: starting as ReadonlySet<string>,
    ownerOf,
    current: () => starter,
    /** Bound once the runtime exists: its rounds see which continuations are being started. */
    bind(runtime: Runtime): void { STARTING.set(runtime, starting); },
    serve(next: AgentContinuationStarter): () => void {
      starter = next;
      return () => { if (starter === next) starter = undefined; };
    },
    mark(key: string): () => void { starting.add(key); return () => { starting.delete(key); }; },
  };
}
export type ContinuationStarts = ReturnType<typeof createContinuationStarts>;

/** What the Host asks of a parent round before its child is let out: the round's own pre-dispatch check (authority, install, cancel). */
export interface DispatchChecks {
  beforeChildDispatch?: CollaborationHost["beforeChildDispatch"];
  selectPrompt(runId: string): SelectPrompt | undefined;
  forRun(runId: string): import("./prologue-node-kit.js").DispatchGuard | undefined;
  onAdmitted?(request: { parentRunId: string; parentSessionId: string; childSessionId: string; node: string;
    character?: import("@prologue/sdk").ExactRef<"character">; tools: readonly string[] }): void | Promise<void>;
}

/**
 * The Host's answer to the Runtime before each dispatch: the parent round's own check is run again, so a revoked or
 * disabled caller lets no child out. Roles and directories are checked when the child starts (`verifySubagentStart`),
 * before its first model request. A refusal is a code the Runtime records on the attempt; nothing is dispatched.
 */
export function createCollaborationHost(checks: DispatchChecks, starts: ContinuationStarts): CollaborationHost {
  return {
    /**
     * A continuation may go on by itself: the starter the composition root serves decides who starts it. The runtime asks only
     * when the session has no round going or starting, and gives the claim back by the answer (`later` keeps it eligible).
     */
    async startContinuation({ continuation, scope }) {
      const starter = starts.current();
      if (!starter) return { later: { code: "agent.continuation_no_starter" } };
      const sessionId = continuation.target.session.id;
      let owner;
      try { owner = await starts.ownerOf(sessionId); }
      catch { return { later: { code: "agent.storage_busy" } }; }
      if (!owner) return { refused: { code: "agent.continuation_unknown" } };
      const done = starts.mark(continuation.requestKey);
      try {
        const answer = await starter({ runtime_id: PROLOGUE_RUNTIME_ID, project_id: owner.project_id, session_id: sessionId, owner: { plugin_id: owner.plugin_id, install_id: owner.install_id },
          request_key: continuation.requestKey, wait_id: continuation.wait.ref.id, taskboard_id: scope.board, node_id: scope.node });
        if ("run" in answer) return { run: { kind: "run", id: answer.run.run_id, revision: 1 } as ExactRef<"run"> };
        return "refused" in answer ? { refused: bounded(answer.refused) } : { later: bounded(answer.later) };
      } finally { done(); }
    },
    ...(checks.beforeChildDispatch && { beforeChildDispatch: checks.beforeChildDispatch }),
    async admitDispatch(request) {
      const run = request.parent.run.id;
      const check = checks.forRun(run);
      // Both verdict fields appear in the parent's next tool result. An exception can include private operator data.
      if (!check) return { admit: false, code: "agent.collaboration_not_bound", note: toolReply(TOOL_PROMPTS.childDispatch, checks.selectPrompt(run)) };
      try {
        const fence = await check();
        requireSynchronous(fence?.(), "The final dispatch check must be synchronous");
      } catch {
        return { admit: false, code: "agent.dispatch_refused", note: toolReply(TOOL_PROMPTS.childDispatch, checks.selectPrompt(run)) };
      }
      try {
        await checks.onAdmitted?.({
          parentRunId: request.parent.run.id,
          parentSessionId: request.parent.session.id,
          childSessionId: request.child.session.id,
          node: request.node,
          character: request.character,
          tools: request.tools,
        });
      } catch {
        return { admit: false, code: "agent.storage_busy", note: toolReply(TOOL_PROMPTS.childSetup, checks.selectPrompt(run)) };
      }
      return { admit: true };
    },
  };
}

/**
 * A reason the runtime records: the code, cut to the runtime's 64-character code (a longer one makes the whole answer unreadable to it,
 * `HOST_FAILED`). It carries no words: whoever shows the held continuation reads the code in its own language.
 */
const bounded = (reason: { code: string }) => ({ code: reason.code.slice(0, 64) });
