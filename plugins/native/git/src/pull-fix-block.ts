import type { PullFixes } from "./pull-fix-schemas.js";
import type { PullDetail } from "./pull-schemas.js";

/**
 * Why a pull request cannot be worked on from this folder now, or `null`. The files are changed where they are: in the project's default folder, on the
 * pull request's own branch, at the commit GitHub shows. And a pull request that changes how an AI works here (`AGENTS.md` and its like) is not worked
 * on by one: its own version of those rules would be the one in the folder.
 */
export type FixBlock = "rules" | "unread" | "fork" | "taker" | "folder" | "branch" | "merging" | "behind";
export function fixBlock(pull: Pick<PullDetail, "rules" | "files" | "files_total" | "from_fork" | "here" | "head_sha">, { taker, local }: { readonly taker: NonNullable<PullFixes["taker"]>; readonly local: PullFixes["local"] }): FixBlock | null {
  if (pull.rules.length) return "rules";
  // GitHub gives the first hundred: the rules may be among those that were not read.
  if (pull.files.length < pull.files_total) return "unread";
  if (pull.from_fork) return "fork";
  if (taker.problem !== null) return "taker";
  if (!taker.here) return "folder";
  if (!pull.here) return "branch";
  if (local.merging) return "merging";
  return local.head === pull.head_sha || local.upstream === pull.head_sha && local.behind === 0 ? null : "behind";
}
