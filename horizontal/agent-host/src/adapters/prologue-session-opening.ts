import type { PrologueEvent } from "./prologue-stream.js";
import type { ExactRef, ModelEvent, SessionOpeningReader } from "@prologue/sdk";
import type { ChildOpeningFact, SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

/** The Host has already rendered the full submitted task. Its SDK slot may instead contain the registered
 * range-reader instruction. Suppress that one caller slot in the opening prefix, keeping injections, steering,
 * carried inputs, peer notices and subsequent messages even when they have exactly the same text. */
export function submittedOpening(opening: string) {
  let pending = Boolean(opening);
  return (event: PrologueEvent) => {
    if (!pending) return false;
    if (event.type !== "prompt") { pending = false; return false; }
    if (event.role !== "user" || event.text !== opening || event.source !== undefined || event.steerId !== undefined
      || event.carried !== undefined || event.injection !== undefined) return false;
    pending = false;
    return true;
  };
}

/** Only the caller-only creator contract makes this raw prefix an attestation; callers must first prove that generation. */
export function canonicalCallerOpening(events: readonly ModelEvent[]): string | undefined {
  const callers: string[] = [];
  for (const event of events) {
    if (event.type !== "prompt") break;
    if (event.role === "user" && event.source === undefined && event.steerId === undefined && event.carried === undefined) callers.push(event.text);
  }
  return callers.length === 1 && callers[0]!.trim() ? callers[0] : undefined;
}
const sameRef = (left: ExactRef<string> | null | undefined, right: ExactRef<string>) => !!left && left.kind === right.kind && left.id === right.id && left.revision === right.revision;
/** Optional authorship evidence cannot outlive the unique accepted parent attempt that wrote it. */
export function personalContinuationOpenings(attempts: SessionIndex["attempts"]): Record<string, string> | undefined {
  if (attempts.length !== 1 || attempts[0]!.refused) return undefined;
  const attempt = attempts[0]!, ids = attempt.subagent_person_continuations;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) return undefined;
  return Object.fromEntries(ids.flatMap(id => {
    const opening = attempt.subagent_retry_tasks?.[id];
    return opening?.kind === "continue" && typeof opening.text === "string" && opening.text.trim() ? [[id, opening.text]] : [];
  }));
}
/** Whether the parent's persisted fact proves this child attempt was opened with its caller-only task, so `canonicalCallerOpening` may show as the task. */
export function childGeneration(facts: unknown, parentRun: string, session: ExactRef<"session">, run: ExactRef<"run">): boolean {
  // This optional persisted proof cannot make the original raw history unreadable.
  if (!Array.isArray(facts) || !facts.every((fact: Partial<ChildOpeningFact> | null) => fact && typeof fact === "object"
    && typeof fact.parent_run === "string" && fact.format === "caller-only-v2"
    && fact.session?.kind === "session" && typeof fact.session.id === "string" && Number.isInteger(fact.session.revision) && fact.session.revision > 0
    && fact.run?.kind === "run" && typeof fact.run.id === "string" && Number.isInteger(fact.run.revision) && fact.run.revision > 0)) return false;
  const matching = facts.filter(fact => fact.parent_run === parentRun && sameRef(fact.session, session) && sameRef(fact.run, run));
  return matching.length === 1 && matching[0]!.format === "caller-only-v2";
}

/** Freeze this Session's accepted caller intents. Raw reading remains independent from model-history attribution. */
const sameOwner = (a: SessionIndex["owner"], b: SessionIndex["owner"]) =>
  (["project_id", "plugin_id", "install_id", "actor_id"] as const).every(key => a[key] === b[key]);

/**
 * The session whose start record a round of this one has: its own, or for a round carried over when the conversation branched off,
 * the conversation it came from (and so on up), only while they have the same owner.
 */
async function startedIn(saved: SessionIndex, store: SessionIndexStore, runId: string): Promise<SessionIndex | undefined> {
  const seen = new Set<string>();
  let at: SessionIndex | undefined = saved;
  while (at && !at.attempts.some(attempt => attempt.run_id === runId)) {
    const from: SessionIndex["forked_from"] = at.forked_from;
    if (!from?.inherited.includes(runId) || seen.has(from.session)) return undefined;
    seen.add(at.ref.id);
    const parent = await store.read(from.session);
    at = parent && sameOwner(parent.owner, saved.owner) ? parent : undefined;
  }
  return at;
}

export function sessionOpeningReader(index: SessionIndex, store: SessionIndexStore,
  bindTask: (attempt: SessionIndex["attempts"][number]) => boolean): SessionOpeningReader {
  const saved = structuredClone(index);
  return async ({ sessionRef, runRef }) => {
    if (!sameRef(sessionRef, saved.ref) || runRef.kind !== "run" || runRef.revision !== 1) return { status: "unavailable" };
    const started = await startedIn(saved, store, runRef.id);
    if (!started) return { status: "unavailable" };
    const matches = started.attempts.filter(attempt => attempt.run_id === runRef.id);
    if (matches.length !== 1) return { status: "unavailable" };
    const attempt = matches[0]!;
    if (attempt.refused || typeof attempt.task !== "string" || !attempt.task.trim()) return { status: "unavailable" };
    if (saved.parent_run && saved.attempts[0] === attempt) {
      // Old child task was filled from an untyped prompt; only its original parent's new-creation fact can attest it.
      const parent = await store.read(saved.parent_run.session_id);
      const parents = parent?.attempts.filter(item => item.run_id === saved.parent_run!.run_id) ?? [];
      if (!parent || parents.length !== 1 || parents[0]!.refused
        || ["project_id", "plugin_id", "install_id", "actor_id"].some(key => parent.owner[key as keyof typeof parent.owner] !== saved.owner[key as keyof typeof saved.owner])
        || !childGeneration(parents[0]!.child_openings ?? [], saved.parent_run.run_id, sessionRef, runRef)) return { status: "unavailable" };
    }
    // Only now may this exact attempt contribute a task or its original prompt-use spans. The SDK verifies
    // the recorded opening against its own ledger. Re-rendering it from a current template would lose attribution.
    if (!bindTask(attempt)) return { status: "unavailable" };
    return { status: "original", user: [attempt.paged_task?.opening ?? attempt.task] };
  };
}
