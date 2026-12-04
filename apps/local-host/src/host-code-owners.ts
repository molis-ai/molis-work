import type { PluginOwners } from "@molis-ai/molis-work-plugin-runtime";
import { HOST_PLUGIN_IDS } from "./host-plugin-ids.js";
import { registeredByHost } from "./native-plugin-release-artifact.js";
import { hostRuleKeyOwners } from "./scene-rule-admission.js";
import { PLATFORM_TEXT_PREFIX_OWNERS } from "./ui-text-provider.js";

/**
 * What the Host's build owns and the code that owns it, the one answer every Runtime of this Host is given (batch 113 X-1a). There are no
 * trust tiers: an install is asked only whether it is the owner of what it names. The ids are the build's registries; the owning code is
 * the very definition objects the Host created from its plugin registry; the rule keys and word prefixes are read from the declarations.
 */
export const HOST_CODE_OWNERS: PluginOwners = {
  ids: HOST_PLUGIN_IDS,
  owns: registeredByHost,
  ruleKeyOwners: hostRuleKeyOwners,
  textPrefixOwners: () => PLATFORM_TEXT_PREFIX_OWNERS,
};
