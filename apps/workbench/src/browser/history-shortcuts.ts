/** The project tabs and the maximized assistant on the chooser use the same navigation keys. */
export const editable = (node: HTMLElement) =>
  node?.nodeType === 1 &&
  Boolean(node.closest<HTMLTextAreaElement>('input, textarea, select, [contenteditable=""], [contenteditable="true"], .xterm'));
export const historyShortcut = (event: KeyboardEvent, mac: boolean) => {
  if (event.defaultPrevented || event.repeat) return 0;
  if (mac && event.metaKey && !event.altKey && !event.ctrlKey && (event.key === "[" || event.key === "]"))
    return event.key === "[" ? -1 : 1;
  if (
    event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
    !editable(event.target as HTMLElement)
  )
    return event.key === "ArrowLeft" ? -1 : 1;
  return 0;
};
