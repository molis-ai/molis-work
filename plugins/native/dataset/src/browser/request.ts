import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DatasetHost, DatasetRequest, Scope } from "./types.js";

const uiText = globalThis.t;

/** Dataset's routes carry the current project in the query and each JSON write. */
export function datasetRequest(host: DatasetHost, scope: Scope): DatasetRequest {
  return pluginRequest(host, {
    scope,
    readRefusal: true,
    project: { id: () => host.projectId(), missing: () => uiText.text("dataset.error.no-project"), includeInRequest: true },
    fallback: () => uiText.text("dataset.error.request"),
    codes: {
      "dataset.conflict": () => uiText.text("dataset.error.conflict"),
      // A table over its route's bound: refused by the import before it is written, or by the Host when a save body is too large.
      "dataset.too_large": () => uiText.text("dataset.error.too-large"),
      "actions.input_too_large": () => uiText.text("dataset.error.too-large"),
    },
  });
}
