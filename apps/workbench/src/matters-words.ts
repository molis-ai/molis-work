import type { WorkPathNow, WorkPathReason } from "@molis-ai/molis-work-contracts/services/work-line";
import { format, isCalendarDate, localDate, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** How the line of matters is put in words, for its page and for the project list, so both say the same of one thing. */

/** One sentence after the other, as the language sets them. */
export const sentences = (all: readonly string[]): string => all.reduce((one, other) => one ? t.text("workbench.matters.two-sentences", { one, other }) : other, "");

/** A day as the person says it: today and tomorrow by name, this week by its weekday, then the date; with the hour when it has one. */
export const dayWords = (at: string, now = new Date(), compact = false): string => dayIn(at, now, compact, apart => apart === 0 ? t.text("workbench.matters.today") : apart === 1 ? t.text("workbench.matters.tomorrow") : undefined);
/** The same of what is past, where a sentence goes on with it: also yesterday by name. */
export const dayWithin = (at: string, now = new Date(), compact = false): string => dayIn(at, now, compact, apart => apart === 0 ? t.text("workbench.matters.today-within") : apart === -1 ? t.text("workbench.matters.yesterday-within") : undefined);
function dayIn(at: string, now: Date, compact: boolean, named: (apart: number) => string | undefined): string {
  const dateOnly = isCalendarDate(at), day = dateOnly ? at : localDate(new Date(at)), today = localDate(now), apart = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000), when = dateOnly ? null : new Date(at);
  const year = dateOnly ? Number(at.slice(0, 4)) : when!.getFullYear();
  const name = named(apart) ?? (apart > 1 && apart < 7 ? format.date(at, "weekday") : format.date(at, compact && year === now.getFullYear() ? "month-day" : "date"));
  return when && (when.getHours() || when.getMinutes()) ? `${name} ${format.date(at, "time")}` : name;
}

const LEAD = { chosen: "workbench.matters.lead-chosen", turn: "workbench.matters.lead-turn", waited: "workbench.matters.lead-waited", asked: "workbench.matters.lead-decide", stuck: "workbench.matters.lead-look", overdue: "workbench.matters.lead-do", due: "workbench.matters.lead-do", arrived: "workbench.matters.lead-look" } as const;
export const leadOf = (reason: WorkPathReason): string => t.text(LEAD[reason.code]);

/** What a step says of itself, whatever put it where it stands. */
export const ownReason = (reason: WorkPathReason) => reason.code === "turn" ? reason.of : reason;
/** The other matter it is about, by an order the person gave. */
export const otherMatter = (reason: WorkPathReason): string | undefined => reason.code === "turn" ? reason.after : reason.code === "waited" ? reason.by : undefined;

/** Why it stands where it does. `other` names the matter that was to be done first, or that waits for this one, `self` this one. `matter` is the one it is in, left out where the step itself reads the same: a conversation carries the name of the matter it was begun with. */
export function whyWords(reason: WorkPathReason, summary: string | undefined, matter: string | undefined, other?: string, self?: string): string {
  if (reason.code === "waited") return other && self ? t.text("workbench.matters.why-waited", { name: other, self }) : "";
  if (reason.code === "turn") return other ? t.text("workbench.matters.why-turn", { name: other }) : reason.of ? whyWords(reason.of, summary, matter) : "";
  const said = reason.code === "asked" ? t.text("workbench.matters.why-asked", { who: reason.who })
    : reason.code === "stuck" ? t.text("workbench.matters.why-stuck", { who: reason.who }) : reason.code === "overdue" ? t.text("workbench.matters.why-overdue", { day: dayWithin(reason.at) })
    : reason.code === "due" ? reason.planned ? t.text("workbench.matters.why-planned", { day: dayWithin(reason.at) }) : t.text("workbench.matters.why-due") : reason.code === "arrived" ? summary || t.text("workbench.matters.why-arrived") : "";
  return matter ? [t.text("workbench.matters.of-matter", { name: matter }), said].filter(Boolean).join(" · ") : said;
}

/** One question is the step itself; several are listed under the name of what asks them. */
export const titleOf = (step: Pick<WorkPathNow, "asks" | "title">): string => {
  const asked = step.asks.flatMap(task => task.decisions);
  return asked.length === 1 && asked[0]!.ask.trim() ? asked[0]!.ask.trim() : step.title;
};
export const placeOf = (step: Pick<WorkPathNow, "event" | "asks">) => step.asks.find(task => task.open)?.open ?? step.event?.open ?? null;
