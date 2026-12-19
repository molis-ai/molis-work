import { createHash } from "node:crypto";
import type { QueuedInput } from "@prologue/sdk";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentExecutionReminderFacts, AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { LIVING_DOCUMENT, hostNote } from "../coordination-prompts.js";
import { supplementIdentity } from "../supplement-context.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import type { PrologueEvent } from "./prologue-stream.js";

/**
 * The platform's execution reminders for one round (62-4B-1f). They listen to what the runtime says each turn really wrote
 * (`turn-changes`: path, length, SHA-256, checkpoint) and judge only such facts, never a file's words or the task's (decision 90).
 * A reminder goes in at the tail of the round's conversation as the Host's own input (`steer`, source `app`), never into the system
 * part; its wording is a registered English prompt that says first it is the platform's.
 *
 * One turn is worked on at a time. Before each read, each write of the session's record and each note, the round is asked again
 * whether it may still act (`assertCurrent`); once it is stopping or ended, nothing more is computed, written or sent. A reminder
 * switched off is not computed at all. When the round ends, the notes it never read are taken back, so none waits for a later round.
 */
export interface ReminderPorts {
  readonly switches: AgentExecutionReminders;
  /** Throws once the round may no longer act: stopping, ended, or its caller no longer current. */
  assertCurrent(): void;
  /** The session's Host record as it is now. */
  readIndex(): Promise<SessionIndex | undefined>;
  /** Changes the session's Host record; `change` runs the round's check again right before the write. */
  updateIndex(change: (index: SessionIndex) => void): Promise<void>;
  /** Bytes of a file in the round's directory, read by the Host: a piece, the whole file's length and its SHA-256. */
  readBytes(path: string, offset: number, length: number): Promise<{ readonly bytes: Uint8Array; readonly totalBytes: number; readonly digest: string }>;
  /** The Host's note at the tail of the round's conversation; answers the id the round took it under. */
  steer(text: string, prompt: OwnedPrompt, reminder: AgentExecutionReminderFacts): Promise<string>;
  /** Takes back a note the round has not read: from the round while it runs, else from the session's queue it went back to. */
  withdraw(steerId: string): Promise<void>;
}

type TurnChanges = Extract<PrologueEvent, { type: "turn-changes" }>;
type Change = TurnChanges["changes"][number];

/** Whether any reminder of the round is on: one switched off is never computed. */
export function remindersOn(switches: AgentExecutionReminders): boolean {
  return switches.living_document.enabled;
}

export function executionReminders(ports: ReminderPorts) {
  let disposed = false;
  let work: Promise<void> = Promise.resolve();
  const sent: string[] = [];
  const current = () => {
    if (disposed) throw new Error("The round's reminders have ended");
    ports.assertCurrent();
  };

  /**
   * Whether this write only appended: the file on disk is still exactly what the write left (its digest), and its first bytes, as
   * long as the file was before, hash to what it was. The Host reads that part once (each read hashes the whole file for its
   * digest). A file that moved on since, or cannot be read, is not judged an append.
   */
  const appended = async (change: Change, before: { bytes: number; digest: string }): Promise<boolean> => {
    if (change.byteLength <= before.bytes) return false;
    current();
    const read = await ports.readBytes(change.path, 0, before.bytes).catch(() => undefined);
    if (!read || read.digest !== change.digest || read.totalBytes !== change.byteLength || read.bytes.byteLength !== before.bytes) return false;
    return createHash("sha256").update(read.bytes).digest("hex") === before.digest;
  };

  /** A file the round keeps growing only by appending is pointed out once it reaches the person's count and size; then counting starts again. */
  const livingDocument = async (change: Change) => {
    const { appends: threshold, min_bytes } = ports.switches.living_document;
    current();
    const before = (await ports.readIndex())?.living_documents?.[change.path];
    const grew = before !== undefined && await appended(change, before);
    const count = grew ? before.appends + 1 : 0;
    const due = count >= threshold && change.byteLength >= min_bytes;
    const next = { bytes: change.byteLength, digest: change.digest, appends: due ? 0 : count };
    current();
    await ports.updateIndex(index => { current(); (index.living_documents ??= {})[change.path] = next; });
    if (!due) return;
    const facts = { kind: "living-document" as const, path: change.path, bytes: change.byteLength, appends: count };
    current();
    sent.push(await ports.steer(hostNote(LIVING_DOCUMENT, { source: "living-document", path: facts.path, bytes: facts.bytes, appends: facts.appends }), LIVING_DOCUMENT, facts));
  };

  const turn = async (event: TurnChanges) => {
    for (const change of event.changes) {
      if (ports.switches.living_document.enabled) await livingDocument(change);
    }
  };

  return {
    /** Every event of the round; only what a turn wrote is looked at. */
    observe(event: PrologueEvent): void {
      if (disposed || event.type !== "turn-changes" || !remindersOn(ports.switches)) return;
      const changed = event as TurnChanges;
      if (!Array.isArray(changed.changes) || !changed.changes.length) return;
      // A turn left unfinished because the round stopped is dropped with whatever it had not done.
      work = work.then(() => turn(changed)).catch(() => undefined);
    },
    /** Settles once the turns handed over so far are worked through (or dropped). */
    idle: (): Promise<void> => work,
    /** The round ended: nothing more is computed, and the notes it never read are taken back. */
    async dispose(): Promise<void> {
      disposed = true;
      await work;
      for (const steerId of sent.splice(0)) await ports.withdraw(steerId).catch(() => undefined);
    },
  };
}

/**
 * The run view shows a platform reminder by which one it is and the Host's facts, not by the wording the model read: the Host's
 * record of the input (`SupplementContext.reminder`), joined by its key and exact text.
 */
export function projectReminder(index: Pick<SessionIndexStore, "supplement">, session: string, event: PrologueEvent): PrologueEvent {
  if (event.type !== "prompt") return event;
  const prompt = event as Extract<PrologueEvent, { type: "prompt" }>;
  if (prompt.role !== "user" || prompt.source !== "app" || !prompt.key) return event;
  const reminder = index.supplement(session, supplementIdentity(prompt.key, prompt.text))?.reminder;
  return reminder ? { ...prompt, text: "", notice: "execution-reminder", reminder: structuredClone(reminder) } : event;
}

/** The session's queue as the Host reads it here. */
interface SessionQueue {
  inputQueue(): Promise<{ readonly queued: readonly QueuedInput[] }>;
  withdrawQueuedInput(inputId: string): Promise<void>;
}

/** Why a queued input could not be taken back that still leaves the queue as it should be read: it is gone, or the session takes no change. */
const LEFT_AS_IS: ReadonlySet<string> = new Set(["SESSION_INPUT_NOT_QUEUED", "SESSION_NOT_ACTIVE"]);

/**
 * The session's queue without the platform's reminders. A reminder a round put in a model call it never got the answer to goes back
 * to the queue when that round ends (stopped, failed, or closed after the Home stopped under it); it is the platform's note to that
 * round, not the person's input, so it is taken back wherever the queue is listed or carried into a new round. It is known by the
 * Host's record of the input (`SupplementContext.reminder`, joined by its key and exact text), never by its wording (decision 90).
 * A session that takes no change (an archived conversation) keeps it, but it is still left out of what is listed or carried.
 */
export async function withoutQueuedReminders(index: Pick<SessionIndex, "supplements">, session: SessionQueue): Promise<QueuedInput[]> {
  const kept: QueuedInput[] = [];
  for (const input of (await session.inputQueue()).queued) {
    if (input.source !== "app" || !input.key || !index.supplements?.[supplementIdentity(input.key, input.text)]?.reminder) { kept.push(input); continue; }
    await session.withdrawQueuedInput(input.inputId).catch((error: unknown) => {
      if (!LEFT_AS_IS.has((error as { code?: string }).code ?? "")) throw error;
    });
  }
  return kept;
}
