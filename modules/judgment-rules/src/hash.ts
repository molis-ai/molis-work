import { createHash } from "node:crypto";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import {
  FUNCTIONS_DEFAULT_MODEL,
  type ChoiceCriterion,
  type JudgmentRuleCriteria,
  type JudgmentRulePrimitive,
  type ScoreCriteria, type NoulCriteria,
} from "@molis-ai/molis-work-contracts/modules/functions";

export function hashFunctionConfig(input: {
  readonly primitive: JudgmentRulePrimitive;
  readonly instructions: string;
  readonly criteria: JudgmentRuleCriteria;
  readonly model?: string;
}): string {
  const payload = JSON.stringify({
    primitive: input.primitive,
    instructions: input.instructions,
    criteria: canonicalizeCriteria(input.primitive, input.criteria),
    model: input.model ?? FUNCTIONS_DEFAULT_MODEL,
  });
  return createHash("sha256").update(payload).digest("hex");
}

export function hashChoiceConfig(input: {
  readonly instructions: string;
  readonly criteria: readonly ChoiceCriterion[];
  readonly model?: string;
}): string {
  return hashFunctionConfig({
    primitive: "choice",
    instructions: input.instructions,
    criteria: input.criteria,
    model: input.model,
  });
}

function canonicalizeCriteria(primitive: JudgmentRulePrimitive, criteria: JudgmentRuleCriteria): unknown {
  if (primitive === "choice") {
    const items = criteria as readonly ChoiceCriterion[];
    return [...items]
      .sort((left, right) => compareCodeUnits(left.key, right.key))
      .map((item) => ({ key: item.key, description: item.description }));
  }
  if (primitive === "noul") {
    const noul = criteria as NoulCriteria;
    return { true_description: noul.true_description, false_description: noul.false_description };
  }
  return [...(criteria as ScoreCriteria)];
}
