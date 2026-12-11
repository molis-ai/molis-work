import { SUBMIT_RESULT_TOOL, type AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

export const SCHEDULE_RESULT_SCHEMA: NonNullable<AgentRoleDeclaration["result_schema"]> = { type: "object", additionalProperties: false, required: ["text", "important"], properties: {
  text: { type: "string", description: "The answer the person will read." },
  important: { type: "boolean", description: "Whether the person's alert condition was met or the person needs to see the result immediately." },
} };

/**
 * The person's task and history precede the result tool reminder. The reader role supplies the notification criteria.
 */
export function composeScheduledTaskPrompt(input: {
  title: string;
  instructions: string;
  history: readonly { kind: string; text: string }[];
  /** The object the task is about, named in the round's words; the round reads it like any other project data. */
  subject?: { kind: string; id: string } | null;
}): string {
  const history = input.history.length === 0
    ? "（还没有历史回合）"
    : input.history.map((turn) => `${turn.kind}: ${turn.text}`).join("\n\n");
  return [
    `任务标题：${input.title}`,
    "任务说明：",
    input.instructions,
    ...(input.subject ? [`任务关心的对象：${input.subject.kind} ${input.subject.id}`] : []),
    "历史对话：",
    history,
    "",
    `Finish by calling ${SUBMIT_RESULT_TOOL} with the answer and the importance decision.`,
  ].join("\n");
}
