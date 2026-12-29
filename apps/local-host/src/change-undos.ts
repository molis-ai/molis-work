import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type ActionReference, type ActionView, declaredUndo, type ExactActionReference, isIrreversible } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionStep, AgentCapabilityWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantUndoable } from "@molis-ai/molis-work-contracts/services/assistant";
import type { HomeTables, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { assistantErrors, savedFailure, type SavedFailure } from "./assistant/assistant-errors.js";
import type { CapabilityStepReader } from "./action-words.js";

/**
 * Changes an AI made without asking, because the person can take them back: one rule for which those are, one record of how each is undone, and one
 * way to undo it, for the Assistant and for every plugin's AI. A record belongs to a conversation: the Assistant's work, or a plugin's session.
 */
export const CHANGE_UNDOS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS change_undos (
    undo_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, conversation_id TEXT NOT NULL, project_id TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS change_undos_by_conversation ON change_undos(actor_id, conversation_id);`,
  forgetProject: { id: "change-undos", label: null, forget: (db, projectId) => { db.prepare("DELETE FROM change_undos WHERE project_id = ?").run(projectId); } },
};

type HomeDatabase = ReturnType<typeof openHomeBlockDatabase>;

/** A change that can be taken back: what the person sees, and the exact undo to run. */
export interface ChangeUndo extends AssistantUndoable {
  action: ExactActionReference;
  /** Only the display declaration, never the action's schemas or arguments. */
  words?: AgentCapabilityWords;
  reference: ExactActionReference;
  input: Record<string, unknown>;
  failure?: SavedFailure;
  /** The step that made it, for a conversation shown by its steps, and the title of what it was done to, where its answer has one. */
  step?: AgentActionStep;
  what?: string;
  /** The conversation the person took it back in, where that is another than the one that made it: a sub-task's change is shown above it. */
  shown_in?: string;
  /** The conversations whose next round was told, once undone. */
  told?: string[];
}

/** Whose conversation it is, and the project whose removal takes its records along. */
export interface UndoPlace { readonly actor_id: string; readonly conversation_id: string; readonly project_id: string }

export const readUndos = (db: HomeDatabase, { actor_id, conversation_id }: Omit<UndoPlace, "project_id">): ChangeUndo[] =>
  db.prepare("SELECT body FROM change_undos WHERE actor_id=? AND conversation_id=? ORDER BY rowid").all(actor_id, conversation_id).map(row => JSON.parse(String(row.body)) as ChangeUndo);

export function writeUndo(db: HomeDatabase, { actor_id, conversation_id, project_id }: UndoPlace, undo: ChangeUndo): void {
  db.prepare("INSERT INTO change_undos(undo_id,actor_id,conversation_id,project_id,body) VALUES (?,?,?,?,?) ON CONFLICT(undo_id) DO UPDATE SET body=excluded.body")
    .run(undo.undo_id, actor_id, conversation_id, project_id, JSON.stringify(undo));
}

export const dropUndo = (db: HomeDatabase, { actor_id, conversation_id }: Omit<UndoPlace, "project_id">, undoId: string): boolean =>
  Boolean(db.prepare("DELETE FROM change_undos WHERE actor_id=? AND conversation_id=? AND undo_id=?").run(actor_id, conversation_id, undoId).changes);

/** Every record a conversation is to be told of: its own, and those the person took back there. */
export const undosToTell = (db: HomeDatabase, { actor_id, conversation_id }: Omit<UndoPlace, "project_id">): ChangeUndo[] =>
  db.prepare("SELECT body FROM change_undos WHERE actor_id=? AND (conversation_id=? OR json_extract(body,'$.shown_in')=?) ORDER BY rowid").all(actor_id, conversation_id, conversation_id).map(row => JSON.parse(String(row.body)) as ChangeUndo);

/** What a round that has started was told is not told again there. */
export function undosTold(db: HomeDatabase, { actor_id, conversation_id }: Omit<UndoPlace, "project_id">, ids: readonly string[]): void {
  for (const undo of undosToTell(db, { actor_id, conversation_id })) if (ids.includes(undo.undo_id) && undo.state === "undone")
    db.prepare("UPDATE change_undos SET body=? WHERE actor_id=? AND undo_id=?").run(JSON.stringify({ ...undo, told: [...undo.told ?? [], conversation_id] }), actor_id, undo.undo_id);
}
/** With the conversation itself. */
export const dropUndos = (db: HomeDatabase, conversationId: string): void => { db.prepare("DELETE FROM change_undos WHERE conversation_id = ?").run(conversationId); };

export const actionKey = (ref: Pick<ActionReference, "capability_id" | "provider_id">) => JSON.stringify([ref.capability_id, ref.provider_id ?? ""]);

/**
 * Whether a change may run without the person's confirmation: it declares how it is undone, that undo is offered here
 * now, and the person has not asked to confirm it each time. What cannot be taken back never does, nor what runs a program: that did more than its undo knows of.
 * The undo is held to no less: it runs on a press alone.
 */
export function directEligible(view: ActionView, offered: readonly ActionView[], confirmAlways: ReadonlySet<string>): boolean {
  const undo = view.action.undo;
  if (!undo || view.operation !== "command" || view.action.effect === "exec" || isIrreversible(view.action.effect)) return false;
  if (confirmAlways.has(actionKey(actionReferenceOf(view)))) return false;
  return offered.some(row => row.capability_id === undo.capability_id && row.provider.provider_id === view.provider.provider_id && row.availability.available && undoesHere(row));
}
/** An undo that changes something here and nothing else: it sends nothing out, deletes nothing for good and runs no program. */
export const undoesHere = ({ action: { effect } }: Pick<ActionView, "action">): boolean => effect !== "exec" && !isIrreversible(effect);

/** The change as its record names it: the action, and its title as the person reads it. */
export function changeIdentity(view: Omit<ActionView, "availability">) {
  return {
    action: { provider_id: view.provider.provider_id, capability_id: view.capability_id },
    title: `${view.provider.title} · ${view.action.title}`,
  };
}

/** The record of a change that declares how it is undone, with the exact input its output gives; none for any other. */
export function undoOf(view: ActionView, output: unknown, now: Date, more: Partial<Pick<ChangeUndo, "made" | "step" | "what">> = {}): ChangeUndo | null {
  const undo = declaredUndo(view, output);
  if (!undo) return null;
  const { action: { title, title_text }, provider: { provider_id, kind, title: provider, title_text: name, title_args, text_prefix, plugin_id } } = view;
  const words = kind === "system" || title_text || name
    ? { title, title_text, provider: { provider_id, kind, title: provider, title_text: name, title_args, text_prefix, plugin_id } } : undefined;
  return { undo_id: randomUUID(), ...changeIdentity(view), ...(words && { words }), state: "available", created_at: now.toISOString(), ...more, ...undo };
}

/**
 * A change that is exactly one of the offered undos (seen: asked to drop a document it made, the round discarded it itself) spends that undo:
 * nobody is offered a take-back that can only fail.
 */
export function spentUndos(undos: readonly ChangeUndo[], view: ActionView, input: unknown, now: Date): ChangeUndo[] {
  const given = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  return undos.filter(({ state, reference, input: exact }) => state !== "undone" && reference.capability_id === view.capability_id && reference.provider_id === view.provider.provider_id
    && Object.entries(exact).every(([field, value]) => isDeepStrictEqual(given[field], value))).map(undo => undone(undo, now));
}

const undone = (undo: ChangeUndo, now: Date, detail?: string): ChangeUndo => ({ ...undo, state: "undone", failure: undefined, undone_at: now.toISOString(), detail });

type Titles = CapabilityStepReader["titles"];
function undoTitle({ action, words, title }: ChangeUndo, titles?: Titles): string {
  if (!words || !titles) return title;
  const named = titles(action.capability_id, words);
  return `${named.provider.title} · ${named.title}`;
}

/** What the person sees of a record: none of how it is undone. */
export function undoView(undo: ChangeUndo, say: (failure: SavedFailure) => string, titles?: Titles): AssistantUndoable {
  const { action: _action, words: _words, reference, input: _input, told: _told, failure, step: _step, what: _what, shown_in: _shown, ...view } = undo;
  return { ...view, title: undoTitle(undo, titles), capability_id: reference.capability_id, ...(failure ? { detail: say(failure) } : {}) };
}

export interface UndoRecord { read(): ChangeUndo | undefined; save(undo: ChangeUndo): void; titles?: Titles }

/** The person takes a change back: the owner's own undo, run once as the person's choice. */
export class TakingBack {
  readonly #running = new Map<string, Promise<void>>();
  constructor(private readonly now: () => Date) {}

  /**
   * Asked again while the owner's undo runs (another tab, a retry), it gets that one's outcome and sends nothing. `open` gets the person's own actions,
   * and what that is refused for leaves the record as it is; what it answers sends the undo, and says what the owner said of it, if the person is to read that.
   */
  take(undoId: string, record: UndoRecord, open: () => Promise<(undo: ChangeUndo) => Promise<string | undefined>>, assertCurrent?: () => void): Promise<void> {
    const kept = record.read();
    const unavailable = () => assistantErrors.invalid("No undo record for this change", { key: "workbench.assistant.error.no-undo" });
    if (!kept) return Promise.reject(unavailable());
    if (kept.state === "undone") return Promise.reject(assistantErrors.state("Change already undone", { key: "workbench.assistant.error.undone" }));
    // Claimed before anything is sent.
    const claimed = this.#running.get(undoId);
    if (claimed) return claimed;
    const running = (async () => {
      const run = await open();
      // Opening the person's action can take time. The round may have made this exact change or the work may have gone.
      const spent = () => {
        const current = record.read();
        if (current?.state === "undone") return true;
        if (!isDeepStrictEqual(current, kept)) throw unavailable();
        return false;
      };
      if (spent()) return;
      assertCurrent?.();
      let detail: string | undefined;
      try { detail = await run(kept); } catch (error) {
        assertCurrent?.();
        // Spent meanwhile (the round made that very change itself): it is undone, whatever the owner said to this call.
        if (spent()) return;
        record.save({ ...kept, state: "failed", failure: savedFailure(error) });
        throw assistantErrors.failed("Undo action failed", { key: "workbench.assistant.error.undo-failed", args: { title: undoTitle(kept, record.titles) } });
      }
      // Keep a committed undo even after a disconnect, but never replace an earlier receipt or repeat its notice.
      if (!spent()) record.save(undone(kept, this.now(), detail));
    })();
    this.#running.set(undoId, running);
    return running.finally(() => { if (this.#running.get(undoId) === running) this.#running.delete(undoId); });
  }
}

/** Changes taken back since the last round, as the next one is told of them. */
export const undoneSince = (undos: readonly ChangeUndo[], conversationId: string) => undos.filter(({ state, told }) => state === "undone" && !told?.includes(conversationId));
export const undoneText = (undos: readonly ChangeUndo[]): string => JSON.stringify(undos.map(({ action, what, undone_at }) => ({ action, ...(what ? { what } : {}), undone_at })));
/** The title both the Assistant's rounds and a plugin's are told of them under. */
export const UNDONE_TITLE = "Changes undone by the person";
