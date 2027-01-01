import type { WorkflowSummary, WorkflowSummaryColumn } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, actionErrorKind, actionReferenceOf, decimalSum, isActionError, isDecimal, readPages } from "@molis-ai/molis-work-plugin-sdk";
import type { PptChart, PptChartPoint, PptChartState } from "./contract.js";
import { contentStations, type ContentStation } from "./stations.js";
import { pptErrors } from "./store.js";
import { chartNumber, compareFigures } from "./visuals.js";

/** Which figures to draw: a table, the column to group by, and the column to add up (null or left out counts the rows). */
export interface ChartChoice { readonly provider_id: string; readonly item_id: string; readonly group_by?: string; readonly value?: string | null }
export interface ChartReading {
  readonly title: string;
  readonly columns: readonly WorkflowSummaryColumn[];
  /** Null until a column to group by is chosen. */
  readonly chart: Omit<PptChart, "title"> | null;
}
export interface PptCharts {
  read(choice: ChartChoice, signal?: AbortSignal): Promise<ChartReading>;
  /** What a chart would show now, and how that compares with what it shows. */
  compare(chart: PptChart, signal?: AbortSignal): Promise<PptChartState>;
}

/** How many bars a slide still reads at a glance (a layout choice of this plugin). Further values are gathered in one last bar that says how many. */
const BARS = 12;

/** Each page of groups is one pass over the table, so many are asked for at a time. */
const GROUPS_AT_ONCE = 1_000;

const gone = () => pptErrors.chart_source_missing("The chart's table is no longer there", { key: "ppt.chart.table-missing" });
const stopped = () => pptErrors.chart_source_stopped("The plugin that keeps the chart's table cannot be asked now", { key: "ppt.chart.table-stopped" });
const noColumn = () => pptErrors.chart_source_missing("The chart's table no longer has this column", { key: "ppt.chart.column-missing" });

/** The table's plugin is asked with the authority of whoever asked this one, so a table they may not read stays closed. */
export function createPptCharts(directory: PluginActionDirectory): PptCharts {
  const stationFor = async (provider: string): Promise<ContentStation> => {
    const station = (await contentStations(directory, "summary")).find(({ provider_id }) => provider_id === provider);
    if (!station) throw stopped();
    return station;
  };
  const read = async (choice: ChartChoice, signal?: AbortSignal): Promise<ChartReading> => {
    const station = await stationFor(choice.provider_id), taken_at = new Date().toISOString();
    const ask = async (more: { by?: string; cursor?: string; page_size?: number }) => {
      signal?.throwIfAborted();
      try { return await directory.invoke<WorkflowSummary>(actionReferenceOf(station.asked), { item_id: choice.item_id, ...more }); }
      catch (error) { throw actionErrorKind(error) === "not_found" ? gone() : error; }
    };
    if (choice.group_by === undefined) {
      const { title, columns } = await ask({});
      return { title, columns, chart: null };
    }
    const grouped = { by: choice.group_by, page_size: GROUPS_AT_ONCE };
    const first = await ask(grouped).catch(async (error: unknown) => {
      // A removed column can make the provider reject the grouping before returning any columns.
      if (actionErrorKind(error) === "invalid" && !(await ask({})).columns.some(c => c.key === grouped.by)) throw noColumn();
      throw error;
    });
    const { title, columns } = first, group = columns.find(({ key }) => key === grouped.by);
    const value = choice.value == null ? null : columns.find(({ key, numeric }) => key === choice.value && numeric);
    if (!group || value === undefined) throw noColumn();
    const inconsistent = () => new ActionError("actions.output_invalid", "Inconsistent chart summary", { text_key: "ppt.chart.tables-unreadable" });
    const figure = (of: Pick<WorkflowSummary, "row_count" | "sums">) => {
      if (!value) return String(of.row_count);
      const sum = of.sums.find(({ key }) => key === value.key)?.sum;
      if (sum === undefined || sum !== null && !isDecimal(sum)) throw inconsistent();
      return sum;
    };
    const points: PptChartPoint[] = [], total = figure(first);
    let rows = 0;
    for await (const page of readPages(async ({ cursor }) => {
      const part = cursor == null ? first : await ask({ ...grouped, cursor });
      if (!part.groups || part.groups.omitted || part.row_count !== first.row_count || figure(part) !== total) throw inconsistent();
      return part.groups;
    }, signal ?? new AbortController().signal)) {
      for (const item of page.items) {
        rows += item.row_count;
        points.push({ label: item.value, value: figure(item) });
      }
    }
    // A row can switch groups between pages without changing the total.
    if (rows !== first.row_count) throw inconsistent();
    const paged = first.groups?.next_cursor != null;
    if (paged && new Set(points.map(point => point.label)).size !== points.length) throw inconsistent();
    if (value && paged) {
      const sums = numbersOf(points);
      if (total === null ? sums.length > 0 : !sums.length || decimalSum([...sums, { value: total, times: -1 }]) !== "0") throw inconsistent();
    }
    return { title, columns, chart: { points: drawn(points), total, taken_at,
      source: { table: { provider_id: choice.provider_id, item_id: choice.item_id, title }, group: { key: group.key, title: group.title }, value: value && { key: value.key, title: value.title } } } };
  };
  return {
    read,
    async compare(chart, signal) {
      const choice = choiceOf(chart);
      if (!choice) return "detached";
      try {
        const now = (await read(choice, signal)).chart!;
        return sameFigures(now, chart) ? "current" : "changed";
      } catch (error) {
        signal?.throwIfAborted();
        return isActionError(error, "ppt.chart_source_missing") ? "missing" : isActionError(error, "ppt.chart_source_stopped") ? "stopped" : "unread";
      }
    },
  };
}

/** What a chart was read from, to read it again; null when it came without its table. */
export const choiceOf = ({ source: { table, group, value } }: PptChart): ChartChoice | null => table ? { provider_id: table.provider_id, item_id: table.item_id, group_by: group.key, value: value?.key ?? null } : null;

/** Whether two readings say the same: the time they were read, and a table or column called something else, change no figure. */
export const sameFigures = (a: Pick<PptChart, "points" | "total">, b: Pick<PptChart, "points" | "total">): boolean => JSON.stringify([a.points, a.total]) === JSON.stringify([b.points, b.total]);

const numbersOf = (points: readonly PptChartPoint[]) => points.flatMap(({ value }) => value === null ? [] : [{ value, times: 1 }]);

/** Few values stay in the table's order. Of many, the largest are drawn by size and the others are one bar together. */
function drawn(points: readonly PptChartPoint[]): PptChartPoint[] {
  if (points.length <= BARS) return [...points];
  const ranked = points.map(point => ({ point, size: chartNumber(point.value) })).sort((a, b) => compareFigures(b.size, a.size)).map(({ point }) => point);
  const rest = ranked.slice(BARS - 1), numbers = numbersOf(rest);
  return [...ranked.slice(0, BARS - 1), { label: "", value: numbers.length ? decimalSum(numbers) : null, rest: rest.length }];
}
