import { pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  MEMORY_KINDS, MEMORY_SOURCES, isMemorySpaces,
  type MemoryClearResult, type MemoryExportPackage, type MemoryItem,
  type MemoryManagementItem, type MemoryManagementKind,
  type MemoryPageRequest, type MemoryPageResponse, type MemorySpaces,
} from "@molis-ai/molis-work-contracts/services/memory";
import {
  memoryActor, fromEntryMeta, isExpired, isMergedAway, MEMORY_PACKAGE_VERSION, mergedInto,
  packageFingerprint, readPackage, readPackageCategories, workOf,
} from "./facts.js";
import { learnedInSession } from "./forgetting.js";
import { belongsToMemorySession } from "./policy.js";
import { usedIn } from "./spaces.js";
import { formatMemoryDate, freezeCaller, memoryErrors, optSignal, personOnly, type MemoryCaller, type MemoryPageLimits } from "./support.js";
import type { Located, ScopeCommandsPorts } from "./scope-commands.js";

export interface ScopeManagementDeps {
  readonly ports: ScopeCommandsPorts;
  readonly limits: MemoryPageLimits;
  viewedSpaces(caller: MemoryCaller, asked: MemorySpaces | undefined): MemorySpaces | undefined;
  located(caller: MemoryCaller, also?: { anySession?: boolean; merged?: boolean; deciding?: boolean }): Promise<Located[]>;
  itemsFor(caller: MemoryCaller): (located: Located) => MemoryItem;
}

function pageFilter(input: MemoryPageRequest["filter"] = {}): NonNullable<MemoryPageRequest["filter"]> {
  const out: NonNullable<MemoryPageRequest["filter"]> = {};
  for (const key of ["scenes", "kinds", "lifecycles", "states", "sources"] as const) {
    const values = input[key];
    if (values !== undefined) {
      if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value)) {
        throw memoryErrors.invalid("Memory filter requires a nonempty string", { key: "common.error.invalid" });
      }
      Object.assign(out, { [key]: [...new Set(values)].sort() });
    }
  }
  for (const key of ["expired", "unclassified"] as const) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== "boolean") throw memoryErrors.invalid("Memory filter requires a boolean", { key: "common.error.invalid" });
      out[key] = input[key];
    }
  }
  return out;
}

/** Person-only paginated management view with cursor binding and session/forgetting filtering. */
export async function readMemoryPage(deps: ScopeManagementDeps, caller: MemoryCaller, request: MemoryPageRequest = {}): Promise<MemoryPageResponse> {
  const { ports, limits } = deps;
  personOnly(caller, "Only the person can view the memory management page");
  caller = freezeCaller(caller);
  caller.signal?.throwIfAborted();
  const { character_id, spaces, cursor: supplied } = request;
  if (spaces !== undefined && (!Array.isArray(spaces) || !spaces.length || spaces.some(space => typeof space !== "string" || !space)) || character_id !== undefined && (!character_id || character_id.length > 200)) {
    throw memoryErrors.invalid("Invalid memory page filter", { key: "common.error.invalid" });
  }
  let limit: number;
  try { limit = pageSize(request.limit, limits.defaultLimit); }
  catch { throw memoryErrors.invalid("Memory page size must be a positive integer", { key: "common.error.invalid" }); }
  if (request.query !== undefined && typeof request.query !== "string") throw memoryErrors.invalid("Memory search query must be a string", { key: "common.error.invalid" });
  const query = request.query?.trim().toLowerCase() ?? "", { unclassified, ...sdkFilter } = pageFilter(request.filter);
  const effectiveSpaces = deps.viewedSpaces(caller, spaces);
  const view = JSON.stringify({
    project: caller.project_id, session: caller.session_id ?? null, memory_session: caller.memory_session ?? null,
    spaces: effectiveSpaces ? [...effectiveSpaces].sort() : null, character_id: character_id ?? null, filter: { ...sdkFilter, unclassified }, query,
  });
  const continuation = pageCursor(["text", "text"], caller.actor_id, ["memory.management"]);
  let position: ReturnType<typeof continuation.decode>;
  try { position = continuation.decode(supplied); }
  catch { throw memoryErrors.invalid("Invalid memory page cursor", { key: "common.error.invalid" }); }
  if (position && position[0] !== view) throw memoryErrors.conflict("Memory page scope or filters changed", { key: "workbench.memory.error.page-changed" });
  const backend = ports.backend.withCaller(caller), items: MemoryManagementItem[] = [], now = ports.now();
  const narrowed = !!query || unclassified !== undefined || effectiveSpaces !== undefined || character_id !== undefined;
  let token = position?.[1], omitted = false, merged = 0, scanned = 0;
  // What the store cannot filter by is left out here, so a sparse stretch is read on instead of answered with an all but empty page.
  for (;;) {
    const result = await backend.page({ filter: sdkFilter, limit: limit - items.length, scan_limit: limits.scanLimit, ...(token === undefined ? {} : { cursor: token }), ...optSignal(caller.signal) });
    caller.signal?.throwIfAborted();
    const itemOf = deps.itemsFor(caller);
    for (const entry of result.items) {
      if (isMergedAway(entry)) { merged += 1; continue; }
      if (!belongsToMemorySession(caller, entry.meta)
        && !learnedInSession(caller, entry.meta, ports.ledger.sources(caller.actor_id, entry.memory_id), ports.sourceSession)) { omitted = true; continue; }
      if (ports.forgetting.hidden("memory", entry.memory_id)) { omitted = true; continue; }
      const meta = fromEntryMeta(entry), kind = entry.meta.kind;
      if (!meta || !kind || ![...MEMORY_KINDS, "habit", "project-decision"].includes(kind) || !MEMORY_SOURCES.includes(meta.source)) { omitted = true; continue; }
      if (!usedIn(meta.spaces, effectiveSpaces) || character_id !== undefined && meta.character_id !== character_id) continue;
      if (unclassified !== undefined && unclassified !== (entry.meta.classification === undefined)) continue;
      if (query && !entry.text.toLowerCase().includes(query)) continue;
      items.push({
        ...itemOf({ entry, meta }),
        kind: kind as MemoryManagementKind,
        state: meta.state,
        state_reason: meta.state_reason,
        classification: entry.meta.classification ?? null,
        expired: isExpired(meta, now),
      });
    }
    scanned += result.scanned; token = result.cursor;
    if (!result.exhausted && result.cursor && items.length < limit && result.items.length) continue;
    const whole = supplied === undefined && result.exhausted;
    const total = whole ? { kind: "exact" as const, value: items.length }
      : supplied === undefined && !narrowed && !omitted && result.total.kind === "exact" ? { kind: "exact" as const, value: result.total.value - merged } : { kind: "unknown" as const };
    return {
      items, exhausted: result.exhausted, stopped: result.stopped, total, scanned, cost: result.cost,
      ...(result.exhausted || result.cursor === undefined ? {} : { cursor: continuation.encode(view, result.cursor) }),
    };
  }
}

/** Person-only space clearing within the current project's allowed spaces. */
export async function clearMemorySpaces(deps: ScopeManagementDeps, caller: MemoryCaller, spaces: MemorySpaces): Promise<MemoryClearResult> {
  const { ports } = deps;
  caller = ports.operations.caller(caller);
  personOnly(caller, "Only the person can clear memories");
  if (!Array.isArray(spaces) || !spaces.length || spaces.some(space => typeof space !== "string" || !space)) {
    throw memoryErrors.invalid("Clearing memories needs its spaces", { key: "workbench.memory.error.scope-invalid" });
  }
  const allowed = deps.viewedSpaces(caller, undefined);
  if (allowed && spaces.some(space => !allowed.includes(space))) {
    throw memoryErrors.scope("Requested memory space is outside the current project", { key: "workbench.memory.error.operation-scope" });
  }
  // First of all: whatever is being learned from what was said there until now ends, and what it kept before that is among what goes. Gone on with later,
  // it is still from when the person asked for it.
  if (!caller.operation_id || !ports.ledger.task("scope-clear", caller.actor_id, caller.operation_id)) ports.conversations.noteSpacesCleared(caller.actor_id, spaces);
  const { forgotten } = await ports.clear(caller, "scope-clear", spaces);
  // The person never saw the merged duplicates, so the count they read leaves them out.
  const twins = mergedInto(ports.ledger, caller.actor_id, forgotten), removed = forgotten.filter(id => !twins.has(id));
  await ports.beforeEffect?.(); caller.signal?.throwIfAborted(); ports.assertCurrent?.();
  ports.recordClear(caller, spaces, removed.length);
  return { removed: removed.length, complete: true, items: removed.map(memory_id => ({ memory_id, outcome: "completed" as const })) };
}

/** Person-only redacted portable memory package export. */
export async function exportMemoryPackage(deps: ScopeManagementDeps, caller: MemoryCaller, spaces?: MemorySpaces): Promise<MemoryExportPackage> {
  const { ports } = deps;
  personOnly(caller, "Only the person can export memories");
  const redactions = new Map<string, number>();
  const clean = async (text: string) => {
    const redacted = (await (ports.backend.withCaller(caller).screen?.(text) ?? Promise.reject(new Error("no screen")))
      .catch(() => { throw memoryErrors.unavailable("Memory export screening failed", { key: "workbench.memory.error.export-screening" }); })).redacted;
    for (const [kind, token] of [["credential", "[redacted]"], ["absolute-path", "[path]"]] as const) {
      const hits = redacted.split(token).length - 1 - (text.split(token).length - 1);
      if (hits > 0) redactions.set(kind, (redactions.get(kind) ?? 0) + hits);
    }
    return redacted;
  };
  const entries: MemoryExportPackage["entries"] = [];
  const selected = (await deps.located(caller)).filter(one => usedIn(one.meta.spaces, deps.viewedSpaces(caller, spaces)));
  const filed = ports.cards.of(caller), stands = ports.patternBasis.stands(caller.actor_id);
  for (const one of selected) {
    const { applies: when, character_id: character } = one.meta, task = when.task === undefined ? {} : { task: await clean(when.task) };
    const constraints = {
      ...(character ? { character: { id: character, title: ports.ledger.characterTitle(character) } } : {}),
      ...(one.entry.meta.classification ? { classification: structuredClone(one.entry.meta.classification) } : {}),
      ...(one.entry.meta.session_ref ? { session_ref: { ...one.entry.meta.session_ref } } : {}),
      ...(one.entry.meta.namespace ? { namespace: one.entry.meta.namespace } : {}),
    };
    const encoded = JSON.stringify(constraints);
    if (await clean(encoded) !== encoded) throw memoryErrors.unavailable("Memory classification or session constraints cannot be exported", { key: "workbench.memory.error.export-restricted" });
    const state = one.entry.disabled
      ? { state: { disabled: { reason: one.meta.state_reason ?? "person", at: one.entry.disabled.at_ms > 0 ? new Date(one.entry.disabled.at_ms).toISOString() : null } } }
      // Out of use with what it rests on, it does not come into use by being imported.
      : stands(one.entry) ? {} : { state: { disabled: { reason: "basis-gone" as const, at: null } } };
    entries.push({
      text: await clean(one.entry.text), kind: one.meta.kind, source: one.meta.source, basis: one.meta.basis,
      applies: { ...when, ...task }, origin: await clean(one.entry.origin), expires_at: one.meta.expires_at,
      ...constraints, ...(filed(one.entry.memory_id).length ? { cards: filed(one.entry.memory_id) } : {}), ...state,
    });
  }
  if (selected.some(one => ports.forgetting.hidden("memory", one.entry.memory_id))) {
    throw memoryErrors.conflict("Memory forgotten during export", { key: "workbench.memory.error.export-changed" });
  }
  const categories = ports.cards.pack(caller, new Set(entries.flatMap(one => one.cards ?? [])));
  for (const one of categories.flatMap(category => [category, ...category.cards])) {
    for (const key of ["name", "keeps", "open_when"] as const) one[key] = await clean(one[key]);
  }
  return {
    format: "molis.memory", version: MEMORY_PACKAGE_VERSION, exported_at: ports.now().toISOString(), entries,
    ...(categories.length ? { categories } : {}), redactions: [...redactions].map(([kind, count]) => ({ kind, count })),
  };
}

/** Person-only idempotent portable memory package import with disabled-state and card restoration. */
export async function importMemoryPackage(
  deps: ScopeManagementDeps,
  caller: MemoryCaller,
  spaces: MemorySpaces,
  pack: unknown,
): Promise<{ written: number; skipped: number; refused: number }> {
  const { ports } = deps;
  caller = freezeCaller(ports.operations.caller(caller));
  personOnly(caller, "Only the person can import memories");
  if (!isMemorySpaces(spaces)) throw memoryErrors.invalid("Importing memories needs its spaces", { key: "workbench.memory.error.scope-invalid" });
  const allowed = deps.viewedSpaces(caller, undefined);
  if (allowed && spaces.some(space => !allowed.includes(space))) {
    throw memoryErrors.scope("Requested memory space is outside the current project", { key: "workbench.memory.error.operation-scope" });
  }
  // Every entry goes where the first did, whatever the caller does with its list meanwhile.
  spaces = [...spaces];
  ports.preferences.assertEnabled(caller.actor_id, spaces);
  const entries = readPackage(pack), digest = packageFingerprint(entries);
  ports.operations.importPackage(caller, digest);
  /** Saved by an earlier import of this same package, for this same entry of it. */
  const savedBefore = (memoryId: string, index: number) => ports.ledger.changesOf(memoryId).some(change => {
    const [earlier, at] = change.kind === "imported" ? change.operation_id?.split(":import:") ?? [] : [];
    return earlier !== undefined && earlier !== caller.operation_id && at === String(index) && ports.operations.find({ ...caller, operation_id: earlier }, "import-package")?.input_digest === digest;
  });
  const written: string[] = [], cards = await ports.cards.unpack(caller, readPackageCategories(pack));
  let skipped = 0, refused = 0;
  for (const [index, entry] of entries.entries()) {
    const child = { ...caller, operation_id: `${caller.operation_id}:import:${index}` };
    const stamp = ports.operations.begin(child, "import", { kind: "import" });
    const date = formatMemoryDate(ports.locale, ports.timeZone, stamp.at);
    const origin = tryUiText("workbench.memory.origin.imported-from", { date, origin: entry.origin }) ?? `${date} · Imported · Source: ${entry.origin}`;
    const result = await (async () => {
      const res = await ports.importEntry(child, spaces, entry, origin);
      if (res.memory && entry.state?.disabled) {
        const target = (await deps.located(child)).find(one => one.entry.memory_id === res.memory!.memory_id);
        // One that import stopped before switching off, untouched since, is switched off now.
        if (target && (res.outcome === "written" || res.outcome === "duplicate" && target.entry.version === 1 && target.meta.state === "active" && savedBefore(target.entry.memory_id, index))) {
          const updated = await ports.backend.withCaller(child).disable({
            memory_id: target.entry.memory_id,
            ...ports.operations.formal(child, target, "disabled"),
            reason: entry.state.disabled.reason,
          });
          ports.ledger.transaction(() => {
            const mark = ports.operations.find(child, `disabled:${target.entry.memory_id}`);
            if (mark) ports.operations.committed(child, mark, { memory_id: updated.memory_id, version: updated.version });
            ports.ledger.addRevision(updated.memory_id, { version: updated.version, change: "edited", by: memoryActor(caller), at: stamp.at });
            ports.ledger.saveChange({
              change_id: `change-${child.operation_id}:disabled:${updated.memory_id}`,
              operation_id: child.operation_id,
              applied_version: updated.version,
              actor_id: caller.actor_id,
              kind: "disabled",
              memory_id: updated.memory_id,
              spaces: target.meta.spaces,
              memory_kind: target.meta.kind,
              character_id: target.meta.character_id,
              text: updated.text,
              by: memoryActor(caller),
              rule: null,
              reason: null,
              work: workOf(caller),
              at: stamp.at,
              undoable: false,
              state: "active",
              undo: null,
            });
          });
        }
      }
      return res;
    })().catch(() => {
      throw memoryErrors.conflict("Memory import only partially completed", { key: "workbench.memory.error.import-incomplete" }, {
        operation_id: caller.operation_id, completed_memory_ids: [...written], skipped, refused, failed_index: index,
        failed_operation_id: child.operation_id, failed_outcome: "unknown", not_started: entries.length - index - 1,
      });
    });
    if (result.memory && (result.outcome === "written" || !result.memory.cards.length)) {
      for (const id of entry.cards ?? []) if (cards.has(id)) ports.cards.file(caller.actor_id, id, [result.memory.memory_id]);
    }
    if (result.outcome === "written" && result.memory) written.push(result.memory.memory_id);
    else if (result.outcome === "duplicate") skipped += 1;
    else refused += 1;
  }
  return { written: written.length, skipped, refused };
}
