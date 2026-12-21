import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { syncSection, syncSectionsDeclaration, syncSectionsTracking, definePublishedKind, attentionEntries, arraySchema, createInFlightCoalescer, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import type { SyncSectionsDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { goalReplicationDefinition } from "./module/replication.js";
import { governanceReplicationDefinition } from "./governance/replication.js";
import type { ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { defineErrorCodes, ActionError, type ActionExecutionContext, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { type ObjectRef, RELATION_EDGES_REPLICA_ID, type ContextAccess, type ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { type AcceptanceView, acceptanceActions } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { GoalRecord, GoalRelationRecord, GoalHungRequirement } from "./contract/goals.js";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { PluginAttentionClient, PluginContextLedgerClient, PluginActionClient, PluginDatabase, PluginExecutionControl, PluginModelClient, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { GoalDecisionAttentionPort } from "./goals-application.js";
import type { GoalsEventInput, GoalsIdempotencyInput, GoalsJournal } from "./module/repository.js";
import type { GovernanceJournal } from "./governance/repository.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import type { PluginSqlite } from "./plugin-sqlite.js";
import { GOALS_ACCEPTANCE_READERS } from "./actions.js";
import { goalAcceptanceSubject } from "./goal-event-application.js";
import { goalDocumentAction } from "./document-model.js";
import { goalsStageAction } from "./stage-action.js";
import { randomUUID } from "node:crypto";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalActor } from "./actions.js";
import { goalEntryActions, type GoalSplitInput, type GoalSplitInvalidReply } from "./contract/goal-actions.js";
import type { GoalTreeProposalItemInput } from "./contract/governance-collaboration.js";
import { owningGoal } from "./stage-action.js";
import type { GoalTreeApplicationApi } from "./goal-tree-submission.js";
import { requestHash } from "./module/command-support.js";

/** Everything Goals tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const goalsPrompts: readonly PromptDeclaration[] = [
  // Steps proposed for the selected passage, for the person to confirm.
  { prompt_id: "goals.fragment.split", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "goals.actions.fragment-split.title" }, purpose: { key: "goals.agent-prompt.goals-fragment-split.purpose" },
    used_by: [{ key: "goals.actions.fragment-split.title" }] },
];

export const goalSections: SyncSectionsDefinition = {kind:"project_goals",business:[syncSection(goalReplicationDefinition()),syncSection(governanceReplicationDefinition())],platform:["relation-edges"],journal:true,journalIgnoredTypes:["board.created"],validate:validateGoalSections};
export const goalSectionsDeclaration = syncSectionsDeclaration(goalSections);
// The board is journaled only once the partition has a Goal: an empty board is made by opening the page, not by the person.
export const goalSectionsTracking = syncSectionsTracking(goalSectionsDeclaration).map(table => table.table === 'boards' ? {...table, existsAny:[{table:'goals',match:[]}]} : table);
/**
 * Where a person's approved Goals decision leaves its result (44B): the platform reads and digests these rows itself. A Goal decision's
 * result is its applied-decision row; a tree proposal's is the effects of its items.
 */
export const goalApprovalOutcomes = [
  { subject_kind: "goal", section: "goals", table: "goal_event_applied_decisions", decision_column: "governance_decision_id", subject_column: "goal_id",
    subjects: { section: "goals", table: "goals", column: "goal_id" } },
  { subject_kind: "goal-tree-proposal", section: "governance", table: "goal_tree_item_effects", decision_column: "approval_id", subject_column: "proposal_id",
    subjects: { section: "governance", table: "goal_tree_proposals", column: "proposal_id" } },
] as const;

const errors = defineErrorCodes("goals", { replica_links_invalid: "invalid" });
const replicaError = (message: string) => errors.replica_links_invalid(message, { key: "common.error.invalid" });
export function validateGoalSections(facts: Readonly<Record<string, ProjectReplicaRows>>): void {
  const goals = facts.goals!, governance = facts.governance!, context = facts[RELATION_EDGES_REPLICA_ID]!;
  const ids = new Set(goals.goals!.map(r => r.goal_id));
  for (const row of governance.goal_tree_proposals!) if (row.root_goal_id && !ids.has(row.root_goal_id)) throw replicaError("Synced proposal references a missing root goal");
  for (const row of goals.goal_event_applied_decisions!) {
    if (!ids.has(row.goal_id) || typeof row.governance_decision_id !== "string" || !row.governance_decision_id) throw replicaError("Synced decision lacks its goal or governance record");
  }
  const parseJson = (value: unknown): unknown => {
    try { return JSON.parse(String(value)); } catch { throw replicaError("Synced reference JSON is unreadable"); }
  };
  const edges = new Map(context.context_edges!.map(r => [r.edge_key, r]));
  for (const row of goals.input_bindings!) if (row.source_edge_key) {
    const edge = edges.get(`${GOALS_PLUGIN_ID}:${row.source_edge_key}`);
    const source = edge ? parseJson(edge.source_json) as { id?: unknown } : null;
    if (!source || source.id !== row.goal_id) throw replicaError("Synced input does not match its reference");
  }
  for (const row of context.context_edges!) for (const json of [row.source_json, row.target_json]) {
    const raw = parseJson(json);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw replicaError("Synced reference JSON is invalid");
    const ref = raw as Pick<ObjectRef, "module" | "plugin_id" | "object_type" | "id">;
    if (isGoalRef(ref) && !ids.has(ref.id)) throw replicaError("Synced reference points to a missing goal");
  }
}

/** A relation only identifies the other end. The project resolves a published peer or shows it as unavailable. */
export function goalLinks(id: string, relations: GoalRelationRecord[]) {
  return relations.filter(edge => edge.state === "active").map(edge =>
    ({ kind: "goal", id: edge.from_goal_id === id ? edge.to_goal_id : edge.from_goal_id }));
}

/** Keep the definition and the words of each requirement. Bindings, decisions and evidence belong to the original. */
export function publishedGoal(goal: GoalRecord, acceptance: AcceptanceView, relations: GoalRelationRecord[]) {
  const { title, outcome, why, business_logic, priority, in_scope, out_of_scope, constraints, required_inputs, promised_outputs } = goal;
  return { title, outcome, why, business_logic, priority,
    definition: { in_scope, out_of_scope, constraints, required_inputs, promised_outputs,
      acceptance_criteria: goal.acceptance_criteria.map(({ statement, decision_method, pass_condition, required_evidence }) =>
        ({ statement, decision_method, pass_condition, required_evidence })) },
    requirements: acceptance.requirements.map(({ statement, requires_person }) => ({ statement, human_decision_required: requires_person })),
    links: goalLinks(goal.goal_id, relations) };
}

export const goalPublication = definePublishedKind<ReturnType<typeof publishedGoal>>({
  kind: "goal", artifact_type_id: "goals.goal", title: "目标", title_text: { key: "goals.goal.artifact" },
  read: ["goals:read"], write: ["goals:write"],
});

/** The plugin whose items a Goal's confirmed inputs come from (`goal.input` edges), through its public contract. */
import { FEED_ITEMS_PLUGIN_ID, goalRef, feedItemRef, isGoalRef, isFeedItemRef } from "./action-schema.js";
export { FEED_ITEMS_PLUGIN_ID, goalRef, feedItemRef, isGoalRef, isFeedItemRef };


/**
 * A Goal's requirements as the platform has them (`acceptance.read@1`), seen from Goals (contract-design §10.3). The Goal page shows it and
 * opens the platform's own review card for anything more; Goals draws no control that accepts or returns a requirement.
 */
import { acceptanceReading, type GoalAcceptanceSummary, goalAcceptanceSummary } from "./event-document-model.js";
export { acceptanceReading, type GoalAcceptanceSummary, goalAcceptanceSummary };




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
export function attentionOver(sqlite: PluginSqlite, attention: PluginAttentionClient, projectId: string, declaration: Parameters<typeof attentionEntries>[1]): GoalDecisionAttentionPort {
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
        const result = attentionEntries(sqlite.joined("create a reminder"), declaration)
          .create({ subject_type, subject_id, reason, ...(detail ? { detail } : {}), ...(entry_id ? { entry_id } : {}) });
        return { entry: toRecord(result.entry), created: result.created };
      },
      setStatus(wanted, entryId, status) {
        same(wanted, projectId);
        return toRecord(attentionEntries(sqlite.joined("update a reminder"), declaration).setStatus(entryId, status));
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

type Prepare = (caller: ActionExecutionContext, input: unknown) => Promise<unknown>;

export interface GoalsProjectWindow {
  read<T>(body: () => T): T;
  write<T>(caller: ActionExecutionContext, body: () => T): Promise<T>;
}

/**
 * Goals' side of the platform's acceptance (contract-design §10.3): Goals reads and hangs a Goal's requirements as itself (its own grant,
 * as the subject's provider), outside its synchronous windows. `requirementsHung` keeps what a write hung on a new Goal until that write
 * commits; the write window then sends it. `before` reads what a call stands on before its window opens.
 */
export function goalsAcceptanceWiring(deps: {
  actions: Pick<PluginActionClient, "invoke">;
  control: (caller: ActionExecutionContext) => PluginExecutionControl;
  sqlite: PluginSqlite;
  database: PluginDatabase;
  goalIds: () => string[];
}): { requirementsHung: (goal: { goal_id: string }, requirements: GoalHungRequirement[]) => void; window: GoalsProjectWindow; before: ReadonlyMap<string, Prepare>;
  read: (caller: ActionExecutionContext, goalIds: readonly string[]) => Promise<Map<string, AcceptanceView> | undefined> } {
  const { actions, control, sqlite, database } = deps;
  const hanging: Array<{ goal_id: string; requirements: GoalHungRequirement[] }> = [];
  const readAcceptance = async (caller: ActionExecutionContext, goalIds: readonly string[]): Promise<Map<string, AcceptanceView>> => {
    const views = new Map<string, AcceptanceView>();
    if (!goalIds.length) return views;
    const read = await actions.invoke(acceptanceActions.read, { subjects: goalIds.map(goalAcceptanceSubject) }, control(caller));
    goalIds.forEach((goalId, index) => { const view = read.views[index]; if (view) views.set(goalId, view); });
    return views;
  };
  // The owner tests for any requirement history inside the same transaction as the initial attachment.
  const hang = async (caller: ActionExecutionContext, goalId: string, hung: readonly GoalHungRequirement[]): Promise<void> => {
    try {
      if (!hung.length) return;
      await actions.invoke(acceptanceActions.set, { subject: goalAcceptanceSubject(goalId), initialize_only: true,
        requirements: hung.map(requirement => ({ id: requirement.requirement_id, statement: requirement.statement,
          requires_person: requirement.human_decision_required })) }, control(caller));
    } catch { /* The Goal stands; what is not hung shows on its page. */ }
  };
  const window: GoalsProjectWindow = {
    read: body => sqlite.read(database, body, database.journal ?? null),
    write: async (caller, body) => {
      let hung: typeof hanging = [];
      const result = await database.transaction(() => caller.beforeEffect(), transaction => sqlite.write(transaction, () => {
        hanging.length = 0;
        try {
          const value = body();
          hung = hanging.splice(0);
          return value;
        } finally { hanging.length = 0; }
      }));
      for (const goal of hung) await hang(caller, goal.goal_id, goal.requirements);
      return result;
    },
  };

  // What it read is handed to the handler as its third argument. A command whose reading failed gets none, and is refused only where it
  // stands on the requirements (`goals.event_requirement.unread`); a page shows its requirements as not read.
  const goalOf = (input: unknown): string | null => {
    const goalId = typeof input === "object" && input !== null && "goal_id" in input ? input.goal_id : undefined;
    return typeof goalId === "string" && goalId.trim() ? goalId.trim() : null;
  };
  const readSome = async (caller: ActionExecutionContext, goalIds: () => readonly string[]) => {
    try { return await readAcceptance(caller, goalIds()); } catch (error) {
      if (caller.signal?.aborted) throw error;
      return undefined;
    }
  };
  const readOne = async (caller: ActionExecutionContext, input: unknown) => {
    const goalId = goalOf(input);
    return goalId ? (await readSome(caller, () => [goalId]))?.get(goalId) : undefined;
  };
  const before = new Map<string, Prepare>([
    ...GOALS_ACCEPTANCE_READERS.map(id => [id, async (caller: ActionExecutionContext, input: unknown) => {
      const view = await readOne(caller, input);
      return view ? acceptanceReading(view) : undefined;
    }] as const),
    ...[goalDocumentAction.capability_id, "goals.history.read"].map(id => [id, async (caller: ActionExecutionContext, input: unknown) => {
      const view = await readOne(caller, input), goalId = goalOf(input);
      return view && goalId ? new Map([[goalId, view]]) : undefined;
    }] as const),
    // The stage may open any Goal of the project, the active one when none is named.
    [goalsStageAction.capability_id, caller => readSome(caller, () => window.read(deps.goalIds))],
  ]);
  return { requirementsHung: (goal, requirements) => { hanging.push({ goal_id: goal.goal_id, requirements }); }, window, before,
    read: (caller, goalIds) => readSome(caller, () => goalIds) };
}

const action = goalEntryActions.fragmentSplit;

// R8 product preset (A4 #27): a split proposes at least one step, each with a nonblank title.
const stepSchema = { ...objectSchema({ title: { type: "string", pattern: "\\S" } }), additionalProperties: false };
const output = { name: "goal_steps", schema: { ...objectSchema({ steps: { ...arraySchema(stepSchema), minItems: 1 } }), additionalProperties: false } };
type Steps = { steps: { title: string }[] };
type Submitted = ReturnType<GoalTreeApplicationApi["submitGoalTreeProposal"]>;
type Receipt = { proposal_id: string; observed_event_cursor: number } | GoalSplitInvalidReply;

function stepProposal(input: GoalSplitInput, titles: string[]) {
  const { fragment, summary } = input;
  const root = owningGoal(fragment);
  const source = fragment.object.title || t.text("goals.split.selection");
  const source_refs = [`${fragment.object.kind}:${fragment.object.id}`];
  const reason = t.text("goals.split.from", { source });
  const problem = t.text("goals.split.problem");
  const expected_effect = t.text("goals.split.effect");
  const non_goals = [t.text("goals.split.keep-source")];
  // R8 product preset (A4 #27, 2026-12-10): retain the existing proposal confidence as metadata awaiting human confirmation.
  const provenance = { source_refs, confidence: 0.6, reason };
  const items: GoalTreeProposalItemInput[] = [];
  for (const title of titles) {
    const goalId = randomUUID(), itemId = randomUUID();
    const explanation = { problem, expected_effect: title, non_goals, depends_on_item_ids: [] };
    items.push({ ...provenance, kind: "goal", operation: "create", item_id: itemId, payload: { goal_id: goalId, title, why: reason }, explanation });
    if (root) items.push({ ...provenance, kind: "relation", operation: "create",
      payload: { from_goal_id: goalId, to_goal_id: root.id, type: "part_of", reason },
      explanation: { ...explanation, depends_on_item_ids: [itemId] } });
  }
  return { summary, root_goal_id: root?.id, items, narrative: { why_now: reason, problem, expected_effect, main_path: titles, non_goals } };
}

// The caller ended, not the request: a live waiter of the same request carries on under its own authority.
function interruption(error: unknown): error is Error {
  return (error instanceof Error && error.name === "AbortError")
    || (error instanceof ActionError && (
      error.code === "actions.cancelled"
      || error.code === "actions.forbidden"
      || error.code === "actions.plugin_permission"
      || error.code === "actions.provider_stopped"
      || error.code === "plugin.model_action_required"
    ));
}

function interruptedCall(error: unknown) {
  if (interruption(error)) return { interrupted: error };
  throw error;
}

export function splitStepsHandler(model: PluginModelClient | undefined, window: GoalsProjectWindow, projectId: string, journal: GoalsJournal,
  submit: GoalTreeApplicationApi["submitGoalTreeProposal"], readProposal: (id: string) => Submitted["proposal"]) {
  const coalescer = createInFlightCoalescer<Submitted | GoalSplitInvalidReply | { interrupted: Error }>();
  // A paid answer is not thrown away (decision 70). When the caller that asked ends before the answer is saved, the answer is kept
  // in this activation; the next live caller of the same request saves it once the platform has rechecked it, and nothing is asked again.
  const held = new Map<string, PluginModelResult>();
  return bindActionHandler(action, async (input, caller) => {
    const actorId = goalActor(caller).actor_id, key = input.idempotency_key, hash = requestHash(input);
    const replay = () => {
      const record = journal.getIdempotency(projectId, actorId, action.capability_id, key);
      if (!record) return;
      if (record.request_hash !== hash) throw new ActionError("goals.request.idempotency_key_reused", "Split request key reused with different input", { text_key: "goals.split.request-changed" });
      const receipt = record.outcome as Receipt;
      return "json_invalid" in receipt ? receipt : { proposal: readProposal(receipt.proposal_id), observed_event_cursor: receipt.observed_event_cursor, replayed: true };
    };
    const request = JSON.stringify([actorId, key, hash]);
    // The call that asked validates its own answer; a kept answer was rechecked instead. Share the committed result with waiters.
    const commit = (reply: PluginModelResult, asked: boolean) => window.write(caller, () => {
      if (asked) reply.validateResult();
      const raced = replay();
      if (raced) return raced;
      const result = reply.json_invalid
        ? { json_invalid: true as const, text: reply.text, ...(reply.truncated ? { truncated: reply.truncated } : {}) }
        : submit({ ...stepProposal(input, (reply.value as Steps).steps.map(step => step.title)), project_id: projectId, actor_id: actorId,
          submitted_session_id: caller.runtime_session_id, idempotency_key: randomUUID() });
      const receipt: Receipt = "proposal" in result ? { proposal_id: result.proposal.proposal_id, observed_event_cursor: result.observed_event_cursor } : result;
      journal.putIdempotency({ projectId, actorId, operation: action.capability_id, key, requestHash: hash, outcome: receipt, at: new Date().toISOString() });
      return result;
    });
    const generateAndSubmit = async (signal: AbortSignal) => {
      let reply = held.get(request);
      const asked = !reply;
      if (reply) {
        held.delete(request);
        try { await reply.retry!.recheck(); }
        catch (error) {
          if (interruption(error)) held.set(request, reply); else reply.retry!.release();
          return interruptedCall(error);
        }
      } else {
        if (!model) throw new ActionError("actions.model_required", "Splitting goal steps requires a text model", { text_key: "common.error.model-required" });
        const passages = input.fragment.targets.map(target => target.text);
        const answer = await model.complete({ prompt_id: "goals.fragment.split", data: "", materials: { source: "selection", passages } },
          { output, signal, retain_for_retry: true }).catch(interruptedCall);
        if ("interrupted" in answer) return answer;
        reply = answer;
      }
      try {
        const result = await commit(reply, asked);
        reply.retry?.release();
        return result;
      } catch (error) {
        if (!reply.retry || !interruption(error)) { reply.retry?.release(); throw error; }
        held.set(request, reply);
        return { interrupted: error };
      }
    };
    for (;;) {
      // Another waiter may have committed while this caller rechecked its authority to take over.
      const saved = window.read(replay);
      if (saved) return saved;
      let led = false;
      const result = await coalescer.run(request, signal => {
        led = true;
        return generateAndSubmit(signal);
      }, {
        signal: caller.signal,
        assertCurrent: () => caller.assert_authority_current?.(),
        beforeReturn: () => led ? undefined : caller.beforeEffect(),
      });
      if ("interrupted" in result) {
        if (led) throw result.interrupted;
        continue;
      }
      return !led && "proposal" in result ? { ...result, replayed: true } : result;
    }
  });
}
