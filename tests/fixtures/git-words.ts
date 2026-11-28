import { readFileSync } from "node:fs";
import { installTextForTest, parseLocalePack } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Git's own sentences (its refusals, uncertain outcomes and read messages) as a Chinese reader sees them, for a test that calls the Git
 * plugin's functions directly, outside the Host's text scope (batch 109-2: Git words them by key in its language files).
 */
export function installGitWordsZh(): () => void {
  const file = new URL("../../plugins/native/git/locales/zh.json", import.meta.url);
  const pack = parseLocalePack(readFileSync(file, "utf8"), { file: file.pathname });
  if (!pack.ok) throw new Error(`Git's Chinese language file does not parse: ${JSON.stringify(pack.problems)}`);
  return installTextForTest({ locale: "zh", packs: [pack.value] });
}
