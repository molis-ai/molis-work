import type { EvaluationSampleInput } from "@molis-ai/molis-work-contracts/services/evaluation";
import { MEMORY_PROVIDER_ID, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import type { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";
import { defaultPrefs, MEMORY_SETTING_KEYS, memorySettingActions } from "@molis-ai/molis-work-service-memory";

/**
 * `--memory off`: the same questions with the person's memories closed to the Assistant, before anything is said. It neither uses nor keeps any, and
 * still finds earlier conversations: what memory adds is the difference. `--memory by-day`: only what is noted as each round ends, with the nightly tidying
 * and summing up off: what the nights add is the difference. Both go on record as questions of their own, and are reported as what they are.
 */
const CLOSED = (["personal", "project"] as const).map(scope => ({ capability_id: memoryActions.saveReader.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { scope, reader: "assistant", allowed: false } }));
const BY_DAY = (["personal", "project"] as const).map(scope => ({ capability_id: memorySettingActions.write.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { key: MEMORY_SETTING_KEYS[scope], layer: "personal", request_id: `by-day-${scope}`, change: { set: { ...defaultPrefs(), auto_merge: false } } } }));
export const ARMS = { off: { name: "without-memory.", setup: CLOSED }, "by-day": { name: "by-day.", setup: BY_DAY } } as const;
/** One question for one of them, as a question of one's own. */
export const sampleForArm = (memory: keyof typeof ARMS, { set_id: _set, ...sample }: (typeof EVALUATION_BANK)[number]): EvaluationSampleInput =>
  ({ ...sample, sample_id: `${ARMS[memory].name}${sample.sample_id}`, purpose: "own", task: { ...sample.task!, setup: [...sample.task!.setup ?? [], ...ARMS[memory].setup] } });
