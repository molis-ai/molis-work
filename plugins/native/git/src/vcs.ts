import type { PluginVcsClient, PluginVcsDirectory, PluginVcsPreset, PluginVcsRunInput, PluginVcsScratchIndex } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { gitErrors } from "./errors.js";

/**
 * Git runs only through the platform's restricted executor (`services.vcs`, batch 109-2): an argv that starts with the subcommand, in a
 * directory form the platform resolves and checks itself. The platform adds the fixed prefix, the environment and the configuration;
 * Git asks for presets by name and never builds configuration of its own. Nothing here imports `node:child_process` or `node:fs`.
 */

/** What a run that answered with a non-zero exit said, kept for the caller to read (merge-file counts conflicts this way). */
export interface GitRunFailure {
  readonly exit_code: number;
  readonly stdout: string;
  readonly stderr: string;
}

// Held beside the error, not in its details: details reach whoever called the action, and a program's output stays with Git.
const runFailures = new WeakMap<object, GitRunFailure>();

/** A run that answered with a non-zero exit (`git.run_failed`), its message the last lines the program wrote to stderr. */
export function gitRunFailed(failure: GitRunFailure): Error {
  const error = gitErrors.run_failed(failure.stderr.trim().split("\n").filter(Boolean).slice(-6).join("\n") || "命令没有成功");
  runFailures.set(error, failure);
  return error;
}

/** What the program said, when `error` is a run that answered with a non-zero exit. */
export function runFailure(error: unknown): GitRunFailure | undefined {
  return error !== null && typeof error === "object" ? runFailures.get(error) : undefined;
}

export interface GitRunOptions {
  readonly stdin?: string;
  readonly presets?: readonly PluginVcsPreset[];
  readonly scratch_index?: PluginVcsScratchIndex;
  readonly stdout_to?: PluginVcsRunInput["stdout_to"];
  readonly program?: PluginVcsRunInput["program"];
}

/** One run's standard output; a non-zero exit throws `git.run_failed` (`gitRunFailed`), a platform refusal its own `ActionError`. */
export async function runGit(vcs: PluginVcsClient, directory: PluginVcsDirectory, args: readonly string[], options: GitRunOptions = {}): Promise<string> {
  const result = await vcs.run({ program: options.program ?? "git", args, directory,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.presets ? { presets: options.presets } : {}),
    ...(options.scratch_index ? { scratch_index: options.scratch_index } : {}),
    ...(options.stdout_to ? { stdout_to: options.stdout_to } : {}) });
  if (result.exit_code !== 0) throw gitRunFailed(result);
  return result.stdout;
}

/** A run's output, or null when the program answered "no" (a missing config key, an unborn HEAD) with this exit code. */
export async function optionalGit(vcs: PluginVcsClient, directory: PluginVcsDirectory, args: readonly string[], noCode: number, options: GitRunOptions = {}): Promise<string | null> {
  try { return await runGit(vcs, directory, args, options); }
  catch (error) {
    if (runFailure(error)?.exit_code === noCode) return null;
    throw error;
  }
}

/** Whether a failure says the folder is no repository (or the executor does not run here): the calm "not a repository" answer. */
export function notRepository(error: unknown): boolean {
  const run = runFailure(error);
  // Git shares the same exit code across fatal errors. Its stderr identifies the non-repository case.
  if (run) return /not a git repository/i.test(run.stderr);
  const code = (error as { code?: unknown } | null)?.code;
  // `vcs.parent_repository`: the folder sits inside another repository; for this folder that is still no repository of its own.
  return code === "vcs.unavailable" || code === "vcs.not_a_repository" || code === "vcs.parent_repository";
}

/** A refusal of the executor itself (the directory, an argument, the call's standing), as opposed to what the program answered. */
export function deniedByPlatform(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("vcs.");
}

/** The project folder a run happens in, as the platform resolves it. */
export const folder = (workspace_id: string): PluginVcsDirectory => ({ workspace_id });

/** What every repository read needs: the executor and the project's folder reads. */
export interface GitReadContext {
  readonly vcs: PluginVcsClient;
  /** `projects.workspace.files.read@1`, as the calling installation. */
  files(query: WorkspaceFileQuery): Promise<WorkspaceFileResult>;
}

/**
 * The argument naming a file of this call's scratch area to a program that takes file paths (`merge-file`). The plugin never knows the
 * real path; the executor puts the file's path at that position for `<scratch_id>/<name>` (`plugin-vcs-arguments.ts`).
 */
export const scratchArgument = (scratch: { readonly scratch_id: string }, name: string) => `${scratch.scratch_id}/${name}`;

/** Text that is a commit or object name: refs Git passes on carry `--end-of-options` before them (S-git-plugin-command-scope). */
export const ref = (name: string): readonly string[] => ["--end-of-options", name];
