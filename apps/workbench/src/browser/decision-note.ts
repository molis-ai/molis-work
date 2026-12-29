/** Words written into an answer, by the question they are for, while no field holds them: its card is folded, or the list around it is closed. */
const drafts = new Map<string, string>();
/** What a field was given when it was drawn: only one that reads otherwise was written in, or emptied, by the person. */
const given = new WeakMap<HTMLTextAreaElement, string>();
const fieldOf = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>("[data-decision-note]");

/** Opening the revision field or trying to send it empty does not answer the question. */
export function answersDecision(target: Element, question: Element | null): boolean {
  const role = target.closest<HTMLElement>("[data-decision-answer]")?.dataset.decisionAnswer;
  return role ? role !== "revise" : Boolean(target.closest("[data-decision-send]") && question && fieldOf(question)?.value.trim());
}

/** The question an answer is written to, at the version the person sees. */
export function noteKey(inside: Element): string | null {
  const part = inside.closest<HTMLElement>("[data-task-decision]");
  return part && JSON.stringify([part.dataset.task, part.dataset.taskDecision, part.dataset.reviewReference, part.dataset.reviewVersion]);
}

/** The project menu and the page can both show the same question. Keep one draft, including when one of them opens later. */
export function shareNote(field: HTMLTextAreaElement, other: ParentNode | null): void {
  const key = noteKey(field);
  if (!key) return;
  if (field.value) drafts.set(key, field.value); else drafts.delete(key);
  given.set(field, field.value);
  const copy = other && fieldOf(other);
  if (copy && noteKey(copy) === key) { copy.value = field.value; given.set(copy, field.value); }
}

/** Draw `root` again and keep the words being written into a decision's field, with the caret. A field that comes back later has them again. */
export function keepNote(root: ParentNode, paint: () => void): void {
  const field = fieldOf(root), had = field ? { key: noteKey(field), value: field.value, written: field.value !== (given.get(field) ?? ""), focus: document.activeElement === field, at: field.selectionStart } : null;
  if (had?.key && had.written) { if (had.value) drafts.set(had.key, had.value); else drafts.delete(had.key); }
  paint();
  const now = fieldOf(root), key = now && noteKey(now);
  if (!now || !key) return;
  const words = drafts.get(key);
  if (words) { now.value = words; given.set(now, words); }
  if (had?.focus && had.key === key) { now.focus(); now.setSelectionRange(had.at, had.at); }
}

/** The words were sent, or the person gave them up: no field brings them back. */
export function dropNote(key: string | null): void {
  if (!key) return;
  drafts.delete(key);
  for (const field of document.querySelectorAll<HTMLTextAreaElement>("[data-decision-note]")) if (noteKey(field) === key) { field.value = ""; given.delete(field); }
}

/** The question is settled: asked again under the same id it is a new one, and starts without the old words. */
export function dropNotesOf(task: string, decision: string): void {
  const about = (key: string | null): key is string => { const [of, asked] = key ? JSON.parse(key) as unknown[] : []; return of === task && asked === decision; };
  const keys = [...drafts.keys(), ...[...document.querySelectorAll("[data-decision-note]")].map(noteKey)].filter(about);
  for (const key of keys) dropNote(key);
}
