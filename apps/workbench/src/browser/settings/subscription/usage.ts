export type Amounts = {
  amount: string;
  reserved: string;
  settled: string;
  released: string;
  expired: string;
  startedAt: number;
};

export type CallUsage = Amounts & {
  service: string;
  updatedAt: number;
  purpose: string | null;
  source: string | null;
  taskId: string | null;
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
    case "general.chat": return "conversation";
    case "assistant.work-title": return "auto-title";
    case "memory.extractor": return "extract-memory";
    case "memory.compactor": return "compact-memory";
    case "computer.action-risk": return "risk-check";
    case "ending.review": return "review-result";
    case "date.parse": return "parse-date";
    default: return "model-call";
  }
}

export function statusKey(a: Amounts) {
  if (a.reserved !== "0") return "in-progress";
  if (a.expired !== "0") return "expired-part";
  return a.released === a.amount ? "fully-returned" : "settled-cost";
}

export function modelName(call: CallUsage) {
  if (call.model === "molis/deepseek-flash") return "DeepSeek V4.1 Flash";
  if (call.model === "molis/deepseek-v4-pro") return "DeepSeek V4 Pro";
  return call.model ?? "";
}

export function taskPurposes(calls: CallUsage[]) {
  return [...new Set(calls.map(purposeKey))];
}
