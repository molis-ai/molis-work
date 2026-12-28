import type { WorkPathNow, WorkPathReason } from "@molis-ai/molis-work-contracts/services/work-line";
import { format, localDate, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** How the line of matters is put in words, for its page and for the project list, so both say the same of one thing. */

/** A day as the person says it: today and tomorrow by name, this week by its weekday, then the date; with the hour when it has one. */
export function dayWords(at: string, now = new Date()): string {
  const day = localDate(new Date(at)), today = localDate(now), apart = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000), when = new Date(at);
  const name = apart === 0 ? t.text("workbench.matters.today") : apart === 1 ? t.text("workbench.matters.tomorrow")
    : apart > 1 && apart < 7 ? format.date(at, "weekday") : format.date(at, "date");
  return when.getHours() || when.getMinutes() ? `${name} ${format.date(at, "time")}` : name;
}

const LEAD = { chosen: "workbench.matters.lead-chosen", asked: "workbench.matters.lead-decide", stuck: "workbench.matters.lead-look", overdue: "workbench.matters.lead-do", due: "workbench.matters.lead-do", arrived: "workbench.matters.lead-look" } as const;
export const leadOf = (reason: WorkPathReason): string => t.text(LEAD[reason.code]);

/** Why it stands where it does. `matter` is the one it is in, left out where the step itself reads the same: a conversation carries the name of the matter it was begun with. */
export function whyWords(reason: WorkPathReason, summary: string | undefined, matter: string | undefined): string {
  const said = reason.code === "asked" ? t.text("workbench.matters.why-asked", { who: reason.who })
    : reason.code === "stuck" ? t.text("workbench.matters.why-stuck", { who: reason.who }) : reason.code === "overdue" ? t.text("workbench.matters.why-overdue", { day: dayWords(reason.at) })
    : reason.code === "due" ? t.text("workbench.matters.why-due") : reason.code === "arrived" ? summary || t.text("workbench.matters.why-arrived") : "";
  return matter ? [t.text("workbench.matters.of-matter", { name: matter }), said].filter(Boolean).join(" · ") : said;
}

/** One question is the step itself; several are listed under the name of what asks them. */
export const titleOf = (step: Pick<WorkPathNow, "asks" | "title">): string => {
  const asked = step.asks.flatMap(task => task.decisions);
  return asked.length === 1 && asked[0]!.ask.trim() ? asked[0]!.ask.trim() : step.title;
};
export const placeOf = (step: Pick<WorkPathNow, "event" | "asks">) => step.asks.find(task => task.open)?.open ?? step.event?.open ?? null;
