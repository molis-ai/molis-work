import { managedModelDisplayName } from "@molis-ai/molis-work-contracts/services/models";

export type Amounts = {
  amount: string;
  reserved: string;
  settled: string;
  released: string;
  expired: string;
  startedAt: number;
};

const taskLabels = {
  CHAT: ["conversation", "detail-chat"], TASK: ["type-task", "detail-task"],
  DOCUMENT: ["type-document", "detail-document"], SUMMARY: ["type-summary", "detail-summary"],
  TITLE: ["type-title", "auto-title"], MEMORY: ["type-memory", "detail-memory"],
  REVIEW: ["type-review", "review-result"], SYSTEM: ["type-system", "detail-system"],
  OTHER: ["type-other", "detail-missing"],
} as const;
export type TaskType = keyof typeof taskLabels;

export type CallUsage = Amounts & {
  service: string;
  updatedAt: number;
  purpose: string | null;
  source: string | null;
  taskId: string | null;
  taskType?: TaskType | null;
  callType?: TaskType | null;
  taskDetail?: string | null;
  model: string | null;
  input: string | null;
  output: string | null;
  totals: (Amounts & { count: number }) | null;
};

type EventRow = {
  id: string;
  holdId: string | null;
  actorUserId: string | null;
  creditPeriodId: string;
  occurredAt: number;
  usage?: CallUsage;
};

export type LedgerRow<T> = {
  entry: T;
  calls: CallUsage[];
  totals?: Amounts & { count: number };
};

// A reservation can appear in HOLD, SETTLE and RELEASE, even on separate pages.
// Use the newest snapshot once, and let Billing supply complete task amounts.
export function groupLedger<T extends EventRow>(entries: T[]): LedgerRow<T>[] {
  const rows: LedgerRow<T>[] = [];
  const tasks = new Map<string, LedgerRow<T>>();
  const seen = new Set<string>();
  for (const entry of entries) {
    const usage = entry.usage;
    if (!usage || !entry.holdId) {
      rows.push({ entry, calls: [] });
      continue;
    }
    if (seen.has(entry.holdId)) continue;
    seen.add(entry.holdId);
    const key = usage.taskId && usage.totals
      ? JSON.stringify([entry.creditPeriodId, entry.actorUserId, usage.service, usage.taskId])
      : "hold:" + entry.holdId;
    const previous = tasks.get(key);
    if (previous) {
      previous.calls.push(usage);
    } else {
      const row = { entry, calls: [usage], totals: usage.totals ?? { ...usage, count: 1 } };
      tasks.set(key, row);
      rows.push(row);
    }
  }
  for (const row of rows) row.calls.sort((a, b) => a.startedAt - b.startedAt);
  return rows;
}

export function purposeKey(call: CallUsage) {
  switch (call.purpose) {
    case "assistant.work-title": return "auto-title";
    case "memory.extractor": return "extract-memory";
    case "memory.compactor": return "compact-memory";
    case "computer.action-risk": return "risk-check";
    case "ending.review": return "review-result";
    case "date.parse": return "parse-date";
    default: return knownType(call.callType) && call.callType !== "OTHER" ? taskLabels[call.callType][1] : "model-call";
  }
}

export function statusKey(a: Amounts) {
  if (a.reserved !== "0") return "in-progress";
  if (a.expired !== "0") return "expired-part";
  return a.released === a.amount ? "fully-returned" : "settled-cost";
}

export function modelName(call: CallUsage) {
  return managedModelDisplayName(call.model);
}

export function primaryCall(calls: readonly CallUsage[]) {
  return calls.find(c => typeof c.taskDetail === "string" && c.taskDetail.trim()) ?? calls[0];
}

function knownType(value: unknown): value is TaskType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(taskLabels, value);
}

function inferredType(call: CallUsage): TaskType {
  // Older general.chat was also the gateway default. It cannot identify a user conversation.
  if (call.totals && call.totals.count > 1) return "OTHER";
  switch (call.purpose) {
    case "assistant.work-title": return "TITLE";
    case "memory.extractor": case "memory.compactor": return "MEMORY";
    case "ending.review": return "REVIEW";
    case "computer.action-risk": case "date.parse": return "SYSTEM";
    default: return "OTHER";
  }
}

export function taskInfo(call: CallUsage) {
  const kind = knownType(call.taskType) ? call.taskType : inferredType(call);
  const [label, action] = taskLabels[kind];
  const title = typeof call.taskDetail === "string" ? call.taskDetail.trim() : "";
  const specific = kind === call.callType || (!call.taskType && kind !== "OTHER");
  const purpose = specific ? purposeKey(call) : "model-call";
  return { kind, label, title, fallback: purpose === "model-call" ? action : purpose } as const;
}
