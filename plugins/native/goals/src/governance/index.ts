import type {
  GovernanceApplicationApi,
  GovernanceEventDecisionApi,
  GovernanceProvenanceApi,
  GovernanceQueryApi,
  GovernanceRecordsApi,
} from "../contract/governance-collaboration.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

import { createGovernanceRepository, type GovernanceRepository,
  type GovernanceJournal,
  type GovernanceSqliteDatabase, } from "./repository.js";
import { createGovernanceRecordStore } from "./repository.js";
import { createGovernanceDecisionTransactions, createGovernanceEventDecisions, governanceProvenance } from "./provenance.js";
import type { GoalTreeApprovalHistory } from "./mappers.js";

export interface GovernanceCollaborationModuleOptions {
  db: GovernanceSqliteDatabase;
  journal: GovernanceJournal;
  now?: () => string;
  eventDecisions?: GovernanceEventDecisionApi;
  treeApprovals?: GoalTreeApprovalHistory;
}

export class GovernanceCollaborationModule implements GovernanceApplicationApi {
  readonly provenance: GovernanceProvenanceApi;
  readonly records: GovernanceRecordsApi;
  readonly decisions: GovernanceApplicationApi["decisions"];
  readonly eventDecisions: GovernanceApplicationApi["eventDecisions"];
  readonly query: GovernanceQueryApi;

  constructor(options: GovernanceCollaborationModuleOptions) {
    this.provenance = governanceProvenance;
    const repository = createGovernanceRepository(options.db, options.journal, options.treeApprovals);
    this.records = createGovernanceRecordStore(options.db, options.journal, options.treeApprovals);
    this.decisions = createGovernanceDecisionTransactions(options.db);
    this.eventDecisions = options.eventDecisions ?? createGovernanceEventDecisions(
      () => { throw new ActionError("actions.forbidden", "Missing recorded user decision", { text_key: "common.error.forbidden" }); },
    );
    this.query = governanceQueries(repository);
  }
}

export { createGovernanceEventDecisions, governanceProvenance, normalizeProposalSource, validateEventDecisionAuthority } from "./provenance.js";
export {
  json as governanceJson,
  mapGoalTreeProposal,
  mapGoalTreeProposalDecision,
  mapGoalTreeProposalItem,
} from "./mappers.js";
export type { GoalTreeApprovalHistory } from "./mappers.js";
export {
  type GovernanceJournal,
  type GovernanceSqliteDatabase,
  type GovernanceSqliteStatement,
} from "./repository.js";
export { assertGovernanceTransition, deriveGoalTreeProposalState } from "./mappers.js";

function governanceQueries(repository: GovernanceRepository): GovernanceQueryApi {
  return {
      eventCursor: (projectId) => repository.eventCursor(projectId),
      snapshot: (projectId) => repository.snapshot(projectId),
      getGoalTreeProposal: (projectId, proposalId) =>
        repository.getGoalTreeProposal(projectId, proposalId),
      listGoalTreeProposals: (projectId) => repository.listGoalTreeProposals(projectId),
    };
}


export { governanceReplicationDefinition } from './replication.js';
