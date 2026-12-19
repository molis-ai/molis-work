export {
  DIFF_CHANGESET_SCHEMA_VERSION,
  DIFF_CHANGESET_TYPE,
  parseChangeSet,
  type ChangeSet,
  type ChangeSetSource,
} from "./changeset.js";
export {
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
  DIFF_BEFORE_INPUT_PORT,
  DIFF_CHANGESET_GROUP,
  DIFF_CHANGESET_INPUT_PORT,
  DIFF_GIT_GROUP,
  DIFF_GIT_INPUT_PORT,
  DIFF_PLUGIN_ID,
  DIFF_SNAPSHOTS_GROUP,
  diffManifest,
} from "./manifest.js";
export { DIFF_LABELS } from "./labels.js";
export {
  DIFF_UI_CONTRIBUTION_ID,
  diffUiContribution,
  diffUiDescriptor,
} from "./ui.js";
export { createDiffPlugin, type DiffPluginPorts } from "./plugin.js";

export { diffActions, DIFF_ACTIONS } from "./actions.js";
