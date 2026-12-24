import { createHash } from "node:crypto";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  ACTION_ERROR_TEXT_KEYS,
  ActionError,
  defineErrorCodes,
  isSharedRefusalTextKey,
  type ActionCallContext,
  type ActionClient,
  type ActionSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  KNOWLEDGE_ROUND_READ_CHARS,
  knowledgeRefFromDigestHex,
  knowledgeSubjectHashInput,
  type KnowledgeCardStorePort,
  type KnowledgePieceName,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

/**
 * Who asks (`caller`: the project, the round's fill, the receipt), whose authority sources are read with when it differs
 * (`reader`: a Plugin holding `knowledge:read` reads the project's knowledge as indexing does, with the project owner's),
 * whose authority workspace files are read with (`workspace`: always the caller, S-41), and `beforeEffect` to recheck that
 * the call is still current right before a receipt is written.
 */
export interface KnowledgeAccess {
  client: ActionClient;
  caller: ActionCallContext;
  reader?: ActionCallContext;
  workspace?: ActionCallContext;
  beforeEffect?: () => Promise<void>;
}

/** The authority sources are read and searched with. */
export const knowledgeReader = (access: KnowledgeAccess): ActionCallContext => access.reader ?? access.caller;

export const sameSubject = (a: ActionSubject, b: ActionSubject): boolean => a.kind === b.kind && a.id === b.id;
export const subjectKey = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
export const uniqueSubjects = (subjects: readonly ActionSubject[]): ActionSubject[] =>
  [...new Map(subjects.map(subject => [subjectKey(subject), subject])).values()];

export const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

export function throwIfAborted(access: KnowledgeAccess, error?: unknown): void {
  access.caller.signal?.throwIfAborted();
  access.reader?.signal?.throwIfAborted();
  if (isAbortError(error)) throw error;
}

export const knowledgeErrors = defineErrorCodes("knowledge", {
  invalid: "invalid", scope: "forbidden", anchor_unknown: "invalid", unreadable: "unavailable", excluded: "forbidden", unknown: "not_found", revision_changed: "conflict", answer_invalid: "upstream",
});
export type KnowledgeErrorCode = `knowledge.${keyof typeof knowledgeErrors}`;

/** The caller's own project; knowledge has no personal or cross-project scope. */
export function requireProject(caller: ActionCallContext, message: string): string {
  if (!caller.project_id) throw knowledgeErrors.scope(message, { key: "workbench.knowledge.error.project-required" });
  return caller.project_id;
}

/**
 * Work with nobody there (S-unattended-work) reads neither the project's folders nor what an owner gives the person alone. It is told so, and waits for
 * their press: never "there is nothing", and never a setting that would not help.
 */
const APART_KEY = "workbench.unattended.error.apart";
export const isAlone = ({ caller }: KnowledgeAccess): boolean => caller.principal?.kind === "workflow";
export const apartFromPerson = (): ActionError => new ActionError("actions.forbidden", "Work with nobody there cannot read this", { text_key: APART_KEY, recovery: "ask_person" });
export const isApart = (error: unknown): boolean => error instanceof ActionError && error.text_key === APART_KEY;

type Failure = Pick<ActionError, "code" | "text_key" | "text_args">;

/** No source text or filesystem diagnostics go into a card or a partial read. */
export function knowledgeFailure(error: unknown): Failure {
  if (!(error instanceof ActionError)) return { code: "knowledge.unreadable", text_key: "workbench.knowledge.error.unreadable" };
  if (!error.text_key) return { code: error.code, text_key: ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)] };
  return { code: error.code, text_key: error.text_key, text_args: error.text_args };
}

export function failureReason(failure: Failure): string {
  // A source's private words cannot be attributed to an owner from a card alone.
  if (failure.text_key && (isSharedRefusalTextKey(failure.text_key) || failure.text_key.startsWith("workbench.knowledge.error.")
    || failure.text_key === "workbench.native-files.file-no-longer-exists")) {
    return tryUiText(failure.text_key, failure.text_args) ?? failure.code;
  }
  return tryUiText("workbench.knowledge.error.unreadable") ?? failure.code;
}

export const reasonOf = (error: unknown): string => failureReason(knowledgeFailure(error));

/**
 * A piece's ref (specs/project-knowledge §6.4, PMAT-39): `k` and the first seven hex digits of its subject's hash. Workspace files
 * are named by their path and have none.
 */
export function knowledgeRef(subject: ActionSubject): string;
export function knowledgeRef(subject: ActionSubject, workspace: "allow"): string | null;
export function knowledgeRef(subject: ActionSubject, workspace?: "allow"): string | null {
  if (workspace && subject.kind === WORKSPACE_FILE_SUBJECT_KIND) return null;
  return knowledgeRefFromDigestHex(createHash("sha256").update(knowledgeSubjectHashInput(subject)).digest("hex"));
}

/** The pieces a call names, each by its subject or its ref; a ref is looked up among the project's cards. */
export function namedSubjects(cards: Pick<KnowledgeCardStorePort, "list">, project: string, named: readonly KnowledgePieceName[] = []): ActionSubject[] {
  let byRef: Map<string, ActionSubject> | null = null;
  return named.map(name => {
    if (typeof name !== "string") return name;
    byRef ??= new Map(cards.list(project).map(card => [knowledgeRef(card.subject), card.subject]));
    const subject = byRef.get(name.trim().toLowerCase());
    if (!subject) throw knowledgeErrors.unknown("Unknown knowledge reference, use the exact catalog reference", { key: "workbench.knowledge.error.missing" });
    return subject;
  });
}

/** The one piece a call names, by its subject or its ref. */
export const namedSubject = (cards: Pick<KnowledgeCardStorePort, "list">, project: string, name: KnowledgePieceName): ActionSubject =>
  namedSubjects(cards, project, [name])[0]!;

const KEEP_MS = 2 * 60 * 60_000;
const KEEP_ROUNDS = 2_000;

/**
 * How much original text each round has had (spec §7, PMAT-11), by the Host's number for the round (`call_id`). Rounds are
 * forgotten two hours after they last read, or oldest first past 2000 at once.
 */
export class RoundBudget {
  private readonly used = new Map<string, { chars: number; at: number }>();

  constructor(private readonly limit = KNOWLEDGE_ROUND_READ_CHARS, private readonly now: () => number = Date.now) {}

  /** What a round may still get; null for a call that is not part of a round. */
  left(round: string | undefined): number | null {
    if (!round) return null;
    return Math.max(0, this.limit - (this.used.get(round)?.chars ?? 0));
  }

  spend(round: string | undefined, chars: number): void {
    if (!round || chars <= 0) return;
    const at = this.now();
    const entry = this.used.get(round);
    this.used.delete(round);
    this.used.set(round, { chars: (entry?.chars ?? 0) + chars, at });
    for (const [key, value] of this.used) {
      if (this.used.size <= KEEP_ROUNDS && at - value.at < KEEP_MS) break;
      this.used.delete(key);
    }
  }
}

/**
 * The round a call counts against: an agent's, an MCP client's or a workflow's operation. Calls by the person or a plugin's own
 * code count against no round. The audience comes from the Host, never from the input.
 */
export const roundOf = (caller: ActionCallContext): string | undefined =>
  caller.audience === "user" || caller.audience === "plugin" ? undefined : caller.call_id;
