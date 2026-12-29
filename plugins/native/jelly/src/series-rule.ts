import type { RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { moveRecurrence, recurrenceDates, recurrenceIncludes, sameRecurrenceDays } from "@molis-ai/molis-work-plugin-sdk/recurrence";
import type { JellySeries } from "./contract.js";

const withoutEnd = ({ until: _until, count: _count, ...days }: RecurrenceRule): RecurrenceRule => days;

/** The editor and the write use the same remaining count. Changing the count sets a new limit from this occurrence. */
export function seriesRule(series: JellySeries, date: string, scope: "all" | "thisAndFuture", proposed: RecurrenceRule | undefined, shift: (date: string) => string) {
  const newDays = proposed !== undefined && !sameRecurrenceDays(proposed, series.rule);
  const target = shift(date), move = moveRecurrence(series.rule, date, target);
  const dateOf = newDays ? shift : move.dateOf;
  const { until, count, ...days } = proposed ?? series.rule;
  const countFromHere = count === undefined || scope === "all" || count !== series.rule.count;
  const past = countFromHere ? 0 : recurrenceDates(series.rule, series.start_date, series.start_date, date).length - 1;
  let last = until;
  if (until !== undefined && target !== date && until === series.rule.until) {
    // A final occurrence follows its calendar rule, even when both the 30th and the 31st land on February's last day.
    const occurrence = !newDays && recurrenceIncludes(series.rule, series.start_date, until) ? dateOf(until) : null;
    last = occurrence ?? shift(until);
  }
  const rule: RecurrenceRule = {
    ...(newDays ? days : withoutEnd(move.rule)),
    ...(last === undefined ? {} : { until: last }),
    ...(count === undefined ? {} : { count: count - past }),
  };
  return { newDays, dateOf, rule };
}
