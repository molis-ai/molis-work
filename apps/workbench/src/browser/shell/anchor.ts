/** Where an element stands in the workbench's own window, also when it is drawn in a frame of it. */
export function anchorRect(anchor: HTMLElement): { left: number; right: number; bottom: number } {
  let { left, right, bottom } = anchor.getBoundingClientRect(),
    owner = anchor.ownerDocument.defaultView;
  while (owner && owner !== window) {
    const frame = owner.frameElement;
    if (!frame) break;
    const box = frame.getBoundingClientRect();
    left += box.left;
    right += box.left;
    bottom += box.top;
    owner = frame.ownerDocument.defaultView;
  }
  return { left, right, bottom };
}
