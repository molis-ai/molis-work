import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { isTimeZone, nextRecurrenceTimes, recurrenceProblem } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, t, uiTextOrFallback } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { IssueFacts, IssueKind } from "./model.js";

export const KIND_NAME = { daily: "work-brief.kind.daily", weekly: "work-brief.kind.weekly", monthly: "work-brief.kind.monthly", quarterly: "work-brief.kind.quarterly", yearly: "work-brief.kind.yearly" } as const satisfies Record<IssueKind, string>;
export const nameOf = (kind: IssueKind) => t.text(KIND_NAME[kind]);
/** What an issue is called, in the language it is read in: which one it is, and its day. Work done with nobody reading (putting right what a stop left) has no language and no use for it. */
export const issueTitle = ({ kind, to }: Pick<IssueFacts, "kind" | "to">) => uiTextOrFallback("", () => t.text("work-brief.issue.title", { name: nameOf(kind), date: dateArg(to, "date") }));

const DAY_MS = 86_400_000;

/** What its issues are called. Several days a week is a daily one that leaves some days out. */
export function kindOf({ rule }: Pick<RecurrenceTiming, "rule">): IssueKind {
  if (rule.unit === "day" || rule.unit === "week" && (rule.weekdays?.length ?? 1) > 1) return "daily";
  return ({ week: "weekly", month: "monthly", quarter: "quarterly", year: "yearly" } as const)[rule.unit];
}

/** Why a timing cannot be kept: its rule or zone cannot be used, or no time of it is still to come. */
export function timingProblem(timing: RecurrenceTiming, now: number): "invalid" | "over" | null {
  if (recurrenceProblem(timing.rule, timing.start) || timing.time_zone !== null && !isTimeZone(timing.time_zone)) return "invalid";
  return nextRecurrenceTimes(timing, now).length ? null : "over";
}

/** The time its rule came up last before `at`, as if it had always been kept: where the first issue begins. */
export function timeBefore(timing: RecurrenceTiming, at: number): string {
  const { until: _until, count: _count, ...rule } = timing.rule, byDays = rule.unit === "day" || rule.unit === "week";
  // Far enough back for one time at least, by steps that leave the rule on the days it has.
  const step = byDays ? 28 * rule.every : 366 * rule.every, start = new Date(`${timing.start}T00:00:00Z`), wanted = at - 2 * step * DAY_MS;
  const steps = Math.max(1, Math.ceil((start.getTime() - wanted) / (step * DAY_MS)) + 1);
  if (byDays) start.setUTCDate(start.getUTCDate() - steps * step); else start.setUTCFullYear(start.getUTCFullYear() - steps * rule.every);
  const times = nextRecurrenceTimes({ ...timing, rule, start: start.toISOString().slice(0, 10) }, wanted, 500).filter(time => Date.parse(time.at) < at);
  return times.at(-1)?.at ?? new Date(at - (byDays ? 1 : 28) * rule.every * DAY_MS).toISOString();
}
