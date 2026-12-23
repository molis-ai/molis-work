import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
/**
 * Coding's output types and its immutable Goal input snapshot.
 *
 * Each result carries the run it came from, so a reader can always get
 * back to how it was made. They are typed payloads rather than opaque blobs:
 * a consumer reads fields, never parses a document. The Goal input snapshot
 * precedes a Run and preserves the source Goal's contract and event facts.
 */

/**
 * The change set is defined in Contracts, not here.
 *
 * Diff renders it and Git decides whether to take it, and a Plugin may not
 * import another Plugin — so the shape has to be an agreement all three can
 * read. Report and diagram stay local: nothing outside Coding consumes them.
 */
export {
  CODING_CHANGESET_TYPE,
  type CodingChangeScope,
  type CodingChangeSet,
  type CodingFileChange,
  type CodingFileChangeKind,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

import { CODING_CHANGESET_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

export const CODING_REPORT_TYPE = "coding.report.v1";
export const CODING_DIAGRAM_TYPE = "coding.diagram.v1";
export const CODING_GOAL_CONTEXT_TYPE = "coding.goal-context.v1";
export const CODING_PLAN_TYPE = "coding.plan.v1";
/** The one number a plan is written and read at, and the Manifest declares. */
export const CODING_PLAN_SCHEMA_VERSION = 1;

/** A passage from elsewhere, kept for one session's next send (excerpts.ts): the words as they were chosen, and what they were chosen in. */
export const CODING_TEXT_EXCERPT_TYPE = "coding.text-excerpt.v1";
export const CODING_TEXT_EXCERPT_SCHEMA_VERSION = 1;
export interface CodingTextExcerpt {
  session_id: string;
  text: string;
  /** As the page the passage came from named it; it proves nothing about what may be read. */
  source: { kind: string; id: string; title?: string; plugin_id?: string };
}

export const CODING_ARTIFACT_TYPES = [
  CODING_CHANGESET_TYPE,
  CODING_REPORT_TYPE,
  CODING_DIAGRAM_TYPE,
  CODING_GOAL_CONTEXT_TYPE,
  CODING_PLAN_TYPE,
  CODING_TEXT_EXCERPT_TYPE,
] as const;

export type CodingArtifactType = (typeof CODING_ARTIFACT_TYPES)[number];

export interface CodingReport {
  title: string;
  /** Markdown body. Rendered with the shared reading rules, not raw HTML. */
  body_markdown: string;
  run_id: string;
}

/**
 * A diagram the run drew, as structure rather than as markup.
 *
 * The run does **not** emit SVG. If it did, model output would become markup in
 * the app's own DOM, and the only thing standing between that and script
 * execution would be a sanitiser — which is exactly the kind of allowlist that
 * gets bypassed. Instead the run describes nodes and edges, the Host draws
 * them, and every label goes in as a text node.
 */
export interface CodingDiagramNode {
  node_id: string;
  label: string;
  /** Optional second line, e.g. the next step this node implies. */
  detail?: string;
  /** Layout intent, not pixels. The Host decides the geometry. */
  column: number;
  row: number;
  tone?: "default" | "accent" | "warning";
}

export interface CodingDiagramEdge {
  from: string;
  to: string;
  kind: "solid" | "dashed";
  label?: string;
}

export interface CodingDiagram {
  title: string;
  nodes: CodingDiagramNode[];
  edges: CodingDiagramEdge[];
  run_id: string;
}

const diagramErrors = defineErrorCodes("coding.diagram", { duplicate_node: "invalid", unknown_node: "invalid" });

/**
 * Check a diagram refers only to nodes it declares.
 *
 * A run can name an edge endpoint that does not exist; drawing that silently
 * would show a graph that is not the one the run meant.
 */
export function inspectDiagram(diagram: CodingDiagram): ActionError[] {
  const violations: ActionError[] = [];
  const seen = new Set<string>();
  for (const node of diagram.nodes) {
    if (seen.has(node.node_id)) {
      violations.push(diagramErrors.duplicate_node(`Duplicate diagram node: ${node.node_id}`, { key: "common.error.invalid" }));
    }
    seen.add(node.node_id);
  }
  for (const edge of diagram.edges) {
    for (const endpoint of [edge.from, edge.to]) {
      if (!seen.has(endpoint)) {
        violations.push(diagramErrors.unknown_node(`Unknown diagram endpoint: ${endpoint}`, { key: "common.error.invalid" }));
      }
    }
  }
  return violations;
}

/** Coding consumes project artifacts; a Home activation must fail explicitly instead of borrowing a project. */
export function codingArtifacts(context: import("@molis-ai/molis-work-contracts/platform/plugin").PluginStartContext) {
  if (!context.services?.artifacts) throw new ActionError("actions.unredeemed", "Artifact service is missing", { text_key: "common.error.unavailable" });
  return context.services.artifacts;
}

/** Payload versions follow the same owned identities in the Manifest and fixed-result readers. */
export const CODING_ARTIFACT_SCHEMA_VERSIONS: Readonly<Record<string, number>> = {
  [CODING_CHANGESET_TYPE]: 1,
  [CODING_REPORT_TYPE]: 1,
  [CODING_DIAGRAM_TYPE]: 1,
  [CODING_GOAL_CONTEXT_TYPE]: 1,
  [CODING_PLAN_TYPE]: CODING_PLAN_SCHEMA_VERSION,
  [CODING_TEXT_EXCERPT_TYPE]: CODING_TEXT_EXCERPT_SCHEMA_VERSION,
};
