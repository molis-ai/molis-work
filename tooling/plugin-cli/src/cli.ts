import { lstat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { browserSiteDeclarations, PLUGIN_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, defineErrorCodes, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDevelopmentResult } from "@molis-ai/molis-work-contracts/platform/tooling";
import type { ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { validatePluginLocaleFiles, validatePluginManifestFile } from "./validate.js";
import { createPluginProject } from "./create.js";
import { preparePluginProject, readPluginPackageFile, writePluginPackageFile } from "./package-files.js";
import { BUNDLED_PACK_OPTIONS_FILE, prepareContentProject } from "./pack-bundled.js";

/**
 * The four commands (BLIND-13), each without ceremony: `create` makes the UUID, `dev` keeps its state in a temporary directory and holds
 * every permission the Manifest declares, `pack` checks as it packs (there is no separate `validate`), and `install` takes a source
 * directory or a package and installs it in one step. Those marked `host` run only through the Molis Work app's `molis-work plugin`.
 */
const COMMANDS: readonly { line: string; host?: true }[] = [
  { line: "create <directory> [--name <name>] [--source <id>]" },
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
async function bundleDirectory(directory: string, mode: "pack" | "install", report: (notes: readonly ManifestAdvisory[]) => void) {
  if (await lstat(join(directory, PLUGIN_PACKAGE_FILES.manifest)).catch(() => null)) return preparePluginProject(directory, mode, report);
  const packDescriptor = await lstat(join(directory, BUNDLED_PACK_OPTIONS_FILE)).catch(() => null);
  if (packDescriptor) {
    if (packDescriptor.isSymbolicLink() || !packDescriptor.isFile()) {
      throw pluginErrors.package_invalid("Skill pack descriptor must be a regular file", {
        key: "workbench.plugin-cli.error.regular-file", args: { file: BUNDLED_PACK_OPTIONS_FILE },
      });
    }
    return prepareContentProject(directory, mode);
  }
  throw cliErrors.command_failed("No plugin or skill pack descriptor found", {
    key: "workbench.plugin-cli.error.project-missing", args: { directory, pluginFile: PLUGIN_PACKAGE_FILES.manifest, skillFile: BUNDLED_PACK_OPTIONS_FILE },
  });
}

const failure = (error: unknown, fallback: { code: string; message: string; text_key?: string }) => {
  const coded = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
  const code = coded ?? fallback.code;
  const message = error instanceof Error && !(error instanceof SyntaxError) ? error.message : fallback.message;
  const raw = error && typeof error === "object" && "details" in error ? error.details : undefined;
  const details = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : undefined;
  const words = error instanceof ActionError && error.text_key ? { text_key: error.text_key, text_args: error.text_args }
    : coded === undefined ? { text_key: fallback.text_key } : {};
  return { code, message, ...(details ? { details } : {}), ...words };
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
  const read = command === "create" ? readArgs(rest, { min: 1, max: 1 }, ["name", "source"])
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
      const source = read.options.get("source");
      const result = await createPluginProject({
        directory: first,
        ...(source === undefined ? {} : { source }),
        ...(name === undefined ? {} : { name }),
      });
      say(output, "stdout", { created: true, ...result });
      return 0;
    } catch (error) {
      say(output, "stderr", { created: false, ...failure(error, cliErrors.command_failed("Plugin create failed", { key: "common.error.internal" })) });
      return 1;
    }
  }
  if (command === "pack") {
    try {
      const advisories: ManifestAdvisory[] = [];
      const { bundle, localeNotes } = await bundleDirectory(first, "pack", notes => advisories.push(...notes));
      const manifest = bundle.payload.manifest, out = resolve(second ?? `${basename(resolve(first))}.json`);
      await writePluginPackageFile(out, bundle);
      const sites = browserSiteDeclarations(manifest);
      say(output, "stdout", { packed: true, plugin_id: manifest.plugin_uuid, output: out, ...(manifest.methods?.length ? { skills: manifest.methods.length } : {}),
        ...(manifest.state_machines?.length ? { state_machines: manifest.state_machines } : {}),
        ...(sites.length ? { browser_sites: sites } : {}), ...(localeNotes.length ? { locale_notes: localeNotes } : {}), ...authorNotes(advisories) });
      return 0;
    } catch (error) {
      say(output, "stderr", { packed: false, ...failure(error, { code: "plugin.package_invalid", message: "Plugin pack failed", text_key: "common.error.invalid" }) });
      return 1;
    }
  }
  if (command === "dev") {
    try {
      if (!host) throw cliErrors.host_required("Development requires molis-work plugin dev", { key: "workbench.plugin-cli.error.app-command", args: { command: "molis-work plugin dev" } });
      const state = read.options.get("state"), locale = read.options.get("locale");
      const file = join(first, PLUGIN_PACKAGE_FILES.manifest);
      const advisories: ManifestAdvisory[] = [];
      const manifest = await validatePluginManifestFile(file, notes => advisories.push(...notes));
      const localeNotes = await validatePluginLocaleFiles(file, manifest);
      const result = await host.runDevelopment({ directory: first, ...(state === undefined ? {} : { state_directory: state }), ...(locale === undefined ? {} : { locale }) });
      say(output, "stdout", { ...result, ...(localeNotes.length ? { locale_notes: localeNotes } : {}), ...authorNotes(advisories) });
      return result.health.ok && result.poll.ok ? 0 : 1;
    } catch (error) {
      say(output, "stderr", { developed: false, ...failure(error, cliErrors.development_failed("Plugin development run failed", { key: "common.error.internal" })) });
      return 1;
    }
  }
  try {
    if (!host) throw cliErrors.host_required("Installation requires molis-work plugin install", { key: "workbench.plugin-cli.error.app-command", args: { command: "molis-work plugin install" } });
    const advisories: ManifestAdvisory[] = [];
    const bundle = await isDirectory(first) ? (await bundleDirectory(first, "install", notes => advisories.push(...notes))).bundle : await readPluginPackageFile(first);
    say(output, "stdout", { ...await host.install({ bundle, project_id: second ?? PERSONAL_SPACE_PROJECT_ID }), ...authorNotes(advisories) });
    return 0;
  } catch (error) {
    say(output, "stderr", { installed: false, ...failure(error, { code: "plugin.install_failed", message: "Plugin install failed", text_key: "common.error.internal" }) });
    return 1;
  }
}
