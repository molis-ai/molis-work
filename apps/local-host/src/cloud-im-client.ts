import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorFromResponse, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import type { ServerResponse } from "node:http";
import type { PersonalAccountLease } from "./personal-auth.js";
import {
  withImCache,
  type Binding,
  type CloudRoom,
  type CloudMessage,
  type CloudThread,
  type Snapshot,
  type CloudImCache,
} from "./cloud-im-cache.js";

import { EventEmitter } from 'node:events';
const withdrawals=new EventEmitter();
export function revokeCachedTeamIm(home:string,tenant:string) {
  const rooms=withImCache(home,c=>c.purgeTenant(tenant));
  withdrawals.emit(home,tenant,rooms);
}

export function cloudImFailure(status: number) {
  return actionErrorFromResponse(status, { error: "Discussion request failed", details: { upstreamStatus: status } });
}
export function cloudImStatus(error: unknown) {
  if (!(error instanceof ActionError)) return actionHttpStatus(new ActionError("actions.unavailable", "Discussion service unavailable"));
  const upstream = error.details?.upstreamStatus;
  return typeof upstream === "number" ? upstream : actionHttpStatus(error);
}
type Page = { messages: CloudMessage[]; threads: CloudThread[]; afterSequence: number; lastSequence: number };
export class CloudImClient {
  private listeners = new Map<string, Set<ServerResponse>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private inflight = new Map<string, Promise<void>>();
  private closed = false;
  private readonly origin: string;
  constructor(
    private home: string,
    origin: string,
    private lease: PersonalAccountLease,
    readonly teamId?: string,
  ) {
    this.origin = origin; // Resolved exclusively by the Host cloudServiceEndpoint configuration.
    withdrawals.on(home,this.onWithdrawal);
    lease.signal.addEventListener("abort", () => this.close(), { once: true });
  }
  private generation=new Map<string,number>();
  private onWithdrawal=(tenant:string,rooms:string[])=>{
    this.generation.set(tenant,(this.generation.get(tenant)??0)+1);
    for(const room of rooms){ this.broadcast(room,"revoked");this.stopRoom(room); }
  };
  get member() {
    return { id: this.lease.userId, display_name: this.lease.userId };
  }
  cache<T>(work: (cache: CloudImCache) => T) {
    this.lease.assertCurrent();
    if (this.closed) throw cloudImFailure(401);
    return withImCache(this.home, work);
  }
  private assertLink(link: Binding) {
    const current = this.cache((c) => c.link(link.project));
    if (!current || current.revoked || current.room !== link.room) throw cloudImFailure(403);
  }
  private async request<T>(
    path: string,
    body?: unknown,
    link?: Binding,
    etag?: string,
    auth = false,
    tenant = link?.tenant,
  ): Promise<T | null> {
    this.lease.assertCurrent();
    if(this.closed) throw cloudImFailure(401);
    const generation=tenant && this.generation.get(tenant);
    const token = await this.lease.accessToken();
    this.lease.assertCurrent();
    if (this.closed || tenant && generation!==this.generation.get(tenant)) throw cloudImFailure(403);
    if (link) this.assertLink(link);
    const res = await fetch((auth ? this.lease.authOrigin : this.origin) + path, {
      redirect: "manual",
      signal: this.lease.signal,
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + token,
        ...(etag ? { "If-None-Match": etag } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok && res.status !== 304) {
      const {error} = await res.json().catch(()=>({})) as {error?:string};
      if (res.status === 403 && tenant && (error === 'TEAM_MEMBERSHIP_REVOKED' || error === 'TEAM_SEAT_REVOKED'
        || error === 'TEAM_POLICY_DENIED' && body === undefined)) {
        this.lease.assertCurrent();
        if (!this.closed) revokeCachedTeamIm(this.home,tenant);
      } else if (link && res.status === 403 && body === undefined && error === 'FORBIDDEN') {
        this.cache(c=>c.revoke(link.room));
        this.broadcast(link.room, "revoked");
        this.stopRoom(link.room);
      }
      throw cloudImFailure(res.status);
    }
    const value: T | null = res.status === 304 || res.status === 204 ? null : ((await res.json()) as T);
    this.lease.assertCurrent();
    if (this.closed || tenant && generation!==this.generation.get(tenant)) throw cloudImFailure(403);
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
        undefined,
        undefined,
        undefined,
        true,
      );
      teams.push(...result!.data.items.map(({ tenantId, name }) => ({ tenantId, name })));
      cursor = result!.data.nextCursor ?? "";
    } while (cursor);
    return teams;
  }
  async shares(tenant: string) {
    if (this.teamId && this.teamId !== tenant) throw cloudImFailure(403);
    return this.request<{ projects: { projectId: string; title: string; ownerId: string }[] }>(
      "/v1/im/shares?tenantId=" + encodeURIComponent(tenant), undefined, undefined, undefined, false, tenant,
    );
  }
  async bind(project: string, title: string, tenant: string, remote?: string) {
    if (this.teamId && (tenant !== this.teamId || remote !== project)) throw cloudImFailure(403);
    const generation=this.generation.get(tenant);
    const shared =
      remote ??
      (await this.request<{ projectId: string }>("/v1/im/shares", {
        tenantId: tenant,
        localProjectId: project,
        title,
      }, undefined, undefined, false, tenant))!.projectId;
    const room = (await this.request<CloudRoom>("/v1/im/rooms/ensure", { tenantId: tenant, projectId: shared }, undefined, undefined, false, tenant))!;
    const snapshot = (await this.request<Snapshot>("/v1/im/rooms/" + room.id + "/bootstrap", undefined, undefined, undefined, false, tenant))!;
    if (generation!==this.generation.get(tenant) || room.tenantId!==tenant || room.projectId!==shared || snapshot.room.id!==room.id) throw cloudImFailure(403);
    this.cache((c) => {
      c.bind(project, room);
      c.save(room.id, snapshot.messages, snapshot.threads, snapshot.room.lastSequence);
      for (const row of snapshot.reads) c.read(room.id, row.target, row.sequence);
    });
    return room;
  }
  async revoke(link: Binding) {
    if (this.teamId) throw cloudImFailure(403);
    await this.request("/v1/im/shares/revoke", { tenantId: link.tenant, projectId: link.remote }, link);
    this.cache((c) => c.revoke(link.room));
    this.broadcast(link.room, "revoked");
    this.stopRoom(link.room);
  }
  async moderate(link: Binding, action:'archive'|'retract', messageId?:string) {
    await this.request('/v1/im/rooms/'+link.room+'/'+action, messageId ? {messageId} : {}, link);
    await this.pull(link);
  }
  async history(link: Binding, thread: string, before: number) {
    const query = new URLSearchParams({
      beforeSequence: String(before),
      limit: "51",
      ...(thread ? { threadId: thread } : {}),
    });
    const page = await this.request<{ messages: CloudMessage[] }>(
      "/v1/im/rooms/" + link.room + "/messages?" + query,
      undefined,
      link,
    );
    this.cache((c) => c.save(link.room, page!.messages, []));
  }
  async search(link: Binding, q: string) {
    const result = await this.request<{ messages: CloudMessage[] }>(
      "/v1/im/rooms/" + link.room + "/search?q=" + encodeURIComponent(q),
      undefined,
      link,
    );
    this.cache((c) => c.save(link.room, result!.messages, []));
    return result!.messages;
  }
  async read(link: Binding, msg: CloudMessage) {
    const result = await this.request<{ target: string; sequence: number }>(
      "/v1/im/rooms/" + link.room + "/read",
      { target: msg.threadId ? "thread:" + msg.threadId : "main", sequence: msg.sequence },
      link,
    );
    this.cache((c) => c.read(link.room, result!.target, result!.sequence));
  }
  async submit(link: Binding, operation: string, client: string, body: Record<string, unknown>, ownBody: string) {
    this.assertLink(link);
    this.cache((c) => c.enqueue(link.room, client, operation, { ...body, clientId: client }, ownBody));
    const previous = this.inflight.get(link.room);
    if (previous) await previous;
    await this.refresh(link);
    const sent = this.cache((c) => c.byClient(link.room, this.lease.userId, client));
    if (!sent) throw cloudImFailure(503);
    return sent;
  }
  refresh(link: Binding): Promise<void> {
    const old = this.inflight.get(link.room);
    if (old) return old;
    const work = this.sync(link).finally(() => this.inflight.delete(link.room));
    this.inflight.set(link.room, work);
    return work;
  }
  private async sync(link: Binding) {
    for (const row of this.cache((c) => c.pending(link.room))) {
      try {
        const result = await this.request<{ message: CloudMessage }>(
          "/v1/im/rooms/" + link.room + "/" + row.operation,
          JSON.parse(row.payload),
          link,
        );
        this.cache((c) => {
          c.save(link.room, [result!.message], []);
          c.ack(link.room, row.client);
        });
        this.broadcast(
          link.room,
          "delivered",
          JSON.stringify({ room: link.room, thread: result!.message.threadId, client: row.client }),
        );
      } catch (err) {
        if ([400,403,409].includes(cloudImStatus(err))) this.cache((c) => c.ack(link.room, row.client));
        throw err;
      }
    }
    await this.pull(link);
  }
  async pull(link: Binding) {
    let after = this.cache((c) => c.link(link.project))!.cursor;
    do {
      const page = await this.request<Page>(
        "/v1/im/rooms/" + link.room + "/changes?afterSequence=" + after,
        undefined,
        link,
        '"s' + after + '"',
      );
      if (!page || page.afterSequence <= after) break;
      after = page.afterSequence;
      this.cache((c) => c.save(link.room, page.messages, page.threads, after));
      this.broadcast(link.room, "change");
      if (after >= page.lastSequence) break;
    } while (this.listeners.has(link.room));
  }
  private broadcast(room: string, event: string, data = "{}") {
    for (const res of this.listeners.get(room) ?? []) res.write("event: " + event + "\ndata: " + data + "\n\n");
  }
  watch(link: Binding, res: ServerResponse) {
    // The browser may have closed the stream during the admission pull.
    if (res.destroyed || res.socket?.destroyed) return;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    res.write("event: ready\ndata: {}\n\n");
    const others = this.listeners.get(link.room),
      set = others ?? new Set<ServerResponse>();
    set.add(res);
    this.listeners.set(link.room, set);
    res.on("close", () => {
      set.delete(res);
      if (!set.size && this.listeners.get(link.room) === set) this.stopRoom(link.room);
    });
    if (others) return;
    let disconnected = false;
    const tick = async () => {
      try {
        await this.refresh(link);
        if (disconnected) this.broadcast(link.room, "ready");
        disconnected = false;
      } catch {
        if (!disconnected) this.broadcast(link.room, "offline");
        disconnected = true;
      }
      if (this.listeners.get(link.room) === set)
        this.timers.set(
          link.room,
          setTimeout(() => void tick(), 2500),
        );
    };
    void tick();
  }
  private stopRoom(room: string) {
    clearTimeout(this.timers.get(room));
    this.timers.delete(room);
    const set = this.listeners.get(room);
    this.listeners.delete(room);
    for (const res of set ?? []) res.end();
  }
  close() {
    withdrawals.off(this.home,this.onWithdrawal);
    this.closed = true;
    for (const room of this.listeners.keys()) this.stopRoom(room);
  }
}
