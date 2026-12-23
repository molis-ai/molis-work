/**
 * A box that takes no files. One dropped or pasted on it is said to be left out, and never opened over the page.
 * `on` says whether that holds right now: the bottom's box is shared with the assistant, which does take them.
 */
export function refuseFiles(box: HTMLElement, on: () => boolean, say: () => void, signal?: AbortSignal): void {
  const refuse = (event: Event) => {
    const data = event instanceof DragEvent ? event.dataTransfer : event instanceof ClipboardEvent ? event.clipboardData : null;
    // Words copied from a document come with a picture of themselves and are taken as words. A copied file comes with its bare name.
    const words = event.type === "paste" && data?.types.includes("text/plain") && data.types.includes("text/html");
    if (!on() || !data?.types.includes("Files") || words) return;
    event.preventDefault();
    if (event.type !== "dragover") say();
  };
  for (const type of ["dragover", "drop", "paste"]) box.addEventListener(type, refuse, { signal });
}
/** While a file is dragged over it, the box says so before it is dropped. */
export const markNoFiles = (box: Element, reason?: string): void => window.molisDropZone?.(box, () => {}, () => false, reason);
