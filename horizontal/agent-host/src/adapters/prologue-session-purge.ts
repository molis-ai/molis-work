import type { Runtime } from "@prologue/sdk";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

type PurgeDeps = { readonly runtime: Pick<Runtime, "sessions">; readonly index: Pick<SessionIndexStore, "update" | "remove"> };

/**
 * A conversation is deleted for good (its project went). The SDK's purge takes the session's runs and what they stored
 * for reading later (command receipts, large tool outputs, the review documents of its effects) off the disk. The purge
 * decision is kept in the Host index before the SDK gets it: a purge cut short leaves the session purged but still
 * cleaning, and only that same decision finishes it, so the next deletion hands it back. The index goes last.
 */
export async function purgeConversation(deps: PurgeDeps, index: SessionIndex): Promise<void> {
  const session = await deps.runtime.sessions.open(index.ref);
  let preview = index.purge_preview;
  if (session && session.state !== "purged") {
    const fresh = await session.previewPurge();
    await deps.index.update(index.ref.id, saved => { saved.purge_preview = fresh; });
    preview = fresh;
  }
  if (preview) await deps.runtime.sessions.purge(preview);
  await deps.index.remove(index.ref.id);
}

/** A sub-task's own index comes after the conversation that opened it; each is purged by its own index, never along with the parent. */
export function parentsFirst(indexes: readonly SessionIndex[]): SessionIndex[] {
  const opened = new Set(indexes.flatMap(index => index.attempts.flatMap(attempt => attempt.child_openings ?? []).map(opening => opening.session.id)));
  return [...indexes.filter(index => !opened.has(index.ref.id)), ...indexes.filter(index => opened.has(index.ref.id))];
}
