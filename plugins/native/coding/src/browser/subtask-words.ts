import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

const text = t.text;

/** What each role is called where the page names a round's or a subtask's role. */
export function roleNames(): Record<string, string> {
  return {
    planner: text("coding.role.planner"), reader: text("coding.role.reader"), reviewer: text("coding.role.reviewer"), coordinator: text("coding.role.coordinator"), writers: text("coding.role.writers"),
    builder: text("coding.role.builder"), writer: text("coding.role.writer"), "coding-reader": text("coding.role.coding-reader"), "coding-reviewer": text("coding.role.coding-reviewer"),
    "coding-builder": text("coding.role.coding-builder"),
  };
}

/** Owner-localized names used by the common child conversation; every word has a literal catalog key. */
const words: Readonly<Record<string, (values?: Parameters<typeof text>[1]) => string>> = {
  "action-failed": () => text("coding.subtask.action-failed"),
  "back": () => text("coding.subtask.back"),
  "check": () => text("coding.subtask.check"),
  "children": () => text("coding.subtask.children"),
  "close": () => text("coding.subtask.close"),
  "continue": () => text("coding.subtask.continue"),
  "extend-budget": () => text("coding.card.extend-budget"),
  "budget-exhausted": values => text("coding.card.budget.count", values),
  "continue-note": () => text("coding.subtask.continue-note"),
  "input": () => text("coding.subtask.input"),
  "latest": () => text("coding.subtask.latest"),
  "loading": () => text("coding.subtask.loading"),
  "messages": () => text("coding.subtask.messages"),
  "notice.peer-update": () => text("coding.subtask.notice.peer-update"),
  "notice.subagent-input": () => text("coding.subtask.notice.subagent-input"),
  "notice.task-unavailable": () => text("coding.subtask.notice.task-unavailable"),
  "parent": () => text("coding.subtask.parent"),
  "phase.awaiting-input": () => text("coding.subtask.phase.awaiting-input"),
  "phase.awaiting-review": () => text("coding.subtask.phase.awaiting-review"),
  "phase.cancelled": () => text("coding.subtask.phase.cancelled"),
  "phase.compacting": () => text("coding.subtask.phase.compacting"),
  "phase.completed": () => text("coding.subtask.phase.completed"),
  "phase.failed": () => text("coding.subtask.phase.failed"),
  "phase.paused": () => text("coding.subtask.phase.paused"),
  "phase.pausing": () => text("coding.subtask.phase.pausing"),
  "phase.reconcile-required": () => text("coding.subtask.phase.reconcile-required"),
  "phase.queued": () => text("coding.subtask.phase.queued"),
  "phase.running": () => text("coding.subtask.phase.running"),
  "phase.starting": () => text("coding.subtask.phase.starting"),
  "phase.stopped": () => text("coding.subtask.phase.stopped"),
  "process": () => text("coding.subtask.process"),
  "read-failed": () => text("coding.subtask.read-failed"),
  "receipt.applied": () => text("coding.subtask.receipt.applied"),
  "receipt.read": () => text("coding.subtask.receipt.read"),
  "receipt.received": () => text("coding.subtask.receipt.received"),
  "receipt.unread": () => text("coding.subtask.receipt.unread"),
  "receipt.withdrawn": () => text("coding.subtask.receipt.withdrawn"),
  "reconcile": () => text("coding.subtask.reconcile"),
  "retry": () => text("coding.subtask.retry"),
  "stop": () => text("coding.subtask.stop"),
  "unavailable": () => text("coding.subtask.unavailable"),
  "unknown": () => text("coding.subtask.unknown"),
  "unread": () => text("coding.subtask.unread"),
  "working": () => text("coding.subtask.working"),
  "answer-needed": () => text("coding.subtask.answer-needed"),
  "draft-unsaved": () => text("coding.subtask.draft-unsaved"),
  "answer-accepted": () => text("coding.subtask.answer-accepted"),
  "approvals": () => text("coding.subtask.approvals"),
};
export const subtaskWord: typeof text = (key, values) => words[key]!(values);
export const subtaskDescription = (task: string | undefined): string => task || text("coding.subtask.notice.task-unavailable");
