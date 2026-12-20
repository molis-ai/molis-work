import { lstatSync } from "node:fs";
import {
  homeSqlitePath,
  homeTransaction,
  withHomeDatabase,
  type HomeTables,
  type PartitionLibrary,
} from "@molis-ai/molis-work-storage";

/** R8: default IM history page from the room messages protocol. Read one extra row to detect continuation. */
export const IM_HISTORY_PAGE_SIZE = 50;

export interface CloudRoom {
  id: string;
  projectId: string;
  tenantId: string;
  title: string;
  lastSequence: number;
}
export interface CloudMessage {
  id: string;
  roomId: string;
  sequence: number;
  body: string;
  clientId: string;
  threadId: string | null;
  authorUserId: string;
  authorDisplayName: string;
  createdAt: number;
  quoteId: string | null;
  sharedMessageId: string | null;
  retractedAt?: number | null;
}
export interface CloudThread {
  id: string;
  title: string;
  sourceMessageId: string | null;
  createdAt: number;
}
export interface Snapshot {
  room: CloudRoom;
  threads: CloudThread[];
  messages: CloudMessage[];
  reads: { target: string; sequence: number }[];
}
export interface Binding {
  project: string;
  room: string;
  tenant: string;
  remote: string;
  title: string;
  cursor: number;
  revoked: number;
}
export interface Queued {
  room: string;
  client: string;
  operation: string;
  payload: string;
}
export const CLOUD_IM_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: `
CREATE TABLE IF NOT EXISTS cloud_im_links(project TEXT PRIMARY KEY,room TEXT NOT NULL,tenant TEXT NOT NULL,remote TEXT NOT NULL,title TEXT NOT NULL,cursor INTEGER NOT NULL,revoked INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_im_messages(room TEXT NOT NULL,id TEXT NOT NULL,thread TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(room,id));
CREATE INDEX IF NOT EXISTS ix_cloud_im_history ON cloud_im_messages(room,thread,seq);
CREATE TABLE IF NOT EXISTS cloud_im_threads(room TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(room,id));
CREATE TABLE IF NOT EXISTS cloud_im_reads(room TEXT NOT NULL,target TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(room,target));
CREATE TABLE IF NOT EXISTS cloud_im_recovery(
  tenant TEXT NOT NULL,project TEXT NOT NULL,remote TEXT NOT NULL,room TEXT NOT NULL,client TEXT NOT NULL,own_body TEXT NOT NULL,
  PRIMARY KEY(tenant,room,client));
CREATE TABLE IF NOT EXISTS cloud_im_outbox(room TEXT NOT NULL,client TEXT NOT NULL,operation TEXT NOT NULL,payload TEXT NOT NULL,own_body TEXT NOT NULL,held INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(room,client));`,
};
export function withImCache<T>(home: string, work: (cache: CloudImCache) => T): T {
  return withHomeDatabase(
    home,
    CLOUD_IM_TABLES,
    (lib) =>
      homeTransaction(
        lib.writer,
        () => work(new CloudImCache(lib.writer)) as import("@molis-ai/molis-work-storage").HomeDatabaseResult<T>,
      ) as import("@molis-ai/molis-work-storage").HomeDatabaseResult<T>,
  );
}
/** Run against the IM cache only when `home/home.db` already exists, never initializing an uninitialized Home database. */
export function withExistingImCache<T>(home: string, fallback: T, work: (cache: CloudImCache) => T): T {
  if (!lstatSync(homeSqlitePath(home, "home"), { throwIfNoEntry: false })) return fallback;
  return withImCache(home, work);
}
export class CloudImCache {
  constructor(private db: PartitionLibrary["writer"]) {}
  link(project: string) {
    const row = this.db.prepare("SELECT * FROM cloud_im_links WHERE project=?").get(project);
    if (!row) return undefined;
    return {
      project: String(row.project), room: String(row.room), tenant: String(row.tenant),
      remote: String(row.remote), title: String(row.title), cursor: Number(row.cursor), revoked: Number(row.revoked)
    } satisfies Binding;
  }
  bind(project: string, room: CloudRoom) {
    this.db
      .prepare(
        "INSERT INTO cloud_im_links VALUES(?,?,?,?,?,0,0) ON CONFLICT(project) DO UPDATE SET room=excluded.room,tenant=excluded.tenant,remote=excluded.remote,title=excluded.title,cursor=0,revoked=0",
      )
      .run(project, room.id, room.tenantId, room.projectId, room.title);
  }
  save(room: string, messages: CloudMessage[], threads: CloudThread[], cursor?: number) {
    const message = this.db.prepare(`INSERT INTO cloud_im_messages VALUES(?,?,?,?,?)
      ON CONFLICT(room,id) DO UPDATE SET thread=excluded.thread,seq=excluded.seq,data=excluded.data
      WHERE excluded.seq > cloud_im_messages.seq
        OR (excluded.seq = cloud_im_messages.seq
          AND (json_extract(cloud_im_messages.data,'$.retractedAt') IS NULL
            OR json_extract(excluded.data,'$.retractedAt') IS NOT NULL))`);
    const thread = this.db.prepare("INSERT OR REPLACE INTO cloud_im_threads VALUES(?,?,?)");
    for (const m of messages) message.run(room, m.id, m.threadId ?? "", m.sequence, JSON.stringify(m));
    for (const t of threads) thread.run(room, t.id, JSON.stringify(t));
    if (cursor !== undefined)
      this.db.prepare("UPDATE cloud_im_links SET cursor=MAX(cursor,?) WHERE room=? AND revoked=0").run(cursor, room);
  }
  private preserveRecoverable(where: string, param: string): void {
    this.db.prepare(`INSERT INTO cloud_im_recovery(tenant,project,remote,room,client,own_body)
      SELECT l.tenant,l.project,l.remote,l.room,q.client,q.own_body FROM cloud_im_links l
      JOIN cloud_im_outbox q ON q.room=l.room
      WHERE ${where} AND q.held=0 AND q.own_body<>'' AND q.operation IN ('messages','threads')
        AND json_extract(q.payload,'$.clientId')=q.client AND json_extract(q.payload,'$.body')=q.own_body
      ON CONFLICT(tenant,room,client) DO NOTHING`).run(param);
  }
  revoke(room: string) {
    // Save verified own pending drafts before clearing payload so a subsequent isolateTenant() never loses them (Decision 91 / D6).
    this.preserveRecoverable("l.room=?", room);
    this.db.prepare("DELETE FROM cloud_im_messages WHERE room=?").run(room);
    this.db.prepare("DELETE FROM cloud_im_threads WHERE room=?").run(room);
    this.db.prepare("DELETE FROM cloud_im_reads WHERE room=?").run(room);
    this.db.prepare("UPDATE cloud_im_outbox SET held=1,payload='{}' WHERE room=?").run(room);
    this.db.prepare("UPDATE cloud_im_links SET title='',cursor=0,revoked=1 WHERE room=?").run(room);
  }
  /** Called inside withImCache's transaction. Only pending text explicitly supplied by this account can leave the room. */
  isolateTenant(tenant: string): void {
    this.preserveRecoverable("l.tenant=?", tenant);
    const rooms = this.db.prepare("SELECT DISTINCT room FROM cloud_im_links WHERE tenant=?").all(tenant);
    for (const row of rooms) {
      const room = String(row.room);
      this.revoke(room);
      this.db.prepare("DELETE FROM cloud_im_outbox WHERE room=?").run(room);
    }
  }
  recoveryDrafts(tenant: string) {
    return this.db.prepare("SELECT project,remote,room,client,own_body FROM cloud_im_recovery WHERE tenant=? ORDER BY rowid")
      .all(tenant).map(row => {
        const {project,remote,room,client,own_body} = row;
        if (typeof project !== "string" || !project || typeof remote !== "string" || !remote || typeof room !== "string" || !room ||
            typeof client !== "string" || !client || typeof own_body !== "string" || !own_body) throw new Error("TEAM_DRAFT_UNREADABLE");
        return {project,remote,room,client,text:own_body};
      });
  }
  confirmRecovery(tenant: string, room: string, client: string) {
    this.db.prepare("DELETE FROM cloud_im_recovery WHERE tenant=? AND room=? AND client=?").run(tenant,room,client);
  }
  messages(room: string, thread: string, before: number) {
    return this.db
      .prepare("SELECT data FROM cloud_im_messages WHERE room=? AND thread=? AND seq<? ORDER BY seq DESC LIMIT ?")
      .all(room, thread, before, IM_HISTORY_PAGE_SIZE + 1)
      .map((row) => JSON.parse(String(row.data)) as CloudMessage);
  }
  message(room: string, id: string) {
    const row = this.db.prepare("SELECT data FROM cloud_im_messages WHERE room=? AND id=?").get(room, id);
    return row ? (JSON.parse(String(row.data)) as CloudMessage) : null;
  }
  byClient(room: string, user: string, client: string) {
    const row = this.db
      .prepare(
        "SELECT data FROM cloud_im_messages WHERE room=? AND json_extract(data,'$.authorUserId')=? AND json_extract(data,'$.clientId')=?",
      )
      .get(room, user, client);
    return row ? (JSON.parse(String(row.data)) as CloudMessage) : null;
  }
  threads(room: string) {
    return this.db
      .prepare("SELECT data FROM cloud_im_threads WHERE room=?")
      .all(room)
      .map((row) => JSON.parse(String(row.data)) as CloudThread);
  }
  positions(room: string) {
    return Object.fromEntries(
      this.db
        .prepare("SELECT target,seq FROM cloud_im_reads WHERE room=?")
        .all(room)
        .map((row) => [String(row.target).replace(/^main$|^thread:/g, ""), Number(row.seq)]),
    );
  }
  read(room: string, target: string, seq: number) {
    this.db
      .prepare(
        "INSERT INTO cloud_im_reads VALUES(?,?,?) ON CONFLICT(room,target) DO UPDATE SET seq=MAX(seq,excluded.seq)",
      )
      .run(room, target, seq);
  }
  enqueue(room: string, client: string, op: string, body: unknown, ownBody: string) {
    this.db
      .prepare(
        "INSERT INTO cloud_im_outbox(room,client,operation,payload,own_body) VALUES(?,?,?,?,?) ON CONFLICT(room,client) DO NOTHING",
      )
      .run(room, client, op, JSON.stringify(body), ownBody);
  }
  pending(room: string) {
    return this.db
      .prepare("SELECT * FROM cloud_im_outbox WHERE room=? AND held=0 ORDER BY rowid")
      .all(room).map((row): Queued => ({
        room: String(row.room), client: String(row.client), operation: String(row.operation), payload: String(row.payload)
      }));
  }
  drafts(room: string) {
    return this.db
      .prepare("SELECT own_body FROM cloud_im_outbox WHERE room=? AND held=1 AND own_body<>'' ORDER BY rowid")
      .all(room)
      .map((r) => String(r.own_body));
  }
  ack(room: string, key: string) {
    this.db.prepare("DELETE FROM cloud_im_outbox WHERE room=? AND client=?").run(room, key);
  }
}
