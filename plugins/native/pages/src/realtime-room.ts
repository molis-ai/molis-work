import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { RealtimeEvent } from "@molis-ai/molis-work-contracts/platform/realtime";
import { connectRealtimeRoom } from "@molis-ai/molis-work-plugin-sdk/realtime-room";
import { PendingWords, type TitleInput } from "./realtime-words.js";
import type { Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { applyPageEdits, pageEdits, patchRange, readSeed } from "./realtime-blocks.js";
import { roomTitle } from "./realtime-join.js";
import { picturesFor, shownPictures } from "./editor-pictures.js";
import { createRoomPictures, picturePart } from "./realtime-pictures.js";
import { cursorAt, peerCursors, readCursor, type PeerCursor } from "./realtime-presence.js";

export class PageReplica {
  private confirmed: Node | null = null;
  private readonly pending = new Map<string, JsonValue>();
  private opening = true;
  private matched = false;
  private checkpointSeen = false;
  private ancestor: Node | null = null;
  checkpoint?: string;
  constructor(private readonly initial: Node, private readonly savedCheckpoint?: string) {}

  get pendingWrites() { return this.pending.size > 0; }
  get seeded() { return this.confirmed !== null || this.pending.size > 0; }
  enqueue(id: string, value: JsonValue) { this.pending.set(id, value); }
  reject(id: string) { this.pending.delete(id); }
  receive(id: string, value: JsonValue) {
    this.pending.delete(id);
    this.confirmed = this.confirmed
      ? applyPageEdits(this.confirmed, value, id)
      : readSeed(value) ?? applyPageEdits(this.initial, value, id);
    this.checkpoint = id;
    if (this.opening) {
      if (this.savedCheckpoint === id) this.checkpointSeen = true;
      if (!this.ancestor || this.savedCheckpoint === id) {
        this.ancestor = this.confirmed;
        this.matched = false;
      }
      if (this.confirmed.eq(this.initial)) this.matched = true;
    }
  }
  /** Recover an edit saved outside this room against the revision that external writer read. */
  recover() {
    if (!this.opening || !this.confirmed) return [];
    this.opening = false;
    const edits = this.ancestor && !this.matched ? pageEdits(this.ancestor, this.initial) : [];
    this.ancestor = null;
    // Until the saved checkpoint actually appears in the room, missing local blocks are not evidence of a deletion.
    return this.checkpointSeen ? edits : edits.filter(edit => edit.next !== null);
  }
  document() {
    let doc = this.confirmed ?? this.initial;
    for (const [id, value] of this.pending) doc = applyPageEdits(doc, value, id);
    return doc;
  }
}

/** AI writes travel in block-sized operations; the final operation also removes any replaced source blocks. */
export function pageOperations(before: Node, next: Node, ai: boolean): JsonValue[] {
  const edits = pageEdits(before, next);
  if (!edits.length) return [];
  if (!ai) return [{ edits }];
  const writes = edits.filter(edit => edit.next !== null).map(edit => [edit]);
  if (!writes.length) return [{ edits }];
  writes[writes.length - 1]!.push(...edits.filter(edit => edit.next === null));
  return writes.map(chunk => ({ edits: chunk }));
}

type SaveConfirmation = "confirmed" | "read-only" | "offline" | "unconfirmed";
type RoomFields = {
  title(): string;
  receiveTitle(value: string): void;
  rejected(reason: "denied" | "invalid"): void;
  storageFailed?(): void;
};
type PagesRoom = ReturnType<typeof joinRoom>;
type RoomEditor = Pick<EditorView, "state" | "dispatch" | "isDestroyed">;
const sessions = new WeakMap<RoomEditor, PagesRoom>();
export const editorRoom = (view: RoomEditor) => sessions.get(view);

export function connectPageEditor(view: RoomEditor, host: Parameters<typeof connectRealtimeRoom>[0], documentId: string, setReadOnly: (readOnly: boolean) => void, checkpoint?: string, fields?: RoomFields) {
  const room = joinRoom(view, host, documentId, setReadOnly, checkpoint, fields);
  sessions.set(view, room);
  return () => {
    if (sessions.get(view) === room) sessions.delete(view);
    room.close();
  };
}

function joinRoom(view: RoomEditor, host: Parameters<typeof connectRealtimeRoom>[0], documentId: string, setReadOnly: (readOnly: boolean) => void, checkpoint?: string, fields?: RoomFields) {
  const replica = new PageReplica(view.state.doc, checkpoint);
  const peers = new Map<string, PeerCursor>();
  const titles = new Map<string, string>();
  let confirmedTitle: string | undefined;
  const waiters = new Set<(result: SaveConfirmation) => void>();
  function settle(result: SaveConfirmation) {
    if (result === "confirmed" && (replica.pendingWrites || titles.size)) return;
    for (const waiter of waiters) waiter(result);
    waiters.clear();
  }
  function renderTitle() {
    const title = [...titles.values()].at(-1) ?? confirmedTitle;
    if (title !== undefined && fields && fields.title() !== title) fields.receiveTitle(title);
  }
  let own: string | undefined, aiActivities = 0;
  let cursorTimer: ReturnType<typeof setTimeout> | undefined;
  let lastCursor: ReturnType<typeof selection> | undefined;
  let online = false, closed = false, applying = false, readOnly = true, aiAllowed = false;
  setReadOnly(true);
  const renderPeers = () => view.dispatch(view.state.tr.setMeta(peerCursors, [...peers.values()]));
  const words = new PendingWords();
  const room = connectRealtimeRoom(host, documentId, receive, rows => {
    for (const {op,spans} of rows) {
      if (picturePart(op.value)) continue;
      const title = roomTitle(op.value);
      if (title !== undefined && !readSeed(op.value)) titles.set(op.id, title);
      else replica.enqueue(op.id,op.value);
      words.restore(op.id,spans);
    }
  });

  const library = picturesFor(view), pictures = library && createRoomPictures(room, library, () => view.isDestroyed ? [] : shownPictures(view.state.doc));

  function recover() {
    if (readOnly) return;
    const edits = replica.recover();
    if (edits.length) {
      const value = { edits };
      replica.enqueue(room.submit(value), value);
    }
  }
  function selection() {
    const { doc, selection: { anchor, head } } = view.state;
    return { anchor: cursorAt(doc, anchor), head: cursorAt(doc, head) };
  }
  function publishCursor() {
    const cursor = selection();
    if (lastCursor?.anchor.block === cursor.anchor.block && lastCursor.anchor.offset === cursor.anchor.offset &&
      lastCursor.head.block === cursor.head.block && lastCursor.head.offset === cursor.head.offset) return;
    lastCursor = cursor;
    room.presence(cursor);
  }
  function stopCursorTimer() {
    clearTimeout(cursorTimer);
    cursorTimer = undefined;
  }
  function render() {
    const next = replica.document();
    const diff = patchRange(view.state.doc, next);
    if (!diff) return;
    applying = true;
    try {
      const transaction = view.state.tr.replace(diff.start, diff.fromEnd, next.slice(diff.start, diff.toEnd));
      view.dispatch(transaction.setMeta("addToHistory", false).setMeta("pages-absorbed-blocks", true));
    }
    finally { applying = false; }
  }
  function receive(event: RealtimeEvent) {
    if (closed || view.isDestroyed) return;
    switch (event.type) {
      case "ready":
        online = true;
        readOnly = event.readOnly;
        aiAllowed = !readOnly && event.aiAllowed === true;
        if (readOnly) settle("read-only");
        if (!aiAllowed && aiActivities) room.presence(null, true);
        own = event.participant?.id ?? own;
        if (own) peers.delete(own);
        setReadOnly(readOnly);
        if (!readOnly && !replica.seeded) {
          const seed = { seed: view.state.doc.toJSON(), title: fields?.title() ?? "" };
          replica.enqueue(room.submit(seed), seed);
        }
        recover();
        render();
        renderTitle();
        renderPeers();
        publishCursor();
        if (aiActivities && aiAllowed) room.presence(selection(), true);
        pictures?.opened(!readOnly);
        break;
      case "op":
        const picture = picturePart(event.value);
        if (picture) { pictures?.receive(event.id, picture); break; }
        const prior = replica.pendingWrites ? replica.document() : undefined;
        words.acknowledge(event.id);
        replica.receive(event.id, event.value);
        if (prior && replica.pendingWrites) {
          const diff = patchRange(prior, replica.document());
          if (diff) words.rebase(diff.start,diff.fromEnd,diff.toEnd);
        }
        titles.delete(event.id);
        confirmedTitle = roomTitle(event.value) ?? confirmedTitle;
        if (online) { recover(); render(); renderTitle(); settle("confirmed"); }
        break;
      case "presence": {
        if (event.participant.id === own) return;
        const cursor = readCursor(event.participant, event.value);
        if (cursor) peers.set(event.participant.id, cursor);
        else peers.delete(event.participant.id);
        if (online) renderPeers();
        break;
      }
      case "leave":
        peers.delete(event.participant.id);
        if (online) renderPeers();
        break;
      case "disconnected":
        online = false;
        stopCursorTimer();
        settle("offline");
        peers.clear();
        renderPeers();
        break;
      case "error":
        if (event.code === "TEAM_AI_DENIED" || event.code === "INVALID_REALTIME_FRAME") {
          if (event.id) { pictures?.settled(event.id); words.acknowledge(event.id); replica.reject(event.id); titles.delete(event.id); }
          render();
          renderTitle();
          if (event.code === "TEAM_AI_DENIED") aiAllowed = false;
          settle("confirmed");
          fields?.rejected(event.code === "TEAM_AI_DENIED" ? "denied" : "invalid");
        } else {
          readOnly = true;
          aiAllowed = false;
          settle("read-only");
          setReadOnly(true);
          if (event.code === "REALTIME_DRAFT_FAILED") fields?.storageFailed?.();
        }
        break;
    }
  }
  return {
    get checkpoint() { return replica.checkpoint; },
    get writable() { return !readOnly; },
    get canUseAi() { return online && !closed && aiAllowed; },
    async confirm(): Promise<SaveConfirmation> {
      if (closed) return "unconfirmed";
      if (readOnly) return "read-only";
      if (!replica.pendingWrites && !titles.size) return "confirmed";
      if (!online) return "offline";
      return new Promise<SaveConfirmation>(resolve => waiters.add(resolve));
    },
    get applying() { return applying; },
    aiWriting: false,
    setTitle(title: string, input?: TitleInput) {
      if (!readOnly && !closed) titles.set(room.submit({ title }, false, id => words.title(id,title,input)), title);
    },
    aiPresence(active: boolean) {
      aiActivities = Math.max(0, aiActivities + (active ? 1 : -1));
      if (!closed && online && aiAllowed) room.presence(aiActivities ? selection() : null, true);
    },
    updated(before: Node, next: Node, selectionChanged: boolean, transactions: readonly Transaction[] = [], input?: string) {
      if (applying || closed) return;
      if (!before.eq(next) && !readOnly && (!this.aiWriting || aiAllowed)) {
        const operations = pageOperations(before, next, this.aiWriting);
        operations.forEach((value, index) => {
          const record = index === 0 && transactions.length
            ? (id: string) => words.body(id,transactions,this.aiWriting ? undefined : input) : undefined;
          replica.enqueue(room.submit(value,this.aiWriting,record),value);
        });
        pictures?.changed();
      }
      if (selectionChanged && online && cursorTimer === undefined) {
        cursorTimer = setTimeout(() => {
          cursorTimer = undefined;
          if (online && !view.isDestroyed) publishCursor();
        }, 150);
      }
    },
    close() {
      closed = true;
      stopCursorTimer();
      settle("unconfirmed");
      pictures?.close();
      room.close();
      peers.clear();
      if (!view.isDestroyed) renderPeers();
    },
  };
}
