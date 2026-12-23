import type { PluginOwners } from "@molis-ai/molis-work-plugin-runtime";
import { HOST_OWNED_IDS } from "./host-plugin-ids.js";
import { hostRuleKeyOwners } from "./judgment-rules-actions.js";
import { PLATFORM_TEXT_PREFIX_OWNERS } from "./ui-text-provider.js";

/**
 * What the Host's build owns, the one answer every Runtime of this Host is given (batch 113 X-1a). There are no trust tiers: an install is
 * asked only whether it is the owner of what it names. The platform's ids are its own parts'; a UUID the release preinstalls runs only the
 * package its list names (129-6, S-34); the rule keys and word prefixes are read from the declarations.
 */
export const HOST_CODE_OWNERS: PluginOwners = {
  ...HOST_OWNED_IDS,
  ruleKeyOwners: hostRuleKeyOwners,
  textPrefixOwners: () => PLATFORM_TEXT_PREFIX_OWNERS,
};
