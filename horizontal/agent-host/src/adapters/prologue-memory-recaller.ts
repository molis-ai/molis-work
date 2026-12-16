import type { MemoryRecord, MemoryRecaller } from "@prologue/sdk";
import type { AgentMemoryCaller, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";

export interface MemorySelection {
  algorithm: string;
  rank: import("@molis-ai/molis-work-contracts/services/search").RankTextCandidates;
  select(input: {
    caller: AgentMemoryCaller; query: string;
    candidates: readonly { position: number; text: string; task?: string; kind?: string; source?: string; updated_at_ms: number }[];
    model?: AgentStartRequest["model_selection"];
    signal: AbortSignal; beforeDispatch(): Promise<void>; assertCurrent(): void;
  }): Promise<{ positions: number[]; usage?: { inputTokens?: number; outputTokens?: number } }>;
}

export interface RecallRound {
  caller: AgentMemoryCaller;
  model?: AgentStartRequest["model_selection"];
  beforeDispatch(): Promise<void>;
  assertCurrent(): void;
}

/** The SDK issues the eligible versions. Only references from this exact call can be returned to it. */
export function prologueMemoryRecaller(selection: MemorySelection, roundFor: () => RecallRound | undefined): MemoryRecaller {
  return { algorithm: selection.algorithm, async recall({ reader, signal, query }) {
    const round = query.readMode === "task" ? roundFor() : undefined;
    const records: MemoryRecord[] = [];
    for (;;) {
      // R8 SDK protocol: a numeric page limit is required. The reader enforces its own admission budget.
      const page = await reader.next({ limit: Number.MAX_SAFE_INTEGER });
      for (const entry of page.entries) records.push(entry);
      if (page.done) break;
    }
    if (!records.length) return { hits: [] };
    const task = [query.text, ...(query.keywords ?? [])].filter(Boolean).join(" ");
    const texts = records.map(entry => [entry.text, entry.meta?.appliesWhen?.task].filter(Boolean).join("\n"));
    const matches = selection.rank(task, texts);
    if (!matches.length) return { hits: [] };
    const assertCurrent = () => {
      round?.assertCurrent();
      if (matches.some(position => {
        const ends = records[position]!.meta?.expiresAtMs;
        return ends !== undefined && ends <= Date.now();
      }))
        throw agentErrors.memory_read_changed("Memory expired", { key: "workbench.agent-host.error.memory-expired" });
    };
    const selected = round ? await selection.select({ caller: round.caller, query: task, model: round.model,
      candidates: matches.map(position => {
        const entry = records[position]!;
        return { position, text: entry.text, task: entry.meta?.appliesWhen?.task, kind: entry.meta?.kind,
          source: entry.meta?.source, updated_at_ms: entry.updatedAtMs };
      }),
      signal, assertCurrent, beforeDispatch: async () => { await round.beforeDispatch(); assertCurrent(); } }) : { positions: matches };
    signal.throwIfAborted();
    assertCurrent();
    return { hits: selected.positions.map((position, index) => {
      const entry = records[position]!;
      return { ref: entry.ref, version: entry.version, score: selected.positions.length - index };
    }), usage: selected.usage };
  } };
}
