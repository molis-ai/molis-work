import { PLUGIN_PACKAGE_FILES, type PluginDeclarationProblem, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

// The bodies of a package's prompts: one `prompts/<prompt_id>.md` for each of the Manifest's `prompts`, the same for a built-in plugin and an
// installed one. The ids passed the Manifest parser's token check, so every path stays in the package's `prompts/` folder.

/** Where a package keeps one prompt's body. */
export function promptBodyPath(promptId: string): string {
  return `${PLUGIN_PACKAGE_FILES.prompts}/${promptId}.md`;
}

/** What `readPackagedPrompts` found: every path it may read, each body that passed by prompt id, and what did not. */
export interface PackagedPrompts {
  /** The body paths the declarations allow: a package file outside these and the package's own files is not declared. */
  paths: ReadonlySet<string>;
  bodies: Readonly<Record<string, string>>;
  problems: PluginDeclarationProblem[];
}

/**
 * Read the body of each declared prompt. Each must be there and be UTF-8; the platform puts no other limit on it (an empty body is the
 * author's choice, not a refusal). Every problem names the prompt and the file.
 */
export function readPackagedPrompts(manifest: Pick<PluginManifest, "prompts">, files: ReadonlyMap<string, Uint8Array>): PackagedPrompts {
  const paths = new Set<string>(), bodies: Record<string, string> = {}, problems: PluginDeclarationProblem[] = [];
  for (const { prompt_id } of manifest.prompts ?? []) {
    const path = promptBodyPath(prompt_id), bytes = files.get(path);
    paths.add(path);
    if (!bytes) { problems.push({ path, reason: `Prompt ${prompt_id}：包里找不到` }); continue; }
    try { bodies[prompt_id] = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimEnd(); }
    catch { problems.push({ path, reason: `Prompt ${prompt_id}：正文不是 UTF-8 文字` }); }
  }
  return { paths, bodies, problems };
}
