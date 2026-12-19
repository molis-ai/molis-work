import { createHash } from "node:crypto";
import type { QueuedInput } from "@prologue/sdk";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentExecutionReminderFacts, AgentExecutionReminders, AgentStructureChange } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { LIVING_DOCUMENT, MACRO_REMINDER, SCOPE_REMINDER, hostNote } from "../coordination-prompts.js";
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
  /** The entries of a directory in the round's directory (`.` is its root), each by its path from there. */
  listDir(path: string): Promise<readonly { readonly path: string; readonly kind: "file" | "dir" }[]>;
  /**
   * The step the round is on now: its board cell's current handling, or the round itself while it holds none (`key`), and the
   * checkpoints that handling's writes were recorded under, as the board's own receipts say.
   */
  step(): { readonly key: string; readonly checkpoints: readonly string[] };
  /** The paths these checkpoints of the round's directory cover, from the Host's record of them. */
  checkpointPaths(ids: readonly string[]): Promise<readonly string[]>;
  /**
   * What rewinding to a checkpoint would restore, as the Host previews it: each file's digest now and before and, asked for `contents`,
   * both texts whole. The runtime refuses a preview with contents whose texts are over `MANIFEST_BYTES` together; it never cuts them.
   */
  previewRewind(checkpointId: string, contents: boolean): Promise<RewindPreview>;
  /** The Host's note at the tail of the round's conversation; answers the id the round took it under. */
  steer(text: string, prompt: OwnedPrompt, reminder: AgentExecutionReminderFacts): Promise<string>;
  /** Takes back a note the round has not read: from the round while it runs, else from the session's queue it went back to. */
  withdraw(steerId: string): Promise<void>;
}

/** The part of the Host's rewind preview read here. */
export interface RewindPreview {
  readonly files: readonly { readonly path: string; readonly current: string | undefined; readonly restored: string | undefined;
    readonly contents?: { readonly current: { readonly exists: boolean; readonly text: string }; readonly restored: { readonly exists: boolean; readonly text: string } } }[];
}

type TurnChanges = Extract<PrologueEvent, { type: "turn-changes" }>;
type Change = TurnChanges["changes"][number];

/**
 * A protective read bound of the `L5-16` kind (whole-buffer parse, `docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §4): the runtime
 * builds the JSON of both sides' texts of a previewed manifest in memory, and refuses the preview (`WORKSPACE_TOO_LARGE`) when that
 * JSON is over this many bytes. Nothing is ever cut: such a manifest is judged only on whether it existed before, and its
 * dependencies are not compared, so no reminder claims a comparison it did not make.
 */
export const MANIFEST_BYTES = 1024 * 1024;
/**
 * The files whose presence makes a directory a package or module. A list of file formats, not of words (decision 90 counts file
 * names as format), as `automation-recommender/scan.ts` keeps its own; the nearest directory holding one is a written path's module.
 * Only `package.json` is parsed (as JSON); the others count only by whether they exist.
 */
const MANIFESTS: ReadonlySet<string> = new Set(["package.json", "Cargo.toml", "pyproject.toml", "go.mod"]);
/** The dependency lists of a `package.json`, by the keys npm, pnpm and Yarn read. */
const DEPENDENCY_LISTS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
/**
 * Version protocols that point inside this workspace or at a local folder rather than at a registry: a format of the version
 * string the package managers define, read from the dependency's own entry.
 */
const LOCAL_PROTOCOLS = ["workspace:", "file:", "link:"] as const;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
const sorted = (values: Iterable<string>) => [...values].sort(compareCodeUnits);
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const json = (text: string | undefined): Record<string, unknown> | undefined => {
  if (text === undefined) return undefined;
  try { const value: unknown = JSON.parse(text); return record(value) ? value : undefined; } catch { return undefined; }
};
/** Each dependency a `package.json` lists, by name, with the version string it gives (the first list naming it). */
const dependenciesOf = (manifest: Record<string, unknown>) => {
  const named = new Map<string, unknown>();
  for (const list of DEPENDENCY_LISTS) {
    const entries = manifest[list];
    if (record(entries)) for (const [name, version] of Object.entries(entries)) if (!named.has(name)) named.set(name, version);
  }
  return named;
};
const pointsLocal = (version: unknown) => typeof version === "string" && LOCAL_PROTOCOLS.some(protocol => version.startsWith(protocol));

type TurnFile = { readonly path: string; readonly first: Change; readonly last: Change };
/** A turn's writes by file: one applied patch is one change, so a file written twice in a turn has a first and a last one. */
const filesOf = (changes: readonly Change[]): TurnFile[] => {
  const files = new Map<string, TurnFile>();
  for (const change of changes) {
    const held = files.get(change.path);
    files.set(change.path, { path: change.path, first: held?.first ?? change, last: change });
  }
  return [...files.values()];
};

/** Whether any reminder of the round is on: one switched off is never computed. */
export function remindersOn(switches: AgentExecutionReminders): boolean {
  return switches.living_document.enabled || switches.scope || switches.macro;
}

export function executionReminders(ports: ReminderPorts) {
  let disposed = false;
  let work: Promise<void> = Promise.resolve();
  const sent: string[] = [];
  const current = () => {
    if (disposed) throw new Error("The round's reminders have ended");
    ports.assertCurrent();
  };
  const stopping = () => { try { current(); return false; } catch { return true; } };
  /** One reminder's failure (a read the Host could not answer) leaves the others to go on; a round that is stopping stops them all. */
  const apart = async (work: () => Promise<void>) => {
    try { await work(); }
    catch (error) { if (stopping()) throw error; }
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

  /**
   * Which manifests each directory holds, read once per round; a directory a turn wrote a manifest in is read again. A listing that
   * failed is not kept, and the next turn asks again.
   */
  const listings = new Map<string, Promise<ReadonlySet<string> | undefined>>();
  const manifestsIn = (dir: string) => {
    let held = listings.get(dir);
    if (!held) {
      held = ports.listDir(dir).then(entries => new Set(entries.filter(entry => entry.kind === "file").map(entry => nameOf(entry.path)).filter(name => MANIFESTS.has(name))),
        () => { listings.delete(dir); return undefined; });
      listings.set(dir, held);
    }
    return held;
  };
  /**
   * A path's module: the nearest directory, its own first, that holds a manifest; none when no directory up to the root does, or when
   * a directory on the way could not be listed (the path is not put in a module further up than its own).
   */
  const moduleOf = async (path: string): Promise<string | undefined> => {
    for (let dir = parentOf(path); ; dir = parentOf(dir)) {
      current();
      const held = await manifestsIn(dir);
      if (!held) return undefined;
      if (held.size) return dir;
      if (dir === ".") return undefined;
    }
  };
  const modulesOf = async (paths: Iterable<string>) => {
    const modules = new Set<string>();
    for (const path of paths) { const module = await moduleOf(path); if (module !== undefined) modules.add(module); }
    return modules;
  };

  /**
   * The modules the current step has written in so far: begun from its earlier writes when the round takes a step up. When the Host
   * cannot say which paths those were, the step begins with this turn's writes, so nothing is reported against an unknown scope.
   */
  let step: { key: string; modules: Set<string> } | undefined;
  const stepScope = async (turn: ReadonlySet<string>) => {
    const now = ports.step();
    if (step?.key === now.key) return step;
    const earlier = now.checkpoints.filter(id => !turn.has(id));
    current();
    const paths = earlier.length ? await ports.checkpointPaths(earlier).catch((error: unknown) => { if (stopping()) throw error; return []; }) : [];
    step = { key: now.key, modules: await modulesOf(paths) };
    return step;
  };

  /** A turn that wrote outside the modules its step had kept to so far is told once; each new module joins the step's scope. */
  const scope = async (files: readonly TurnFile[]) => {
    const at = await stepScope(new Set(files.flatMap(file => [file.first.checkpointId, file.last.checkpointId])));
    const wrote = await modulesOf(files.map(file => file.path));
    const kept = sorted(at.modules), outside = sorted([...wrote].filter(module => !at.modules.has(module)));
    for (const module of wrote) at.modules.add(module);
    if (!kept.length || !outside.length) return;
    const facts = { kind: "scope" as const, step_modules: kept, new_modules: outside };
    current();
    sent.push(await ports.steer(hostNote(SCOPE_REMINDER, { source: "step-scope", step_modules: kept, new_modules: outside }), SCOPE_REMINDER, facts));
  };

  /**
   * What a manifest the turn wrote changed in the project's structure: the Host's preview of rewinding to the turn's first write of it
   * gives the file as it was before the turn; the disk must still hold what the turn's last write left. A manifest that did not exist
   * is a new package or module; a `package.json`, parsed as JSON on both sides, says which dependency names it gained or lost. Any
   * other edit, a manifest of another kind, or a `package.json` too long to read whole or not valid JSON, says nothing.
   */
  const structureOf = async (file: TurnFile): Promise<AgentStructureChange | undefined> => {
    current();
    const parsed = nameOf(file.path) === "package.json";
    // Only a package.json is compared, so only its preview needs both texts; when they are too long, whether it existed still counts.
    const first = file.first.checkpointId;
    const preview = parsed ? await ports.previewRewind(first, true).catch(() => { current(); return ports.previewRewind(first, false); })
      : await ports.previewRewind(first, false);
    const seen = preview.files.find(one => one.path === file.path);
    if (!seen || seen.current !== file.last.digest) return undefined;
    const existed = seen.contents ? seen.contents.restored.exists : seen.restored !== undefined;
    if (!existed) return { path: file.path, change: "new-module" };
    if (!parsed) return undefined;
    const before = json(seen.contents?.restored.text), after = json(seen.contents?.current.text);
    if (!before || !after) return undefined;
    const had = dependenciesOf(before), has = dependenciesOf(after);
    const added = sorted([...has.keys()].filter(name => !had.has(name))), removed = sorted([...had.keys()].filter(name => !has.has(name)));
    if (!added.length && !removed.length) return undefined;
    return { path: file.path, change: "dependencies", added, removed, local: added.filter(name => pointsLocal(has.get(name))) };
  };

  /** A turn that changed the project's structure is told once, with every such change it made. */
  const macro = async (files: readonly TurnFile[]) => {
    const found: AgentStructureChange[] = [];
    for (const file of files) {
      if (!MANIFESTS.has(nameOf(file.path))) continue;
      // One manifest the Host cannot preview leaves the others to be read.
      const one = await structureOf(file).catch((error: unknown) => { if (stopping()) throw error; return undefined; });
      if (one) found.push(one);
    }
    if (!found.length) return;
    current();
    sent.push(await ports.steer(hostNote(MACRO_REMINDER, { source: "project-structure", changes: found }), MACRO_REMINDER, { kind: "macro", changes: found }));
  };

  const turn = async (event: TurnChanges) => {
    const files = filesOf(event.changes);
    // A manifest written this turn may have made or unmade a module: its directory is read again.
    for (const file of files) if (MANIFESTS.has(nameOf(file.path))) listings.delete(parentOf(file.path));
    // Each file once, on what the turn left in it; each reminder apart from the others.
    if (ports.switches.living_document.enabled) for (const file of files) await apart(() => livingDocument(file.last));
    if (ports.switches.scope) await apart(() => scope(files));
    if (ports.switches.macro) await apart(() => macro(files));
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
