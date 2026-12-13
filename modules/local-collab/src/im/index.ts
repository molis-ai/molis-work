import type { ImDomainOptions, ImRequest, ImSession } from "./types.js";
import { ImError, integerQuery, textInput } from "./errors.js";
import { readImBody, imFailure, imJson } from "./http.js";
import { ImReads } from "./reads.js";
import { createImSchema } from "./schema.js";
import { ImWrites } from "./writes.js";
import { ImInvites, invitationTokenHash } from "./invites.js";
import { ensureProjectRoom } from './project.js';
import { messageSubjects } from "./subjects.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { DiscussionMessagePart } from "./reads.js";

export type { ImDomainOptions, ImSession, ImIdentity, ImEvents, ImRequest, ImDatabase } from "./types.js";
export { ImError } from "./errors.js";

/** Search page size when the caller names none; any caller may ask for another. */
const SEARCH_PAGE_SIZE = 50;

/** Identity/cookie/Origin/SSE lifecycle belongs to the shared server transport. */
export function createImDomain({ db, identity, events }: ImDomainOptions) {
  createImSchema(db);
  const reads = new ImReads(db), writes = new ImWrites(db, reads, events);
  const invites = new ImInvites(db, reads, events);
  const requireSession = (session: ImSession | null): ImSession => {
    if (!session || session.expires_at <= Date.now()) throw new ImError("im.unauthenticated", "请先设置你的名字", 401);
    return session;
  };

  async function handleImRequest({ request, response, url, session, authorizeSubjects }: ImRequest): Promise<boolean> {
    if (url.pathname !== "/im/api" && !url.pathname.startsWith("/im/api/")) return false;
    if (request.method === "GET" && /^\/im\/api\/rooms\/[^/]+\/events$/.test(url.pathname)) return false;
    try {
      if (request.method !== "GET" && request.method !== "POST") throw new ImError("im.method_not_allowed", "不支持这个请求方法", 405);
      let parts: string[];
      try { parts = url.pathname.slice("/im/api/".length).split("/").map(decodeURIComponent); }
      catch { throw new ImError("im.invalid_path", "请求路径无效"); }
      if (parts.some(part => !/^[A-Za-z0-9_-]{1,128}$/.test(part))) throw new ImError("im.invalid_path", "请求路径无效");
      const current = requireSession(session);
      const body = request.method === "POST" ? await readImBody(request) : {};
      // Body reading yields. Recheck expiration before any domain operation.
      requireSession(current);
      const get = request.method === "GET";
      const mutation = <T>(operation: (unchanged: () => void) => T, authorize?: () => void): T => writes.mutate(current, parts.join("/"), body, operation, authorize);
      let result: unknown;
      if (parts.length === 1 && parts[0] === "session") {
        if (current.member_id) identity.requireMember(current);
        result = get ? { member: identity.member(current) } : mutation(() => {
          const named = identity.name(current, body.display_name);
          writes.memberChanged(named.member.id);
          return named;
        });
      } else {
        const member = identity.requireMember(current);
        if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'room' && !get) {
          result = ensureProjectRoom(db, reads, parts[1]!, member.id);
        } else if (parts.length === 1 && parts[0] === "rooms") {
          result = get ? { rooms: reads.rooms(member.id) } : mutation(() => writes.createRoom(member.id, body.title));
        } else if (parts.length === 1 && parts[0] === "join" && !get) {
          result = mutation(() => writes.join(member.id, body.token));
        } else if (parts[0] === "rooms" && parts[1]) {
          const roomId = parts[1];
          reads.assertMember(roomId, member.id);
          const threadId = parts[2] === "threads" && parts[3] ? parts[3] : null;
          const createsThread = parts.length === 3 && parts[2] === "threads" && !get;
          const messages = (parts.length === 3 && parts[2] === "messages") || (parts.length === 5 && threadId && parts[4] === "messages");
          const subjects = body.subjects === undefined ? [] : messageSubjects(body.subjects);
          let assertObjects: (() => void) | undefined;
          if (subjects.length) {
            if (get || (!createsThread && !messages)) throw new ImError("im.invalid_subjects", "只能在消息中引用对象");
            if (!authorizeSubjects) throw new ImError("im.subjects_forbidden", "请从本机工作台的项目讨论引用对象", 403);
            const projectId = reads.discussionProject(roomId, member.id);
            const assertRoom = () => {
              identity.requireMember(current);
              if (reads.discussionProject(roomId, member.id) !== projectId) throw new ImError("im.forbidden", "讨论不再属于当前项目", 403);
              if (threadId) reads.thread(roomId, threadId);
            };
            assertRoom();
            const assertAuthorized = await authorizeSubjects(projectId, current, subjects, assertRoom);
            assertObjects = () => { assertRoom(); assertAuthorized(); };
            body.subjects = subjects;
            assertObjects();
          }
          if (parts.length === 2 && get) result = reads.state(roomId);
          else if (parts.length === 3 && parts[2] === 'search' && get) result = reads.searchMessages(roomId,url.searchParams.get('q') ?? '',
            integerQuery(url.searchParams, "cursor", null), integerQuery(url.searchParams, "page_size", SEARCH_PAGE_SIZE)!);
          else if (parts.length === 3 && parts[2] === 'read') result = get ? reads.readPositions(roomId,member.id)
            : mutation(unchanged => writes.markRead(roomId,member.id,textInput(body.message_id,'消息',100), unchanged));
          else if (parts.length === 3 && parts[2] === "invite" && get) result = invites.state(roomId, member.id);
          else if (parts.length === 4 && parts[2] === "invite" && parts[3] === "rotate" && !get) {
            invites.state(roomId, member.id);
            const tokenHash = invitationTokenHash(body.token);
            mutation(() => invites.rotate(roomId, tokenHash), () => { identity.requireMember(current); invites.state(roomId, member.id); });
            // A successful old receipt must never present its superseded link as current.
            result = invites.state(roomId, member.id);
          } else if (createsThread) {
            result = mutation(() => writes.createThread(roomId, member.id, body, subjects), assertObjects);
          } else if (parts.length === 4 && threadId && get) result = reads.threadState(roomId, threadId);
          else if (messages) {
            result = get ? reads.messages(roomId, threadId, integerQuery(url.searchParams, "before", null), integerQuery(url.searchParams, "limit", 50, 100)!)
              : mutation(() => writes.send(roomId, threadId, member.id, body.body, subjects, body.quote_id), assertObjects);
          } else if (parts.length === 5 && threadId && parts[4] === "share" && !get) {
            result = mutation(() => writes.share(roomId, threadId, member.id, body));
          } else throw new ImError("im.route_not_found", "找不到这个群聊操作", 404);
          assertObjects?.();
        } else throw new ImError("im.route_not_found", "找不到这个群聊操作", 404);
      }
      imJson(response, 200, result);
    } catch (error) { imFailure(response, error); }
    return true;
  }

  const discussionProject = (roomId: string, memberId: string) => {
    try { return reads.discussionProject(roomId, memberId); }
    catch (error) {
      if (error instanceof ImError) throw new ActionError("actions.forbidden", "讨论已不可读");
      throw error;
    }
  };
  return {
    handleImRequest,
    assertRoomMember: (roomId: string, memberId: string): void => reads.assertMember(roomId, memberId),
    discussionProject,
    discussionReferences(projectId: string, roomId: string, session: ImSession, views: readonly DiscussionMessagePart[]) {
      const member = identity.requireMember(requireSession(session));
      if (discussionProject(roomId, member.id) !== projectId) throw new ActionError("actions.forbidden", "讨论不属于当前项目");
      return reads.objectReferences(roomId, views);
    },
  };
}
