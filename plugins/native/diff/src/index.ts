/**
 * The change-set shape is a Contract, owned by the comparison rather than by
 * any producer. Git and Coding conform to what a comparison needs, which is
 * what keeps one surface able to render all of them instead of growing a
 * branch per upstream.
 */
export {
  DIFF_CHANGESET_SCHEMA_VERSION,
  DIFF_CHANGESET_TYPE,
  parseChangeSet,
  type ChangeSet,
  type ChangeSetSource,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
export {
  DIFF_LABELS,
  compareChangeSet,
  compareRunChangeSet,
  compareSnapshots,
  emptyDiff,
  recoveryMessage,
  waitingMessage,
  type DiffFileEntry,
  type DiffInputGroup,
  type DiffInputSnapshot,
  type DiffMode,
  type DiffPhase,
  type DiffSide,
  type DiffSource,
  type DiffView,
} from "./comparison.js";
export {
  DIFF_AFTER_INPUT_PORT,
  DIFF_ACTIONS,
  DIFF_BEFORE_INPUT_PORT,
  DIFF_CHANGESET_GROUP,
  DIFF_CHANGESET_INPUT_PORT,
  DIFF_GIT_GROUP,
  DIFF_GIT_INPUT_PORT,
  DIFF_PLUGIN_ID,
  DIFF_SNAPSHOTS_GROUP,
  DIFF_UI_CONTRIBUTION_ID,
  diffActions,
  diffManifest,
  diffUiContribution,
  diffUiDescriptor,
} from "./manifest.js";
export { createDiffPlugin, type DiffPluginPorts } from "./plugin.js";
