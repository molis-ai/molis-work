import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_TOOLS, externalTool, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { sessionsErrors as errors, type ExternalSessionHistoryInput, type ExternalSessionHistoryOutput } from "@molis-ai/molis-work-contracts/services/sessions";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { directoryKeyForPath, evaluateDerivedDirectory } from "./attribution.js";
import { getSessionAdapter } from "./adapters/index.js";
import { controlFailed, openElsewhere, type HowToSend, type RunOutcome, type SessionControl } from "./control.js";
import type { SessionsPorts } from "./ports.js";
import { filedProject, isSessionInScopeWithMaps, isSourceCurrentlyAllowed, nowDate, resolveDerivedSnapshot, resolveLocalToolRoot, scopeMapOf, type SessionsCaller } from "./runtime-view.js";
import { sourceContext } from "./session-queries.js";
import type { SessionsStore } from "./store.js";

/** How a tool's turn was over: through, stopped, or not gone on with, and why. */
export type SessionHandEnd = { readonly as: "done" | "stopped" } | { readonly as: "failed"; readonly why: unknown };

interface Told { readonly session_key: string; readonly message_id: string; readonly text: string }

/** How long a tool that was found, or was not, is taken for so in a list. */
const LOOKS_AGAIN_MS = 5 * 60_000;

/** Everything before it. The sessions read here were made for one piece of work, so all of one is little. */
const FROM_THE_START = new Date(0).toISOString();

/**
 * What the platform has a tool on this computer do for an Agent, after the person's yes (S-sessions-control-person, S-agent-handover): it begins a
 * session of its own for that, and that one alone is told more, stopped or read back here. No action leads to it, so no Agent, plugin or outside
 * client reaches it: the Host calls it as the person, for what they let happen. A session the person has in the tool is never among them.
 */
export class SessionHands {
  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly control: SessionControl,
    private readonly file: (session_key: string, project_id: string, caller: SessionsCaller) => Promise<unknown>,
    private readonly history: (input: ExternalSessionHistoryInput, caller: SessionsCaller) => Promise<ExternalSessionHistoryOutput>) {}

  /** The tools that can begin work in one of these folders now: Molis can start them, they are on this computer, and the person lets their sessions there be read. */
  async takes(directories: readonly string[]): Promise<Array<{ readonly entry_id: ExternalToolId; readonly display_name: string; readonly directories: readonly string[] }>> {
    const readable = await this.ports.projects.read(snapshot => {
      const { dirMap, workspaces } = resolveDerivedSnapshot(snapshot, this.store, this.ports), scopes = scopeMapOf(this.store.decisions.readScopes());
      return EXTERNAL_TOOLS.flatMap(tool => {
        if (tool.surface === "cloud" || !this.control.startsNew(tool.id)) return [];
        const { locationKey: location_key } = resolveLocalToolRoot(tool, this.ports);
        const inScope = directories.filter(directory_path => isSessionInScopeWithMaps({ ...NEW, entry_id: tool.id, location_key, directory_path }, scopes, dirMap, workspaces, this.ports));
        return inScope.length ? [{ entry_id: tool.id, display_name: tool.display_name, directories: inScope }] : [];
      });
    });
    const here = await Promise.all(readable.map(one => this.here(one.entry_id, one.directories[0]!)));
    return readable.filter((_, at) => here[at]);
  }

  /** Whether the tool is on this computer. Finding out starts it for a moment, and every round's list asks: a tool that is started is looked for anew. */
  private here(entry_id: ExternalToolId, directory: string): Promise<boolean> {
    const known = this.found.get(entry_id), now = nowDate(this.ports).getTime();
    if (known && now - known.at < LOOKS_AGAIN_MS) return known.here;
    const here = this.ports.control!.ready(entry_id, directory, AbortSignal.any([])).then(failure => failure !== "tool_missing", () => false);
    this.found.set(entry_id, { at: now, here });
    return here;
  }
  private readonly found = new Map<ExternalToolId, { readonly at: number; readonly here: Promise<boolean> }>();

  /** The person's leave to read the tool's sessions still stands as it was. Asked in the tick something is sent. */
  standing(entry_id: ExternalToolId): () => void {
    const tool = externalTool(entry_id)!, { locationKey } = resolveLocalToolRoot(tool, this.ports), read = () => this.store.decisions.getReadScope(entry_id, locationKey) ?? undefined, before = read();
    const check = () => {
      const now = read();
      if (!isSourceCurrentlyAllowed(now, tool, this.ports) || now!.revision !== before?.revision) throw errors.not_allowed("The tool's sessions may not be read any more", { key: "workbench.sessions.error.not-allowed" });
    };
    check();
    return check;
  }

  /** The tool begins in that folder with this message, in a session filed with the project the work is for. `made` hears its key before anything is sent to it. */
  async begin({ entry_id, directory, project_id, message_id, text, title }: { readonly entry_id: ExternalToolId; readonly directory: string; readonly project_id: string; readonly message_id: string; readonly text: string; readonly title: string },
    made: (session_key: string) => Promise<void>, assertCurrent: () => void, caller: SessionsCaller): Promise<{ readonly over: Promise<SessionHandEnd> }> {
    const place = await this.place(directory), standing = this.standing(entry_id), check = () => { standing(); assertCurrent(); };
    let over: Promise<RunOutcome> | undefined;
    const begun = await this.control.begin({ entry_id, message_id, text, title, place: { directory_path: place, directory_key: directoryKeyForPath(place) },
      may: async () => { check(); return (await this.takes([directory])).some(one => one.entry_id === entry_id); },
      sent: ends => { over = ends; },
      made: async session_key => {
        const session = this.store.getSession(session_key);
        // A folder that several projects have says nothing of which one this is for.
        if (session && await filedProject(session, this.store, this.ports) !== project_id) await this.file(session_key, project_id, caller);
        await made(session_key);
        check();
      } });
    if (!("session_key" in begun)) throw begun.failure ? controlFailed(begun.failure) : errors.control_unavailable("The tool did not take the work", { key: "workbench.sessions.error.control-tool-failed" });
    return { over: over!.then(endOf) };
  }

  /** The session's next turn. */
  async more(input: Told, assertCurrent: () => void, caller: SessionsCaller): Promise<{ readonly over: Promise<SessionHandEnd> }> {
    let over: Promise<RunOutcome> | undefined;
    await this.tell(input, assertCurrent, caller, { sent: ends => { over = ends; } });
    return { over: over!.then(endOf) };
  }

  /** Added to the turn it is at. False when it is at none any more: nothing is started for it. */
  async add(input: Told, assertCurrent: () => void, caller: SessionsCaller): Promise<boolean> {
    try { await this.tell(input, assertCurrent, caller, { joins: true }); return true; }
    catch (error) { if (error instanceof ActionError && error.code === "sessions.control_changed") return false; throw error; }
  }

  private tell({ session_key, message_id, text }: Told, assertCurrent: () => void, caller: SessionsCaller, how: HowToSend): Promise<unknown> {
    const session = this.store.getSession(session_key), standing = session && this.standing(session.entry_id);
    return this.control.send({ session_key, message_id, text }, { ...caller, assert_authority_current: () => { standing?.(); assertCurrent(); } }, how);
  }

  /** What the tool said last after that message, and whether it was through with it, by its own record. `others`: the messages that began other turns, whose answers are not this one's. */
  async read(session_key: string, message_id: string, others: readonly string[], caller: SessionsCaller): Promise<{ readonly text?: string; readonly over: boolean }> {
    const { session } = await this.control.checked(session_key, caller), adapter = getSessionAdapter(session.entry_id);
    if (!adapter?.readNews) throw errors.source_unsupported("The tool's record cannot be followed", { key: "workbench.sessions.error.history-unsupported" });
    const { added, over } = await adapter.readNews(await sourceContext(session, this.store, this.ports), session.native_id, { since: FROM_THE_START }, caller.signal ?? AbortSignal.any([]));
    const at = added.findIndex(entry => entry.message_id === message_id);
    if (at < 0) throw errors.not_found("The message is not in the tool's record", { key: "workbench.sessions.error.outside-scope" });
    const after = added.slice(at + 1), next = after.findIndex(entry => entry.message_id !== null && others.includes(entry.message_id)), later = next < 0 ? after : after.slice(0, next), last = later.filter(({ role }) => role === "tool").at(-1);
    if (!last) return { over: false };
    const said = (await this.history({ session_key, from: { around: last.position }, limit: 1 }, caller)).entries.find(({ position }) => position === last.position);
    // It goes to the Agent that handed the work out: keys that stand in it do not (S-sessions-person-decides).
    return { ...(said?.text ? { text: redactSecrets(said.text) } : {}), over: next >= 0 || over === true };
  }

  end(session_key: string): void { this.control.end(session_key); }
  asks(session_key: string): boolean { return this.control.asks(session_key); }
  watch(changed: (session_key: string) => void): () => void { return this.control.onMoved(changed); }

  /** The folder as it is on disk, kept as a place sessions are in, so the new one is filed like any that was found there. */
  private async place(directory: string): Promise<string> {
    const identity = this.ports.directories.identify(directory);
    if (!identity) throw controlFailed("folder_missing");
    await this.ports.projects.read(snapshot => {
      const { workspaces, dirDigest } = resolveDerivedSnapshot(snapshot, this.store, this.ports);
      this.store.upsertDirectory({ directory_key: directoryKeyForPath(identity.real_path), path: identity.real_path, kind: "session", identity, derived: evaluateDerivedDirectory(identity, workspaces), directory_digest: dirDigest });
    });
    return identity.real_path;
  }
}

/** A session that is not there yet, as far as what is asked of its place. */
const NEW = { session_key: "", native_id: "", seen_via: [], title: null, directory_key: null, activity: "unknown", return_target: null, reported_project_id: null, last_activity_at: FROM_THE_START, forked_from: null, gone_at: null } as const satisfies Partial<Parameters<typeof isSessionInScopeWithMaps>[0]>;

const endOf = (outcome: RunOutcome): SessionHandEnd => outcome === "done" || outcome === "stopped" ? { as: outcome } : { as: "failed", why: outcome === "away" ? openElsewhere() : controlFailed(outcome) };
