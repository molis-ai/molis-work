import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * The derived directories plugins allocated under an output (git-plugin-contract-design §2(c) 「派生目录」), as the Agent Host reads them:
 * where a round may run besides the output itself, replacing the Host's own Git worktree listing (batch 109-2).
 *
 * There is no table: the registry is the directory tree `<output parent>/.molis-work-writers/<hash(root)>/<install-key>/<name>`. An
 * installation that is stopped or removed keeps its directories (UPP-03, S-82) but none of them is a place to run until it is added back;
 * a directory of an installation no longer on record is never claimed. `vcs.allocate` (`plugin-vcs-service.ts`) makes them with the same
 * names — the two share `derivedNamespace` and `installKey` here (109-2 dedupe point).
 */

export const DERIVED_ROOT = ".molis-work-writers";

/** Installation states whose derived directories are not places to run: stopped, removed, or held back by the platform. */
const NOT_RUNNABLE: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["disabled", "uninstalled", "quarantined"]);

/** The folder holding every installation's derived directories of this output. */
export function derivedNamespace(outputPath: string): string {
  const root = path.resolve(outputPath);
  return path.join(path.dirname(root), DERIVED_ROOT, createHash("sha256").update(root).digest("hex").slice(0, 16));
}

/** The installation's own folder name under the namespace: never the install id itself, which is not a path segment by contract. */
export function installKey(installId: string): string {
  return createHash("sha256").update(installId).digest("hex").slice(0, 16);
}

export interface DerivedDirectory {
  readonly install_id: string;
  /** The name the installation allocated it under; what a round names as its worktree. */
  readonly worktree_id: string;
  readonly canonical_path: string;
}

/**
 * The derived directories of this output that are places to run now: each a real directory (no link anywhere on the way) of an
 * installation on record and not stopped or removed. Unreadable folders answer none, never an error: no directory is a place to run.
 */
export function readDerivedDirectories(outputPath: string, installs: readonly Pick<PluginInstanceRecord, "install_id" | "state">[]): readonly DerivedDirectory[] {
  const namespace = derivedNamespace(outputPath);
  const found: DerivedDirectory[] = [];
  for (const install of installs) {
    if (NOT_RUNNABLE.has(install.state)) continue;
    const own = path.join(namespace, installKey(install.install_id));
    if (!plainDirectory(own)) continue;
    let names: string[];
    try { names = readdirSync(own); } catch { continue; }
    for (const name of names.sort()) {
      const directory = path.join(own, name);
      if (plainDirectory(directory)) found.push({ install_id: install.install_id, worktree_id: name, canonical_path: directory });
    }
  }
  return found;
}

/** A directory reached without following any link: its real path is the path itself. */
function plainDirectory(directory: string): boolean {
  try {
    if (!lstatSync(directory).isDirectory()) return false;
    return realpathSync.native(directory) === directory;
  } catch { return false; }
}
