/** Draw `root` again and keep the words being written into a decision's field, with the caret, when the field is still there. */
export function keepNote(root: ParentNode, paint: () => void): void {
  const field = root.querySelector<HTMLTextAreaElement>("[data-decision-note]");
  const identity = (node: HTMLTextAreaElement) => {
    const part = node.closest<HTMLElement>("[data-task-decision]");
    return part && JSON.stringify([part.dataset.task, part.dataset.taskDecision, part.dataset.reviewReference, part.dataset.reviewVersion]);
  };
  const had = field ? { key: identity(field), value: field.value, focus: document.activeElement === field, at: field.selectionStart } : null;
  paint();
  const now = root.querySelector<HTMLTextAreaElement>("[data-decision-note]");
  if (!had?.key || !now || identity(now) !== had.key) return;
  now.value = had.value;
  if (had.focus) { now.focus(); now.setSelectionRange(had.at, had.at); }
}
