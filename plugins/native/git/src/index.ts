export {
  headLabel,
  projectGit,
  type GitListItem,
  type GitListKind,
  type GitPhase,
  type GitProjectionInput,
  type GitUpstream,
  type GitView,
} from "./projection.js";
export {
  GIT_RESULT_SCHEMA_VERSION,
  GIT_RESULT_TYPE,
  mayHaveChangedFiles,
  parseGitResult,
  type GitOperationResult,
  type GitResultOutcome,
} from "./result.js";
export {
  GIT_FILE_CHANGED_EVENT,
  gitEventTypes,
  parseGitFileChanged,
  type GitFileChanged,
} from "./events.js";
export {
  GIT_CHANGESET_OUTPUT_PORT,
  GIT_PLUGIN_ID,
  GIT_PROJECT_PLUGIN_ID,
  GIT_RESULT_OUTPUT_PORT,
  GIT_RUN_CHANGESET_INPUT_PORT,
  GIT_WORKSPACE_INPUT_PORT,
  gitManifest,
} from "./manifest.js";
export {
  GIT_UI_CONTRIBUTION_ID,
  gitUiContribution,
  gitUiDescriptor,
  renderGitChanges,
  type GitUiModel,
  type GitUiPrimitives,
} from "./ui.js";
export { createGitPlugin, type GitPluginPorts } from "./plugin.js";
export { renderGitBrowserDirectory, renderGitBrowserResult } from "./ui.js";
export { GIT_CLIENT_FACTORY_SCRIPT } from "./client.js";
export { sayUpstream } from "./say.js";
export { GIT_STYLES } from "./styles.js";

export { gitActions, GIT_ACTIONS, type GitIndexObservation } from "./action-definitions.js";
/** Git's own facts and its porcelain parse, moved here from the contracts and the plugin SDK with the workspace Git service (109-2). */
export { parsePorcelainStatus, type GitStatus, type GitChange, type GitHead, type PorcelainInput } from "./porcelain.js";
export type { WorkspaceGitQuery, WorkspaceGitResult, WorkspaceGitSummary, GitOperation, GitOperationRecord, GitReviewedResult, WriterWorktree, WriterFileTarget,
  PreparedWriterDirectory, WriterIntegrationFile, WriterIntegrationView, WriterIntegrationSource, WriterIntegrationResult } from "./types.js";
/** The repository reads and reviewed operations over the platform's executor, for tests that drive them with a stand-in executor. */
export { runGit, runFailure, type GitReadContext, type GitRunFailure } from "./vcs.js";
export { readStatusOrDiff } from "./repository.js";
export { prepareGitIndex, inspectGitIndex } from "./index-review.js";
export { readGitSummary, readPullRequestSupport, readConflictFile, prepareGitOperation } from "./operations.js";
export { createGitWorktreePort, writerId, type GitWorktreePort } from "./worktrees.js";
export { readWriterIntegration, prepareWriterIntegration } from "./integration.js";
