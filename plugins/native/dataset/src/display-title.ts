import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export function datasetDisplayTitle(record: { title: string }): string {
  return record.title || tryUiText("dataset.table.untitled") || "Dataset";
}
