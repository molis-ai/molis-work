import type { MemoryChangeRecord } from "@molis-ai/molis-work-contracts/services/memory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fromEntryMeta } from "./facts.js";
import { isErrorCode, optSignal, refusedAsNothing, type MemoryBackendEntry, type MemoryBackendPort } from "./support.js";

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
 * never a listing of its space. A version no longer kept, or a memory this caller may not read, leaves the change without words.
 */
export async function readChangeContent(backend: MemoryBackendPort, changes: readonly MemoryChangeRecord[], signal?: AbortSignal): Promise<MemoryChangeRecord[]> {
  const known = new Map<string, Promise<readonly Version[]>>();
  const at = async ({ scope, owner }: MemoryChangeRecord, memory_id: string, version: number): Promise<Version | undefined> => {
    let reading = known.get(memory_id);
    if (!reading) {
      // Removed since the log was read: nothing is left to read back. Any other failure stands.
      reading = refusedAsNothing(backend.history({ scope, owner, memory_id, ...optSignal(signal) }).then(page => page.revisions,
        error => { if (isErrorCode(error, "agent.memory_missing")) return []; throw error; }));
      known.set(memory_id, reading);
    }
    return (await reading).find(one => one.version === version);
  };
  const filled: MemoryChangeRecord[] = [];
  for (const change of changes) {
    const { content, memory_id, applied_version, merged } = change;
    const own = content && memory_id && applied_version !== undefined ? await at(change, memory_id, applied_version) : undefined;
    if (!own) { filled.push(change); continue; }
    const evidence = fromEntryMeta({ memory_id: memory_id!, scope: change.scope, owner: change.owner, meta: own.meta, created_at_ms: 0, updated_at_ms: 0 })?.evidence ?? [];
    const quoted = (kind: "said" | "work") => evidence.filter(item => item.kind === kind).at(-1)?.text;
    const said = content!.reason === "said" ? quoted("said") : undefined, basis = content!.reason === "basis" ? quoted("work") : undefined;
    filled.push({ ...change, text: own.text, ...(content!.evidence && evidence.length ? { trigger_evidence: evidence } : {}),
      reason: said !== undefined ? saidReason(said) : basis !== undefined ? basisReason(basis)
        : content!.reason === "merged" ? mergedReason(merged && (await at(change, merged.memory_id, merged.version))?.text) : change.reason });
  }
  return filled;
}
