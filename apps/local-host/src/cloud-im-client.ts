import { IM_HISTORY_PAGE_SIZE } from "./cloud-im-cache.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import { actionErrorFromResponse, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import type { PersonalAccountLease } from "./personal-auth.js";
import { platformChanged } from "./platform-changes.js";
import {
  withExistingImCache,
  withImCache,
  type Binding,
  type CloudRoom,
  type CloudMessage,
  type CloudThread,
  type Snapshot,
  type CloudImCache,
} from "./cloud-im-cache.js";
import { homeListeners } from "./home-tables.js";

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
    const current = this.cache((c) => c.link(link.project));
    if (!current || current.revoked || current.room !== link.room || current.tenant !== link.tenant
      || this.teamId && (link.tenant !== this.teamId || link.remote !== link.project)) throw cloudImFailure(403);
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
      const failure = res.status===403 ? await res.json().catch(()=>null) as { error?: string } | null : null;
      check();
      if (tenant && (failure?.error==='TEAM_MEMBERSHIP_REVOKED'||failure?.error==='TEAM_SEAT_REVOKED')) {
        revokeCachedTeamIm(this.home,tenant);
        if (tenant === this.teamId) this.onTeamRevoked?.();
      } else if (link && res.status === 403 && (!this.teamId || body === undefined)) {
        this.cache((c) => c.revoke(link.room));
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
        tenantId: tenant,
        localProjectId: project,
        title,
      }, undefined, undefined, false, tenant))!.projectId;
    const room = (await this.request<CloudRoom>("/v1/im/rooms/ensure", { tenantId: tenant, projectId: shared }, undefined, undefined, false, tenant))!;
    const snapshot = (await this.request<Snapshot>("/v1/im/rooms/" + room.id + "/bootstrap", undefined, undefined, undefined, false, tenant))!;
    if (epoch !== this.tenantEpochs.get(tenant) || room.tenantId !== tenant || room.projectId !== shared || snapshot.room.id !== room.id)
      throw cloudImFailure(403);
    this.cache((c) => {
      c.bind(project, room);
      c.save(room.id, snapshot.messages, snapshot.threads, snapshot.room.lastSequence);
      for (const row of snapshot.reads) c.read(room.id, row.target, row.sequence);
    });
    this.notifyChanged();
    return room;
  }
  async revoke(link: Binding) {
    if (this.teamId) throw cloudImFailure(403);
    await this.request("/v1/im/shares/revoke", { tenantId: link.tenant, projectId: link.remote });
    this.cache((c) => c.revoke(link.room));
    this.notifyChanged();
  }
  async history(link: Binding, thread: string, before: number) {
    const query = new URLSearchParams({
      beforeSequence: String(before),
      limit: String(IM_HISTORY_PAGE_SIZE + 1),
      ...(thread ? { threadId: thread } : {}),
    });
    const page = await this.request<{ messages: CloudMessage[] }>(
      "/v1/im/rooms/" + link.room + "/messages?" + query,
      undefined,
      link,
    );
    this.cache((c) => c.save(link.room, page!.messages, []));
  }
  /** One page of matches, newest first; `before` is the sequence the previous page ended at. */
  async search(link: Binding, q: string, page: { before: number | null; size: number }) {
    const query = new URLSearchParams({ q, limit: String(page.size), ...(page.before === null ? {} : { beforeSequence: String(page.before) }) });
    const result = await this.request<{ messages: CloudMessage[]; nextBeforeSequence: number | null }>(
      "/v1/im/rooms/" + link.room + "/search?" + query,
      undefined,
      link,
    );
    this.cache((c) => c.save(link.room, result!.messages, []));
    return { messages: result!.messages, next: result!.nextBeforeSequence };
  }
  async read(link: Binding, msg: CloudMessage) {
    if (this.readOnly()) return;
    const result = await this.request<{ target: string; sequence: number }>(
      "/v1/im/rooms/" + link.room + "/read",
      { target: msg.threadId ? "thread:" + msg.threadId : "main", sequence: msg.sequence },
      link,
    );
    this.cache((c) => c.read(link.room, result!.target, result!.sequence));
  }
  async submit(link: Binding, operation: string, client: string, body: Record<string, unknown>, ownBody: string) {
    if (this.readOnly()) throw cloudImFailure(409);
    this.assertLink(link);
    this.cache((c) => c.enqueue(link.room, client, operation, { ...body, clientId: client }, ownBody));
    const previous = this.inflight.get(link.room);
    if (previous) await previous;
    await this.refresh(link);
    const sent = this.cache((c) => c.byClient(link.room, this.lease.userId, client));
    if (!sent) throw cloudImFailure(503);
    return sent;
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
    for (const row of incomingOnly || this.readOnly() ? [] : this.cache((c) => c.pending(link.room))) {
      if (this.readOnly()) break;
      try {
        const result = await this.request<{ message: CloudMessage }>(
          "/v1/im/rooms/" + link.room + "/" + row.operation,
          JSON.parse(row.payload),
          link,
        );
        this.assertLink(link);
        if (result?.message?.roomId !== link.room || result.message.authorUserId !== this.lease.userId || result.message.clientId !== row.client)
          throw cloudImFailure(503);
        this.cache((c) => {
          c.save(link.room, [result.message], []);
          c.ack(link.room, row.client);
        });
        this.notifyChanged();
      } catch (err) {
        if (cloudImStatus(err) === 400 || this.teamId && cloudImStatus(err) === 403) this.cache((c) => c.ack(link.room, row.client));
        throw err;
      }
    }
    this.assertLink(link);
    let after = this.cache((c) => c.link(link.project))!.cursor;
    while (!this.closed) {
      const page = await this.request<Page>(
        "/v1/im/rooms/" + link.room + "/changes?afterSequence=" + after,
        undefined,
        link,
        '"s' + after + '"',
      );
      if (!page || page.afterSequence <= after) break;
      after = page.afterSequence;
      this.assertLink(link);
      this.cache(c => {
        c.save(link.room, page.messages, page.threads, after);
        for (const message of page.messages) {
          if (message.roomId === link.room && message.authorUserId === this.lease.userId) c.ack(link.room,message.clientId);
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
