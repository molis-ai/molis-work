import type { PluginDeclarationProblem, PluginManifest, PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { refuseDeclarations } from "./declaration-problems.js";
import { parsePluginManifest } from "./manifest.js";
import { skillBodyPath } from "./skill-declarations.js";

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
  if (!input || typeof input !== "object" || Array.isArray(input)) return parsePluginManifest(input);
  const raw = input as Record<string, unknown>;
  if (raw.kind === "integration" && raw.settings_entries !== undefined) {
    refuseDeclarations([{ path: "settings_entries", reason: "集成插件包不支持设置声明" }]);
  }
  if ((raw.kind === "app" || raw.kind === "integration") && raw.adopts !== undefined) {
    refuseDeclarations([{ path: "adopts", reason: "插件包尚未接入内容采用处理器" }]);
  }
  const parsed = parsePluginManifest(input);
  if (parsed.kind === "app") {
    const problems = packageMethodProblems(parsed);
    if (problems.length) refuseDeclarations(problems);
  }
  // Verification uses the authored payload, including a timer value that the effective refresh policy clamps.
  return input as PluginManifest;
}
