import { agentErrors } from "../errors.js";
import type { ExactRef, PurgePreview, Runtime } from "@prologue/sdk";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";

type PurgeDeps = { readonly runtime: Pick<Runtime, "sessions">; readonly index: Pick<SessionIndexStore, "read" | "update" | "remove"> };
type Target = { readonly holder: string; readonly ref: ExactRef<"session">; readonly own: boolean; preview?: PurgePreview };

/**
 * A project's conversations are deleted for good. The SDK's purge takes each session's runs and what they stored for
 * reading later (command receipts, large tool outputs, the review documents of its effects) off the disk. A sub-task that
 * keeps no index of its own (a read-only one in the main workspace) is known only from the parent's `child_openings`, so it
 * goes with that parent: its decision is kept in the parent's index under its session id.
 *
 * Every session still there gets a fresh decision in one disk scan (`previewPurgeMany`); every decision is kept in its index
 * before the SDK has any of them; then one batch purge (`purgeMany`) takes them all. A purge cut short leaves the sessions
 * purged but still cleaning, and only the same decisions finish it, so the next deletion hands back the kept ones. A kept
 * decision that names another session than the one it is kept under is refused before anything is handed over. The indexes
 * go last. Returns the ids of every session it purged.
 */
export async function purgeConversations(deps: PurgeDeps, indexes: readonly SessionIndex[]): Promise<string[]> {
  const targets: Target[] = [];
  const seen = new Set(indexes.map(index => index.ref.id));
  for (const index of indexes) {
    targets.push({ holder: index.ref.id, ref: index.ref, own: true, ...(index.purge_preview ? { preview: index.purge_preview } : {}) });
    for (const opening of index.attempts.flatMap(attempt => attempt.child_openings ?? [])) {
      if (seen.has(opening.session.id)) continue;
      seen.add(opening.session.id);
      if (await deps.index.read(opening.session.id)) continue;
      const kept = index.purge_previews?.[opening.session.id];
      targets.push({ holder: index.ref.id, ref: opening.session, own: false, ...(kept ? { preview: kept } : {}) });
    }
  }
  const fresh: Target[] = [];
  for (const target of targets) {
    const session = await deps.runtime.sessions.open(target.ref);
    if (session && session.state !== "purged") fresh.push(target);
  }
  if (fresh.length) {
    const previews = await deps.runtime.sessions.previewPurgeMany(fresh.map(target => target.ref));
    fresh.forEach((target, at) => { target.preview = previews[at]; });
    for (const holder of new Set(fresh.map(target => target.holder))) {
      await deps.index.update(holder, saved => {
        for (const target of fresh.filter(one => one.holder === holder)) {
          if (target.own) saved.purge_preview = target.preview;
          else (saved.purge_previews ??= {})[target.ref.id] = target.preview!;
        }
      });
    }
  }
  const handed = targets.filter(target => target.preview);
  const mismatched = handed.find(target => target.preview!.sessionRef.id !== target.ref.id);
  if (mismatched) throw agentErrors.history_invalid(`Stored purge decision belongs to another session: ${mismatched.ref.id}`, { key: "common.error.invalid" });
  if (handed.length) await deps.runtime.sessions.purgeMany(handed.map(target => target.preview!));
  for (const index of indexes) await deps.index.remove(index.ref.id);
  return targets.map(target => target.ref.id);
}

/** Conversations end parents first: a sub-task's own index comes after the conversation that opened it. */
export function parentsFirst(indexes: readonly SessionIndex[]): SessionIndex[] {
  const opened = new Set(indexes.flatMap(index => index.attempts.flatMap(attempt => attempt.child_openings ?? []).map(opening => opening.session.id)));
  return [...indexes.filter(index => !opened.has(index.ref.id)), ...indexes.filter(index => opened.has(index.ref.id))];
}
