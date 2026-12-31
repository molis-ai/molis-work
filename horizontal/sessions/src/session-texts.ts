import { DatabaseSync } from "node:sqlite";
import type { ActionSubjectContext, SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
import { wordsAt } from "@molis-ai/molis-work-contracts/services/conversations";
import {
  EXTERNAL_SESSION_HISTORY_MAX,
  EXTERNAL_SESSION_LIST_DEFAULT,
  EXTERNAL_SESSION_LIST_MAX,
  EXTERNAL_SESSION_SUBJECT_KIND,
  sessionsErrors as errors,
  type ExternalSessionEntry,
  type ExternalSessionListInput,
  type ExternalSessionListOutput,
  type ExternalSessionTextHit,
  type ExternalSessionTextSearchInput,
  type ExternalSessionTextSearchOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { redactSecrets, subjectContextPage, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { homeTransaction } from "@molis-ai/molis-work-storage";
import type { SessionsPorts } from "./ports.js";
import { assertPersonalCaller, isPersonalCaller, type SessionsCaller } from "./runtime-view.js";
import { buildSearchEntry, listCursor, precheckHistoryRead, stillReadable, type ActiveSessionOperations } from "./session-queries.js";
import type { SessionsStore, StoredExternalSessionRow } from "./store.js";

/** How long one search may spend reading sessions it has not read yet. The rest is counted, and the next search goes on from there. */
const READ_BUDGET_MS = 4_000;
// L5: the redacted copies this process may keep on disk at once. Past it the search says how many sessions it left out.
const TEXTS_MAX_BYTES = 1024 * 1024 * 1024;
/** The characters shown on each side of what was found: enough for a line of the results. */
const EXCERPT_CHARS = 80;

type List = (input: ExternalSessionListInput, caller: SessionsCaller) => Promise<ExternalSessionListOutput>;
type Checked = Awaited<ReturnType<typeof precheckHistoryRead>>;
interface Line { position: string; role: ExternalSessionEntry["role"]; at: string | null; text: string }

/**
 * What people and tools said in external sessions, redacted, for searching them and for bringing one into a round (decision 70, `D-17`).
 * The copies live in SQLite's own temporary database (an empty file name): a file no one else can open, gone when this process ends. The
 * tools keep the originals. Every read asks for the session's current scope first and again after, and withdrawing a source drops its copies.
 */
export class SessionTexts {
  private db: DatabaseSync | null = null;
  /** Sessions whose reading outlasted a search: the next one leaves them to its end, so that they do not keep the others from being read. */
  private readonly slow = new Set<string>();

  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly list: List, private readonly active: ActiveSessionOperations) {}

  /** The mention of a session, its conversation included. A read from the top reads the tool's record again; the pages after it go on from that. */
  async subject(request: SubjectContextRequest, caller: SessionsCaller): Promise<ActionSubjectContext> {
    assertPersonalCaller(caller);
    const { session, tool } = await precheckHistoryRead({ session_key: request.subject_id }, caller, true, this.store, this.ports).catch(error => {
      // A mention does not say more about a session it may not read than that it is not there.
      throw errorCode(error) === "sessions.not_allowed" ? errors.not_found("External session is missing or outside the read scope", { key: "workbench.sessions.error.outside-scope" }) : error;
    });
    const entry = buildSearchEntry(session, tool);
    const head = [`Tool: ${tool.display_name}`, ...(session.directory_path ? [`Directory: ${session.directory_path}`] : []), `Last activity: ${session.last_activity_at}`].join("\n");
    // Whoever only wants the title and the revision asks for the smallest page; that is no reason to read the conversation.
    const onlyHead = request.cursor == null && request.page_size !== undefined && request.page_size <= head.length;
    const lines = onlyHead ? [] : request.cursor == null ? await this.read(session.session_key, caller) : this.kept(session.session_key);
    const text = lines.map(line => `[${line.role}${line.at ? ` ${line.at}` : ""}]\n${line.text}`).join("\n\n");
    return subjectContextPage({
      subject: { kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session.session_key }, revision: entry.revision, title: redactSecrets(entry.title),
      content: onlyHead ? `${head}\n\n…` : text ? `${head}\n\n${text}` : head, ...(entry.open ? { open: entry.open } : {}),
    }, request, caller);
  }

  /** A session as a source to name: what the list says of it, for whoever may read the project's sessions, and nothing that was said in it. */
  async projectSubject(request: SubjectContextRequest, caller: SessionsCaller): Promise<ActionSubjectContext> {
    const { session, tool } = await precheckHistoryRead({ session_key: request.subject_id }, caller, false, this.store, this.ports);
    const entry = buildSearchEntry(session, tool);
    return subjectContextPage({ subject: { kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session.session_key }, revision: entry.revision, title: redactSecrets(entry.title),
      content: `Tool: ${tool.display_name}\nLast activity: ${session.last_activity_at}`, ...(entry.open ? { open: entry.open } : {}) }, request, caller);
  }

  /** Withdrawing any source, or the project's permission, ends a search under way; what it found by then is asked for again before it is told. */
  async search(input: ExternalSessionTextSearchInput, asked: SessionsCaller): Promise<ExternalSessionTextSearchOutput> {
    const person = isPersonalCaller(asked), op = this.active.track({ entry_id: null, location_key: null, project_id: person ? null : asked.project_id }, asked.signal), caller = { ...asked, signal: op.signal };
    try {
      const found = await this.searched(input, caller), readable = await stillReadable(found.hits.map(hit => hit.session_key), caller, person, this.store, this.ports);
      op.signal.throwIfAborted();
      return { ...found, hits: found.hits.filter(hit => readable.has(hit.session_key)) };
    } finally { op.release(); }
  }

  private async searched(input: ExternalSessionTextSearchInput, caller: SessionsCaller): Promise<ExternalSessionTextSearchOutput> {
    const query = input.query.trim(), limit = Math.min(input.limit ?? EXTERNAL_SESSION_LIST_DEFAULT, EXTERNAL_SESSION_LIST_MAX), until = Date.now() + READ_BUDGET_MS;
    const view = input.view ?? (caller.project_id ? "project" : "all"), hits: ExternalSessionTextHit[] = [];
    const late = new Map<string, number>(), broken = new Map<string, number>(), leave = (which: Map<string, number>, { tool }: { tool: { entry_id: string } }) => { unread++; which.set(tool.entry_id, (which.get(tool.entry_id) ?? 0) + 1); };
    let unread = 0, cursor = input.cursor ?? null, sources: ExternalSessionListOutput["sources"] = [], last: { last_activity_at: string; session_key: string } | undefined;
    const answer = (more: boolean): ExternalSessionTextSearchOutput => ({ hits, unread, next_cursor: more && last ? listCursor(caller, { view }).encode(last.last_activity_at, last.session_key) : null, trust: "untrusted",
      sources: sources.map(({ entry_id, display_name, state, reason, session_count, completed_at, next_step }, at) => {
        // One tool may be several sources; what is left of it is said once.
        const once = sources.findIndex(one => one.entry_id === entry_id) === at;
        return { entry_id, display_name, state, reason, session_count, completed_at, next_step, unread: once ? late.get(entry_id) ?? 0 : 0, unreadable: once ? broken.get(entry_id) ?? 0 : 0 } as ExternalSessionTextSearchOutput["sources"][number];
      }) });
    const search = (row: ExternalSessionListOutput["sessions"][number]) => {
      const found = this.find(row.session_key, query);
      if (found) hits.push({ session_key: row.session_key, title: row.title, tool: row.tool, last_activity_at: row.last_activity_at, ...found });
    };
    /** Whether its copy is there to be searched. One source that cannot be read now, or not in time, leaves its sessions out, not the others. */
    const copied = async (row: ExternalSessionListOutput["sessions"][number]): Promise<boolean> => {
      if (this.isCurrent(row.session_key)) return true;
      // One more copy than there is room for stays out; those there was no time for are gone on with when it is asked again.
      if (this.isFull()) { leave(broken, row); return false; }
      if (Date.now() >= until) { leave(late, row); return false; }
      const deadline = AbortSignal.timeout(until - Date.now());
      try { await this.read(row.session_key, { ...caller, signal: AbortSignal.any([deadline, ...(caller.signal ? [caller.signal] : [])]) }); }
      catch {
        caller.signal?.throwIfAborted();
        if (deadline.aborted) this.slow.add(row.session_key);
        leave(deadline.aborted ? late : broken, row);
        return false;
      }
      this.slow.delete(row.session_key);
      return true;
    };
    const byOrder = (a: { last_activity_at: string; session_key: string }, b: { last_activity_at: string; session_key: string }) =>
      a.last_activity_at < b.last_activity_at ? 1 : a.last_activity_at > b.last_activity_at ? -1 : a.session_key < b.session_key ? -1 : a.session_key > b.session_key ? 1 : 0;
    const held: ExternalSessionListOutput["sessions"][number][] = [], rest = async (more: boolean) => {
      for (const row of held) if (await copied(row)) search(row);
      if (held.length) hits.sort(byOrder);
      if (hits.length > limit) {
        hits.length = limit;
        const tail = hits.at(-1)!;
        last = { last_activity_at: tail.last_activity_at, session_key: tail.session_key };
        more = true;
      }
      return answer(more);
    };
    // The list decides what this caller may see; each session is asked for again when its text is read.
    do {
      const page: ExternalSessionListOutput = await this.list({ view, cursor, limit: EXTERNAL_SESSION_LIST_MAX }, caller);
      sources = page.sources;
      for (const row of page.sessions) {
        if (hits.length >= limit) return await rest(true);
        caller.signal?.throwIfAborted();
        last = row;
        if (this.slow.has(row.session_key) && !this.isCurrent(row.session_key)) held.push(row);
        else if (await copied(row)) search(row);
      }
      cursor = page.next_cursor;
    } while (cursor);
    return await rest(false);
  }

  /** The person no longer lets Molis read this source: its copies go with the permission (C-09). */
  forget(entryId: string, locationKey: string): void {
    if (!this.db?.isOpen) return;
    this.db.prepare("DELETE FROM lines WHERE session_key IN (SELECT session_key FROM texts WHERE source = ?)").run(`${entryId}\0${locationKey}`);
    this.db.prepare("DELETE FROM texts WHERE source = ?").run(`${entryId}\0${locationKey}`);
  }

  get any(): boolean { return Boolean(this.db?.isOpen && this.db.prepare("SELECT 1 FROM texts LIMIT 1").get()); }

  /** The read scope changed: the copies it no longer covers go too. */
  forgetUncovered(covers: (session: StoredExternalSessionRow) => boolean): void {
    if (!this.db?.isOpen) return;
    for (const { session_key } of this.db.prepare("SELECT session_key FROM texts").all() as Array<{ session_key: string }>) {
      const session = this.store.getSession(session_key);
      if (session && covers(session)) continue;
      for (const table of ["lines", "texts"]) this.db.prepare(`DELETE FROM ${table} WHERE session_key = ?`).run(session_key);
    }
  }

  close(): void { if (this.db?.isOpen) this.db.close(); this.db = null; this.slow.clear(); }

  /** Reads one session's record from the tool and keeps the redacted copy, unless its scope changed on the way. */
  private async read(sessionKey: string, caller: SessionsCaller): Promise<Line[]> {
    const person = isPersonalCaller(caller), check = () => precheckHistoryRead({ session_key: sessionKey }, caller, person, this.store, this.ports);
    const before = await check(), signal = caller.signal ?? AbortSignal.any([]);
    const context = { tool: before.tool, entry_id: before.session.entry_id, location_key: before.session.location_key, root: before.root, connection_id: before.connectionId, ports: this.ports };
    let lines: Line[] = [];
    for (let from: { before: string } | undefined, more = true; more;) {
      const page = await before.adapter.readHistory!(context, before.session.native_id, { from, limit: EXTERNAL_SESSION_HISTORY_MAX, whole: true, reader: "other" }, signal);
      lines = [...page.entries.flatMap(({ position, role, at, text }) => role === "you" || role === "tool" ? [{ position, role, at, text: redactSecrets(text) }] : []), ...lines];
      if (page.older_cursor) from = { before: page.older_cursor };
      else more = false;
    }
    const after = await check();
    if (after.scopeRevocations !== before.scopeRevocations || after.permitRevocations !== before.permitRevocations || after.scopeRevision !== before.scopeRevision) {
      throw errors.scope_changed("Read scope changed during the session read", { key: "workbench.sessions.error.scope-changed" });
    }
    this.keep(before, lines);
    return lines;
  }

  private library(): DatabaseSync {
    if (!this.db?.isOpen) {
      this.db = new DatabaseSync("");
      this.db.function("session_lower", { deterministic: true }, value => (typeof value === "string" ? value.toLowerCase() : null));
      this.db.exec(`CREATE TABLE texts (session_key TEXT PRIMARY KEY, source TEXT NOT NULL, stamp TEXT NOT NULL);
        CREATE TABLE lines (session_key TEXT NOT NULL, ordinal INTEGER NOT NULL, position TEXT NOT NULL, role TEXT NOT NULL, at TEXT, text TEXT NOT NULL, PRIMARY KEY (session_key, ordinal)) WITHOUT ROWID;`);
    }
    return this.db;
  }

  private keep({ session }: Checked, lines: readonly Line[]): void {
    const db = this.library();
    homeTransaction(db, () => {
      db.prepare("DELETE FROM lines WHERE session_key = ?").run(session.session_key);
      const add = db.prepare("INSERT INTO lines (session_key, ordinal, position, role, at, text) VALUES (?, ?, ?, ?, ?, ?)");
      lines.forEach((line, ordinal) => add.run(session.session_key, ordinal, line.position, line.role, line.at, line.text));
      db.prepare("INSERT OR REPLACE INTO texts (session_key, source, stamp) VALUES (?, ?, ?)").run(session.session_key, `${session.entry_id}\0${session.location_key}`, session.last_activity_at);
    }, "horizontal/sessions texts");
  }

  private kept(sessionKey: string): Line[] {
    return this.library().prepare("SELECT position, role, at, text FROM lines WHERE session_key = ? ORDER BY ordinal").all(sessionKey) as unknown as Line[];
  }

  private isCurrent(sessionKey: string): boolean {
    const row = this.library().prepare("SELECT stamp FROM texts WHERE session_key = ?").get(sessionKey) as { stamp: string } | undefined;
    return row !== undefined && row.stamp === this.store.getSession(sessionKey)?.last_activity_at;
  }

  private isFull(): boolean {
    // Dropped copies leave free pages behind, which the next ones fill.
    const value = (name: string) => Object.values(this.library().prepare(`PRAGMA ${name}`).get()!)[0] as number;
    return (value("page_count") - value("freelist_count")) * value("page_size") > TEXTS_MAX_BYTES;
  }

  /** The newest line that says it, as written; letters match in either case. */
  private find(sessionKey: string, query: string): Pick<ExternalSessionTextHit, "position" | "role" | "at" | "excerpt"> | null {
    const line = this.library().prepare("SELECT position, role, at, text FROM lines WHERE session_key = ? AND instr(session_lower(text), ?) > 0 ORDER BY ordinal DESC LIMIT 1").get(sessionKey, query.toLowerCase()) as unknown as Line | undefined;
    if (!line) return null;
    const place = wordsAt(line.text, query);
    if (!place) return null;
    const start = Math.max(0, place.at - EXCERPT_CHARS);
    const rest = cutTail(line.text, line.text.length - start), shown = cutHead(rest, EXCERPT_CHARS * 2 + place.end - place.at);
    return { position: line.position, role: line.role, at: line.at, excerpt: `${start ? "…" : ""}${shown}${shown.length < rest.length ? "…" : ""}` };
  }
}
