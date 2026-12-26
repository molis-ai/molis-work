import { createHash, randomUUID } from "node:crypto";
import { ActionError, actionDotPathValue, READ_ONLY_EFFECTS, narrowAllowedEffects, requireSynchronous, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionUserAction, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { TRUSTED_REVIEW_COMMAND_SCHEMA, TRUSTED_REVIEW_LOOKUP_SCHEMA, TRUSTED_REVIEW_READ_SCHEMA, type BoundReviewOffer, type ProjectReviewCoverage, type ProjectTrustedDecision, type TrustedReviewCommand, type TrustedReviewLookup, type TrustedReviewRead, type TrustedReviewReference, type TrustedReviewRow } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { assertActionInput, markTrustedDecisionRolledBack, markTrustedDecisionSubmitted, withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { currentPluginAction, inPluginInstance, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { assertJson, canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { providerTextOwner, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectApprovalRules, projectReviewDecisions, projectReviewPresentation, reviewRequirementCoverage } from "@molis-ai/molis-work-service-permissions";
import { readDatabaseSpace, sqliteErrorName, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { withProtectedHostAction } from "./installed-stage-identity.js";
import { servicePermission } from "./permission-host.js";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostProjects } from "./project-host-ports.js";
import type { TeamApprovalBallot } from "./team-spaces.js";
import { workbenchVote } from "./workbench-vote.js";

/** Host-issued data for the exact transaction the trusted review commits. */
export interface ProjectReviewCommit {
  readonly command: TrustedReviewCommand;
  readonly decisionId: string;
  readonly frozenChoice: unknown;
  readonly rulesRevision: string;
  readonly review: Pick<ProjectTrustedDecision, "review" | "presentation">;
  readonly actor_id: string;
  readonly entry: ProjectTrustedDecision["source"]["entry"];
  readonly row?: TrustedReviewRow;
  /** Told when the decision joins the owner's transaction, and again if that is rolled back. */
  readonly onSaved?: (saved: boolean) => void;
}

/**
 * Own-library one-time decision consumption table (`S-17`, s-own-library-decisions-1206 #3 Option A):
 * lives inside a partition plugin's own WAL library (`molis_consumed_decisions`), hidden from plugin SQL by
 * `nativeSqliteOwnerBoundary`, and commits atomically with the plugin's business write so a decision can never be reused.
 */
export const PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS molis_consumed_decisions (
    decision_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL
  );
`;

/** Only the consumed registered handler's actual execution context can retrieve the Host's reservation. */
const reservations = new WeakMap<ActionExecutionContext, ProjectReviewCommit>();

export function bindProjectReview(held: ProjectReviewCommit): (execution: ActionExecutionContext) => void {
  return execution => { reservations.set(execution, held); };
}

export function projectReviewCommitControl(instance: PluginInstance) {
  const original = currentPluginAction();
  if (!original || !inPluginInstance(original, instance)) throw new ActionError("actions.forbidden", "Original approval is no longer valid", { text_key: "workbench.project.error.review-expired" });
  return {
    submit: () => {
      markTrustedDecisionSubmitted(original.caller);
      if (original.definition.action.trusted_send && original.checked) recorded.add(original.checked);
      reservations.get(original.caller)?.onSaved?.(true);
    },
    rolledBack: () => {
      markTrustedDecisionRolledBack(original.caller);
      if (original.checked) recorded.delete(original.checked);
      reservations.get(original.caller)?.onSaved?.(false);
    },
  };
}

/** The sending commands whose decision is recorded, by what a call shares with the work it accepted (`PluginActionScope.checked`). */
const recorded = new WeakSet<object>();

export function projectReviewForWrite(projectId: string | undefined, instance: PluginInstance): ProjectReviewCommit | undefined {
  const scope = currentPluginAction();
  if (scope?.definition.action.requires_trusted_decision !== true) return;
  if (!inPluginInstance(scope, instance)) throw new ActionError("actions.forbidden", "Decision belongs to another action or installation", { text_key: "common.error.forbidden" });
  // The decision joined this command's first write, made before anything went out. What the send came to, and the work that goes on from it, are
  // written after that and carry no decision of their own.
  if (scope.definition.action.trusted_send && scope.checked && recorded.has(scope.checked)) return;
  const held = reservations.get(scope.caller);
  if (!projectId || !held || !("install_id" in held.command.reference.owner)
    || held.command.reference.owner.project_id !== projectId
    || held.command.reference.owner.installation_generation !== instance.installation_generation
    || held.command.reference.owner.install_id !== instance.install_id) throw new ActionError("actions.forbidden", "Original approval is no longer valid", { text_key: "workbench.project.error.review-expired" });
  requireSynchronous(scope.caller.assert_authority_current?.());
  return { ...held, row: scope.definition.action.trusted_decision_row };
}

/** The decisions whose one outbound call was already let through. */
const sentDecisions = new WeakSet<ProjectReviewCommit>();
/** What a command that sends would send: the action and its input, at the paths it declares (`trusted_send`). */
const sendOf = (paths: NonNullable<ActionDefinition["action"]["trusted_send"]>, command: unknown): SendShown =>
  ({ action: actionDotPathValue(command, paths.action) as ExactActionReference, input: actionDotPathValue(command, paths.input) });

/** What a command that lets work run by itself would let run, at the paths it declares (`trusted_grant`). */
const grantOf = (paths: NonNullable<ActionDefinition["action"]["trusted_grant"]>, command: unknown): GrantShown => ({ id: actionDotPathValue(command, paths.id) as string, title: actionDotPathValue(command, paths.title) as string,
  version: actionDotPathValue(command, paths.version) as string, uses: actionDotPathValue(command, paths.uses) as readonly UnattendedUse[] });
/** What the person has to have read on the platform's own card, for a command that is decided there and nowhere else. */
const onItsCard = ({ trusted_send, trusted_grant }: ActionDefinition["action"], command: unknown): SendShown | GrantShown | undefined => trusted_send ? sendOf(trusted_send, command) : trusted_grant ? grantOf(trusted_grant, command) : undefined;

/**
 * The one outbound call a person's protected decision approved (`trusted_send`), as the proof a connected account asks for before it sends
 * (`ActionCallContext.reviewed_account`). Only the Host makes it: from the reservation of the very command running now, for exactly the action and
 * input the platform's own card showed when the person pressed, once its decision is saved, and once whatever becomes of the call. It covers a
 * send, never a deletion. Anything else the command calls, a changed word included, gets no proof (S-irreversible-callers).
 */
export function approvedSend(scope: { readonly definition: ActionDefinition; readonly caller: ActionExecutionContext; readonly checked?: object }, target: { readonly reference: ExactActionReference; readonly effect: string }, input: unknown): ActionCallContext["reviewed_account"] {
  const { requires_trusted_decision, trusted_send } = scope.definition.action, held = reservations.get(scope.caller);
  if (requires_trusted_decision !== true || !trusted_send || !held || !scope.checked || !recorded.has(scope.checked) || sentDecisions.has(held)
    || target.effect !== "external_send" || !same(sendOf(trusted_send, held.frozenChoice), { action: target.reference, input })) return undefined;
  sentDecisions.add(held);
  let used = false;
  return (reference, sent) => {
    if (used || !same(reference, target.reference) || !same(sent, input))
      throw new ActionError("actions.forbidden", "This send is not the one the person approved", { text_key: "workbench.kernel.error.approval-required" });
    used = true;
  };
}

export function projectReviewForSystemWrite(caller: ActionExecutionContext, projectId: string, providerId: string) {
  const held = reservations.get(caller);
  if (!held || "install_id" in held.command.reference.owner
    || held.command.reference.owner.project_id !== projectId
    || held.command.reference.owner.provider_id !== providerId) throw new ActionError("actions.forbidden", "Original approval is no longer valid", { text_key: "workbench.project.error.review-expired" });
  requireSynchronous(caller.assert_authority_current?.());
  return {
    held,
    submit: () => { markTrustedDecisionSubmitted(caller); held.onSaved?.(true); },
    rolledBack: () => { markTrustedDecisionRolledBack(caller); held.onSaved?.(false); },
  };
}

/** Both writers join the immutable platform record to the transaction applying the owner's change. */
export function commitProjectReview(db: SqliteDatabase, held: ProjectReviewCommit, check: () => void): ProjectTrustedDecision {
  const { project_id } = held.command.reference.owner;
  const { actor_id, entry } = held;
  if (projectApprovalRules(db, project_id).read(false).revision !== held.rulesRevision) {
    throw new ActionError("actions.conflict", "Project approval rules changed", { text_key: "workbench.project.error.rules-changed" });
  }
  const { record, replayed } = projectReviewDecisions(db, project_id).commit(held.command, {
    actor_id,
    source: { kind: "person", actor_id, entry },
  }, held.frozenChoice, held.review, new Date().toISOString(), check, held.decisionId);
  if (replayed) throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.project.error.decided" });
  return record;
}

/** Validates a person's reviewed decision against the project's approval rules and decision ledger before consuming it in a partition library's WAL transaction. */
export function prepareProjectReview(projectDb: SqliteDatabase, held: ProjectReviewCommit, check: () => void): ProjectTrustedDecision {
  const { project_id } = held.command.reference.owner;
  const { actor_id, entry } = held;
  if (projectApprovalRules(projectDb, project_id).read(false).revision !== held.rulesRevision) {
    throw new ActionError("actions.conflict", "Project approval rules changed", { text_key: "workbench.project.error.rules-changed" });
  }
  return projectReviewDecisions(projectDb, project_id).prepare(held.command, {
    actor_id,
    source: { kind: "person", actor_id, entry },
  }, held.frozenChoice, held.review, new Date().toISOString(), check, held.decisionId);
}

/** Records one-time decision consumption inside the plugin's own WAL transaction; duplicate decision/request/request_key throws `actions.conflict`. */
export function recordConsumedDecision(pluginDb: { prepare(sql: string): { run(...params: unknown[]): unknown } }, record: ProjectTrustedDecision): void {
  try {
    pluginDb.prepare(`INSERT INTO molis_consumed_decisions (decision_id, request_id, request_key, consumed_at) VALUES (?, ?, ?, ?)`)
      .run(record.decision_id, record.reference.id, record.request_key, record.decided_at);
  } catch (error) {
    if (sqliteErrorName(error) === "SQLITE_CONSTRAINT") throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.project.error.decided" });
    throw error;
  }
}

/** Persists the immutable platform decision record (with frozen outcome digest, when declared) into `molis-work.db` once the plugin's WAL transaction has committed. */
export function persistProjectReview(projectDb: SqliteDatabase, record: ProjectTrustedDecision): void {
  projectReviewDecisions(projectDb, record.reference.owner.project_id).persist(record);
}

const missing = () => new ActionError("actions.missing", "Review request missing for the project installation", { text_key: "workbench.agent-review.review-missing" });
const stale = () => new ActionError("actions.conflict", "Review target, scope or choices changed", { text_key: "workbench.project.error.review-changed" });
const fullId = (owner: TrustedReviewReference["owner"], action: ExactActionReference, requestId: string, roundId?: string) =>
  JSON.stringify([
    ...("install_id" in owner ? [owner.install_id, owner.installation_generation] : ["system", owner.provider_id]),
    action.capability_id, action.provider_id, requestId, ...(roundId ? [roundId] : []),
  ]);
const same = (left: unknown, right: unknown) => canonicalJsonText(left) === canonicalJsonText(right);
const MAX_DRAFTS = 100;
const drafts = new WeakMap<object, Map<string, { project: string; actor: string; lookup: TrustedReviewLookup }>>();

/** One outbound call as the platform's send card shows it. */
export interface SendShown { readonly action: ExactActionReference; readonly input: unknown }
/** What the platform's card for work with nobody there was read from: the frozen command, as it names the work and what it uses. */
export interface GrantShown { readonly id: string; readonly title: string; readonly version: string; readonly uses: readonly UnattendedUse[] }

/** The person's own act on a workbench page. A command line or a management MCP may have a model at its other end, so neither decides. */
export interface ProtectedReviewEntry {
  /** What the platform's own card showed when the person pressed there; only a command decided on one (`trusted_send`, `trusted_grant`) needs it, and only that card gives it. */
  readonly shown?: SendShown | GrantShown;
  readonly onSaved?: ProjectReviewCommit["onSaved"];
  readonly caller: ActionCallContext;
  readonly action: ActionUserAction & { readonly source: "web" };
  assertCurrent(): void;
}

export interface ReadReviewEntry {
  readonly caller: ActionCallContext;
  readonly action?: ActionUserAction;
  assertCurrent(): void;
}

export async function readProjectReview(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: LocalHostProjectReference, input: unknown, entry: ReadReviewEntry): Promise<ReviewRequest> {
  // The read as the schema declares it: an undeclared field is dropped, as on the action chain (batch 113 W1-b).
  const read = assertActionInput(TRUSTED_REVIEW_READ_SCHEMA, input) as TrustedReviewRead;
  if ("reference" in read) return readByReference(host, project, read.reference, entry);
  const held = await loadOffer(host, project, read, entry);
  const record = await inReviewLibrary(host, project, entry, decisions => decisions.forRequest(held.view.reference.id));
  held.assertCurrent();
  if (record && !same(record.reference, held.view.reference)) throw stale();
  if (read.draft) holdDraft(host, project.project_id, held.caller.actor_id, held.view.reference, read);
  return presentReview(held, record);
}

/**
 * What a pending command that sends would send, for the platform's own card (S-plugin-send-card): from the frozen command itself, never from what
 * the plugin says about it. `draft` is what the person has changed on the card.
 */
export async function readPendingSend(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: LocalHostProjectReference, lookup: TrustedReviewLookup, entry: ReadReviewEntry): Promise<SendShown & { reference: TrustedReviewReference; choice_id: string }> {
  const held = await loadOffer(host, project, assertActionInput(TRUSTED_REVIEW_LOOKUP_SCHEMA, lookup) as TrustedReviewLookup, entry);
  const sends = held.definition.action.trusted_send, choices = Object.keys(held.commands);
  if (!sends || choices.length !== 1) throw missing();
  if (lookup.draft) holdDraft(host, project.project_id, held.caller.actor_id, held.view.reference, lookup);
  held.assertCurrent();
  return { ...sendOf(sends, held.commands[choices[0]!]), reference: held.view.reference, choice_id: choices[0]! };
}

/** What a pending command would let run by itself, for the platform's own card (S-unattended-work): from the frozen command itself. */
export async function readPendingGrant(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: LocalHostProjectReference, lookup: TrustedReviewLookup, entry: ReadReviewEntry): Promise<GrantShown & { reference: TrustedReviewReference; choice_id: string }> {
  const held = await loadOffer(host, project, assertActionInput(TRUSTED_REVIEW_LOOKUP_SCHEMA, lookup) as TrustedReviewLookup, entry);
  const grants = held.definition.action.trusted_grant, choices = Object.keys(held.commands);
  if (!grants || choices.length !== 1) throw missing();
  held.assertCurrent();
  return { ...grantOf(grants, held.commands[choices[0]!]), reference: held.view.reference, choice_id: choices[0]! };
}

async function readByReference(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: LocalHostProjectReference, reference: TrustedReviewReference, entry: ReadReviewEntry) {
  if (reference.owner.project_id !== project.project_id) throw missing();
  const locator = reviewLookup(reference);
  const registered = await holdCommand(host, project, locator, entry);
  if (!same(registered.owner, reference.owner)) throw missing();
  const readSettled = async () => {
    const record = await inReviewLibrary(host, project, entry, decisions => decisions.forRequest(reference.id));
    registered.assertCurrent();
    if (!record) return null;
    if (!same(record.reference, reference)) throw stale();
    return presentSettledReview(record, registered.targetOwner);
  };
  const original = await readSettled();
  if (original) return original;
  let held: Awaited<ReturnType<typeof loadOffer>>;
  try {
    held = await loadOffer(host, project, heldDraft(host, project.project_id, entry.caller.actor_id, reference, locator), entry, registered);
  } catch (error) {
    const settled = await readSettled();
    if (settled) return settled;
    throw error;
  }
  const settled = await readSettled();
  if (settled) return settled;
  if (!same(held.view.reference, reference)) throw stale();
  held.assertCurrent();
  return presentReview(held, null);
}

/** A settled request reopens the exact facts the person saw. */
function presentSettledReview(record: ProjectTrustedDecision, owner: ProjectReviewCoverage["target"]["owner"]): ReviewRequest {
  const original = record.presentation, { target } = record.review, { reference } = record;
  if (!original || !same(target.owner, owner)) throw missing();
  return { ...original, reference, target, choices: original.choices.map(choice => ({ ...choice,
    availability: { available: false, code: "actions.conflict", reason: { owner: "workbench", key: "workbench.project.error.decided" } } })),
    decision: { reference, decision_id: record.decision_id } };
}

function presentReview(held: Awaited<ReturnType<typeof loadOffer>>, record: ProjectTrustedDecision | null): ReviewRequest {
  const unavailable = record ? { code: "actions.conflict", reason: { owner: "workbench", key: "workbench.project.error.decided" } }
    : held.view.approver.actor_id && held.view.approver.actor_id !== held.caller.actor_id ? { code: "actions.forbidden", reason: { owner: "workbench", key: "workbench.project.error.approver-required" } }
    : null;
  return { ...held.view,
    choices: held.view.choices.map(choice => {
      const reason = unavailable ?? (!choice.availability.available || Object.hasOwn(held.commands, choice.id)
        ? null : { code: "actions.conflict", reason: { owner: "workbench", key: "workbench.project.error.option-unavailable" } });
      return reason ? { ...choice, availability: { available: false, ...reason } } : choice;
    }),
    ...(record ? { decision: { reference: record.reference, decision_id: record.decision_id } } : {}) };
}

export const decideInWorkbench = () => new ActionError("actions.forbidden", "A person decides in the workbench only", { text_key: "workbench.project.error.decide-in-workbench" });

/** Records the person's decision and applies it, for an act on a workbench page (the platform's own cards included) and nothing else. */
export async function decideProjectReview(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: LocalHostProjectReference, input: unknown, entry: ProtectedReviewEntry) {
  if (entry.action.source !== "web") throw decideInWorkbench();
  const command = structuredClone(assertActionInput(TRUSTED_REVIEW_COMMAND_SCHEMA, input)) as TrustedReviewCommand;
  if (command.reference.owner.project_id !== project.project_id) throw missing();
  const space = await host.withProject(project, ({ store }) => readDatabaseSpace(store.db));
  entry.assertCurrent();
  const vote = space?.kind === "team" ? workbenchVote(() => entry.assertCurrent(), entry.shown !== undefined) : undefined;
  if (space?.kind === "team" && (!space.teamId || !vote || entry.caller.audience !== "user"
    || !isDirectHuman(entry.caller) || entry.caller.principal.kind !== "human" || entry.caller.principal.entry !== "workbench" || entry.caller.host_plugin))
    throw new ActionError("actions.forbidden", "Team approval requires a direct workbench vote", { text_key: "workbench.project.error.workbench-vote" });
  const locator = reviewLookup(command.reference);
  // A transport retry after a successful commit returns its stored receipt even when the owner's pending request has since closed.
  const registered = await holdCommand(host, project, locator, entry);
  if (!same(registered.owner, command.reference.owner)) throw missing();
  const prior = await inReviewLibrary(host, project, entry, decisions => decisions.sameRequest(command, entry.caller.actor_id));
  if (prior) { registered.assertCurrent(); return { record: prior, replayed: true }; }
  const lookup = heldDraft(host, project.project_id, entry.caller.actor_id, command.reference, locator);
  const held = await loadOffer(host, project, lookup, entry, registered);
  const choice = held.view.choices.find(option => option.id === command.choice_id);
  if (!same(held.view.reference, command.reference) || !choice?.availability.available
    || !Object.hasOwn(held.commands, command.choice_id)) throw stale();
  if (held.view.approver.actor_id && held.view.approver.actor_id !== entry.caller.actor_id) throw new ActionError("actions.forbidden", "Approval requires the designated person", { text_key: "workbench.project.error.approver-required" });
  const frozenChoice = structuredClone(held.commands[command.choice_id]);
  // A command that sends, or lets work run by itself, is decided on the platform's own card alone, for exactly what that card showed: not on another page's word.
  const read = onItsCard(held.definition.action, frozenChoice);
  if (read && (!entry.shown || !same(entry.shown, read))) {
    throw new ActionError("actions.forbidden", "This is approved on the platform's own card", { text_key: held.definition.action.trusted_send ? "workbench.project.error.send-card-only" : "workbench.project.error.grant-card-only" });
  }
  const minimum = held.view.approver.minimum_people ?? 1;
  if (space?.kind === "team" && space.teamId && vote) {
    if (held.view.expires_at && Date.now() >= Date.parse(held.view.expires_at)) throw stale();
    const votes = await vote(space.teamId, held.teamBallot(choice.id), entry.caller.signal);
    held.assertCurrent();
    if (votes < minimum) throw new ActionError("actions.conflict", "Approval quorum not yet met", { text_key: "workbench.project.error.votes-pending", text_args: { votes, minimum } });
  } else if (minimum > 1) {
    throw new ActionError("actions.forbidden", "Multi-person approval needs a shared team project", { text_key: "workbench.project.error.team-required" });
  }
  const { caller } = held;
  const wholeSubject = held.wholeChoices?.includes(choice.id) ? held.view.target.subject.id : undefined;
  const coverage: ProjectReviewCoverage = { target: held.view.target, requirements: reviewRequirementCoverage(held.view.requirements, choice) };
  const control = host.prepareActionReview(held.caller, held.definition, frozenChoice, project, held.reader);
  const assertCurrent = () => {
    held.assertCurrent();
    if (held.rules.read(false).revision !== held.rulesRevision) throw stale();
    control.assertCurrent();
  };
  assertCurrent();
  const reference = { ...lookup.action, provider_id: held.definition.provider.provider_id };
  const decisionId = randomUUID();
  const beforeEffect = async () => {
    const prior = await inReviewLibrary(host, project, entry, decisions => decisions.sameRequest(command, entry.caller.actor_id, frozenChoice));
    if (prior?.decision_id !== decisionId) {
      if (prior) throw stale();
      const latest = await loadOffer(host, project, lookup, entry, registered);
      if (!same(latest.view.reference, command.reference) || !latest.view.choices.find(row => row.id === command.choice_id)?.availability.available) throw stale();
    }
    await control.beforeEffect();
    assertCurrent();
  };
  const readReceipt = async () => {
    registered.assertCurrent();
    const record = await inReviewLibrary(host, project, entry, decisions => decisions.sameRequest(command, caller.actor_id, frozenChoice));
    registered.assertCurrent();
    return record;
  };
  const attachExecution = bindProjectReview({
    command, decisionId, frozenChoice, rulesRevision: held.rulesRevision, actor_id: caller.actor_id, ...(entry.onSaved ? { onSaved: entry.onSaved } : {}),
    entry: { ...entry.action, ...(wholeSubject ? { whole_confirmation_prompted: true, prompted_subject_id: wholeSubject } : {}) },
    review: {
      review: coverage,
      presentation: {
        summary: held.view.summary,
        approver: held.view.approver,
        requirements: held.view.requirements,
        choices: held.view.choices,
        expires_at: held.view.expires_at,
      },
    },
  });
  return withProtectedHostAction(entry.action, () => withTrustedDecision({
    actor_id: caller.actor_id, project_id: project.project_id, entry: entry.action,
    action: reference, input: frozenChoice, attachExecution, assertCurrent, beforeEffect,
  }, async submitted => {
    try {
      const result = await host.actionClient(project).invoke(caller, reference, frozenChoice);
      const record = await readReceipt();
      if (!record) throw new ActionError("actions.unredeemed", "Action did not persist its decision in the project transaction", { text_key: "common.error.unavailable" });
      return { record, replayed: false, result };
    } catch (error) {
      if (!submitted() && (!(error instanceof ActionError) || error.code !== "actions.conflict")) throw error;
      try {
        const record = await readReceipt();
        if (record) return { record, replayed: true };
      } catch (readError) {
        if (!submitted()) throw readError;
      }
      if (!submitted()) throw error;
      throw new ActionError("actions.outcome_unknown", "Decision commit outcome unknown", { text_key: "workbench.project.error.check-decision" });
    }
  }));
}

async function holdCommand(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: LocalHostProjectReference, lookup: TrustedReviewLookup, entry: ReadReviewEntry) {
  entry.assertCurrent();
  const caller: ActionCallContext = { ...entry.caller, ...(entry.action ? { user_action: entry.action } : {}) };
  const rows = host.inspectActionMetadata(caller, project);
  const row = rows.find(view => view.capability_id === lookup.action.capability_id
    && view.provider.provider_id === lookup.action.provider_id && view.action.scope === "project"
    && (view.provider.kind === "system" || view.provider.project_id === project.project_id && view.provider.kind === "plugin")
    && view.action.requires_trusted_decision === true);
  if (!row?.action.trusted_decision_request) throw missing();
  const reader = { ...row.action.trusted_decision_request, provider_id: row.provider.provider_id };
  if (row.provider.kind === "system") {
    const related = rows.find(view => view.capability_id === reader.capability_id
      && view.provider.provider_id === reader.provider_id && view.provider.kind === "system");
    if (!related) throw missing();
    const owner = { kind: "trusted-decision", scope: "project", project_id: project.project_id, provider_id: row.provider.provider_id } as const;
    const preparedReader = host.prepareActionReview(caller, { ...related, availability: { available: true } },
      { request_id: lookup.request_id }, project, lookup.action);
    const assertCurrent = () => { entry.assertCurrent(); preparedReader.assertCurrent(); };
    await preparedReader.beforeEffect();
    assertCurrent();
    const targetOwner = { kind: "system", scope: "project", project_id: project.project_id, provider_id: reader.provider_id } as const;
    return { caller, definition: { ...row, availability: { available: true as const } }, reader, owner,
      sharedOwner: ["system", reader.provider_id], targetOwner, assertCurrent };
  }
  if (!row.provider.plugin_id || !row.provider.plugin_install_id) throw missing();
  const related = rows.find(view => view.capability_id === reader.capability_id
    && view.provider.provider_id === reader.provider_id && view.provider.plugin_install_id === row.provider.plugin_install_id);
  if (!related) throw missing();
  const installations = await host.projectActionInstallations(project), install = installations?.get(row.provider.plugin_install_id);
  if (!install || install.plugin_id !== row.provider.plugin_id || !install.installation_generation || install.state !== "running") throw missing();
  const owner = { kind: "trusted-decision", scope: "project", project_id: project.project_id, plugin_id: install.plugin_id,
    install_id: install.install_id, installation_generation: install.installation_generation } as const;
  const preparedReader = host.prepareActionReview(caller, { ...related, availability: { available: true } },
    { request_id: lookup.request_id }, project, lookup.action);
  const holds = servicePermission(() => host.permissions?.service, project.project_id);
  const assertCurrent = () => {
    entry.assertCurrent();
    const current = installations!.get(install.install_id);
    if (current?.installation_generation !== install.installation_generation || current.state !== "running"
      // What the installation holds now is the permission service's answer, as every other path asks it (perm-11b).
      || !row.action.permissions.every(permission => holds(current, permission))) throw missing();
    preparedReader.assertCurrent();
  };
  await preparedReader.beforeEffect();
  assertCurrent();
  const targetOwner = { ...owner, kind: "plugin", provider_id: reader.provider_id } as const;
  return { caller, definition: { ...row, availability: { available: true as const } }, reader, owner,
    sharedOwner: ["plugin", installations?.manifest(install.install_id)?.plugin_uuid ?? install.plugin_id], targetOwner, assertCurrent };
}

async function loadOffer(
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects,
  project: LocalHostProjectReference,
  lookup: TrustedReviewLookup,
  entry: ReadReviewEntry,
  existing?: Awaited<ReturnType<typeof holdCommand>>,
) {
  const held = existing ?? await holdCommand(host, project, lookup, entry);
  const { rules, decisions } = await host.withProject(project, ({ store }) => ({
    rules: projectApprovalRules(store.db, project.project_id),
    decisions: projectReviewDecisions(store.db, project.project_id),
  }));
  held.assertCurrent();
  const rulesRevision = rules.read(false).revision;
  const candidate = await host.actionClient(project).invoke(
    { ...held.caller, allowed_effects: narrowAllowedEffects(held.caller.allowed_effects, READ_ONLY_EFFECTS) },
    held.reader,
    { request_id: lookup.request_id, ...(lookup.draft ? { draft: lookup.draft } : {}) },
  );
  held.assertCurrent();
  if (rules.read(false).revision !== rulesRevision) throw stale();
  // A plugin's review words are bound by the prefix the Plugin Runtime stamped on its provider; a system provider is the Host's own code,
  // so its words are the workbench's.
  const words = held.targetOwner.kind === "plugin" ? providerTextOwner(held.definition.provider) : WORKBENCH_TEXT_OWNER;
  if (!words) throw missing();
  const offer = reviewOffer(candidate, held.definition.action.subject_kinds, held.targetOwner, { read: decisions.findCommitted, actorId: held.caller.actor_id, words });
  const { request, target, whole_choices, round_id } = offer;
  // Each command as the action will get it (batch 113 W1-b): undeclared fields are dropped here, so the version the person decides on,
  // the frozen command and the call that runs are the same value, and the call is not refused after the decision for a dropped field.
  const commands = Object.fromEntries(Object.entries(offer.commands)
    .map(([id, command]) => [id, assertActionInput(held.definition.action.input_schema, command)])) as typeof offer.commands;
  const version = createHash("sha256").update(canonicalJsonText([
    held.owner, lookup.action, lookup.request_id, lookup.draft, rulesRevision, target, request.requirements,
    request.summary, request.approver, request.choices.map(({ id, label, accepts, returns }) => [id, label, accepts, returns]),
    commands, whole_choices, round_id, request.expires_at,
  ], "null")).digest("hex");
  const reference: TrustedReviewReference = { owner: held.owner, id: fullId(held.owner, lookup.action, lookup.request_id, round_id), version };
  const view: ReviewRequest & { reference: TrustedReviewReference } = { ...request, reference, target: { ...target, owner: held.targetOwner } };
  function teamBallot(choice: string): TeamApprovalBallot {
    // Local installation generations guard dispatch but differ across Homes. The shared
    // identity pins the same signed manifest and the same action, project and review round.
    const digest = (value: unknown) => createHash("sha256").update(canonicalJsonText(value, "null")).digest("hex");
    const reviewId = digest([project.project_id, held.sharedOwner, lookup.action, lookup.request_id, round_id]);
    // The presentation validator has bound every requirement/evidence target to this owner.
    // Keep referenced prior decisions exact; only remove machine-local installation locators.
    const sharedRequirements = request.requirements.map(requirement => ({
      ...requirement,
      target: { subject: requirement.target.subject, version: requirement.target.version },
      evidence: requirement.evidence.map(evidence => ({ ...evidence, target: { subject: evidence.target.subject, version: evidence.target.version } })),
    }));
    const sharedVersion = digest([
      reviewId, lookup.draft, rulesRevision, target, sharedRequirements, request.summary, request.approver,
      request.choices.map(({ id, label, accepts, returns }) => [id, label, accepts, returns]), commands, whole_choices, request.expires_at,
    ]);
    return { projectId: project.project_id, reviewId, version: sharedVersion, choice };
  }
  return { ...held, view, teamBallot, commands, wholeChoices: whole_choices, rules, rulesRevision };
}

function holdDraft(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: string, actor: string, reference: TrustedReviewReference, lookup: TrustedReviewLookup) {
  const current = drafts.get(host) ?? new Map();
  if (current.has(reference.version)) current.delete(reference.version);
  else if (current.size >= MAX_DRAFTS) {
    const oldest = current.keys().next().value;
    if (oldest !== undefined) current.delete(oldest);
  }
  current.set(reference.version, { project, actor, lookup: structuredClone(lookup) });
  drafts.set(host, current);
}

function heldDraft(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, project: string, actor: string, reference: TrustedReviewReference, locator: TrustedReviewLookup): TrustedReviewLookup {
  const cached = drafts.get(host)?.get(reference.version);
  if (cached && (cached.project !== project || cached.actor !== actor
    || !same(cached.lookup.action, locator.action) || cached.lookup.request_id !== locator.request_id)) throw stale();
  return cached?.lookup ?? locator;
}

function assertReviewJson(value: unknown): void {
  assertJson(value, () => { throw missing(); });
}

/** L5: what is put before the person for one decision, kept whole with it. */
export const REVIEW_OFFER_CHARS = 100_000;
function reviewOffer(
  value: unknown,
  kinds: readonly string[],
  owner: Parameters<typeof projectReviewPresentation>[1],
  fresh: NonNullable<Parameters<typeof projectReviewPresentation>[2]>,
): BoundReviewOffer {
  assertReviewJson(value);
  if (!isRecord(value) || !isRecord(value.target) || !isRecord(value.commands)) throw missing();
  const t = value.target;
  if (!isRecord(t.subject) || typeof t.subject.kind !== "string" || !kinds.includes(t.subject.kind)
    || typeof t.subject.id !== "string" || !t.subject.id.trim() || typeof t.version !== "string" || !t.version.trim()
    || (canonicalJsonText(value)?.length ?? Infinity) > REVIEW_OFFER_CHARS) throw missing();
  const request = projectReviewPresentation(value.request, owner, fresh);
  const ids = new Set(request.choices.map(choice => choice.id));
  if (Object.keys(value.commands).some(id => !ids.has(id))) throw missing();
  const whole = value.whole_choices;
  if (whole !== undefined && (!Array.isArray(whole) || new Set(whole).size !== whole.length || !whole.every(id => typeof id === "string" && ids.has(id)))) throw missing();
  const round = value.round_id;
  if (round !== undefined && (typeof round !== "string" || !round.trim() || round.length > 240)) throw missing();
  return {
    request,
    target: { subject: { kind: t.subject.kind, id: t.subject.id }, version: t.version },
    commands: value.commands,
    ...(typeof round === "string" ? { round_id: round } : {}),
    ...(Array.isArray(whole) ? { whole_choices: whole as readonly string[] } : {}),
  };
}

function reviewLookup(reference: TrustedReviewReference): TrustedReviewLookup {
  let parts: unknown;
  try { parts = JSON.parse(reference.id); } catch { throw missing(); }
  const ownerMatches = Array.isArray(parts) && ("install_id" in reference.owner
    ? parts[0] === reference.owner.install_id && parts[1] === reference.owner.installation_generation
    : parts[0] === "system" && parts[1] === reference.owner.provider_id);
  if (!Array.isArray(parts) || (parts.length !== 5 && parts.length !== 6) || !ownerMatches) throw missing();
  const [, , capability_id, provider_id, request_id] = parts;
  const lookup = { action: { capability_id, provider_id }, request_id };
  assertActionInput(TRUSTED_REVIEW_LOOKUP_SCHEMA, lookup);
  return lookup;
}

async function inReviewLibrary<T>(
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects,
  project: LocalHostProjectReference,
  entry: ReadReviewEntry,
  read: (decisions: ReturnType<typeof projectReviewDecisions>) => T,
): Promise<T> {
  return host.withProject(project, runtime => { entry.assertCurrent(); return read(projectReviewDecisions(runtime.store.db, project.project_id)); });
}
