/** Feedback scripts may run before the page installs its language reader. */
export function readLocaleText(key: string, fallback: string): string {
  const reader = (globalThis as { t?: { text?: (k: string) => string } }).t?.text;
  if (typeof reader !== "function") {
    return fallback;
  }
  try {
    const value = reader(key);
    if (value && value !== key) {
      return value;
    }
  } catch {
    return fallback;
  }
  return fallback;
}
