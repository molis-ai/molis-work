import { PLUGIN_PACKAGE_FILES, type PluginDeclarationProblem, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

// The prompt bodies a code package's Manifest `agent` block declares, read from the package's files: `prompts/<prompt_id>.md`, with
// `prompts/<prompt_id>.<language>.md` for a language the Manifest declares, as a built-in plugin keeps its prompts. The ids passed the
// Manifest parser's token check, so every path stays in the package's `prompts/` folder.

/** Where a code package keeps one prompt's body, or its translation into `locale`. */
export function agentPromptPath(promptId: string, locale?: string): string {
  return `${PLUGIN_PACKAGE_FILES.prompts}/${promptId}${locale ? `.${locale}` : ""}.md`;
}

/** What `readPackagedPrompts` found: every path it may read, each body that passed, and what did not. */
export interface PackagedPrompts {
  /** The body and translation paths the declarations allow: a package file outside these and the package's own files is not declared. */
  paths: ReadonlySet<string>;
  prompts: AgentPromptText[];
  problems: PluginDeclarationProblem[];
}

/**
 * Read the body of each prompt `agent.prompts` declares (a child role's is declared there too), with its translations. Each must be
 * there; a body is non-empty UTF-8, and the platform puts no other limit on it. Every problem names the prompt and the file.
 */
export function readPackagedPrompts(manifest: Pick<PluginManifest, "agent" | "ui">, files: ReadonlyMap<string, Uint8Array>): PackagedPrompts {
  const paths = new Set<string>(), prompts: AgentPromptText[] = [], problems: PluginDeclarationProblem[] = [];
  const locales = manifest.ui?.locales?.available ?? [];
  for (const prompt of manifest.agent?.prompts ?? []) {
    const say = (path: string, reason: string) => problems.push({ path, reason: `Prompt ${prompt.prompt_id}：${reason}` });
    const path = agentPromptPath(prompt.prompt_id);
    paths.add(path);
    const bytes = files.get(path);
    const translated: Record<string, string> = {};
    for (const locale of locales) {
      const translation = agentPromptPath(prompt.prompt_id, locale), found = files.get(translation);
      paths.add(translation);
      if (!found) continue;
      const text = bodyText(found);
      if (typeof text === "string") translated[locale] = text;
      else say(translation, text.reason);
    }
    if (!bytes) { say(path, "包里找不到"); continue; }
    const body = bodyText(bytes);
    if (typeof body !== "string") { say(path, body.reason); continue; }
    prompts.push({ ...prompt, body, ...(Object.keys(translated).length ? { body_by_locale: translated } : {}) });
  }
  return { paths, prompts, problems };
}

function bodyText(bytes: Uint8Array): string | { reason: string } {
  let body: string;
  try { body = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return { reason: "正文不是 UTF-8 文字" }; }
  return body.trim() ? body : { reason: "正文是空的" };
}
