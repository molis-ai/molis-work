import { existsSync, readFileSync } from "node:fs";

/** One file of a service's own words, kept under `providers/<service>/` beside the package's `dist/`: its text, or null when there is none. */
export function providerLocale(service: string, path: string): string | null {
  const url = new URL(`../providers/${service}/${path}`, import.meta.url);
  return existsSync(url) ? readFileSync(url, "utf8") : null;
}
