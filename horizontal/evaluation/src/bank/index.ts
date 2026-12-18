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
