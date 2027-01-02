import type { AgentStepBoard, AgentStepReportAuthor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

type Step = AgentStepBoard["nodes"][number];
type Party = Pick<NonNullable<Step["owner"]> | AgentStepReportAuthor, "kind" | "title">;

/** The model keeps the Host's label. The person sees a role in their own language and the actual subtask title. */
export function partyText(value: Party): string {
  if (value.kind === "handover") return uiText.text("coding.board.reassigned");
  if (value.kind === "subtask") return value.title ? uiText.text("coding.board.holder-subtask", { title: value.title }) : uiText.text("coding.board.subtask");
  return value.kind === "session" ? uiText.text("coding.board.this-session") : value.kind === "person" ? uiText.text("coding.board.you") : value.kind === "none" ? uiText.text("coding.board.unclaimed") : uiText.text("coding.board.holder-other");
}

/** Only the Host's own actions are worded here. Model reports and the person's additions stay verbatim. */
export function stepReportNote(report: Pick<Step["reports"][number], "note" | "change">): string {
  const change = report.change;
  if (!change) return report.note;
  const note = "note" in change ? change.note : undefined;
  switch (change.kind) {
    case "followup": return uiText.text("coding.step-change.followup", { note: report.note });
    case "handover": {
      const why = change.cause === "other" ? change.note
        : change.cause === "delegated" ? uiText.text("coding.step-change.delegated")
        : change.cause === "returned" ? uiText.text("coding.step-change.returned")
        : change.cause === "taken" ? uiText.text("coding.step-change.taken")
        : uiText.text("coding.step-change.given-back");
      return uiText.text("coding.step-change.handover", { from: partyText(change.from), to: partyText(change.to), why });
    }
    case "renamed": return uiText.text("coding.step-change.renamed", { title: change.title });
    case "removed": return note ? uiText.text("coding.step-change.removed-reason", { reason: note }) : uiText.text("coding.step-change.removed");
    case "removed-failed": return note ? uiText.text("coding.step-change.removed-failed-reason", { reason: note }) : uiText.text("coding.step-change.removed-failed");
    case "acceptance": return uiText.text("coding.step-change.acceptance", { acceptance: change.acceptance });
    case "after": return uiText.text("coding.step-change.after", { title: change.title });
    case "independent": return uiText.text("coding.step-change.independent");
    case "handling": return uiText.text("coding.step-change.handling");
    case "completed": return note ? uiText.text("coding.step-change.completed-note", { note }) : uiText.text("coding.step-change.completed");
    case "failed": return note ? uiText.text("coding.step-change.failed-note", { note }) : uiText.text("coding.step-change.failed");
    case "continued": return note ? uiText.text("coding.step-change.continued-note", { note }) : uiText.text("coding.step-change.continued");
    case "bypassed": return note ? uiText.text("coding.step-change.bypassed-reason", { title: change.title, reason: note }) : uiText.text("coding.step-change.bypassed", { title: change.title });
    case "skipped": return note ? uiText.text("coding.step-change.skipped-reason", { reason: note }) : uiText.text("coding.step-change.skipped");
    case "estimate": {
      const { points } = change;
      if (points === null) return note ? uiText.text("coding.step-change.cleared-reason", { reason: note }) : uiText.text("coding.step-change.cleared");
      return note ? uiText.text("coding.step-change.estimate-reason", { points, reason: note }) : uiText.text("coding.step-change.estimate", { points });
    }
    case "progress": return note ? uiText.text("coding.step-change.progress-note", { percent: change.percent, note }) : uiText.text("coding.step-change.progress", { percent: change.percent });
    case "checking-start": return uiText.text("coding.step-change.checking-start");
    case "checking": return uiText.text("coding.step-change.checking");
    case "confirmed": return note ? uiText.text("coding.step-change.confirmed-note", { note }) : uiText.text("coding.step-change.confirmed");
    case "marked-rerun": return uiText.text("coding.step-change.marked-rerun");
    case "rerun": return note ? uiText.text("coding.step-change.rerun-note", { note }) : uiText.text("coding.step-change.rerun");
  }
}
