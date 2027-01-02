import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionCard, ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";

/** The plugin's id, its id within a project (the action prefix and the workbench surface), and the one object kind it owns. */
export const WORK_BRIEF_PLUGIN_ID = "1fcdcb0b-f1b8-4ae7-bed8-dc4925980bc8";
export const WORK_BRIEF_NAME = "Work Brief";
export const BRIEF_KIND = "brief";
export const WORK_BRIEF_VIEW_ID = "brief";
/** The shell presents other owners' objects in the citation, attention, changes and next-step sections. */
export const WORK_BRIEF_SLOTS = { cite: "work-brief.cite", attention: "work-brief.attention", changed: "work-brief.changed", next: "work-brief.next" } as const;
/** One artifact type for both the version menu and publication. */
export const BRIEF_ARTIFACT_TYPE_ID = "io.molis.work.work-brief.brief";

/** Identifier lengths: a format, not a cap on what a brief holds (decision 70 keeps no business limit on sentences, cites or versions). */
export const BRIEF_LIMITS = { id: 200, request_id: 200 } as const;

/** `issue`: one of the briefs written at a time the person set, each a brief of its own that later ones never change. */
export type BriefScope = "home" | "topic" | "issue";
/** Who made a version: the person, the assistant's work, or a task (an object reference the page can open). */
export type ProducedBy = { kind: "person" } | { kind: "assistant" } | { kind: "task"; subject: ActionSubject };

/**
 * A basis as it was read when the version was saved: the object, its revision and title then. It is not a second copy of the object:
 * it only answers "what did this sentence stand on". `gap` says what a later refresh found (the frozen words stay those of the last read).
 */
export interface Cite {
  subject: ActionSubject;
  owner_plugin_id: string;
  revision: string;
  title: string;
  read_at: string;
  gap?: "changed" | "gone" | "unreadable";
}
/**
 * A sentence. `supplied_by: "owner"` marks what the person said themselves: it carries no cite and never passes for something read.
 * `no_basis` marks a drafted sentence that came with no basis and no owner mark: it is kept and shown as such, never refused (WBR-03).
 */
export interface Claim { claim_id: string; text: string; cites: Cite[]; supplied_by?: "owner"; no_basis?: true; edited?: true;
  /** In an issue of a page: the heading of the part this sentence begins. */ section?: string;
  /** In an issue: it makes up for a source the issue before could not read. */ catch_up?: true }
/** How one source read at the time. `turn` comes only from this brief's own content and the comparison with the version before. */
export interface SourceRow {
  /** The plugin, or the provider id of a service of the platform. */
  plugin_id: string;
  /** The source plugin's name as its Manifest's `name_text`, with the name it had then as the fallback: it reads in the language shown. */
  name: OwnedTextRef;
  /** Public display labels captured with the source. They survive withdrawal without a new read. */
  names?: Readonly<Record<string, string>>;
  read: "ok" | "stale" | "unreadable" | "unauthorized" | "none";
  read_at?: string;
  summary?: OwnedTextRef;
  subjects: ActionSubject[];
  turn: "idle" | "moving" | "waiting" | "blocked";
}

export const READ_WORD = {
  none: "work-brief.read.none",
  ok: "work-brief.read.ok",
  stale: "work-brief.read.stale",
  unauthorized: "work-brief.read.unauthorized",
  unreadable: "work-brief.read.unreadable",
} as const satisfies Record<SourceRow["read"], string>;
/** `owner_plugin_id` is empty when the saving caller could not read the object: it is shown only to a reader who can. */
export interface AttentionItem { item_id: string; subject: ActionSubject; owner_plugin_id: string; why: string; blocked?: true }
export interface NextOption {
  option_id: string;
  text: string;
  why: string;
  subject?: ActionSubject;
  /** Saved with the subject, withheld from the page. An empty owner cannot establish a match later. */
  source_owner?: string;
  /** Only on a caller's view. The saved wording remains, but no card or handoff is offered. */
  source_unreadable?: true;
  /** `unavailable`: the drafted action was not offered, or its input did not fit, when the brief was saved; the step is kept and shown so (WBR-03). */
  act: { kind: "card"; card: ActionCard; target_owner?: string } | { kind: "assistant" } | { kind: "unavailable" };
}
export interface BriefBody { sources: SourceRow[]; claims: Claim[]; attention: AttentionItem[]; next: NextOption[] }
export const emptyBriefBody = (): BriefBody => ({ sources: [], claims: [], attention: [], next: [] });

export interface BriefFixed { version_uuid: string; ordinal: number; at: string }
export const briefFixed = (pin: PluginFixedVersion): BriefFixed => ({ version_uuid: pin.version_uuid, ordinal: pin.ordinal, at: pin.fixed_at });

/** What an issue is called by how often it comes; when exactly is its rhythm's timing. */
export const ISSUE_KINDS = ["daily", "weekly", "monthly", "quarterly", "yearly"] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];
export const ISSUE_LENGTHS = ["three", "page"] as const;
export type IssueLength = (typeof ISSUE_LENGTHS)[number];
/** The person's own content an issue may be written from, each a permission of Work Brief's that the person can have it do without, on its page. */
export const PRIVATE_READS = ["feed:read", "sessions:history", "work-records:read", "workspace:read", "connections:use"] as const;
export type PrivateRead = (typeof PRIVATE_READS)[number];
export const READ_NAME = { "feed:read": "work-brief.read.feed", "sessions:history": "work-brief.read.sessions", "work-records:read": "work-brief.read.records", "workspace:read": "work-brief.read.files", "connections:use": "work-brief.read.accounts" } as const satisfies Record<PrivateRead, string>;
/** When and how the person has issues written. It stays on this computer: on another they turn on their own. */
export interface Rhythm { rhythm_id: string; timing: RecurrenceTiming; length: IssueLength; /** The person's own words about what they want to hear of, as written; empty when they gave none. */ focus: string; enabled: boolean;
  /** Other plugins that set it, changed it or turned it on: its issues are read from only what each of them may read too. */
  for_plugins: readonly string[]; created_at: string; updated_at: string }
/** What takes a change to a rhythm back: what it was, and as the change left it. Null: it was not there. */
export type RhythmWas = Pick<Rhythm, "timing" | "length" | "focus" | "enabled" | "for_plugins">;
export interface RhythmUndo { rhythm_id: string; before: RhythmWas | null; after: RhythmWas | null }
/** What an issue lacks: a source that could not be read then (`source`), or a kind of the person's content nothing was read of (`permission`): they had that left alone, or another plugin the issue is for may not read it. `since`: from when on it has not been read. */
export type IssueGap = { source: string; name: OwnedTextRef; since: string; /** It was left alone, which is said by the kind it belongs to: still behind, and no failure. */ left?: true } | { permission: PrivateRead; since: string };
/** What an issue is about, frozen as it is written. */
export interface IssueFacts {
  rhythm_id: string; kind: IssueKind; length: IssueLength;
  /** The changes it tells of: from the end of the one before, to when its sources were read. */
  from: string; to: string;
  /** None came before it. */ first?: true;
  /** The plugins it was written for besides the person, those of its rhythm and whoever had this one written: it is read from only what each of them may read too. */ for?: readonly string[];
  /** How many times nobody was running since the one before. */ missed?: number;
  /** Nothing changed. */ quiet?: true;
  /** It came as one text with no sources to its sentences, and is kept whole. */ raw?: true;
  gaps: IssueGap[];
  /** What the one before could not read, and this one went back for. */
  behind: Extract<IssueGap, { source: string }>[];
}
/**
 * One issue being written, or one that was not. `run_id` is the id of the brief it becomes. It stays on this computer, with the conversation that
 * writes it; a written one's facts are the brief's own.
 */
export interface IssueRun {
  run_id: string; rhythm_id: string; due_at: string; asked: "due" | "now"; state: "writing" | "written" | "failed";
  /** As the reader's language has it now; it is not kept. */ title: string; facts: IssueFacts;
  work_id: string | null; problem: IssueProblem | null; started_at: string; finished_at: string | null;
}
/** Why one was not written. `model`: none is chosen, which the person can put right at once. */
export interface IssueProblem { text: OwnedTextRef; model?: true }

export interface BriefRecord {
  brief_id: string;
  project_id: string;
  scope: BriefScope;
  title: string;
  current_version: number;
  revision: number;
  created_at: string;
  updated_at: string;
  fixed: Record<string, BriefFixed>;
  /** Only an issue has it. */
  issue?: IssueFacts;
}
export interface BriefVersionHead { version: number; base_version: number | null; as_of: string; created_at: string; produced_by: ProducedBy; fixed: BriefFixed | null }
export interface BriefVersion extends BriefVersionHead, BriefBody { brief_id: string; edition_id: string }

/** A person's change to one sentence, kept until a later draft is merged with it. */
export interface BriefEdit { edit_id: string; claim_id: string; text: string | null; base_version: number; actor_id: string; at: string }
export interface ProposalConflict { claim_id: string; mine: string | null; theirs: string | null }
export interface BriefProposal { proposal_id: string; base_version: number; created_at: string; produced_by: ProducedBy; body: BriefBody; conflicts: ProposalConflict[] }
/** `unknown`: the run ended without a result this brief could record (cancelled, the page closed, the target did not confirm). The person checks at the owner's and clears it. */
export type NextMarkState = "later" | "handed" | "running" | "done" | "failed" | "stale" | "unknown";
/** Keep the called action's refusal with its card. The brief page reads the card's outcome in its own language. */
export type NextCard = ActionCard & { failure?: Pick<ActionErrorBody, "code" | "text_key" | "text_args"> };
export interface NextMark { option_id: string; state: NextMarkState; card?: NextCard; actor_id: string; at: string }

/** One line of the comparison of two versions: nothing here is stored, it is computed from the two bodies. */
export type BriefChange =
  | { kind: "source"; plugin_id: string; name: OwnedTextRef; from: SourceRow["read"] | null; to: SourceRow["read"] | null; subjects_added: number; subjects_removed: number }
  | { kind: "claim"; claim_id: string; change: "added" | "removed" | "reworded" }
  | { kind: "cite"; claim_id: string; subject: ActionSubject; change: "added" | "removed" | "changed" | "gone" | "unreadable" }
  | { kind: "attention"; subject: ActionSubject; change: "added" | "removed" };

export const briefSubjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
export const copyBriefSubject = (subject: ActionSubject): ActionSubject => ({ kind: subject.kind, id: subject.id });

/** Pair repeated references in order. One object may call for several decisions or appear twice in a sentence. */
function byOccurrence<T extends { subject: ActionSubject }>(items: readonly T[]) {
  const counts = new Map<string, number>();
  return items.map(item => {
    const key = briefSubjectKey(item.subject), count = counts.get(key) ?? 0;
    counts.set(key, count + 1);
    return [count + ":" + key, item] as const;
  });
}

/** What differs from `before` to `after`. A version with no difference is not saved by a refresh (WBR-10). */
export function compareBriefBodies(before: BriefBody | null, after: BriefBody): BriefChange[] {
  const changes: BriefChange[] = [];
  const was = new Map(before?.sources.map(row => [row.plugin_id, row]) ?? []);
  for (const row of after.sources) {
    const old = was.get(row.plugin_id); was.delete(row.plugin_id);
    const oldKeys = new Set(old?.subjects.map(briefSubjectKey) ?? []), keys = new Set(row.subjects.map(briefSubjectKey));
    const added = [...keys].filter(key => !oldKeys.has(key)).length, removed = [...oldKeys].filter(key => !keys.has(key)).length;
    if (!old || old.read !== row.read || added || removed || JSON.stringify(old.summary ?? null) !== JSON.stringify(row.summary ?? null))
      changes.push({ kind: "source", plugin_id: row.plugin_id, name: row.name, from: old?.read ?? null, to: row.read, subjects_added: added, subjects_removed: removed });
  }
  for (const old of was.values()) changes.push({ kind: "source", plugin_id: old.plugin_id, name: old.name, from: old.read, to: null, subjects_added: 0, subjects_removed: old.subjects.length });
  const claims = new Map(before?.claims.map(claim => [claim.claim_id, claim]) ?? []);
  for (const claim of after.claims) {
    const old = claims.get(claim.claim_id); claims.delete(claim.claim_id);
    if (!old) { changes.push({ kind: "claim", claim_id: claim.claim_id, change: "added" }); continue; }
    if (old.text !== claim.text) changes.push({ kind: "claim", claim_id: claim.claim_id, change: "reworded" });
    const cites = new Map(byOccurrence(old.cites));
    for (const [key, cite] of byOccurrence(claim.cites)) {
      const prior = cites.get(key); cites.delete(key);
      // A basis that reads again after a gap is a change even when the object itself stayed the same: the gap note goes.
      const change = !prior ? "added" as const : cite.gap === "gone" || cite.gap === "unreadable" ? (prior.gap === cite.gap ? null : cite.gap)
        : prior.gap || prior.revision !== cite.revision || prior.title !== cite.title ? "changed" as const : null;
      if (change) changes.push({ kind: "cite", claim_id: claim.claim_id, subject: cite.subject, change });
    }
    for (const prior of cites.values()) changes.push({ kind: "cite", claim_id: claim.claim_id, subject: prior.subject, change: "removed" });
  }
  for (const old of claims.values()) changes.push({ kind: "claim", claim_id: old.claim_id, change: "removed" });
  const waiting = new Map(byOccurrence(before?.attention ?? []));
  for (const [key, item] of byOccurrence(after.attention)) if (!waiting.delete(key)) changes.push({ kind: "attention", subject: item.subject, change: "added" });
  for (const item of waiting.values()) changes.push({ kind: "attention", subject: item.subject, change: "removed" });
  return changes;
}

/**
 * Whose turn a source is at, from this brief alone: something of it waits for the person (an attention item, blocked or not), its
 * objects came or went since the version before, or nothing. No plugin's own status word is read (contract-design §3.3).
 */
export function sourceTurn(row: Pick<SourceRow, "plugin_id" | "subjects" | "read">, attention: readonly AttentionItem[], before: SourceRow | undefined): SourceRow["turn"] {
  const mine = attention.filter(item => item.owner_plugin_id === row.plugin_id);
  if (mine.some(item => item.blocked)) return "blocked";
  if (mine.length) return "waiting";
  if (!before || row.read !== "ok") return "idle";
  const old = new Set(before.subjects.map(briefSubjectKey)), now = row.subjects.map(briefSubjectKey);
  return now.length !== old.size || now.some(key => !old.has(key)) ? "moving" : "idle";
}
