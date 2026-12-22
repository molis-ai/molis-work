import { realpath, stat } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";

/**
 * What a person can keep about a command beyond the exact one, and which commands the efficient workspace may let onto the network
 * (115-2). Both are read from the command plan the runtime published: a program and its separate arguments, never a shell string, a
 * script's name or the model's words.
 */

/** The parts of a published command plan a rule is bound to. */
export interface CommandPlanFacts {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly envAllowlist: readonly string[];
  readonly background?: boolean;
  readonly outlivesRun?: boolean;
  readonly workspacePath?: string;
}

/** The one argument that may change: a file under `directory` (relative to the workspace, `/`-separated) whose name ends in `suffix`. */
export interface CommandFileSlot { readonly argument: number; readonly directory: string; readonly suffix: string }

/** One rule that covers this command with another file in place of the one it names. */
export interface CommandFileRule { readonly capability: string; readonly slot: CommandFileSlot }

/** The one argument that names a file of the workspace, by its real place in it. */
export interface CommandFile { readonly argument: number; readonly path: string }

/**
 * The file a command names, when exactly one of its arguments names an existing file and that file really lies in the workspace, below its
 * root. Two files, a file elsewhere (through `..` or a link too) or one at the root leave nothing that could safely change.
 */
export async function commandFile(command: Pick<CommandPlanFacts, "argv" | "cwd" | "workspacePath">): Promise<CommandFile | undefined> {
  if (!command.workspacePath) return undefined;
  const root = await realpath(command.workspacePath).catch(() => undefined);
  if (!root) return undefined;
  let found: { argument: number; real: string } | undefined;
  for (const [argument, value] of command.argv.entries()) {
    if (!value || value.startsWith("-") || value.includes("\0")) continue;
    const real = await realpath(resolve(root, command.cwd, value)).catch(() => undefined);
    if (!real || !(await stat(real).catch(() => undefined))?.isFile()) continue;
    if (found) return undefined;
    found = { argument, real };
  }
  if (!found) return undefined;
  const inside = relative(root, found.real);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return undefined;
  const path = inside.split(sep).join("/");
  return path.includes("/") ? { argument: found.argument, path } : undefined;
}

/** `.test.js` of `signup.test.js`, `.js` of `signup.js`; nothing for a name without an extension. */
function fileSuffix(name: string): string | undefined {
  const parts = name.split(".");
  if (parts.length < 2 || !parts.at(-1)) return undefined;
  const last = `.${parts.at(-1)}`;
  return parts.length > 2 && parts.at(-2) ? `.${parts.at(-2)}${last}` : last;
}

const slotRule = (command: CommandPlanFacts, slot: CommandFileSlot): CommandFileRule => ({ slot, capability: capability.exec(`cmd:files:${sha256Json([
  command.executable, command.argv.map((value, index) => index === slot.argument ? { directory: slot.directory, suffix: slot.suffix } : value),
  command.cwd, command.workspacePath ?? null, command.envAllowlist, command.background === true, command.outlivesRun === true,
]).slice(0, 32)}`) });

/**
 * The rules that would cover this command with its file: the folder the file is in first (the one a card offers), then each folder above it,
 * as a rule kept for a wider folder covers the files below. The workspace, its working directory, the environment names, the way it is
 * started and every other argument stay fixed. The time limit is the runtime's, not something the person agrees to, so it is not part of a rule.
 */
export function commandFileRules(command: CommandPlanFacts, file: CommandFile | undefined): readonly CommandFileRule[] {
  const suffix = file && fileSuffix(posix.basename(file.path));
  if (!file || !suffix) return [];
  const rules: CommandFileRule[] = [];
  for (let directory = posix.dirname(file.path); directory !== "."; directory = posix.dirname(directory)) {
    rules.push(slotRule(command, { argument: file.argument, directory, suffix }));
  }
  return rules;
}

/**
 * The options that may stand before each program's subcommand: `value` ones take the next argument whatever it is, `flags` take none. Anything
 * else before the subcommand, `--name=value` included, is asked: a value read as the subcommand would let a publish through.
 */
const LEADING: Readonly<Record<string, { readonly value?: readonly string[]; readonly flags?: readonly string[] }>> = {
  npm: { value: ["--prefix", "--workspace", "-w"], flags: ["--workspaces", "--silent"] },
  pnpm: { value: ["--filter", "-F", "--dir", "-C"], flags: ["--workspace-root", "-w", "--recursive", "-r"] },
  yarn: { value: ["--cwd"] },
  uv: { value: ["--directory", "--project"] },
  poetry: { value: ["--directory", "-C", "--project", "-P"] },
};

/** Package managers' own commands that fetch what a project declares or is asked to add; none of them uploads, signs in or publishes. */
const DOWNLOADS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  npm: [["install"], ["i"], ["ci"], ["add"]],
  pnpm: [["install"], ["i"], ["add"], ["fetch"]],
  yarn: [["install"], ["add"]],
  bun: [["install"], ["i"], ["add"]],
  pip: [["install"], ["download"]],
  pip3: [["install"], ["download"]],
  python: [["-m", "pip", "install"], ["-m", "pip", "download"]],
  python3: [["-m", "pip", "install"], ["-m", "pip", "download"]],
  uv: [["sync"], ["add"], ["lock"], ["pip", "install"]],
  poetry: [["install"], ["add"], ["lock"]],
  cargo: [["fetch"], ["add"], ["update"]],
  go: [["get"], ["mod", "download"], ["mod", "tidy"]],
};

/**
 * Whether a command only downloads dependencies: a package manager run by its bare name, with one of its download subcommands, asking for the
 * network and no path. The efficient workspace answers it (user 2026-12-21, S-22); it then reaches only the package sources the Host lists,
 * from inside the sandbox. Every other networked command is asked, a push, a publish or a sign-in with the same program included.
 */
export function downloadsDependencies(command: Pick<CommandPlanFacts, "executable" | "argv">, grants: unknown): boolean {
  if (typeof grants !== "object" || grants === null || (grants as { network?: unknown }).network !== true) return false;
  const paths = (grants as { paths?: unknown }).paths;
  if (paths !== undefined && !(Array.isArray(paths) && paths.length === 0)) return false;
  const forms = Object.hasOwn(DOWNLOADS, command.executable) ? DOWNLOADS[command.executable]! : undefined;
  if (!forms) return false;
  const { value = [], flags = [] } = Object.hasOwn(LEADING, command.executable) ? LEADING[command.executable]! : {};
  let at = 0;
  for (let option = command.argv[at]; option !== undefined; option = command.argv[at]) {
    if (flags.includes(option)) at += 1;
    // A value that looks like an option is one: the program would read it so, and leave this option without a value.
    else if (value.includes(option) && command.argv[at + 1]?.startsWith("-") === false) at += 2;
    else break;
  }
  return forms.some(form => form.every((word, index) => command.argv[at + index] === word));
}
