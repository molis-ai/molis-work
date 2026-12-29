import type { IncomingMessage, ServerResponse } from "node:http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  CloudImClient,
  IM_HISTORY_PAGE_SIZE,
  cloudImFailure,
  cloudImOffline,
  cloudImStatus,
  type Binding,
  type CloudImCache,
  type CloudMessage,
  type CloudThread,
  type WaitingMessage,
} from "./cloud-im-client.js";
import { readLocalWebBody, sendLocalWebJson, sendMethodNotAllowed, writeLocalJson } from "./web-http.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
function message(c: CloudImCache, m: CloudMessage) {
  const author = (row: CloudMessage) => ({ id: row.authorUserId, display_name: row.authorDisplayName });
  const quote = m.quoteId && c.message(m.roomId, m.quoteId),
    share = m.sharedMessageId && c.message(m.roomId, m.sharedMessageId);
  return {
    id: m.id,
    room_id: m.roomId,
    thread_id: m.threadId,
    body: m.body,
    sequence: m.sequence,
    created_at: iso(m.createdAt),
    author: author(m),
    quoted_message: quote ? { id: quote.id, thread_id: quote.threadId, author: author(quote), body: quote.body } : null,
    shared_reply: share
      ? {
          message_id: share.id,
          thread_id: share.threadId,
          author: author(share),
          body: share.body,
          thread_title: c.threads(m.roomId).find((t) => t.id === share.threadId)?.title ?? "",
        }
      : null,
  };
}
function topic(room: string, t: CloudThread) {
  return {
    id: t.id,
    room_id: room,
    title: t.title,
    source_message_id: t.sourceMessageId,
    created_at: iso(t.createdAt),
    updated_at: iso(t.createdAt),
  };
}
function text(v: unknown) {
  if (typeof v !== "string" || !v.trim()) throw cloudImFailure(400);
  return v;
}
/** Search page size when the caller names none, as on a room on this machine; capped at `SEARCH_PAGE_MAX` (L5). */
const SEARCH_PAGE_SIZE = 50;
const SEARCH_PAGE_MAX = 100;
function positive(raw: string | null, fallback: number | null, max = Number.MAX_SAFE_INTEGER): number | null {
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!/^[1-9]\d*$/u.test(raw) || !Number.isSafeInteger(n) || n > max) throw cloudImFailure(400);
  return n;
}
/** What its author sees of a message that did not reach the others; `refused` says why it never will. */
function waitingMessage(row: WaitingMessage) {
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  return {
    client_id: row.client,
    thread_id: payload.threadId ?? null,
    title: payload.title ?? null,
    body: row.text,
    quote_id: payload.quoteId ?? null,
    shared_message_id: payload.sharedMessageId ?? null,
    subjects: payload.subjects ?? [],
    refused: row.refused ? localizeActionErrorResponse(cloudImFailure(row.refused)).body : null,
  };
}
async function roomAction(
  client: CloudImClient,
  link: Binding,
  path: string,
  url: URL,
  body: Record<string, unknown> | null,
) {
  const room = { id: link.room, project_id: link.project, title: link.title, owner_id: "", latest_message: null };
  if (!body && path === "/session") {
    try {
      await client.refresh(link);
    } catch (err) {
      if (!cloudImOffline(err)) throw err;
    }
    return { member: client.member };
  }
  if (!body && path === "/rooms") return { rooms: [room] };
  if (body && path === "/projects/" + encodeURIComponent(link.project) + "/room") return { room };
  const root = "/rooms/" + link.room;
  if (path !== root && !path.startsWith(root + "/")) throw cloudImFailure(403);
  const sub = path.slice(root.length);
  if (body && sub === "/refresh") {
    try {
      await client.refresh(link);
    } catch (err) {
      if (!cloudImOffline(err)) throw err;
    }
    return { ok: true };
  }
  if (!body && !sub)
    return {
      room,
      members: [],
      threads: client.cache((c) => c.threads(link.room).map((t) => topic(link.room, t))),
    };
  if (sub === "/read") {
    if (body) {
      const msg = client.cache((c) => c.message(link.room, text(body.message_id)));
      if (msg)
        try {
          await client.read(link, msg);
        } catch (err) {
          if (!cloudImOffline(err)) throw err;
        }
    }
    return { positions: client.cache((c) => c.positions(link.room)), unread: {} };
  }
  // The same page as a room on this machine answers (`ImSearchPage`): the caller picks page_size (capped at SEARCH_PAGE_MAX), next_cursor reads on.
  if (!body && sub === "/search") {
    const found = await client.search(link, url.searchParams.get("q") ?? "", {
      before: positive(url.searchParams.get("cursor"), null), size: positive(url.searchParams.get("page_size"), SEARCH_PAGE_SIZE, SEARCH_PAGE_MAX)!,
    });
    return {
      items: client.cache((c) => found.messages.flatMap((row) => {
        // A newer revision can arrive while this search page is in flight.
        const current = c.message(link.room, row.id);
        return current?.sequence === row.sequence ? [message(c, current)] : [];
      })),
      next_cursor: found.next === null ? null : String(found.next),
    };
  }
  if (!body && sub === "/waiting") return { waiting: client.cache((c) => c.waiting(link.room)).map(waitingMessage) };
  const withdrawal = body && sub.match(/^\/waiting\/([^/]+)\/withdraw$/);
  if (withdrawal) {
    const result = await client.withdraw(link, decodeURIComponent(withdrawal[1]!));
    return "sent" in result
      ? { withdrawn: null, sent: client.cache((c) => message(c, result.sent)) }
      : { withdrawn: waitingMessage(result.withdrawn), sent: null };
  }
  const parts = sub.match(/^\/threads\/([^/]+)(\/messages|\/share)?$/);
  const thread = parts?.[1] ?? "";
  if (!body && thread && !parts?.[2])
    return client.cache((c) => {
      const t = c.threads(link.room).find((row) => row.id === thread);
      if (!t) throw cloudImFailure(404);
      const source = t.sourceMessageId && c.message(link.room, t.sourceMessageId);
      return { thread: topic(link.room, t), context: source ? [message(c, source)] : [] };
    });
  if (!body && (sub === "/messages" || parts?.[2] === "/messages")) {
    const before = Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) throw cloudImFailure(400);
    // A search hit can be the only cached message in a thread.
    if (thread || url.searchParams.has("before")) {
      try {
        await client.history(link, thread, before);
      } catch (err) {
        if (!cloudImOffline(err)) throw err;
      }
    }
    return client.cache((c) => {
      const rows = c.messages(link.room, thread, before);
      const page = rows.slice(0, IM_HISTORY_PAGE_SIZE).reverse();
      return {
        messages: page.map((m) => message(c, m)),
        has_more: rows.length > IM_HISTORY_PAGE_SIZE,
        next_before: rows.length > IM_HISTORY_PAGE_SIZE ? page[0]!.sequence : null,
      };
    });
  }
  if (body && (sub === "/threads" || sub === "/messages" || parts?.[2])) {
    const share = parts?.[2] === "/share";
    const msg = await client.submit(
      link,
      sub === "/threads" ? "threads" : "messages",
      text(body.client_id),
      {
        body:
          body.body ||
          (share || sub === "/threads"
            ? (body.title ??
              client.cache((c) => c.message(link.room, String(body.message_id ?? body.source_message_id))?.body))
            : ""),
        ...(thread && !share ? { threadId: thread } : {}),
        ...(body.quote_id ? { quoteId: body.quote_id } : {}),
        ...(body.source_message_id ? { sourceMessageId: body.source_message_id } : {}),
        ...(share ? { sharedMessageId: body.message_id } : {}),
        ...(body.title ? { title: body.title } : {}),
        ...(body.subjects ? { subjects: body.subjects } : {}),
      },
      typeof body.body === "string" ? body.body : "",
    );
    if (sub === "/threads") return { thread: { id: msg.threadId }, context: [] };
    return { message: client.cache((c) => message(c, msg)) };
  }
  throw cloudImFailure(404);
}

export async function cloudImHttp(
  client: CloudImClient | undefined,
  projectFor: (id: string) => Promise<{ title: string } | null>,
  authenticated: boolean,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) {
  const match = url.pathname.match(/^\/projects\/([^/]+)\/api\/cloud-im(\/.*)?$/);
  if (!match) return false;
  try {
    if (!authenticated) throw cloudImFailure(403);
    const id = decodeURIComponent(match[1]!),
      op = match[2] ?? "/state";
    const project = id !== PERSONAL_SPACE_PROJECT_ID ? await projectFor(id) : null;
    const get = req.method === "GET";
    if (!get && req.method !== "POST") { sendMethodNotAllowed(res, ["GET", "POST"]); return true; }
    if (!project || !client) {
      if (get && op === "/state") {
        sendLocalWebJson(res, 200, { available: false });
        return true;
      }
      throw cloudImFailure(403);
    }
    let link = client.cache((c) => c.link(id));
    if (get && op === "/state" && client.teamId && (!link || link.revoked && link.tenant === client.teamId && link.remote === id)) {
      await client.bind(id, project.title, client.teamId, id);
      link = client.cache(c => c.link(id));
    }
    if (client.teamId && link && (link.tenant !== client.teamId || link.remote !== id)) throw cloudImFailure(403);
    const body = get ? null : await readLocalWebBody(req);
    let result: unknown;
    if (get && op === "/state") {
      if (client.teamId && link && !link.revoked) {
        try { await client.pull(link); }
        catch (error) {
          link=client.cache(c=>c.link(id));
          if(!link?.revoked)throw error;
        }
      }
      result = {
        available: true,
        teamProject: Boolean(client.teamId),
        linked: !!link && !link.revoked,
        revoked: !!link?.revoked,
        ...(link?.revoked
          ? { drafts: client.cache((c) => c.drafts(link!.room)), room: link.room, member: client.member.id }
          : {}),
      };
    } else if (get && op === "/teams") result = await client.teams();
    else if (get && op === "/shares") result = await client.shares(text(url.searchParams.get("tenantId")));
    else if (body && (op === "/publish" || op === "/join"))
      result = await client.bind(
        id,
        project.title,
        text(body.tenantId),
        op === "/join" ? text(body.projectId) : undefined,
      );
    else if (!link || link.revoked) throw cloudImFailure(403);
    else if (body && op === "/revoke") {
      await client.revoke(link);
      result = {};
    } else {
      if (client.teamId && get) await client.pull(link);
      result = await roomAction(client, link, op, url, body);
    }
    if (!res.headersSent) sendLocalWebJson(res, 200, result);
    return true;
  } catch (err) {
    const status = cloudImStatus(err);
    if (!res.headersSent) writeLocalJson(res, status, localizeActionErrorResponse(err).body);
    return true;
  }
}
