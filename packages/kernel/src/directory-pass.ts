/**
 * One synchronous directory: every action's availability is asked within it, so what those checks read (a provider's own state,
 * the configured model) is read once and shared. Nothing is kept outside a pass, so a call, or the next directory, reads afresh; only a
 * fact whose writers all move a stamp may be kept for the next directory (`rememberAcrossDirectoryPasses`), and a call still reads it afresh.
 */
let current: WeakMap<object, Map<unknown, unknown>> | undefined;
/** Passes an `outsideDirectoryPass` set aside; they resume when it returns, so a write inside it must reach them too. */
const suspended: WeakMap<object, Map<unknown, unknown>>[] = [];

/** Runs `run` as one pass; a nested directory joins the pass it is in. */
export function inDirectoryPass<T>(run: () => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never)): T {
  if (current) return run();
  current = new WeakMap();
  try { return run(); } finally { current = undefined; }
}

/**
 * A check made right before a side effect (C-09) reads what is current, never an answer a directory pass kept: it runs outside any pass,
 * and its parts do not share reads either, since a caller's check between them may stop a provider or revoke a grant synchronously. A
 * directory pass only saves reads while listing.
 */
export function outsideDirectoryPass<T>(run: () => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never)): T {
  const outer = current;
  if (outer) suspended.push(outer);
  current = undefined;
  try { return run(); } finally {
    if (outer) suspended.pop();
    current = outer;
  }
}

/** `read()` once per pass for `scope` and `key`; outside a pass, every time. A read that throws is not kept. */
export function rememberInDirectoryPass<T>(scope: object, key: unknown, read: () => T): T {
  if (!current) return read();
  const answers = current.get(scope) ?? current.set(scope, new Map()).get(scope)!;
  if (answers.has(key)) return answers.get(key) as T;
  const value = read();
  answers.set(key, value);
  return value;
}

/** Answers `rememberAcrossDirectoryPasses` keeps, each scope's under the stamp they were read at. */
const kept = new WeakMap<object, { readonly stamp: unknown; readonly answers: Map<unknown, unknown> }>();

/**
 * `read()` within a pass, its answer kept for later passes while `stamp` is the same: only for facts whose every writer moves that stamp
 * synchronously (the caller names it). Outside a pass, every time, so a call and a check before an effect (C-09) never read a kept answer.
 * A read that throws is not kept.
 */
export function rememberAcrossDirectoryPasses<T>(scope: object, key: unknown, stamp: unknown, read: () => T): T {
  if (!current) return read();
  let entry = kept.get(scope);
  if (!entry || entry.stamp !== stamp) kept.set(scope, entry = { stamp, answers: new Map() });
  if (entry.answers.has(key)) return entry.answers.get(key) as T;
  const value = read();
  entry.answers.set(key, value);
  return value;
}

/** A write within a pass: the next read of `scope` and `key` in it reads afresh, in a pass set aside by `outsideDirectoryPass` too. */
export function forgetInDirectoryPass(scope: object, key: unknown): void {
  kept.get(scope)?.answers.delete(key);
  current?.get(scope)?.delete(key);
  for (const pass of suspended) pass.get(scope)?.delete(key);
}
