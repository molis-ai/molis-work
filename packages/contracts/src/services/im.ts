/**
 * The IM HTTP contract. All paths start with /im/api. GET /session first establishes an anonymous
 * HttpOnly cookie; POST /session names it. GET restores the resulting member.
 * GET /rooms -> ImRoomList; POST /rooms -> { room: ImRoom }.
 * POST /projects/:project/room -> { room: ImRoom }, creating the project's
 * unique main room if needed. Current project access is required on every read
 * and write; rooms created without a project keep their own membership.
 * POST /join -> { room: ImRoom }; GET /rooms/:room -> ImRoomState.
 * GET /rooms/:room/invite -> ImInviteState (owner only, no mutation).
 * POST .../invite/rotate accepts ImRotateInviteInput -> current ImInviteState.
 * The page generates a cryptographically random 32-byte token (64 lower-case hex
 * characters), keeps it only in memory and builds its link locally. The server
 * and receipts retain only its SHA-256. A replay rechecks current ownership and
 * returns the current hash; it never reactivates a token superseded later.
 * GET /rooms/:room/messages?before=sequence&limit=50 -> ImMessagePage.
 * POST /rooms/:room/messages -> { message: ImMessage }.
 * POST /rooms/:room/threads -> ImThreadState. Optional body or object references
 * create the first reply in the same transaction; one is required without a source.
 * A source supplies itself and at most three preceding group messages as context.
 * Message POSTs accept quote_id only for an existing message in the same room.
 * A protected local project discussion can send ordered object references
 * with or without text. Duplicates keep their first position. Ordinary chat
 * responses, quotes and shares carry message identity, not object references
 * or display values. The workbench uses that identity to read current objects.
 * `excerpts` (ImExcerptInput[], in the draft's order) are words quoted from outside
 * the chat. POST .../messages, .../threads/:thread/messages and .../threads take
 * them; share does not. A blank one refuses the request, so none is dropped unseen;
 * with one or more, neither a body nor an object is needed. They are part of what a client_id stands for and of the
 * request's size. The sender must be able to read an `object` source at that moment.
 * Batch 119-5 step 6 brings this to the protected local project discussion only:
 * until a server reads them it drops them without a word, so a page offers excerpts
 * only where it knows they are read.
 * GET /rooms/:room/search?q=text&page_size=n&cursor=c -> ImSearchPage, matching
 * message bodies or topic titles within this room, newest first. The caller picks
 * page_size (default 50); next_cursor, passed back as cursor, reads the next page.
 * GET /rooms/:room/read -> { positions, unread }, keyed by thread id or an empty
 * string for the main room. POST with message_id advances only that message's
 * target cursor monotonically and returns the same shape.
 * GET /rooms/:room/threads/:thread -> ImThreadState.
 * GET/POST .../threads/:thread/messages have the same shapes as group messages.
 * POST .../threads/:thread/share -> { message: ImMessage } (new group message).
 * GET /rooms/:room/events is SSE: ready/reset { cursor }, change ImChange.
 * Reconnect using Last-Event-ID or ?since=cursor. Refetch the room and current
 * message views on ready/reset/change; events never substitute message history.
 * Errors return ImFailure. POST success status is 200, including replays.
 * Other mutation receipts replay their original result; invitation receipts
 * cannot report an old token as current, so that route rereads the safe state.
 */
import type { ActionSubject } from "../platform/actions.js";
import type { Page } from "../platform/refresh.js";

/** Shared group chat DTOs. Runtime Sessions are a separate product. */
export interface ImMember {
  id: string;
  display_name: string;
}

export interface ImRoom {
  id: string;
  project_id: string | null;
  title: string;
  owner_id: string;
  created_at: string;
  updated_at: string;
  member_count: number;
  latest_message: string | null;
}

/**
 * Where quoted words came from. `object` is something the sender can read now. `assistant` is an answer from the sender's
 * own assistant, which nobody else has. `none` is anything else: words whose place has no reader, so there is nothing to look up.
 */
export type ImExcerptSource = { kind: "object"; subject: ActionSubject } | { kind: "assistant" } | { kind: "none" };
/** Words from outside the chat, whole as the person took them, on their way into a message. */
export interface ImExcerptInput { text: string; source: ImExcerptSource }
/**
 * The same words in a message. The person sent them, so everyone in the room reads them, and they stay when their source changes or goes.
 * A message does not say that an object is behind them, let alone which: like object references, not even their number is returned
 * (S-im-discussion-objects). Without a `source`, the workbench asks by message and by the excerpt's place in it, and each reader is told
 * only what they may read today, which may be nothing.
 */
export interface ImExcerpt { text: string; source?: "assistant" }

export interface ImMessage {
  id: string;
  sequence: number;
  room_id: string;
  thread_id: string | null;
  author: ImMember;
  body: string;
  created_at: string;
  /** Quoted from outside the chat, in order; absent when nothing is. `body` is empty when the message holds only these. Not a reply: that is `quoted_message`. */
  excerpts?: ImExcerpt[];
  quoted_message: null | { id: string; body: string; excerpts?: ImExcerpt[]; author: ImMember; thread_id: string | null };
  /** A group message sharing a real reply; original content is not copied. */
  shared_reply: null | {
    message_id: string;
    thread_id: string;
    thread_title: string;
    author: ImMember;
    body: string;
    excerpts?: ImExcerpt[];
  };
}

export interface ImThread {
  id: string;
  room_id: string;
  title: string;
  source_message_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  reply_count: number;
  latest_reply: string | null;
}
export interface ImRoomList { rooms: ImRoom[] }
export interface ImRoomState { room: ImRoom; members: ImMember[]; threads: ImThread[] }
export interface ImThreadState { thread: ImThread; context: ImMessage[] }
export interface ImMessagePage { messages: ImMessage[]; has_more: boolean; next_before: number | null }
/** Matching messages, newest first. */
export type ImSearchPage = Page<ImMessage>;
export interface ImReadState { positions: Record<string, number>; unread: Record<string, boolean> }
/** Safe invitation state. The caller keeps the original token only in its current page's memory. */
export interface ImInviteState { room_id: string; token_hash: string | null }
/** A refusal body: `error` is the sentence in the reader's language, `text_key` the dictionary words it was read from (decision 97). */
export interface ImFailure { code: string; error: string; text_key: string }
export interface ImChange {
  cursor: number;
  room_id: string;
  kind: "member" | "message" | "thread" | "invite";
  entity_id: string;
  thread_id: string | null;
}

/** Each POST carries a fresh stable client_id, reused only for that exact operation. */
export interface ImMutation { client_id: string }
/** One explicit generation/rotation intent. Reuse both fields after an uncertain response. */
export interface ImRotateInviteInput extends ImMutation { token: string }
