import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import {isDeepStrictEqual} from 'node:util';
import type { PluginDatabase, PluginDatabaseReader, PluginDatabaseTransaction } from '@molis-ai/molis-work-contracts/platform/plugin';

const errors=defineErrorCodes('coding',{inputs_invalid:'invalid'});
export interface CodingInputs {draft:string;question_drafts:Record<string,unknown>;revision:number}
export interface CodingInputsWriteResult extends CodingInputs {previous?:CodingInputs}
export const CODING_INPUTS_SCHEMA_SQL=`
 CREATE TABLE IF NOT EXISTS coding_inputs (
  session_id TEXT PRIMARY KEY REFERENCES coding_sessions(session_id) ON DELETE CASCADE, revision INTEGER NOT NULL CHECK(revision>0),
  draft TEXT NOT NULL, questions_json TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS coding_input_versions (
  session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0)
 );
 -- Messages newer words displaced from a session's draft before they were known to have been sent. This Home's own, like
 -- coding_next_configuration: not among the synced tables, and without a foreign key, so a session row a sync restore rewrites keeps them.
 CREATE TABLE IF NOT EXISTS coding_held_messages (
  session_id TEXT NOT NULL, message_id TEXT NOT NULL, text TEXT NOT NULL, input_id TEXT, PRIMARY KEY(session_id,message_id)
 );
`;

/** `id`: the send's request id, when it had one. `input`: the identity the session's record shows that send under, once it was given one. */
export interface CodingHeldMessage { readonly id: string; readonly text: string; readonly input?: string }
type HeldChange = { readonly keep: CodingHeldMessage } | { readonly drop: string };

export function codingHeldChange(value: unknown): HeldChange | undefined {
  if (value === undefined) return undefined;
  const { keep, drop } = (value ?? {}) as { keep?: Partial<Record<keyof CodingHeldMessage, unknown>>; drop?: unknown };
  if (typeof drop === "string" && drop && keep === undefined) return { drop };
  if (drop === undefined && typeof keep?.id === "string" && keep.id && typeof keep.text === "string" && (keep.input === undefined || typeof keep.input === "string"))
    return { keep: { id: keep.id, text: keep.text, ...(keep.input === undefined ? {} : { input: keep.input }) } };
  throw errors.inputs_invalid("Invalid held message", { key: "common.error.invalid" });
}

export function validateCodingInputs(draft:unknown,questions:unknown):{draft:string;question_drafts:Record<string,unknown>}{
 if(typeof draft!=='string'||!questions||typeof questions!=='object'||Array.isArray(questions))
  throw errors.inputs_invalid("Invalid draft data", { key: "common.error.invalid" });
 let encoded:string;try{encoded=JSON.stringify(questions);}catch{throw errors.inputs_invalid("Invalid draft data", { key: "common.error.invalid" });}
 if(!isDeepStrictEqual(questions,JSON.parse(encoded)))throw errors.inputs_invalid("Invalid draft data", { key: "common.error.invalid" });
 return {draft,question_drafts:questions as Record<string,unknown>};
}

/** Missing fields stay absent until the transaction sees the latest inputs from every window. */
export function codingInputPatch(body: Record<string, unknown>) {
  const { draft, question_drafts, expected_input_revision } = body;
  if (draft === undefined && question_drafts === undefined) return null;
  return { expected: expected_input_revision, value: { draft, question_drafts } };
}

/** Saved user input has one owner and one atomic editing clock, independent of Runtime execution. */
function readInputs(db:PluginDatabaseReader,sessionId:string):CodingInputs {
 if(!db.get('SELECT session_id FROM coding_sessions WHERE session_id=?',[sessionId]))throw errors.inputs_invalid("Session not found", { key: "coding.error.session-missing" });
 const row=db.get('SELECT draft,questions_json,revision FROM coding_inputs WHERE session_id=?',[sessionId]);
 if(row)return {...validateCodingInputs(row.draft,JSON.parse(String(row.questions_json))),revision:Number(row.revision)};
 const clock=db.get('SELECT revision FROM coding_input_versions WHERE session_id=?',[sessionId]);
 return {draft:'',question_drafts:{},revision:Number(clock?.revision??0)};
}
export function writeInputsIn(tx: PluginDatabaseTransaction, sessionId: string, expected: unknown,
  patch: { draft?: unknown; question_drafts?: unknown }): CodingInputsWriteResult {
  const current = readInputs(tx, sessionId);
  if (expected !== undefined && (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0)) throw errors.inputs_invalid("Invalid draft revision", { key: "common.error.invalid" });
  const next = validateCodingInputs(patch.draft === undefined ? current.draft : patch.draft,
    patch.question_drafts === undefined ? current.question_drafts : patch.question_drafts);
  if (isDeepStrictEqual(next, { draft: current.draft, question_drafts: current.question_drafts })) return current;
  const revision = current.revision + 1;
  if (!Number.isSafeInteger(revision)) throw errors.inputs_invalid("Invalid draft revision", { key: "common.error.invalid" });
  tx.run("INSERT INTO coding_inputs VALUES (?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision,draft=excluded.draft,questions_json=excluded.questions_json",
    [sessionId, revision, next.draft, JSON.stringify(next.question_drafts)]);
  tx.run("INSERT INTO coding_input_versions VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision", [sessionId, revision]);
  return { ...next, revision, previous: current };
}

export interface CodingInputStore {
  read(sessionId: string): CodingInputs;
  /** Last-write-wins for local draft saves (D6 / S-117): advances the monotonic clock and returns the overwritten state for one-click undo. */
  write(beforeEffect: () => Promise<void>, sessionId: string, expected: unknown, patch: { draft?: unknown; question_drafts?: unknown }): Promise<CodingInputsWriteResult>;
  /** Puts words in a box nobody has written in yet, decided in the same transaction as the write. */
  begin(beforeEffect: () => Promise<void>, sessionId: string, draft: string): Promise<void>;
  /** The held messages, oldest first. Changing them leaves the draft and its clock alone. */
  held(sessionId: string): CodingHeldMessage[];
  changeHeld(beforeEffect: () => Promise<void>, sessionId: string, change: HeldChange): Promise<void>;
  /** An accepted run clears only the exact revision it started with. */
  clearIfUnchanged(beforeEffect: () => Promise<void>, sessionId: string, expected: number): Promise<boolean>;
}

export function createCodingInputs(db: PluginDatabase): CodingInputStore {
  return {
    read: sessionId => readInputs(db, sessionId),
    write: (beforeEffect, sessionId, expected, patch) => db.transaction(tx => writeInputsIn(tx, sessionId, expected, patch), { before: beforeEffect }),
    begin: (beforeEffect, sessionId, draft) => db.transaction(tx => { if (readInputs(tx, sessionId).revision === 0) writeInputsIn(tx, sessionId, 0, { draft }); }, { before: beforeEffect }),
    held: sessionId => db.all("SELECT message_id,text,input_id FROM coding_held_messages WHERE session_id=? ORDER BY rowid", [sessionId])
      .map(row => ({ id: String(row.message_id), text: String(row.text), ...(row.input_id === null ? {} : { input: String(row.input_id) }) })),
    changeHeld: (beforeEffect, sessionId, change) => db.transaction(tx => {
      if ("drop" in change) tx.run("DELETE FROM coding_held_messages WHERE session_id=? AND message_id=?", [sessionId, change.drop]);
      else tx.run("INSERT INTO coding_held_messages VALUES (?,?,?,?) ON CONFLICT(session_id,message_id) DO UPDATE SET text=excluded.text,input_id=excluded.input_id",
        [sessionId, change.keep.id, change.keep.text, change.keep.input ?? null]);
    }, { before: beforeEffect }),
    clearIfUnchanged: (beforeEffect, sessionId, expected) => db.transaction(tx => {
      const current = readInputs(tx, sessionId);
      if (!Number.isSafeInteger(expected) || expected < 0 || !Number.isSafeInteger(expected + 1)) throw errors.inputs_invalid("Invalid draft revision", { key: "common.error.invalid" });
      if (current.revision !== expected || !current.draft) return false;
      tx.run("UPDATE coding_inputs SET draft='',revision=? WHERE session_id=?", [expected + 1, sessionId]);
      tx.run("INSERT INTO coding_input_versions VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision", [sessionId, expected + 1]);
      return true;
    }, { before: beforeEffect }),
  };
}
