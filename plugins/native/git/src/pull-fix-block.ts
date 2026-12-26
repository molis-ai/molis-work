import type { PullFixes } from "./pull-fix-schemas.js";
import type { PullDetail } from "./pull-schemas.js";

type Checks = PullDetail["check_rows"];
/** What a check is known by from one commit to the next: its name, and which one it is where several share it, as jobs of two workflows do. */
export function checkTarget(checks: Checks, { id, name }: Checks[number]): string {
  const at = checks.filter(check => check.name === name).findIndex(check => check.id === id);
  return at > 0 ? `${name}\n#${at + 1}` : name;
}
/** A name can hold anything, a new line too, so a target is not taken apart to find its check. */
export const checkOf = (checks: Checks, target: string): Checks[number] | undefined => checks.find(check => checkTarget(checks, check) === target);
/** The one that can do it here now, else the first, which says why not. */
export const bestTaker = <T extends { readonly problem: string | null }>(takers: readonly T[], here: (taker: T) => boolean): T | undefined => takers.find(taker => taker.problem === null && here(taker)) ?? takers[0];
/** For the person to read. */
export const checkNameOf = (target: string): string => target.replace(/\n#\d+$/u, "");

/**
 * Why a pull request cannot be worked on from this folder now, or `null`. The files are changed where they are: in the project's default folder, on the
 * pull request's own branch, at the commit GitHub shows. And a pull request that changes how an AI works here (`AGENTS.md` and its like) is not worked
 * on by one: its own version of those rules would be the one in the folder.
 */
export type FixBlock = "rules" | "unread" | "fork" | "taker" | "folder" | "branch" | "merging" | "behind";
export function fixBlock(pull: Pick<PullDetail, "rules" | "files" | "files_total" | "from_fork" | "here" | "head_sha">, { taker, local }: { readonly taker: PullFixes["takers"][number]; readonly local: PullFixes["local"] }): FixBlock | null {
  if (pull.rules.length) return "rules";
  // GitHub gives the first hundred: the rules may be among those that were not read.
  if (pull.files.length < pull.files_total) return "unread";
  if (pull.from_fork) return "fork";
  if (taker.problem !== null) return "taker";
  if (!taker.here) return "folder";
  if (!pull.here) return "branch";
  if (local.merging) return "merging";
  return local.head === pull.head_sha || local.upstream === pull.head_sha && !local.behind ? null : "behind";
}
