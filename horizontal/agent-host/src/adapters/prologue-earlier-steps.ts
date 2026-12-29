import { ActionError, type ExactActionReference, exactBoundActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { projectInputReceipts, readRecordedRound, type Session } from "@prologue/sdk";
import type { GatewayFeedback } from "../gateway-prompts.js";
import { toolFeedback } from "./prologue-action-invocation.js";
import { ACTION_TOOL_PREFIX, actionToolRefs } from "./prologue-action-tools.js";
import { CALLING_TOOLS } from "./prologue-run-observation.js";
import { originalRunEvents, READ_ROLE_PROMPT } from "./prologue-model-switch.js";
import type { RunDeps } from "./prologue-node-port.js";
import type { SessionIndex } from "./prologue-session-index.js";
import { matchCommandReceipts, readCommandReceipt } from "./prologue-run-store.js";

/** What this conversation's rounds hold under an id: the person's own long supplement, a round as a list of its steps, or a step and what it answered. */
export interface EarlierText { readonly kind: "supplement" | "step"; readonly text: string }

/**
 * One earlier step of this conversation by its call id: what was asked and what came back, a command with the whole output its receipt
 * kept. Compaction leaves one line for such a step; this is where the rest is read. Only this conversation's own ledger is searched, the
 * round asking first.
 *
 * A supplement too long to send whole stays in the conversation as the way to read it, so this round and later ones read it here by the
 * same id. One still queued or withdrawn is not found, nor one its round ended without reading: that went back to the queue, where the
 * person can still take it back.
 *
 * A round whose summary names its entry (`r5`) opens as the list of its steps, without what they answered: that is read step by step.
 *
 * What an action answered is given back only while this round may still use that action. A Skill's text is never given back here, nor a page
 * read of something else, nor what was read of a source the conversation was told of: the Skill catalog, the text's own reader and the
 * source's owner each decide that now, as they did then.
 */
export function earlierStepReader(deps: Pick<RunDeps, "runtime" | "index" | "state">, session: Session, client: AgentActionClient | undefined,
  feedback: GatewayFeedback, signal?: AbortSignal): (id: string, runId?: string) => Promise<EarlierText> {
  const refuse = (key: Parameters<GatewayFeedback>[0]) => toolFeedback(new ActionError("actions.forbidden", feedback(key), { text_key: "common.error.forbidden" }));
  /** The session that ran the round: this one, or the one this conversation branched off with that round. */
  const indexOf = async (runId: string) => {
    const seen = new Set<string>();
    for (let id: string | undefined = session.ref.id; id && !seen.has(id);) {
      seen.add(id);
      const index: SessionIndex | undefined = await deps.index.read(id);
      if (index?.attempts.some(attempt => attempt.run_id === runId)) return index;
      id = index?.forked_from?.session;
    }
    return undefined;
  };
  const actionOf = async (runId: string, name: string, input: Record<string, unknown> | undefined): Promise<ExactActionReference | undefined> => {
    if (CALLING_TOOLS.has(name)) return { provider_id: String(input?.provider_id), capability_id: String(input?.capability_id) };
    if (!name.startsWith(ACTION_TOOL_PREFIX)) return undefined;
    const ref = actionToolRefs((await indexOf(runId))?.attempts.find(attempt => attempt.run_id === runId)?.frozen.action_tools ?? []).get(name);
    if (!ref) throw refuse("stepWithdrawn");
    return ref;
  };
  return async (callId, runId) => {
    const ended = await session.terminalRuns(), finished = [...ended].reverse();
    const rounds = [...new Set([...ended.map(run => run.id), ...(runId ? [runId] : [])])], last = rounds.length;
    const opened = await readRecordedRound({ entry: callId, runs: rounds, events: id => originalRunEvents(session, { kind: "run", id, revision: 1 }) });
    if (opened) {
      const { runId: _run, ...round } = opened;
      return { kind: "step", text: JSON.stringify({ how: feedback("roundSteps", { last }), ...round }, null, 1) };
    }
    for (const run of [...(runId ? [{ kind: "run", id: runId, revision: 1 } as const] : []), ...finished.filter(one => one.id !== runId)]) {
      signal?.throwIfAborted();
      const events = await originalRunEvents(session, run);
      const said = projectInputReceipts(events).find(item => item.key === callId && (item.state === "read" || run.id === runId && item.state === "applied"))?.original?.text;
      if (said !== undefined) return { kind: "supplement", text: said };
      const result = [...events].reverse().find(event => event.type === "tool-result" && event.callId === callId);
      if (result?.type !== "tool-result") continue;
      const asked = events.find(event => event.type === "tool-call" && event.call.id === callId);
      const input = asked?.type === "tool-call" ? asked.call.input as Record<string, unknown> : undefined;
      if (result.name === ROUND_TEXT_READER || result.name === READ_ROLE_PROMPT || result.observationIds?.some(id => id.startsWith("resource:"))) throw refuse("stepIsPage");
      const action = await actionOf(run.id, result.name, input);
      if (result.skillBound || action?.provider_id === SKILLS_PROVIDER_ID) throw refuse("stepIsSkill");
      if (action) {
        const view = client && await exactBoundActionView(client, action);
        if (!view?.availability.available || !view.action.audiences.includes("agent")) throw refuse("stepWithdrawn");
      }
      const ran = events.some(event => event.type === "command-receipt" && event.callId === callId) ? await indexOf(run.id) : undefined;
      // A receipt that cannot be read leaves what the step showed at the time.
      const output = ran && await matchCommandReceipts(deps, ran.ref.id, run.id, new Set([callId]))
        .then(found => { const match = found.get(callId); return match ? readCommandReceipt(deps.runtime, run.id, match) : undefined; }).catch(() => undefined);
      return { kind: "step", text: JSON.stringify({ tool: result.name, ...(input && { input }), outcome: result.outcome ?? "unknown", ...(result.errorCode && { error_code: result.errorCode }),
        ...(output ? { exit_code: output.exit_code, stdout: output.stdout, stderr: output.stderr, ...(output.stop_reason && { stop_reason: output.stop_reason }),
          ...(output.truncated && { output_truncated: true }) } : { result: result.text }) }, null, 1) };
    }
    throw new Error(feedback("roundMissing", { last }));
  };
}
