/** Work's sharing boundary, applied to a Kit-validated private V3 export, never to the draft itself. */
type RecordValue = Record<string, unknown>;
const drawFields: Record<string, readonly string[]> = {
  stroke: ["inkGen", "tool", "color", "width", "opacity", "points"],
  arrow: ["inkGen", "color", "width", "x1", "y1", "x2", "y2"],
  rect: ["inkGen", "color", "width", "x", "y", "w", "h"],
  note: ["x", "y", "w", "text", "color", "done", "mergedCardId"],
  text: ["x", "y", "text", "color", "fontSize", "mergedCardId"],
  image: ["x", "y", "w", "h", "title", "mime", "blobHash"],
  card: ["x", "y", "w", "h", "isAI", "widgetId", "updateMode", "data"],
  edge: ["from", "to", "label", "style", "color"],
};
const pick = (item: RecordValue, fields: readonly string[]) =>
  Object.fromEntries(fields.map(key => [key, item[key]]));

export function projectBoardCopy(saved: string): string {
  const board = JSON.parse(saved);
  if (board?.format !== "molis-link-whiteboard" || board.docVersion !== 3) throw new Error("Unsupported board");
  const images = new Map<string, RecordValue>();
  const pages = board.pages.map((page: RecordValue & { elements: RecordValue[] }) => ({
    ...pick(page, ["id", "kind", "name", "order", "generation", "inkGeneration"]),
    elements: page.elements.map(element => {
      if (element.deleted || typeof element.type !== "string" || !Object.hasOwn(drawFields, element.type)) throw new Error("Unsupported board element");
      if (element.type === "image") {
        const key = element.blobHash;
        if (typeof key !== "string" || !Object.hasOwn(board.blobs, key)) throw new Error("Missing board image");
        images.set(key, pick(board.blobs[key], ["mime", "data"]));
      }
      // The fields outside this list include author/voter IDs and AI cards' source excerpts and edit history.
      const drawing = pick(element, drawFields[element.type]!);
      if (element.type === "card" && element.widgetId === "core.todo_conclusion") {
        // These two lists also carry individual transcript pointers and source timestamps.
        const data = element.data as { todos?: RecordValue[]; conclusions?: RecordValue[] };
        drawing.data = {
          todos: (data.todos ?? []).map(item => pick(item, ["id", "text", "owner", "due", "done"])),
          conclusions: (data.conclusions ?? []).map(item => pick(item, ["id", "text"])),
        };
      }
      return { ...pick(element, ["id", "type", "clock"]), ...drawing };
    }),
  }));
  return JSON.stringify({
    ...pick(board, ["format", "docVersion", "activePageId", "generation", "lamportClock"]),
    ...(board.canvas ? { canvas: pick(board.canvas, ["width", "height"]) } : {}), pages,
    ...(images.size ? { blobs: Object.fromEntries(images) } : {}),
  });
}
