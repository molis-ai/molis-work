import { isDeepStrictEqual } from "node:util";
import { assistantTextStream } from "@molis-ai/molis-work-app-workbench";
import { agentRunPatch, isTerminalOrReconcilingAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRoundChange, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { readText } from "@molis-ai/molis-work-host-base";
import type { AssistantRunSource } from "./assistant-work-reads.js";
import { stateOf } from "./assistant-present.js";
import { drawAssistantTurn } from "./assistant-view-html.js";

function changedTail<T>(before: readonly T[], after: readonly T[]) {
  let from = 0;
  while (from < before.length && from < after.length && isDeepStrictEqual(before[from], after[from])) from++;
  if (from !== before.length || from !== after.length) return { from, entries: after.slice(from) };
}

type Changes = { changes: AssistantRoundChange[] } | { snapshot: true; refreshObjects: boolean };

/** Diff runtime-owned immutable events, but publish only Assistant fields. The first
 * observation may be a different instance of the snapshot or already ahead of it. */
export function streamChanges(source: AssistantRunSource, objects: AssistantWorkView["objects"], materials?: AssistantWorkView["rounds"][number]["materials"]) {
  let previous = source.run;
  let drawing: { id: string; append: ReturnType<typeof assistantTextStream> } | undefined;
  return (current: AgentRunView): Changes => {
    const before = previous;
    previous = current;
    const changes: AssistantRoundChange[] = [];
    const patch = agentRunPatch(before, current);
    if (!patch || patch.type !== "patch") return { changes };
    const changed = (key: keyof AgentRunView) => before[key] !== current[key] && !isDeepStrictEqual(before[key], current[key]);
    const phase = changed("phase");
    const ended = phase && isTerminalOrReconcilingAgentPhase(current.phase);
    const detail = phase && stateOf(before.phase, false) !== stateOf(current.phase, false)
      || changed("awaiting_input") || changed("skill_reads") || changed("todo") || changed("model_switch") || changed("stop_reason");
    if (ended) return { snapshot: true, refreshObjects: true };
    if (patch.activity) {
      const old = source.project(before).activity, next = source.project(current).activity;
      const tail = changedTail(old, next);
      if (tail) {
        const wrote = tail.entries.some((item, index) => {
          const previous = old[tail.from + index];
          return item.verb === "change" && item.state === "completed" &&
            (previous?.state !== "completed" || previous.verb !== "change" || previous.call_id !== item.call_id || previous.sequence !== item.sequence);
        });
        if (wrote) {
          return { snapshot: true, refreshObjects: true };
        }
        // Rebuild the verified Skill links when a method first returns. No
        // related object changed and no plugin surface needs to be read.
        if (tail.entries.some((item, i) => item.skill?.status === "succeeded" && !old[tail.from + i]?.skill)) {
          return { snapshot: true, refreshObjects: false };
        }
        // While multiple approvals wait in the same phase, settling or adding one
        // changes tool activity without leaving `awaiting-review`; refresh the reviews list.
        if (current.phase === "awaiting-review") {
          return { snapshot: true, refreshObjects: false };
        }
        changes.push({ type: "activity-upsert", tail });
      }
    }
    if (detail) return { snapshot: true, refreshObjects: false };
    if (patch.turns) {
      const a = before.turns.at(-1), b = current.turns.at(-1);
      if (a?.kind === "assistant" && b?.kind === "assistant" && a.turn_id === b.turn_id && patch.turns.from === before.turns.length - 1
        && patch.turns.entries.length === 1 && b.text.startsWith(a.text) && b.text.length > a.text.length) {
        if (drawing?.id !== a.turn_id) {
          drawing = { id: a.turn_id, append: assistantTextStream(objects, readText, materials) };
          drawing.append(a.text);
        }
        const text = b.text.slice(a.text.length);
        changes.push({ type: "turn-delta", turn_id: b.turn_id, from: a.text.length, text, html: drawing.append(text) });
      } else {
        // A new turn, correction or an input receipt. Tail indexes are those of
        // the public list, never the runtime's unfiltered indexes.
        const tail = changedTail(source.project(before).turns, source.project(current).turns);
        if (tail) {
          drawing = undefined;
          changes.push({ type: "turns", tail: { from: tail.from, entries: tail.entries.map(turn => drawAssistantTurn(turn, objects, readText, undefined, materials)) } });
        }
      }
    }
    if (phase || changed("retry_wait")) changes.push({ type: "phase", phase: current.phase, retry_wait: current.retry_wait });
    if (changed("usage")) changes.push({ type: "usage", usage: current.usage });
    return { changes };
  };
}
