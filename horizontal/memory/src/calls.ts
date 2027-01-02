import type { AgentMemorySourceRef, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryInputSource, readMemoryInputSource } from "./sources.js";

/*
 * What the person wrote for a plugin's AI in one call of its own, such as what a form should ask about (decision 164). A conversation keeps what was
 * said in it and is read again; a single call keeps nothing. So its words are noted here until they were learned from, and after that only while a
 * suggestion drawn from them waits for the person, who decides it against what they said.
 */
export interface SaidInCall { text: string; plugin_id: string; /** The space it was said in. */ project_id: string; at: string; learned?: true }
/** Keyed by the space first, so that they go with a project that is deleted (`memory-ledger.ts`). */
export const SAID = "said-in-call";
const key = (project_id: string, id: string) => JSON.stringify([project_id, id]);

export function createMemoryCalls(ledger: Pick<MemoryLedgerPort, "prefsNote" | "prefsNotes" | "savePrefsNote" | "dropPrefsNote" | "candidates">) {
  const snapshot = (actorId: string, id: string, { text, project_id, at }: SaidInCall): AgentMemorySourceSnapshot => ({ ...memoryInputSource({ actor_id: actorId, session_id: project_id, kind: "call", input_id: id }),
    speaker: { kind: "person", id: actorId }, derivation: "original", occurred_at_ms: Date.parse(at), text });
  const placeOf = (ref: AgentMemorySourceRef) => { const named = readMemoryInputSource(ref); return named?.kind === "call" ? named : undefined; };
  const read = (ref: AgentMemorySourceRef): { said: SaidInCall; source: AgentMemorySourceSnapshot } | undefined => {
    const place = placeOf(ref), said = place && ledger.prefsNote(place.actor_id, SAID, key(place.session_id, place.input_id)) as SaidInCall | null;
    return place && said ? { said, source: snapshot(place.actor_id, place.input_id, said) } : undefined;
  };
  return {
    note(actorId: string, id: string, said: SaidInCall): AgentMemorySourceSnapshot { ledger.savePrefsNote(actorId, SAID, key(said.project_id, id), said); return snapshot(actorId, id, said); },
    /** As it was said, while it is noted. */
    read,
    /** Learned from, or given up: it stays only for a suggestion that waits. */
    settle(ref: AgentMemorySourceRef): void {
      const place = placeOf(ref), found = read(ref);
      if (!place || !found) return;
      const name = key(place.session_id, place.input_id);
      if (!ledger.candidates(place.actor_id).some(one => one.state === "pending" && one.source_refs?.some(source => source.event_id === ref.event_id))) ledger.dropPrefsNote(place.actor_id, SAID, name);
      else if (!found.said.learned) ledger.savePrefsNote(place.actor_id, SAID, name, { ...found.said, learned: true });
    },
    /** Every one still noted. Not `learned`: the service stopped, or the model gave no answer, before it was. */
    noted: (actorId: string): { said: SaidInCall; source: AgentMemorySourceSnapshot }[] => ledger.prefsNotes(actorId, SAID).map(({ name, body }) => {
      const [, id] = JSON.parse(name) as [string, string]; return { said: body as SaidInCall, source: snapshot(actorId, id, body as SaidInCall) };
    }),
  };
}
export type MemoryCallsApi = ReturnType<typeof createMemoryCalls>;
