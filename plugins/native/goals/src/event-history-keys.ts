/** Labels for system operations, record kinds and journal entries. */
const HISTORY_TYPE_KEYS = {
  progress_summary: "goals.history.type.progress-summary",
  observation_note: "goals.history.type.observation-note",
  concern_opened: "goals.history.type.concern-opened",
  concern_resolved: "goals.history.type.concern-resolved",
  concern_accepted: "goals.history.type.concern-accepted",
  concern_overturned: "goals.history.type.concern-overturned",
  decision_requested: "goals.history.type.decision-requested",
  user_decision: "goals.history.type.user-decision",
  decision_cited: "goals.history.type.decision-cited",
  agreement_set: "goals.history.type.agreement-set",
  closure_submitted: "goals.history.type.closure-submitted",
  completion_reopened: "goals.history.type.completion-reopened",
  work_resumed: "goals.history.type.work-resumed",
  event_owner_continued: "goals.history.type.event-owner-continued",
  input_acknowledged: "goals.history.type.input-acknowledged",
  report: "goals.history.type.report",
  configuration: "goals.history.type.configuration",
  system: "goals.history.type.system",
  "goal.created": "goals.history.journal.created",
  "goal.updated": "goals.history.journal.updated",
  "goal.accepted": "goals.history.journal.accepted",
  "relation.added": "goals.history.journal.relation-added",
  "relation.deactivated": "goals.history.journal.relation-deactivated",
  record: "goals.history.type.record",
} as const;

const HISTORY_STATUS_KEYS: Readonly<Record<string, string>> = {
  created: "goals.history.status.created",
  removed: "goals.history.status.removed",
};

type HistoryType = keyof typeof HISTORY_TYPE_KEYS;
type ReadText = (key: string) => string;

export function isHistoryType(type: string | undefined): type is HistoryType {
  return type !== undefined && Object.hasOwn(HISTORY_TYPE_KEYS, type);
}

// The caller supplies the current language and handles escaping and unknown values.
export function historyTypeLabel(type: HistoryType, readText: ReadText): string {
  return readText(HISTORY_TYPE_KEYS[type]);
}

export function historyStatusLabel(status: string | null | undefined, readText: ReadText): string | undefined {
  return status && Object.hasOwn(HISTORY_STATUS_KEYS, status) ? readText(HISTORY_STATUS_KEYS[status]!) : undefined;
}
