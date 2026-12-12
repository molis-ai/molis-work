import { declaresOnly, PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDeclarationProblem, PluginManifest, PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { refuseDeclarations } from "./declaration-problems.js";
import { parsePluginManifest } from "./manifest.js";
import { promptBodyPath } from "./agent-prompt-files.js";
import { skillBodyPath, skillTranslationPath } from "./skill-declarations.js";
import { pluginLocaleFilePaths } from "./ui/plugin-locales.js";
import { manifestSvgIconPaths } from "./view-placement-declarations.js";

/** Files a code package can ship. The CLI reads the declared assets, Studio selects them from a build, and the Host checks the payload. */
export function codePackageFiles(manifest: PluginManifest) {
  const prompts = (manifest.prompts ?? []).map(prompt => promptBodyPath(prompt.prompt_id));
  const methods = [...(manifest.methods ?? []), ...(manifest.agent?.skills ?? [])].flatMap(method => [
    ...(method.body ? [method.body] : []),
    ...(method.locales ?? []).map(locale => skillTranslationPath(method.skill_id, locale)),
    ...(method.resources ?? []).map(resource => resource.path),
  ]);
  const icons = manifestSvgIconPaths(manifest);
  const paths = new Set<string>([PLUGIN_PACKAGE_FILES.manifest, PLUGIN_PACKAGE_FILES.entry, PLUGIN_PACKAGE_FILES.client,
    ...pluginLocaleFilePaths(manifest), ...prompts, ...methods, ...icons]);
  return { prompts, methods, icons, paths };
}

/**
 * What a code package's methods must be besides Manifest `methods` (which `parsePluginManifest` checks as every plugin's, with
 * `description` and `applies_to` required): each ships its body in the package.
 */
function packageMethodProblems(manifest: PluginManifest): PluginDeclarationProblem[] {
  return (manifest.methods ?? []).flatMap(({ skill_id, body }) =>
    body === undefined ? [{ skill_id, reason: `方法 ${skill_id} 要写 body：正文随包发布，在 ${skillBodyPath(skill_id)}` }] : []);
}

/**
 * Validate a package's `manifest.json` as every plugin's Manifest (`parsePluginManifest`, its `agent` the standard Agent
 * declaration), preserving the authored data for the manifest mirror and package digest.
 */
export function parsePluginPackageManifest(input: unknown): PluginPackagePayload["manifest"] {
  const parsed = parsePluginManifest(input);
  if (!declaresOnly(parsed)) {
    const problems = packageMethodProblems(parsed);
    if (problems.length) refuseDeclarations(problems);
  }
  // Verification uses the authored payload, including a timer value that the effective refresh policy clamps.
  return input as PluginManifest;
}
