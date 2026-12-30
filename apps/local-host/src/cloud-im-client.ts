import { lstatSync } from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { catalogAuthorities } from "./team-project-scope.js";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import type { DiscussionFound, DiscussionLine, DiscussionStretch, DiscussionTalk } from "@molis-ai/molis-work-contracts/services/im";
import { resolveSyncEndpoint } from "@molis-ai/molis-work-module-sync-replication";
import { actionErrorFromResponse, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import {
  homeSqlitePath,
  homeTransaction,
  withHomeDatabase,
  type HomeDatabaseResult,
  type HomeTables,
  type PartitionLibrary,
} from "@molis-ai/molis-work-storage";
import { configuredAccountEnvironment, configuredSyncOrigin, localEnvironmentName } from "./active-release-profile.js";
import { homeListeners } from "@molis-ai/molis-work-host-base";
import type { PersonalAccountLease } from "./personal-auth.js";
import { platformChanged } from "./platform-sync-catalog.js";

// ── Cloud service endpoint ───────────────────────────────────────────────────────────────────────────────────────────

export function cloudServiceEndpoint() {
  const managed = configuredAccountEnvironment({});
  const origin = configuredSyncOrigin();
  const config = managed
    ? { origin, local: localEnvironmentName() === "dev" && Boolean(origin) }
    : { origin: process.env.MOLIS_WORK_SYNC_ORIGIN, local: process.env.MOLIS_WORK_SYNC_LOCAL === "1" };
  const endpoint = resolveSyncEndpoint(config);
  return endpoint ? { endpoint, localOrigin: config.local ? endpoint : undefined } : null;
}

// ── Cloud IM SQLite cache ────────────────────────────────────────────────────────────────────────────────────────────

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
  /** Where the older topics start; null when these are all. */
  nextThread: string | null;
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
/** One message its author can still see, take back or delete: it waits for the connection, or the server refused it for good. */
export interface WaitingMessage extends Queued {
  /** The author's own words, exactly as written. */
  text: string;
  /** The status the server refused it with; 0 while it waits. */
  refused: number;
}

// `cloud_im_outbox.held`: 0 waits to be sent, 1 is a draft kept from a discussion that closed, any other value is the status the
// server refused the message with. Only 0 is ever sent.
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
    lib => homeTransaction(lib.writer, () => work(new CloudImCache(lib.writer)) as HomeDatabaseResult<T>) as HomeDatabaseResult<T>,
  );
}

/** Run against the IM cache only when `home/home.db` already exists, never initializing an uninitialized Home database. */
export function withExistingImCache<T>(home: string, fallback: T, work: (cache: CloudImCache) => T): T {
  if (!lstatSync(homeSqlitePath(home, "home"), { throwIfNoEntry: false })) return fallback;
  return withImCache(home, work);
}

/** The server counts in seconds. */
const saidAt = (seconds: number) => new Date(seconds * 1000).toISOString();
const cloudLine = ({ id, authorDisplayName, authorUserId, createdAt, body }: CloudMessage, user: string): DiscussionLine =>
  ({ message_id: id, author: authorDisplayName, mine: authorUserId === user, at: saidAt(createdAt), text: body });

const imLowerReady = new WeakSet<object>();

export class CloudImCache {
  constructor(private db: PartitionLibrary["writer"]) {}
  link(project: string) {
    const row = this.db.prepare("SELECT * FROM cloud_im_links WHERE project=?").get(project);
    if (!row) return undefined;
    return {
      project: String(row.project), room: String(row.room), tenant: String(row.tenant),
      remote: String(row.remote), title: String(row.title), cursor: Number(row.cursor), revoked: Number(row.revoked),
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
  /** What waits, and what the server could not take as written (400). One the team's policy refused (403) was decided there and stays there. */
  private preserveRecoverable(where: string, param: string): void {
    this.db.prepare(`INSERT INTO cloud_im_recovery(tenant,project,remote,room,client,own_body)
      SELECT l.tenant,l.project,l.remote,l.room,q.client,q.own_body FROM cloud_im_links l
      JOIN cloud_im_outbox q ON q.room=l.room
      WHERE ${where} AND q.held IN (0,400) AND q.own_body<>'' AND q.operation IN ('messages','threads')
        AND json_extract(q.payload,'$.clientId')=q.client AND json_extract(q.payload,'$.body')=q.own_body
      ON CONFLICT(tenant,room,client) DO NOTHING`).run(param);
  }
  holdProjectWrites(room: string) {
    this.preserveRecoverable("l.room=?", room);
    this.db.prepare("UPDATE cloud_im_outbox SET held=1,payload='{}' WHERE room=?").run(room);
  }
  revoke(room: string) {
    // Save verified own drafts before clearing payload so a subsequent isolateTenant() never loses them (Decision 91 / D6).
    this.holdProjectWrites(room);
    this.db.prepare("DELETE FROM cloud_im_messages WHERE room=?").run(room);
    this.db.prepare("DELETE FROM cloud_im_threads WHERE room=?").run(room);
    this.db.prepare("DELETE FROM cloud_im_reads WHERE room=?").run(room);
    this.db.prepare("UPDATE cloud_im_links SET title='',cursor=0,revoked=1 WHERE room=?").run(room);
  }
  /** Called inside withImCache's transaction. Only unsent text explicitly supplied by this account can leave the room. */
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
        const { project, remote, room, client, own_body } = row;
        if (typeof project !== "string" || !project || typeof remote !== "string" || !remote || typeof room !== "string" || !room
          || typeof client !== "string" || !client || typeof own_body !== "string" || !own_body) throw new Error("TEAM_DRAFT_UNREADABLE");
        return { project, remote, room, client, text: own_body };
      });
  }
  confirmRecovery(tenant: string, room: string, client: string) {
    this.db.prepare("DELETE FROM cloud_im_recovery WHERE tenant=? AND room=? AND client=?").run(tenant, room, client);
  }
  messages(room: string, thread: string, before: number) {
    return this.db
      .prepare("SELECT data FROM cloud_im_messages WHERE room=? AND thread=? AND seq<? ORDER BY seq DESC LIMIT ?")
      .all(room, thread, before, IM_HISTORY_PAGE_SIZE + 1)
      .map(row => JSON.parse(String(row.data)) as CloudMessage);
  }
  message(room: string, id: string) {
    const row = this.db.prepare("SELECT data FROM cloud_im_messages WHERE room=? AND id=?").get(room, id);
    return row ? (JSON.parse(String(row.data)) as CloudMessage) : null;
  }
  /** Its topics by id. Those of one name are told apart by a number, from the second one on. */
  private topics(room: string): Map<string, { title: string; number: number | null }> {
    const seen = new Map<string, number>();
    return new Map(this.threads(room).sort((a, b) => a.createdAt - b.createdAt).map(({ id, title }) => {
      const count = (seen.get(title) ?? 0) + 1;
      seen.set(title, count);
      return [id, { title, number: count > 1 ? count : null }];
    }));
  }
  /**
   * What was looked for in what this device has of a room, or its latest topics: `lines` messages of each. `user`: whose own words are told apart.
   * Whether that is all of the room cannot be told: its server numbers the messages of every room together.
   */
  find(room: string, user: string, query: string | undefined, lines: number): DiscussionFound {
    if (!imLowerReady.has(this.db)) {
      this.db.function("im_lower", { deterministic: true }, value => (typeof value === "string" ? value.toLowerCase() : null));
      imLowerReady.add(this.db);
    }
    const needle = query?.toLowerCase() ?? null;
    const rows = this.db.prepare(`SELECT * FROM (SELECT thread, data, seq, ROW_NUMBER() OVER (PARTITION BY thread ORDER BY seq DESC) AS place, COUNT(*) OVER (PARTITION BY thread) - ? AS more,
        (SELECT data FROM cloud_im_messages newest WHERE newest.room=said.room AND newest.thread=said.thread AND json_extract(newest.data,'$.retractedAt') IS NULL ORDER BY newest.seq DESC LIMIT 1) AS last
        FROM cloud_im_messages said WHERE room=? AND json_extract(data,'$.retractedAt') IS NULL AND (? IS NULL OR instr(im_lower(json_extract(data,'$.body')),?)>0)) WHERE place<=? ORDER BY seq DESC`)
      .all(lines, room, needle, needle, lines), topics = this.topics(room), talks = new Map<string, DiscussionTalk>();
    for (const row of rows) {
      const thread = String(row.thread), line = cloudLine(JSON.parse(String(row.data)) as CloudMessage, user), talk = talks.get(thread);
      if (talk) talk.lines.push(line);
      else talks.set(thread, { thread_id: thread || null, topic: topics.get(thread) ?? null, last_at: saidAt((JSON.parse(String(row.last)) as CloudMessage).createdAt), lines: [line], more: query === undefined ? 0 : Math.max(0, Number(row.more)) });
    }
    return { talks: [...talks.values()].sort((a, b) => a.last_at < b.last_at ? 1 : -1), kept_here: true };
  }
  /** Up to `count` messages of one topic on either side of one of them, or its latest. */
  near(room: string, user: string, thread: string, id: string | undefined, count: number): DiscussionStretch | undefined {
    const middle = id === undefined ? undefined : this.message(room, id);
    if (id !== undefined && (!middle || middle.retractedAt || (middle.threadId ?? "") !== thread)) return undefined;
    const at = middle?.sequence ?? Number.MAX_SAFE_INTEGER, side = (which: "<=" | ">", order: "DESC" | "ASC", limit: number) =>
      this.db.prepare(`SELECT data FROM cloud_im_messages WHERE room=? AND thread=? AND json_extract(data,'$.retractedAt') IS NULL AND seq${which}? ORDER BY seq ${order} LIMIT ?`).all(room, thread, at, limit)
        .map(row => cloudLine(JSON.parse(String(row.data)) as CloudMessage, user));
    const said = [...side("<=", "DESC", count + 1).reverse(), ...side(">", "ASC", count)];
    return said.length ? { topic: this.topics(room).get(thread) ?? null, said } : undefined;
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
      .map(row => JSON.parse(String(row.data)) as CloudThread);
  }
  positions(room: string) {
    return Object.fromEntries(
      this.db
        .prepare("SELECT target,seq FROM cloud_im_reads WHERE room=?")
        .all(room)
        .map(row => [String(row.target).replace(/^main$|^thread:/g, ""), Number(row.seq)]),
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
  isPending(row: Queued) {
    return !!this.db.prepare("SELECT 1 FROM cloud_im_outbox WHERE room=? AND client=? AND operation=? AND payload=? AND held=0")
      .get(row.room, row.client, row.operation, row.payload);
  }
  pending(room: string) {
    return this.db
      .prepare("SELECT * FROM cloud_im_outbox WHERE room=? AND held=0 ORDER BY rowid")
      .all(room).map((row): Queued => ({
        room: String(row.room), client: String(row.client), operation: String(row.operation), payload: String(row.payload),
      }));
  }
  /** What did not reach the others, oldest first: still waiting, or refused for good. */
  waiting(room: string) {
    return this.db
      .prepare("SELECT * FROM cloud_im_outbox WHERE room=? AND held<>1 ORDER BY rowid")
      .all(room).map((row): WaitingMessage => ({
        room: String(row.room), client: String(row.client), operation: String(row.operation), payload: String(row.payload),
        text: String(row.own_body), refused: Number(row.held),
      }));
  }
  refuse(room: string, client: string, status: number) {
    this.db.prepare("UPDATE cloud_im_outbox SET held=? WHERE room=? AND client=? AND held=0").run(status, room, client);
  }
  drafts(room: string) {
    return this.db
      .prepare("SELECT own_body FROM cloud_im_outbox WHERE room=? AND held=1 AND own_body<>'' ORDER BY rowid")
      .all(room)
      .map(r => String(r.own_body));
  }
  ack(room: string, key: string) {
    this.db.prepare("DELETE FROM cloud_im_outbox WHERE room=? AND client=?").run(room, key);
  }
}

// ── Cloud IM client ──────────────────────────────────────────────────────────────────────────────────────────────────

// A client is here from its start until it closes, whether or not a Host still serves its Home.
const clients = homeListeners<CloudImClient>("cloud-im-clients");

/** Revoke only this tenant's bindings and fence any of its in-flight room requests. */
export function revokeCachedTeamIm(home: string, tenant: string): void {
  for (const client of clients.of(home)) client.fenceTenant(tenant);
  withExistingImCache(home, undefined, cache => cache.isolateTenant(tenant));
  platformChanged(home, "cloud-im");
}

export function cloudImFailure(status: number) {
  return actionErrorFromResponse(status, {
    error: "Discussion request failed", details: { upstreamStatus: status },
    text_key: status === 403 ? "common.error.forbidden" : status === 404 ? "common.error.not-found"
      : status === 400 ? "common.error.invalid" : "common.error.unavailable",
  });
}

export function cloudImStatus(error: unknown) {
  if (!(error instanceof ActionError)) return actionHttpStatus(new ActionError("actions.unavailable", "Discussion service unavailable", { text_key: "common.error.unavailable" }));
  const upstream = error.details?.upstreamStatus;
  return typeof upstream === "number" ? upstream : actionHttpStatus(error);
}

/** The service could not be reached or could not answer now; the same request may work later. */
export const cloudImOffline = (err: unknown) =>
  err instanceof TypeError || [429, 502, 503, 504].includes(cloudImStatus(err));

type Page = { messages: CloudMessage[]; threads: CloudThread[]; afterSequence: number; lastSequence: number };

export class CloudImClient {
  private inflight = new Map<string, Promise<void>>();
  private closed = false;
  private tenantEpochs = new Map<string, number>();
  private readonly origin: string;
  private readonly leave: () => void;
  constructor(
    private home: string,
    origin: string,
    private lease: PersonalAccountLease,
    readonly teamId?: string,
    private readOnly = () => false,
    private onTeamRevoked?: () => void,
  ) {
    this.origin = origin; // Resolved exclusively by the Host cloudServiceEndpoint configuration.
    this.leave = clients.add(home, this);
    lease.signal.addEventListener("abort", () => this.close(), { once: true });
  }
  get member() {
    return { id: this.lease.userId, display_name: this.lease.userId };
  }
  cache<T>(work: (cache: CloudImCache) => T) {
    this.lease.assertCurrent();
    if (this.closed) throw cloudImFailure(401);
    return withImCache(this.home, work);
  }
  private assertLink(link: Binding) {
    const current = this.cache(c => c.link(link.project));
    if (!current || current.revoked || current.room !== link.room || current.tenant !== link.tenant
      || this.teamId && (link.tenant !== this.teamId || link.remote !== link.project)) throw cloudImFailure(403);
  }
  /** The discussion is still open to this person here, whatever one refused request said. */
  private linked(link: Binding): boolean {
    const current = this.cache(c => c.link(link.project));
    return !!current && !current.revoked && current.room === link.room;
  }
  fenceTenant(tenant: string) { this.tenantEpochs.set(tenant, (this.tenantEpochs.get(tenant) ?? 0) + 1); }
  private async request<T>(
    path: string,
    body?: unknown,
    link?: Binding,
    etag?: string,
    auth = false,
    tenant = link?.tenant ?? this.teamId,
  ): Promise<T | null> {
    const epoch = tenant ? this.tenantEpochs.get(tenant) : undefined;
    const check = () => {
      this.lease.assertCurrent();
      if (this.closed || tenant && epoch !== this.tenantEpochs.get(tenant)) throw cloudImFailure(403);
    };
    check();
    const uploadEpoch = !auth && this.teamId && link ? catalogAuthorities.get(this.home)?.uploadEpoch?.() : undefined;
    const send = (token: string) => {
      check();
      if (link) this.assertLink(link);
      return fetch((auth ? this.lease.authOrigin : this.origin) + path, {
        redirect: "manual",
        signal: this.lease.signal,
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: "Bearer " + token,
          ...(!auth && this.teamId ? { [TEAM_ID_HEADER]: this.teamId } : {}),
          ...(uploadEpoch && { "X-Molis-Project-Epoch": uploadEpoch }),
          ...(etag ? { "If-None-Match": etag } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    };
    const first = await this.lease.accessToken();
    let res = await send(first);
    if (res.status === 401) {
      await res.body?.cancel();
      check();
      res = await send(await this.lease.accessToken(first));
    }
    if (!res.ok && res.status !== 304) {
      const failure = res.status === 403 ? await res.json().catch(() => null) as { error?: string } | null : null;
      check();
      if (tenant && (failure?.error === "TEAM_MEMBERSHIP_REVOKED" || failure?.error === "TEAM_SEAT_REVOKED")) {
        revokeCachedTeamIm(this.home, tenant);
        if (tenant === this.teamId) this.onTeamRevoked?.();
      } else if (link && res.status === 403 && (body === undefined || !this.teamId && failure?.error === "FORBIDDEN")) {
        // A read refused is access gone. So is a write the Worker answers FORBIDDEN (the author left the team, the share was
        // withdrawn). Any other refused write, such as TENANT_DISABLED, leaves a discussion its owner may still read.
        this.cache(c => c.revoke(link.room));
        this.notifyChanged();
      }
      throw cloudImFailure(res.status);
    }
    const value: T | null = res.status === 304 || res.status === 204 ? null : ((await res.json()) as T);
    check();
    if (link) this.assertLink(link);
    return value;
  }
  async teams() {
    if (this.teamId) throw cloudImFailure(403);
    const teams: { tenantId: string; name: string }[] = [];
    let cursor = "";
    do {
      const result = await this.request<{
        data: { items: { tenantId: string; name: string }[]; nextCursor: string | null };
      }>(
        "/api/v1/tenants?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        undefined, undefined, undefined, true,
      );
      teams.push(...result!.data.items.map(({ tenantId, name }) => ({ tenantId, name })));
      cursor = result!.data.nextCursor ?? "";
    } while (cursor);
    return teams;
  }
  async shares(tenant: string) {
    if (this.teamId && tenant !== this.teamId) throw cloudImFailure(403);
    return this.request<{ projects: { projectId: string; title: string; ownerId: string }[] }>(
      "/v1/im/shares?tenantId=" + encodeURIComponent(tenant),
      undefined, undefined, undefined, false, tenant,
    );
  }
  async bind(project: string, title: string, tenant: string, remote?: string) {
    if (this.teamId && (tenant !== this.teamId || remote !== project)) throw cloudImFailure(403);
    const epoch = this.tenantEpochs.get(tenant);
    const shared =
      remote ??
      (await this.request<{ projectId: string }>("/v1/im/shares", {
        tenantId: tenant, localProjectId: project, title,
      }, undefined, undefined, false, tenant))!.projectId;
    const room = (await this.request<CloudRoom>("/v1/im/rooms/ensure", { tenantId: tenant, projectId: shared }, undefined, undefined, false, tenant))!;
    const snapshot = (await this.request<Snapshot>("/v1/im/rooms/" + room.id + "/bootstrap", undefined, undefined, undefined, false, tenant))!;
    const threads = [...snapshot.threads];
    for (let next = snapshot.nextThread; next;) {
      const page = (await this.request<Pick<Snapshot, "threads" | "nextThread">>("/v1/im/rooms/" + room.id + "/threads?" + new URLSearchParams({ before: next }), undefined, undefined, undefined, false, tenant))!;
      threads.push(...page.threads);
      next = page.nextThread;
    }
    if (epoch !== this.tenantEpochs.get(tenant) || room.tenantId !== tenant || room.projectId !== shared || snapshot.room.id !== room.id)
      throw cloudImFailure(403);
    this.cache(c => {
      c.bind(project, room);
      c.save(room.id, snapshot.messages, threads, snapshot.room.lastSequence);
      for (const row of snapshot.reads) c.read(room.id, row.target, row.sequence);
    });
    this.notifyChanged();
    return room;
  }
  async revoke(link: Binding) {
    if (this.teamId) throw cloudImFailure(403);
    await this.request("/v1/im/shares/revoke", { tenantId: link.tenant, projectId: link.remote });
    this.cache(c => c.revoke(link.room));
    this.notifyChanged();
  }
  async history(link: Binding, thread: string, before: number) {
    const query = new URLSearchParams({
      beforeSequence: String(before),
      limit: String(IM_HISTORY_PAGE_SIZE + 1),
      ...(thread ? { threadId: thread } : {}),
    });
    const page = await this.request<{ messages: CloudMessage[] }>(
      "/v1/im/rooms/" + link.room + "/messages?" + query, undefined, link,
    );
    this.cache(c => c.save(link.room, page!.messages, []));
  }
  /** A page of what was said in the room after one message. The room is not taken as read up to there. */
  async since(link: Binding, sequence: number) {
    const page = await this.request<Page>("/v1/im/rooms/" + link.room + "/changes?afterSequence=" + sequence, undefined, link);
    if (page) this.cache(c => c.save(link.room, page.messages, page.threads));
  }
  /** One page of matches, newest first; `before` is the sequence the previous page ended at. */
  async search(link: Binding, q: string, page: { before: number | null; size: number }) {
    const query = new URLSearchParams({ q, limit: String(page.size), ...(page.before === null ? {} : { beforeSequence: String(page.before) }) });
    const result = await this.request<{ messages: CloudMessage[]; nextBeforeSequence: number | null }>(
      "/v1/im/rooms/" + link.room + "/search?" + query, undefined, link,
    );
    this.cache(c => c.save(link.room, result!.messages, []));
    return { messages: result!.messages, next: result!.nextBeforeSequence };
  }
  async read(link: Binding, msg: CloudMessage) {
    if (this.readOnly()) return;
    const result = await this.request<{ target: string; sequence: number }>(
      "/v1/im/rooms/" + link.room + "/read",
      { target: msg.threadId ? "thread:" + msg.threadId : "main", sequence: msg.sequence },
      link,
    );
    this.cache(c => c.read(link.room, result!.target, result!.sequence));
  }
  async submit(link: Binding, operation: string, client: string, body: Record<string, unknown>, ownBody: string) {
    if (this.readOnly()) throw cloudImFailure(409);
    this.assertLink(link);
    this.cache(c => c.enqueue(link.room, client, operation, { ...body, clientId: client }, ownBody));
    const previous = this.inflight.get(link.room);
    if (previous) await previous;
    await this.refresh(link);
    const { sent, refused } = this.cache(c => ({
      sent: c.byClient(link.room, this.lease.userId, client),
      refused: c.waiting(link.room).find(row => row.client === client)?.refused,
    }));
    if (!sent) throw cloudImFailure(refused || 503);
    return sent;
  }
  /**
   * Takes a message its author no longer wants sent out of the queue, or answers the one that already went out. A send under way
   * finishes first, and a send whose answer was lost shows in what arrived since. Offline that cannot be asked, so the message is given back.
   */
  async withdraw(link: Binding, client: string): Promise<{ withdrawn: WaitingMessage } | { sent: CloudMessage }> {
    this.assertLink(link);
    for (let asked = false; ;) {
      const underway = this.inflight.get(link.room);
      if (underway) await underway.catch(() => { /* Its own caller hears why. */ });
      else if (asked) break;
      else {
        asked = true;
        await this.pull(link).catch(err => { if (!cloudImOffline(err)) throw err; });
      }
    }
    this.assertLink(link);
    return this.cache(c => {
      const withdrawn = c.waiting(link.room).find(row => row.client === client);
      if (withdrawn) {
        c.ack(link.room, client);
        return { withdrawn };
      }
      const sent = c.byClient(link.room, this.lease.userId, client);
      if (!sent) throw cloudImFailure(404);
      return { sent };
    });
  }
  async refresh(link: Binding, incomingOnly = false): Promise<void> {
    this.assertLink(link);
    const old = this.inflight.get(link.room);
    if (old) return old;
    const work = this.sync(link, incomingOnly).finally(() => this.inflight.delete(link.room));
    this.inflight.set(link.room, work);
    return work;
  }
  pull(link: Binding): Promise<void> { return this.refresh(link, true); }
  private async sync(link: Binding, incomingOnly: boolean) {
    let refused = false;
    const current = () => this.teamId ? catalogAuthorities.get(this.home)?.uploadEpoch?.() : undefined;
    const started = current();
    const live = (row: Queued) => current() === started && this.cache(c => c.isPending(row));
    for (const row of incomingOnly || this.readOnly() ? [] : this.cache(c => c.pending(link.room))) {
      if (this.readOnly() || !live(row)) return;
      try {
        const result = await this.request<{ message: CloudMessage }>(
          "/v1/im/rooms/" + link.room + "/" + row.operation,
          JSON.parse(row.payload),
          link,
        );
        if (!live(row)) return;
        this.assertLink(link);
        if (result?.message?.roomId !== link.room || result.message.authorUserId !== this.lease.userId || result.message.clientId !== row.client)
          throw cloudImFailure(503);
        this.cache(c => {
          c.save(link.room, [result.message], []);
          c.ack(link.room, row.client);
        });
        this.notifyChanged();
      } catch (err) {
        if (!live(row)) throw err;
        const status = cloudImStatus(err);
        if (status !== 400 && status !== 403 || !this.linked(link)) throw err;
        // Refused for good, in a discussion that is still open: its author sees why, and the rest goes on.
        this.cache(c => c.refuse(link.room, row.client, status));
        refused = true;
        this.notifyChanged();
      }
    }
    if (refused && this.teamId) return; // In a team space every read asks for what is new itself.
    this.assertLink(link);
    let after = this.cache(c => c.link(link.project))!.cursor;
    while (!this.closed) {
      const page = await this.request<Page>(
        "/v1/im/rooms/" + link.room + "/changes?afterSequence=" + after,
        undefined, link, '"s' + after + '"',
      );
      if (!page || page.afterSequence <= after) break;
      after = page.afterSequence;
      this.assertLink(link);
      this.cache(c => {
        c.save(link.room, page.messages, page.threads, after);
        for (const message of page.messages) {
          if (message.roomId === link.room && message.authorUserId === this.lease.userId) c.ack(link.room, message.clientId);
        }
      });
      this.notifyChanged();
      if (after >= page.lastSequence) break;
    }
  }
  private notifyChanged() {
    if (!this.closed) platformChanged(this.home, "cloud-im");
  }
  close() {
    this.closed = true;
    this.leave();
  }
}
