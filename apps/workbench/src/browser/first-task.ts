const KEY = "molis-work:first-task";

/** The first task of a space that was just set up, handed from the onboarding to the space's own page in this window: only there, only once. */
export function keepFirstTask(project_id: string, text: string): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ project_id, text })); } catch { /* Without it the project opens with an empty input. */ }
}

export function takeFirstTask(projectId: string | undefined): string | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { project_id: string; text: string } | null;
    if (!kept || kept.project_id !== projectId) return null;
    sessionStorage.removeItem(KEY);
    return kept.text;
  } catch { return null; }
}
