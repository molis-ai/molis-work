import { localeFiles } from "./locale-files.js";

export function providerLocale(service: string, path: string): string | null {
  return readCatalogLocale(`providers/${service}/${path}`);
}

export function readCatalogLocale(path: string): string | null {
  return Object.hasOwn(localeFiles, path) ? localeFiles[path]! : null;
}
