import { createHash, randomUUID } from "node:crypto";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { ImReadState, ImMessage, ImRoom, ImThreadState } from "@molis-ai/molis-work-contracts/services/im";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ImDatabase, ImEvents, ImSession } from "./types.js";
import { clientId, ImError, textInput } from "./errors.js";
import { invitationTokenHash } from "./invites.js";
import { ImReads } from "./reads.js";
import { messageBody } from "./subjects.js";

export class ImWrites {
  constructor(private readonly db: ImDatabase, private readonly reads: ImReads, private readonly events: ImEvents) {}

  markRead(roomId: string, memberId: string, messageId: string, unchanged: () => void): ImReadState {
    const message = this.reads.message(roomId,messageId);
    const changed = this.db.prepare(`INSERT INTO im_read_positions VALUES (?,?,?,?) ON CONFLICT(member_id,room_id,target)
      DO UPDATE SET sequence=excluded.sequence WHERE excluded.sequence > im_read_positions.sequence`).run(memberId,roomId,message.thread_id ?? '',message.sequence);
    if (!changed.changes) unchanged();
    return this.reads.readPositions(roomId,memberId);
  }

  memberChanged(memberId: string): void {
    const rooms = this.db.prepare(`SELECT r.id AS room_id FROM im_rooms r WHERE
      (r.project_id IS NULL AND EXISTS(SELECT 1 FROM im_members m WHERE m.room_id=r.id AND m.member_id=?))
      OR (r.project_id IS NOT NULL AND EXISTS(SELECT 1 FROM mw_access a WHERE a.project_id=r.project_id AND a.member_id=?))`).all(memberId, memberId) as Array<{ room_id: string }>;
    for (const room of rooms) this.event(room.room_id, "member", memberId);
  }

  mutate<T>(session: ImSession, pathname: string, body: Record<string, unknown>, operation: (unchanged: () => void) => T, authorize?: () => void): T {
    const key = clientId(body.client_id);
    const fingerprint = hash(`${pathname}\n${JSON.stringify(Object.fromEntries(Object.entries(body).sort(([a], [b]) => compareCodeUnits(a, b))))}`);
    const previousMemberId = session.member_id;
    try {
      const committed = this.db.transaction(() => {
        // A receipt proves a past commit, never permission to read it now.
        authorize?.();
        // Recovery issues a new session for the same member; its pending sends
        // must reuse the original receipt. Anonymous naming remains session-scoped.
        const prior = (session.member_id
          ? this.db.prepare(`SELECT r.fingerprint,r.result_json FROM im_receipts r JOIN mw_sessions s ON s.id=r.session_id
              WHERE s.member_id=? AND r.client_id=?`).get(session.member_id,key)
          : this.db.prepare("SELECT fingerprint,result_json FROM im_receipts WHERE session_id=? AND client_id=?").get(session.id,key)) as { fingerprint: string; result_json: string } | undefined;
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw new ImError("im.client_id_conflict", "IM client request ID reused for a different operation", 409, { text_key: "workbench.local-collab.error.request-conflict" });
          return { result: JSON.parse(prior.result_json) as T, replayed: true };
        }
        let unchanged = false;
        const result = operation(() => { unchanged = true; });
        if (unchanged) return { result, replayed: true };
        this.db.prepare("INSERT INTO im_receipts(session_id, client_id, fingerprint, result_json) VALUES (?, ?, ?, ?)")
          .run(session.id, key, fingerprint, JSON.stringify(result));
        return { result, replayed: false };
      }).immediate();
      // Notifications are hints; a failed notification must never undo a committed message.
      if (!committed.replayed) try { this.events.notify(); } catch { /* A later reconnect reads durable events. */ }
      return committed.result;
    } catch (error) { session.member_id = previousMemberId; throw error; }
  }

  createRoom(memberId: string, value: unknown): { room: ImRoom } {
    const title = textInput(value, "room"), id = randomUUID(), now = new Date().toISOString();
    this.db.prepare("INSERT INTO im_rooms(id, title, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, title, memberId, now, now);
    this.db.prepare("INSERT INTO im_members(room_id, member_id, joined_at) VALUES (?, ?, ?)").run(id, memberId, now);
    this.event(id, "member", memberId);
    return { room: this.reads.room(id) };
  }

  join(memberId: string, value: unknown): { room: ImRoom } {
    // The join takes a current credential only: 64 lowercase hex digits, hashed here as the one that rotates invitations does.
    const tokenHash = invitationTokenHash(value);
    const room = this.db.prepare<unknown[], { id: string }>("SELECT id FROM im_rooms WHERE invite_token_hash = ?").get(tokenHash);
    if (room && this.reads.room(room.id).project_id) throw new ImError("im.project_invite", "Project discussion requires a project invitation", 403, { text_key: "workbench.local-collab.error.project-invite-required" });
    if (!room) throw new ImError("im.invite_not_found", "Room invitation not found", 404, { text_key: "workbench.local-collab.error.room-invite-expired" });
    const roomId = String(room.id);
    const added = this.db.prepare("INSERT OR IGNORE INTO im_members(room_id, member_id, joined_at) VALUES (?, ?, ?)")
      .run(roomId, memberId, new Date().toISOString());
    if (added.changes) this.event(roomId, "member", memberId);
    return { room: this.reads.room(roomId) };
  }

  createThread(roomId: string, memberId: string, body: Record<string, unknown>, subjects: readonly ActionSubject[]): ImThreadState {
    const title = textInput(body.title, "thread");
    const source = body.source_message_id ? this.reads.message(roomId, textInput(body.source_message_id, "id", 100)) : null;
    const firstBody = body.body === undefined && !subjects.length ? null : messageBody(body.body === undefined ? "" : body.body, subjects, "first");
    if (!source && firstBody === null) throw new ImError("im.empty_thread", "Thread lacks a source or initial message", 400, { text_key: "workbench.local-collab.error.first-message-required" });
    if (source && source.thread_id !== null) throw new ImError("im.invalid_source", "Cannot start a thread from a thread reply", 400, { text_key: "workbench.local-collab.error.invalid-source" });
    const id = randomUUID(), now = new Date().toISOString();
    this.db.prepare(`INSERT INTO im_threads(id, room_id, title, source_message_id, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, roomId, title, source?.id ?? null, memberId, now, now);
    const context = source ? this.db.prepare<unknown[], { id: string }>(`SELECT id FROM im_messages WHERE room_id = ? AND thread_id IS NULL
      AND sequence <= ? ORDER BY sequence DESC LIMIT 4`).all(roomId, source.sequence).reverse() : [];
    context.forEach((message, position) => this.db.prepare("INSERT INTO im_thread_context(thread_id, message_id, position) VALUES (?, ?, ?)")
      .run(id, String(message.id), position));
    this.touch(roomId, now);
    this.event(roomId, "thread", id, id);
    if (firstBody !== null) this.insertMessage(roomId, id, memberId, firstBody, null, subjects);
    return this.reads.threadState(roomId, id);
  }

  send(roomId: string, threadId: string | null, memberId: string, value: unknown, subjects: readonly ActionSubject[], quoteId?: unknown): { message: ImMessage } {
    if (threadId) this.reads.thread(roomId, threadId);
    const quote = quoteId ? this.reads.message(roomId, textInput(quoteId, "id", 100)) : null;
    return this.insertMessage(roomId, threadId, memberId, messageBody(value, subjects, "message"), null, subjects, quote?.id ?? null);
  }

  share(roomId: string, threadId: string, memberId: string, body: Record<string, unknown>): { message: ImMessage } {
    this.reads.thread(roomId, threadId);
    const reply = this.reads.message(roomId, textInput(body.message_id, "id", 100));
    if (reply.thread_id !== threadId) throw new ImError("im.invalid_reply", "Reply belongs to another thread", 400, { text_key: "workbench.local-collab.error.invalid-reply" });
    const note = body.body === undefined || body.body === "" ? "" : textInput(body.body, "note");
    return this.insertMessage(roomId, null, memberId, note, reply.id, []);
  }

  private insertMessage(roomId: string, threadId: string | null, memberId: string, body: string, sharedId: string | null, subjects: readonly ActionSubject[], quoteId: string | null = null): { message: ImMessage } {
    const id = randomUUID(), now = new Date().toISOString();
    this.db.prepare(`INSERT INTO im_messages(id, room_id, thread_id, author_id, body, shared_message_id, created_at, quote_id, subjects_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, roomId, threadId, memberId, body, sharedId, now, quoteId, JSON.stringify(subjects));
    this.touch(roomId, now);
    if (threadId) this.db.prepare("UPDATE im_threads SET updated_at = ? WHERE id = ?").run(now, threadId);
    this.event(roomId, "message", id, threadId);
    return { message: this.reads.message(roomId, id) };
  }

  private touch(roomId: string, now: string): void { this.db.prepare("UPDATE im_rooms SET updated_at = ? WHERE id = ?").run(now, roomId); }
  private event(roomId: string, kind: string, entityId: string, threadId: string | null = null): void {
    this.events.append({ scopeKind: "room", scopeId: roomId, kind, entityId, ...(threadId ? { threadId } : {}) });
  }
}

function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
