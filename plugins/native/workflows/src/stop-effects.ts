import type { RunStep } from "./run.js";

/** Facts the page can still show when it only has the short rows for the things of a list. */
export interface StopEffects {
  readonly changed?: true;
  readonly changing?: true;
  readonly sending?: true;
}

export function stopEffects(steps: readonly RunStep[]): StopEffects {
  return {
    ...(steps.some(one => one.state === "done" && one.changed && !one.sent && !one.undone_at) ? { changed: true } : {}),
    ...(steps.some(one => one.attempted_at && !one.send) ? { changing: true } : {}),
    ...(steps.some(one => one.attempted_at && one.send) ? { sending: true } : {}),
  };
}
