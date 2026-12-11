import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { fencedMaterials, instructed, type InstructedPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { type TodoCandidate, type TodoCandidateKind, type TodoItem, type TodoMaterialFailure } from "./contract.js";
import { isTodoDate, isTodoTime, localDate } from "./dates.js";
import { resolveTodoDate, todoDateExpression, wallClock, writtenStamps, type TodoDateExpression } from "./date-reading.js";

/**
 * A note on a candidate in Todo's words (`todo.organize.*`), in the language of the person organizing; the phrase quoted in it is the
 * material's own. Where no language is in scope, the key with its arguments, which names the same note in every language.
 */
const todoNote = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? (args ? `${key} ${JSON.stringify(args)}` : key);

/** A material as the caller hands it: text already read from its owner, with where it came from. */
export interface TodoOrganizeMaterial {
  readonly title: string;
  readonly text: string;
  readonly subject?: { readonly kind: string; readonly id: string } | null;
  readonly open?: { readonly surface: string; readonly id: string } | null;
  readonly received_at?: string | null;
  /** Set by a reader that could not read all of it. */
  readonly read?: "read" | "truncated" | "failed";
  readonly note?: string;
  /** Set by the organizer on a material whose part it could not organize. */
  readonly failure?: TodoMaterialFailure | null;
}

export type TodoCandidateDraft = Omit<TodoCandidate, "candidate_id" | "decision" | "selected"> & { readonly ref: string };

export interface TodoOrganizeParse {
  readonly candidates: TodoCandidateDraft[];
  readonly reference_only: { summary: string; material: number }[];
}

/** One model call reads at most this many characters of material; longer sets are read in parts, and a longer material in pieces. */
const TODO_ORGANIZE_PART_CHARS = 40_000;

/** Above the inline budget, the call reads the same data through its material tool. */
export const TODO_ORGANIZE_DATA_MAX_CHARS = 180_000;

const KINDS: readonly TodoCandidateKind[] = ["request", "commitment", "waiting", "suggestion"];
const RELATIONS = ["same", "update", "conflict", "maybe_done"] as const;
const CHANGE_FIELDS = ["title", "due_date", "due_time", "planned_date", "notes"] as const;

/** Letters and digits only, so a passage copied with different spacing or punctuation still matches. */
export function normalizeForMatch(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** Whether a passage really comes from the text: exactly, or at least most of its pieces in order-free form. */
export function passageFound(excerpt: string, text: string): boolean {
  const needle = normalizeForMatch(excerpt), hay = normalizeForMatch(text);
  if (needle.length < 2) return false;
  if (hay.includes(needle)) return true;
  if (needle.length < 12) return false;
  const pieces: string[] = [];
  for (let index = 0; index + 6 <= needle.length; index += 6) pieces.push(needle.slice(index, index + 6));
  return pieces.filter(piece => hay.includes(piece)).length / pieces.length >= 0.8;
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


/**
 * When the words were written: the nearest time written before the phrase (a chat line's stamp, a mail header), else the
 * material's own time, else the first date written near its top. Only times that are in the material count.
 */
export function phraseWrittenAt(material: Pick<TodoOrganizeMaterial, "text" | "received_at">, phrase: string): string | null {
  const at = material.text.indexOf(phrase);
  if (at >= 0) {
    const before = writtenStamps(material.text.slice(0, at)).at(-1);
    if (before) return before.at;
  }
  if (material.received_at) return material.received_at;
  return writtenStamps(material.text.slice(0, 400))[0]?.at ?? null;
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

export function organizePrompt(instruction: InstructionPrompt, input: {
  materials: readonly TodoOrganizeMaterial[]; pieces: readonly TodoOrganizePiece[]; existing: readonly TodoItem[]; today: string; request?: string; me?: readonly string[];
}): InstructedPrompt {
  const data = {
    today: input.today,
    me: ["你", ...(input.me ?? [])],
    materials: input.pieces.map(({ index, text, piece }) => {
      const material = input.materials[index]!;
      return { material: index + 1, title: material.title, received_at: material.received_at ?? null, ...(piece ? { piece: `${piece.at}/${piece.of}` } : {}), text };
    }),
    existing: input.existing.map(item => ({ id: item.id, title: item.title, status: item.status, due_date: item.due_date, planned_date: item.planned_date,
      waiting: item.waiting, edited_by_you: item.edited_fields })),
  };
  // The person's request is the task, before the fence; everything inside it is data under the fixed notice (S-13).
  const request = input.request?.trim() ? `用户这次的要求：${JSON.stringify(input.request.trim())}\n` : "";
  return instructed(instruction, request + fencedMaterials(data, "MATERIALS_" + crypto.randomUUID()));
}

/** The organizing JSON inside a model reply that may carry fences, notes or reasoning around it. */
export function organizeJson(raw: string): { candidates?: unknown; reference_only?: unknown } {
  const whole = raw.trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "");
  try { const value = JSON.parse(whole); if (value && typeof value === "object") return value; } catch { /* look inside */ }
  for (let start = raw.indexOf("{"); start >= 0; start = raw.indexOf("{", start + 1)) {
    let depth = 0, quoted = false, escaped = false;
    for (let index = start; index < raw.length; index += 1) {
      const char = raw[index]!;
      if (quoted) { if (escaped) escaped = false; else if (char === "\\") escaped = true; else if (char === "\"") quoted = false; continue; }
      if (char === "\"") quoted = true;
      else if (char === "{") depth += 1;
      else if (char === "}" && --depth === 0) {
        try {
          const value = JSON.parse(raw.slice(start, index + 1));
          if (value && typeof value === "object" && "candidates" in value) return value;
        } catch { /* not this one */ }
        break;
      }
    }
  }
  throw new Error("整理结果不是有效 JSON");
}

const cleanText = (value: unknown): string => typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
const text = (value: unknown, max: number): string => cutCharacters(cleanText(value), max);

/**
 * Check what the materials support: a passage that is really there, a due date only when its phrase is in the
 * passage's material, known todos only, edited fields protected. A candidate whose passage is not found word for word
 * is still listed, marked unverified, for the person to judge; what cannot be checked is marked uncertain.
 */
export function parseOrganizeOutput(raw: string, materials: readonly TodoOrganizeMaterial[], existing: ReadonlyMap<string, TodoItem>, today: string = localDate()): TodoOrganizeParse {
  const parsed = organizeJson(raw);
  const candidates: TodoCandidateDraft[] = [];
  // Every candidate, piece of evidence and note the model gave is kept: none is silently dropped for count (113-6 ③ C13).
  const rows = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const refs = new Set<string>();
  for (const [position, row] of rows.entries()) {
    if (!row || typeof row !== "object") continue;
    const value = row as Record<string, any>;
    const kind = KINDS.includes(value.kind) ? value.kind as TodoCandidateKind : null;
    const title = cleanText(value.title);
    if (!kind || !title) continue;
    const cited = (Array.isArray(value.evidence) ? value.evidence : []).flatMap((entry: any) => {
      const index = Number(entry?.material) - 1, excerpt = text(entry?.excerpt, 600);
      const material = materials[index];
      return material && excerpt ? [{ material: index + 1, excerpt, found: passageFound(excerpt, material.text) }] : [];
    });
    // BP todo unverified candidates: a passage not found word for word does not drop the candidate. It is listed with what
    // the model quoted, marked unverified, and the person judges it.
    const unverified = !cited.some((entry: { found: boolean }) => entry.found);
    const evidence = cited.filter((entry: { found: boolean }) => unverified || entry.found).map(({ material, excerpt }: { material: number; excerpt: string }) => ({ material, excerpt }));
    const uncertain = (Array.isArray(value.uncertain) ? value.uncertain : []).map((entry: unknown) => text(entry, 200)).filter(Boolean);
    const due = value.due && typeof value.due === "object" ? value.due : {};
    const phrase = text(due.phrase, 60) || null;
    const when = todoDateExpression(due.when && typeof due.when === "object" ? { ...due.when, ambiguity: due.ambiguity } : null);
    const quoted = phrase !== null && evidence.some((entry: { material: number }) => normalizeForMatch(materials[entry.material - 1]!.text).includes(normalizeForMatch(phrase)));
    let dueDate = isTodoDate(due.date) ? due.date as string : null;
    let dueTime = isTodoTime(due.time) ? due.time as string : null;
    let suggested = isTodoDate(value.suggested_date) ? value.suggested_date as string : null;
    if (phrase && quoted) {
      // The model's reading of the phrase decides the date, counted against the material it came from; the model's own arithmetic does not.
      // Every evidence material that uses the phrase reads it against its own time; if they disagree, it is ambiguous.
      const sources = [...new Set(evidence.map((entry: { material: number }) => entry.material))].map(index => materials[index - 1]!)
        .filter((material: TodoOrganizeMaterial) => normalizeForMatch(material.text).includes(normalizeForMatch(phrase)));
      const readings = when ? sources.map((material: TodoOrganizeMaterial) => readDueWhen(phrase, when, phraseWrittenAt(material, phrase), today)).filter(Boolean) as NonNullable<ReturnType<typeof readDueWhen>>[] : [];
      const dates = [...new Set(readings.map(entry => entry.date))];
      const reading = dates.length > 1
        ? { ...readings.at(-1)!, ambiguous: todoNote("todo.organize.dates-differ", { phrase, dates: dates.join(tryUiText("common.list.separator") ?? "、") }) }
        : readings[0] ?? null;
      if (reading?.ambiguous) {
        suggested = reading.date;
        dueDate = null;
        dueTime = null;
        uncertain.push(reading.ambiguous);
      } else if (reading) {
        dueDate = reading.date;
        dueTime = reading.time;
      } else if (dueDate) {
        // A phrase that names no single day ("这周", "月中") does not become a due date on the model's word.
        suggested = suggested ?? dueDate;
        dueDate = null;
        dueTime = null;
        uncertain.push(todoNote("todo.organize.day-estimated", { phrase, date: suggested }));
      }
    }
    if (dueDate && !quoted) {
      // A date the material does not state is at most a suggestion.
      suggested = suggested ?? dueDate;
      dueDate = null;
      uncertain.push(todoNote("todo.organize.due-guessed"));
    }
    const owner = value.owner && typeof value.owner === "object" ? value.owner : {};
    const ownerWho = text(owner.who, 40) || (kind === "waiting" ? "" : "你");
    const ownerStated = owner.stated === true;
    // The model only marks the owner as unstated; the note is said here, once, in place of the model writing its own.
    if (!ownerStated) uncertain.push(todoNote("todo.organize.owner-unstated"));
    const waiting = kind === "waiting" && value.waiting && typeof value.waiting === "object"
      ? { who: text(value.waiting.who, 80), what: cleanText(value.waiting.what) } : kind === "waiting" ? { who: ownerWho, what: title } : null;
    let existingLink: TodoCandidateDraft["existing"] = null;
    const match = value.existing && typeof value.existing === "object" ? value.existing : null;
    const item = match && typeof match.id === "string" ? existing.get(match.id) : undefined;
    if (item && RELATIONS.includes(match.relation)) {
      const changes: Record<string, string | null> = {};
      const protectedFields: { field: (typeof CHANGE_FIELDS)[number]; value: string | null }[] = [];
      for (const field of CHANGE_FIELDS) {
        // The displayed candidate and existing todo share the same material-backed date reading.
        const dueField = field === "due_date" || field === "due_time";
        if (dueField ? !dueDate : !match.changes || !(field in match.changes)) continue;
        const next = dueField ? field === "due_date" ? dueDate : dueTime : match.changes[field];
        const valid = next === null || (field.endsWith("date") ? isTodoDate(next) : field === "due_time" ? isTodoTime(next) : typeof next === "string" && next.trim().length > 0);
        if (!valid || JSON.stringify(item[field]) === JSON.stringify(next)) continue;
        if ((item.edited_fields as readonly string[]).includes(field)) protectedFields.push({ field, value: next as string | null });
        else changes[field] = next as string | null;
      }
      const closed = item.status === "done" || item.status === "cancelled";
      let relation = match.relation as NonNullable<TodoCandidateDraft["existing"]>["relation"];
      if (relation === "update" && !Object.keys(changes).length) relation = protectedFields.length ? "conflict" : "same";
      if (relation === "same" && Object.keys(changes).length) relation = "update";
      if (relation === "same" && protectedFields.length) relation = "conflict";
      if (closed && relation !== "maybe_done") relation = Object.keys(changes).length ? "reopen" : "same";
      existingLink = { item_id: item.id, title: item.title, relation, changes, protected: protectedFields, reason: text(match.reason, 300) };
    }
    const ref = text(value.ref, 20) || `c${position + 1}`;
    if (refs.has(ref)) continue;
    refs.add(ref);
    candidates.push({
      ref, kind, title, why: text(value.why, 500), owner: { value: ownerWho, stated: ownerStated },
      due_date: dueDate, due_time: dueDate ? dueTime : null, due_phrase: phrase,
      suggested_date: suggested, topic: text(value.topic, 80) || null,
      waiting, evidence, uncertain, depends_on: (Array.isArray(value.depends_on) ? value.depends_on : []).map((entry: unknown) => text(entry, 20)).filter(Boolean),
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
    // Unverified only while neither side has a passage found in the material.
    const { unverified: strongerUnverified, ...strongerRest } = stronger;
    const combined: TodoCandidateDraft = { ...strongerRest, ...(strongerUnverified && weaker.unverified ? { unverified: true } : {}),
      evidence: [...stronger.evidence, ...weaker.evidence.filter(entry => !stronger.evidence.some(own => own.material === entry.material && own.excerpt === entry.excerpt))],
      uncertain: [...new Set([...stronger.uncertain, ...weaker.uncertain])] };
    folded[folded.indexOf(kept)] = combined;
    keptFor.set(itemId, combined);
    alias.set(weaker.ref, combined.ref);
  }
  const known = new Set(folded.map(candidate => candidate.ref));
  const cleaned = folded.map(candidate => ({ ...candidate,
    depends_on: [...new Set(candidate.depends_on.map(ref => alias.get(ref) ?? ref))].filter(ref => known.has(ref) && ref !== candidate.ref) }));
  const reference_only = (Array.isArray(parsed.reference_only) ? parsed.reference_only : []).flatMap((entry: any) => {
    const summary = text(entry?.summary, 200), index = Number(entry?.material);
    return summary && Number.isInteger(index) && index >= 1 && index <= materials.length ? [{ summary, material: index }] : [];
  });
  return { candidates: cleaned, reference_only };
}
