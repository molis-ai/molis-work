/** One of an owner's language files (`locales/<lang>.json`), from the files build-locales.mjs packed for it. */
export function readLocaleFile(files: Readonly<Record<string, string>>, path: string): string | null {
  return Object.hasOwn(files, path) ? files[path]! : null;
}
