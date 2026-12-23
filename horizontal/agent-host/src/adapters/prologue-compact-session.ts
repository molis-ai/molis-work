import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentCompactionChoice, AgentConversationCompactResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { runModelParams } from "./prologue-common.js";
import { effectiveCompactionAboveTokens, effectiveContextWindow } from "./prologue-frozen.js";
import type { RunDeps } from "./prologue-node-port.js";
import { createPrologueCompactor } from "./prologue-round-lifecycle.js";
import { conversationCharacterId } from "./prologue-round-setup.js";
import { sessionOpeningReader } from "./prologue-session-index.js";

/**
 * Compact a conversation because the person asked to, not because its window is full.
 *
 * A running round takes it up before its next model call. An idle conversation is compacted here and now: the runtime keeps where it
 * got to, and the next round opens from there. No round starts and nothing is added to the conversation.
 */
export async function compactConversation(deps: RunDeps, { session_id }: AgentSessionRef, compaction: AgentCompactionChoice,
  signal?: AbortSignal): Promise<AgentConversationCompactResult> {
  const { runtime, state } = deps;
  for (const [run, session] of state.runSessions) {
    const active = session === session_id ? state.activeRuns.get(run) : undefined;
    if (active?.live() && active.compact) { active.compact(); return { status: "requested" }; }
  }
  const index = await deps.index.read(session_id), session = index && await runtime.sessions.open(index.ref);
  if (!index || !session || session.state === "purged") throw agentErrors.session_unknown("Session missing or permanently closed", { key: "workbench.prologue.error.session-ended" });
  // The next round goes on with the model and folder of the last one, unless the person picks others: compact for those.
  const last = [...index.attempts].reverse().find(attempt => attempt.run_id && !attempt.refused);
  if (!last) return { status: "nothing" };
  const model = await deps.options.modelConfiguration(last.model_selection);
  if (!model) throw new ActionError("actions.model_required", "No model configured for the compaction", { text_key: "common.error.model-required" });
  const directory = last.frozen.directory?.canonical_path;
  const root = directory === undefined ? undefined : await runtime.workspace.authorize({ path: directory, posture: "read-only" });
  const window = effectiveContextWindow(model.context_tokens, DEFAULT_CONTEXT_WINDOW_TOKENS);
  const context = window && { ...window, ...(model.compact_at_percent === undefined ? {} : { compact_at_percent: model.compact_at_percent }) };
  const { maxOutputTokens } = runModelParams(model, undefined, undefined, window?.window_tokens);
  const target = { protocol: model.protocol, endpoint: model.endpoint, model: model.model, credentialRef: await deps.credentials.modelRefFor(model.credential_ref) };
  const character = runtime.characters.create({ id: conversationCharacterId(session_id), name: "compaction", role: "compaction", tools: [] });
  const outcome = await runtime.compactSession({
    session, start: target, ...(root && { rootRef: root.ref }), ...(signal && { signal }),
    readOpening: sessionOpeningReader(index, deps.index, () => true),
    agent: { characterRef: character.ref, toolNames: [] },
    context: { compactAboveTokens: effectiveCompactionAboveTokens(compaction, context, { protocol: model.protocol, thinking: model.thinking, max_output_tokens: model.max_output_tokens }),
      ...(window && { windowTokens: window.window_tokens }) },
    compactor: createPrologueCompactor({ runtime, prompt: compaction.prompt, connection: { current: target },
      ...(maxOutputTokens !== undefined && { maxOutputTokens }), ...(deps.trackTextRun && { trackTextRun: deps.trackTextRun }) }),
  }).catch((error: { code?: string }) => {
    if (error.code === "SESSION_RUN_ACTIVE" || error.code === "SESSION_RECOVERY_BUSY") throw agentErrors.session_busy("The conversation started working again", { key: "workbench.prologue.error.session-busy" });
    throw error;
  });
  const usage = outcome.usage.reduce((sum, { input, output }) => ({ calls: sum.calls + 1, input: sum.input + (input.tokens ?? 0), output: sum.output + (output.tokens ?? 0) }), { calls: 0, input: 0, output: 0 });
  return { status: outcome.status === "compacted" ? "compacted" : "nothing", ...(usage.calls && { usage }) };
}
