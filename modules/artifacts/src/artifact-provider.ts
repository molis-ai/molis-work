import type { ContextEdge } from "@molis-ai/molis-work-contracts/modules/context-ledger";
/** The type of an imported file or document in the 成果库; the contract owns it. */
export { IMPORTED_DOCUMENT_TYPE as DOCUMENT_ARTIFACT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";

/** The 成果 plugin's id: the owner of the 成果库's page and the project key's shell, until that shell goes (PG-077 step 2). */
export const ARTIFACTS_PLUGIN_ID = "system.artifacts";
/**
 * The id the 成果库's actions are called by. The 成果库 is the platform's own provider (`kind: "system"`); the id is the one it
 * had as a plugin, so MCP grants, workflow references and the search index, which all name the provider by id, stay as they are.
 */
export const ARTIFACTS_PROVIDER_ID = "system.artifacts";
export const ARTIFACTS_PROVIDER_TITLE = "Artifacts";
/** The identity a version imported through the 成果库 carries: what is stored on the version, whatever registers the actions. */
export const ARTIFACT_PRODUCER = { plugin_id: ARTIFACTS_PLUGIN_ID } as const;

/**
 * One kind of ledger edge from a Plugin's object to an exact 成果 version, as the Plugin's Manifest declares it (`artifacts.links`).
 * Link kinds are scoped by `(plugin_uuid, kind)` (User 2026-12-08 S-82 ruling, Decision 70): only edges from a declaring Plugin's own
 * objects (`source.module === "plugins"` and `source.plugin_id === kind.plugin_id`) match that declaration (`RAC-421`).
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

/** An edge's storage scope and its two project namespaces are distinct. Missing namespaces have no project restriction. */
export function projectArtifactLink(edge: ContextEdge, projectId: string): boolean {
  return edge.state === "active" && edge.target.module === "artifacts"
    && (edge.source.project_id == null || edge.source.project_id === projectId)
    && (edge.target.project_id == null || edge.target.project_id === projectId);
}
