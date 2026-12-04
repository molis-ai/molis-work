/**
 * One synchronous directory: every action's availability is asked within it, so what those checks read (a provider's own state,
 * the configured model) is read once and shared. Nothing is kept outside a pass, so a call, or the next directory, reads afresh.
 *
 * Only a listing (`inListingPass`: the action directory a person or an Agent is shown) may reuse an answer an earlier listing kept
 * (`rememberAcrossDirectoryPasses`), and only for a fact whose writers all move a stamp. Any other pass, the gate of a call
 * (`requireCapability`), one check of one action, a caller's authority built for a page, a scene's own reads, reads it afresh, even when
 * the stamp has not moved: whether a call goes through never rests on every writer having moved it.
 */
type Sync<T> = () => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never);
interface Pass { readonly answers: WeakMap<object, Map<unknown, unknown>>; readonly listing: boolean }
let current: Pass | undefined;
/** Passes an `outsideDirectoryPass` set aside; they resume when it returns, so a write inside it must reach them too. */
const suspended: Pass[] = [];

function runPass<T>(listing: boolean, run: Sync<T>): T {
  if (current) return run();
  current = { answers: new WeakMap(), listing };
  try { return run(); } finally { current = undefined; }
}

/** Runs `run` as one pass; a nested directory joins the pass it is in, a listing too. */
export function inDirectoryPass<T>(run: Sync<T>): T { return runPass(false, run); }

/** Runs `run` as one listing pass, the only kind that may reuse what an earlier listing kept; nested, it joins the pass it is in. */
export function inListingPass<T>(run: Sync<T>): T { return runPass(true, run); }

/** A pass of its own, whatever pass it is called in: a gate's reads are never another pass's answers, a listing's least of all. */
export function inCheckPass<T>(run: Sync<T>): T {
  const outer = current;
  if (outer) suspended.push(outer);
  current = { answers: new WeakMap(), listing: false };
  try { return run(); } finally {
    if (outer) suspended.pop();
    current = outer;
  }
}

/**
 * A check made right before a side effect (C-09) reads what is current, never an answer a directory pass kept: it runs outside any pass,
 * and its parts do not share reads either, since a caller's check between them may stop a provider or revoke a grant synchronously. A
 * directory pass only saves reads while listing.
 */
export function outsideDirectoryPass<T>(run: Sync<T>): T {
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
  const answers = current.answers.get(scope) ?? current.answers.set(scope, new Map()).get(scope)!;
  if (answers.has(key)) return answers.get(key) as T;
  const value = read();
  answers.set(key, value);
  return value;
}

/** Answers `rememberAcrossDirectoryPasses` keeps, each scope's under the stamp they were read at. */
const kept = new WeakMap<object, { readonly stamp: unknown; readonly answers: Map<unknown, unknown> }>();

/**
 * Within a listing pass, `read()`'s answer is kept for later listings while `stamp` is the same: only for facts whose every writer moves that
 * stamp synchronously (the caller names it). Within any other pass, once per pass (`rememberInDirectoryPass`); outside one, every time. So
 * a call's gate and a check before an effect (C-09) never read a kept answer. A read that throws is not kept. The answer is shared by every
 * later listing of `scope`, so the caller hands out what nobody can change (frozen, or copied on the way out).
 */
export function rememberAcrossDirectoryPasses<T>(scope: object, key: unknown, stamp: unknown, read: () => T): T {
  if (!current?.listing) return rememberInDirectoryPass(scope, key, read);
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
  current?.answers.get(scope)?.delete(key);
  for (const pass of suspended) pass.answers.get(scope)?.delete(key);
}

/** `scope` is gone (its connection closed): no later listing gets what was kept for it. */
export function forgetAcrossDirectoryPasses(scope: object): void { kept.delete(scope); }
