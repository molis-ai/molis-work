import { OVERVIEW_PROVIDER_ID, overviewReadAction, type OverviewIndexRow, type OverviewReadResult, type OverviewSummaryField } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { LookReads } from "./assistant-proactive-looks.js";

/**
 * What a suggestion in the personal space may rest on in the other projects (decision 159 ②): rows of their overviews, as far as whoever reads may
 * see them now. No project is opened for it, and a row says no more than its overview does.
 */
export interface OverviewThing { readonly row: OverviewIndexRow; readonly title: string; /** The name of the project it is in. */ readonly space: string }

/** `whole`: every one that may be read was there. Otherwise one that is missing may only be late. */
export async function readOverviews(reads: LookReads): Promise<{ readonly things: readonly OverviewThing[]; readonly whole: boolean }> {
  const things: OverviewThing[] = [];
  let whole = true;
  for (let cursor: string | null = null;;) {
    const page = await reads.invoke({ capability_id: overviewReadAction.capability_id, provider_id: OVERVIEW_PROVIDER_ID }, { cursor }) as OverviewReadResult, names = new Map(page.spaces?.map(one => [one.partition_id, one.title] as const));
    for (const row of page.items) if (row.partition_id !== PERSONAL_SPACE_PROJECT_ID && typeof row.fields.title === "string") things.push({ row, title: row.fields.title, space: names.get(row.partition_id) ?? "" });
    whole &&= !page.incomplete && !page.updating;
    if (!(cursor = page.next_cursor)) return { things, whole };
  }
}
/** `space`: where it was when it was kept; a look that hands in does not say, and one that stands in several projects is none of them. */
export function overviewThing(things: readonly OverviewThing[], { kind, id }: { readonly kind: string; readonly id: string }, space?: string): OverviewThing | undefined {
  const found = things.filter(({ row }) => row.kind === kind && row.row_id === id && (space === undefined || row.partition_id === space));
  return found.length === 1 ? found[0] : undefined;
}

/** What the person would be told wrong if it changed: when, how far and what. Not when it was last touched or when it reminds. */
const RESTS_ON: readonly OverviewSummaryField[] = ["title", "status", "due_at", "starts_at", "ends_at", "all_day", "level", "occurred_at", "state", "waiting"];
const WHEN: ReadonlySet<OverviewSummaryField> = new Set(["due_at", "starts_at", "ends_at", "occurred_at"]);
/** The Assistant is told the times on this computer's clock and the person's page as they are kept: the same instant is the same words here. */
const instant = (time: string): string => { const at = new Date(time); return Number.isNaN(at.getTime()) ? time : at.toISOString(); };
export const overviewContent = ({ row: { fields } }: OverviewThing): string => RESTS_ON.flatMap(name => { const value = fields[name]; return value === undefined || value === null ? [] : [`${name}: ${WHEN.has(name) ? instant(String(value)) : String(value)}`]; }).join("\n");
/** The time the person knows it by. */
export function overviewTime({ row: { fields: { starts_at, due_at, occurred_at, all_day } } }: OverviewThing): { at?: string; all_day?: true } {
  const at = [starts_at, due_at, occurred_at].find((one): one is string => typeof one === "string" && one !== "");
  return at === undefined ? {} : { at, ...(all_day === true ? { all_day } : {}) };
}
