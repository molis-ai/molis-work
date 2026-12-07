import { existsSync, readFileSync } from "node:fs";

/** Reads one locale JSON file under the package's `locales/` directory when running directly from source/dist. */
export function readCatalogLocale(path: string): string | null {
  const url = new URL(`../${path}`, import.meta.url);
  return existsSync(url) ? readFileSync(url, "utf8") : null;
}
