/**
 * What precedes the split a person confirmed for a parallel-writers round, in the task the model is given (start-round.ts writes it).
 * It is for the model only: the page reads the split from Coding's round record (rounds.ts), never back out of this text.
 */
export const WRITER_SPLIT_HEAD = "\n\nDirectory split the person confirmed for this round (each directory is only for its own sub-task; these tasks do not widen any tool permission):\n";
