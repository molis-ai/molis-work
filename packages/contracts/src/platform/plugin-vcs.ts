/**
 * The platform's restricted version-control executor (batch 109-2, `specs/unified-partition-plugins/git-plugin-contract-design.md` §2(a),
 * S-git-plugin-command-scope). A plugin the Host runs itself, whose Manifest declares `vcs` and the permission `vcs:run`, may run the programs
 * it declares through this service and through nothing else: the plugin hands an argv, never a shell line, and the platform checks every
 * argument against its allow-list for the program, subcommand and mode, builds the environment and the configuration itself, confines the
 * working directory, and binds each run to the running call.
 *
 * Reading runs inside the plugin's own action; writing runs only inside the execution of a person-approved review, where the platform hands
 * the plugin a `PluginVcsWriteClient` (`PluginReviewsClient.prepare`). No signal or `beforeEffect` is taken from the plugin: the platform
 * reads both from the call it binds the run to.
 */

/** The Manifest permission that makes the platform build `services.vcs`. */
export const PLUGIN_VCS_PERMISSION = "vcs:run";

/** The programs the executor knows. A Manifest names the ones it runs; anything else is refused when the Manifest is read. */
export const PLUGIN_VCS_PROGRAMS = ["git"] as const;
export type PluginVcsProgram = (typeof PLUGIN_VCS_PROGRAMS)[number];

/** Manifest `vcs`: which of the executor's programs this plugin runs. */
export interface PluginVcsDeclaration {
  readonly programs: readonly PluginVcsProgram[];
}

/** A finished run inside the frozen place of an agent run, resolved by the platform (never a directory the plugin names). */
export interface PluginVcsSourceRun {
  readonly session_id: string;
  readonly run_id: string;
  readonly subagent_id?: string;
}

/**
 * Where a run happens. The platform resolves every form itself and checks it again before each process starts:
 * - `{ workspace_id }`: a project directory from the directory library, verified real path and state `ok`; writes only in the output one;
 * - `{ workspace_id, derived }`: a derived directory this installation allocated under that output (`allocate`);
 * - `{ source_run }`: reading only, the frozen place of a finished run, after the same checks as a review's `source_run`.
 */
export type PluginVcsDirectory =
  | { readonly workspace_id: string; readonly derived?: string; readonly source_run?: never }
  | { readonly source_run: PluginVcsSourceRun; readonly workspace_id?: never; readonly derived?: never };

/**
 * Configuration the plugin may ask for by name; it never supplies configuration itself. The platform passes each through `GIT_CONFIG_*`,
 * so the programs' own nested git calls carry it too. Reading always carries `no-hooks` and `no-content-filters`.
 */
export type PluginVcsPreset =
  | "no-hooks"
  | "no-content-filters"
  /** Push through an alias the platform builds from the repository's own configuration of this remote; `ls-remote` asks only through it. */
  | { readonly pinned_push_remote: string };

export interface PluginVcsIdentity { readonly name: string; readonly email: string }

/** A key the person's ssh-agent holds, as `ssh-add -L` lists it: the public half and the name it was added under. No key file is read. */
export interface PluginVcsSigningKey {
  readonly public_key: string;
  readonly name: string;
  /** `SHA256:…`, as `ssh-keygen -l` and GitHub show it: two keys may carry one name. */
  readonly fingerprint: string;
}
/** `git-too-old`: this machine's Git cannot sign with a key of the agent (before 2.35). `no-agent`: no ssh-agent answered. */
export interface PluginVcsSigningKeys {
  readonly keys: readonly PluginVcsSigningKey[];
  readonly missing?: "git-too-old" | "no-agent";
}

/** An index file in this call's scratch area, the only place `GIT_INDEX_FILE` may point. */
export interface PluginVcsScratchIndex {
  readonly scratch_id: string;
  readonly name: string;
}

export interface PluginVcsRunInput {
  readonly program: PluginVcsProgram;
  /** The subcommand first, then its arguments; no global option before the subcommand, no NUL, bounded in count and length. */
  readonly args: readonly string[];
  readonly directory: PluginVcsDirectory;
  /** Text for the program's standard input, for the subcommands the allow-list lets read it (`commit -F -`, `hash-object --stdin`, `update-index -z --index-info`). */
  readonly stdin?: string;
  readonly presets?: readonly PluginVcsPreset[];
  /**
   * The index the run works on in place of the repository's own. `commit` takes one that holds the last commit and, over it, every file of the
   * approved `file-changes` review exactly as the review shows it, and nothing else; what is staged in the repository stays as it is.
   */
  readonly scratch_index?: PluginVcsScratchIndex;
  /** Stream `cat-file blob` or `merge-file -p` stdout to a new file in this call's scratch area instead of returning it in memory. */
  readonly stdout_to?: { readonly scratch_id: string; readonly name: string };
  /** How long to wait for a remote that is asked where a branch is (`ls-remote` only), 1 to 60 seconds; without an answer by then, `vcs.timeout`. */
  readonly timeout_ms?: number;
}

/** What a run answered. A run the platform stopped (time, size, a cancelled call) is a refusal, not a result. */
export interface PluginVcsRunResult {
  readonly exit_code: number;
  readonly stdout: string;
  readonly stdout_utf8_invalid?: true;
  readonly stderr: string;
}

/** This installation's and this call's own temporary area; the platform deletes it when the call ends. Names carry no path. */
export interface PluginVcsScratch {
  readonly scratch_id: string;
  write(name: string, text: string): Promise<void>;
  read(name: string): Promise<string>;
  /** An index file in this area: a copy of the directory's live index, what its last commit holds (`head`), or empty. */
  index(input: { readonly directory: PluginVcsDirectory; readonly from: "live" | "head" | "empty"; readonly name: string }): Promise<PluginVcsScratchIndex>;
}

/** A text file read through the platform from a derived directory or a run's frozen place. */
export interface PluginVcsFile {
  readonly text: string;
  readonly fingerprint: string;
  readonly mode: "100644" | "100755";
}

/** `services.vcs`: reading, inside the plugin's own action. */
export interface PluginVcsClient {
  /** Whether the executor runs on this machine (programs present, recent enough); unavailable reads as "not a repository", never as an error. */
  available(program: PluginVcsProgram): Promise<boolean>;
  run(input: PluginVcsRunInput): Promise<PluginVcsRunResult>;
  scratch(): Promise<PluginVcsScratch>;
  readFile(input: { readonly directory: PluginVcsDirectory; readonly path: string; readonly max_bytes?: number }): Promise<PluginVcsFile>;
  /**
   * Whether `path` is a credential file (C-03), judged by the linked folder's real path with `path` under it: a repository at `~/.ssh`, or
   * `gcloud/x` in one at `~/.config`, shows only there, and a derived directory or a run's place counts as the folder it came from. Ask
   * before reading a file's content through `run`; `readFile` refuses such a file itself.
   */
  isCredentialFile(input: { readonly directory: PluginVcsDirectory; readonly path: string }): Promise<boolean>;
  /**
   * The live index's checksum, to keep with a review document and hand back to `publishIndex`, and whether another Git writer holds its
   * lock (`index.lock`) now: an index being written is no evidence of what it holds.
   */
  indexState(input: { readonly directory: PluginVcsDirectory }): Promise<{ readonly checksum: string | null; readonly locked: boolean }>;
  /** The keys a commit can be signed with now (a review's `commit_as`). */
  signingKeys(): Promise<PluginVcsSigningKeys>;
  /**
   * Who Git would record here as the author and the committer of a new commit: as the person configured them, or `identity` as Git keeps it
   * (it drops some punctuation at the edges of a name). `null` when Git has no name or address for either and would have to make one up.
   */
  commitIdentity(input: { readonly directory: PluginVcsDirectory; readonly identity?: PluginVcsIdentity }): Promise<{ readonly author: PluginVcsIdentity; readonly committer: PluginVcsIdentity } | null>;
}

/** One file of an approved review the platform writes, checked against the review document and the file as it was reviewed. */
export interface PluginVcsReviewedFile {
  readonly path: string;
  /** The file's fingerprint as the review saw it; null for a file that did not exist. */
  readonly before_fingerprint: string | null;
  /** The reviewed text; null deletes the file. */
  readonly after_text: string | null;
  readonly after_mode: "100644" | "100755" | null;
}

/**
 * Handed to a review's `execute` only, for the one execution of one approved review: writing runs, the two reviewed writes, and derived
 * directories. Each call is checked against that execution (still running, not cancelled, the review's directory and paths).
 */
export interface PluginVcsWriteClient extends PluginVcsClient {
  /** Replaces the live index with a scratch index that differs only in the reviewed paths; refused when the live index moved since `expected`. */
  publishIndex(input: { readonly directory: PluginVcsDirectory; readonly scratch_index: PluginVcsScratchIndex; readonly expected: string | null }): Promise<void>;
  writeReviewedFiles(input: { readonly directory: PluginVcsDirectory; readonly files: readonly PluginVcsReviewedFile[] }): Promise<void>;
  /** A derived directory under the review's output directory, in this installation's own namespace; answers the form to run in it. */
  allocate(input: { readonly workspace_id: string; readonly name: string }): Promise<PluginVcsDirectory>;
}
