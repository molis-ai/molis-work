import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImportEntry, Material, Source } from "./types.js";

const uiText = globalThis.t;

/** What a material is, as its glyph and the glyph's name. */
export const ROLE: Record<Material["role"], readonly [icon: PluginIconName, key: string]> = {
  material: ["note", "cognia.role.material"], wiki: ["sparkles", "cognia.role.wiki"], index: ["list", "cognia.role.index"],
  log: ["history", "cognia.role.log"], attachment: ["paperclip", "cognia.role.attachment"],
};
/** What an import does with a file, in the order the list shows them. */
export const STATUS_KEY: Record<ImportEntry["status"], string> = {
  new: "cognia.status.new", update: "cognia.status.update", kept: "cognia.status.kept", skipped: "cognia.status.skipped", unchanged: "cognia.status.unchanged",
};
export const SKIP_REASON_KEY: Readonly<Record<string, string>> = {
  hidden: "cognia.skip.hidden",
  unsupported: "cognia.skip.unsupported",
  too_large: "cognia.skip.too-large",
  unreadable: "cognia.skip.unreadable",
  missing: "cognia.skip.missing",
  truncated: "cognia.skip.truncated",
};

/** The two sources every library has that are not an import: what a person wrote here and the drafts they saved. They cannot be renamed or deleted. */
export const OWN_SOURCES = { manual: "cognia.source.manual", knowledge: "cognia.source.knowledge" } as const;
export const ownSource = (id: string): id is keyof typeof OWN_SOURCES => Object.hasOwn(OWN_SOURCES, id);

/** Where a material came from: its source and the folder in it. What was written here has no folder, and its file name is not for reading. */
export function originOf(material: Pick<Material, "source_id" | "path">, sources: readonly Source[]): string {
  if (ownSource(material.source_id)) return uiText.text(OWN_SOURCES[material.source_id]);
  const source = sources.find(item => item.id === material.source_id)?.name;
  return [source, ...material.path.split("/").slice(0, -1)].filter(Boolean).join(" › ");
}
