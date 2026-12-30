/** Storage may be unavailable in this window. A missing entry and a refused read both return null. */
export function readLocalItem(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
