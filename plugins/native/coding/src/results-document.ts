import { ActionError, bindActionHandler, defineErrorCodes, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { codingResultDocument, type CodingResultDocument } from "./contract.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingArtifacts, type CodingChangeSet } from "./artifacts.js";
import { codingChangeSetPreview } from "./changeset.js";
import { codingReportPreview } from "./report.js";

/** The refusal of a result that is not a fixed Coding report or change set of this project, or is no longer current. */
const codingResultErrors = defineErrorCodes("coding", { shelf_material_invalid: "invalid" });

/** A Markdown fence long enough that the text inside cannot close it. */
const literal = (value: string) => {
  const fence = "`".repeat(Math.max(3, ...(value.match(/`+/g) ?? []).map(item => item.length + 1)));
  return `${fence}\n${value}\n${fence}`;
};
const DECISIONS = { pending: "待审", approved: "已批准", rejected: "已拒绝", cancelled: "已取消" };
const EXECUTIONS = { applied: "已执行", failed: "执行失败", unknown: "执行结果未知", "not-applied": "未执行" };

/** The change set's files, each with the reviewed text before and after it and what became of the write. */
function codingChangeSetMarkdown(change: CodingChangeSet): string {
  return change.files.map((file, index) => {
    const review = file.review;
    return `## 修改 ${index + 1} · ${file.path}\n\n批准决定：${DECISIONS[review.decision]}；保存时执行状态：${EXECUTIONS[review.execution]}\n原审查：${review.review_id}\n\n修改前${review.before_text === null ? "（文件不存在）" : ""}：\n${literal(review.before_text ?? "")}\n\n${file.kind === "deleted" ? "修改后：文件已删除" : `修改后：\n${literal(review.after_text)}`}`;
  }).join("\n\n") + (change.files.length ? "" : "这一轮没有可读取的文本改动审查；命令及外部操作请查看下方执行记录。");
}

/**
 * The version is read as this plugin's own (the platform refuses another producer's), so an archived one is still found and refused
 * here in Coding's words, as is one of another project or another kind.
 */
function readCodingResultDocument(context: PluginStartContext, ref: ArtifactReference): CodingResultDocument {
  const artifacts = codingArtifacts(context);
  if (!context.services?.processItems) throw new ActionError("actions.unredeemed", "Process item service is missing", { text_key: "common.error.unavailable" });
  const record = artifacts.readOwn(ref) ?? context.services.processItems.readOwn(ref);
  if (!record || record.project_id !== context.project_id || record.lifecycle_state !== "active") throw codingResultErrors.shelf_material_invalid("Result is inactive or outside the project", { key: "coding.error.result-inactive" });
  const report = codingReportPreview(record), changes = codingChangeSetPreview(record);
  if (!report && !changes) throw codingResultErrors.shelf_material_invalid("Result is not a fixed report or change set", { key: "coding.error.result-unsupported" });
  const value = report ?? changes!;
  return { reference: value.reference, title: value.title, saved_at: value.saved_at, markdown: report ? report.body_markdown : codingChangeSetMarkdown(changes!.change) };
}

export const codingResultDocumentHandler = (context: PluginStartContext): ActionHandlerBinding =>
  bindActionHandler(codingResultDocument, ({ reference }) => readCodingResultDocument(context, reference), { execution: "sync" });
