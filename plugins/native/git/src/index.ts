export {
  headLabel,
  projectGit,
  type GitListItem,
  type GitListKind,
  type GitPhase,
  type GitProjectionInput,
  type GitUpstream,
  type GitView,
} from "./porcelain.js";
export {
  GIT_RESULT_SCHEMA_VERSION,
  GIT_RESULT_TYPE,
  mayHaveChangedFiles,
  parseGitResult,
  type GitOperationResult,
  type GitResultOutcome,
  GIT_FILE_CHANGED_EVENT,
  gitEventTypes,
  parseGitFileChanged,
  type GitFileChanged,
} from "./events.js";
export {
  GIT_CHANGESET_OUTPUT_PORT,
  GIT_PLUGIN_ID,
  GIT_RESULT_OUTPUT_PORT,
  GIT_RUN_CHANGESET_INPUT_PORT,
  GIT_WORKSPACE_INPUT_PORT,
  GIT_UI_CONTRIBUTION_ID,
  gitManifest,
  gitUiContribution,
  gitUiDescriptor,
} from "./manifest.js";
export { createGitPlugin, type GitPluginPorts } from "./plugin.js";
export { GIT_STYLES } from "./styles.js";

export { gitActions, GIT_ACTIONS, isRemoteGitOperationAction, type GitIndexObservation } from "./action-definitions.js";
/** Git's own facts and its porcelain parse, moved here from the contracts and the plugin SDK with the workspace Git service (109-2). */
export { parsePorcelainStatus, type GitStatus, type GitChange, type GitHead, type PorcelainInput } from "./porcelain.js";
export type { WorkspaceGitQuery, WorkspaceGitResult, WorkspaceGitSummary, GitLocalOperation, GitRemoteOperation, GitOperation, GitOperationRecord, GitReviewedResult, WriterWorktree, WriterFileTarget,
  PreparedWriterDirectory, WriterIntegrationFile, WriterIntegrationView, WriterIntegrationSource, WriterIntegrationResult } from "./action-definitions.js";
/** The repository reads and reviewed operations over the platform's executor, for tests that drive them with a stand-in executor. */
export { runGit, runFailure, readCommits, readStatusOrDiff, type GitReadContext, type GitRunFailure } from "./vcs.js";
export { prepareGitIndex, inspectGitIndex, readGitSummary, readConflictFile, prepareGitOperation } from "./operations.js";
export { createGitWorktreePort, writerId, readWriterIntegration, prepareWriterIntegration, type GitWorktreePort } from "./writers.js";
