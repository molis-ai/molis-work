import { todoErrors, type TodoFields } from "./action-schema.js";
import type { TodoContact, TodoStatus, TodoWaiting, TodoWaitingPerson } from "./contract.js";
import type { ViewItem } from "./views.js";

/** The shape of an address, so that a name or a note is never written to; whether it exists only its mail server knows. */
export const isMailAddress = (value: string): boolean => /^[^\s@<>,;]+@[^\s@<>,;]+$/u.test(value);

/** An address as a contact; an empty one is no contact. */
export function mailContact(value: string): TodoContact | null {
  const address = value.trim();
  if (address && !isMailAddress(address)) throw todoErrors.invalid("Invalid contact address", { key: "todo.error.contact-invalid" });
  return address ? { channel: "email", address } : null;
}

const blank = (day: string): TodoWaiting => ({ who: "", what: "", contact: null, since: day, follow_up_on: null, nudged_at: null });

/** A todo that waits says since when, from the day it starts waiting, whoever set the status and however. */
export const waitingFrom = (status: TodoStatus, waiting: TodoWaiting | null, day: string): TodoWaiting | null =>
  status === "waiting" && waiting === null ? blank(day) : waiting;

/**
 * What a caller said about a wait over what is known. Another name is another person: the old address and the last nudge were not theirs.
 * The day they were asked stays, so that correcting a name does not start the count again.
 */
export function normalizeWaiting(input: NonNullable<TodoFields["waiting"]>, prior: TodoWaiting | null, day: string, isDate: (value: unknown) => boolean): TodoWaiting {
  const follow = input.follow_up_on ?? null, since = input.since ?? prior?.since ?? day;
  if (follow !== null && !isDate(follow)) throw todoErrors.invalid("Invalid follow-up date", { key: "todo.error.follow-up-date-invalid" });
  if (!isDate(since)) throw todoErrors.invalid("Invalid date they were asked", { key: "todo.error.since-date-invalid" });
  const who = String(input.who ?? "").trim(), same = prior !== null && prior.who === who;
  const contact = input.contact !== undefined ? mailContact(input.contact?.address ?? "") : same ? prior.contact : null;
  const nudged = same && (!prior.contact || !contact || prior.contact.address === contact.address) ? prior.nudged_at : null;
  return { who, what: String(input.what ?? "").trim(), contact, since, follow_up_on: follow, nudged_at: nudged };
}

const nameOf = (who: string) => who.normalize("NFKC").trim().toLocaleLowerCase();
const LAST = "9999-99-99";

/**
 * Everyone being waited on. One address is one person. A name without an address joins the one address that name has here; when it has
 * two, nobody can tell whose it is and it stays on its own.
 */
export function waitingPeople(items: readonly Pick<ViewItem, "id" | "waiting" | "created_at">[]): { personOf(item: Pick<ViewItem, "waiting">): TodoWaitingPerson } {
  const addresses = new Map<string, Set<string>>();
  const addressOf = (waiting: TodoWaiting | null) => waiting?.contact?.address.toLowerCase() ?? "";
  for (const { waiting } of items) {
    const address = addressOf(waiting), name = nameOf(waiting?.who ?? "");
    if (address && name) addresses.set(name, (addresses.get(name) ?? new Set()).add(address));
  }
  const keyOf = (waiting: TodoWaiting | null): string => {
    const name = nameOf(waiting?.who ?? ""), known = addresses.get(name);
    const address = addressOf(waiting) || (known?.size === 1 ? [...known][0]! : "");
    return address ? `mail:${address}` : name ? `name:${name}` : "";
  };
  const people = new Map<string, TodoWaitingPerson>();
  // The oldest first, so that the name shown is the one they were first written down with.
  for (const { waiting } of [...items].sort((a, b) => (a.waiting?.since ?? LAST).localeCompare(b.waiting?.since ?? LAST) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
    const key = keyOf(waiting), known = people.get(key);
    const nudged = waiting?.nudged_at ?? null, follow = waiting?.follow_up_on ?? null;
    people.set(key, known ? { ...known, who: known.who || (waiting?.who ?? ""), contact: known.contact ?? waiting?.contact ?? null, total: known.total + 1,
      nudged_at: known.nudged_at && nudged ? (known.nudged_at > nudged ? known.nudged_at : nudged) : null,
      follow_up_on: known.follow_up_on && follow ? (known.follow_up_on < follow ? known.follow_up_on : follow) : known.follow_up_on ?? follow }
      : { key, who: waiting?.who ?? "", contact: waiting?.contact ?? null, total: 1, since: waiting?.since ?? null, nudged_at: nudged, follow_up_on: follow });
  }
  return { personOf: ({ waiting }) => people.get(keyOf(waiting))! };
}
