import { SURFACE_LANDING_AT_EVENT, type SurfaceLandingAt } from "@molis-ai/molis-work-contracts/services/contextual";
import type { OwnDrag } from "../contextual/carry-source.js";

const EDGE = 64;

/**
 * An editor moves its own words by the browser's drag, and Chromium keeps that drag inside a plugin's page: same-page, cross-site drags
 * are refused. So the workbench follows the pointer out of an editor as it does anywhere else, and while the pointer is over the editor
 * the same drag is played back to it. Where the words would land, whether they are moved or copied, and the undo stay the editor's.
 *
 * Whether the pointer is over the editor is the workbench's to say, by asking where this point lands: the message box lies over the foot
 * of a page, and only the workbench sees what is on top.
 */
export function playToEditor(start: DragEvent, editor: Element): OwnDrag {
  const data = new DataTransfer(), life = new AbortController();
  for (const type of start.dataTransfer?.types ?? []) data.setData(type, start.dataTransfer!.getData(type));
  let keys: MouseEvent = start, at: { readonly x: number; readonly y: number } | null = null;
  let released: MouseEvent | null = null, over = false;
  // What the pointer does to the selection while it carries them is not the person's choice of words: the editor does not hear of it.
  let quiet = true, whole = true;
  window.addEventListener("selectionchange", event => { if (quiet) event.stopImmediatePropagation(); }, { capture: true, signal: life.signal });
  // The editor may draw its text again meanwhile (it saves, someone else writes): the words are kept by where they stand in it.
  const selection = getSelection()!, chosen = selection.getRangeAt(0), words = chosen.toString(), before = document.createRange();
  before.setStart(editor, 0);
  before.setEnd(chosen.startContainer, chosen.startOffset);
  const from = before.toString().length;
  /** Selects them again and tells the editor, once. False: they no longer stand there. */
  const reselect = () => {
    if (!quiet) return whole;
    const texts = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT), again = document.createRange();
    let passed = 0, begun = false;
    for (let text = words ? texts.nextNode() as Text | null : null; text; passed += text.length, text = texts.nextNode() as Text | null) {
      if (!begun && passed + text.length > from) { again.setStart(text, from - passed); begun = true; }
      if (!begun || passed + text.length < from + words.length) continue;
      again.setEnd(text, from + words.length - passed);
      break;
    }
    whole = !words || again.toString() === words;
    if (words && whole) { selection.removeAllRanges(); selection.addRange(again); }
    quiet = false;
    document.dispatchEvent(new Event("selectionchange"));
    return whole;
  };
  const play = (type: string, to: Element, copy = false) => to.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: at?.x, clientY: at?.y,
    altKey: copy || keys.altKey, ctrlKey: copy || keys.ctrlKey, metaKey: keys.metaKey, shiftKey: keys.shiftKey }));
  const finish = () => {
    if (over) return;
    over = true;
    clearInterval(scrolling);
    reselect();
    play("dragend", editor);
  };
  let box: Element = document.scrollingElement ?? document.documentElement;
  for (let up: Element | null = editor; up; up = up.parentElement) if (up.scrollHeight > up.clientHeight && /auto|scroll/.test(getComputedStyle(up).overflowY)) { box = up; break; }
  // Near the top or the foot the editor scrolls on, as it does under the browser's own drag.
  const scrolling = setInterval(() => {
    if (!at || released) return;
    const { top, bottom } = box === document.scrollingElement ? { top: 0, bottom: innerHeight } : box.getBoundingClientRect();
    const by = at.y < top + EDGE ? -10 : at.y > bottom - EDGE ? 10 : 0, was = box.scrollTop, hit = by && document.elementFromPoint(at.x, at.y);
    if (!hit) return;
    box.scrollTop += by;
    if (box.scrollTop !== was && editor.contains(hit)) play("dragover", hit);
  }, 30);

  window.addEventListener(SURFACE_LANDING_AT_EVENT, event => {
    const { point, answer } = (event as CustomEvent<SurfaceLandingAt>).detail, hit = event.target as Element;
    if (!point || !editor.contains(hit)) {
      if (at && !over) play("dragleave", editor);
      at = null;
      return;
    }
    event.stopImmediatePropagation();
    answer(null, "");
    if (over) return;
    at = point;
    // A question asked before the release can still be on its way: only the one about that point is the drop.
    const dropped = released && Math.abs(released.clientX - point.x) < 1 && Math.abs(released.clientY - point.y) < 1;
    if (!dropped) { play("dragover", hit); return; }
    // A move takes away what is selected: only the very words that were picked up. Otherwise they are copied, and nothing is lost.
    play("drop", hit, !reselect());
    finish();
  }, { capture: true, signal: life.signal });

  const end = () => { finish(); life.abort(); };
  return {
    move(event) { keys = event; },
    inside: () => at !== null,
    // The workbench asks once more about the point it was let go at; what it puts elsewhere it does not ask about. The next press
    // or key ends the wait: told later, the editor would take the end of this drag for the end of the next, and copy the words instead of moving them.
    letGo(event) {
      keys = released = event;
      if (!at) reselect();
      setTimeout(end, 2000);
      for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, end, { capture: true, signal: life.signal });
    },
    end,
  };
}
