import type { Node } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { hoverKey } from "./editor-block-menu.js";
import { dataPicture, heldPictures, isPictureRef } from "./picture-refs.js";
import { nodesInSpan } from "./reorder.js";

/** The library's pictures as an editor reaches them. A surface without a library leaves them whole in the document. */
export interface PagesPictures {
  /** Holds a picture put into the document while the library keeps it, and answers its reference at once. */
  carry(src: string): string;
  /** Keeps a picture given whole in the library and answers its reference. */
  add(src: string): Promise<string>;
  /** Draws a kept picture. One that cannot be read makes the image say `error`. */
  show(image: HTMLImageElement, ref: string): void;
  /** A kept picture, whole. */
  read(ref: string): Promise<string>;
  /** Which of these the library does not have. */
  missing(refs: readonly string[]): Promise<string[]>;
  /** A picture that came whole but could not be kept: drawn from here while the page is open. */
  arrived(ref: string, src: string): void;
  /** A file that is no picture a document can hold: the person is told, instead of nothing happening. */
  refused(name: string): void;
  /** Pictures pasted by reference only, from a space whose pictures are not here: the person is told how many stayed behind. */
  leftBehind(count: number): void;
  /** A picture file could not be read. */
  failed(error: unknown): void;
}

const libraries = new WeakMap<object, PagesPictures>();
export const usePictures = (view: object, pictures: PagesPictures) => { libraries.set(view, pictures); };
export const picturesFor = (view: object) => libraries.get(view);

const ARRIVED = "pages:picture-arrived";
/** A picture shown before its bytes were here (a teammate's, a pasted one) can be drawn now. */
export const pictureArrived = (ref: string) => { document.dispatchEvent(new CustomEvent(ARRIVED, { detail: ref })); };
export function onPictureArrived(listen: (ref: string) => void): () => void {
  const heard = (event: Event) => listen((event as CustomEvent<string>).detail);
  document.addEventListener(ARRIVED, heard);
  return () => document.removeEventListener(ARRIVED, heard);
}

/**
 * Whatever puts a picture whole into the document (a file, a paste, a drop, Markdown), the page takes its bytes out in the same edit, so the
 * words beside it are never kept waiting and neither a save nor a shared room carries them. What arrives from another place is left as it came.
 */
export const carriedPicturesPlugin = (pictures: PagesPictures) => new Plugin({
  appendTransaction(transactions, before, state) {
    if (!transactions.some(tr => tr.docChanged) || transactions.some(tr => tr.getMeta("pages-absorbed-blocks"))) return null;
    const tr = state.tr, put = new Set<string>();
    state.doc.descendants((node, pos) => {
      if (node.type.name !== "image" || !dataPicture(node.attrs.src)) return;
      const ref = pictures.carry(node.attrs.src);
      put.add(ref);
      tr.setNodeAttribute(pos, "src", ref);
    });
    if (!put.size) return null;
    // One that stood here without its bytes and is now put in again, whole, can be drawn and sent where it already stands.
    const again = shownPictures(before.doc).filter(ref => put.has(ref));
    if (again.length) queueMicrotask(() => again.forEach(pictureArrived));
    return tr;
  },
});

export function shownPictures(doc: Node): string[] {
  const refs = new Set<string>();
  doc.descendants(node => { if (node.type.name === "image" && isPictureRef(node.attrs.src)) refs.add(node.attrs.src); });
  return [...refs];
}

/** L5-16: how much is held whole for one selection. Beyond it a copied picture is only a reference, which still pastes inside this space. */
const HELD_CHARS = 64_000_000;

function selectedPictures(state: EditorState): string[] {
  const refs = new Set<string>(), note = (node: Node) => { if (node.type.name === "image" && isPictureRef(node.attrs.src)) refs.add(node.attrs.src); };
  const hover = hoverKey.getState(state);
  if (hover && hover.anchor >= 0 && hover.head >= 0) for (const node of nodesInSpan(state.doc, hover.anchor, hover.head) ?? []) { note(node); node.descendants(note); }
  if (!state.selection.empty) state.doc.nodesBetween(state.selection.from, state.selection.to, note);
  return [...refs];
}

/**
 * Reads the selected pictures ahead. The browser takes what is copied at the moment of the key press, so bytes read only then would come
 * too late for a paste into another space or another app.
 */
export function heldPicturesPlugin(pictures: PagesPictures): Plugin {
  let wanted: readonly string[] = [];
  const hold = async (refs: readonly string[]) => {
    wanted = refs;
    for (const ref of heldPictures.keys()) if (!refs.includes(ref)) heldPictures.delete(ref);
    let chars = [...heldPictures.values()].reduce((sum, src) => sum + src.length, 0);
    for (const ref of refs) {
      if (heldPictures.has(ref)) continue;
      const src = await pictures.read(ref).catch(() => null);
      if (wanted !== refs || (src && (chars += src.length) > HELD_CHARS)) return;
      if (src) heldPictures.set(ref, src);
    }
  };
  return new Plugin({
    view: () => ({
      update(view: EditorView, before: EditorState) {
        if (view.state.selection.eq(before.selection) && hoverKey.getState(view.state) === hoverKey.getState(before)) return;
        const refs = selectedPictures(view.state);
        if (refs.length !== wanted.length || refs.some((ref, index) => ref !== wanted[index])) void hold(refs);
      },
      destroy() { wanted = []; heldPictures.clear(); },
    }),
  });
}
