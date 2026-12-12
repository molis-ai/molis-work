import { resolveHomeDirectory, resolveMolisWorkHome, scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { packagedDesktopHome } from "./active-release-profile.js";

/**
 * An explicit Home, otherwise the product Home, as its real path. Every place a Home enters (`--home`, the Host, an installer or
 * maintenance service) asks here, so the path handed down is the one the snapshot and purge compare store paths with (S-11).
 */
export function resolveConfiguredHome(homeDirectory?: string): string {
  if (homeDirectory !== undefined) return resolveHomeDirectory(homeDirectory);
  const scoped = scopedMolisWorkHome();
  if (scoped) return scoped;
  const packaged = packagedDesktopHome();
  return packaged ? resolveHomeDirectory(join(homedir(), packaged)) : resolveMolisWorkHome();
}

export const ACCOUNT_SPACES_DIRECTORY = "spaces";
export const TEAM_REPLICAS_DIRECTORY = "teams";

/** The launcher and account router share this layout, even before a space has any data or metadata. */
export function installationDataRoot(homeDirectory: string): string {
  const home = resolveHomeDirectory(homeDirectory);
  const spaces = dirname(home);
  const teams = dirname(spaces);
  if (basename(teams) === TEAM_REPLICAS_DIRECTORY && [home, spaces].every(directory => /^space_[a-f0-9]{64}$/u.test(basename(directory))))
    return dirname(teams);
  return basename(spaces) === ACCOUNT_SPACES_DIRECTORY ? dirname(spaces) : home;
}
