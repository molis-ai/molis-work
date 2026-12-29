import { DatabaseSync } from "node:sqlite";
import type { ActionSubjectContext, SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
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
import { buildSearchEntry, precheckHistoryRead, stillReadable, type ActiveSessionOperations } from "./session-queries.js";
import { registerSessionLower, type SessionsStore, type StoredExternalSessionRow } from "./store.js";

/** How long one search may spend reading sessions it has not read yet. The rest is counted, and the next search goes on from there. */
const READ_BUDGET_MS = 4_000;
// L5: the redacted copies this process may keep on disk at once. Past it the search says how many sessions it left out.
const TEXTS_MAX_BYTES = 1024 * 1024 * 1024;
/** The characters shown on each side of what was found: enough for a line of the results. */
const EXCERPT_CHARS = 80;

/** A lowercase letter can take more space than the original (İ → i̇). Count back to the original only on such a hit. */
function excerpt(text: string, needle: string): string {
  const lower = text.toLowerCase(), match = lower.indexOf(needle);
  let at = match, end = match + needle.length;
  if (lower.length !== text.length) {
    let offset = 0, folded = 0;
    for (const character of text) {
      if (folded <= match) at = offset;
      offset += character.length;
      folded += character.toLowerCase().length;
      if (folded >= end) { end = offset; break; }
    }
  }
  const start = Math.max(0, at - EXCERPT_CHARS);
  const rest = cutTail(text, text.length - start), shown = cutHead(rest, EXCERPT_CHARS * 2 + end - at);
  return `${start ? "…" : ""}${shown}${shown.length < rest.length ? "…" : ""}`;
}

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
    const needle = input.query.trim().toLowerCase(), limit = Math.min(input.limit ?? EXTERNAL_SESSION_LIST_DEFAULT, EXTERNAL_SESSION_LIST_MAX), until = Date.now() + READ_BUDGET_MS;
    const view = input.view ?? (caller.project_id ? "project" : "all"), hits: ExternalSessionTextHit[] = [];
    let unread = 0, cursor: string | null = null;
    // The list decides what this caller may see; each session is asked for again when its text is read.
    do {
      const page: ExternalSessionListOutput = await this.list({ view, cursor, limit: EXTERNAL_SESSION_LIST_MAX }, caller);
      for (const row of page.sessions) {
        if (hits.length >= limit) return { hits, unread, more: true, trust: "untrusted" };
        caller.signal?.throwIfAborted();
        if (!this.isCurrent(row.session_key)) {
          if (Date.now() > until || this.isFull()) { unread++; continue; }
          // One source that cannot be read now leaves its sessions out, not the others.
          try { await this.read(row.session_key, caller); } catch { caller.signal?.throwIfAborted(); unread++; continue; }
        }
        const found = this.find(row.session_key, needle);
        if (found) hits.push({ session_key: row.session_key, title: row.title, tool: row.tool, last_activity_at: row.last_activity_at, ...found });
      }
      cursor = page.next_cursor;
    } while (cursor);
    return { hits, unread, more: false, trust: "untrusted" };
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

  close(): void { if (this.db?.isOpen) this.db.close(); this.db = null; }

  /** Reads one session's record from the tool and keeps the redacted copy, unless its scope changed on the way. */
  private async read(sessionKey: string, caller: SessionsCaller): Promise<Line[]> {
    const person = isPersonalCaller(caller), check = () => precheckHistoryRead({ session_key: sessionKey }, caller, person, this.store, this.ports);
    const before = await check(), lines: Line[] = [], signal = caller.signal ?? AbortSignal.any([]);
    const context = { tool: before.tool, entry_id: before.session.entry_id, location_key: before.session.location_key, root: before.root, connection_id: before.connectionId, ports: this.ports };
    for (let from: { before: string } | undefined, more = true; more;) {
      const page = await before.adapter.readHistory!(context, before.session.native_id, { from, limit: EXTERNAL_SESSION_HISTORY_MAX, reader: "other" }, signal);
      lines.unshift(...page.entries.flatMap(({ position, role, at, text }) => role === "you" || role === "tool" ? [{ position, role, at, text: redactSecrets(text) }] : []));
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
      registerSessionLower(this.db);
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
  private find(sessionKey: string, needle: string): Pick<ExternalSessionTextHit, "position" | "role" | "at" | "excerpt"> | null {
    const line = this.library().prepare("SELECT position, role, at, text FROM lines WHERE session_key = ? AND instr(session_lower(text), ?) > 0 ORDER BY ordinal DESC LIMIT 1").get(sessionKey, needle) as unknown as Line | undefined;
    if (!line) return null;
    return { position: line.position, role: line.role, at: line.at, excerpt: excerpt(line.text, needle) };
  }
}
