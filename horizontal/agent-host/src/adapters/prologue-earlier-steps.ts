import { ActionError, type ExactActionReference, exactBoundActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { projectInputReceipts, readRecordedRound, type ExactRef, type ModelEvent, type RecordedStep, type Session } from "@prologue/sdk";
import type { GatewayFeedback } from "../gateway-prompts.js";
import { toolFeedback } from "./prologue-action-invocation.js";
import { ACTION_TOOL_PREFIX, actionToolRefs } from "./prologue-action-tools.js";
import { CALLING_TOOLS } from "./prologue-run-observation.js";
import { READ_ROLE_PROMPT } from "./prologue-model-switch.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import type { RunDeps } from "./prologue-node-port.js";
import type { SessionIndex } from "./prologue-session-index.js";
import { matchCommandReceipts, readCommandReceipt } from "./prologue-run-store.js";

/** What this conversation's rounds hold under an id: the person's own long supplement, a round as a list of its steps, or a step and what it answered. */
export interface EarlierText { readonly kind: "supplement" | "step"; readonly text: string }

type Attempt = SessionIndex["attempts"][number];
const OUT_OF_BOUNDARY = Symbol("out-of-boundary");

/**
 * The isolation boundary a round may read history across: role/execution, Character, workspace directories, mounted MCP assets,
 * and one-call/telling modes. Matches the runtime's reader boundary so `rN` and step lookups never cross isolation points.
 */
function boundaryKey(attempt: Attempt): string {
  const { frozen } = attempt;
  return JSON.stringify([
    frozen.role_id,
    frozen.execution,
    frozen.character?.character_id ?? null,
    frozen.character?.project_id ?? null,
    frozen.directory?.canonical_path ?? null,
    Boolean(frozen.directory?.read_only),
    Boolean(attempt.telling),
    Boolean(frozen.one_call),
    frozen.directories ? [frozen.directories.default, [...frozen.directories.read_write].sort(), [...frozen.directories.read].sort()] : null,
    (frozen.mcp_sources ?? []).map(source => `${source.server}\0${source.configuration_version}`).sort(),
    (frozen.mcp_tools ?? []).map(tool => `${tool.server}\0${tool.configuration_version}\0${tool.tool}`).sort(),
  ]);
}

/**
 * One earlier step of this conversation by its call id: what was asked and what came back, a command with the whole output its receipt
 * kept. Compaction leaves one line for such a step; this is where the rest is read. Only this conversation's own ledger within the
 * current turn's readable historical boundary is searched, the round asking first.
 *
 * A supplement too long to send whole stays in the conversation as the way to read it, so this round and later ones read it here by the
 * same id. One still queued or withdrawn is not found, nor one its round ended without reading: that went back to the queue, where the
 * person can still take it back.
 *
 * A round whose summary names its entry (`r5`) opens as the list of its steps, without what they answered: that is read step by step.
 * Steps that read pages, Skills, or capabilities no longer offered to this round are omitted; withdrawn `given` references are omitted;
 * historical assistant `replies` stay as recorded.
 *
 * What an action answered is given back only while this round may still use that action. A Skill's text is never given back here, nor a page
 * read of something else, nor what was read of a source the conversation was told of: the Skill catalog, the text's own reader and the
 * source's owner each decide that now, as they did then.
 */
export function earlierStepReader(deps: Pick<RunDeps, "runtime" | "index" | "state">, session: Session, client: AgentActionClient | undefined,
  feedback: GatewayFeedback, signal?: AbortSignal): (id: string, runId?: string) => Promise<EarlierText> {
  const refuse = (key: Parameters<GatewayFeedback>[0]) => toolFeedback(new ActionError("actions.forbidden", feedback(key), { text_key: "common.error.forbidden" }));
  return async (callId, runId) => {
    const indices = new Map<string, SessionIndex | undefined>();
    const readIndex = async (id: string): Promise<SessionIndex | undefined> => {
      if (!indices.has(id)) indices.set(id, await deps.index.read(id));
      return indices.get(id);
    };
    /** The session that ran the round: this one, or the one this conversation branched off with that round. */
    const indexOf = async (targetRunId: string): Promise<SessionIndex | undefined> => {
      const seen = new Set<string>();
      for (let id: string | undefined = session.ref.id; id && !seen.has(id);) {
        seen.add(id);
        const index = await readIndex(id);
        if (index?.attempts.some(attempt => attempt.run_id === targetRunId)) return index;
        id = index?.forked_from?.session;
      }
      return undefined;
    };
    const attemptOf = async (targetRunId: string, isCurrent = false): Promise<Attempt | undefined> => {
      const found = (await indexOf(targetRunId))?.attempts.find(attempt => attempt.run_id === targetRunId);
      if (found || !isCurrent) return found;
      const own = await readIndex(session.ref.id);
      return own ? [...own.attempts].reverse().find(attempt => !attempt.refused && attempt.run_id === undefined) : undefined;
    };
    const stepRefusal = async (targetRunId: string, name: string, input: Readonly<Record<string, unknown>> | undefined,
      result: Extract<ModelEvent, { type: "tool-result" }> | undefined): Promise<"stepIsPage" | "stepIsSkill" | "stepWithdrawn" | undefined> => {
      if (name === ROUND_TEXT_READER || name === READ_ROLE_PROMPT || result?.observationIds?.some(id => id.startsWith("resource:"))) return "stepIsPage";
      let action: ExactActionReference | undefined;
      if (CALLING_TOOLS.has(name)) {
        action = { provider_id: String(input?.provider_id), capability_id: String(input?.capability_id) };
      } else if (name.startsWith(ACTION_TOOL_PREFIX)) {
        const ref = actionToolRefs((await attemptOf(targetRunId))?.frozen.action_tools ?? []).get(name);
        if (!ref) return "stepWithdrawn";
        action = ref;
      }
      if (result?.skillBound || action?.provider_id === SKILLS_PROVIDER_ID) return "stepIsSkill";
      if (action) {
        if (!client) return "stepWithdrawn";
        const view = await exactBoundActionView(client, action).catch(() => undefined);
        if (!view?.availability.available || !view.action.audiences.includes("agent")) return "stepWithdrawn";
      }
      return undefined;
    };
    const isLiveResource = async (ref: ExactRef<"resource">): Promise<boolean> => {
      if (deps.runtime.resources.inspect(ref) === undefined) return false;
      const lifeOf = deps.runtime.resources.lifeOf;
      if (!lifeOf) return true;
      try {
        const life = await lifeOf(ref);
        return life?.state === "live";
      } catch {
        return false;
      }
    };

    const ended = await session.terminalRuns();
    const allRounds = [...new Set([...ended.map(run => run.id), ...(runId ? [runId] : [])])];
    const currentAt = runId === undefined ? allRounds.length - 1 : allRounds.indexOf(runId);
    const rounds = currentAt >= 0 ? allRounds.slice(0, currentAt + 1) : allRounds, last = rounds.length;
    // Restrict readable rounds to the current turn's contiguous isolation boundary (role, Character, folder, MCP assets).
    const currentRunId = rounds.at(-1);
    const currentAttempt = currentRunId ? await attemptOf(currentRunId, true) : undefined;
    let floor = rounds.length;
    if (currentAttempt) {
      const currentBoundary = boundaryKey(currentAttempt);
      floor = rounds.length - 1;
      for (let at = rounds.length - 2; at >= 0; at -= 1) {
        const prev = await attemptOf(rounds[at]!);
        if (!prev || boundaryKey(prev) !== currentBoundary) break;
        floor = at;
      }
    }
    const readable = new Set(rounds.slice(floor));

    let openedEvents: readonly ModelEvent[] = [];
    let opened: Awaited<ReturnType<typeof readRecordedRound>>;
    try {
      opened = await readRecordedRound({
        entry: callId,
        runs: rounds,
        events: async id => {
          if (!readable.has(id)) throw OUT_OF_BOUNDARY;
          openedEvents = await readSdkRunEvents(session, { kind: "run", id, revision: 1 });
          return openedEvents;
        },
      });
    } catch (error) {
      if (error === OUT_OF_BOUNDARY) throw new Error(feedback("roundMissing", { last }));
      throw error;
    }
    if (opened) {
      const { runId: openedRunId, given: rawGiven, steps: rawSteps, ...round } = opened;
      const resultsByCall = new Map<string, Extract<ModelEvent, { type: "tool-result" }>>();
      for (const event of openedEvents) if (event.type === "tool-result") resultsByCall.set(event.callId, event);
      const steps: RecordedStep[] = [];
      for (const step of rawSteps) {
        signal?.throwIfAborted();
        if (await stepRefusal(openedRunId, step.name, step.input, resultsByCall.get(step.callId)) === undefined) {
          steps.push(step);
        }
      }
      const openedAttempt = await attemptOf(openedRunId, openedRunId === currentRunId);
      const toldList = openedAttempt?.told ?? (await readIndex(session.ref.id))?.forked_from?.told ?? [];
      const given: Array<{ readonly name: string; readonly ref: ExactRef<"resource"> }> = [];
      for (const item of rawGiven) {
        signal?.throwIfAborted();
        if (!await isLiveResource(item.ref)) continue;
        const told = toldList.find(one => one.ref.id === item.ref.id && one.ref.revision === item.ref.revision);
        if (told?.whole && !await isLiveResource(told.whole.ref)) continue;
        given.push(item);
      }
      return { kind: "step", text: JSON.stringify({ how: feedback("roundSteps", { last }), ...round, given, steps }, null, 1) };
    }

    const searchOrder = [...(runId && readable.has(runId) ? [runId] : []), ...[...rounds].reverse().filter(id => id !== runId && readable.has(id))];
    for (const id of searchOrder) {
      signal?.throwIfAborted();
      const run = { kind: "run", id, revision: 1 } as const;
      const events = await readSdkRunEvents(session, run);
      const said = projectInputReceipts(events).find(item => item.key === callId && (item.state === "read" || run.id === runId && item.state === "applied"))?.original?.text;
      if (said !== undefined) return { kind: "supplement", text: said };
      const result = [...events].reverse().find(event => event.type === "tool-result" && event.callId === callId);
      if (result?.type !== "tool-result") continue;
      const asked = events.find(event => event.type === "tool-call" && event.call.id === callId);
      const input = asked?.type === "tool-call" ? asked.call.input as Record<string, unknown> : undefined;
      const denied = await stepRefusal(run.id, result.name, input, result);
      if (denied) throw refuse(denied);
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
