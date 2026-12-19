import { activeUiIntlLocale, addLocalDays, dateArg, escapeHtml, listArg, localDate, numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ModelPriceChoice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ObservationKnownSum, ObservationModelSummary, ObservationSummary, ObservationSummaryInput } from "@molis-ai/molis-work-contracts/services/observation";

export const { text } = globalThis.t;
export const esc = escapeHtml;
export const count = (value: number) => numberArg(value, "decimal");
export const num = (value: number) => text("common.generated.formatted", { value: count(value) });
export const dayName = (date: string) => text("common.generated.formatted", { value: dateArg(date, "month-day") });
export const missing = () => text("workbench.settings-usage.not-returned");
export const list = (items: string[]) => text("common.generated.formatted", { value: listArg(items) });

export type Period = "month" | "week" | "quarter";
export type Detail = "model" | "project" | "plugin";
export type Activity = "plugin" | "action" | "skill" | "role" | "prompt" | "mcp";
export type Split = Detail | Activity | "day";
export type Names = Partial<Record<Activity | "project", readonly (readonly [string, string])[]>>;
export interface UsageState {
  period: Period;
  project: string;
  projects: readonly string[];
  detail: Detail;
  activity: Activity;
  names: Names;
  prices: readonly ModelPriceChoice[];
  window: ReturnType<typeof usageWindow>;
  summaries: Map<Split, ObservationSummary>;
}

export const ALL = "*";

/** Local calendar boundaries. Keep the same upper bound for every breakdown, including across a DST change. */
export function usageWindow(period: Period, project: string, now = new Date()) {
  const today = localDate(now);
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  if (period === "month") first.setDate(1);
  else first.setDate(first.getDate() - (period === "week" ? (first.getDay() + 6) % 7 : 89));
  const days: string[] = [];
  for (let day = localDate(first); day <= today; day = addLocalDays(day, 1)) days.push(day);
  const filter: ObservationSummaryInput = {
    use: "statistics", since: first.toISOString(), until: now.toISOString(), time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(project === ALL ? { all_projects: true } : { project_id: project || null }),
  };
  return { days, filter };
}

export function label(names: Names, by: Activity | "project", key: string): string {
  if (by === "project" && key === "personal") return text("workbench.settings-navigation.personal-space");
  if (!key) return by === "project" ? text("workbench.settings-usage.home") : text("workbench.settings-usage.other");
  const values = names[by]?.filter(([id]) => id === key) ?? [];
  const name = values[0]?.[1];
  return name && values.every(row => row[1] === name) ? name : key;
}

/** Currency stays visible, even when several currencies share a symbol. Don't round tiny nonzero costs down to zero. */
export function money(currency: string, amount: number): string {
  const magnitude = Math.abs(amount);
  const digits = magnitude && magnitude < 0.01 ? Math.min(18, 2 - Math.floor(Math.log10(magnitude))) : 2;
  const options: Intl.NumberFormatOptions = { minimumFractionDigits: 2, maximumFractionDigits: digits };
  if (magnitude && magnitude < 1e-17) options.notation = "scientific";
  // Providers may report units outside ISO 4217. Keep each unit exactly as reported.
  return text("workbench.settings-usage.amount", { currency, value: new Intl.NumberFormat(activeUiIntlLocale(), options).format(amount) });
}
export const amounts = (rows: readonly { currency: string; amount: number }[]) => list(rows.map(row => money(row.currency, row.amount)));
export const estimated = (value: string) => text("workbench.settings-usage.estimate", { value });
export const low = (value: string) => value ? `<small>${esc(value)}</small>` : "";
const incomplete = (n: number) => n ? low(text("workbench.settings-usage.missing-count", { count: count(n) })) : "";

export function quantity(sum: ObservationKnownSum): string {
  if (sum.reported + sum.estimated === 0) return esc(missing());
  const value = num(sum.known);
  return esc(sum.estimated ? estimated(value) : value) + incomplete(sum.unknown);
}

export function hitRate({ tokens }: ObservationModelSummary): string {
  const { matched_read: hits, matched_prompt: total } = tokens;
  if (!total.known) return esc(total.unknown ? missing() : "—");
  const percent = text("common.generated.formatted", { value: numberArg(hits.known / total.known, "percent") });
  return esc(total.estimated || hits.estimated ? estimated(percent) : percent) + incomplete(total.unknown);
}

export function cost({ cost }: ObservationModelSummary): string {
  const result = cost.by_currency.map(row => {
    const amount = money(row.currency, row.amount);
    return row.estimated ? estimated(amount) : amount;
  });
  if (cost.local) result.push(text("workbench.settings-usage.local-free"));
  return (result.length ? esc(list(result)) : "—") + (cost.unknown ? low(text("workbench.settings-usage.unknown-cost", { count: count(cost.unknown) })) : "");
}

export function savings({ cache_saving: savings }: ObservationModelSummary): string {
  return (savings.by_currency.length ? esc(amounts(savings.by_currency)) : "—") +
    (savings.unpriced ? low(text("workbench.settings-usage.unknown-saving", { count: count(savings.unpriced) })) : "");
}

export const readPrices = (signal?: AbortSignal) => molisWorkRequest<ModelPriceChoice[]>("/api/settings/models?prices=1", {
  signal, fallback: text("workbench.settings-usage.unavailable"),
});
