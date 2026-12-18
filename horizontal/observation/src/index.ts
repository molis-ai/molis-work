// The package's public entries. Host assembly uses `ObservationLayer` and its nine registered actions; the low-level read-back
// functions remain available for direct storage tests (contract-design §1, §16).
export { withObservationSource, currentObservationSource } from "./source-scope.js";
export { withToolAttempt, type ToolAttempt } from "./attempt-scope.js";
export { observationKeys, OBSERVATION_EVIDENCE_KEY_REF, OBSERVATION_DIGEST_KEY_REF } from "./keys.js";
export { type ObservationEnvironment } from "./records.js";
export { type ExitAction, type ExitObservation } from "./exit.js";
export { OBSERVATION_HOME_TABLES, purgeObservationPluginFile, type PluginPurge } from "./lifecycle.js";
export { OBSERVATION_HOLDS_HOME_TABLES } from "./hold-tables.js";
export { ObservationLayer } from "./service.js";
export { observationSettingOwner, RETENTION_KEY, retentionActions } from "./retention-setting.js";
export { readRecords, readCoverage, readCoverageGaps } from "./queries.js";
export { snapshotText } from "./evidence.js";
export { OBSERVATION_COVERAGE_PLAN, type CoveragePlanEntry } from "./coverage-plan.js";
