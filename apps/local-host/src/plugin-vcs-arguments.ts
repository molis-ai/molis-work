import type { PluginVcsProgram } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { vcsErrors } from "./plugin-vcs-errors.js";

/**
 * The argument rules of `services.vcs` (S-git-plugin-command-scope ②③⑥⑦⑧, design §2(a)「参数」). Everything here is decided from the argv
 * alone, in this process, before any program starts: a subcommand of the allow-list for its mode, each option written exactly as listed
 * (no abbreviation, the listed form and arity), no value that starts with `-`, a ref only after `--end-of-options` and a pathspec only after
 * `--`. What needs the repository (the configured remotes, the object format, the allocated derived directories) is left to the executor as
 * named checks in the plan.
 */

export const VCS_GIT_PREFIX: readonly string[] = Object.freeze(["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"]);
export const VCS_LIMITS = Object.freeze({ args: 512, arg: 4096, total: 256 * 1024, stdin: 8 * 1024 * 1024, indexRecords: 2048, indexRecordsPerPath: 4 });
// S-git-plugin-command-scope ②: an attached PR description has its own argument bound.
const GH_PR_BODY_BYTES = 64 * 1024;
export type VcsMode = "read" | "write";

/** Options no subcommand takes, whatever the table says elsewhere: writing files, running programs, reading paths from a file, showing secrets. */
const GLOBAL_REFUSED = ["--output", "-o", "--no-index", "--upload-pack", "--receive-pack", "--exec", "--ext-diff", "--textconv", "--show-signature",
  "--pathspec-from-file", "--stdin", "--source", "--show-token", "-t", "--body-file", "-F", "-R", "--repo", "--template", "-T", "--recover", "--web",
  "-c", "--config-env", "--git-dir", "--work-tree", "--namespace", "-C"];

// ── Names and paths ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `git check-ref-format` (with `--allow-onelevel` when asked), checked here: no git process decides what a name is. */
export function validRefname(name: string, options: { readonly onelevel: boolean }): boolean {
  if (typeof name !== "string" || !name || name.length > 1024 || name === "@" || name.startsWith("-")) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//") || name.endsWith(".")) return false;
  if (name.includes("..") || name.includes("@{")) return false;
  // Control characters, space, DEL and the characters git reserves for revision syntax and globs.
  if (/[\u0000- \u007f~^:?*[\\]/u.test(name)) return false;
  const segments = name.split("/");
  if (!options.onelevel && segments.length < 2) return false;
  return segments.every(segment => segment.length > 0 && !segment.startsWith(".") && !segment.endsWith(".lock"));
}

/** A branch name a write may create or name: a full `refs/heads/<name>` refname, never `HEAD`, never starting with `-`. */
export const validBranchName = (name: string): boolean => typeof name === "string" && name !== "HEAD" && !name.startsWith("-") && validRefname(`refs/heads/${name}`, { onelevel: false });

/** A remote's name as git takes one (`refs/remotes/<name>/x` is a refname); a URL or a path never is one. */
export const validRemoteName = (name: string): boolean => typeof name === "string" && !name.includes("/") && validRefname(`refs/remotes/${name}/x`, { onelevel: false });

const HEX = /^[0-9a-f]{4,64}$/u;
const FULL_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
/** An object a read names: an object id, or a refname, optionally peeled to its commit or tree. */
export function validObjectName(value: string): boolean {
  if (typeof value !== "string") return false;
  const base = value.replace(/\^\{(?:commit|tree)\}$/u, "");
  return HEX.test(base) || validRefname(base, { onelevel: true });
}

/** Characters HFS+ ignores in a name, so `.g‌it` is `.git` there (git's `is_hfs_dotgit`). */
const HFS_IGNORABLE = /[‌-‏‪-‮⁪-⁯﻿]/gu;

/** git's `verify_path` for one segment: `.git` in any case, with HFS ignorable characters, NTFS trailing dots and spaces or streams, and the 8.3 name. */
export function gitSegmentRefused(segment: string): boolean {
  const plain = segment.replace(HFS_IGNORABLE, "").toLowerCase();
  return plain === ".git" || /^\.git[. ]+$/u.test(plain) || plain.startsWith(".git:") || /^git~1[. ]*$/u.test(plain) || plain.startsWith("git~1:");
}

/** A path inside the repository (S-11 and `verify_path`): relative, no `.`, `..` or empty segment, no NUL or backslash, no `.git` segment. */
export function validRepoPath(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > VCS_LIMITS.arg || value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/") || value.startsWith("-") || /^[A-Za-z]:/u.test(value)) return false;
  return value.split("/").every(segment => segment !== "" && segment !== "." && segment !== ".." && !gitSegmentRefused(segment));
}

/** A name in this call's scratch area or a derived directory's name: one plain segment. */
export const SCRATCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
export const DERIVED_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
export const validScratchName = (name: unknown): name is string => typeof name === "string" && SCRATCH_NAME.test(name) && !name.includes("..");

// ── The plan the executor runs ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the arguments ask of the executor beyond the argv itself, checked against the repository before the program starts. */
export interface VcsPlan {
  readonly program: PluginVcsProgram;
  /** The subcommand as the table names it (`config --local`, `pr create`, `--version`), for records: never an argument's content. */
  readonly subcommand: string;
  readonly mode: VcsMode;
  /** The arguments after the program and its fixed prefix: the subcommand first. Positions named below are replaced by the executor. */
  readonly argv: string[];
  readonly stdin: "none" | "text" | "index-info";
  readonly scratchIndex: "forbidden" | "optional" | "required";
  /** A derived directory's name at this argv position, replaced by its real path (`worktree add`, `worktree remove`); `allocated`: made in this execution. */
  readonly derived?: { readonly index: number; readonly name: string; readonly allocated: boolean };
  /** Scratch files at these argv positions (`<scratch_id>/<name>`), replaced by their real paths (`merge-file`). */
  readonly scratchFiles?: ReadonlyArray<{ readonly index: number; readonly scratch_id: string; readonly name: string }>;
  /** The remote a push names at this argv position: a configured remote, or the one a `pinned_push_remote` preset pins (then replaced by its alias). */
  readonly pushRemote?: { readonly index: number; readonly name: string };
  /** A local configuration write, checked against the repository (`branch.<b>.remote` is a configured remote; the origin names the output). */
  readonly configWrite?: { readonly key: string; readonly value: string };
}

interface Opt {
  readonly arity: 0 | 1;
  /** `=`: only `--opt=value`; `space`: the value is the next argument. */
  readonly form?: "=" | "space";
  readonly value?: (value: string) => boolean;
  /** How many times it may appear (default once). */
  readonly repeat?: number;
  /** The one value that may start with `-` (`commit -F -`). */
  readonly dashValue?: string;
  /** The person's own words attached with `=` (`gh pr create --title=- fix`): may start with `-`, its own check still applies. */
  readonly words?: true;
}
type Options = Readonly<Record<string, Opt>>;

interface Parsed {
  readonly switches: Set<string>;
  readonly values: Map<string, string[]>;
  readonly words: string[];
  readonly wordIndex: number[];
  refs: string[] | null;
  readonly refIndex: number[];
  paths: string[] | null;
  readonly pathIndex: number[];
}

const SWITCH: Opt = { arity: 0 };
const eq = (value: (v: string) => boolean): Opt => ({ arity: 1, form: "=", value });
const eqWords = (value: (v: string) => boolean): Opt => ({ arity: 1, form: "=", value, words: true });
const space = (value: (v: string) => boolean, repeat?: number): Opt => ({ arity: 1, form: "space", value, ...(repeat ? { repeat } : {}) });
const oneOf = (...allowed: string[]) => (value: string) => allowed.includes(value);
const plainValue = (limit: number = VCS_LIMITS.arg) => (value: string) => value.length > 0 && value.length <= limit && !value.startsWith("-") && !value.includes("\0");

const refuseOption = (token: string, refused: boolean): never => {
  throw refused ? vcsErrors.option_refused("这个选项不能经平台执行", undefined, { option: optionName(token) })
    : vcsErrors.option_not_allowed("这个选项不在允许的写法里", undefined, { option: optionName(token) });
};
const optionName = (token: string) => token.split("=")[0]!.slice(0, 64);

/** Whether a token not in the table is one of the refused options, an abbreviation of one, or a short one with its value attached (`-ofile`). */
function globallyRefused(token: string): boolean {
  const name = optionName(token);
  return GLOBAL_REFUSED.some(item => item === name || (name.startsWith("--") && name.length > 2 && item.startsWith(name))
    || (!item.startsWith("--") && !name.startsWith("--") && name.startsWith(item)));
}

/**
 * Splits one subcommand's arguments by the table: options (exact names, listed form and arity, values never starting with `-`), words before
 * the markers, refs after `--end-of-options`, paths after `--`. Anything else is refused here.
 */
function parse(args: readonly string[], offset: number, options: Options, allow: { readonly words?: boolean; readonly refs?: boolean; readonly paths?: boolean }): Parsed {
  const parsed: Parsed = { switches: new Set(), values: new Map(), words: [], wordIndex: [], refs: null, refIndex: [], paths: null, pathIndex: [] };
  let state: "options" | "refs" | "paths" = "options";
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!, at = offset + i;
    if (state === "paths") {
      if (!validRepoPath(token)) throw vcsErrors.path_invalid("路径要在仓库里，不能是绝对路径、带 .. 或 .git", undefined, { position: at });
      parsed.paths!.push(token);
      parsed.pathIndex.push(at);
      continue;
    }
    if (token === "--") {
      if (!allow.paths) refuseOption(token, false);
      state = "paths";
      parsed.paths = [];
      continue;
    }
    if (state === "refs") {
      if (token.startsWith("-")) throw vcsErrors.ref_invalid("ref 不能以 - 开头", undefined, { position: at });
      parsed.refs!.push(token);
      parsed.refIndex.push(at);
      continue;
    }
    if (token === "--end-of-options") {
      if (!allow.refs) refuseOption(token, false);
      state = "refs";
      parsed.refs = [];
      continue;
    }
    if (!token.startsWith("-") || token === "-") {
      if (!allow.words || token === "-") throw vcsErrors.value_invalid("这里不收位置参数；ref 写在 --end-of-options 后，路径写在 -- 后", undefined, { position: at });
      if (token.startsWith("/")) throw vcsErrors.path_invalid("不收绝对路径", undefined, { position: at });
      parsed.words.push(token);
      parsed.wordIndex.push(at);
      continue;
    }
    const split = token.indexOf("=");
    const name = token.startsWith("--") && split > 0 ? token.slice(0, split) : token;
    const option = Object.hasOwn(options, name) ? options[name]! : undefined;
    if (!option) refuseOption(token, globallyRefused(token));
    if (option!.arity === 0) {
      if (name !== token) refuseOption(token, false);
      if (parsed.switches.has(name)) refuseOption(token, false);
      parsed.switches.add(name);
      continue;
    }
    let value: string;
    if (option!.form === "=") {
      if (name === token) refuseOption(token, false);
      value = token.slice(split + 1);
    } else {
      if (name !== token || i + 1 >= args.length) refuseOption(token, false);
      value = args[++i]!;
    }
    if (option!.dashValue !== undefined ? value !== option!.dashValue : ((value.startsWith("-") && !option!.words) || !option!.value?.(value))) {
      throw vcsErrors.value_invalid("选项的值不合规", undefined, { option: name });
    }
    const list = parsed.values.get(name) ?? [];
    if (list.length >= (option!.repeat ?? 1)) refuseOption(token, false);
    list.push(value);
    parsed.values.set(name, list);
  }
  return parsed;
}

const refs = (parsed: Parsed) => parsed.refs ?? [];
const requireRefs = (parsed: Parsed, min: number, max: number, check: (value: string) => boolean = validObjectName) => {
  const list = refs(parsed);
  if (list.length < min || list.length > max || !list.every(check)) throw vcsErrors.ref_invalid("ref 的个数或写法不合规");
  return list;
};

/** `--format=` values: no signature placeholder, so reading never asks gpg (S-53). */
const formatValue = (forEachRef: boolean) => (value: string) => {
  if (value.includes("%G") || (forEachRef && value.includes("%(signature"))) throw vcsErrors.format_refused("格式里不能有签名占位符");
  return plainValue()(value);
};

const CONFIG_REGEXPS = ["^filter\\..*\\.(clean|process|required)$", "^filter\\..*\\.(clean|smudge|process)$"];
const BRANCH_KEY = /^branch\.(.+)\.(remote|merge|molisWorkOrigin)$/u;
const REMOTE_KEY = /^remote\.(.+)\.(url|pushurl|fetch)$/u;
function readableConfigKey(key: string): boolean {
  if (key === "core.filemode" || key === "core.autocrlf") return true;
  const remote = REMOTE_KEY.exec(key);
  if (remote) return validRemoteName(remote[1]!);
  const branch = BRANCH_KEY.exec(key);
  return !!branch && validBranchName(branch[1]!);
}

const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::\d{1,5})?$/u;
const PUSH_REFSPEC = /^(?:[0-9a-f]{40}|[0-9a-f]{64}):refs\/heads\/(.+)$/u;
const ATTRIBUTES = ["filter", "text", "eol", "working-tree-encoding"];

/** A scratch file argument of `merge-file`: `<scratch_id>/<name>`. */
const SCRATCH_REF = /^([a-z0-9]{8,64})\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/u;

function git(args: readonly string[], mode: VcsMode, hasScratchIndex: boolean): VcsPlan {
  const [sub, ...rest] = args;
  const plan = (subcommand: string, planMode: VcsMode, extra: Partial<VcsPlan> = {}, argv: string[] = [...args]): VcsPlan =>
    ({ program: "git", subcommand, mode: planMode, argv, stdin: "none", scratchIndex: "forbidden", ...extra });
  const write = (subcommand: string) => { if (mode !== "write") throw vcsErrors.call_unbound(`git ${subcommand} 只在审查执行里可用`); };
  switch (sub) {
    case "rev-parse": {
      const p = parse(rest, 1, { "--verify": SWITCH, "-q": SWITCH, "--show-toplevel": SWITCH, "--abbrev-ref": SWITCH, "--show-object-format": SWITCH,
        "--git-path": space(oneOf("index")) }, { refs: true });
      requireRefs(p, 0, 1);
      return plan("rev-parse", "read");
    }
    case "cat-file": {
      const p = parse(rest, 1, { "-e": SWITCH, "-s": SWITCH }, { words: true, refs: true });
      const kinds = [p.switches.has("-e"), p.switches.has("-s"), p.words.length > 0].filter(Boolean).length;
      if (kinds !== 1 || p.words.some(word => word !== "blob") || p.words.length > 1) throw vcsErrors.value_invalid("cat-file 只认 -e、-s 或类型 blob 其中之一");
      requireRefs(p, 1, 1);
      return plan("cat-file", "read");
    }
    case "ls-files": {
      parse(rest, 1, { "--cached": SWITCH, "--others": SWITCH, "--exclude-standard": SWITCH, "--stage": SWITCH, "-z": SWITCH }, { paths: true });
      return plan("ls-files", "read", { scratchIndex: "optional" });
    }
    case "ls-tree": {
      const p = parse(rest, 1, { "-z": SWITCH }, { refs: true, paths: true });
      requireRefs(p, 1, 1);
      return plan("ls-tree", "read");
    }
    case "status": {
      parse(rest, 1, { "-z": SWITCH, "--branch": SWITCH, "--porcelain": eq(oneOf("v1")), "--untracked-files": eq(oneOf("all", "no")),
        "--ignored": eq(oneOf("matching")), "--ignore-submodules": eq(oneOf("dirty")) }, {});
      return plan("status", "read");
    }
    case "diff": {
      const p = parse(rest, 1, { "--cached": SWITCH, "--raw": SWITCH, "--no-abbrev": SWITCH, "-z": SWITCH, "--name-status": SWITCH, "--no-renames": SWITCH,
        "--no-ext-diff": SWITCH, "--no-textconv": SWITCH, "--ignore-submodules": eq(oneOf("dirty")) }, { refs: true, paths: true });
      requireRefs(p, 0, 2);
      // External diff programs and textconv filters never run for a read: forced, before any marker.
      const forced = ["--no-ext-diff", "--no-textconv"].filter(flag => !p.switches.has(flag));
      return plan("diff", "read", { scratchIndex: "optional" }, ["diff", ...forced, ...rest]);
    }
    case "log": {
      const p = parse(rest, 1, { "-1": SWITCH, "--format": eq(formatValue(false)), "--no-show-signature": SWITCH }, { refs: true });
      requireRefs(p, 0, 1);
      const forced = p.switches.has("--no-show-signature") ? [] : ["--no-show-signature"];
      return plan("log", "read", {}, ["log", ...forced, ...rest]);
    }
    case "for-each-ref": {
      const p = parse(rest, 1, { "--format": eq(formatValue(true)) }, { words: true });
      if (p.words.length > 1 || p.words.some(word => word !== "refs/heads")) throw vcsErrors.value_invalid("for-each-ref 只列 refs/heads");
      return plan("for-each-ref", "read");
    }
    case "config": {
      const p = parse(rest, 1, { "--get": SWITCH, "--get-all": SWITCH, "--get-regexp": SWITCH, "--bool": SWITCH, "--null": SWITCH, "--name-only": SWITCH,
        "--local": SWITCH }, { words: true });
      const getters = ["--get", "--get-all", "--get-regexp"].filter(flag => p.switches.has(flag));
      if (getters.length === 0) {
        // Writing one key of the branch's own settings, in the repository's own file, with the value checked against the repository.
        write("config --local");
        if (!p.switches.has("--local") || p.switches.size !== 1 || p.words.length !== 2) throw vcsErrors.config_refused("只能写 --local 的一个键和它的值");
        const [key, value] = p.words as [string, string];
        const branch = BRANCH_KEY.exec(key);
        if (!branch || !validBranchName(branch[1]!)) throw vcsErrors.config_refused("只能写这个分支的 remote、merge 或来源记录");
        if (branch[2] === "merge" && !(value.startsWith("refs/heads/") && validBranchName(value.slice("refs/heads/".length)))) {
          throw vcsErrors.config_refused("branch.<b>.merge 只能是 refs/heads/<分支名>");
        }
        if (branch[2] === "remote" && !validRemoteName(value)) throw vcsErrors.config_refused("branch.<b>.remote 只能是已配置的远端名");
        return plan("config --local", "write", { configWrite: { key, value } });
      }
      if (getters.length !== 1 || p.words.length !== 1) throw vcsErrors.config_refused("一次只读一个键");
      const word = p.words[0]!;
      if (getters[0] === "--get-regexp" ? !CONFIG_REGEXPS.includes(word) : !readableConfigKey(word)) throw vcsErrors.config_refused("这个键不在可读名单里");
      return plan("config", "read");
    }
    case "check-attr": {
      // `--cached` reads attributes from the index only (no stdin, no tree-ish source), as the content-filter check needs.
      const p = parse(rest, 1, { "-z": SWITCH, "--cached": SWITCH }, { words: true, paths: true });
      if (!p.words.length || !p.words.every(word => ATTRIBUTES.includes(word)) || !p.paths?.length) throw vcsErrors.value_invalid("check-attr 只查 filter、text、eol、working-tree-encoding，路径写在 -- 后");
      return plan("check-attr", "read");
    }
    case "symbolic-ref": {
      const p = parse(rest, 1, { "-q": SWITCH }, { words: true });
      if (p.words.length !== 1 || p.words[0] !== "HEAD") throw vcsErrors.ref_invalid("symbolic-ref 只读 HEAD");
      return plan("symbolic-ref", "read");
    }
    case "name-rev": {
      const p = parse(rest, 1, { "--name-only": SWITCH, "--no-undefined": SWITCH }, { refs: true });
      requireRefs(p, 1, 1);
      return plan("name-rev", "read");
    }
    case "check-ref-format": {
      const p = parse(rest, 1, { "--branch": SWITCH }, { words: true });
      if (p.words.length !== 1) throw vcsErrors.value_invalid("check-ref-format 只查一个名字");
      return plan("check-ref-format", "read");
    }
    case "remote": {
      if (rest.length === 0) return plan("remote", "read");
      const p = parse(rest, 1, { "--push": SWITCH, "--all": SWITCH }, { words: true, paths: true });
      // `parse` checked the remote's name as a path; a remote's name is narrower.
      if (p.words.length !== 1 || p.words[0] !== "get-url" || p.paths?.length !== 1 || !validRemoteName(p.paths[0]!)) throw vcsErrors.remote_refused("remote 只认 get-url 加 -- 远端名");
      return plan("remote get-url", "read");
    }
    case "worktree": {
      if (rest[0] === "list") {
        parse(rest.slice(1), 2, { "--porcelain": SWITCH, "-z": SWITCH }, {});
        return plan("worktree list", "read");
      }
      if (rest[0] === "add") {
        write("worktree add");
        const p = parse(rest.slice(1), 2, { "-b": space(validBranchName) }, { words: true });
        const [name, commit] = p.words;
        if (!p.values.has("-b") || p.words.length !== 2 || !DERIVED_NAME.test(name!) || !FULL_OID.test(commit!)) {
          throw vcsErrors.value_invalid("worktree add 只认 -b <分支> <派生目录名> <提交>");
        }
        return plan("worktree add", "write", { derived: { index: p.wordIndex[0]!, name: name!, allocated: true } });
      }
      if (rest[0] === "remove") {
        write("worktree remove");
        const force = rest[1] === "--force", separator = force ? 2 : 1;
        if (rest.length !== separator + 2 || rest[separator] !== "--" || !DERIVED_NAME.test(rest[separator + 1]!)) throw vcsErrors.value_invalid("worktree remove 只认 [--force] -- <派生目录名>");
        return plan("worktree remove", "write", { derived: { index: separator + 2, name: rest[separator + 1]!, allocated: false } });
      }
      throw vcsErrors.subcommand_not_allowed("worktree 只开放 list、add、remove");
    }
    case "hash-object": {
      const p = parse(rest, 1, { "--stdin": SWITCH, "-w": SWITCH, "--path": eq(validRepoPath) }, {});
      if (!p.switches.has("--stdin")) throw vcsErrors.value_invalid("hash-object 只从标准输入读内容");
      if (p.switches.has("-w")) {
        write("hash-object -w");
        if (p.values.has("--path") || !hasScratchIndex) throw vcsErrors.scratch_invalid("hash-object -w 只在带 scratch_index 时可用");
        return plan("hash-object -w", "write", { stdin: "text", scratchIndex: "required" });
      }
      return plan("hash-object", "read", { stdin: "text" });
    }
    case "read-tree": {
      write("read-tree");
      parse(rest, 1, { "--empty": SWITCH }, {});
      if (rest.length !== 1) throw vcsErrors.value_invalid("read-tree 只认 --empty");
      return plan("read-tree", "write", { scratchIndex: "required" });
    }
    case "update-index": {
      write("update-index");
      const p = parse(rest, 1, { "-q": SWITCH, "--unmerged": SWITCH, "--ignore-missing": SWITCH, "--ignore-submodules": SWITCH, "--refresh": SWITCH,
        "-z": SWITCH, "--index-info": SWITCH }, {});
      const refresh = ["-q", "--unmerged", "--ignore-missing", "--ignore-submodules", "--refresh"];
      if (p.switches.has("--index-info")) {
        if (!p.switches.has("-z") || p.switches.size !== 2) throw vcsErrors.index_info_invalid("--index-info 只认 -z 写法");
        return plan("update-index --index-info", "write", { stdin: "index-info", scratchIndex: "required" });
      }
      if (p.switches.size !== refresh.length || !refresh.every(flag => p.switches.has(flag))) throw vcsErrors.value_invalid("update-index 只认刷新或 -z --index-info");
      return plan("update-index --refresh", "write", { scratchIndex: "required" });
    }
    case "merge-file": {
      const p = parse(rest, 1, { "-p": SWITCH, "--diff3": SWITCH, "-L": space(plainValue(256), 3) }, { words: true });
      if (!p.switches.has("-p") || p.words.length !== 3) throw vcsErrors.value_invalid("merge-file 必须带 -p，三个文件都在 scratch 里");
      const scratchFiles = p.words.map((word, i) => {
        const match = SCRATCH_REF.exec(word);
        if (!match) throw vcsErrors.scratch_invalid("merge-file 的文件只认 <scratch_id>/<名字>");
        return { index: p.wordIndex[i]!, scratch_id: match[1]!, name: match[2]! };
      });
      return plan("merge-file", "read", { scratchFiles });
    }
    case "commit": {
      write("commit");
      // `--cleanup=verbatim` and only that mode: git then keeps the message as the person wrote it (decision 91). It changes how git
      // treats the message text alone, no file, program or network.
      const p = parse(rest, 1, { "-F": { arity: 1, form: "space", dashValue: "-" }, "--cleanup": eq(value => value === "verbatim") }, {});
      if (!p.values.has("-F")) throw vcsErrors.value_invalid("commit 只认 -F -（可带 --cleanup=verbatim），提交说明从标准输入读");
      return plan("commit", "write", { stdin: "text" });
    }
    case "switch": {
      write("switch");
      const p = parse(rest, 1, { "--create": eq(validBranchName) }, { refs: true });
      const created = p.values.has("--create");
      if (created ? p.refs !== null : refs(p).length !== 1 || !validBranchName(refs(p)[0]!)) throw vcsErrors.ref_invalid("switch 只认 --create=<分支> 或 --end-of-options <已有分支>");
      return plan("switch", "write");
    }
    case "merge": {
      write("merge");
      const p = parse(rest, 1, { "--no-edit": SWITCH, "--abort": SWITCH }, { refs: true });
      if (p.switches.has("--abort")) {
        if (p.switches.size !== 1 || p.refs !== null) throw vcsErrors.value_invalid("merge --abort 不带别的参数");
        return plan("merge --abort", "write");
      }
      requireRefs(p, 1, 1);
      return plan("merge", "write");
    }
    case "pull": {
      write("pull");
      parse(rest, 1, { "--no-rebase": SWITCH, "--no-edit": SWITCH }, {});
      return plan("pull", "write");
    }
    case "push": {
      write("push");
      const p = parse(rest, 1, { "--no-force": SWITCH, "--no-follow-tags": SWITCH, "--recurse-submodules": eq(oneOf("no")) }, { refs: true });
      const [remote, refspec] = refs(p);
      if (refs(p).length !== 2 || !validRemoteName(remote!)) throw vcsErrors.remote_refused("push 只推到已配置的远端名，不收 URL");
      const target = PUSH_REFSPEC.exec(refspec!);
      if (!target || !validBranchName(target[1]!)) throw vcsErrors.ref_invalid("push 只认 <提交>:refs/heads/<分支>，不带 +");
      return plan("push", "write", { pushRemote: { index: p.refIndex[0]!, name: remote! } });
    }
    case "branch":
    case "apply":
      throw vcsErrors.subcommand_not_allowed(`git ${sub} 不开放`);
    default:
      if (typeof sub === "string" && sub.startsWith("-")) throw vcsErrors.option_refused("子命令前不能带全局选项", undefined, { option: optionName(sub) });
      throw vcsErrors.subcommand_not_allowed("这个子命令不在允许名单里");
  }
}

function gh(args: readonly string[], mode: VcsMode): VcsPlan {
  const plan = (subcommand: string, planMode: VcsMode): VcsPlan => ({ program: "gh", subcommand, mode: planMode, argv: [...args], stdin: "none", scratchIndex: "forbidden" });
  if (args.length === 1 && args[0] === "--version") return plan("--version", "read");
  if (args[0] === "auth" && args[1] === "status") {
    parse(args.slice(2), 2, { "--hostname": eq(value => HOSTNAME.test(value)) }, {});
    return plan("auth status", "read");
  }
  if (args[0] === "pr" && args[1] === "create") {
    if (mode !== "write") throw vcsErrors.call_unbound("gh pr create 只在审查执行里可用");
    // The title and the description are the person's words, attached with `=`: gh reads `--title=- fix` as the title, never as an option,
    // so they may start with `-` (a description often opens with a list item). A pull request may have no description: `--body=` is how gh
    // is told so without prompting (GH_PROMPT_DISABLED).
    const words = (limit: number) => (value: string) => value.length <= limit && !value.includes("\0");
    parse(args.slice(2), 2, { "--base": eq(plainValue(256)), "--head": eq(plainValue(256)), "--title": eqWords(value => value.length > 0 && words(1024)(value)),
      "--body": eqWords(value => {
        if (Buffer.byteLength(value) > GH_PR_BODY_BYTES) throw vcsErrors.args_too_large(`PR 说明作为命令行参数不能超过 ${GH_PR_BODY_BYTES / 1024} KiB`, undefined, { option: "--body", max_bytes: GH_PR_BODY_BYTES });
        return true;
      }),
      "--draft": SWITCH }, {});
    return plan("pr create", "write");
  }
  if (typeof args[0] === "string" && args[0].startsWith("-")) throw vcsErrors.option_refused("子命令前不能带全局选项", undefined, { option: optionName(args[0]) });
  throw vcsErrors.subcommand_not_allowed("这个子命令不在允许名单里");
}

/**
 * The plan for one run, or a refusal. `mode` is what the client allows: a read client only reads; a review's execution may also write.
 * Nothing in the input is used after this returns except through the plan, and the plan holds copies.
 */
export function planVcsRun(input: { readonly program: unknown; readonly args: unknown; readonly stdin?: unknown; readonly hasScratchIndex: boolean; readonly reviewedBlob?: boolean }, mode: VcsMode,
  programs: ReadonlySet<PluginVcsProgram>): VcsPlan {
  const { program } = input;
  if (program !== "git" && program !== "gh") throw vcsErrors.program_not_allowed("只能运行 git 或 gh");
  if (!programs.has(program)) throw vcsErrors.program_not_allowed("这个程序不在插件声明的 vcs.programs 里");
  const args = argvCopy(program, input.args);
  if (args.length === 0) throw vcsErrors.subcommand_not_allowed("缺少子命令");
  const plan = program === "git" ? git(args, mode, input.hasScratchIndex) : gh(args, mode);
  if (input.stdin !== undefined) {
    if (plan.stdin === "none") throw vcsErrors.stdin_invalid("这个子命令不读标准输入");
    if (typeof input.stdin !== "string") throw vcsErrors.stdin_invalid("标准输入须是文本");
    const approvedHash = input.reviewedBlob && (plan.subcommand === "hash-object" || plan.subcommand === "hash-object -w");
    if (input.stdin.length > VCS_LIMITS.stdin && !approvedHash) throw vcsErrors.stdin_invalid("这条命令的标准输入超出宿主缓冲容量");
  } else if (plan.stdin !== "none") throw vcsErrors.stdin_invalid("这个子命令要从标准输入读内容");
  if (plan.scratchIndex === "required" && !input.hasScratchIndex) throw vcsErrors.scratch_invalid("这个子命令只在带 scratch_index 时可用");
  if (plan.scratchIndex === "forbidden" && input.hasScratchIndex) throw vcsErrors.scratch_invalid("这个子命令不用 scratch_index");
  return plan;
}

/** Read once, by index, into a plain array of bounded strings: that copy is what is checked and what runs. */
function argvCopy(program: PluginVcsProgram, value: unknown): string[] {
  if (!Array.isArray(value)) throw vcsErrors.value_invalid("参数要是字符串数组");
  const length: unknown = value.length;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > VCS_LIMITS.args) throw vcsErrors.args_too_large("参数太多");
  const list: string[] = [];
  let total = 0;
  for (let index = 0; index < length; index++) {
    const item: unknown = value[index];
    if (typeof item !== "string" || item.includes("\0")) throw vcsErrors.value_invalid("参数要是不含 NUL 的字符串", undefined, { position: index });
    // The reviewed PR description has its own bound in gh(); every argument still counts toward the total.
    const prBody = program === "gh" && list[0] === "pr" && list[1] === "create" && item.startsWith("--body=");
    if (!prBody && item.length > VCS_LIMITS.arg) throw vcsErrors.args_too_large("参数太长", undefined, { position: index });
    total += prBody ? Buffer.byteLength(item) : item.length;
    if (total > VCS_LIMITS.total) throw vcsErrors.args_too_large("参数总长超过上限");
    list.push(item);
  }
  return list;
}

/** One record of `update-index -z --index-info`, as git reads it. */
export interface VcsIndexRecord { readonly mode: "0" | "100644" | "100755"; readonly oid: string; readonly stage: number; readonly path: string }

/**
 * Parses and checks `--index-info` input (S-git-plugin-command-scope ⑥, S-11): NUL-terminated records in one of git's three forms, mode 0,
 * 100644 or 100755, an object id of the repository's length (all zeros allowed for mode 0), stage 0–3, a path the review names, at most
 * four records a path and 2,048 in all.
 */
export function checkIndexInfo(text: string, oidLength: 40 | 64, reviewed: ReadonlySet<string>): VcsIndexRecord[] {
  if (!text.endsWith("\0")) throw vcsErrors.index_info_invalid("--index-info 的每条记录以 NUL 结尾");
  const raw = text.slice(0, -1).split("\0");
  if (raw.length > VCS_LIMITS.indexRecords) throw vcsErrors.index_info_invalid("--index-info 的记录太多");
  const perPath = new Map<string, number>();
  const oid = new RegExp(`^[0-9a-f]{${oidLength}}$`, "u");
  return raw.map((record, position) => {
    const match = /^(\d+) (?:(blob) )?([0-9a-f]+)(?: ([0-3]))?\t([\s\S]+)$/u.exec(record);
    if (!match || (match[2] !== undefined && match[4] !== undefined)) throw vcsErrors.index_info_invalid("--index-info 的记录格式不对", undefined, { position });
    const mode = match[1]!, id = match[3]!, stage = match[4], path = match[5]!;
    if (mode !== "0" && mode !== "100644" && mode !== "100755") throw vcsErrors.index_info_invalid("--index-info 只认模式 0、100644、100755", undefined, { position });
    if (!oid.test(id)) throw vcsErrors.index_info_invalid("对象名长度与仓库的对象格式不符", undefined, { position });
    if (!validRepoPath(path)) throw vcsErrors.path_invalid("--index-info 的路径不合规", undefined, { position });
    if (!reviewed.has(path)) throw vcsErrors.outside_review("--index-info 的路径不在审查里", undefined, { position });
    const count = (perPath.get(path) ?? 0) + 1;
    if (count > VCS_LIMITS.indexRecordsPerPath) throw vcsErrors.index_info_invalid("同一路径的记录太多", undefined, { position });
    perPath.set(path, count);
    return { mode, oid: id, stage: stage === undefined ? 0 : Number(stage), path };
  });
}
