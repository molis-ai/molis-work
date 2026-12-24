import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { sha256Hex, transaction, type ServerDatabase } from "./database.js";
import { ImError, textInput } from "./errors.js";

export interface Member { id: string; display_name: string }
export interface Session { id: string; member_id: string | null; expires_at: number }
export type Role = "owner" | "editor" | "viewer";
const AGE = 30 * 24 * 3600;
const RENEW_AFTER_MS = 24 * 3600 * 1000;
const ANONYMOUS_WINDOW_MS = 60_000;
const ANONYMOUS_MAX_PER_WINDOW = 30;
const ANONYMOUS_MAX_TRACKED_KEYS = 4096;
const ANONYMOUS_PURGE_INTERVAL_MS = 60_000;
export const memberClientId = (id: string): string => `runtime:cross-device:${id}`;

export class Identity {
  private readonly cookieName: string;
  private readonly anonymousWindows = new Map<string, number[]>();
  private lastAnonymousPurgeAt = 0;
  constructor(readonly db: ServerDatabase, private readonly now = Date.now) {
    this.cookieName = "molis_work_session_" + (db.prepare("SELECT cookie_suffix FROM mw_server_identity WHERE singleton=1").get() as {cookie_suffix:string}).cookie_suffix;
  }
  private token(request: IncomingMessage): string | null {
    const token = request.headers.cookie?.split(";").map(v => v.trim()).find(v => v.startsWith(this.cookieName + "="))?.slice(this.cookieName.length + 1);
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  }
  session(request: IncomingMessage): Session | null {
    const token = this.token(request);
    if (!token) return null;
    return this.db.prepare("SELECT id,member_id,expires_at FROM mw_sessions WHERE token_hash=? AND revoked=0 AND expires_at>?").get(sha256Hex(token), this.now()) as Session ?? null;
  }
  active(session: Session): Session {
    const fresh = this.db.prepare("SELECT id,member_id,expires_at FROM mw_sessions WHERE id=? AND revoked=0 AND expires_at>?").get(session.id, this.now()) as Session | undefined;
    if (!fresh || fresh.member_id !== session.member_id) throw new ImError("im.identity.unauthenticated", "Device session expired or replaced", 401, { text_key: "workbench.local-collab.error.device-expired" });
    return fresh;
  }
  requireMember(session: Session): Member {
    this.active(session);
    const member = this.member(session);
    if (!member) throw new ImError("im.identity.unauthenticated", "Device or member identity missing", 401, { text_key: "workbench.local-collab.error.identity-required" });
    return member;
  }
  require(request: IncomingMessage, named = true): Session {
    const session = this.session(request);
    if (!session || (named && !session.member_id)) throw new ImError("im.identity.unauthenticated", "No connected device session", 401, { text_key: "workbench.local-collab.error.device-required" });
    return session;
  }
  member(session: Session): Member | null {
    return session.member_id ? this.db.prepare("SELECT id,display_name FROM mw_members WHERE id=?").get(session.member_id) as Member ?? null : null;
  }
  createMember(name: string): Member {
    const member = { id: randomUUID(), display_name: textInput(name, "name") };
    this.db.prepare("INSERT INTO mw_members VALUES (?,?)").run(member.id, member.display_name);
    return member;
  }
  name(session: Session, value: unknown): { member: Member } {
    this.active(session);
    return transaction(this.db, () => {
      const name = textInput(value, "name"), member = this.member(session) ?? this.createMember(name);
      this.db.prepare("UPDATE mw_members SET display_name=? WHERE id=?").run(name, member.id);
      this.db.prepare("UPDATE mw_sessions SET member_id=? WHERE id=?").run(member.id, session.id);
      return { member: { ...member, display_name: name } };
    });
  }
  private issue(memberId: string | null, label: string, response: ServerResponse, secure: boolean): Session {
    const token = randomBytes(32).toString("base64url");
    const session = { id: randomUUID(), member_id: memberId, expires_at: this.now() + AGE * 1000 };
    this.db.prepare("INSERT INTO mw_sessions(id,member_id,token_hash,label,expires_at) VALUES (?,?,?,?,?)").run(session.id, memberId, sha256Hex(token), label, session.expires_at);
    response.setHeader("set-cookie", this.cookie(token, secure));
    return session;
  }
  private cookie(token: string, secure: boolean): string {
    return `${this.cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${AGE}${secure ? "; Secure" : ""}`;
  }
  /**
   * Starts a member's thirty days again while the device is in use, at most once a day. One that has expired or was revoked stays ended,
   * and a request another site or local port made with the cookie is not use.
   */
  renew(request: IncomingMessage, response: ServerResponse, secure: boolean): void {
    const site = request.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") return;
    const token = this.token(request), session = this.session(request), expires_at = this.now() + AGE * 1000;
    if (!token || !session?.member_id || expires_at - session.expires_at < RENEW_AFTER_MS) return;
    this.db.prepare("UPDATE mw_sessions SET expires_at=? WHERE id=?").run(expires_at, session.id);
    response.appendHeader("set-cookie", this.cookie(token, secure));
  }
  /** Removes expired or revoked anonymous sessions that hold no receipts or invitation codes. */
  purgeExpiredAnonymousSessions(force = false): number {
    const current = this.now();
    if (!force && current - this.lastAnonymousPurgeAt < ANONYMOUS_PURGE_INTERVAL_MS) return 0;
    this.lastAnonymousPurgeAt = current;
    const result = this.db.prepare(
      `DELETE FROM mw_sessions
       WHERE member_id IS NULL
         AND (expires_at <= ? OR revoked = 1)
         AND NOT EXISTS (SELECT 1 FROM im_receipts r WHERE r.session_id = mw_sessions.id)
         AND NOT EXISTS (SELECT 1 FROM mw_codes c WHERE c.creator_session = mw_sessions.id)`,
    ).run(current);
    return Number(result.changes);
  }
  private admitAnonymousSession(request: IncomingMessage): void {
    const current = this.now();
    const cutoff = current - ANONYMOUS_WINDOW_MS;
    const key = request.socket?.remoteAddress || "unknown";
    const existing = this.anonymousWindows.get(key);
    const recent = existing ? existing.filter(timestamp => timestamp > cutoff) : [];
    if (recent.length >= ANONYMOUS_MAX_PER_WINDOW) {
      this.anonymousWindows.set(key, recent);
      throw new ImError("im.server.rate_limited", "Anonymous session request limit reached", 429, { text_key: "common.error.rate-limited" });
    }
    recent.push(current);
    if (this.anonymousWindows.has(key)) this.anonymousWindows.delete(key);
    else if (this.anonymousWindows.size >= ANONYMOUS_MAX_TRACKED_KEYS) {
      for (const [trackedKey, timestamps] of this.anonymousWindows) {
        if (!timestamps.some(timestamp => timestamp > cutoff)) this.anonymousWindows.delete(trackedKey);
      }
      if (this.anonymousWindows.size >= ANONYMOUS_MAX_TRACKED_KEYS) {
        const oldest = this.anonymousWindows.keys().next().value;
        if (oldest !== undefined) this.anonymousWindows.delete(oldest);
      }
    }
    this.anonymousWindows.set(key, recent);
  }
  ensure(request: IncomingMessage, response: ServerResponse, secure: boolean): Session {
    const existing = this.session(request);
    if (existing) return existing;
    this.admitAnonymousSession(request);
    this.purgeExpiredAnonymousSessions();
    return this.issue(null, "Browser", response, secure);
  }
  code(kind: "bootstrap" | "pair" | "invite", memberId: string, input: { projectId?: string; role?: Role; session?: Session } = {}): { code: string; expires_at: number } {
    if (input.session) this.requireMember(input.session);
    const code = randomBytes(24).toString("base64url"), expires_at = this.now() + 10 * 60 * 1000;
    this.db.prepare("INSERT INTO mw_codes(hash,kind,member_id,project_id,role,creator_session,expires_at) VALUES (?,?,?,?,?,?,?)")
      .run(sha256Hex(code), kind, memberId, input.projectId ?? null, input.role ?? null, input.session?.id ?? null, expires_at);
    return { code, expires_at };
  }
  connect(
    input: { code: unknown; display_name: unknown; device_label: unknown },
    request: IncomingMessage,
    response: ServerResponse,
    secure: boolean,
    onRevoked?: (sessionId: string) => void,
  ): Session {
    const code = textInput(input.code, "code", 80), label = textInput(input.device_label, "device"), name = textInput(input.display_name, "name");
    let revokedSessionId: string | null = null;
    const next = transaction(this.db, () => {
      const invitation = this.db.prepare("SELECT * FROM mw_codes WHERE hash=? AND consumed=0 AND expires_at>?").get(sha256Hex(code), this.now()) as {kind:string; member_id:string; project_id:string|null; role:Role; creator_session:string|null} | undefined;
      if (!invitation) throw new ImError("im.identity.code_invalid", "Pairing or invitation code used or expired", 401, { text_key: "workbench.local-collab.error.code-expired" });
      if (invitation.creator_session && !this.db.prepare("SELECT 1 FROM mw_sessions WHERE id=? AND revoked=0 AND expires_at>?").get(invitation.creator_session, this.now())) throw new ImError("im.identity.code_invalid", "Issuing device disconnected", 401, { text_key: "workbench.local-collab.error.issuer-disconnected" });
      const existing = this.session(request);
      let memberId = invitation.member_id;
      if (invitation.kind === "invite") {
        const owner = this.db.prepare("SELECT owner_id FROM mw_projects WHERE id=?").get(invitation.project_id) as {owner_id:string} | undefined;
        if (owner?.owner_id !== invitation.member_id) throw new ImError("im.identity.code_invalid", "Invitation owner changed", 403, { text_key: "workbench.local-collab.error.invite-expired" });
        memberId = existing?.member_id ?? this.createMember(name).id;
        this.db.prepare("INSERT INTO mw_access VALUES (?,?,?) ON CONFLICT(project_id,member_id) DO UPDATE SET role=CASE WHEN role='owner' THEN role ELSE excluded.role END")
          .run(invitation.project_id, memberId, invitation.role);
      }
      this.db.prepare("UPDATE mw_codes SET consumed=1 WHERE hash=?").run(sha256Hex(code));
      if (existing) {
        this.db.prepare("UPDATE mw_sessions SET revoked=1 WHERE id=?").run(existing.id);
        revokedSessionId = existing.id;
      }
      return this.issue(memberId, label, response, secure);
    });
    if (revokedSessionId) onRevoked?.(revokedSessionId);
    return next;
  }
  access(session: Session, projectId: string, minimum: Role = "viewer"): Role {
    const member = this.requireMember(session);
    const role = this.roleOf(projectId, member.id);
    if (!role || (minimum === "owner" && role !== "owner") || (minimum === "editor" && role === "viewer")) throw new ImError("im.identity.forbidden", "Project access revoked or insufficient", 403, { text_key: "workbench.local-collab.error.project-denied" });
    return role;
  }
  /** The role a member holds in a project, or null when they have none (never invited, or the access was withdrawn). */
  roleOf(projectId: string, memberId: string): Role | null {
    return (this.db.prepare("SELECT role FROM mw_access WHERE project_id=? AND member_id=?").get(projectId, memberId) as {role:Role} | undefined)?.role ?? null;
  }
  hasMember(memberId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM mw_members WHERE id=?").get(memberId));
  }
  /** Every member with the projects they can reach: a member with no project appears once, with `project_id` and `role` null. */
  memberAccess(): Array<{ id: string; display_name: string; project_id: string | null; role: Role | null }> {
    return this.db.prepare("SELECT m.id,m.display_name,a.project_id,a.role FROM mw_members m LEFT JOIN mw_access a ON a.member_id=m.id").all() as Array<{id:string;display_name:string;project_id:string|null;role:Role|null}>;
  }
  devices(session: Session) {
    const member = this.requireMember(session);
    return (this.db.prepare("SELECT id,label FROM mw_sessions WHERE member_id=? AND revoked=0 AND expires_at>? ORDER BY rowid").all(member.id, this.now()) as {id:string;label:string}[]).map(d => ({...d,current:d.id === session.id}));
  }
  revokeDevice(session: Session, deviceId: string): boolean {
    const member = this.requireMember(session);
    return this.db.prepare("UPDATE mw_sessions SET revoked=1 WHERE id=? AND member_id=? AND revoked=0").run(deviceId, member.id).changes > 0;
  }
}
