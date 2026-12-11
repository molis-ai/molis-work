/** The person's task and the conversation so far, as written. */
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
  ].join("\n");
}
