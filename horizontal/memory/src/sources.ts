import type { AgentMemorySourceRef, AgentMemorySourceSnapshot, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { saidAnswersIn } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { theirMessage } from "./spoken.js";

/** An original's identity never changes with its consuming Run, Work, queue job or retry. A `call` has no conversation (`calls.ts`): in place of one it has the space it was made in. */
export interface MemoryInputIdentity { actor_id: string; session_id: string; kind: "original" | "supplement" | "answer" | "call"; input_id: string }
const INPUT_SOURCE_PREFIX = "molis-input:1:";

export function memoryInputSource(identity: MemoryInputIdentity): AgentMemorySourceRef {
  return { event_id: INPUT_SOURCE_PREFIX + JSON.stringify([identity.actor_id, identity.session_id, identity.kind, identity.input_id]), version: "1" };
}

export function readMemoryInputSource(ref: AgentMemorySourceRef): MemoryInputIdentity | undefined {
  if (ref.version !== "1" || !ref.event_id.startsWith(INPUT_SOURCE_PREFIX) || ref.event_id.length > 1000) return undefined;
  let fields: unknown;
  try { fields = JSON.parse(ref.event_id.slice(INPUT_SOURCE_PREFIX.length)); } catch { return undefined; }
  if (!Array.isArray(fields) || fields.length !== 4 || !fields.every(value => typeof value === "string" && value.length > 0 && value.length <= 200)
    || !["original", "supplement", "answer", "call"].includes(fields[2])) return undefined;
  const identity: MemoryInputIdentity = { actor_id: fields[0], session_id: fields[1], kind: fields[2], input_id: fields[3] };
  return memoryInputSource(identity).event_id === ref.event_id ? identity : undefined;
}

const UNUSABLE: readonly string[] = ["failed", "cancelled", "stopped", "reconcile-required"];
/** Candidate material is a projection of owner facts; SourcePort still rereads each reference at commit. */
export const memoryInputSnapshots = (actorId: string, views: readonly AgentRunView[]): AgentMemorySourceSnapshot[] => typedIn(actorId, views.filter(view => !UNUSABLE.includes(view.phase)));
/** All the person typed in these rounds, however they ended, in the order they said it. On a question card that is what they wrote, never what they picked. */
export function typedIn(actorId: string, views: readonly AgentRunView[]): AgentMemorySourceSnapshot[] {
  const sources = new Map<string, AgentMemorySourceSnapshot>();
  const add = (identity: MemoryInputIdentity, text: string, at: number | undefined) => {
    if (!text.trim() || at === undefined || !Number.isFinite(at)) return;
    const ref = memoryInputSource(identity);
    if (!sources.has(ref.event_id)) sources.set(ref.event_id, { ...ref, speaker: { kind: "person", id: actorId }, derivation: "original", occurred_at_ms: at, text });
  };
  for (const view of views) {
    const original = view.original_input;
    if (original?.written_by === "person") add({ actor_id: actorId, session_id: original.ref.session_id, kind: "original", input_id: original.ref.input_id }, original.text, Date.parse(original.occurred_at));
    for (const answer of saidAnswersIn(view)) add({ actor_id: actorId, session_id: view.ref.session_id, kind: "answer", input_id: answer.input_id }, answer.text, answer.at_ms);
    for (const turn of view.turns) if (turn.steer && !turn.said && ["applied", "read"].includes(turn.steer.state)) {
      const text = personalInputText(turn.text, turn.steer);
      if (text !== undefined) add({ actor_id: actorId, session_id: view.ref.session_id, kind: "supplement", input_id: turn.steer.id }, text, turn.steer.accepted_at_ms);
    }
  }
  return [...sources.values()].sort((a, b) => a.occurred_at_ms - b.occurred_at_ms);
}

/** When the first of these was said: 无痕 asks whether that was during it. */
export const saidAt = (sources: readonly AgentMemorySourceSnapshot[]): string => new Date(Math.min(...sources.map(one => one.occurred_at_ms))).toISOString();

/** When these words were last said, by the messages given; undefined where none of them has them. */
export function lastSaid(words: string, sources: readonly Pick<AgentMemorySourceSnapshot, "text" | "occurred_at_ms">[]): string | undefined {
  const at = sources.filter(one => theirMessage(words, [one.text]) !== null).map(one => one.occurred_at_ms);
  return at.length ? new Date(Math.max(...at)).toISOString() : undefined;
}
