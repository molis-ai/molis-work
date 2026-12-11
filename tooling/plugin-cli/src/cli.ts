import { lstat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { browserSiteDeclarations, PLUGIN_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, defineErrorCodes, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDevelopmentResult } from "@molis-ai/molis-work-contracts/platform/tooling";
import type { ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { validatePluginLocaleFiles } from "./validate.js";
import { createPluginProject } from "./create.js";
import { bundlePluginProject, readPluginPackageFile, writePluginPackageFile } from "./package-files.js";
import { BUNDLED_PACK_OPTIONS_FILE, bundleContentProject } from "./pack-bundled.js";

/**
 * The four commands (BLIND-13), each without ceremony: `create` makes the UUID, `dev` keeps its state in a temporary directory and holds
 * every permission the Manifest declares, `pack` checks as it packs (there is no separate `validate`), and `install` takes a source
 * directory or a package and installs it in one step. Those marked `host` run only through the Molis Work app's `molis-work plugin`.
 */
const COMMANDS: readonly { line: string; host?: true }[] = [
  { line: "create <directory> [--name <name>] [--kind app|integration]" },
  { line: "pack <directory> [<output.json>]" },
  { line: "dev <directory> [--state <directory>] [--locale <language>]", host: true },
  { line: "install <directory | package.json> [<project-id>]", host: true },
];

/** Through the app every command reads `molis-work plugin …`; the standalone tool lists its own and names the app's command for the two it cannot run. */
function usage(host: PluginCliHost | undefined): string {
  const lines = (prefix: string, hosted: boolean | undefined) => COMMANDS.filter(command => hosted === undefined || !command.host === !hosted).map(command => `  ${prefix} ${command.line}\n`).join("");
  if (host) return `Usage:\n${lines("molis-work plugin", undefined)}`;
  return `Usage:\n${lines("molis-work-plugin", false)}\nThese two need the Molis Work app's Host; run them with molis-work, not molis-work-plugin:\n${lines("molis-work plugin", true)}`;
}

/** Author notes never fail a command; the terminal shows where each one points so the author can act on it. */
const authorNotes = (notes: readonly ManifestAdvisory[]) =>
  notes.length ? { advisories: notes.map(({ code, file, path }) => ({ code, file, path })) } : {};

/**
 * `host_required`: `dev` and `install` asked of the standalone `molis-work-plugin`, which has no Host to run them in.
 * `development_failed`: a `dev` run that stopped for a reason with no code of its own (the plugin's code threw, say); never a Manifest verdict.
 */
const cliErrors = defineErrorCodes("plugin", {
  host_required: "unavailable",
  development_failed: "internal",
  command_failed: "internal",
});

export interface PluginCliOutput {
  stdout(value: string): void;
  stderr(value: string): void;
}

export interface PluginCliHost {
  /**
   * `state_directory` left out: a new temporary one. `grants` left out: every permission the Manifest declares (install means grant).
   * `locale` is the language the run renders in, one of the plugin's `ui.locales.available`; left out, its default.
   */
  runDevelopment(input: { directory: string; state_directory?: string; grants?: string[]; locale?: string }): Promise<PluginDevelopmentResult>;
  /** Asks the Home's resident Host to install a package (it previews and confirms in one call); answers what the Host answered. */
  install(input: { bundle: PluginPackageBundle; project_id: string }): Promise<Record<string, unknown>>;
}

/** Positional arguments and `--name value` options; an unknown, repeated or valueless option, or too many positionals, is a usage error. */
function readArgs(args: readonly string[], positional: { min: number; max: number }, options: readonly string[]): { positional: string[]; options: Map<string, string> } | null {
  const found: string[] = [], given = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg.startsWith("--")) {
      const name = arg.slice(2), value = args[index + 1];
      if (!options.includes(name) || given.has(name) || value === undefined || value.startsWith("--")) return null;
      given.set(name, value);
      index += 1;
    } else found.push(arg);
  }
  return found.length < positional.min || found.length > positional.max ? null : { positional: found, options: given };
}

const isDirectory = async (path: string) => (await lstat(path).catch(() => null))?.isDirectory() === true;

/** A source directory as a package: a plugin with `manifest.json`, or a Skill pack with `pack-content.json` and `skills/`. */
async function bundleDirectory(directory: string, report: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginPackageBundle> {
  if (await lstat(join(directory, PLUGIN_PACKAGE_FILES.manifest)).catch(() => null)) return bundlePluginProject(directory, report);
  if (await lstat(join(directory, BUNDLED_PACK_OPTIONS_FILE)).catch(() => null)) return bundleContentProject(directory);
  throw cliErrors.command_failed(`目录里没有 ${PLUGIN_PACKAGE_FILES.manifest}（插件），也没有 ${BUNDLED_PACK_OPTIONS_FILE}（技能包）：${directory}`);
}

const failure = (error: unknown, fallback: { code: string; message: string }) => {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : fallback.code;
  const message = error instanceof Error ? error.message : fallback.message;
  const raw = error && typeof error === "object" && "details" in error ? error.details : undefined;
  const details = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : undefined;
  return { code, message, ...(details ? { details } : {}),
    ...(error instanceof ActionError && error.text_key ? { text_key: error.text_key, text_args: error.text_args } : {}) };
};

function say(output: PluginCliOutput, stream: "stdout" | "stderr", value: Record<string, unknown>): void {
  let serialized: string;
  try { serialized = JSON.stringify(value); } catch { serialized = JSON.stringify({ ...value, details: undefined }); }
  output[stream](`${serialized}\n`);
}

export async function runPluginCli(args: readonly string[], output: PluginCliOutput, host?: PluginCliHost): Promise<number> {
  if (args.length === 0 || (args.length === 1 && (args[0] === "--help" || args[0] === "help"))) {
    output.stdout(usage(host));
    return 0;
  }
  const [command, ...rest] = args;
  const read = command === "create" ? readArgs(rest, { min: 1, max: 1 }, ["name", "kind"])
    : command === "pack" ? readArgs(rest, { min: 1, max: 2 }, [])
      : command === "dev" ? readArgs(rest, { min: 1, max: 1 }, ["state", "locale"])
        : command === "install" ? readArgs(rest, { min: 1, max: 2 }, [])
          : null;
  if (!read) {
    output.stderr(usage(host));
    return 2;
  }
  const [first, second] = read.positional as [string, string | undefined];
  if (command === "create") {
    try {
      const name = read.options.get("name");
      const kind = read.options.get("kind");
      if (kind !== undefined && kind !== "app" && kind !== "integration") {
        throw cliErrors.command_failed(`--kind 只支持 app 或 integration，收到：${kind}`);
      }
      const result = await createPluginProject({
        directory: first,
        ...(name === undefined ? {} : { name }),
        ...(kind === undefined ? {} : { kind }),
      });
      say(output, "stdout", { created: true, ...result });
      return 0;
    } catch (error) {
      say(output, "stderr", { created: false, ...failure(error, { code: cliErrors.command_failed("").code, message: "Plugin create failed" }) });
      return 1;
    }
  }
  if (command === "pack") {
    try {
      const advisories: ManifestAdvisory[] = [];
      const bundle = await bundleDirectory(first, notes => advisories.push(...notes));
      const manifest = bundle.payload.manifest, out = resolve(second ?? `${basename(resolve(first))}.json`);
      await writePluginPackageFile(out, bundle);
      // The websites it says it uses in the side panel browser, for the author to check what people will read; a language short of a word
      // does not stop anything, and shows the default's word until someone adds it.
      const sites = browserSiteDeclarations(manifest);
      const localeNotes = manifest.kind === "content" ? [] : await validatePluginLocaleFiles(join(first, PLUGIN_PACKAGE_FILES.manifest), manifest);
      say(output, "stdout", { packed: true, plugin_id: manifest.plugin_uuid, output: out, ...(manifest.methods?.length ? { skills: manifest.methods.length } : {}),
        ...(manifest.state_machines?.length ? { state_machines: manifest.state_machines } : {}),
        ...(sites.length ? { browser_sites: sites } : {}), ...(localeNotes.length ? { locale_notes: localeNotes } : {}), ...authorNotes(advisories) });
      return 0;
    } catch (error) {
      say(output, "stderr", { packed: false, ...failure(error, { code: "plugin.package_invalid", message: "Plugin pack failed" }) });
      return 1;
    }
  }
  if (command === "dev") {
    try {
      if (!host) throw cliErrors.host_required("dev 要在 Molis Work 本体的命令里跑：molis-work plugin dev …（仓库里是 node dist/cli/main.js plugin dev …）；molis-work-plugin 是不带 Host 的独立工具，不另建一套数据库");
      const state = read.options.get("state"), locale = read.options.get("locale");
      const result = await host.runDevelopment({ directory: first, ...(state === undefined ? {} : { state_directory: state }), ...(locale === undefined ? {} : { locale }) });
      say(output, "stdout", result as unknown as Record<string, unknown>);
      return result.health.ok && result.poll.ok ? 0 : 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Plugin development run failed";
      say(output, "stderr", { developed: false, ...failure(error, { code: cliErrors.development_failed(message).code, message }) });
      return 1;
    }
  }
  try {
    if (!host) throw cliErrors.host_required("install 要在 Molis Work 本体的命令里跑：molis-work plugin install …；molis-work-plugin 是不带 Host 的独立工具，不另建一套安装");
    const advisories: ManifestAdvisory[] = [];
    const bundle = await isDirectory(first) ? await bundleDirectory(first, notes => advisories.push(...notes)) : await readPluginPackageFile(first);
    say(output, "stdout", { ...await host.install({ bundle, project_id: second ?? PERSONAL_SPACE_PROJECT_ID }), ...authorNotes(advisories) });
    return 0;
  } catch (error) {
    say(output, "stderr", { installed: false, ...failure(error, { code: "plugin.install_failed", message: "Plugin install failed" }) });
    return 1;
  }
}
