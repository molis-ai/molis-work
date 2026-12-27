import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { type WebLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { renderAssistantSavedText } from "@molis-ai/molis-work-app-workbench/testing";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantSavedText } from "@molis-ai/molis-work-contracts/services/assistant";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";

export function inAssistantPage<T>(locale: WebLocale, run: () => T): T {
  installHostUiText();
  return runWithLocale(locale, run);
}

/** A notification's two lines, as the page words them. */
export function noticeText({ text: { failure, ...text }, detail = failure }: { readonly text: OwnedTextRef & { readonly failure?: OwnedTextRef }; readonly detail?: OwnedTextRef }, locale: WebLocale = "zh"): string {
  return inAssistantPage(locale, () => [text, detail].flatMap(line => line ? [say.text(line)] : []).join("\n"));
}

export function savedText(text: AssistantSavedText | undefined, locale: WebLocale = "zh"): string | undefined {
  if (text === undefined) return undefined;
  return inAssistantPage(locale, () => renderAssistantSavedText(text, say.text));
}
