import { ACTION_ERROR_TEXT_KEYS, ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { BUILDER_PLUGIN_ID, type StudioTrialPort } from "@molis-ai/molis-work-plugin-studio";
import { parsePluginPackage, pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import { homeInstallationDirectory } from "../effective-plugin-manifests.js";
import type { PluginInstallService } from "../plugin-install-service.js";
import type { StudioSandboxPreviewHandle } from "./sandbox.js";
import { TRIAL_CHANGED_DATA, TRIAL_NOT_BACK } from "../plugin-trial.js";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";

const LOST: ReadonlySet<string | undefined> = new Set([TRIAL_NOT_BACK, TRIAL_CHANGED_DATA]);
const wordsOf = (error: ActionError, locale: string | null) => readWorkbenchText(error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)], locale);

/** The Studio's better versions of what the person tries (S-plugin-trial): the installation service decides and does it; this hands them over. */
export function pluginStudioTrials(home: string, renew: () => PluginInstallService["renewTrial"], sandbox: () => Pick<StudioSandboxPreviewHandle, "saidOtherwise"> | undefined): StudioTrialPort {
  const record = (pluginUuid: string) => homeInstallationDirectory(home).get(pluginUuid)?.record;
  return {
    // Read as the installation reads it: that is what its digest is of.
    current: ({ plugin_uuid, bundle }) => record(plugin_uuid)?.package_digest === pluginPackageDigest(parsePluginPackage(bundle).payload),
    async renew({ build_uuid, plugin_uuid, bundle }, { locale, assertCurrent }) {
      const on = record(plugin_uuid);
      if (!on?.trial || !on.package_digest) return null;
      const result = await renew()({ plugin_id: plugin_uuid, source: { plugin_id: BUILDER_PLUGIN_ID, ref: build_uuid }, bundle,
        expected: { installation_generation: on.installation_generation, package_digest: on.package_digest }, assertCurrent,
        // It was tried on a copy just now, and there the version in use was started again as well as asked twice.
        otherwise: sandbox()?.saidOtherwise(build_uuid, PERSONAL_SPACE_PROJECT_ID) })
        // Neither the new one nor the one before it runs, or that one no longer has what was in it: told whatever else became of the trial.
        .catch((error: unknown) => { if (error instanceof ActionError && LOST.has(error.text_key)) return { status: "kept" as const, error }; throw error; });
      if (result.status === "replaced") return null;
      if (result.status === "asks_more") return { state: "asks_more" };
      hostLog.warn("plugin-studio", "trial_not_renewed", result.error, { plugin_id: plugin_uuid });
      return { state: "kept", reason: wordsOf(result.error, locale), ...(LOST.has(result.error.text_key) ? { lost: true as const } : {}) };
    },
  };
}
