import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionCard } from "./action-cards.js";

/**
 * What an action card's controls hold, read back as the strings its input takes (specs/ai-interaction-experience H2, D26):
 * kept once, for every keeper of cards and the card that draws them.
 */

/** Prepare a reader for local calendar parts in a zone, with midnight at hour 00. */
export function zonedParts(timeZone: string | undefined, { seconds, shortOffset }: { seconds?: boolean; shortOffset?: boolean } = {}) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}),
    ...(shortOffset ? { timeZoneName: "shortOffset" } : {}) });
  return (at: number | Date): Record<string, string> => Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
}

/** More names than Intl knows zones; a plugin's own spellings of them (any case, any offset) can still be more, so the set starts over when full. */
const KNOWN_ZONES_LIMIT = 1_024;
const knownZones = new Set<string>();

/**
 * A zone accepted by this runtime's Intl implementation. The caller decides how to handle missing input. Building a formatter is the only way to
 * ask and is slow, and the answer never changes while the process runs, so accepted names are remembered; a refused one is asked again.
 */
export function isTimeZone(value: string): boolean {
  if (knownZones.has(value)) return true;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); }
  catch { return false; }
  if (knownZones.size >= KNOWN_ZONES_LIMIT) knownZones.clear();
  knownZones.add(value);
  return true;
}

/** A moment's wall clock in a zone (the process's own when none is set): its day, its time and the zone's offset. */
export function wallClockIn(at: number, zone: string | undefined): { day: string; time: string; offset: string; utc: number } {
  const part = zonedParts(zone || undefined, { shortOffset: true })(at);
  return { day: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}`, offset: String(part.timeZoneName ?? ""),
    utc: Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day), Number(part.hour), Number(part.minute)) };
}

/** R8: RFC 3339 timestamp notation for inputs that need an explicit offset. The round supplies the time zone. */
export const OFFSET_TIMESTAMP_FORMAT = "YYYY-MM-DDTHH:mm:ss±HH:mm";

/** RFC 3339 at minute precision, with the offset that applies to this instant in the named zone. */
export function zonedTimestamp(at: number, zone?: string): string {
  const { day, time, utc } = wallClockIn(at, zone);
  const minutes = utc / 60_000 - Math.floor(at / 60_000);
  const absolute = Math.abs(minutes);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${day}T${time}:00${minutes < 0 ? "-" : "+"}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

/** The instant a day and a time name in a zone, or null when they name none (a malformed value, or a time the clock skips). */
export function instantIn(day: string, time: string, zone: string | undefined): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim()), clock = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match || !clock) return null;
  const wanted = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(clock[1]), Number(clock[2]));
  // Date.UTC rolls a 25th hour or a 32nd day over into the next one: a value that does not read back as written names nothing.
  if (new Date(wanted).toISOString().slice(0, 16) !== `${match[1]}-${match[2]}-${match[3]}T${clock[1]!.padStart(2, "0")}:${clock[2]}`) return null;
  let at = wanted;
  for (let step = 0; step < 2; step += 1) at += wanted - wallClockIn(at, zone).utc;
  return Number.isFinite(at) && wallClockIn(at, zone).utc === wanted ? new Date(at).toISOString() : null;
}

/** Read only a control's own field (or one child) on the trusted, stored input. */
function original(input: unknown, key: string): unknown {
  let value = input;
  for (const part of key.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/**
 * What a card's controls hold, as the strings its input takes: a pick by its value, a day as it is, a moment as the exact
 * instant it names in the person's zone. A moment that names none is sent as written, so the input's check says what is wrong.
 */
export function cardInputValues(values: unknown, zone: string | undefined, card?: Pick<ActionCard, "input" | "input_schema">): Record<string, string> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return {};
  return Object.fromEntries(Object.entries(values as Record<string, unknown>).map(([key, value]) => {
    if (typeof value === "string") return [key, value];
    // An array of one is still a list. Its only string might itself look like a JSON list.
    const declared = (card?.input_schema.properties as Record<string, { type?: unknown }> | undefined)?.[key];
    const picks = (items: unknown[]) => {
      if (items.some(item => typeof item !== "string") || (items.length > 1 && declared && declared.type !== "array")) {
        throw new ActionError("actions.input_invalid", "Invalid card selection", { text_key: "common.error.invalid" });
      }
      return declared?.type === "array" || items.length > 1 ? JSON.stringify(items) : String(items[0] ?? "");
    };
    if (Array.isArray(value)) return [key, picks(value)];
    const held = (value ?? {}) as { date?: unknown; time?: unknown; picked?: unknown };
    if (typeof held.date === "string" && typeof held.time === "string") {
      // The controls show minutes only. An unchanged time keeps its seconds and its side of a clock change.
      const stored = original(card?.input, key);
      if (typeof stored === "string" && Number.isFinite(Date.parse(stored))) {
        const shown = wallClockIn(Date.parse(stored), zone);
        if (held.date === shown.day && held.time === shown.time) return [key, stored];
      }
      return [key, held.date.trim() || held.time.trim() ? instantIn(held.date, held.time, zone) ?? `${held.date} ${held.time}`.trim() : ""];
    }
    return [key, Array.isArray(held.picked) ? picks(held.picked) : ""];
  }));
}
