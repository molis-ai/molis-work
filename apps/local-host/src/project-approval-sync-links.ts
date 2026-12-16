import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollection, PluginSyncIdentity } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { approvalOutcomeCollection, approvalOutcomesFromFacts, assertApprovalOutcomeHistory, decisionOwnerMatches,
  readApprovalOutcome, readProjectReviewDecision } from "@molis-ai/molis-work-service-permissions";
import type { ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

const errors = defineErrorCodes("host", { approval_dependency_missing: "conflict" });
const incompatible = () => new ActionError("actions.conflict", "Synced plugin outcome does not match the approval", { text_key: "common.error.conflict" });
const pendingApproval = (): never => { throw errors.approval_dependency_missing("Waiting for the original approval record", { key: "workbench.project.error.approval-sync" }, { sync_waiting: true }); };

/** A collection whose Manifest says where approved decisions leave their results syncs together with the platform's decision records. */
export function hasApprovalOutcomes(collection: PluginSyncCollection): boolean {
  return Boolean(collection.approval_outcomes?.length);
}

/**
 * Reads and verifies the decision's declared outcome digest inside the owner's still-open WAL transaction (44B: no plugin code runs),
 * returning the record with `outcome_digest` attached (or unchanged if the manifest declares no approval outcomes).
 */
export function readPluginApprovalOutcomeRecord(db: { prepare(sql: string): { all(...params: string[]): unknown[] } },
  manifest: PluginManifest, record: ProjectTrustedDecision): ProjectTrustedDecision {
  const collection = approvalOutcomeCollection(manifest.sync?.collections);
  if (!collection) return record;
  const project = record.reference.owner.project_id;
  const outcome = readApprovalOutcome(db, collection, project, record.decision_id, record.review.target.subject);
  if (!outcome) throw incompatible();
  return { ...record, outcome_digest: outcome.digest };
}

/** Synced results match the platform's frozen decision records: the same owner, subject and digest, and no decision dropped while its subject stays. */
export function verifyPluginApprovalLinks(db: ReplicaDatabase, project: string, owner: PluginSyncIdentity, collection: PluginSyncCollection,
  facts: Readonly<Record<string, ProjectReplicaRows>>, previous?: Readonly<Record<string, ProjectReplicaRows>>): void {
  if (!hasApprovalOutcomes(collection)) throw incompatible();
  const originalOwner = { kind: "plugin", plugin_id: owner.plugin_uuid } as const;
  const outcomes = approvalOutcomesFromFacts(collection, facts);
  if (previous) assertApprovalOutcomeHistory(collection, approvalOutcomesFromFacts(collection, previous), outcomes, facts);
  for (const [id, outcome] of outcomes) {
    const record = readProjectReviewDecision(db, project, id);
    if (!record) return pendingApproval();
    if (!decisionOwnerMatches(record, originalOwner) || record.outcome_digest !== outcome.digest) throw incompatible();
    const subject = record.review.target.subject;
    if (subject.kind !== outcome.kind || subject.id !== outcome.id) throw incompatible();
  }
}
