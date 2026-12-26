/** Words written into an answer, by the question they are for, while no field holds them: its card is folded, or the list around it is closed. */
const drafts = new Map<string, string>();
const fieldOf = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>("[data-decision-note]");

/** The question an answer is written to, at the version the person sees. */
export function noteKey(inside: Element): string | null {
  const part = inside.closest<HTMLElement>("[data-task-decision]");
  return part && JSON.stringify([part.dataset.task, part.dataset.taskDecision, part.dataset.reviewReference, part.dataset.reviewVersion]);
}

/** Draw `root` again and keep the words being written into a decision's field, with the caret. A field that comes back later has them again. */
export function keepNote(root: ParentNode, paint: () => void): void {
  const field = fieldOf(root), had = field ? { key: noteKey(field), value: field.value, focus: document.activeElement === field, at: field.selectionStart } : null;
  if (had?.key) { if (had.value) drafts.set(had.key, had.value); else drafts.delete(had.key); }
  paint();
  const now = fieldOf(root), key = now && noteKey(now);
  if (!now || !key) return;
  const words = had?.key === key ? had.value : drafts.get(key);
  if (words) now.value = words;
  if (had?.focus && had.key === key) { now.focus(); now.setSelectionRange(had.at, had.at); }
}

/** The words were sent, or the person gave them up. */
export function dropNote(key: string | null): void {
  if (!key) return;
  drafts.delete(key);
  for (const field of document.querySelectorAll<HTMLTextAreaElement>("[data-decision-note]")) if (noteKey(field) === key) field.value = "";
}
