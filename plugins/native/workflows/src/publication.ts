import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { WorkflowLink, WorkflowStation } from "./model.js";

type Definition = { title: string; stations: Omit<WorkflowStation, "station_id">[]; links: readonly WorkflowLink[] };

export const workflowPublication = definePublishedKind<Definition>({
  kind: "workflow", artifact_type_id: "workflows.definition", title: "工作流", title_text: { key: "workflows.definition.artifact" },
  read: ["workflows:read"], write: ["workflows:write"],
});
