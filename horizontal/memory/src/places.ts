import { createHash } from "node:crypto";
import type { MemoryApplies, MemoryChangeRecord, MemoryLedgerPort, MemoryMetaRecord, MemoryRecallRequest, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors } from "./errors.js";
import type { MemoryCaller } from "./service.js";

/**
 * Where a memory lives and who may see it: the Prologue owner of a scope, visibility, expiry and applicability. Plain
 * rules over a caller and a memory's facts; nothing here reads or writes a store.
 */

/** The Prologue owner of a scope for this caller, and the project whose switches govern it. */
export function placeOf(caller: MemoryCaller, scope: MemoryScope): { scope: MemoryScope; owner: string; project: string | null } {
  if (scope === "personal") return { scope, owner: caller.actor_id, project: null };
  if (scope === "character") {
    if (!caller.character) throw memoryErrors.scope("Character memory requires a character in this run", { key: "workbench.memory.error.no-character" });
    if (!caller.project_id) throw memoryErrors.scope("Character memory requires a project", { key: "workbench.memory.error.character-needs-project" });
    return { scope, owner: characterOwner(caller.project_id, caller.character.id), project: caller.project_id };
  }
  if (scope !== "project") throw memoryErrors.invalid("Unsupported memory scope", { key: "workbench.memory.error.scope-invalid" });
  if (!caller.project_id) throw memoryErrors.scope("Project memory requires a project", { key: "workbench.memory.error.no-project" });
  return { scope, owner: caller.project_id, project: caller.project_id };
}

export function personOnly(caller: MemoryCaller, message: string): void {
  if (!caller.person) throw memoryErrors.forbidden(message, { key: "workbench.memory.error.person-only" });
}

/** A plugin's own memories are read only by that plugin; everyone else's are shared. */
export function visibleTo(caller: MemoryCaller, meta: MemoryMetaRecord): boolean {
  return !meta.plugin_id || caller.person === true || (caller.consumer === "plugin" && caller.plugin_id === meta.plugin_id);
}

export function isExpired(meta: Pick<MemoryMetaRecord, "expires_at">, now: Date): boolean {
  return !!meta.expires_at && Date.parse(meta.expires_at) <= now.getTime();
}

/**
 * A Character's memories are kept per project (Prologue scope `character`, owner = this project and this Character):
 * what it learned in one project's work never reaches the same Character's work in another project (spec §5 isolation).
 * The owner is a short stable key, as Prologue storage ids are bounded; the ledger keeps which Character it stands for.
 */
export function characterOwner(projectId: string, characterId: string): string {
  return `pc-${createHash("sha256").update(`${projectId}\n${characterId}`).digest("hex").slice(0, 40)}`;
}

/** Whether a memory applies in a situation: every limit it has must be met (spec §4.1 适用). */
export function applies(limit: MemoryApplies, situation: MemoryRecallRequest["situation"], now: Date): boolean {
  if (limit.from && Date.parse(limit.from) > now.getTime()) return false;
  if (limit.until && Date.parse(limit.until) < now.getTime()) return false;
  if (limit.plugin_ids?.length && !(situation?.plugin_id && limit.plugin_ids.includes(situation.plugin_id))) return false;
  if (limit.object_kinds?.length && !(situation?.object_kind && limit.object_kinds.includes(situation.object_kind))) return false;
  if (limit.objects?.length && !situation?.objects?.some(candidate => limit.objects!.some(target =>
    target.plugin_id === candidate.plugin_id && target.kind === candidate.kind && target.id === candidate.id))) return false;
  return true;
}

/**
 * Once new content is saved or adopted, undoing an earlier write could remove or overwrite it.
 * Compare the committed versions so replaying a write preserves its own Undo and any later one.
 */
export function disableEarlierContentUndo(ledger: MemoryLedgerPort, memoryId: string, appliedVersion: number): void {
  for (const record of ledger.changesOf(memoryId)) {
    if (record.applied_version !== undefined && record.applied_version >= appliedVersion) continue;
    if (record.state === "active" && record.undoable && (record.undo?.action === "remove" || record.undo?.action === "restore"))
      ledger.saveChange({ ...record, undoable: false, undo: null } satisfies MemoryChangeRecord);
  }
}
