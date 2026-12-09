/**
 * One kind of ledger edge from a Plugin's object to an exact 成果 version, as the Plugin's Manifest declares it (`artifacts.links`).
 * Link kinds are scoped by `(plugin_uuid, kind)` (User 2026-12-08 S-82 ruling, Decision 70): multiple plugins may declare the same
 * kind name, and only edges from a declaring Plugin's own objects (`source.module === "plugins"` and `source.plugin_id === kind.plugin_id`)
 * match that plugin's declaration (`RAC-421`). The 成果库 reads links by these scoped kinds and names none of its own (ac-artifacts A3, PG-077);
 * 「被谁引用」 lists them under each declaring Plugin (BL-646).
 */
export interface ArtifactLinkKind {
  /** The declaring Plugin's surface, where its object opens. */
  readonly surface: string;
  readonly plugin_id: string;
  readonly plugin_title: string;
  /** The declared link kind name (`artifacts.links[].kind`). */
  readonly kind: string;
  readonly role: "input" | "output";
  readonly proposal: boolean;
}

/** Composite map key scoping a declared link kind to its declaring plugin (`(plugin_uuid, kind)`). */
export function artifactLinkKindKey(pluginId: string, kind: string): string {
  return `${pluginId}\u0000${kind}`;
}

/** The kinds the Host knows, keyed by `artifactLinkKindKey(plugin_uuid, kind)`; empty where no Plugin declares any, which reads as no links. */
export type ArtifactLinkKinds = ReadonlyMap<string, ArtifactLinkKind>;

/** The declared kind of an edge, when it comes from an object of the Plugin that declared `(plugin_uuid, kind)`. */
export function linkKindOf(kinds: ArtifactLinkKinds | undefined, edge: { type: string; source: { module: string; plugin_id?: string } }): ArtifactLinkKind | null {
  if (!kinds || edge.source.module !== "plugins" || !edge.source.plugin_id) return null;
  const kind = kinds.get(artifactLinkKindKey(edge.source.plugin_id, edge.type));
  return kind && kind.plugin_id === edge.source.plugin_id && kind.kind === edge.type ? kind : null;
}
