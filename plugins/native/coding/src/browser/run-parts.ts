import type { InteractionStepRow } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import { renderInteractionNextSteps, renderSkillLine } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingText } from "../words.js";

export function stepRow(row?: InteractionStepRow) {
  return row?.steps.length ? renderInteractionNextSteps(row.steps, row.label, { max: row.steps.length }) : "";
}

export function skillLine(round: string, picks?: readonly SkillPick[]) {
  if (!picks) return "";
  return renderSkillLine({ picks, round, words: {
    used: codingText("coding.skills.used"), auto: codingText("coding.skills.auto"), named: codingText("coding.skills.named"),
    none: codingText("coding.skills.none"), choose: codingText("coding.skills.choose"),
  } });
}
