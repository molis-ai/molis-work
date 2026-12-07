import assert from "node:assert/strict";

/** The exact inert markup the production frame will receive, without executing it in the owner document. */
export function pluginDocuments(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*\bdata-plugin-document(?:="[^"]*")?[^>]*>([\s\S]*?)<\/script>/g)].map(match => {
    const content: unknown = JSON.parse(match[1]!);
    assert.equal(typeof content, "string");
    return content as string;
  });
}

/** Decode the framed plugin document for a named work surface (`data-work-surface="<surface>"`), or empty string when absent. */
export function pluginDocument(html: string, surface: string): string {
  const marker = `data-work-surface="${surface}"`;
  return pluginDocuments(html).find(document => document.includes(marker)) ?? "";
}
