import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import type { RealtimeParticipant } from "@molis-ai/molis-work-contracts/platform/realtime";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { Translate } from "./editor-types.js";
import { t } from "./editor-view-ui.js";

type Point = { block: string; offset: number };
export type PeerCursor = { anchor: Point; head: Point; participant: RealtimeParticipant };
export const peerCursors = new PluginKey<readonly PeerCursor[]>("pages-peer-cursors");

function readPoint(value: JsonValue): Point | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return typeof value.block === "string" && typeof value.offset === "number" && Number.isSafeInteger(value.offset)
    ? { block: value.block, offset: value.offset } : null;
}

export function readCursor(participant: RealtimeParticipant, value: JsonValue): PeerCursor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const anchor = readPoint(value.anchor), head = readPoint(value.head);
  return anchor && head ? { participant, anchor, head } : null;
}

export function cursorAt(doc: Node, pos: number): Point {
  const point = doc.resolve(pos);
  const index = Math.min(point.index(0), doc.childCount - 1);
  const offset = point.depth ? pos - point.before(1) : (point.index(0) === doc.childCount ? doc.child(index).nodeSize : 0);
  return { block: doc.child(index).attrs.id, offset };
}

export function positionOf(doc: Node, point: Point): number | undefined {
  let result: number | undefined;
  doc.forEach((block, offset) => {
    if (block.attrs.id === point.block) result = offset + Math.max(0, Math.min(point.offset, block.nodeSize));
  });
  return result;
}

export function cursorDecorations(doc: Node, peers: readonly PeerCursor[], translate?: Translate) {
  const marks: Decoration[] = [];
  for (const { anchor, head, participant } of peers) {
    const a = positionOf(doc, anchor), b = positionOf(doc, head);
    if (a === undefined || b === undefined) continue;
    const label = participant.kind === "ai" ? t(translate, "pages.realtime.ai", { name: participant.initiator ?? participant.userId }) : participant.userId;
    if (a !== b) marks.push(Decoration.inline(Math.min(a, b), Math.max(a, b), { class: "pages-peer-selection", title: label }));
    marks.push(Decoration.widget(b, () => {
      const caret = document.createElement("span");
      caret.className = "pages-peer-caret";
      caret.setAttribute("aria-label", label);
      return caret;
    }, { key: participant.id + label, side: -1 }));
  }
  return DecorationSet.create(doc, marks);
}

export function peerCursorPlugin(translate?: Translate) {
  return new Plugin<readonly PeerCursor[]>({
    key: peerCursors,
    state: { init: () => [], apply: (tr, peers) => tr.getMeta(peerCursors) ?? peers },
    props: { decorations: state => cursorDecorations(state.doc, peerCursors.getState(state) ?? [], translate) },
  });
}
