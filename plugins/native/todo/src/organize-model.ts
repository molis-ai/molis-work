import type { TodoMaterialInput } from "./action-schema.js";
import type { TodoOrganizeReply } from "./date-reading.js";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginModelRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { fencedMaterialText, planPromptMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { type TodoCandidate, type TodoItem, type TodoMaterialFailure } from "./contract.js";
import { isTodoDate, isTodoTime, localDate } from "./action-schema.js";
import { resolveTodoDate, todoDateExpression, wallClock, writtenStamps, type TodoDateExpression } from "./date-reading.js";
import { isMailAddress } from "./shared.js";

/**
 * A note on a candidate in Todo's words (`todo.organize.*`), in the language of the person organizing; the phrase quoted in it is the
 * material's own. Where no language is in scope, the key with its arguments, which names the same note in every language.
 */
const todoNote = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? (args ? `${key} ${JSON.stringify(args)}` : key);

/** A material as the caller hands it: text already read from its owner, with where it came from. */
export interface TodoOrganizeMaterial extends TodoMaterialInput {
  /** Set by the organizer on a material whose part it could not organize. */
  readonly failure?: TodoMaterialFailure | null;
}

export type TodoCandidateDraft = Omit<TodoCandidate, "candidate_id" | "decision" | "selected"> & { readonly ref: string };

export interface TodoOrganizeParse {
  readonly candidates: TodoCandidateDraft[];
  readonly reference_only: { summary: string; material: number }[];
}

// R8 chunking size per model call; longer sets split across calls so nothing is dropped.
const TODO_ORGANIZE_PART_CHARS = 40_000;

// R8 inline prompt threshold; larger payloads pass whole via on-demand text materials.
const TODO_ORGANIZE_DATA_MAX_CHARS = 180_000;

const CHANGE_FIELDS = ["title", "due_date", "due_time", "planned_date", "notes"] as const;

/** Letters and digits only, so a passage copied with different spacing or punctuation still matches. */
export function normalizeForMatch(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** Keep the actual source passage, including signs and word order. The model may add spaces or a sentence ending. */
function sourcePassage(excerpt: string, text: string): string | null {
  if (excerpt && text.includes(excerpt)) return excerpt;
  const compact = excerpt.replace(/\s+/gu, "").replace(/\p{Sentence_Terminal}$/u, "");
  return compact && text.includes(compact) ? compact : null;
}

export function passageFound(excerpt: string, text: string): boolean {
  return sourcePassage(excerpt, text) !== null;
}

/**
 * The day the model's reading of a date phrase names, counted against when the material was written: the model says what
 * "周四" or "next Monday" means, the day is counted here. `ambiguous` says why the reading cannot be taken as the due date:
 * the model's own note (two fair readings), or a relative day in a material with no time to count from.
 */
export function readDueWhen(phrase: string, when: TodoDateExpression, writtenAt: string | null | undefined, today: string): { date: string; time: string | null; ambiguous: string | null } | null {
  const received = wallClock(writtenAt);
  const reading = resolveTodoDate(when, received ?? new Date(`${today}T12:00:00`));
  if (!reading) return null;
  const ambiguous = when.ambiguity ?? (when.kind !== "date" && !received ? todoNote("todo.organize.relative-day-no-time", { phrase, date: reading.date }) : null);
  return { ...reading, ambiguous };
}


/** A message's leading timestamp dates the whole line, regardless of which words were quoted.
 * Dates in that message's body cannot replace it. Other headers, such as dated meeting titles,
 * still date the text following the stamp. */
function messageTimes(text: string): { from: number; at: string }[] {
  const times: { from: number; at: string }[] = [];
  let lineEnd = -1, datedLine = false;
  for (const { index, at } of writtenStamps(text)) {
    if (index > lineEnd) {
      const start = text.lastIndexOf("\n", index) + 1;
      const end = text.indexOf("\n", index);
      lineEnd = end < 0 ? text.length : end;
      datedLine = !normalizeForMatch(text.slice(start, index));
      if (datedLine) times.push({ from: start, at });
    }
    if (!datedLine) times.push({ from: index + 1, at });
  }
  return times;
}

/** The body available to a call is only its own piece. A cut retains the original clock and mailbox boundaries. */
interface EvidenceMaterial extends TodoOrganizeMaterial {
  readonly cut?: { readonly start: number; readonly stamps: ReturnType<typeof messageTimes>; readonly before: string; readonly after: string };
}

/** Count from the message containing the verified quote. Identical quotes may belong to different days. */
function writtenTimes(material: Pick<EvidenceMaterial, "text" | "received_at" | "cut">, phrase: string, quotes: readonly string[]): (string | null)[] {
  if (material.received_at) return [material.received_at];
  const { text, cut } = material, stamps = cut?.stamps ?? messageTimes(text), base = cut?.start ?? 0;
  if (!stamps.length || !phrase) return [null];
  const times = new Set<string | null>();
  for (const quote of quotes.length ? new Set(quotes) : [phrase]) {
    // The phrase can occur more than once even inside one multi-line quote.
    let next = 0;
    for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + quote.length)) {
      for (let offset = quote.indexOf(phrase); offset >= 0; offset = quote.indexOf(phrase, offset + phrase.length)) {
        while (next < stamps.length && stamps[next]!.from <= base + start + offset) next++;
        times.add(stamps[next - 1]?.at ?? null);
      }
    }
  }
  return [...times];
}

export function phraseWrittenAt(material: Pick<TodoOrganizeMaterial, "text" | "received_at">, phrase: string): string | null {
  const times = writtenTimes(material, phrase, []);
  return times.length === 1 ? times[0]! : null;
}

/** One model call's share of a material: the whole material, or one piece of a long one. */
export interface TodoOrganizePiece {
  /** The material's index in the batch. */
  readonly index: number;
  readonly text: string;
  /** Which piece of how many, when the material was too long for one call; absent when it goes whole. */
  readonly piece?: { readonly at: number; readonly of: number };
}

/**
 * A long material in pieces of at most `size` whole characters (a 🟢 is one character but two UTF-16 units), breaking after the last line
 * break in a piece's second half when there is one. Nothing is left out: the pieces joined are the material.
 */
function splitMaterial(text: string, size: number): string[] {
  const characters = [...text];
  const pieces: string[] = [];
  for (let start = 0; start < characters.length;) {
    let end = Math.min(start + size, characters.length);
    if (end < characters.length) {
      const breakAt = characters.lastIndexOf("\n", end - 1);
      if (breakAt >= start + size / 2) end = breakAt + 1;
    }
    pieces.push(characters.slice(start, end).join(""));
    start = end;
  }
  return pieces;
}

/**
 * Group materials so each model call carries at most TODO_ORGANIZE_PART_CHARS characters; a material longer than that is read in
 * pieces, one call each, so every character is read. A failed or blank material is left out.
 */
export function organizeParts(materials: readonly TodoOrganizeMaterial[]): TodoOrganizePiece[][] {
  const parts: TodoOrganizePiece[][] = [];
  let current: TodoOrganizePiece[] = [], size = 0;
  materials.forEach((material, index) => {
    if (material.read === "failed" || !material.text.trim()) return;
    const length = [...material.text].length;
    if (length > TODO_ORGANIZE_PART_CHARS) {
      if (current.length) { parts.push(current); current = []; size = 0; }
      const pieces = splitMaterial(material.text, TODO_ORGANIZE_PART_CHARS);
      pieces.forEach((text, at) => parts.push([{ index, text, piece: { at: at + 1, of: pieces.length } }]));
      return;
    }
    if (current.length && size + length > TODO_ORGANIZE_PART_CHARS) { parts.push(current); current = []; size = 0; }
    current.push({ index, text: material.text });
    size += length;
  });
  if (current.length) parts.push(current);
  return parts;
}

/** Pair each call with the exact text it can cite, retaining the original material numbers. A split material goes alone,
 * in order. String offsets count UTF-16 units as indexOf does, including when the split fell after an emoji or a newline. */
export function organizeCalls(materials: readonly TodoOrganizeMaterial[]) {
  let start = 0, stamps: ReturnType<typeof messageTimes> = [];
  return organizeParts(materials).map(pieces => {
    const first = pieces[0]!;
    if (!first.piece) return { pieces, evidence: materials };
    const material = materials[first.index]!;
    if (first.piece.at === 1) {
      start = 0;
      stamps = material.received_at ? [] : messageTimes(material.text);
    }
    const end = start + first.text.length, evidence: EvidenceMaterial[] = [...materials];
    // Preserve just enough context for the mailbox lookbehind and lookahead, including a domain that continues with ".x".
    const cut = { start, stamps, before: material.text.slice(Math.max(0, start - 1), start), after: material.text.slice(end, end + 2) };
    evidence[first.index] = { ...material, text: first.text, cut };
    start = end;
    return { pieces, evidence };
  });
}

export function organizePrompt(prompt_id: string, input: {
  materials: readonly TodoOrganizeMaterial[]; pieces: readonly TodoOrganizePiece[]; existing: readonly TodoItem[]; today: string; request?: string; me?: readonly string[];
}): { prompt: PromptCall; text_materials?: PluginModelRequest["text_materials"] } {
  const materials = {
    source: "todo.organize",
    today: input.today,
    me: input.me ?? [],
    materials: input.pieces.map(({ index, text, piece }) => {
      const material = input.materials[index]!;
      return { material: index + 1, title: material.title, received_at: material.received_at ?? null, ...(piece ? { piece: `${piece.at}/${piece.of}` } : {}), text };
    }),
    existing: input.existing.map(item => ({ id: item.id, title: item.title, status: item.status, due_date: item.due_date, planned_date: item.planned_date,
      waiting: item.waiting, edited_by_you: item.edited_fields })),
  };
  // Keep the person's scope and untrusted evidence distinct, including when both need the reader (S-13, decision 91).
  const request = input.request?.trim();
  const pointer = { source: materials.source, material_id: "organize-evidence" }, requestId = "organize-request";
  const scope = request ? JSON.stringify({ request }) : "";
  // Reserve the separating newline only when there is a request. Even a reference has a fenced source.
  const available = (data: string) => TODO_ORGANIZE_DATA_MAX_CHARS - (data ? data.length + 1 : 0);
  const byReference = request && fencedMaterialText(pointer).text.length > available(scope);
  const data = byReference ? JSON.stringify({ request_material_id: requestId }) : scope;
  const evidence = planPromptMaterials(materials, "Todo evidence", available(data), pointer.material_id);
  const prompt = { prompt_id, data, materials: evidence.materials };
  const text_materials = [];
  if (request && byReference) text_materials.push({ material_id: requestId, title: "Requested scope", text: request, delivery: "on-demand" as const });
  if (evidence.text_materials) text_materials.push(...evidence.text_materials);
  return text_materials.length ? { prompt, text_materials } : { prompt };
}

const escapeMailbox = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** What the cited materials say of a wait: an address one of them has word for word, and the earliest day it was written. */
function askedIn(evidence: readonly { material: number; excerpt: string }[], materials: readonly EvidenceMaterial[], address: string, today: string): { address: string | null; since: string | null } {
  const cited = evidence.map(entry => ({ material: materials[entry.material - 1]!, excerpt: entry.excerpt }));
  const days = cited.flatMap(({ material, excerpt }) => writtenTimes(material, excerpt, []))
    .flatMap(time => { const at = wallClock(time); return at ? [localDate(at)] : []; }).sort();
  // Check the boundaries of the supplied mailbox. A suffix of another local part or a prefix of a longer domain is not that address.
  const mailbox = isMailAddress(address) ? new RegExp(String.raw`(?<![a-z0-9.!#$%&'*+/=?^_\x60{|}~@-])${escapeMailbox(address)}(?![a-z0-9_@-]|\.[a-z0-9])`, "giu") : null;
  const found = mailbox && cited.some(({ material: { text, cut } }) => {
    // Only the address itself counts. A neighbor can rule out a partial address, never supply a missing letter.
    mailbox.lastIndex = cut?.before.length ?? 0;
    const end = mailbox.lastIndex + text.length;
    return mailbox.test(cut ? cut.before + text + cut.after : text) && mailbox.lastIndex <= end;
  });
  return { address: found ? address : null,
    since: days[0] && days[0] <= today ? days[0] : null };
}

const cleanText = (value: unknown): string => typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";

/**
 * Check what the materials support: a passage that is really there, a due date only when its phrase is in the
 * passage's material, known todos only, edited fields protected. A candidate whose passage is not found word for word
 * is still listed, marked unverified, for the person to judge; what cannot be checked is marked uncertain.
 */
export function organizeCandidates(reply: TodoOrganizeReply, materials: readonly TodoOrganizeMaterial[], existing: ReadonlyMap<string, TodoItem>, today: string = localDate(), visible?: ReadonlySet<number>): TodoOrganizeParse {
  const candidates: TodoCandidateDraft[] = [];
  // Every candidate, piece of evidence and note the model gave is kept: none is silently dropped for count (113-6 ③ C13).
  const names = reply.candidates.map((value, position) => value.ref?.trim() || `c${position + 1}`);
  // Two of one name are still two things to do; only what waits on that name can no longer say on which of them.
  const reserved = new Set<string>(), shared = new Set<string>();
  for (const name of names) { if (reserved.has(name)) shared.add(name); reserved.add(name); }
  for (const [position, value] of reply.candidates.entries()) {
    const { kind } = value;
    const title = cleanText(value.title);
    if (!title) continue;
    const cited = (value.evidence ?? []).flatMap(entry => {
      const material = materials[entry.material - 1], excerpt = entry.excerpt.trim();
      if (!material || !excerpt || (visible && !visible.has(entry.material))) return [];
      const original = sourcePassage(excerpt, material.text);
      return [{ material: entry.material, excerpt: original ?? excerpt, found: original !== null }];
    });
    // BP todo unverified candidates: a passage not found word for word does not drop the candidate. It is listed with what
    // the model quoted, marked unverified, and the person judges it.
    const unverified = !cited.some(entry => entry.found);
    const evidence = cited.filter(entry => unverified || entry.found).map(({ material, excerpt }) => ({ material, excerpt }));
    const uncertain = (value.uncertain ?? []).map(cleanText).filter(Boolean);
    const due = value.due ?? {};
    const phrase = due.phrase?.trim() || null;
    const when = todoDateExpression(due.when ? { ...due.when, ambiguity: due.ambiguity } : null);
    // A citation about another part of the task need not be about the deadline. Use a phrase elsewhere in the same visible text only
    // when none of the verified quotes contains the phrase (for instance, a shared deadline in a mail header).
    const dated = phrase ? cited.filter(entry => entry.found && entry.excerpt.includes(phrase)) : [];
    const sources = phrase ? [...new Set((dated.length ? dated : evidence).map(entry => entry.material))]
      .filter(number => materials[number - 1]!.text.includes(phrase)) : [];
    let dueDate = isTodoDate(due.date) ? due.date : null;
    let dueTime = isTodoTime(due.time) ? due.time : null;
    // A date the material states and the model did give, in a form no day can be read from: the person is told, whatever becomes of the rest.
    let unread = false;
    let suggested = isTodoDate(value.suggested_date) ? value.suggested_date : null;
    if (phrase && sources.length) {
      // The model's reading of the phrase decides the date, counted against the material it came from; the model's own arithmetic does not.
      // Every evidence material that uses the phrase reads it against its own time; if they disagree, it is ambiguous.
      const readings = when ? sources.flatMap(number => {
        const quotes = dated.filter(entry => entry.material === number).map(entry => entry.excerpt);
        return writtenTimes(materials[number - 1]!, phrase, quotes).map(time => readDueWhen(phrase, when, time, today));
      }).filter(reading => reading !== null) : [];
      const dates = [...new Set(readings.map(entry => entry.date))];
      const reading = dates.length > 1
        ? { ...readings.at(-1)!, ambiguous: todoNote("todo.organize.dates-differ", { phrase, dates: listArg(dates) }) }
        : readings.find(entry => entry.ambiguous) ?? readings[0] ?? null;
      if (reading?.ambiguous) {
        suggested = reading.date;
        dueDate = null;
        dueTime = null;
        uncertain.push(reading.ambiguous);
      } else if (reading) {
        dueDate = reading.date;
        dueTime = reading.time;
      } else if (due.when?.kind || (!dueDate && cleanText(due.date))) {
        unread = true;
        suggested = suggested ?? dueDate;
        dueDate = null;
        dueTime = null;
        uncertain.push(todoNote("todo.organize.day-unread", { phrase }));
      } else if (dueDate) {
        // A phrase that names no single day ("这周", "月中") does not become a due date on the model's word.
        suggested = suggested ?? dueDate;
        dueDate = null;
        dueTime = null;
        uncertain.push(todoNote("todo.organize.day-estimated", { phrase, date: suggested }));
      }
    }
    if (dueDate && !sources.length) {
      // A date the material does not state is at most a suggestion.
      suggested = suggested ?? dueDate;
      dueDate = null;
      uncertain.push(todoNote("todo.organize.due-guessed"));
    }
    const owner = value.owner;
    const ownerWho = cleanText(owner?.who); // The review card supplies the localized second person when no name is given.
    const ownerStated = owner?.stated === true;
    // The model only marks the owner as unstated; the note is said here, once, in place of the model writing its own.
    if (!ownerStated) uncertain.push(todoNote("todo.organize.owner-unstated"));
    const waiting = kind === "waiting" ? { who: cleanText(value.waiting?.who) || ownerWho, what: cleanText(value.waiting?.what) || title,
      ...askedIn(evidence, materials, value.waiting?.address?.trim() ?? "", today) } : null;
    let existingLink: TodoCandidateDraft["existing"] = null;
    const match = value.existing;
    const item = match?.id === undefined ? undefined : existing.get(match.id);
    if (match && item) {
      const changes: Record<string, string | null> = {};
      const protectedFields: { field: (typeof CHANGE_FIELDS)[number]; value: string | null }[] = [];
      for (const field of CHANGE_FIELDS) {
        // The displayed candidate and existing todo share the same material-backed date reading.
        const dueField = field === "due_date" || field === "due_time";
        if (dueField ? !dueDate : !match.changes || !(field in match.changes)) continue;
        const next = dueField ? field === "due_date" ? dueDate : dueTime : match.changes?.[field];
        // The model can leave text null. Only date and time fields accept null as an edit.
        if (next === null && (field === "title" || field === "notes")) continue;
        const valid = next === null || (field.endsWith("date") ? isTodoDate(next) : field === "due_time" ? isTodoTime(next) : typeof next === "string" && next.trim().length > 0);
        if (!valid && field === "planned_date" && cleanText(next)) { unread = true; uncertain.push(todoNote("todo.organize.day-unread", { phrase: cleanText(next) })); }
        if (!valid || JSON.stringify(item[field]) === JSON.stringify(next)) continue;
        if ((item.edited_fields as readonly string[]).includes(field)) protectedFields.push({ field, value: next as string | null });
        else changes[field] = next as string | null;
      }
      const closed = item.status === "done" || item.status === "cancelled";
      let relation: NonNullable<TodoCandidateDraft["existing"]>["relation"] = match.relation ?? "same";
      if (relation === "update" && !Object.keys(changes).length) relation = protectedFields.length ? "conflict" : "same";
      if (relation === "same" && Object.keys(changes).length) relation = "update";
      if (relation === "same" && protectedFields.length) relation = "conflict";
      // Something about it did change, only which day is not known: it is not the same thing again, which is passed over.
      if (relation === "same" && unread) relation = "update";
      if (closed && relation !== "maybe_done") relation = Object.keys(changes).length ? "reopen" : "same";
      existingLink = { item_id: item.id, title: item.title, relation, changes, protected: protectedFields, reason: cleanText(match.reason) };
    }
    let ref = names[position]!;
    if (shared.has(ref)) {
      ref += `#${position + 1}`;
      while (reserved.has(ref)) ref += "#";
      reserved.add(ref);
    }
    candidates.push({
      ref, kind, title, why: cleanText(value.why), owner: { value: ownerWho, stated: ownerStated },
      due_date: dueDate, due_time: dueDate ? dueTime : null, due_phrase: phrase,
      suggested_date: suggested, topic: cleanText(value.topic) || null,
      waiting, evidence, uncertain, depends_on: (value.depends_on ?? []).map(entry => entry.trim()).filter(entry => entry && !shared.has(entry)),
      existing: existingLink,
      ...(unverified ? { unverified: true } : {}),
    });
  }
  // Two candidates about the same existing todo (an update, and a “same” suggestion saying the same thing) are one
  // thing for the person to decide: keep the one that says what changes, and fold the other's evidence into it.
  const RANK: Record<NonNullable<TodoCandidateDraft["existing"]>["relation"], number> = { conflict: 5, update: 4, reopen: 3, maybe_done: 2, same: 1 };
  const keptFor = new Map<string, TodoCandidateDraft>(), alias = new Map<string, string>();
  const folded: TodoCandidateDraft[] = [];
  for (const candidate of candidates) {
    const itemId = candidate.existing?.item_id;
    const kept = itemId ? keptFor.get(itemId) : undefined;
    if (!itemId || !kept) { if (itemId) keptFor.set(itemId, candidate); folded.push(candidate); continue; }
    const [stronger, weaker] = RANK[candidate.existing!.relation] > RANK[kept.existing!.relation] ? [candidate, kept] : [kept, candidate];
    // A verified quote for one proposal does not verify the other proposal or its extra passages.
    const { unverified: strongerUnverified, ...strongerRest } = stronger;
    const combined: TodoCandidateDraft = { ...strongerRest, ...(strongerUnverified || weaker.unverified ? { unverified: true } : {}),
      depends_on: [...stronger.depends_on, ...weaker.depends_on],
      evidence: [...stronger.evidence, ...weaker.evidence.filter(entry => !stronger.evidence.some(own => own.material === entry.material && own.excerpt === entry.excerpt))],
      uncertain: [...new Set([...stronger.uncertain, ...weaker.uncertain])] };
    folded[folded.indexOf(kept)] = combined;
    keptFor.set(itemId, combined);
    alias.set(weaker.ref, combined.ref);
  }
  const resolve = (ref: string) => {
    while (alias.has(ref)) ref = alias.get(ref)!;
    return ref;
  };
  const known = new Set(folded.map(candidate => candidate.ref));
  const cleaned = folded.map(candidate => ({ ...candidate,
    depends_on: [...new Set(candidate.depends_on.map(resolve))].filter(ref => known.has(ref) && ref !== candidate.ref) }));
  const reference_only = reply.reference_only.flatMap(entry => {
    const summary = cleanText(entry.summary), index = entry.material;
    return summary && index >= 1 && index <= materials.length && (!visible || visible.has(index)) ? [{ summary, material: index }] : [];
  });
  return { candidates: cleaned, reference_only };
}
