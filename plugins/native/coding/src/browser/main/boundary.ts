import type { createCodingTurnChanges } from "../../page/turn-changes-client.js";

type ChangesNode = Parameters<ReturnType<typeof createCodingTurnChanges>["place"]>[0];

export const changesBlock = (node: HTMLElement): ChangesNode => node as ChangesNode;

/** The row the turn-changes script made: a real element, as it makes it with `document.createElement`. */
export function changesRow(node: ChangesNode): HTMLElement {
  if (!(node instanceof HTMLElement)) throw new Error("The turn changes row is not an element");
  return node;
}
