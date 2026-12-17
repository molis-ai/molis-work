import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAttentionClient, PluginContextLedgerClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ContextAccess, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import type { GoalDecisionAttentionPort } from "./goal-decision-attention.js";
import type { GoalsEventInput, GoalsIdempotencyInput, GoalsJournal } from "./module/repository.js";
import type { GovernanceJournal } from "./governance/repository.js";
import { GOALS_PLUGIN_ID, goalsManifest } from "./manifest.js";
import type { PluginSqlite } from "./plugin-sqlite.js";

const portErrors = defineErrorCodes("goals.ports", { project_mismatch: "forbidden" });

/**
 * What the modules' ports are, in a plugin (PG-094 S11 / 113-4): the platform's services, which already belong to one partition and one caller,
 * behind the shapes the modules were written against. Each takes `PluginSqlite` for the window of the call it is in, so a write the
 * service makes joins the transaction the plugin's own rows are in. None of them chooses a project, an actor or an owner: a project
 * a caller names that is not this library's is refused, and the platform's service decides the rest.
 */
function same(projectId: string, wanted: string): void {
  if (projectId !== wanted) throw portErrors.project_mismatch("Goal database access crossed project boundaries", { key: "common.error.forbidden" });
}

/** The partition's journal as `GoalsJournal` and `GovernanceJournal` take it: this plugin's own events and idempotency records, in the window's transaction. */
export function journalOver(sqlite: PluginSqlite, projectId: string): GoalsJournal & GovernanceJournal {
  return {
    eventCursor(wanted) { same(wanted, projectId); return sqlite.journalReader().eventCursor(); },
    appendEvent(input: GoalsEventInput) {
      same(input.projectId, projectId);
      const { eventId, actorId, type, objectType, objectId, reason, payload, at } = input;
      return sqlite.journalWriter("append a journal entry").appendEvent({ eventId, actorId, type, objectType, objectId, reason, payload, at });
    },
    getIdempotency(wanted, actorId, operation, key) { same(wanted, projectId); return sqlite.journalReader().getIdempotency(actorId, operation, key); },
    putIdempotency(input: GoalsIdempotencyInput) {
      same(input.projectId, projectId);
      const { actorId, operation, key, requestHash, outcome, at } = input;
      sqlite.journalWriter("record an idempotent result").putIdempotency({ actorId, operation, key, requestHash, outcome, at });
    },
  };
}

/**
 * Goal-decision Attention over Goals' own partition library (`molis_attention_entries`, batch 113 item 20 / 113-4):
 * reads come from `services.attention` (merging Goals' entries with the person's handling in `attention_dispositions`),
 * and writes go directly to `molis_attention_entries` inside Goals' own WAL transaction via `attentionEntries(tx, manifest.attention)`.
 */
export function attentionOver(sqlite: PluginSqlite, attention: PluginAttentionClient, projectId: string): GoalDecisionAttentionPort {
  const own = (owner: string): string => {
    if (owner !== GOALS_PLUGIN_ID) throw new ActionError("actions.forbidden", "Goals cannot modify another owner’s reminder", { text_key: "common.error.forbidden" });
    return owner;
  };
  const toRecord = (entry: Omit<AttentionEntryRecord, "project_id" | "owner_plugin_uuid">): AttentionEntryRecord => ({
    ...entry, project_id: projectId, owner_plugin_uuid: GOALS_PLUGIN_ID,
  });
  return {
    query: {
      list(wanted) {
        same(wanted, projectId);
        const entries: AttentionEntryRecord[] = [];
        let cursor: string | undefined;
        do {
          const page = attention.list(cursor === undefined ? undefined : { cursor });
          entries.push(...page.items.filter(entry => entry.owner_plugin_uuid === GOALS_PLUGIN_ID));
          cursor = page.next_cursor ?? undefined;
        } while (cursor !== undefined);
        return entries;
      },
      findForSubject(wanted, subject_type, subject_id, owner) {
        same(wanted, projectId);
        return attention.findForSubject({ owner_plugin_uuid: own(owner), subject_type, subject_id });
      },
    },
    commands: {
      create(input) {
        same(input.project_id, projectId);
        own(input.owner_plugin_uuid);
        const { subject_type, subject_id, reason, detail, entry_id } = input;
        const result = attentionEntries(sqlite.joined("create a reminder"), goalsManifest.attention)
          .create({ subject_type, subject_id, reason, ...(detail ? { detail } : {}), ...(entry_id ? { entry_id } : {}) });
        return { entry: toRecord(result.entry), created: result.created };
      },
      setStatus(wanted, entryId, status) {
        same(wanted, projectId);
        return toRecord(attentionEntries(sqlite.joined("update a reminder"), goalsManifest.attention).setStatus(entryId, status));
      },
    },
  };
}

/** The Context Ledger over `services.contextLedger`: keys are stored under Goals' id, the scope is this project, the actor is the call's. */
export function ledgerOver(sqlite: PluginSqlite, ledger: PluginContextLedgerClient, projectId: string): ContextLedgerApi {
  const scoped = (access: ContextAccess) => {
    if (access.scope.kind !== "personal" || access.scope.id !== projectId) throw portErrors.project_mismatch("Goal database access crossed project boundaries", { key: "common.error.forbidden" });
  };
  return {
    query: {
      get: (access, key) => { scoped(access); return ledger.get(key); },
      list: (access, query) => { scoped(access); return ledger.list(query); },
      history: (access, key) => { scoped(access); return ledger.history(key); },
    },
    commands: {
      put: (access, input) => { scoped(access); return ledger.join(sqlite.joined("add a reference"), writer => writer.put(input)); },
      remove: (access, key, cause, recordedAt) => { scoped(access); return ledger.join(sqlite.joined("remove a reference"), writer => writer.remove(key, cause, recordedAt)); },
    },
  };
}
