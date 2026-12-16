import { renderArtifactReference } from "@molis-ai/molis-work-plugin-sdk/ui";
export { isProjectReference } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const ARTIFACT_REFERENCE_UI_CONTRIBUTION_ID = "io.molis.work.native.artifacts.reference.v1";

export interface ArtifactReferenceUiPrimitives {
  escape(value: string): string;
  icon(name: "external" | "copy" | "file"): string;
  text(value: string): string;
}

export interface ArtifactReferenceUiModel {
  readonly value: string;
  readonly label: string;
  readonly primitives: ArtifactReferenceUiPrimitives;
}

export const artifactReferenceUiContribution: UiContribution<ArtifactReferenceUiModel> = {
  descriptor: {
    contribution_id: ARTIFACT_REFERENCE_UI_CONTRIBUTION_ID,
    kind: "embedded",
    label: "Artifact reference",
    surfaces: [{ surface_id: "reference", target_slot_id: "workbench.main", format: "declarative-html" }],
    slots: [],
  },
  render({ model: { value, label } }): string {
    return renderArtifactReference(value, label);
  },
};
