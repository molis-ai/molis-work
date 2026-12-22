const answered = new WeakSet<object>();

/** Why a round's signal ends. `answered`: it had run its course, still authorized. An ordinary `AbortError` for whoever only asks whether it ended. */
export function roundOver(ranItsCourse: boolean): DOMException {
  const over = new DOMException("The round has ended", "AbortError");
  if (ranItsCourse) answered.add(over);
  return over;
}

/**
 * Whether a round's signal ended because the round had run its course: what its calls accepted to do in the background may go on. A round the person
 * stopped, or whose caller lost its authority, takes that work with it.
 */
export const roundAnswered = (signal: AbortSignal): boolean => signal.aborted && typeof signal.reason === "object" && signal.reason !== null && answered.has(signal.reason);
