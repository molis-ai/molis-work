import type { HomeBlock, HomePieceContent, HomePictureKept } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { format, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindFileLanding } from "./arrange.js";
import { bindInk, EMPTY_INK, type InkContent } from "./ink.js";
import { newPen } from "./pieces.js";

// Putting the person's own pictures and drawings on the home. What is drawn shows at once and is saved when the pen rests; a picture is
// kept first and stands on the page once it is.

const PICTURE_TYPES = "image/png,image/jpeg,image/gif,image/webp";
/** How long the pen rests before the drawing is saved: a pause, not every stroke. */
const REST_MS = 900;

type Picture = Extract<HomePieceContent, { kind: "picture" }>;
// A caption changes the piece id, but the picture remains the same. Removing the block retires this target even if undo restores it.
interface PictureTarget { id: string; asset: string; upload?: AbortController }

export interface OwnContentPort {
  editing(): boolean;
  blocks(): readonly HomeBlock[];
  /** What a block shows as it was last saved. */
  saved(pieceId: string): HomePieceContent | undefined;
  add(contents: readonly { width?: HomeBlock["width"]; content: HomePieceContent }[], before: string | null): void;
  /** Resolve against the picture on the page when this edit reaches the front of the queue. Returning nothing cancels this edit. */
  put(blockId: string, content: () => HomePieceContent | undefined, options?: { caption?: true; stands?(taken: boolean): void }): void;
  keep(file: File, signal: AbortSignal): Promise<HomePictureKept>;
  /** What went wrong, in the Host's own words. */
  reason(error: unknown): string;
  redraw(): void;
  /** Said where the person is looking: what they put here may be far from the page's foot. */
  failed(message: string): void;
}

/** The size it is seen at; `null` when this browser cannot read it as a picture. */
async function sizeOf(file: File): Promise<{ pixel_width: number; pixel_height: number } | null> {
  try {
    const seen = await createImageBitmap(file);
    try { return { pixel_width: seen.width, pixel_height: seen.height }; }
    finally { seen.close(); }
  } catch { return null; }
}

export function createOwnContent(groups: HTMLElement, port: OwnContentPort) {
  const life = new AbortController(), pen = newPen(), drawings = new Map<string, InkContent>();
  const pick = groups.ownerDocument.createElement("input");
  pick.type = "file"; pick.accept = PICTURE_TYPES;
  const targets = new Map<string, PictureTarget>();
  let said: { text: string; failed: boolean } | null = null, replacing: PictureTarget | null = null, resting: ReturnType<typeof setTimeout> | undefined;

  const contentOf = (blockId: string, shown?: ReadonlyMap<string, HomeBlock>): HomePieceContent | undefined => {
    const block = shown ? shown.get(blockId) : port.blocks().find(held => held.id === blockId);
    return drawings.get(blockId) ?? (block?.kind === "piece" ? port.saved(block.piece_id) : undefined);
  };
  function targetFor(id: string): PictureTarget | undefined {
    const picture = contentOf(id);
    if (picture?.kind !== "picture") return;
    const held = targets.get(id);
    if (held?.asset === picture.asset) return held;
    held?.upload?.abort();
    const target = { id, asset: picture.asset };
    targets.set(id, target);
    return target;
  }
  function at(target: PictureTarget, shown?: ReadonlyMap<string, HomeBlock>): Picture | undefined {
    if (targets.get(target.id) !== target) return;
    const held = contentOf(target.id, shown);
    return held?.kind === "picture" && held.asset === target.asset ? held : undefined;
  }
  const inkOf = (blockId: string): InkContent => { const held = contentOf(blockId); return held?.kind === "ink" ? held : EMPTY_INK; };
  function flush() {
    clearTimeout(resting); resting = undefined;
    // It is drawn from here until the page has it, so nothing on it goes missing in between.
    for (const [id, drawn] of [...drawings]) port.put(id, () => drawn, { stands(taken) { if (taken && drawings.get(id) === drawn) drawings.delete(id); } });
  }
  function draw(id: string, strokes: InkContent["strokes"]) {
    drawings.set(id, { ...inkOf(id), strokes });
    clearTimeout(resting); resting = setTimeout(rest, REST_MS);
    port.redraw();
  }
  function rest() { resting = undefined; if (ink.drawing()) resting = setTimeout(rest, REST_MS); else flush(); }
  const ink = bindInk(groups, { pen: () => pen, ink: inkOf, change: draw });

  async function take(files: readonly File[], before: string | null, instead: PictureTarget | null) {
    if (!files.length || instead && !at(instead)) return;
    // Opening the chooser or cancelling it is not a new choice.
    const progress = { text: say.text({ owner: "workbench", key: "workbench.home.picture.keeping" }), failed: false };
    let signal = life.signal;
    if (instead) {
      instead.upload?.abort();
      instead.upload = new AbortController();
      signal = AbortSignal.any([life.signal, instead.upload.signal]);
      signal.addEventListener("abort", () => { if (said === progress) said = null; }, { once: true });
    }
    said = progress; port.redraw();
    const kept: Picture[] = [], refused: string[] = [];
    let failure: unknown;
    for (const file of files) {
      const size = await sizeOf(file);
      if (signal.aborted) return;
      if (!size) { refused.push(file.name); continue; }
      try { kept.push({ kind: "picture", ...await port.keep(file, signal), ...size, alt: "" }); }
      catch (error) { if (signal.aborted) return; refused.push(file.name); failure = error; }
    }
    if (signal.aborted) return;
    const names = { name: "names", kind: "text" as const, text: format.list.text(refused) };
    const issue = !refused.length ? null : { failed: true, text: failure !== undefined ? say.text({ owner: "workbench", key: "workbench.home.picture.not-kept", args: [names, { name: "reason", kind: "text", text: port.reason(failure) }] })
      : say.text({ owner: "workbench", key: "workbench.home.picture.refused", args: [names] }) };
    if (said === progress) said = issue;
    if (issue) port.failed(issue.text);
    const [picture] = kept;
    if (instead && picture) {
      port.put(instead.id, () => {
        const current = at(instead);
        if (signal.aborted || !current) return;
        delete instead.upload;
        instead.asset = picture.asset;
        return { ...picture, alt: current.alt };
      });
    } else if (instead) delete instead.upload;
    else if (kept.length) port.add(kept.map(content => ({ width: 3 as const, content })), before);
    port.redraw();
  }
  function choose(blockId: string | null) {
    const target = blockId ? targetFor(blockId) : null;
    if (target === undefined) return;
    replacing = target; pick.multiple = !target; pick.value = ""; pick.click();
  }
  pick.addEventListener("change", () => void take([...pick.files ?? []], null, replacing), { signal: life.signal });
  const unbindLanding = bindFileLanding(groups, port.editing, (files, before) => void take(files, before, null));

  return {
    pen, drawings, flush,
    /** A page that was left in the middle of a drawing saves it once it is back. */
    painted() { if (drawings.size && !resting && !ink.drawing()) resting = setTimeout(rest, REST_MS); },
    // Before displaying progress, drop selections for pictures no longer in this layout.
    reconcile() {
      if (!targets.size) return said;
      const shown = new Map(port.blocks().map(block => [block.id, block]));
      for (const target of targets.values()) {
        if (at(target, shown)) continue;
        targets.delete(target.id);
        target.upload?.abort();
      }
      return said;
    },
    quiet() { said = null; },
    caption(blockId: string, text: string) {
      const target = targetFor(blockId), alt = text.trim();
      if (target) port.put(blockId, () => {
        const held = at(target);
        if (held && held.alt !== alt) return { ...held, alt };
      }, { caption: true });
    },
    /** The controls of a picture and of a drawing; `false` for any other. */
    act(key: string): boolean {
      const [area, verb, first = ""] = key.split(":").map(decodeURIComponent);
      if (key === "add:picture") { choose(null); return true; }
      if (key === "add:ink") { port.add([{ content: EMPTY_INK }], null); return true; }
      if (area !== "own") return false;
      if (verb === "replace") choose(first);
      else if (verb === "back") draw(first, inkOf(first).strokes.slice(0, -1));
      else if (verb === "clear") draw(first, []);
      else {
        if (verb === "tone") Object.assign(pen, { tone: first, erasing: false });
        if (verb === "size") Object.assign(pen, { size: Number(first), erasing: false });
        if (verb === "erase") pen.erasing = !pen.erasing;
        port.redraw();
      }
      return true;
    },
    dispose() { clearTimeout(resting); life.abort(); ink.stop(); unbindLanding(); },
  };
}
