/** D0056/D0294: a failed rollback is diagnostic; it must never replace the failure that caused it. */
export function rollbackPreservingError(original: unknown, rollback: () => unknown): void {
  try { rollback(); }
  catch (rollbackError) {
    // Preserve the original identity and any existing cause. Frozen errors and primitive throws remain unchanged.
    const isErrorLike = original !== null && typeof original === "object"
      && typeof (original as { message?: unknown }).message === "string"
      && typeof (original as { name?: unknown }).name === "string";
    if (isErrorLike && Object.isExtensible(original)) {
      try { Object.defineProperty(original, "rollbackError", { value: rollbackError, configurable: true }); }
      catch { /* Diagnostic attachment must not replace the original error either. */ }
    }
  }
}
