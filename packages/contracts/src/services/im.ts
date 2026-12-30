/**
 * The IM HTTP contract. All paths start with /im/api. GET /session first establishes an anonymous
 * HttpOnly cookie; POST /session names it. GET restores the resulting member.
 * GET /rooms -> { rooms: ImRoom[] }; POST /rooms -> { room: ImRoom }.
 * POST /projects/:project/room -> { room: ImRoom }, creating the project's
 * unique main room if needed. Current project access is required on every read
 * and write; rooms created without a project keep their own membership.
 * POST /join -> { room: ImRoom }; GET /rooms/:room -> ImRoomState.
 * GET /rooms/:room/invite -> ImInviteState (owner only, no mutation).
 * POST .../invite/rotate { client_id, token } -> current ImInviteState.
 * Both fields are reused together after an uncertain response.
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
 * request's size (IM_REQUEST_MAX_BYTES). The sender must be able to read an `object` source at that moment.
 * Only the protected local project discussion takes them; any other room of this service
 * refuses the request, and a server that does not read them drops them without a word, so a
 * page offers excerpts only where it knows they are read. Where they came from is asked of
 * the workbench: POST /rooms/:room/surfaces { excerpts: [{ message_id, part, excerpt }] }, or
 * { sources: ActionSubject[] } for words not sent yet -> { sources: ImExcerptOrigin[] }, in that order.
 * POST /rooms/:room/conclusions and .../threads/:thread/conclusions take
 * { client_id, body, open, source_ids, revises_id? } -> { message: ImMessage }: a new message at the end of that
 * conversation, holding the first version of a conclusion or the next one. Search,
 * quotes, read cursors, events and `share` treat it as any other message. A version saved meanwhile
 * from another window never refuses this one: both stay. It takes no object references and no excerpts, and a blank body is
 * refused. `source_ids` are messages of the same room, at least one, duplicates keeping their first position; one that holds or
 * shares a conclusion is refused: a conclusion rests on what was said. `revises_id` is the message whose version this one revises,
 * in the same conversation, by the person who recorded it; it need not be the newest, which the new version still follows.
 * GET /rooms/:room/conclusions?page_size=n&cursor=c -> ImConclusionPage: the newest
 * version of each conclusion in the room, open questions first, then the last saved (default page_size 50).
 * These are routes of their own so that a server without them answers 404 instead of
 * keeping a conclusion as an ordinary message. The local service has them. On a server
 * without them, the team's among them, `conclusions` is absent from ImRoomState, and a
 * page offers recording only where it is present.
 * POST /rooms/:room/messages/:message/edit { body } -> { message: ImMessage }; .../delete and
 * .../restore { } -> { message: ImMessage }. Only its author may. A conclusion is revised, not edited.
 * A deleted message leaves every list, search and count; what quotes, shares or rests on it says
 * `deleted` and has no words. Restore brings it back until the service starts again: then its words,
 * quotes and object references are gone from the store too, and restore answers im.message_forgotten.
 * GET /rooms/:room/search?q=text&page_size=n&cursor=c -> ImSearchPage, matching
 * message bodies, quoted words or topic titles within this room, newest first. The caller picks
 * page_size (default 50); next_cursor, passed back as cursor, reads the next page.
 * GET /rooms/:room/read -> { positions, unread }, keyed by thread id or an empty
 * string for the main room. POST with message_id advances only that message's
 * target cursor monotonically and returns the same shape.
 * GET /rooms/:room/threads/:thread -> ImThreadState.
 * GET/POST .../threads/:thread/messages have the same shapes as group messages.
 * POST .../threads/:thread/share -> { message: ImMessage } (new group message).
 * GET /rooms/:room/events is SSE: ready/reset { cursor }, change
 * { cursor, room_id, kind: "member" | "message" | "thread" | "invite", entity_id, thread_id | null }.
 * Reconnect using Last-Event-ID or ?since=cursor. Refetch the room and current
 * message views on ready/reset/change; events never substitute message history.
 * Errors return { code, error, text_key }: `error` is the sentence in the reader's language, `text_key` the dictionary words it
 * was read from (decision 97). POST success status is 200, including replays.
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
/**
 * Where quoted words came from, as the person asking may read it now, told to the lasting owner of the project at the local workbench only.
 * `gone`: there is a source, and it cannot be read now. `unread`: it was not read this time, and asking again may tell. `none`: there is
 * nothing to look up.
 */
export type ImExcerptOrigin = { state: "read"; subject: ActionSubject; title: string } | { state: "gone" } | { state: "unread" } | { state: "none" };

/** L5-16: the local service parses a whole JSON request in memory, words quoted from outside the chat included. */
export const IM_REQUEST_MAX_BYTES = 64_000;

/** Which version of which conclusion a message holds. The conclusion's words are the message's own `body`. */
export interface ImConclusionVersion {
  /** The same in every version: the id of the message that holds the first. */
  conclusion_id: string;
  /** From 1, in the order they were saved. */
  version: number;
  /** Not settled yet: an open question, never shown as a conclusion. */
  open: boolean;
}
/** What one person recorded from the discussion: their own judgment, not everyone's agreement. */
export interface ImConclusion extends ImConclusionVersion {
  /** The version it was written from; null in the first. Not always the one just before it: two windows can revise the same version. */
  revises: null | { message_id: string; version: number };
  /** The messages it rests on, whole, in the order they were chosen; at least one. None of them holds or shares a conclusion. */
  sources: ImMessage[];
}
/** Where the newest version of a conclusion is. Older versions, and shares of them, keep their words and point here. */
export interface ImConclusionHead { conclusion_id: string; version: number; message_id: string; thread_id: string | null }

export interface ImMessage {
  id: string;
  sequence: number;
  room_id: string;
  thread_id: string | null;
  author: ImMember;
  body: string;
  created_at: string;
  /** When its author last changed the words; absent when they never did. */
  edited_at?: string;
  /** Its author took it back: only its place is left, no words. Seen from what quotes it, rests on it, or answers its deletion. */
  deleted?: true;
  /** Quoted from outside the chat, in order; absent when nothing is. `body` is empty when the message holds only these. Not a reply: that is `quoted_message`. */
  excerpts?: ImExcerpt[];
  quoted_message: null | { id: string; body: string; deleted?: true; excerpts?: ImExcerpt[]; author: ImMember; thread_id: string | null };
  /** Present when the message holds a version of a conclusion. */
  conclusion?: ImConclusion;
  /** A group message sharing a real reply; original content is not copied. */
  shared_reply: null | {
    message_id: string;
    thread_id: string;
    thread_title: string;
    author: ImMember;
    body: string;
    deleted?: true;
    excerpts?: ImExcerpt[];
    /** Present when the reply holds a version of a conclusion: the one that was shared, whatever came after it. */
    conclusion?: ImConclusionVersion;
  };
}

/** One message, as an object the person can put into a work item. */
export const DISCUSSION_MESSAGE_KIND = "discussion_message";
/** Where a message is opened (`OpenTarget.id` of the `discussion` surface): its topic, empty for the main discussion, and the message. */
export const discussionPlace = (threadId: string | null, messageId: string): string => `${threadId ?? ""}#${messageId}`;
/** A place without a message is the topic itself. */
export function readDiscussionPlace(place: string): { thread_id: string; message_id?: string } {
  const at = place.indexOf("#");
  return at < 0 ? { thread_id: place } : { thread_id: place.slice(0, at), message_id: place.slice(at + 1) };
}

/** Something said in a discussion. `mine`: by the person this Home belongs to. */
export interface DiscussionLine { message_id: string; author: string; mine: boolean; at: string; text: string }
/** A topic, or a project's main discussion (`thread_id` null), by its latest message. */
export interface DiscussionTalk {
  thread_id: string | null;
  topic: { title: string; number: number | null } | null;
  last_at: string;
  /** Its latest messages that hold what was looked for, or its latest one where nothing was; `more`: how many others do. */
  lines: DiscussionLine[];
  more: number;
}
/** What was looked for in one project's discussion, as this device has it, the topic last spoken in first. `kept_here`: the rest of the room is with its server. */
export interface DiscussionFound { talks: DiscussionTalk[]; kept_here?: true }
/** Messages of one topic that follow each other, oldest first, with the one asked for among them. */
export interface DiscussionStretch { topic: DiscussionTalk["topic"]; said: DiscussionLine[] }
/** `query` absent: the latest topics. `unread`: the projects whose discussion could not be read; `kept_here`: those only looked through as far as this device has them. */
export interface DiscussionSearchRequest { query?: string; project_ids: string[] }
export interface DiscussionSearchResult { talks: (DiscussionTalk & { project_id: string })[]; unread: string[]; kept_here: string[] }
/** `message_id`: the one to have in the middle; absent, the latest. */
export interface DiscussionAroundRequest { project_id: string; thread_id: string | null; message_id?: string; limit?: number }
export interface DiscussionAroundResult { topic: DiscussionTalk["topic"]; lines: DiscussionLine[]; earlier: string | null; later: string | null }

export interface ImThread {
  id: string;
  room_id: string;
  title: string;
  source_message_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}
export interface ImRoomState {
  room: ImRoom;
  members: ImMember[];
  threads: ImThread[];
  /**
   * Where the newest version of each conclusion in the room is. A message already read does not change when a later version
   * is saved, so whether one has been revised since is told from here: `version` is higher than its own. Empty when there is
   * none yet; absent when the server does not record conclusions.
   */
  conclusions?: ImConclusionHead[];
}
export interface ImThreadState { thread: ImThread; context: ImMessage[] }
export interface ImMessagePage { messages: ImMessage[]; has_more: boolean; next_before: number | null }
/** Matching messages, newest first. */
export type ImSearchPage = Page<ImMessage>;
/** The newest version of each conclusion, open questions included. */
export type ImConclusionPage = Page<ImMessage>;
export interface ImReadState { positions: Record<string, number>; unread: Record<string, boolean> }
/** Safe invitation state. The caller keeps the original token only in its current page's memory. */
export interface ImInviteState { room_id: string; token_hash: string | null }

/** Each POST carries a fresh stable client_id, reused only for that exact operation. */
export interface ImMutation { client_id: string }
