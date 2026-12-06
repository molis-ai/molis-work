import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient, PluginModelImage } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IssueImage } from "./images.js";
import { ISSUES_NAME } from "./prompts.js";
import { ISSUE_TYPES, type IssueType } from "./store.js";

export const issueNamingErrors = defineErrorCodes("issues", { model_reply_invalid: "upstream" });

/** `type: null`: the model named no type Issue knows, and the person chooses it. */
export type IssueNaming = { status: "named"; title: string; type: IssueType | null } | { status: "needs_input"; question: string };
export interface IssueNamingInput { description: string; images?: readonly IssueImage[]; page?: { title: string | null } | null }

// Within the page's own wait, so the action answers before the page gives up on it.
const TIMEOUT_MS = 90_000, OUTPUT_TOKENS = 4_000;

const bytes = (image: IssueImage, index: number): PluginModelImage => {
  const binary = atob(image.data_url.slice(image.data_url.indexOf(",") + 1));
  return { bytes: Uint8Array.from(binary, char => char.charCodeAt(0)), label: `截图 ${index + 1}` };
};

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
/** The language the title is written in, decided here from the person's words (never left for the model to guess): Japanese when Hiragana/Katakana is present, English for Latin letters without CJK, Chinese otherwise. */
export const titleLanguage = (description: string): "zh" | "en" | "ja" =>
  KANA.test(description) ? "ja" : !CJK.test(description) && /[A-Za-z]/.test(description) ? "en" : "zh";

/** Titles and questions are one line of at most 200 characters (what a record and a page hold): the first line of a longer answer, cut to fit. */
const LINE_MAX = 200;
const firstLine = (value: unknown): string => typeof value === "string" ? cutCharacters(value.trim().split(/\r?\n|\r/u)[0]!.trim(), LINE_MAX).trim() : "";

/**
 * The model's answer as Issue takes it: a paid answer is kept wherever it gives something usable. The title is its first line; a type
 * that is not one of Issue's three is left empty for the person to choose. Only an answer with neither a title nor a question is refused.
 */
export function issueNaming(value: unknown): IssueNaming {
  // A bare line of text is a title too.
  const reply = typeof value === "string" ? { title: value } : value && typeof value === "object" ? value as Record<string, unknown> : {};
  const title = firstLine(reply.title), question = firstLine(reply.question);
  if (reply.status === "needs_input" && question) return { status: "needs_input", question };
  if (title) return { status: "named", title, type: ISSUE_TYPES.includes(reply.type as IssueType) ? reply.type as IssueType : null };
  if (question) return { status: "needs_input", question };
  throw issueNamingErrors.model_reply_invalid(uiText.text("issues.naming.incomplete-answer"));
}

/**
 * One bounded call to the Host's text model for a title and a type (ISSUE-50, ISSUE-51). The words and screenshots go as
 * data after Issue's own instruction; screenshots unless the model this call uses is marked as not reading images (an unmarked
 * one gets them, decision 51 ③), and with screenshots but no words for a model that cannot read them, the one question comes back
 * without asking it.
 * Nothing here writes: a caller that saves runs `validate()` (the model service's own recheck) inside its write.
 */
export async function nameIssue(model: PluginModelClient | undefined, input: IssueNamingInput, signal: AbortSignal | undefined): Promise<{ naming: IssueNaming; validate: () => void }> {
  const state = model?.availability();
  if (!model || !state?.available) throw new ActionError("actions.connection_required", state && !state.available ? state.reason : uiText.text("issues.naming.connect-text-model"));
  // Screenshots that cannot be handed over and no words to go by: the model is not asked, and the person is told why and what to do.
  if (state.vision === false && input.images?.length && !input.description.trim()) return { naming: { status: "needs_input", question: uiText.text("issues.naming.screenshots-unread") }, validate: () => {} };
  const images = state.vision !== false ? (input.images ?? []).map(bytes) : [];
  const data = { description: input.description, page: input.page?.title ?? null, title_language: titleLanguage(input.description), screenshots: { count: input.images?.length ?? 0, attached: images.length > 0 } };
  const result = await model.complete(instructed(ISSUES_NAME, fencedMaterials(data, "ISSUE_" + crypto.randomUUID().replaceAll("-", ""))),
    { output: "json", ...(images.length ? { images } : {}), ...(signal ? { signal } : {}), timeout_ms: TIMEOUT_MS, max_output_tokens: OUTPUT_TOKENS });
  return { naming: issueNaming(result.json_invalid ? result.text : result.value), validate: () => result.validateResult() };
}
