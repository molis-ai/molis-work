import { readFileSync } from "node:fs";
import { parseSkinFile, resolveSkin } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BASELINE_DEFINITIONS, BASELINE_SPEC, baselinePackageFile, renderSkinScope } from "@molis-ai/molis-work-design-system";

// Resolve the bundled skin through the same registry and inheritance rules as the host.
// Only the development page wears this preview. The workbench selection stays on <html>.
function studioPreview() {
  const file = baselinePackageFile("skin.pure-studio");
  const parsed = parseSkinFile(readFileSync(file, "utf8"), BASELINE_SPEC, { file });
  const skin = parsed.ok ? resolveSkin(BASELINE_SPEC, BASELINE_DEFINITIONS.skin.definition, parsed.value) : parsed;
  if (!skin.ok) throw new Error(skin.problems.map(issue => issue.reason).join("\n"));
  const { id, revision } = skin.value.ref;
  return { scope: `${id}@${revision}`, css: renderSkinScope(skin.value) };
}
export const studio = studioPreview();
