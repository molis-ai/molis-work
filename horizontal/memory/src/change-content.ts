import type { MemoryChangeRecord } from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fromEntryMeta } from "./facts.js";
import type { MemoryForgettingApi } from "./forgetting.js";
import { isErrorCode, isUnreadableRow, optSignal, refusedAsNothing, withoutContent, type MemoryBackendEntry, type MemoryBackendPort } from "./support.js";

type Version = Pick<MemoryBackendEntry, "version" | "text" | "meta">;

/** How much of a suggestion's basis a change quotes; the memory's own evidence keeps the longer one. */
const BASIS_LENGTH = 120;

export const saidReason = (said: string): string => tryUiText("workbench.memory.change.reason-said", { said }) ?? `You said: "${said}"`;
export const basisReason = (why: string): string =>
  tryUiText("workbench.memory.change.reason-basis", { why: why.slice(0, BASIS_LENGTH) }) ?? `Basis: ${why.slice(0, BASIS_LENGTH)}`;
export const mergedReason = (text: string | undefined): string => text === undefined
  ? tryUiText("workbench.memory.upkeep.merged") ?? "Merged duplicate memories with the same meaning"
  : tryUiText("workbench.memory.upkeep.merged-text", { text }) ?? `Merged duplicate memory "${text}"`;

/**
 * Fills in the words the log leaves out, from the version each change applied: one bounded read for each memory named,
 * never a listing of its space. What is being forgotten by the time the reads are back is not shown, nor is what this
 * caller may not read.
 */
export async function readChangeContent(ports: { backend: MemoryBackendPort; forgetting: Pick<MemoryForgettingApi, "readPhase"> },
  changes: readonly MemoryChangeRecord[], signal?: AbortSignal): Promise<MemoryChangeRecord[]> {
  const kept = new Map<string, readonly Version[]>(), unreadable = new Set<string>();
  for (const { content, memory_id, merged, scope, owner } of changes) for (const id of content ? [memory_id, merged?.memory_id] : []) {
    if (!id || kept.has(id)) continue;
    // Removed since the log was read: nothing is left to read back. One damaged memory leaves the other changes as they are. Any other failure stands.
    kept.set(id, await refusedAsNothing(ports.backend.history({ scope, owner, memory_id: id, ...optSignal(signal) }).then(page => page.revisions,
      error => {
        if (isUnreadableRow(error)) unreadable.add(id);
        else if (!isErrorCode(error, "agent.memory_missing")) throw error;
        return [];
      })));
  }
  signal?.throwIfAborted();
  const forgetting = ports.forgetting.readPhase();
  return changes.map(change => {
    const { content, memory_id, merged } = change;
    if (!content || !memory_id) return change;
    const gone = (id: string) => forgetting.hidden(change, "memory", id);
    if (gone(memory_id)) return withoutContent(change);
    const at = (id: string, version: number | undefined) => gone(id) ? undefined : kept.get(id)?.find(one => one.version === version);
    const own = at(memory_id, change.applied_version);
    const evidence = own && fromEntryMeta({ memory_id, scope: change.scope, owner: change.owner, meta: own.meta, created_at_ms: 0, updated_at_ms: 0 })?.evidence || [];
    const quoted = evidence.filter(item => item.kind === (content.reason === "said" ? "said" : "work")).at(-1)?.text;
    return { ...change, ...(own ? { text: own.text } : kept.get(memory_id)?.length ? { text_expired: true as const } : unreadable.has(memory_id) ? { text_unreadable: true as const, undoable: false } : {}),
      ...(content.evidence && evidence.length ? { trigger_evidence: evidence } : {}),
      ...(merged && (gone(merged.memory_id) || unreadable.has(merged.memory_id)) ? { undoable: false } : {}),
      reason: content.reason === "merged" ? mergedReason(merged && at(merged.memory_id, merged.version)?.text)
        : content.reason && quoted !== undefined ? (content.reason === "said" ? saidReason : basisReason)(quoted) : change.reason };
  });
}
