import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PreparedPrompt, PromptEditor, PromptRegister, PromptRequest } from "@molis-ai/molis-work-service-prompts";
import { modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import type { HostTextRequestOptions } from "../host-complete-text.js";
import { holdAssetEditPermission, type RevocationTrackedPermissionService } from "../board-permission.js";
import { modelRoundLocale, replyLanguage } from "../reply-language.js";
import type { WebLocale } from "../web-locale.js";
import { homeAgentDefinitions } from "./builtin-registrations.js";

/** The Home's prompt register, with what the system and the running plugins ship already in it. */
export function homePrompts(homeDirectory: string): PromptRegister {
  return homeAgentDefinitions(homeDirectory).prompts;
}

/**
 * A caller as the register asks about them: who may change a prompt is the Home's permission service's answer (`asset:edit:prompt:<key>`),
 * pinned to the revocation epoch at call entry so a revoke -> immediate re-grant during async waits still refuses this write (C-09).
 */
export function promptEditor(caller: ActionCallContext, permissions: UnifiedPermissionService | undefined): PromptEditor {
  const tracked = permissions as RevocationTrackedPermissionService | undefined;
  const hold = holdAssetEditPermission(tracked, "prompt", tracked?.revocationEpoch?.());
  const held = new Map<string, () => boolean>();
  return {
    actor_id: caller.actor_id,
    mayEdit: key => {
      let check = held.get(key);
      if (!check) {
        check = hold(key, caller);
        held.set(key, check);
      }
      return check();
    },
  };
}

/**
 * One direct model call, resolved: the prompt as the person left it and the round's reply language as `system`, the call's data as `user`.
 * Reading the text for comparison or a cache lookup never records a use.
 */
export function preparePrompt(homeDirectory: string, request: Omit<PromptRequest, "language" | "caller"> & { caller?: string; locale?: WebLocale }): PreparedPrompt {
  const { locale = modelRoundLocale(homeDirectory), caller = request.prompt_id, ...call } = request;
  return homePrompts(homeDirectory).prepare({ ...call, caller, language: replyLanguage(locale).name });
}

/** The Host hands the notice and original data to the model in the user channel. The record identifies the notice, never the data. */
export function materialPrompt(homeDirectory: string, prompt: OwnedPrompt, data: string, caller = prompt.prompt_id, locale?: WebLocale): PreparedPrompt {
  return preparePrompt(homeDirectory, { ...prompt, data, caller, material_notice_offsets: [0], ...(locale ? { locale } : {}) });
}

/** Resolve platform text without a materials envelope, for example when choosing the rules of a judgment. */
export function platformPrompt(homeDirectory: string, prompt: OwnedPrompt, data: string, caller = prompt.prompt_id, locale?: WebLocale): PreparedPrompt {
  return preparePrompt(homeDirectory, { owner_id: prompt.owner_id, prompt_id: prompt.prompt_id, data, caller, ...(locale ? { locale } : {}) });
}

/** The instruction travels with its use. A retry checks authority again, but the prepared prompt counts only once. */
export function promptRequest(prompt: PreparedPrompt, options: HostTextRequestOptions = {}) {
  return { ...options, system: prompt.system, prepared: prompt, beforeDispatch: modelDispatch(() => options.beforeDispatch?.(), () => {
    options.signal?.throwIfAborted();
    prompt.recordUse();
  }, clause => {
    if (!("body" in clause)) throw new TypeError("A one-shot request cannot select a session supplement.");
    prompt.selectInternal(clause);
    return undefined;
  }) };
}

/**
 * The revision of the person's own version of a platform prompt, or null while the default is in force. It records no use, so it can be
 * asked as often as a cached answer needs to know whether the person has changed the text since.
 */
export function promptRevision(homeDirectory: string, prompt: OwnedPrompt): number | null {
  return homePrompts(homeDirectory).inForce(prompt.owner_id, prompt.prompt_id).use.user_revision;
}

/** The text in force by its hash and the person's revision: what a cached answer keeps, so neither a new default nor an edit is missed. */
export function promptFingerprint(homeDirectory: string, prompt: OwnedPrompt): string {
  const { hash, user_revision } = homePrompts(homeDirectory).inForce(prompt.owner_id, prompt.prompt_id).use;
  return `${hash}:${user_revision ?? "-"}`;
}
