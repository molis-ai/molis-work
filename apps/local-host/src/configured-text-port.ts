import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { ONBOARDING_OWNER } from "./agent-definitions/system-prompts.js";
import { openConfiguredModels, selectConfiguredTextModel } from "./configured-models.js";
import { hostTextGeneration, type HostTextCommitResult, type HostTextRequestOptions } from "./host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "./host-text-observation.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

export const onboardingTextModelMissing = () => readWorkbenchText("workbench.context-onboarding.text-model-missing");

export type OnboardingModelAnswer = HostTextCommitResult;

export interface TextModelPort {
  runtimeLabel?: string;
  unavailableReason?: string;
  completeText?: (prompt: PromptCall, options?: Pick<HostTextRequestOptions, "signal" | "beforeDispatch" | "structured">) => Promise<OnboardingModelAnswer>;
}

/** Uses onboarding's registered instructions and keeps the selected model's result check with the reply. */
export async function onboardingTextModel(homeDirectory: string, injected?: (home: string) => Promise<TextModelPort>): Promise<TextModelPort> {
  if (injected) return injected(homeDirectory);
  const catalog = openConfiguredModels(homeDirectory);
  try {
    const selected = catalog && selectConfiguredTextModel(homeDirectory, catalog.store);
    if (!selected) return { unavailableReason: onboardingTextModelMissing() };
    const complete = hostTextGeneration({ homeDirectory, selection: { provider_id: selected.provider.provider_id, model_id: selected.model.model_id } });
    return { runtimeLabel: `Prologue · ${selected.provider.display_name} · ${selected.model.model_id}`,
      ...(complete ? { completeText: (prompt, request) => {
        const sent = preparePrompt(homeDirectory, { material_notice_offsets: [0], owner_id: ONBOARDING_OWNER, prompt_id: prompt.prompt_id, data: prompt.data, caller: ONBOARDING_OWNER });
        const onReceipt = observeHostTextUsage(homeDirectory, hostTextOrigin(), prompt.prompt_id);
        return complete(sent.user, promptRequest(sent, { ...request, ...(onReceipt ? { onReceipt } : {}) }));
      } } : {}),
    };
  } finally { catalog?.storage.close(); }
}
