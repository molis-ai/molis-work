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
    if (!session || session.expires_at <= Date.now()) throw new ImError("im.unauthenticated", "IM session missing or expired", 401, { text_key: "workbench.discussion.name-prompt" });
    return session;
  };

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
            if (get || (!createsThread && !messages)) throw new ImError("im.invalid_subjects", "Subject references require a message", 400, { text_key: "workbench.local-collab.error.subjects-message-only" });
            if (!authorizeSubjects) throw new ImError("im.subjects_forbidden", "Subject authorization unavailable outside the local project discussion", 403, { text_key: "workbench.local-collab.error.subjects-project-only" });
            const projectId = reads.discussionProject(roomId, member.id);
            const assertRoom = () => {
              identity.requireMember(current);
              if (reads.discussionProject(roomId, member.id) !== projectId) throw new ImError("im.forbidden", "Discussion no longer belongs to the current project", 403, { text_key: "workbench.local-collab.error.discussion-moved" });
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
            : mutation(unchanged => writes.markRead(roomId,member.id,textInput(body.message_id,'id',100), unchanged));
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
          } else throw new ImError("im.route_not_found", "IM route not found", 404, { text_key: "common.error.endpoint-not-found" });
          assertObjects?.();
        } else throw new ImError("im.route_not_found", "IM route not found", 404, { text_key: "common.error.endpoint-not-found" });
      }
      imJson(response, 200, result);
    } catch (error) { imFailure(response, error); }
    return true;
  }

  const discussionProject = (roomId: string, memberId: string) => {
    try { return reads.discussionProject(roomId, memberId); }
    catch (error) {
      if (error instanceof ImError) throw new ActionError("actions.forbidden", "Discussion no longer readable", { text_key: "workbench.local-collab.error.discussion-unavailable" });
      throw error;
    }
  };
  return {
    handleImRequest,
    assertRoomMember: (roomId: string, memberId: string): void => reads.assertMember(roomId, memberId),
    discussionProject,
    discussionReferences(projectId: string, roomId: string, session: ImSession, views: readonly DiscussionMessagePart[]) {
      const member = identity.requireMember(requireSession(session));
      if (discussionProject(roomId, member.id) !== projectId) throw new ActionError("actions.forbidden", "Discussion project mismatch", { text_key: "workbench.local-collab.error.discussion-moved" });
      return reads.objectReferences(roomId, views);
    },
  };
}
