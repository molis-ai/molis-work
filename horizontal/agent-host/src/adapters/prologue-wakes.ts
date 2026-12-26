/** Told of a write that should have let someone waiting go on and did not go through: which one, whose, and why. */
export type UnwokenReport = (what: "project-cell" | "letters-settled" | "letters-ended" | "letter" | "part-ended" | "step-wait" | "subtask-back", id: string, error: unknown) => void;

/** How long to leave a failed write before it is tried again. */
const AGAIN_MS = [1_000, 5_000];

/**
 * A write another conversation waits for, made as a round ends. Nobody would look for it again, so it is tried twice more, only while
 * `still` holds (the caller may write, and no newer round has taken over), and reported when it did not go through.
 */
export async function writeForWaiting(report: UnwokenReport | undefined, what: Parameters<UnwokenReport>[0], id: string, write: () => Promise<unknown>, still: () => boolean): Promise<void> {
  for (let tries = 0; ; tries++) {
    try { await write(); return; }
    catch (error) {
      if (tries === AGAIN_MS.length) { report?.(what, id, error); return; }
      await new Promise<void>(resolve => { setTimeout(resolve, AGAIN_MS[tries]).unref(); });
      if (!still()) { report?.(what, id, error); return; }
    }
  }
}
