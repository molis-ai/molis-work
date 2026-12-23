// The package's public entries. Host assembly uses `ObservationLayer` and its registered actions; the low-level read-back
// functions remain available for direct storage tests (contract-design §1, §16).
export {
  withObservationSource,
  currentObservationSource,
  withToolAttempt,
  type ToolAttempt,
  type ObservationEnvironment,
  type ExitAction,
  type ExitObservation,
} from "./records.js";
export {
  observationKeys,
  OBSERVATION_EVIDENCE_KEY_REF,
  OBSERVATION_DIGEST_KEY_REF,
  snapshotText,
  OBSERVATION_HOME_TABLES,
  OBSERVATION_HOLDS_HOME_TABLES,
  purgeObservationPluginFile,
  type PluginPurge,
} from "./lifecycle.js";
export { ObservationLayer } from "./service.js";
export { observationSettingOwner, RETENTION_KEY, retentionActions } from "./management-actions.js";
export { readRecords, readCoverage, readCoverageGaps } from "./queries.js";
export { OBSERVATION_COVERAGE_PLAN, type CoveragePlanEntry } from "./coverage-plan.js";
