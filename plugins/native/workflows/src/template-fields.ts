// R8: the persisted template fields (D4) and their display-label keys. Syntax is shared across UI languages.
export const TOKEN_LABELS = {
  title: "workflows.field.title",
  body: "workflows.field.body",
  source: "workflows.field.source",
  url: "workflows.field.link",
  date: "workflows.field.date",
} as const;

export type WorkflowPayloadField = keyof typeof TOKEN_LABELS;
export const tokenLabel = (field: WorkflowPayloadField, readText: (key: string) => string) => readText(TOKEN_LABELS[field]);
export const WORKFLOW_PAYLOAD_FIELDS = Object.keys(TOKEN_LABELS) as WorkflowPayloadField[];
export const DEFAULT_BODY_TOKEN = "{body}";
