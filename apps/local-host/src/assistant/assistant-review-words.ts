import { listArg, say, t as uiText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { readReviewWords, type AgentReviewRequest, type AgentReviewDecisions, type AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantPendingReview } from "@molis-ai/molis-work-contracts/services/assistant";
import { reviewText } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantReviewDisplay, AssistantReviewField } from "@molis-ai/molis-work-ui-host";
import { isReviewDocumentReadable, reviewDiffFields } from "@molis-ai/molis-work-app-workbench";
import { reviewTextChange } from "@molis-ai/molis-work-plugin-sdk";

type Document = AgentReviewRequest["document"];
type RawReview = { summary: string; fields: AssistantPendingReview["fields"] };
/** The shared quoting punctuation, in the page's language: it is part of the sentence, never a spliced code character. */
const quoted = (value: string): OwnedTextRef => ({ owner: "workbench", key: "common.punctuation.quoted", args: [{ name: "value", kind: "text", text: value }] });
/** The Host's words on a review, read in the current language: data pieces as they are. */
export const reviewWordsText = (words: AgentReviewWords) => readReviewWords(words, text => say.text(text));
/** A tool card of a shape this version no longer reads (stored before its fields changed) is named unreadable, never read as it is. */
const UNREADABLE: OwnedTextRef = { owner: "workbench", key: "workbench.agent-review.unreadable" };
const unreadableTool = (document: Document) => document.kind === "tool-operation" && !isReviewDocumentReadable(document);
/** The original review words and data, also carried by the work line's task decision. */
export function describeReview(document: Document): RawReview {
  if (unreadableTool(document)) return { summary: say.text(UNREADABLE), fields: [] };
  switch (document.kind) {
    case "tool-operation": return { summary: reviewWordsText(document.summary_text),
      fields: document.fields.map(field => ({ label: reviewWordsText(field.label_text), value: field.value ?? reviewWordsText(field.value_text) })) };
    case "text-edit": {
      const change = reviewTextChange(document);
      return { summary: `${say.text(reviewText(document.exists ? "workbench.assistant-review.edit-file" : "workbench.assistant-review.create-file"))} ${document.target_path}`,
        fields: [...(change ? reviewDiffFields(change.proposed) : []), ...(document.concurrent_text?.length ? [{ label: say.text(reviewText("workbench.assistant-review.field.warning")), value: say.text({ owner: "workbench", key: "workbench.assistant-review.overlap-warning", args: textArgs({ sessions: listArg(document.concurrent_text.map(reviewWordsText)) }) }) }] : [])] };
    }
    case "command": return { summary: say.text(reviewText(document.background ? "workbench.assistant-review.run-background" : "workbench.assistant-review.run-command")),
      fields: [{ label: say.text(reviewText("workbench.assistant-review.field.command")), value: [document.command, ...document.args].join(" ") }, { label: say.text(reviewText("workbench.assistant-review.field.directory")), value: document.cwd || "." }, ...(document.escalate ? [{ label: say.text(reviewText("workbench.assistant-review.field.warning")), value: say.text(reviewText("workbench.assistant-review.requires-elevation")) }] : []),
        ...(document.grants ? [{ label: say.text(reviewText("workbench.assistant-review.field.extra-access")), value: readReviewWords(grantWords(document.grants), text => say.text(text)) }] : [])] };
    case "mcp": return { summary: `MCP · ${document.server} · ${document.tool}`, fields: [{ label: say.text(reviewText("workbench.assistant-review.field.arguments")), value: document.arguments_json }] };
    case "rewind": return { summary: say.text(reviewText("workbench.assistant-review.rewind-checkpoint")), fields: document.files.map(file => ({ label: say.text(reviewText(REWIND_KEYS[file.change])), value: file.path })) };
    // The board's own titles: the next step is what the person lets start, the finished one is where it stands.
    case "step-continuation": return { summary: document.next.title, fields: document.finished ? [{ label: say.text(reviewText("workbench.assistant-review.field.finished-step")), value: document.finished.title }] : [] };
    default: return { summary: say.text(reviewText("workbench.assistant-review.operation-needs-approval")), fields: [{ label: say.text(reviewText("workbench.assistant-review.field.content")), value: JSON.stringify(document, null, 2) }] };
  }
}

const REWIND_KEYS = {
  create: "workbench.assistant-review.field.rewind-create",
  delete: "workbench.assistant-review.field.rewind-delete",
  restore: "workbench.assistant-review.field.rewind-restore",
} as const;

type ReviewKey = Parameters<typeof reviewText>[0];
const plain = (key: ReviewKey, value: AgentReviewWords): AssistantReviewField => ({ label: [reviewText(key)], value });
const code = (key: ReviewKey, value: string, format: "sh" | "json"): AssistantReviewField => ({ label: [reviewText(key)], value, format });

function grantWords(grants: NonNullable<Extract<Document, { kind: "command" }>["grants"]>): AgentReviewWords {
  const requests = grants.paths.map(grant => uiText.text(grant.access === "write" ? "workbench.assistant-review.grant-write" : "workbench.assistant-review.grant-read", { path: grant.path }));
  if (grants.network) requests.push(uiText.text("workbench.assistant-review.grant-network"));
  return [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(requests) }) }];
}

function displayReview(document: Document, raw: RawReview, titleOf: (value: string) => string | null): AssistantReviewDisplay {
  if (unreadableTool(document)) return { summary: [UNREADABLE], fields: [] };
  switch (document.kind) {
    case "tool-operation": {
      const registered = document.plugin_review;
      const fields = document.fields.map((field): AssistantReviewField => {
        if (field.format) return { label: field.label_text, value: field.value ?? reviewWordsText(field.value_text), format: field.format };
        if (field.value_text || field.value === undefined) return { label: field.label_text, value: field.value_text ?? [] };
        const title = field.subject ? titleOf(field.value.trim()) : null;
        return { label: field.label_text, value: [title ? quoted(title) : field.value] };
      });
      return registered ? { summary: [registered.title], fields: [
        ...registered.fields.map(field => ({ label: [field.label], value: [field.value] })), ...fields,
      ] } : { summary: document.summary_text, fields };
    }
    case "command": return { summary: [reviewText(document.background ? "workbench.assistant-review.run-background" : "workbench.assistant-review.run-command")],
      fields: [code("workbench.assistant-review.field.command", raw.fields[0]!.value, "sh"), plain("workbench.assistant-review.field.directory", [document.cwd || "."]),
        ...(document.escalate ? [plain("workbench.assistant-review.field.warning", [reviewText("workbench.assistant-review.requires-elevation")])] : []),
        ...(document.grants ? [plain("workbench.assistant-review.field.extra-access", grantWords(document.grants))] : [])] };
    case "text-edit": {
      const fields: AssistantReviewField[] = raw.fields.flatMap(field => field.format === "diff"
        ? [{ label: [field.label], value: field.value, format: field.format }] : []);
      if (document.concurrent_text?.length) {
        const sessions = document.concurrent_text.map(reviewWordsText);
        fields.push(plain("workbench.assistant-review.field.warning", [{ owner: "workbench", key: "workbench.assistant-review.overlap-warning", args: textArgs({ sessions: listArg(sessions) }) }]));
      }
      return { summary: [reviewText(document.exists ? "workbench.assistant-review.edit-file" : "workbench.assistant-review.create-file"), " ", document.target_path], fields };
    }
    case "mcp": return { summary: [raw.summary], fields: [code("workbench.assistant-review.field.arguments", document.arguments_json, "json")] };
    case "rewind": return { summary: [reviewText("workbench.assistant-review.rewind-checkpoint")], fields: document.files.map(file => plain(REWIND_KEYS[file.change], [file.path])) };
    case "step-continuation": return { summary: [document.next.title], fields: document.finished ? [plain("workbench.assistant-review.field.finished-step", [document.finished.title])] : [] };
    default: return { summary: [reviewText("workbench.assistant-review.operation-needs-approval")], fields: [plain("workbench.assistant-review.field.content", [raw.fields[0]!.value])] };
  }
}

const displays = new WeakMap<AssistantPendingReview, AssistantReviewDisplay>();
export const assistantReviewDisplay = (review: AssistantPendingReview) => displays.get(review);

/** Language changes use this view's trusted copy. The review record, its fields and the decision keep their established shapes. */
export function projectAssistantReview(request: AgentReviewRequest, titleOf: (value: string) => string | null, decisions: AgentReviewDecisions): AssistantPendingReview {
  const { document } = request;
  const raw = describeReview(document), display = displayReview(document, raw, titleOf);
  const pending: AssistantPendingReview = { review_id: request.review_id, version: request.reference.version, reference: request.reference, decisions, kind: document.kind, run_id: request.run?.run_id ?? null, ...raw,
    requested_at: request.requested_at };
  displays.set(pending, display);
  return pending;
}
