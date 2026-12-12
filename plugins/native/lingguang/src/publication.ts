import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { LingguangSpark } from "./contract.js";

export const sparkPublication = definePublishedKind<Pick<LingguangSpark, "title" | "body">>({
  kind: "lingguang_spark", artifact_type_id: "lingguang.spark", title: "灵光", title_text: { key: "lingguang.spark.artifact" },
  read: ["lingguang:read"], write: ["lingguang:write"],
});
