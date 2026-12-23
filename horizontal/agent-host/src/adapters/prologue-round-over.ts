/** The ends of rounds that had run their course, still authorized; for a subtask's, the round it worked for while that one goes on. */
const answered = new WeakMap<object, { readonly within?: AbortSignal }>();

/** Why a round's signal ends: an ordinary `AbortError` for whoever only asks whether it ended. */
export function roundOver(ranItsCourse: boolean, within?: AbortSignal): DOMException {
  const over = new DOMException("The round has ended", "AbortError");
  if (ranItsCourse) answered.set(over, within ? { within } : {});
  return over;
}

/** The end of a subtask: `parent` is the signal of the round it works for, while that one goes on. Its caller is asked once more, as a round's is (C-09). */
export function subtaskOver(ranItsCourse: boolean, assertAuthority: () => void, parent: AbortSignal | undefined): DOMException {
  const authorized = () => { try { assertAuthority(); return true; } catch { return false; } };
  return roundOver(ranItsCourse && authorized(), parent);
}

/**
 * Tells `stopped` when what a round's calls accepted to do in the background has to end: the person stopped the round, or its caller lost its
 * authority. A round that ran its course lets that work go on; a subtask's then belongs to the round the subtask worked for, and stops with it.
 * Returns how to stop listening.
 */
export function onRoundStopped(signal: AbortSignal, stopped: (reason: unknown) => void): () => void {
  let at = signal;
  const over = () => {
    const end = typeof at.reason === "object" && at.reason !== null ? answered.get(at.reason) : undefined;
    if (!end) { stopped(at.reason); return; }
    if (end.within) follow(end.within);
  };
  const follow = (next: AbortSignal) => { at = next; if (at.aborted) over(); else at.addEventListener("abort", over, { once: true }); };
  follow(signal);
  return () => at.removeEventListener("abort", over);
}
