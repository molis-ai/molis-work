import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { EvaluationSampleInput } from "@molis-ai/molis-work-contracts/services/evaluation";
import { BOARD_QUESTIONS } from "./board.js";
import { PROOF_QUESTIONS } from "./proof.js";
import { REPORT_QUESTIONS } from "./report.js";
import { STUB_QUESTIONS } from "./stubs.js";
import { TOOL_QUESTIONS } from "./tool.js";

const SETS = [BOARD_QUESTIONS, REPORT_QUESTIONS, TOOL_QUESTIONS, PROOF_QUESTIONS, STUB_QUESTIONS];

/**
 * The questions the platform ships (63-2a ③), in the one sample format every batch writes its questions in (decision 72 ⑤). The four sets run
 * today; the stubs wait for what they test.
 */
export const EVALUATION_BANK: readonly EvaluationSampleInput[] = SETS.flatMap(set => set.samples);

/** Each shipped question's title in the reader's language, by sample ID. */
export const EVALUATION_BANK_TITLES: ReadonlyMap<string, OwnedTextRef> = new Map(SETS.flatMap(set => set.titles));

export {
  SKL17_AUTO_READ_LIMIT,
  SKL17_BASELINE_MODEL,
  SKL17_BASELINE_OBSERVATIONS,
  SKL17_CATALOG_SIZE,
  SKL17_CHECK_NAMES,
  SKL17_DISABLED_CONTROL_SKILL_ID,
  SKL17_EVIDENCE_PATH,
  SKL17_FROZEN_SAMPLES,
  SKL17_MANUAL_CONTROL_SKILL_ID,
  SKL17_SCENARIO_IDS,
  SKL17_TARGET_PLUGIN_ID,
  SKL17_TARGET_SKILL_ID,
  scoreSkl17Bank,
  scoreSkl17Case,
  type Skl17BankScore,
  type Skl17CaseScore,
  type Skl17CheckName,
  type Skl17FrozenCase,
  type Skl17Observation,
  type Skl17RunState,
  type Skl17ScenarioId,
} from "./skl17-regression.js";

export {
  CUI91_3_BASELINE_COMMIT,
  CUI91_3_BASELINE_MODEL,
  CUI91_3_BASELINE_OBSERVATIONS,
  CUI91_3_BASELINE_SUMMARY,
  CUI91_3_EVIDENCE_PATH,
  CUI91_3_FROZEN_SAMPLES,
  scoreCui91_3Bank,
  scoreCui91_3Case,
  type Cui91_3BankScore,
  type Cui91_3CaseScore,
  type Cui91_3FrozenCase,
  type Cui91_3Observation,
  type Cui91_3OutcomeCounts,
} from "./cui91-3-regression.js";

export {
  PRE_115_117_BASELINE_GATE_RECORD,
  PRE_115_117_BLOCKING_CODES,
  PRE_115_117_GATE_THRESHOLDS,
  PRE_115_117_LIVE_MODEL_CHECKED_ENV_VARS,
  PRE_115_117_LIVE_MODEL_STATUS,
  evaluatePre115117ReadinessGate,
  type Pre115117BlockingCode,
  type Pre115117GateBlockingReason,
  type Pre115117GateThresholds,
  type Pre115117LiveModelStatus,
  type Pre115117ReadinessGateInput,
  type Pre115117ReadinessGateResult,
} from "./readiness-gate.js";
