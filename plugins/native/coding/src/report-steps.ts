import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentRunView, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import { insertedAcceptance } from "./inserted-step.js";
import { codingTaskBoardPlans, type CodingStepVerdict } from "./taskboard.js";
import { codingText } from "./words.js";

/** Evidence captured when the report is saved, never a live task ledger. */
export interface CodingReportSteps {
  board?: AgentStepBoard;
  verdicts: Record<string, CodingStepVerdict>;
  unavailable_reason?: string;
}

export function codingReportSteps(context: PluginStartContext, sessionId: string, run: AgentRunView): CodingReportSteps | undefined {
  const entries = codingTaskBoardPlans(context, sessionId, [run]);
  const plan = run.frozen.execution_plan;
  if (!plan && !entries.length) return undefined;
  const unavailable = (reason: string): CodingReportSteps => ({ verdicts: {}, unavailable_reason: reason });
  if (!plan) return unavailable(codingText("coding.report.doc.steps-plan-only"));
  const entry = entries.length === 1 ? entries[0] : undefined;
  if (!entry?.plan || entry.plan.confirmed?.artifact_id !== plan.source.artifact_id
    || entry.plan.confirmed.version !== plan.source.version) {
    return unavailable(entry?.error || codingText("coding.report.doc.steps-plan-unverifiable"));
  }
  if (entry.board_error || !entry.board) return unavailable(entry.board_error || codingText("coding.report.doc.steps-board-unreadable"));
  const ids = entry.board.nodes.map(node => node.id);
  if (new Set(ids).size !== ids.length || plan.steps.some(step => !ids.includes(step.id))
    || entry.board.nodes.some(node => !plan.steps.some(step => step.id === node.id) && !node.inserted)) return unavailable(codingText("coding.report.doc.steps-board-mismatch"));
  return structuredClone({ board: entry.board, verdicts: entry.verdicts ?? {} });
}

/** A step's state as the saved report says it: the model's report, never a check. */
const STEP_STATE: Record<AgentStepBoard["nodes"][number]["state"], string> = {
  "not-started": "coding.report.doc.step-state.not-started", ready: "coding.report.doc.step-state.ready", running: "coding.report.doc.step-state.running",
  succeeded: "coding.report.doc.step-state.succeeded", failed: "coding.report.doc.step-state.failed", cancelled: "coding.report.doc.step-state.cancelled",
  blocked: "coding.report.doc.step-state.blocked", waiting: "coding.report.doc.step-state.waiting", "needs-reconciliation": "coding.report.doc.step-state.needs-reconciliation",
};

export function codingReportStepsMarkdown(run: AgentRunView, evidence: CodingReportSteps, literal: (value: string) => string): string {
  const plan = run.frozen.execution_plan;
  const board = evidence.board;
  const sections = [`## ${codingText("coding.report.doc.steps-heading")}`, codingText("coding.report.doc.steps-note")];
  if (plan) sections.push(literal(`${plan.title}\n${codingText("coding.report.doc.steps-plan", { plan: `${plan.source.artifact_id} v${plan.source.version}` })}`));
  if (evidence.unavailable_reason) sections.push(literal(evidence.unavailable_reason));
  if (board) sections.push(literal(`${codingText("coding.report.doc.steps-board", { board: board.taskboard_id, plan: `${board.plan} v${board.version}` })}\n${codingText(board.terminal ? "coding.report.doc.steps-board-ended" : "coding.report.doc.steps-board-open")}`));
  const steps = board ? board.nodes.map(node => plan?.steps.find(step => step.id === node.id) ?? {
    id: node.id, title: node.title || node.id,
    acceptance: insertedAcceptance(node.reports) || codingText("coding.report.doc.steps-see-insert"),
  }) : plan?.steps ?? [];
  for (const [index, step] of steps.entries()) {
    const node = board?.nodes.find(node => node.id === step.id);
    const verdict = evidence.verdicts[step.id];
    const lines = [codingText("coding.report.doc.step-title", { index: index + 1 }) + step.title, codingText("coding.report.doc.step-acceptance") + (step.acceptance),
      codingText(node ? STEP_STATE[node.state] : "coding.report.doc.step-unknown")];
    if (node) {
      // A person's record and a handover are not the model's report; a subtask's report says which subtask.
      const label = (by?: AgentStepBoard["nodes"][number]["reports"][number]["by"]) => by?.kind === "person" ? codingText("coding.report.doc.step-by-person") : by?.kind === "handover" ? codingText("coding.report.doc.step-by-handover")
        : by && by.kind !== "session" ? codingText("coding.report.doc.step-by-subtask", { label: by.label }) : codingText("coding.report.doc.step-by-model");
      if (node.owner && node.owner.kind !== "session") lines.push(codingText("coding.report.doc.step-owner") + (node.owner.kind === "person" ? codingText("coding.report.doc.step-owner-person") : node.owner.label));
      lines.push(...node.reports.map(report => codingText("coding.report.doc.step-report", { by: label(report.by) }) + report.note));
      if (!node.reports.length) lines.push(codingText("coding.report.doc.step-no-reports"));
    }
    if (verdict) {
      const current = verdict.taskboard_id === board?.taskboard_id && verdict.board_version === board?.version;
      lines.push(current ? codingText(verdict.status === "accepted" ? "coding.report.doc.verdict-accepted" : "coding.report.doc.verdict-rework")
        : codingText(verdict.status === "accepted" ? "coding.report.doc.verdict-past-accepted" : "coding.report.doc.verdict-past-rework"),
        codingText("coding.report.doc.verdict-version", { revision: String(verdict.revision), report: `${verdict.taskboard_id} v${verdict.board_version}` }),
        codingText("coding.report.doc.verdict-actor") + `${verdict.actor} · ${verdict.at}`, verdict.notes || codingText("coding.report.doc.verdict-no-notes"));
    } else lines.push(codingText(evidence.unavailable_reason ? "coding.report.doc.verdict-unverifiable" : "coding.report.doc.verdict-none"));
    sections.push(literal(lines.join("\n")));
  }
  return sections.join("\n\n");
}
