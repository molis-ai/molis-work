import type { ExactRef, Runtime } from "@prologue/sdk";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

type PurgeDeps = { readonly runtime: Pick<Runtime, "sessions" | "effects" | "resources">; readonly index: Pick<SessionIndexStore, "remove"> };

/**
 * A conversation is deleted for good (its project went). The SDK session goes with its runs and the sub-tasks it opened,
 * and so does what the conversation stored for reading later, which the session's own purge leaves in the pool: its command receipts, the large tool outputs its rounds published and the review documents of its
 * effects. Those are returned first, while the session can still name them; the session goes next and its Host index
 * last, so a purge cut short anywhere is found and finished by the next one.
 */
export async function purgeConversation(deps: PurgeDeps, index: SessionIndex): Promise<void> {
  const session = await deps.runtime.sessions.open(index.ref);
  if (session && session.state !== "purged") {
    const ids = new Set([index.ref.id]);
    const stored = new Map<string, ExactRef<"resource">>();
    const keep = (ref: ExactRef<"resource">) => { stored.set(ref.id, ref); };
    const children = index.attempts.flatMap(attempt => attempt.child_openings ?? []).map(opening => opening.session);
    for (const each of [session, ...await Promise.all(children.map(child => deps.runtime.sessions.open(child)))]) {
      if (!each || each.state === "purged") continue;
      ids.add(each.ref.id);
      for (const run of await each.terminalRuns()) for (const event of await each.replay(run)) {
        if (event.type === "command-receipt") keep(event.receiptRef);
        else if (event.type === "tool-result" && event.resourceRef) keep(event.resourceRef);
      }
    }
    for (const effect of (await deps.runtime.effects.readRecovery()).effects) {
      if (effect.proposal.reviewRef && ids.has(effect.proposal.origin?.session ?? "")) keep(effect.proposal.reviewRef);
    }
    // Revoking one already returned (its window passed, or a purge cut short got to it) does nothing, so any failure here
    // is real (storage could not destroy it): it stops the purge before the session goes, which still names it for the next.
    for (const ref of stored.values()) await deps.runtime.resources.revoke(ref);
    await session.purge(await session.previewPurge());
  }
  await deps.index.remove(index.ref.id);
}

/** A sub-task's own index comes after the conversation that opened it: that conversation's purge takes the sub-task along. */
export function parentsFirst(indexes: readonly SessionIndex[]): SessionIndex[] {
  const opened = new Set(indexes.flatMap(index => index.attempts.flatMap(attempt => attempt.child_openings ?? []).map(opening => opening.session.id)));
  return [...indexes.filter(index => !opened.has(index.ref.id)), ...indexes.filter(index => opened.has(index.ref.id))];
}
