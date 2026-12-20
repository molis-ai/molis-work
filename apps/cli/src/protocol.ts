import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

export type CliTextFn = (key: string, values?: TextArgs) => string;

const cliTextStore = new AsyncLocalStorage<CliTextFn>();

/**
 * The first of `MOLIS_WORK_LOCALE`, `LC_ALL` and `LANG` naming one of `languages` (the caller's catalog: Local Host passes the Workbench's
 * registered languages), as its tag; `C`/`POSIX`, unset and unregistered values are skipped.
 */
export function resolveEnvCliLocale(languages: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  return parseCliLocale(env.MOLIS_WORK_LOCALE, languages) ?? parseCliLocale(env.LC_ALL, languages) ?? parseCliLocale(env.LANG, languages);
}

/** The registered language a POSIX locale value (`ja_JP.UTF-8`) or language tag names by its primary language, or `null`. */
export function parseCliLocale(raw: string | undefined | null, languages: readonly string[]): string | null {
  if (!raw) return null;
  const normalized = raw.trim().split(/[.@]/u)[0]?.replaceAll("_", "-").toLowerCase() ?? "";
  if (!normalized || normalized === "c" || normalized === "posix") return null;
  const base = normalized.split("-")[0];
  return languages.find(tag => tag === base) ?? null;
}

/** Runs a command with the words of the caller's language catalog; Local Host passes the Workbench's (`apps/local-host/src/cli-host.ts`). */
export function withCliText<T>(say: CliTextFn, run: () => T): T {
  return cliTextStore.run(say, run);
}

/**
 * One sentence of the command line, read from the catalog `withCliText` installed. Outside one (a test calling `dispatchCli` directly) it is the
 * stable key and its arguments, in no language: this package holds no words of its own.
 */
export const cliText: CliTextFn = (key, values) => {
  const active = cliTextStore.getStore();
  if (active) return active(key, values);
  return [key, ...Object.entries(values ?? {}).map(([name, value]) => `${name}=${typeof value === "object" ? JSON.stringify(value) : String(value)}`)].join(" ");
};

export function cliFlagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

/** CLI input is decoded once here; application owners validate business payloads. */
export function readCliJsonPayload(args: string[]): Record<string, unknown> {
  const inlineIndex = args.indexOf("--json");
  const fileIndex = args.indexOf("--file");
  const inline = inlineIndex >= 0 ? args[inlineIndex + 1] : undefined;
  const file = fileIndex >= 0 ? args[fileIndex + 1] : undefined;
  if (inlineIndex >= 0 && inline === undefined) {
    throw new ActionError("actions.input_invalid", "Missing value for --json", { text_key: "common.error.invalid" });
  }
  if (fileIndex >= 0 && file === undefined) {
    throw new ActionError("actions.input_invalid", "Missing value for --file", { text_key: "common.error.invalid" });
  }
  let raw: string | undefined;
  if (inline !== undefined) {
    raw = inline;
  } else if (file !== undefined) {
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        throw new ActionError("actions.not_found", `Payload file not found: ${file}`, { text_key: "common.error.not-found" });
      }
      throw new ActionError("actions.input_invalid", `Could not read payload file: ${file}`, { text_key: "common.error.invalid" });
    }
  } else {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ActionError("actions.input_invalid", "Invalid JSON payload", { text_key: "common.error.invalid" });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ActionError("actions.input_invalid", "JSON payload must be an object", { text_key: "common.error.invalid" });
  }
  return parsed as Record<string, unknown>;
}

export function printCliJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

/** One line of a command's text output, for the commands other packages run (`molis-work install`, `demo`, `uninstall`, …). */
export function printCliLine(text: string): void {
  console.log(text);
}

export function printV1Help(): void {
  console.log(`molis-work v1 <operation> --project <id|name> --json '{...}'
molis-work v1 <operation> --db PATH --json '{...}'

${cliText("workbench.cli.protocol-summary")}

${cliText("workbench.cli.protocol-operations")}
  review-request | review-decide

${cliText("workbench.cli.protocol-db-note")}`);
  console.log(`\n${cliText("workbench.cli.protocol-install-hint", { command: "molis-work install [--home PATH]" })}`);
}
