import { createHash } from "node:crypto";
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
   * both texts (refused when they are over `MANIFEST_BYTES`).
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

/** How much of a file is read at once to hash its earlier bytes. */
const READ_CHUNK = 1024 * 1024;
/** How long a manifest the Host reads whole may be; a longer one is only known as edited. */
export const MANIFEST_BYTES = 1024 * 1024;
/**
 * The files whose presence makes a directory a package or module. A list of file formats, not of words (decision 90 counts file
 * names as format), as `automation-recommender/scan.ts` keeps its own; the nearest directory holding one is a written path's module.
 */
const MANIFESTS: ReadonlySet<string> = new Set(["package.json", "Cargo.toml", "pyproject.toml", "go.mod"]);
/** The dependency lists of a `package.json`, by the keys npm, pnpm and Yarn read. */
const DEPENDENCY_LISTS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
/** How deep below the folder's root sibling packages are looked for (`packages/a`, `plugins/native/b`), and at most how many folders. */
const WORKSPACE_DEPTH = 3, WORKSPACE_FOLDERS = 2_000;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
const sorted = (values: Iterable<string>) => [...values].sort(compareCodeUnits);
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const json = (text: string | undefined): Record<string, unknown> | undefined => {
  if (text === undefined) return undefined;
  try { const value: unknown = JSON.parse(text); return record(value) ? value : undefined; } catch { return undefined; }
};
const dependencyNames = (manifest: Record<string, unknown>) =>
  new Set(DEPENDENCY_LISTS.flatMap(list => record(manifest[list]) ? Object.keys(manifest[list] as Record<string, unknown>) : []));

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

  /**
   * Whether this write only appended: the file on disk is still exactly what the write left (its digest), and its first bytes, as
   * long as the file was before, hash to what it was. A file that moved on since, or cannot be read, is not judged an append.
   */
  const appended = async (change: Change, before: { bytes: number; digest: string }): Promise<boolean> => {
    if (change.byteLength <= before.bytes) return false;
    const hash = createHash("sha256");
    for (let offset = 0; offset < before.bytes;) {
      current();
      let piece: Awaited<ReturnType<ReminderPorts["readBytes"]>>;
      try { piece = await ports.readBytes(change.path, offset, Math.min(READ_CHUNK, before.bytes - offset)); }
      catch { return false; }
      if (piece.digest !== change.digest || piece.totalBytes !== change.byteLength || piece.bytes.byteLength === 0) return false;
      hash.update(piece.bytes);
      offset += piece.bytes.byteLength;
    }
    return hash.digest("hex") === before.digest;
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

  /** Which manifests each directory holds, read once per round; a directory a turn wrote a manifest in is read again. */
  const listings = new Map<string, Promise<ReadonlySet<string>>>();
  const manifestsIn = (dir: string) => {
    let held = listings.get(dir);
    if (!held) {
      held = ports.listDir(dir).then(entries => new Set(entries.filter(entry => entry.kind === "file").map(entry => nameOf(entry.path)).filter(name => MANIFESTS.has(name))),
        () => new Set<string>());
      listings.set(dir, held);
    }
    return held;
  };
  /** A path's module: the nearest directory, its own first, that holds a manifest; none when no directory up to the root does. */
  const moduleOf = async (path: string): Promise<string | undefined> => {
    for (let dir = parentOf(path); ; dir = parentOf(dir)) {
      current();
      if ((await manifestsIn(dir)).size) return dir;
      if (dir === ".") return undefined;
    }
  };
  const modulesOf = async (paths: Iterable<string>) => {
    const modules = new Set<string>();
    for (const path of paths) { const module = await moduleOf(path); if (module !== undefined) modules.add(module); }
    return modules;
  };

  /** The modules the current step has written in so far: begun from its earlier writes when the round takes a step up. */
  let step: { key: string; modules: Set<string> } | undefined;
  const stepScope = async (turn: ReadonlySet<string>) => {
    const now = ports.step();
    if (step?.key === now.key) return step;
    const earlier = now.checkpoints.filter(id => !turn.has(id));
    current();
    const modules = earlier.length ? await modulesOf(await ports.checkpointPaths(earlier)) : new Set<string>();
    step = { key: now.key, modules };
    return step;
  };

  /** A turn that wrote outside the modules its step had kept to so far is told once; each new module joins the step's scope. */
  const scope = async (changes: readonly Change[]) => {
    const at = await stepScope(new Set(changes.map(change => change.checkpointId)));
    const wrote = await modulesOf(changes.map(change => change.path));
    const kept = sorted(at.modules), outside = sorted([...wrote].filter(module => !at.modules.has(module)));
    for (const module of wrote) at.modules.add(module);
    if (!kept.length || !outside.length) return;
    const facts = { kind: "scope" as const, step_modules: kept, new_modules: outside };
    current();
    sent.push(await ports.steer(hostNote(SCOPE_REMINDER, { source: "step-scope", step_modules: kept, new_modules: outside }), SCOPE_REMINDER, facts));
  };

  /** The `name` of every package within a few folders of the root: enough to tell a dependency on a sibling from one on a registry. */
  let workspace: Promise<ReadonlySet<string>> | undefined;
  const workspaceNames = () => workspace ??= (async () => {
    const names = new Set<string>();
    let folders = [{ path: ".", depth: 0 }], seen = 0;
    while (folders.length && seen < WORKSPACE_FOLDERS) {
      const next: typeof folders = [];
      for (const folder of folders) {
        if (++seen > WORKSPACE_FOLDERS) break;
        current();
        const entries = await ports.listDir(folder.path).catch(() => []);
        for (const entry of entries) {
          const name = nameOf(entry.path);
          // Installed dependencies and hidden folders hold no package of this workspace.
          if (entry.kind === "dir" && folder.depth < WORKSPACE_DEPTH && name !== "node_modules" && !name.startsWith(".")) next.push({ path: entry.path, depth: folder.depth + 1 });
          if (entry.kind !== "file" || name !== "package.json") continue;
          current();
          const read = await ports.readBytes(entry.path, 0, MANIFEST_BYTES).catch(() => undefined);
          const named = read && read.totalBytes <= MANIFEST_BYTES ? json(new TextDecoder().decode(read.bytes))?.name : undefined;
          if (typeof named === "string" && named) names.add(named);
        }
      }
      folders = next;
    }
    return names;
  })();

  /** What a written manifest changed in the project's structure, from the Host's preview of what rewinding it would restore. */
  const structureOf = async (change: Change): Promise<AgentStructureChange | undefined> => {
    current();
    // Texts too long to read whole leave only whether the manifest existed before.
    const preview = await ports.previewRewind(change.checkpointId, true).catch(() => { current(); return ports.previewRewind(change.checkpointId, false); }).catch(() => undefined);
    const file = preview?.files.find(one => one.path === change.path);
    // A file the disk no longer holds as this write left it is not judged.
    if (!file || file.current !== change.digest) return undefined;
    const existed = file.contents ? file.contents.restored.exists : file.restored !== undefined;
    if (!existed) return { path: change.path, change: "new-module" };
    if (nameOf(change.path) !== "package.json") return { path: change.path, change: "manifest-edited" };
    const before = json(file.contents?.restored.text), after = json(file.contents?.current.text);
    if (!before || !after) return { path: change.path, change: "manifest-edited" };
    const had = dependencyNames(before), has = dependencyNames(after);
    const added = sorted([...has].filter(name => !had.has(name))), removed = sorted([...had].filter(name => !has.has(name)));
    if (!added.length && !removed.length) return undefined;
    const siblings = added.length ? await workspaceNames() : new Set<string>();
    return { path: change.path, change: "dependencies", added, removed, workspace: added.filter(name => siblings.has(name)) };
  };

  /** A turn that changed the project's structure is told once, with every such change it made. */
  const macro = async (changes: readonly Change[]) => {
    const found: AgentStructureChange[] = [];
    for (const change of changes) {
      if (!MANIFESTS.has(nameOf(change.path))) continue;
      const one = await structureOf(change);
      if (one) found.push(one);
    }
    if (!found.length) return;
    current();
    sent.push(await ports.steer(hostNote(MACRO_REMINDER, { source: "project-structure", changes: found }), MACRO_REMINDER, { kind: "macro", changes: found }));
  };

  const turn = async (event: TurnChanges) => {
    // A manifest written this turn may have made or unmade a module: its directory is read again.
    for (const change of event.changes) if (MANIFESTS.has(nameOf(change.path))) listings.delete(parentOf(change.path));
    if (ports.switches.living_document.enabled) for (const change of event.changes) await livingDocument(change);
    if (ports.switches.scope) await scope(event.changes);
    if (ports.switches.macro) await macro(event.changes);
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
