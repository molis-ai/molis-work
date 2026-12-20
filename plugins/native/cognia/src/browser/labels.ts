import type { Material } from "../types.js";

/** The words for a material's role and an import entry's status, as stable keys. */
export const ROLE_KEY: Record<Material["role"], string> = {
  material: "cognia.role.material", wiki: "cognia.role.wiki", index: "cognia.role.index", log: "cognia.role.log", attachment: "cognia.role.attachment",
};
export const STATUS_KEY = {
  new: "cognia.status.new", update: "cognia.status.update", unchanged: "cognia.status.unchanged", kept: "cognia.status.kept", skipped: "cognia.status.skipped",
} as const;

export const SKIP_REASON_KEY: Readonly<Record<string, string>> = {
  hidden: "cognia.skip.hidden",
  unsupported: "cognia.skip.unsupported",
  too_large: "cognia.skip.too-large",
  unreadable: "cognia.skip.unreadable",
  missing: "cognia.skip.missing",
  truncated: "cognia.skip.truncated",
};

/** The two sources every library has that are not an import: a person's own material and the saved drafts. They cannot be renamed or deleted. */
export const OWN_SOURCES: readonly string[] = ["manual", "knowledge"];

export function sourceDisplayName(source: { readonly id: string; readonly name: string }): string {
  if (source.id === "manual") return globalThis.t.text("cognia.source.manual");
  if (source.id === "knowledge") return globalThis.t.text("cognia.source.knowledge");
  return source.name;
}
