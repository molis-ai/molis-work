import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Read a Pages or shared `common.*` UI word when a UI text context is mounted for that key's prefix,
 * falling back cleanly during offline / headless exports where no Host text context is installed.
 */
export function readPagesText(key: string | undefined, fallback: string, args?: Record<string, string | number>): string {
  const resolved = key ? tryUiText(key, args) : undefined;
  if (resolved !== undefined) return resolved;
  return args ? fallback.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => (name in args ? String(args[name]) : match)) : fallback;
}
