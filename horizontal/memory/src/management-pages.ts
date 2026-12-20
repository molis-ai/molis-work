import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { MEMORY_KINDS, MEMORY_SOURCES, type MemoryChange, type MemoryHistoryResponse, type MemoryScope, type MemoryLedgerPort, type MemoryManagementItem, type MemoryManagementKind, type MemoryPageRequest, type MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryBackendPort } from "./backend.js";
import type { MemoryCaller, MemoryService } from "./service.js";
import { MemoryScopeCommands } from "./scope-commands.js";
import { changeView, revisionView } from "./shapes.js";
import { fromEntryMeta } from "./facts.js";
import { isExpired, personOnly, visibleTo } from "./places.js";
import { memoryErrors } from "./errors.js";
import { belongsToMemorySession } from "./classification.js";
import { learnedInSession, memorySources, type MemorySourceSession } from "./session-links.js";

/** Workload limits do not promise a bounded filesystem directory enumeration. */
export interface MemoryPageLimits { defaultLimit: number; scanLimit: number }
const DEFAULT_PAGE_LIMITS: MemoryPageLimits = { defaultLimit: 40, scanLimit: 200 };
interface PagePorts { backend: MemoryBackendPort; ledger: MemoryLedgerPort; scopes: MemoryScopeCommands; isForgotten: MemoryService["isForgotten"]; now(): Date; limits?: Partial<MemoryPageLimits>;
  sourceSession?: MemorySourceSession }

/** One bounded page over current authorized owners; it never reads the full formal list. */
export class MemoryManagementPages {
  private readonly limits: MemoryPageLimits;
  constructor(private readonly ports: PagePorts) {
    this.limits = { ...DEFAULT_PAGE_LIMITS, ...ports.limits };
    if (Object.values(this.limits).some(value => !Number.isSafeInteger(value) || value < 1))
      throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" });
  }
  /** Changes in a bound page are selected by current canonical identities, not historical ledger text. */
  async changes(caller: MemoryCaller, filter: { scope?: MemoryScope | "all"; work_id?: string; limit?: number } = {}): Promise<MemoryChange[]> {
    const scopes = this.ports.scopes.scopesFor(caller, filter.scope && filter.scope !== "all" ? [filter.scope] : undefined, true);
    if (!scopes.length) return [];
    const identities = caller.memory_session ? new Set<string>() : undefined;
    if (identities) {
      const unchanged = await this.ports.backend.withCaller(caller).observeWrites();
      for (const where of scopes) for (const located of await this.ports.scopes.located(caller, where.scope, where.owner))
        identities.add(JSON.stringify([where.scope, where.owner, located.entry.memory_id]));
      unchanged();
    }
    caller.signal?.throwIfAborted();
    return this.ports.ledger.changes(caller.actor_id, Math.max(1, Math.min(200, filter.limit ?? 50)), {
      ...(filter.work_id !== undefined ? { work_id: filter.work_id } : {}),
      scopes,
      include: ({ scope, owner, memory_id }) => !identities || (!!memory_id && identities.has(JSON.stringify([scope, owner, memory_id]))),
    }).map(changeView);
  }

  async history(caller: MemoryCaller, memoryId: string): Promise<MemoryHistoryResponse> {
    const located = await this.ports.scopes.find(caller, memoryId);
    const byVersion = new Map(this.ports.ledger.revisions(located.entry.memory_id).map(rev => [rev.version, rev]));
    if (located.entry.version <= 1) {
      return { memory_id: located.entry.memory_id, pruned_through_version: 0,
        revisions: [revisionView(located.entry, byVersion.get(located.entry.version))] };
    }
    const holder = caller.person && caller.project_id === null && located.project ? { ...caller, project_id: located.project } : caller;
    const sdkHistory = await this.ports.backend.withCaller(holder).history({
      scope: located.scope, owner: located.owner, memory_id: located.entry.memory_id, ...(caller.signal ? { signal: caller.signal } : {}),
    });
    if (sdkHistory.pruned_through_version && sdkHistory.pruned_through_version > 0) {
      this.ports.ledger.pruneRevisions?.(located.entry.memory_id, sdkHistory.pruned_through_version);
      for (const version of [...byVersion.keys()]) if (version <= sdkHistory.pruned_through_version) byVersion.delete(version);
    }
    const sorted = [...sdkHistory.revisions].sort((a, b) => a.version - b.version);
    const tracked = sorted.filter(rev => byVersion.has(rev.version));
    const visible = tracked.length > 0 ? tracked : sorted.slice(-1);
    return { memory_id: located.entry.memory_id,
      ...(sdkHistory.pruned_through_version === undefined ? {} : { pruned_through_version: sdkHistory.pruned_through_version }),
      revisions: visible.map(rev => revisionView(rev, byVersion.get(rev.version))) };
  }

  async page(caller: MemoryCaller, request: MemoryPageRequest = {}): Promise<MemoryPageResponse> {
    personOnly(caller, "Only the person can view the memory management page");
    const { signal, ...identity } = caller;
    caller = Object.freeze({ ...structuredClone(identity), ...(signal ? { signal } : {}) });
    caller.signal?.throwIfAborted();
    const characterId = request.character_id, suppliedCursor = request.cursor;
    const scope = request.scope ?? (caller.project_id ? "project" : "personal");
    if (!["personal", "project", "character"].includes(scope)) throw memoryErrors.invalid("Invalid memory page scope", { key: "common.error.invalid" });
    if (characterId !== undefined && (scope !== "character" || !characterId || characterId.length > 200))
      throw memoryErrors.invalid("Character filter requires character scope", { key: "common.error.invalid" });
    let limit: number;
    try { limit = pageSize(request.limit, this.limits.defaultLimit); }
    catch { throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" }); }
    if (request.query !== undefined && typeof request.query !== "string") throw memoryErrors.invalid("Memory search query must be a string", { key: "common.error.invalid" });
    const query = request.query?.trim().toLowerCase() ?? "";
    const filter = pageFilter(request.filter);
    const targets = () => {
      const all = this.ports.scopes.scopesFor(caller, scope === "project" ? ["project", "character"] : [scope]);
      return all.filter(where => characterId === undefined || this.ports.ledger.owners(caller.project_id ?? "")
        .some(owner => owner.scope === "character" && owner.owner === where.owner && owner.subject === characterId))
        .sort((left, right) => Number(right.scope === "project") - Number(left.scope === "project") || compareCodeUnits(left.owner, right.owner));
    };
    const scopes = targets();
    if (characterId !== undefined && scopes.length === 0) throw memoryErrors.scope("Character does not belong to this project", { key: "workbench.memory.error.character-project" });
    const view = JSON.stringify({ project: caller.project_id, consumer: caller.consumer, plugin: caller.plugin_id ?? null,
      session: caller.session_id ?? null, scene: caller.current_scene ?? null, purpose: caller.purpose ?? "management", character: caller.character?.id ?? null,
      memory_session: caller.memory_session ?? null,
      scope, character_id: characterId ?? null, filter, query, scopes });
    const continuation = pageCursor(["text", "integer", "nullableText"], caller.actor_id, ["memory.management"]);
    let position: ReturnType<typeof continuation.decode>;
    try { position = continuation.decode(suppliedCursor); }
    catch { throw memoryErrors.invalid("Invalid memory page cursor", { key: "common.error.invalid" }); }
    // A changed authorized owner set or filter makes the management view stale.
    if (position && position[0] !== view) throw memoryErrors.conflict("Memory page scope or filters changed", { key: "workbench.memory.error.page-changed" });
    const index = position?.[1] ?? 0, token = position?.[2];
    const where = scopes[index];
    if (!where) return { items: [], exhausted: true, stopped: "end", total: { kind: "exact", value: 0 }, scanned: 0,
      cost: { directory_entries: 0, directory_enumerations: 0, directory_traversal: "bounded", metadata_reads: 0, body_reads: 0 } };
    const { unclassified, ...sdkFilter } = filter;
    // One SDK call owns the whole request's output/scan budget, including when physical costs are hidden.
    const result = await this.ports.backend.withCaller(caller).page({ scope: where.scope, owner: where.owner, filter: sdkFilter,
      limit, scan_limit: this.limits.scanLimit, ...(token == null ? {} : { cursor: token }),
      ...(caller.signal ? { signal: caller.signal } : {}) });
    caller.signal?.throwIfAborted();
    if (JSON.stringify(scopes) !== JSON.stringify(targets())) throw memoryErrors.conflict("Memory management scope changed during paging", { key: "workbench.memory.error.page-changed" });
    const items: MemoryManagementItem[] = [];
    let omitted = false;
    const now = this.ports.now();
    for (const entry of result.items) {
      // A session's page shows its own memories and the long-term ones learned from what was said in it.
      if (!belongsToMemorySession(caller, entry.meta)
        && !learnedInSession(caller, entry.meta, memorySources(this.ports.ledger, caller.actor_id, entry.memory_id), this.ports.sourceSession)) { omitted = true; continue; }
      // SDK management authority is also needed to finish physical cleanup; public pages must apply the accepted facts after the final wait.
      if (this.ports.isForgotten(where.scope, where.owner, "memory", entry.memory_id)) { omitted = true; continue; }
      const meta = fromEntryMeta({ ...entry, scope: where.scope, owner: where.owner });
      const kind = entry.meta.kind;
      if (!meta || !visibleTo(caller, meta) || !kind || ![...MEMORY_KINDS, "habit", "project-decision"].includes(kind)
        || !MEMORY_SOURCES.includes(meta.source)) { omitted = true; continue; }
      if (unclassified !== undefined && unclassified !== (entry.meta.classification === undefined)) continue;
      if (query && !entry.text.toLowerCase().includes(query)) continue;
      const projected = this.ports.scopes.item({ ...where, entry, meta });
      items.push({ ...projected, owner: where.owner, kind: kind as MemoryManagementKind, state: meta.state, state_reason: meta.state_reason,
        classification: entry.meta.classification ?? null, expired: isExpired(meta, now) });
    }
    const next = result.exhausted ? index + 1 : index;
    const exhausted = result.exhausted && next === scopes.length;
    // A session's page leaves out the rest of the scope by design: when the one scope was read whole, what is shown is the exact total.
    const total = scopes.length === 1 && suppliedCursor === undefined && caller.memory_session && result.exhausted ? { kind: "exact" as const, value: items.length }
      : scopes.length === 1 && suppliedCursor === undefined && !query && unclassified === undefined && !omitted ? result.total : { kind: "unknown" as const };
    return { items, exhausted, stopped: result.exhausted && !exhausted ? "unknown" : result.stopped, total,
      scanned: result.scanned, cost: result.cost, ...(exhausted ? {} : { cursor: continuation.encode(view, next, result.exhausted ? null : result.cursor ?? null) }) };
  }

}

function pageFilter(input: MemoryPageRequest["filter"] = {}): NonNullable<MemoryPageRequest["filter"]> {
  const out: NonNullable<MemoryPageRequest["filter"]> = {};
  for (const key of ["scenes", "kinds", "lifecycles", "states", "sources"] as const) {
    const values = input[key];
    if (values !== undefined) {
      if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value))
        throw memoryErrors.invalid("Memory filter requires a nonempty string", { key: "common.error.invalid" });
      Object.assign(out, { [key]: [...new Set(values)].sort() });
    }
  }
  for (const key of ["expired", "unclassified"] as const) if (input[key] !== undefined) {
    if (typeof input[key] !== "boolean") throw memoryErrors.invalid("Memory filter requires a boolean", { key: "common.error.invalid" });
    out[key] = input[key];
  }
  return out;
}
