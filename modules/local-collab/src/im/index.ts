import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { ActionError, defineErrorCodes, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { finishCursorPage } from "@molis-ai/molis-work-contracts/platform/refresh";
import { type DiscussionFound, type DiscussionStretch, IM_REQUEST_MAX_BYTES, type ImConclusionVersion, type ImExcerptInput, type ImExcerptSource, type ImInviteState, type ImMember, type ImMessage, type ImMessagePage, type ImReadState, type ImRoom, type ImRoomState, type ImSearchPage, type DiscussionLine, type DiscussionTalk, type ImThread, type ImThreadState } from "@molis-ai/molis-work-contracts/services/im";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { createImSchema, sha256Hex } from "../database.js";
import { clientId, collaborationRefusal, ImError, integerQuery, readJsonBody, textInput, writeJson } from "../errors.js";
import { assertConclusion, conclusionHeads, conclusionInput, conclusionSources, keepConclusion, listConclusions, type ConclusionInput } from "./conclusions.js";
import { excerptSubjects, keepExcerpts, messageExcerpts, readExcerpts } from "./excerpts.js";
import { messageBody, messageSubjects } from "./subjects.js";

export { ImError } from "../errors.js";
export type ImDatabase = Pick<SqliteDatabase, "prepare" | "exec" | "transaction" | "function">;
export interface ImSession { id: string; member_id: string | null; expires_at: number }
export interface ImIdentity {
  member(session: ImSession): ImMember | null;
  name(session: ImSession, value: unknown): { member: ImMember };
  requireMember(session: ImSession): ImMember;
}
export interface ImEvents {
  /** Append synchronously to the same database and current transaction. */
  append(input: { scopeKind: "room" | "project"; scopeId: string; kind: string; entityId: string; threadId?: string }): number;
  /** Called only after the business transaction commits. */
  notify(): void;
}
export interface ImDomainOptions { db: ImDatabase; identity: ImIdentity; events: ImEvents }
/** What a message brings with its words. `sources` are the objects its quoted words came from, each once. */
export interface ImCarried { subjects: readonly ActionSubject[]; sources: readonly ActionSubject[] }
export interface ImRequest {
  request: IncomingMessage;
  response: ServerResponse;
  /** A canonical, transport-validated URL, including the public origin. */
  url: URL;
  session: ImSession | null;
  /** Only the protected local Workbench mount can prove a second, independent object authority. */
  authorizeSubjects?: (projectId: string, session: ImSession, carried: ImCarried, assertRoom: () => void) => Promise<() => void>;
}

type Row = Record<string, string | number | null>;
/** `excerpt`: the words quoted there, by their place in the message, instead of the objects it brings. */
export type DiscussionMessagePart = { message_id: string; part: "message" | "quote" | "share"; excerpt?: number };

/** Page size of search and of the list of conclusions when the caller names none; capped at `LIST_PAGE_MAX` (L5). */
const LIST_PAGE_SIZE = 50;
const LIST_PAGE_MAX = 100;
const ROOM_MEMBER_FILTER = `(r.project_id IS NULL AND EXISTS(SELECT 1 FROM im_members m WHERE m.room_id=r.id AND m.member_id=?))
  OR (r.project_id IS NOT NULL AND EXISTS(SELECT 1 FROM mw_access a WHERE a.project_id=r.project_id AND a.member_id=?))`;
const inviteErrors = defineErrorCodes("im.invite", { invalid_token: "invalid", token_conflict: "conflict" });

/** Validate a current generation intent once. */
function invitationTokenHash(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/u.test(value)) {
    throw inviteErrors.invalid_token("Invalid invitation token format", { key: "workbench.local-collab.error.invite-invalid" });
  }
  return sha256Hex(value);
}

function imRefusal(error: unknown): ImError | ActionError {
  if (error instanceof ActionError || error instanceof ImError) return error;
  // An injected identity provider can refuse with its own class. Only the code and status cross this boundary.
  if (error instanceof Error && "status" in error && [400, 401, 403, 409, 422].includes(Number(error.status))
    && "code" in error && typeof error.code === "string") {
    const status = Number(error.status);
    return new ImError(error.code, "Identity provider refused the request", status,
      status === 401 || status === 403 ? { text_key: "common.error.forbidden" }
        : status === 409 ? { text_key: "common.error.conflict" } : { text_key: "common.error.invalid" });
  }
  return new ImError("im.internal", "Unhandled IM request failure", 500, { text_key: "workbench.local-collab.error.request-failed" });
}

function roomEvent(events: ImEvents, roomId: string, kind: string, entityId: string, threadId: string | null = null): void {
  events.append({ scopeKind: "room", scopeId: roomId, kind, entityId, ...(threadId ? { threadId } : {}) });
}

function touchRoom(db: ImDatabase, roomId: string, now: string): void {
  db.prepare("UPDATE im_rooms SET updated_at = ? WHERE id = ?").run(now, roomId);
}

function assertRoomMember(db: ImDatabase, roomId: string, memberId: string): string | null {
  const room = db.prepare("SELECT project_id FROM im_rooms WHERE id = ?").get(roomId) as { project_id: string | null } | undefined;
  const allowed = room?.project_id
    ? db.prepare("SELECT 1 FROM mw_access WHERE project_id = ? AND member_id = ?").get(room.project_id, memberId)
    : db.prepare("SELECT 1 FROM im_members WHERE room_id = ? AND member_id = ?").get(roomId, memberId);
  if (!allowed) throw new ImError("im.forbidden", "Caller is not a room member", 403, { text_key: "workbench.local-collab.error.not-member" });
  return room?.project_id ?? null;
}

function roomProject(db: ImDatabase, roomId: string, memberId: string): string {
  const project = assertRoomMember(db, roomId, memberId);
  if (!project) throw new ImError("im.forbidden", "Room is not a project discussion", 403, { text_key: "workbench.local-collab.error.not-discussion" });
  return project;
}

function readPositions(db: ImDatabase, roomId: string, memberId: string): ImReadState {
  const rows = db.prepare("SELECT target,sequence FROM im_read_positions WHERE member_id=? AND room_id=?").all(memberId, roomId) as { target: string; sequence: number }[];
  const positions = Object.fromEntries(rows.map(row => [row.target, row.sequence]));
  // A member's own words are never news to them, whatever they had scrolled to when they wrote them.
  const latest = db.prepare("SELECT COALESCE(thread_id,'') AS target,MAX(CASE WHEN author_id<>? THEN sequence ELSE 0 END) AS sequence FROM im_messages WHERE room_id=? AND deleted_at IS NULL GROUP BY thread_id").all(memberId, roomId) as { target: string; sequence: number }[];
  return { positions, unread: Object.fromEntries(latest.map(row => [row.target, row.sequence > (positions[row.target] ?? 0)])) };
}

/** What a message says in one line: its own words, or the first it quotes. */
const saidIn = (message: string) => `COALESCE(NULLIF(${message}.body,''),(SELECT text FROM im_message_excerpts WHERE message_id=${message}.id ORDER BY position LIMIT 1))`;

interface SaidRow { message_id: string; thread_id: string | null; author: string; author_id: string; at: string; text: string; sequence: number }
/** Every message of a room (its id bound) that still stands, with what it says: one that only passes another on says what that one does. */
const SAID = `SELECT m.id AS message_id, m.thread_id, a.display_name AS author, m.author_id, m.created_at AS at, m.sequence, COALESCE(${saidIn("m")}, ${saidIn("shared")}, '') AS text
  FROM im_messages m JOIN mw_members a ON a.id = m.author_id LEFT JOIN im_messages shared ON shared.id = m.shared_message_id AND shared.room_id = m.room_id AND shared.deleted_at IS NULL
  WHERE m.room_id = ? AND m.deleted_at IS NULL`;
const lineOf = ({ message_id, author, author_id, at, text }: SaidRow, me: string): DiscussionLine => ({ message_id, author, mine: author_id === me, at, text });

function readRoom(db: ImDatabase, roomId: string): ImRoom {
  const row = db.prepare(`SELECT r.*, CASE WHEN r.project_id IS NULL THEN (SELECT COUNT(*) FROM im_members WHERE room_id = r.id) ELSE (SELECT COUNT(*) FROM mw_access WHERE project_id = r.project_id) END AS member_count,
    (SELECT COALESCE(${saidIn("m")},${saidIn("shared")}) FROM im_messages m
      LEFT JOIN im_messages shared ON shared.id = m.shared_message_id AND shared.deleted_at IS NULL
      WHERE m.room_id = r.id AND m.thread_id IS NULL AND m.deleted_at IS NULL ORDER BY m.sequence DESC LIMIT 1) AS latest_message
    FROM im_rooms r WHERE r.id = ?`).get(roomId) as unknown as Row | undefined;
  if (!row) throw new ImError("im.room_not_found", "IM room not found", 404, { text_key: "workbench.local-collab.error.room-missing" });
  return {
    id: String(row.id), project_id: row.project_id === null ? null : String(row.project_id), title: String(row.title), owner_id: String(row.owner_id),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
    member_count: Number(row.member_count), latest_message: row.latest_message === null ? null : String(row.latest_message),
  };
}

function listRooms(db: ImDatabase, memberId: string): ImRoom[] {
  return db.prepare<unknown[], { id: string }>(`SELECT r.id FROM im_rooms r WHERE ${ROOM_MEMBER_FILTER} ORDER BY r.updated_at DESC, r.id`)
    .all(memberId, memberId).map(row => readRoom(db, String(row.id)));
}

/** Number only later namesakes in room order. The first one's label stays unchanged:
 * renaming a notification that was seen or put off would tell it all over again. */
const namesake = `(SELECT CASE WHEN COUNT(*) > 1 THEN COUNT(*) END FROM im_threads peer
  WHERE peer.room_id = t.room_id AND peer.title = t.title AND (peer.created_at, peer.rowid) <= (t.created_at, t.rowid))`;

const threadOf = (row: Row): ImThread => ({
  id: String(row.id), room_id: String(row.room_id), title: String(row.title),
  source_message_id: row.source_message_id === null ? null : String(row.source_message_id), created_by: String(row.created_by),
  created_at: String(row.created_at), updated_at: String(row.updated_at),
});

function readThread(db: ImDatabase, roomId: string, threadId: string): ImThread {
  const row = db.prepare("SELECT * FROM im_threads WHERE id = ? AND room_id = ?").get(threadId, roomId) as unknown as Row | undefined;
  if (!row) throw new ImError("im.thread_not_found", "Thread not found in this room", 404, { text_key: "workbench.local-collab.error.thread-missing" });
  return threadOf(row);
}

const conclusionVersion = (id: Row[string], version: Row[string], open: Row[string]): ImConclusionVersion | null =>
  id === null ? null : { conclusion_id: String(id), version: Number(version), open: Boolean(open) };

const messageMissing = () => new ImError("im.message_not_found", "Message not found in this room", 404, { text_key: "workbench.discussion.message-unavailable" });
/** One that can still be answered, shared or rested on: what its author took back cannot. */
function live(message: ImMessage): ImMessage {
  if (message.deleted) throw messageMissing();
  return message;
}

function readMessage(db: ImDatabase, roomId: string, id: string): ImMessage {
  return readMessages(db, roomId, [id])[0]!;
}

/** Keep the order of the page, search results or selected sources. Look up only the requested rows by id. */
function readMessages(db: ImDatabase, roomId: string, ids: readonly string[]): ImMessage[] {
  if (!ids.length) return [];
  const rows = db.prepare<[string, string], Row>(`SELECT m.*, p.display_name,
    s.id AS s_id, s.body AS s_body, s.deleted_at AS s_deleted_at, s.author_id AS s_author_id, s.thread_id AS s_thread_id, sp.display_name AS s_author_name, st.title AS s_thread_title,
    q.id AS q_id, q.body AS q_body, q.deleted_at AS q_deleted_at, q.thread_id AS q_thread_id, q.author_id AS q_author_id, qp.display_name AS q_author_name,
    c.conclusion_id AS c_id, c.version AS c_version, c.open AS c_open, c.revises_id AS c_revises_id, cr.version AS c_revises_version,
    sc.conclusion_id AS sc_id, sc.version AS sc_version, sc.open AS sc_open
    FROM json_each(?) wanted CROSS JOIN im_messages m ON m.id = wanted.value JOIN mw_members p ON p.id = m.author_id
    LEFT JOIN im_messages s ON s.id = m.shared_message_id AND s.room_id = m.room_id
    LEFT JOIN mw_members sp ON sp.id = s.author_id
    LEFT JOIN im_threads st ON st.id = s.thread_id
    LEFT JOIN im_messages q ON q.id = m.quote_id AND q.room_id = m.room_id
    LEFT JOIN mw_members qp ON qp.id = q.author_id
    LEFT JOIN im_conclusions c ON c.message_id = m.id
    LEFT JOIN im_conclusions cr ON cr.message_id = c.revises_id
    LEFT JOIN im_conclusions sc ON sc.message_id = s.id
    WHERE m.room_id = ? ORDER BY wanted.key`).all(JSON.stringify(ids), roomId);
  if (rows.length !== ids.length) throw messageMissing();
  const excerpts = readExcerpts(db, rows.flatMap(row => row.deleted_at === null
    ? [row.id, row.s_deleted_at === null && row.s_id, row.q_deleted_at === null && row.q_id].filter((id): id is string => typeof id === "string")
    : []));
  const conclusions = rows.filter(row => row.c_id !== null && row.deleted_at === null).map(row => String(row.id));
  const sources = conclusionSources(db, conclusions, ids => readMessages(db, roomId, ids));
  return rows.map(row => messageOf(row, excerpts, sources.get(String(row.id))));
}

function messageOf(row: Row, excerpts: ReturnType<typeof readExcerpts>, sources: ImMessage[] = []): ImMessage {
  const base = {
    id: String(row.id), sequence: Number(row.sequence), room_id: String(row.room_id),
    thread_id: row.thread_id === null ? null : String(row.thread_id),
    author: { id: String(row.author_id), display_name: String(row.display_name) }, created_at: String(row.created_at),
  };
  if (row.deleted_at !== null) return { ...base, body: "", deleted: true, shared_reply: null, quoted_message: null };
  const said = (id: Row[string], body: Row[string], deletedAt: Row[string]) => deletedAt === null
    ? { body: String(body), ...excerpts(String(id)) } : { body: "", deleted: true as const };
  const conclusion = conclusionVersion(row.c_id!, row.c_version!, row.c_open!), sharedConclusion = conclusionVersion(row.sc_id!, row.sc_version!, row.sc_open!);
  return {
    ...base, body: String(row.body), ...(row.edited_at === null ? {} : { edited_at: String(row.edited_at) }), ...excerpts(base.id),
    shared_reply: row.s_id ? {
      message_id: String(row.s_id), thread_id: String(row.s_thread_id), thread_title: String(row.s_thread_title),
      author: { id: String(row.s_author_id), display_name: String(row.s_author_name) }, ...said(row.s_id!, row.s_body!, row.s_deleted_at!),
      ...(sharedConclusion && row.s_deleted_at === null ? { conclusion: sharedConclusion } : {}),
    } : null,
    quoted_message: row.q_id ? {
      id: String(row.q_id), thread_id: row.q_thread_id === null ? null : String(row.q_thread_id),
      author: { id: String(row.q_author_id), display_name: String(row.q_author_name) }, ...said(row.q_id!, row.q_body!, row.q_deleted_at!),
    } : null,
    ...(conclusion ? { conclusion: {
      ...conclusion,
      revises: row.c_revises_id === null ? null : { message_id: String(row.c_revises_id), version: Number(row.c_revises_version) },
      sources,
    } } : {}),
  };
}

function readRoomState(db: ImDatabase, roomId: string): ImRoomState {
  const room = readRoom(db, roomId);
  const members = room.project_id
    ? db.prepare("SELECT m.id, m.display_name FROM mw_members m JOIN mw_access a ON a.member_id=m.id WHERE a.project_id=? ORDER BY a.rowid").all(room.project_id) as unknown as ImMember[]
    : db.prepare("SELECT p.id, p.display_name FROM mw_members p JOIN im_members m ON m.member_id = p.id WHERE m.room_id = ? ORDER BY m.joined_at, p.id").all(roomId) as unknown as ImMember[];
  // Two topics can be created in the same millisecond. Preserve insertion order on ties.
  const threads = (db.prepare("SELECT * FROM im_threads WHERE room_id = ? ORDER BY created_at, rowid").all(roomId) as unknown as Row[]).map(threadOf);
  return { room, members, threads, conclusions: conclusionHeads(db, roomId) };
}

function readThreadState(db: ImDatabase, roomId: string, threadId: string): ImThreadState {
  const thread = readThread(db, roomId, threadId);
  const context = db.prepare<unknown[], { message_id: string }>("SELECT message_id FROM im_thread_context WHERE thread_id = ? ORDER BY position")
    .all(threadId);
  return { thread, context: readMessages(db, roomId, context.map(row => row.message_id)) };
}

/** Newest first, `size` at a time; the cursor is the last returned sequence. */
function searchMessages(db: ImDatabase, roomId: string, query: string, before: number | null, size: number): ImSearchPage {
  if (!query.trim()) return { items: [], next_cursor: null };
  const needle = query.toLowerCase();
  const rows = db.prepare(`SELECT m.id,m.sequence FROM im_messages m LEFT JOIN im_threads t ON t.id=m.thread_id
    WHERE m.room_id=? AND m.deleted_at IS NULL AND (? IS NULL OR m.sequence<?) AND (instr(im_lower(m.body),?)>0 OR instr(im_lower(t.title),?)>0
      OR EXISTS(SELECT 1 FROM im_message_excerpts e WHERE e.message_id=m.id AND instr(im_lower(e.text),?)>0))
    ORDER BY m.sequence DESC LIMIT ?`).all(roomId, before, before, needle, needle, needle, size + 1) as { id: string; sequence: number }[];
  const page = finishCursorPage(rows, size, last => String(last.sequence));
  return { items: readMessages(db, roomId, page.items.map(row => row.id)), next_cursor: page.next_cursor };
}

function listMessages(db: ImDatabase, roomId: string, threadId: string | null, before: number | null, limit: number): ImMessagePage {
  if (threadId) readThread(db, roomId, threadId);
  const rows = db.prepare<unknown[], { id: string }>(`SELECT id FROM im_messages WHERE room_id = ? AND thread_id IS ? AND deleted_at IS NULL
    AND (? IS NULL OR sequence < ?) ORDER BY sequence DESC LIMIT ?`).all(roomId, threadId, before, before, limit + 1);
  const has_more = rows.length > limit;
  const messages = readMessages(db, roomId, rows.slice(0, limit).reverse().map(row => row.id));
  return { messages, has_more, next_before: has_more ? messages[0]!.sequence : null };
}

/** A quote or share resolves to the original row. Neither carries a copy of its references. */
function objectReferences(db: ImDatabase, roomId: string, views: readonly DiscussionMessagePart[]) {
  const input = JSON.stringify(views);
  const query = db.prepare<[string, string], { message_id: string | null; original_id: string | null; subjects_json: string | null; source: ImExcerptSource["kind"] | null; edited_at: string | null; original_edit: string | null }>(`
    SELECT m.id AS message_id, original.id AS original_id, m.edited_at, original.edited_at AS original_edit, e.source,
      CASE WHEN json_extract(requested.value,'$.excerpt') IS NULL THEN original.subjects_json
        WHEN e.source='object' THEN json_array(json_object('kind',e.subject_kind,'id',e.subject_id)) END AS subjects_json
    FROM json_each(?) requested
    LEFT JOIN im_messages m ON m.room_id=? AND m.id=json_extract(requested.value,'$.message_id') AND m.deleted_at IS NULL
    LEFT JOIN im_messages original ON original.room_id=m.room_id AND original.deleted_at IS NULL
      AND original.id=CASE json_extract(requested.value,'$.part') WHEN 'quote' THEN m.quote_id WHEN 'share' THEN m.shared_message_id ELSE m.id END
    LEFT JOIN im_message_excerpts e ON e.message_id=original.id AND e.position=json_extract(requested.value,'$.excerpt')
    ORDER BY requested.key`);
  const read = () => query.all(input, roomId);
  const unavailable = () => new ActionError("actions.subject_unavailable", "Original discussion message changed or unreadable", { text_key: "workbench.local-collab.error.message-changed" });
  const sampled = read();
  if (sampled.some((row, index) => row.message_id === null || views[index]!.excerpt !== undefined && row.source === null)) throw unavailable();
  return {
    subjects: sampled.map(row => row.subjects_json === null ? [] : messageSubjects(JSON.parse(row.subjects_json))),
    assertCurrent() {
      if (read().some((row, index) => {
        const before = sampled[index]!;
        return row.message_id !== before.message_id || row.original_id !== before.original_id || row.subjects_json !== before.subjects_json || row.source !== before.source
          || row.edited_at !== before.edited_at || row.original_edit !== before.original_edit;
      })) throw unavailable();
    },
  };
}

/** Called inside the mutation's transaction before even looking for an existing receipt. */
function inviteState(db: ImDatabase, roomId: string, memberId: string): ImInviteState {
  assertRoomMember(db, roomId, memberId);
  const room = readRoom(db, roomId);
  if (room.project_id) throw new ImError("im.project_invite", "Project membership controls invitations", 403, { text_key: "workbench.local-collab.error.project-invite-managed" });
  if (room.owner_id !== memberId) throw new ImError("im.owner_required", "Only the room creator may manage invitations", 403, { text_key: "workbench.local-collab.error.invite-owner-required" });
  const row = db.prepare<unknown[], { invite_token_hash: string | null }>("SELECT invite_token_hash FROM im_rooms WHERE id=?").get(roomId)!;
  return { room_id: roomId, token_hash: row.invite_token_hash };
}

/** The route's current-owner guard runs inside the same transaction before this effect or a replay. */
function rotateInvite(db: ImDatabase, events: ImEvents, roomId: string, tokenHash: string): ImInviteState {
  if (db.prepare("SELECT 1 FROM im_rooms WHERE invite_token_hash=? AND id<>?").get(tokenHash, roomId)) {
    throw inviteErrors.token_conflict("Invitation token already used", { key: "workbench.local-collab.error.token-conflict" });
  }
  db.prepare("UPDATE im_rooms SET invite_token_hash=? WHERE id=?").run(tokenHash, roomId);
  roomEvent(events, roomId, "invite", roomId);
  return { room_id: roomId, token_hash: tokenHash };
}

/** Project access is the sole membership authority of a project's room; rooms members create stay unbound. */
function ensureProjectRoom(db: ImDatabase, projectId: string, authorize: () => ImMember) {
  return db.transaction(() => {
    const memberId = authorize().id;
    const project = db.prepare(`SELECT p.id,p.title,p.owner_id FROM mw_projects p
      JOIN mw_access a ON a.project_id=p.id WHERE p.id=? AND a.member_id=?`).get(projectId, memberId) as { id: string; title: string; owner_id: string } | undefined;
    if (!project) throw new ImError("im.project_forbidden", "Missing project member identity", 403, { text_key: "workbench.local-collab.error.membership-required" });
    let room = db.prepare("SELECT id FROM im_rooms WHERE project_id=?").get(projectId) as { id: string } | undefined;
    if (!room) {
      room = { id: randomUUID() };
      const now = new Date().toISOString();
      db.prepare("INSERT INTO im_rooms(id,title,owner_id,created_at,updated_at,project_id) VALUES (?,?,?,?,?,?)")
        .run(room.id, project.title, project.owner_id, now, now, projectId);
    } else {
      db.prepare("UPDATE im_rooms SET title=? WHERE id=?").run(project.title, room.id);
    }
    return { room: readRoom(db, room.id) };
  }).immediate();
}

function insertMessage(
  db: ImDatabase,
  events: ImEvents,
  roomId: string,
  threadId: string | null,
  memberId: string,
  body: string,
  sharedId: string | null,
  subjects: readonly ActionSubject[],
  excerpts: readonly ImExcerptInput[] = [],
  quoteId: string | null = null,
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO im_messages(id, room_id, thread_id, author_id, body, shared_message_id, created_at, quote_id, subjects_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, roomId, threadId, memberId, body, sharedId, now, quoteId, JSON.stringify(subjects));
  keepExcerpts(db, id, excerpts);
  touchRoom(db, roomId, now);
  if (threadId) db.prepare("UPDATE im_threads SET updated_at = ? WHERE id = ?").run(now, threadId);
  roomEvent(events, roomId, "message", id, threadId);
  return id;
}

/** Called inside the mutation's transaction: the message, its version and its sources are kept together or not at all. */
function recordConclusion(db: ImDatabase, events: ImEvents, roomId: string, threadId: string | null, memberId: string, input: ConclusionInput): { message: ImMessage } {
  if (threadId) readThread(db, roomId, threadId);
  const revised = input.revisesId === null ? null : live(readMessage(db, roomId, input.revisesId));
  const threadContextIds = threadId === null ? undefined : new Set(
    db.prepare<unknown[], { message_id: string }>("SELECT message_id FROM im_thread_context WHERE thread_id = ?")
      .all(threadId).map(row => String(row.message_id)),
  );
  assertConclusion(memberId, threadId, readMessages(db, roomId, input.sourceIds).map(live), revised, threadContextIds);
  const id = insertMessage(db, events, roomId, threadId, memberId, input.body, null, []);
  keepConclusion(db, id, input, revised);
  return { message: readMessage(db, roomId, id) };
}

type Change = "edit" | "delete" | "restore";
/**
 * Its author changes or takes back one message, inside the mutation's transaction. What is taken back can come again until the service
 * starts next (`forgetDeleted`).
 */
function changeMessage(db: ImDatabase, events: ImEvents, roomId: string, messageId: string, memberId: string, change: Change, body: unknown): { message: ImMessage } {
  const row = db.prepare("SELECT author_id,thread_id,body,subjects_json,deleted_at,shared_message_id FROM im_messages WHERE id=? AND room_id=?").get(messageId, roomId) as
    { author_id: string; thread_id: string | null; body: string; subjects_json: string; deleted_at: string | null; shared_message_id: string | null } | undefined;
  if (!row || change === "edit" && row.deleted_at !== null) throw messageMissing();
  if (row.author_id !== memberId) throw new ImError("im.author_required", "Only its author may change a message", 403, { text_key: "workbench.local-collab.error.author-required" });
  const holds = row.subjects_json !== "[]" || row.shared_message_id !== null || Boolean(db.prepare("SELECT 1 FROM im_message_excerpts WHERE message_id=?").get(messageId));
  const now = new Date().toISOString();
  if (change === "edit") {
    if (db.prepare("SELECT 1 FROM im_conclusions WHERE message_id=?").get(messageId)) {
      throw new ImError("im.conclusion_not_editable", "A conclusion is revised, not edited", 400, { text_key: "workbench.local-collab.error.conclusion-not-editable" });
    }
    const words = messageBody(body, holds, "message");
    if (words !== row.body) db.prepare("UPDATE im_messages SET body=?,edited_at=? WHERE id=?").run(words, now, messageId);
  } else {
    if (change === "restore" && row.deleted_at !== null && !row.body && !holds) {
      throw new ImError("im.message_forgotten", "Deleted message no longer kept", 409, { text_key: "workbench.local-collab.error.message-forgotten" });
    }
    db.prepare("UPDATE im_messages SET deleted_at=? WHERE id=?").run(change === "delete" ? row.deleted_at ?? now : null, messageId);
  }
  touchRoom(db, roomId, now);
  roomEvent(events, roomId, "message", messageId, row.thread_id);
  return { message: readMessage(db, roomId, messageId) };
}

/** A join answers with the latest words but not their message id. Keep their provenance only in the receipt. */
function receiptJson(db: ImDatabase, result: unknown): string {
  const room = (result as { room?: ImRoom }).room;
  if (!room?.latest_message) return JSON.stringify(result);
  const latest = db.prepare<[string], { id: string; shared: string | null }>(`SELECT m.id,
    CASE WHEN ${saidIn("m")} IS NULL THEN m.shared_message_id END AS shared FROM im_messages m
    WHERE room_id=? AND thread_id IS NULL AND deleted_at IS NULL ORDER BY sequence DESC LIMIT 1`).get(room.id)!;
  const preview = [{ message_id: latest.id }];
  if (latest.shared) preview.push({ message_id: latest.shared });
  return JSON.stringify({ room, preview });
}

/** Replays keep the original result, except for what people took back. A restore may still bring it back before restart. */
function visibleReceipt(json: string, removed: ReadonlySet<string>) {
  const receipt = JSON.parse(json, (_, value) => {
    if (typeof value?.body !== "string" || !removed.has(value.id ?? value.message_id)) return value;
    if (value.room_id) return {
      id: value.id, room_id: value.room_id, thread_id: value.thread_id, sequence: value.sequence,
      author: value.author, created_at: value.created_at, body: "", deleted: true, quoted_message: null, shared_reply: null,
    };
    return { ...value, body: "", deleted: true, excerpts: undefined, conclusion: undefined };
  });
  if (receipt.preview?.some((ref: { message_id: string }) => removed.has(ref.message_id))) {
    receipt.room.latest_message = null;
    delete receipt.preview;
  }
  return receipt;
}

// Read only the message references on the receipt. Keep the indexed message-id lookup inside the JSON walk.
const REMOVED_REFERENCE = "part.type='text' AND part.key IN ('id','message_id') AND m.deleted_at IS NOT NULL";
function replayReceipt(db: ImDatabase, json: string, member: string | null) {
  const removed = db.prepare<[string], { id: string }>(`SELECT m.id FROM json_tree(?) part
    CROSS JOIN im_messages m ON m.id=part.atom WHERE ${REMOVED_REFERENCE}`).all(json);
  const result = visibleReceipt(json, new Set(removed.map(row => row.id)));
  if (result.room) assertRoomMember(db, result.room.id, member ?? "");
  delete result.preview;
  return result;
}

function mutate<T>(
  db: ImDatabase,
  events: ImEvents,
  session: ImSession,
  pathname: string,
  body: Record<string, unknown>,
  operation: (unchanged: () => void) => T,
  authorize: () => void,
): T {
  const key = clientId(body.client_id);
  const fingerprint = sha256Hex(`${pathname}\n${JSON.stringify(Object.fromEntries(Object.entries(body).sort(([a], [b]) => compareCodeUnits(a, b))))}`);
  const previousMemberId = session.member_id;
  try {
    const committed = db.transaction(() => {
      // A receipt proves a past commit, never permission to read it now.
      authorize();
      // Recovery issues a new session for the same member; its pending sends
      // must reuse the original receipt. First naming binds the session before
      // a receipt exists. A still-anonymous request must go through identity.name.
      const prior = session.member_id && db.prepare<[string, string], { fingerprint: string; result_json: string }>(
        "SELECT r.fingerprint,r.result_json FROM im_receipts r JOIN mw_sessions s ON s.id=r.session_id WHERE s.member_id=? AND r.client_id=?"
      ).get(session.member_id, key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new ImError("im.client_id_conflict", "IM client request ID reused for a different operation", 409, { text_key: "workbench.local-collab.error.request-conflict" });
        return { result: replayReceipt(db, prior.result_json, session.member_id) as T, replayed: true };
      }
      let unchanged = false;
      const result = operation(() => { unchanged = true; });
      if (unchanged) return { result, replayed: true };
      db.prepare("INSERT INTO im_receipts(session_id, client_id, fingerprint, result_json) VALUES (?, ?, ?, ?)")
        .run(session.id, key, fingerprint, receiptJson(db, result));
      return { result, replayed: false };
    }).immediate();
    // Notifications are hints; a failed notification must never undo a committed message.
    if (!committed.replayed) try { events.notify(); } catch { /* A later reconnect reads durable events. */ }
    return committed.result;
  } catch (error) {
    session.member_id = previousMemberId;
    throw error;
  }
}

function createRoom(db: ImDatabase, events: ImEvents, memberId: string, value: unknown): { room: ImRoom } {
  const title = textInput(value, "room");
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO im_rooms(id, title, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, title, memberId, now, now);
  db.prepare("INSERT INTO im_members(room_id, member_id, joined_at) VALUES (?, ?, ?)").run(id, memberId, now);
  roomEvent(events, id, "member", memberId);
  return { room: readRoom(db, id) };
}

function joinRoom(db: ImDatabase, events: ImEvents, memberId: string, value: unknown): { room: ImRoom } {
  // The join takes a current credential only: 64 lowercase hex digits, hashed here as the one that rotates invitations does.
  const tokenHash = invitationTokenHash(value);
  const room = db.prepare<unknown[], { id: string; project_id: string | null }>("SELECT id, project_id FROM im_rooms WHERE invite_token_hash = ?").get(tokenHash);
  if (room?.project_id) throw new ImError("im.project_invite", "Project discussion requires a project invitation", 403, { text_key: "workbench.local-collab.error.project-invite-required" });
  if (!room) throw new ImError("im.invite_not_found", "Room invitation not found", 404, { text_key: "workbench.local-collab.error.room-invite-expired" });
  const roomId = String(room.id);
  const added = db.prepare("INSERT OR IGNORE INTO im_members(room_id, member_id, joined_at) VALUES (?, ?, ?)").run(roomId, memberId, new Date().toISOString());
  if (added.changes) roomEvent(events, roomId, "member", memberId);
  return { room: readRoom(db, roomId) };
}

function createThread(db: ImDatabase, events: ImEvents, roomId: string, memberId: string, body: Record<string, unknown>, subjects: readonly ActionSubject[], excerpts: readonly ImExcerptInput[]): ImThreadState {
  const title = textInput(body.title, "thread");
  const source = body.source_message_id ? live(readMessage(db, roomId, textInput(body.source_message_id, "id", 100))) : null;
  const carries = subjects.length + excerpts.length > 0;
  const firstBody = body.body === undefined && !carries ? null : messageBody(body.body === undefined ? "" : body.body, carries, "first");
  if (!source && firstBody === null) throw new ImError("im.empty_thread", "Thread lacks a source or initial message", 400, { text_key: "workbench.local-collab.error.first-message-required" });
  if (source && source.thread_id !== null) throw new ImError("im.invalid_source", "Cannot start a thread from a thread reply", 400, { text_key: "workbench.local-collab.error.invalid-source" });
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO im_threads(id, room_id, title, source_message_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, roomId, title, source?.id ?? null, memberId, now, now);
  const context = source ? db.prepare<unknown[], { id: string }>(`SELECT id FROM im_messages WHERE room_id = ? AND thread_id IS NULL AND deleted_at IS NULL
    AND sequence <= ? ORDER BY sequence DESC LIMIT 4`).all(roomId, source.sequence).reverse() : [];
  const addContext = db.prepare("INSERT INTO im_thread_context(thread_id, message_id, position) VALUES (?, ?, ?)");
  context.forEach((message, position) => addContext.run(id, String(message.id), position));
  touchRoom(db, roomId, now);
  roomEvent(events, roomId, "thread", id, id);
  if (firstBody !== null) insertMessage(db, events, roomId, id, memberId, firstBody, null, subjects, excerpts);
  return readThreadState(db, roomId, id);
}

/** Identity/cookie/Origin/SSE lifecycle belongs to the shared server transport. */
export function createImDomain({ db, identity, events }: ImDomainOptions) {
  createImSchema(db);
  db.function("im_lower", (value: unknown) => (typeof value === "string" ? value.toLowerCase() : null));
  const requireSession = (session: ImSession | null): ImSession => {
    if (!session || session.expires_at <= Date.now()) throw new ImError("im.unauthenticated", "IM session missing or expired", 401, { text_key: "workbench.local-collab.error.session-unavailable" });
    return session;
  };
  const readImBody = (request: IncomingMessage) => readJsonBody(request, {
    maxBytes: IM_REQUEST_MAX_BYTES,
    contentTypeError: () => new ImError("im.invalid_content_type", "Expected a JSON message request", 415, { text_key: "common.error.invalid" }),
    tooLargeError: () => new ImError("im.body_too_large", "IM request exceeds the local buffer limit", 413, { text_key: "workbench.local-collab.error.message-too-large", text_args: { bytes: IM_REQUEST_MAX_BYTES } }),
    invalidJsonError: () => new ImError("im.invalid_json", "Expected a JSON message object", 400, { text_key: "common.error.invalid" }),
    abortedError: () => new ImError("im.request_aborted", "IM request aborted", 400, { text_key: "workbench.local-collab.error.send-aborted" }),
    failedError: () => new ImError("im.request_failed", "Failed to read IM request", 400, { text_key: "workbench.local-collab.error.send-failed" }),
  });

  async function handleImRequest({ request, response, url, session, authorizeSubjects }: ImRequest): Promise<boolean> {
    if (url.pathname !== "/im/api" && !url.pathname.startsWith("/im/api/")) return false;
    if (request.method === "GET" && /^\/im\/api\/rooms\/[^/]+\/events$/.test(url.pathname)) return false;
    try {
      if (request.method !== "GET" && request.method !== "POST") {
        throw new ImError("im.server.method_not_allowed", "Method not allowed", 405, { text_key: "common.error.invalid" });
      }
      let parts: string[];
      try { parts = url.pathname.slice("/im/api/".length).split("/").map(decodeURIComponent); }
      catch { throw new ImError("im.invalid_path", "Invalid IM request path", 400, { text_key: "common.error.invalid" }); }
      if (parts.some(part => !/^[A-Za-z0-9_-]{1,128}$/.test(part))) throw new ImError("im.invalid_path", "Invalid IM request path", 400, { text_key: "common.error.invalid" });
      const current = requireSession(session);
      const body = request.method === "POST" ? await readImBody(request) : {};
      // Body reading yields. Recheck expiration before any domain operation.
      requireSession(current);
      const get = request.method === "GET";
      const currentMember = () => identity.requireMember(current);
      const runMutation = <T>(operation: (unchanged: () => void) => T, authorize: () => void): T =>
        mutate(db, events, current, parts.join("/"), body, operation, authorize);
      let result: unknown;
      if (parts.length === 1 && parts[0] === "session") {
        if (current.member_id) currentMember();
        result = get ? { member: identity.member(current) } : runMutation(() => {
          const named = identity.name(current, body.display_name);
          const memberRooms = db.prepare(`SELECT r.id AS room_id FROM im_rooms r WHERE ${ROOM_MEMBER_FILTER}`).all(named.member.id, named.member.id) as Array<{ room_id: string }>;
          for (const room of memberRooms) roomEvent(events, room.room_id, "member", named.member.id);
          return named;
        }, () => { if (current.member_id) currentMember(); });
      } else {
        const member = currentMember();
        if (parts.length === 3 && parts[0] === "projects" && parts[2] === "room" && !get) {
          result = ensureProjectRoom(db, parts[1]!, currentMember);
        } else if (parts.length === 1 && parts[0] === "rooms") {
          result = get ? { rooms: listRooms(db, member.id) } : runMutation(() => createRoom(db, events, member.id, body.title), currentMember);
        } else if (parts.length === 1 && parts[0] === "join" && !get) {
          result = runMutation(() => joinRoom(db, events, member.id, body.token), currentMember);
        } else if (parts[0] === "rooms" && parts[1]) {
          const roomId = parts[1];
          assertRoomMember(db, roomId, member.id);
          // Asked again inside the write: it can wait for the database while another process withdraws the access (C-09).
          const stillMember = () => { currentMember(); assertRoomMember(db, roomId, member.id); };
          const threadId = parts[2] === "threads" && parts[3] ? parts[3] : null;
          const createsThread = parts.length === 3 && parts[2] === "threads" && !get;
          const isMessages = (parts.length === 3 && parts[2] === "messages") || (parts.length === 5 && threadId && parts[4] === "messages");
          const subjects = body.subjects === undefined ? [] : messageSubjects(body.subjects);
          // A conclusion has its own answer to quoted words; anywhere else they are refused, never dropped unseen.
          const excerpts = body.excerpts === undefined || parts.at(-1) === "conclusions" ? [] : messageExcerpts(body.excerpts);
          let assertObjects: (() => void) | undefined;
          if (subjects.length || excerpts.length) {
            if (get || (!createsThread && !isMessages)) throw new ImError("im.invalid_subjects", "Objects and quoted words require a message", 400, { text_key: "workbench.local-collab.error.subjects-message-only" });
            if (!authorizeSubjects) throw new ImError("im.subjects_forbidden", "Subject authorization unavailable outside the local project discussion", 403, { text_key: "workbench.local-collab.error.subjects-project-only" });
            const projectId = roomProject(db, roomId, member.id);
            const assertRoom = () => {
              currentMember();
              if (roomProject(db, roomId, member.id) !== projectId) throw new ImError("im.forbidden", "Discussion no longer belongs to the current project", 403, { text_key: "workbench.local-collab.error.discussion-moved" });
              if (threadId) readThread(db, roomId, threadId);
            };
            assertRoom();
            const assertAuthorized = await authorizeSubjects(projectId, current, { subjects, sources: excerptSubjects(excerpts) }, assertRoom);
            assertObjects = () => { assertRoom(); assertAuthorized(); };
            // The same message in other key orders, or naming an object twice, is one request under its receipt.
            if (subjects.length) body.subjects = subjects;
            if (excerpts.length) body.excerpts = excerpts;
            assertObjects();
          }
          if (parts.length === 2 && get) result = readRoomState(db, roomId);
          else if (parts.length === 3 && parts[2] === "search" && get) {
            result = searchMessages(db, roomId, url.searchParams.get("q") ?? "",
              integerQuery(url.searchParams, "cursor", null), integerQuery(url.searchParams, "page_size", LIST_PAGE_SIZE, LIST_PAGE_MAX)!);
          } else if (parts.length === 3 && parts[2] === "read") {
            result = get ? readPositions(db, roomId, member.id) : runMutation(unchanged => {
              const message = readMessage(db, roomId, textInput(body.message_id, "id", 100));
              const changed = db.prepare(`INSERT INTO im_read_positions VALUES (?,?,?,?) ON CONFLICT(member_id,room_id,target)
                DO UPDATE SET sequence=excluded.sequence WHERE excluded.sequence > im_read_positions.sequence`).run(member.id, roomId, message.thread_id ?? "", message.sequence);
              if (!changed.changes) unchanged();
              return readPositions(db, roomId, member.id);
            }, stillMember);
          } else if (parts.length === 3 && parts[2] === "invite" && get) {
            result = inviteState(db, roomId, member.id);
          } else if (parts.length === 4 && parts[2] === "invite" && parts[3] === "rotate" && !get) {
            inviteState(db, roomId, member.id);
            const tokenHash = invitationTokenHash(body.token);
            runMutation(() => rotateInvite(db, events, roomId, tokenHash), () => { currentMember(); inviteState(db, roomId, member.id); });
            // A successful old receipt must never present its superseded link as current.
            result = inviteState(db, roomId, member.id);
          } else if (createsThread) {
            result = runMutation(() => createThread(db, events, roomId, member.id, body, subjects, excerpts), assertObjects ?? stillMember);
          } else if (parts.length === 4 && threadId && get) {
            result = readThreadState(db, roomId, threadId);
          } else if (isMessages) {
            result = get ? listMessages(db, roomId, threadId, integerQuery(url.searchParams, "before", null), integerQuery(url.searchParams, "limit", 50, 100)!)
              : runMutation(() => {
                if (threadId) readThread(db, roomId, threadId);
                const quote = body.quote_id ? live(readMessage(db, roomId, textInput(body.quote_id, "id", 100))) : null;
                const id = insertMessage(db, events, roomId, threadId, member.id, messageBody(body.body, subjects.length + excerpts.length > 0, "message"), null, subjects, excerpts, quote?.id ?? null);
                return { message: readMessage(db, roomId, id) };
              }, assertObjects ?? stillMember);
          } else if (parts.length === 5 && parts[2] === "messages" && (parts[4] === "edit" || parts[4] === "delete" || parts[4] === "restore") && !get) {
            const change = parts[4];
            result = runMutation(() => changeMessage(db, events, roomId, textInput(parts[3], "id", 100), member.id, change, body.body), stillMember);
          } else if (parts.length === 3 && parts[2] === "conclusions" && get) {
            result = listConclusions(db, roomId, integerQuery(url.searchParams, "cursor", null),
              integerQuery(url.searchParams, "page_size", LIST_PAGE_SIZE, LIST_PAGE_MAX)!, ids => readMessages(db, roomId, ids));
          } else if (((parts.length === 3 && parts[2] === "conclusions") || (parts.length === 5 && threadId && parts[4] === "conclusions")) && !get) {
            result = runMutation(() => recordConclusion(db, events, roomId, threadId, member.id, conclusionInput(body)), stillMember);
          } else if (parts.length === 5 && threadId && parts[4] === "share" && !get) {
            result = runMutation(() => {
              readThread(db, roomId, threadId);
              const reply = live(readMessage(db, roomId, textInput(body.message_id, "id", 100)));
              if (reply.thread_id !== threadId) throw new ImError("im.invalid_reply", "Reply belongs to another thread", 400, { text_key: "workbench.local-collab.error.invalid-reply" });
              const note = body.body === undefined || body.body === "" ? "" : textInput(body.body, "note");
              const id = insertMessage(db, events, roomId, null, member.id, note, reply.id, []);
              return { message: readMessage(db, roomId, id) };
            }, stillMember);
          } else throw new ImError("im.route_not_found", "IM route not found", 404, { text_key: "common.error.endpoint-not-found" });
          assertObjects?.();
        } else throw new ImError("im.route_not_found", "IM route not found", 404, { text_key: "common.error.endpoint-not-found" });
      }
      writeJson(response, 200, result);
    } catch (error) {
      const failure = collaborationRefusal(imRefusal(error));
      writeJson(response, failure.status, failure.body);
    }
    return true;
  }

  const roomOf = (projectId: string) => db.prepare<[string], { id: string; owner: string }>("SELECT r.id, p.owner_id AS owner FROM im_rooms r JOIN mw_projects p ON p.id = r.project_id WHERE r.project_id = ?").get(projectId);
  const topicsOf = (roomId: string) => new Map(db.prepare<[string], { id: string; title: string; number: number | null }>(`SELECT t.id, t.title, ${namesake} AS number FROM im_threads t WHERE t.room_id = ?`).all(roomId)
    .map(({ id, title, number }) => [id, { title, number }]));
  const discussionProject = (roomId: string, memberId: string) => {
    try { return roomProject(db, roomId, memberId); }
    catch (error) {
      if (error instanceof ImError) throw new ActionError("actions.forbidden", "Discussion no longer readable", { text_key: "workbench.local-collab.error.discussion-unavailable" });
      throw error;
    }
  };
  let told = (db.prepare("SELECT COALESCE(MAX(cursor),0) AS cursor FROM mw_events").get() as { cursor: number }).cursor;
  return {
    handleImRequest,
    /** What was deleted before the service started: only the place of each message is kept from now on. */
    forgetDeleted(): void {
      db.transaction(() => {
        const gone = db.prepare("SELECT id FROM im_messages WHERE deleted_at IS NOT NULL AND (body<>'' OR subjects_json<>'[]' OR shared_message_id IS NOT NULL OR quote_id IS NOT NULL OR EXISTS (SELECT 1 FROM im_message_excerpts e WHERE e.message_id=im_messages.id))").all() as { id: string }[];
        if (!gone.length) return;
        const ids = new Set(gone.map(row => row.id));
        const update = db.prepare("UPDATE im_receipts SET result_json=? WHERE rowid=?");
        const affected = db.prepare<[number], { rowid: number; result_json: string }>(`SELECT rowid,result_json FROM im_receipts WHERE rowid>? AND EXISTS (
          SELECT 1 FROM json_tree(result_json) part CROSS JOIN im_messages m ON m.id=part.atom WHERE ${REMOVED_REFERENCE}
        ) ORDER BY rowid LIMIT 16`);
        let after = 0;
        for (;;) {
          const batch = affected.all(after);
          if (!batch.length) break;
          for (const row of batch) {
            const clean = JSON.stringify(visibleReceipt(row.result_json, ids));
            if (clean !== row.result_json) update.run(clean, row.rowid);
            after = row.rowid;
          }
        }
        db.prepare("DELETE FROM im_message_excerpts WHERE message_id IN (SELECT id FROM im_messages WHERE deleted_at IS NOT NULL)").run();
        db.prepare("UPDATE im_messages SET body='',subjects_json='[]',shared_message_id=NULL,quote_id=NULL WHERE deleted_at IS NOT NULL").run();
      }).immediate();
    },
    /** For the owner of each project here: in its main discussion and in each topic, the newest message of someone else they have not read. */
    unreadByOwners: (): ImUnread[] => (db.prepare(`WITH said AS (
        SELECT MAX(n.sequence) AS sequence FROM im_messages n JOIN im_rooms r ON r.id = n.room_id JOIN mw_projects p ON p.id = r.project_id
        WHERE n.author_id <> p.owner_id AND n.deleted_at IS NULL GROUP BY n.room_id, n.thread_id)
      SELECT p.id AS project_id, COALESCE(t.title, p.title) AS title, ${namesake} AS topic_number, m.thread_id, m.id AS message_id, a.display_name AS author,
        CASE WHEN m.body <> '' THEN m.body ELSE COALESCE(shared.body, '') END AS body
      FROM said JOIN im_messages m ON m.sequence = said.sequence JOIN im_rooms r ON r.id = m.room_id JOIN mw_projects p ON p.id = r.project_id JOIN mw_members a ON a.id = m.author_id
      LEFT JOIN im_threads t ON t.id = m.thread_id LEFT JOIN im_messages shared ON shared.id = m.shared_message_id AND shared.deleted_at IS NULL
      WHERE m.sequence > COALESCE((SELECT q.sequence FROM im_read_positions q WHERE q.member_id = p.owner_id AND q.room_id = m.room_id AND q.target = COALESCE(m.thread_id, '')), 0)
      ORDER BY m.sequence`).all() as unknown as ImUnread[]).map(row => ({ ...row })),
    /** The projects whose discussion changed since this was last asked; null for a change of no one project (a member's name). */
    changedProjects(): (string | null)[] {
      const rows = db.prepare(`SELECT e.cursor, CASE e.scope_kind WHEN 'project' THEN e.scope_id ELSE r.project_id END AS project
        FROM mw_events e LEFT JOIN im_rooms r ON e.scope_kind = 'room' AND r.id = e.scope_id WHERE e.cursor > ? ORDER BY e.cursor`).all(told) as { cursor: number; project: string | null }[];
      told = rows.at(-1)?.cursor ?? told;
      return rows.length ? [...new Set(rows.map(row => row.project))] : [null];
    },
    assertRoomMember: (roomId: string, memberId: string): void => { assertRoomMember(db, roomId, memberId); },
    discussionProject,
    /** What was looked for in a project's room, or its latest topics: `lines` messages of each, for the person this Home belongs to; undefined where it has none. */
    find(projectId: string, query: string | undefined, lines: number): DiscussionFound | undefined {
      const room = roomOf(projectId);
      if (!room) return undefined;
      const needle = query?.toLowerCase() ?? null;
      const rows = db.prepare<unknown[], SaidRow & { more: number; last_at: string }>(`SELECT * FROM (SELECT said.*, ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY sequence DESC) AS place, COUNT(*) OVER (PARTITION BY thread_id) - ? AS more,
          (SELECT created_at FROM im_messages newest WHERE newest.room_id = ? AND newest.thread_id IS said.thread_id AND newest.deleted_at IS NULL ORDER BY newest.sequence DESC LIMIT 1) AS last_at
          FROM (${SAID}) said WHERE ? IS NULL OR instr(im_lower(text), ?) > 0) WHERE place <= ? ORDER BY last_at DESC, sequence DESC`)
        .all(lines, room.id, room.id, needle, needle, lines), topics = topicsOf(room.id), talks = new Map<string | null, DiscussionTalk>();
      for (const row of rows) {
        const talk = talks.get(row.thread_id);
        if (talk) talk.lines.push(lineOf(row, room.owner));
        else talks.set(row.thread_id, { thread_id: row.thread_id, topic: topics.get(row.thread_id ?? "") ?? null, last_at: row.last_at, lines: [lineOf(row, room.owner)], more: query === undefined ? 0 : Math.max(0, row.more) });
      }
      return { talks: [...talks.values()] };
    },
    /** Up to `count` messages of one topic on either side of one of them, or its latest, for the person this Home belongs to; undefined where it is not there. */
    near(projectId: string, threadId: string | null, messageId: string | undefined, count: number): DiscussionStretch | undefined {
      const room = roomOf(projectId);
      if (!room) return undefined;
      const at = messageId === undefined ? Number.MAX_SAFE_INTEGER
        : db.prepare<unknown[], { sequence: number }>("SELECT sequence FROM im_messages WHERE id = ? AND room_id = ? AND thread_id IS ? AND deleted_at IS NULL").get(messageId, room.id, threadId)?.sequence;
      if (at === undefined) return undefined;
      const side = (which: "<=" | ">", order: "DESC" | "ASC", limit: number) => db.prepare<unknown[], SaidRow>(`SELECT * FROM (${SAID}) WHERE thread_id IS ? AND sequence ${which} ? ORDER BY sequence ${order} LIMIT ?`).all(room.id, threadId, at, limit);
      const said = [...side("<=", "DESC", count + 1).reverse(), ...side(">", "ASC", count)];
      return said.length ? { topic: topicsOf(room.id).get(threadId ?? "") ?? null, said: said.map(row => lineOf(row, room.owner)) } : undefined;
    },
    /** One message of a project's room, for the person this Home belongs to. */
    messageIn(projectId: string, messageId: string) {
      const row = db.prepare<[string, string], {
        message_id: string; thread_id: string | null; author: string; body: string;
        topic: string | null; topic_number: number | null; sources: number;
      }>(`SELECT m.id AS message_id, m.thread_id, t.title AS topic, ${namesake} AS topic_number,
        (SELECT COUNT(*) FROM im_conclusion_sources WHERE message_id = COALESCE(shared.id, m.id)) AS sources,
        a.display_name AS author, COALESCE(${saidIn("m")}, ${saidIn("shared")}, '') AS body
        FROM im_messages m JOIN im_rooms r ON r.id = m.room_id JOIN mw_members a ON a.id = m.author_id
        LEFT JOIN im_messages shared ON shared.id = m.shared_message_id AND shared.room_id = m.room_id AND shared.deleted_at IS NULL
        LEFT JOIN im_threads t ON t.id = COALESCE(shared.thread_id, m.thread_id) AND t.room_id = m.room_id
        WHERE r.project_id = ? AND m.id = ? AND m.deleted_at IS NULL`).get(projectId, messageId);
      return row && { ...row };
    },
    discussionReferences(projectId: string, roomId: string, session: ImSession, views: readonly DiscussionMessagePart[]) {
      const member = identity.requireMember(requireSession(session));
      if (discussionProject(roomId, member.id) !== projectId) throw new ActionError("actions.forbidden", "Discussion project mismatch", { text_key: "workbench.local-collab.error.discussion-moved" });
      return objectReferences(db, roomId, views);
    },
  };
}

/** `title`: the topic's, or the project's for its main discussion (`thread_id` null). */
export interface ImUnread { project_id: string; title: string; topic_number?: number | null; thread_id: string | null; message_id: string; author: string; body: string }

export type ImDomain = ReturnType<typeof createImDomain>;
