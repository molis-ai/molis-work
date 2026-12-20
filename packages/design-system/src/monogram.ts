/** A project's own mark: its first letter on the unified accent tone (Decision 102 / 3C #12). */
export function projectMonogram(name: string, _id?: string): { initial: string } {
  const first = Array.from(name.trim())[0] ?? "·";
  return { initial: first.toLocaleUpperCase() };
}

/** Decorative: the accessible name stays on the control that carries it. */
export function renderProjectMonogram(name: string, id: string, escapeHtml: (value: string) => string, className = ""): string {
  const { initial } = projectMonogram(name, id);
  return `<span class="project-monogram${className ? ` ${className}` : ""}" aria-hidden="true">${escapeHtml(initial)}</span>`;
}
