import { personalSupplement } from "./rounds.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingText } from "./words.js";

/** The ledger's fact about a supplement, in the shared receipt's words (`common.input-receipts.fact.*`). */
const FACT = { received: "common.input-receipts.fact.received", applied: "common.input-receipts.fact.applied", read: "common.input-receipts.fact.read",
  unread: "common.input-receipts.fact.unread", withdrawn: "common.input-receipts.fact.withdrawn" } as const;

/**
 * The report's 补充要求 (§4.7, RCPT-341–343): one entry per supplement, read only from the round's own view, which the
 * runtime projects from its ledger (`projectInputReceipts`); Coding keeps no copy. The ledger's fact and the person's words
 * are kept apart, said in the shared receipt's words (`common.input-receipts.*`, BL-158). Whatever the person or the
 * model wrote goes in a fenced block, so it reads as quoted material on the page and to a later model, never as the report's
 * own words. "Took effect" needs an observed result and is not written here (D21). A step's report that names a supplement
 * is quoted under it the same way, with the step's key on the plan card (S1, S2…, 插入; stage 3d-2).
 */
export function codingReportInputsMarkdown(run: AgentRunView, literal: (value: string) => string): string {
  const steers = run.turns.filter(turn => personalSupplement(turn) !== undefined);
  if (!steers.length) return "";
  const number = new Map(steers.map((turn, index) => [turn.steer!.id, index + 1]));
  const reports = (run.step_board?.nodes ?? []).flatMap((node, index) => node.reports.map(report => ({ step: node.inserted ? codingText("coding.report.doc.inputs-inserted") : `S${index + 1}`, report })));
  const entries = steers.map((turn, index) => {
    const steer = turn.steer!;
    const lines = [codingText("coding.report.doc.inputs-entry", { index: index + 1, fact: codingText(FACT[steer.state]) })];
    if (steer.about) lines.push(codingText("coding.report.doc.inputs-correction", { about: number.has(steer.about) ? codingText("coding.report.doc.inputs-name", { index: number.get(steer.about)! }) : codingText("coding.report.doc.inputs-earlier") }));
    const corrections = steers.filter(other => other.steer!.about === steer.id).map(other => codingText("coding.report.doc.inputs-name", { index: number.get(other.steer!.id)! }));
    if (corrections.length) lines.push(codingText("coding.report.doc.inputs-corrected-by", { names: listArg(corrections) }));
    const open = steer.questions?.filter(question => question.state === "open" || question.state === "unresolved").length ?? 0;
    if (open) lines.push(codingText("coding.report.doc.inputs-open-questions", { count: open }));
    lines.push(codingText("coding.report.doc.inputs-words"), literal(personalSupplement(turn)!));
    for (const { step, report } of reports.filter(each => each.report.inputs?.some(one => one.input_id === steer.id))) lines.push(codingText("coding.report.doc.inputs-step-report", { step }), literal(report.note));
    return lines.join("\n");
  });
  return [`## ${codingText("coding.report.doc.inputs-heading")}`, codingText("coding.report.doc.inputs-note"),
    ...entries].join("\n\n");
}
