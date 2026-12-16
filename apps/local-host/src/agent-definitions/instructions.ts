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
import { stripSkillFrontmatter } from "@molis-ai/molis-work-plugin-sdk";
import { systemSkillPacks } from "./system-skill-packs.js";
import { hostMethod } from "./host-methods.js";
import type { AgentSkillRegistration, SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillErrors } from "@molis-ai/molis-work-contracts/services/skills";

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
export function preparePrompt(homeDirectory: string, request: Omit<PromptRequest, "language" | "caller" | "methods"> & {
  caller?: string;
  locale?: WebLocale;
  /** Calling installation's own declared methods; when given, same-plugin Skill references resolve only from this list. */
  declared_methods?: readonly Pick<AgentSkillRegistration, "skill_id" | "body">[];
}): PreparedPrompt {
  const { locale = modelRoundLocale(homeDirectory), caller = request.prompt_id, declared_methods, ...call } = request;
  return homePrompts(homeDirectory).prepare({
    ...call,
    caller,
    language: replyLanguage(locale).name,
    methods: refs => followedSkills(homeDirectory, call.owner_id, refs, declared_methods),
  });
}

/**
 * The bodies of the Skills an instruction follows, as they are now: a platform module's own method, a system pack's, or the instruction's
 * own plugin's registered one. Neither the person's Skill settings nor a round's choice applies: the call names the method it runs, so it
 * may name only methods that are its owner's or the platform's; another plugin's Skill is read through the catalog, under `skills:read`.
 * One that is not there, or not the caller's to follow, refuses the call before anything is sent.
 */
function followedSkills(
  homeDirectory: string,
  ownerId: string,
  refs: readonly SkillRef[],
  declaredMethods?: readonly Pick<AgentSkillRegistration, "skill_id" | "body">[],
): string[] {
  const definitions = homeAgentDefinitions(homeDirectory);
  return refs.map(ref => {
    const pack = systemSkillPacks().find(item => item.manifest.plugin_uuid === ref.source.plugin_id);
    const platform = hostMethod(ref.source.plugin_id, ref.skill_id)?.body ?? pack?.bodies.find(item => item.entry_id === ref.skill_id)?.body;
    const samePlugin = ref.source.kind === "plugin" && ref.source.plugin_id === ownerId;
    if (platform === undefined && !pack && !samePlugin) {
      throw skillErrors.read_refused(`An instruction follows only its own plugin's or the platform's Skills, not ${ref.skill_id}.`, undefined, { reason: "not_named" });
    }
    const ownMethod = samePlugin && declaredMethods !== undefined
      ? declaredMethods.find(item => item.skill_id === ref.skill_id)?.body
      : definitions.method(ref.source.plugin_id, ref.skill_id)?.body;
    const body = platform ?? (pack ? undefined : ownMethod);
    if (!body?.trim()) throw skillErrors.read_refused(`The Skill ${ref.skill_id} this call follows is not available.`, undefined, { reason: "not_current" });
    return stripSkillFrontmatter(body).trim();
  });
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
