import type { BlueprintOpening } from "@molis-ai/molis-work-contracts/platform/blueprints";

export const FIRST_TASK_KEY = "molis-work:first-task";
/** What an onboarding round is adopting, until it is done (`onboarding/flow.ts`). */
export const ONBOARDING_ADOPTING_PREFIX = "molis-work:onboarding-adopting:";

export const OPENING_KEY = "molis-work:opening";
/** How a project just made from a saved setup stands (118-4), handed to its own page in this window: only there, only once. */
export function keepOpening(project_id: string, opening: BlueprintOpening): void {
  try { sessionStorage.setItem(OPENING_KEY, JSON.stringify({ project_id, opening })); } catch { /* Without it the project opens at its home. */ }
}
export function takeOpening(projectId: string | undefined): BlueprintOpening | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(OPENING_KEY) ?? "null") as { project_id: string; opening: BlueprintOpening } | null;
    if (kept?.project_id !== projectId) return null;
    sessionStorage.removeItem(OPENING_KEY);
    return kept!.opening;
  } catch { return null; }
}

/** The first task of a space that was just set up, handed from the onboarding to the space's own page in this window: only there, only once. */
export function keepFirstTask(project_id: string, text: string): void {
  try { sessionStorage.setItem(FIRST_TASK_KEY, JSON.stringify({ project_id, text })); } catch { /* Without it the project opens with an empty input. */ }
}

export function readFirstTask(projectId: string | undefined): string | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(FIRST_TASK_KEY) ?? "null") as { project_id: string; text: string } | null;
    return kept?.project_id === projectId ? kept!.text : null;
  } catch { return null; }
}

/** It is in the input, or the person had words of their own there. Until then it waits for the next time the page opens. */
export function forgetFirstTask(): void {
  try { sessionStorage.removeItem(FIRST_TASK_KEY); } catch { /* Nothing was kept. */ }
}
