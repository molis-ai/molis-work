import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { CHARACTER_IMPORT_RUNTIMES, characterErrors, type CharacterImportRuntimeId } from "@molis-ai/molis-work-contracts/modules/characters";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { externalToolPath } from "./external-tool-path.js";

export interface CharacterDiscoveryInput { runtime_id?: CharacterImportRuntimeId; config_root?: string; project_root?: string }

export const inside = (root: string, value: string) => { const part = relative(root, value); return !part || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`)); };
/**
 * What a character scan never opens: the one credential list (C-03, contract `isCredentialPath`, the SDK's `hitsHardSensitive`), and besides it
 * the folders and files that are never a character (build output, caches, sessions, logs, databases, other secrets stores).
 */
export const sensitive = (name: string) => isCredentialPath(name)
  || /^(?:\.git|node_modules|outputs?|\.cache|__pycache__|\.pytest_cache|\.DS_Store|\.gnupg|auth(?:\.(?!md$).*)?|credentials?(?:\.(?!md$).*)?|secrets?(?:\.(?!md$).*)?|tokens?(?:\.(?!md$).*)?|sessions?|history|logs?)$/i.test(name)
  || /\.(?:key|sqlite|sqlite3|db|log)$/i.test(name);
/** The same for one entry of a scanned folder: a credential entry of several segments (`.config/gcloud`) shows only together with its folder. */
export const sensitiveEntry = (folder: string, name: string) => sensitive(name) || (!isCredentialPath(folder) && isCredentialPath(join(folder, name)));
/** The same for where a link leads: a harmless name does not make `.env` one. `root`, the folder the person chose or the Skill's own, is not judged. */
export const sensitiveTarget = (root: string, target: string) => relative(root, target).split(sep).some(sensitive)
  || (!isCredentialPath(root) && isCredentialPath(target));
export const directory = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
export function confirmedDirectory(path: string, field: "home" | "config" | "project"): string {
  if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/.test(path) || !directory(path)) throw characterErrors.invalid("Expected an existing absolute directory", {
    key: field === "config" ? "workbench.characters.error.config-folder" : field === "project" ? "workbench.characters.error.project-folder" : "common.error.invalid",
  });
  return realpathSync(path);
}

/** Where one discovery looks: the directories the person chose, and each Agent runtime's own configuration directory. */
export interface DiscoveryRoots {
  manualRoot: string | undefined;
  projectRoot: string | undefined;
  /** The runtimes this discovery covers, in the order they are scanned. */
  runtimes: readonly CharacterImportRuntimeId[];
  roots: Record<CharacterImportRuntimeId, string>;
}

export function discoveryRoots(home: string, env: NodeJS.ProcessEnv, input: CharacterDiscoveryInput): DiscoveryRoots {
  if (input.runtime_id !== undefined && !CHARACTER_IMPORT_RUNTIMES.includes(input.runtime_id)) throw characterErrors.invalid("Unsupported external tool", { key: "workbench.characters.error.tool-unsupported" });
  if (input.config_root !== undefined && !input.runtime_id) throw characterErrors.invalid("Configuration path requires a runtime", { key: "workbench.characters.choose-before-config" });
  const manualRoot = input.config_root === undefined ? undefined : confirmedDirectory(input.config_root, "config");
  const projectRoot = input.project_root === undefined ? undefined : confirmedDirectory(input.project_root, "project");
  const roots = Object.fromEntries(CHARACTER_IMPORT_RUNTIMES.map(id => [id, externalToolPath(externalTool(id).character_import.config_root, home, env)])) as Record<CharacterImportRuntimeId, string>;
  return { manualRoot, projectRoot, runtimes: input.runtime_id ? [input.runtime_id] : CHARACTER_IMPORT_RUNTIMES, roots };
}
