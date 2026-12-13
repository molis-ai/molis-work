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
    const text = attempt.subagent_retry_tasks?.[id]; return typeof text === "string" && text.trim() ? [[id, text]] : [];
  }));
}
function childGeneration(facts: unknown, parentRun: string, session: ExactRef<"session">, run: ExactRef<"run">): boolean {
  // This optional persisted proof cannot make the original raw history unreadable.
  if (!Array.isArray(facts) || !facts.every((fact: Partial<ChildOpeningFact> | null) => fact && typeof fact === "object"
    && typeof fact.parent_run === "string" && fact.format === "caller-only-v2"
    && fact.session?.kind === "session" && typeof fact.session.id === "string" && Number.isInteger(fact.session.revision) && fact.session.revision > 0
    && fact.run?.kind === "run" && typeof fact.run.id === "string" && Number.isInteger(fact.run.revision) && fact.run.revision > 0)) return false;
  const matching = facts.filter(fact => fact.parent_run === parentRun && sameRef(fact.session, session) && sameRef(fact.run, run));
  return matching.length === 1 && matching[0]!.format === "caller-only-v2";
}
/** A safe task is exact text from the attested child's one caller opening, never the raw all-user display string. */
export function childCallerTask(facts: readonly ChildOpeningFact[], parentRun: string, session: ExactRef<"session">, run: ExactRef<"run">, events: readonly ModelEvent[]): string | undefined {
  return childGeneration(facts, parentRun, session, run) ? canonicalCallerOpening(events) : undefined;
}

/** Freeze this Session's accepted caller intents. Raw reading remains independent from model-history attribution. */
export function sessionOpeningReader(index: SessionIndex, store: SessionIndexStore,
  bindTask: (id: string, title: string, task: string) => boolean): SessionOpeningReader {
  const saved = structuredClone(index);
  return async ({ sessionRef, runRef }) => {
    if (!sameRef(sessionRef, saved.ref) || runRef.kind !== "run" || runRef.revision !== 1) return { status: "unavailable" };
    const matches = saved.attempts.filter(attempt => attempt.run_id === runRef.id);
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
    const page = attempt.paged_task;
    if (page) {
      // The SDK checks each supplied line against its own immutable ledger. Never substitute the large original
      // for its opening or regenerate the pointer from a newer template. Bind only this attributed task.
      const material = attempt.frozen.text_materials.find(item => item.material_id === page.id);
      if (!material?.title || material.delivery !== "on-demand" || !page.opening || !bindTask(page.id, material.title, attempt.task))
        return { status: "unavailable" };
    }
    return { status: "original", user: [page?.opening ?? attempt.task] };
  };
}
