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

export interface OwnContentPort {
  editing(): boolean;
  blocks(): readonly HomeBlock[];
  /** What a block shows as it was last saved. */
  saved(pieceId: string): HomePieceContent | undefined;
  add(contents: readonly { width?: HomeBlock["width"]; content: HomePieceContent }[], before: string | null): void;
  /** Gives a block new content; an edit is a new piece. `stands` says whether the page took it. */
  put(blockId: string, content: HomePieceContent, stands?: (taken: boolean) => void): void;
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
    const seen = await createImageBitmap(file), size = { pixel_width: seen.width, pixel_height: seen.height };
    seen.close();
    return size;
  } catch { return null; }
}

export function createOwnContent(groups: HTMLElement, port: OwnContentPort) {
  const life = new AbortController(), pen = newPen(), drawings = new Map<string, InkContent>();
  const pick = groups.ownerDocument.createElement("input");
  pick.type = "file"; pick.accept = PICTURE_TYPES;
  let said: { text: string; failed: boolean } | null = null, replacing: string | null = null, resting: ReturnType<typeof setTimeout> | undefined;

  const contentOf = (blockId: string): HomePieceContent | undefined => {
    const block = port.blocks().find(held => held.id === blockId);
    return drawings.get(blockId) ?? (block?.kind === "piece" ? port.saved(block.piece_id) : undefined);
  };
  const inkOf = (blockId: string): InkContent => { const held = contentOf(blockId); return held?.kind === "ink" ? held : EMPTY_INK; };
  function flush() {
    clearTimeout(resting); resting = undefined;
    // It is drawn from here until the page has it, so nothing on it goes missing in between.
    for (const [id, drawn] of [...drawings]) port.put(id, drawn, taken => { if (taken && drawings.get(id) === drawn) drawings.delete(id); });
  }
  function draw(id: string, strokes: InkContent["strokes"]) {
    drawings.set(id, { ...inkOf(id), strokes });
    clearTimeout(resting); resting = setTimeout(rest, REST_MS);
    port.redraw();
  }
  function rest() { resting = undefined; if (ink.drawing()) resting = setTimeout(rest, REST_MS); else flush(); }
  const ink = bindInk(groups, { pen: () => pen, ink: inkOf, change: draw });

  async function take(files: readonly File[], before: string | null, instead: string | null) {
    if (!files.length) return;
    said = { text: say.text({ owner: "workbench", key: "workbench.home.picture.keeping" }), failed: false }; port.redraw();
    const kept: Extract<HomePieceContent, { kind: "picture" }>[] = [], refused: string[] = [];
    let failure: unknown;
    for (const file of files) {
      const size = await sizeOf(file);
      if (life.signal.aborted) return;
      if (!size) { refused.push(file.name); continue; }
      try { kept.push({ kind: "picture", ...await port.keep(file, life.signal), ...size, alt: "" }); }
      catch (error) { if (life.signal.aborted) return; refused.push(file.name); failure = error; }
    }
    const names = { name: "names", kind: "text" as const, text: format.list.text(refused) };
    said = !refused.length ? null : { failed: true, text: failure !== undefined ? say.text({ owner: "workbench", key: "workbench.home.picture.not-kept", args: [names, { name: "reason", kind: "text", text: port.reason(failure) }] })
      : say.text({ owner: "workbench", key: "workbench.home.picture.refused", args: [names] }) };
    if (said) port.failed(said.text);
    const held = instead ? contentOf(instead) : undefined;
    if (instead && kept[0]) port.put(instead, { ...kept[0], alt: held?.kind === "picture" ? held.alt : "" });
    else if (kept.length) port.add(kept.map(content => ({ width: 3 as const, content })), before);
    port.redraw();
  }
  function choose(blockId: string | null) { replacing = blockId; pick.multiple = !blockId; pick.value = ""; pick.click(); }
  pick.addEventListener("change", () => void take([...pick.files ?? []], null, replacing), { signal: life.signal });
  const unbindLanding = bindFileLanding(groups, port.editing, (files, before) => void take(files, before, null));

  return {
    pen, drawings, flush,
    /** A page that was left in the middle of a drawing saves it once it is back. */
    painted() { if (drawings.size && !resting && !ink.drawing()) resting = setTimeout(rest, REST_MS); },
    said: () => said,
    quiet() { said = null; },
    caption(blockId: string, text: string) { const held = contentOf(blockId); if (held?.kind === "picture" && held.alt !== text.trim()) port.put(blockId, { ...held, alt: text.trim() }); },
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
