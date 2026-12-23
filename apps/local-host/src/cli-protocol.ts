import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import {
  ACTION_ERROR_CODE,
  ACTION_ERROR_TEXT_KEYS,
  ActionError,
  isActionErrorKind,
  isPlatformTextKey,
  platformErrorKind,
  type ActionErrorKind,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { readTextArgs, type TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { trustedReviewActions } from "@molis-ai/molis-work-contracts/services/project-approvals";

// ── CLI text, flags, JSON payload, and printing ──────────────────────────────────────────────────────────────────────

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
 * stable key and its arguments, in no language: this module holds no words of its own.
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

// ── CLI command dispatch & error presentation ────────────────────────────────────────────────────────────────────────

export interface CliCommandPorts {
  home(args: string[]): Promise<number>;
  plugin(args: string[]): Promise<number>;
  install(args: string[]): Promise<number>;
  service(args: string[]): Promise<number>;
  uninstall(args: string[]): Promise<number>;
  v1(args: string[]): Promise<number>;
}

/**
 * What a command may do, handed over by the Host: the platform's protected review operations as the person on this machine, for the one
 * project the command is bound to. They take the original reference and obtain provenance from the Host. The CLI names no plugin and
 * none of a plugin's actions (PEQ-15; the Goals commands were removed in batch 44).
 */
export interface CliManagementActions {
  readonly project_id: string;
  invoke<Output = unknown>(reference: { readonly capability_id: string }, input: Record<string, unknown>, evidence?: unknown): Promise<Output>;
}

const HELP_COMMANDS = "molis-work install | molis-work service <operation> | molis-work uninstall | molis-work plugin <operation> | molis-work home <snapshot|restore|originals> | molis-work server <operation> | molis-work v1 <operation>";
const AVAILABLE_COMMANDS = "install, service <operation>, uninstall, plugin <operation>, home <snapshot|restore|originals>, server <operation>, v1 <operation>";
/** Shared with `@molis-ai/molis-work-plugin-sdk`'s `responseWords`: localized words already chosen by the Host exit for a forwarded failure. */
const RESPONSE_WORDS = Symbol.for("molis.work.responseWords");
/** Shared with `@molis-ai/molis-work-storage`'s `resolveHomeDirectory` (`R59-ERROR-01`): explicit Home-entry startup refusal (`EACCES`/`ELOOP`). */
const HOME_ENTRY_ERROR = Symbol.for("molis.work.homeEntryError");

function forwardedResponseWords(error: unknown): string | undefined {
  const words = error && typeof error === "object" ? (error as Record<symbol, unknown>)[RESPONSE_WORDS] : undefined;
  return typeof words === "string" && words.length > 0 ? words : undefined;
}

function homeEntryErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const candidate = error as Error & { [HOME_ENTRY_ERROR]?: unknown; text_key?: unknown; text_args?: unknown };
  if (candidate[HOME_ENTRY_ERROR] !== true) return undefined;
  const { text_key, text_args } = candidate;
  if (typeof text_key === "string" && isPlatformTextKey(text_key)) {
    return `${cliText(text_key, readTextArgs(text_args))}\n${error.message}`;
  }
  return error.message;
}

function cliErrorKind(error: unknown): ActionErrorKind {
  if (typeof error !== "object" || error === null) return "internal";
  const { code, message, kind } = error as { code?: unknown; message?: unknown; kind?: unknown };
  const coded = code === TEAM_POLICY_DENIED || (typeof code === "string" && ACTION_ERROR_CODE.test(code));
  if (!coded || typeof message !== "string") return "internal";
  if (isActionErrorKind(kind)) return kind;
  if (code === TEAM_POLICY_DENIED) return "forbidden";
  return platformErrorKind(code) ?? "invalid";
}

/**
 * Resolve CLI failure copy without leaking raw uncoded `Error.message` (C-02 / Decision 97):
 * 1. Already-localized words forwarded from a running Host exit (`responseWords`, including plugin dictionary words).
 * 2. Platform dictionary key (`isPlatformTextKey`), rendered via `cliText`.
 * 3. Shared refusal sentence for the failure's kind (`common.error.internal` for uncoded errors).
 */
function cliErrorMessage(error: unknown): string {
  const given = forwardedResponseWords(error);
  if (given) return given;
  const homeEntry = homeEntryErrorMessage(error);
  if (homeEntry) return homeEntry;
  if (error instanceof ActionError && error.text_key && isPlatformTextKey(error.text_key)) {
    return cliText(error.text_key, error.text_args);
  }
  return cliText(ACTION_ERROR_TEXT_KEYS[cliErrorKind(error)]);
}

/** CLI wire conversion: a command's JSON payload becomes the input of one platform action, which keeps validation and transaction ownership. */
export async function dispatchCliProjectCommand(
  actions: CliManagementActions, args: string[], input: Record<string, unknown>,
): Promise<number> {
  const operation = args[0];
  if (operation !== "review-request" && operation !== "review-decide") {
    throw new ActionError("actions.input_invalid", "Unknown CLI review operation", {
      text_key: "workbench.cli.protocol-unknown-op", text_args: { operation: operation ?? "" },
    });
  }
  const { project_id, ...payload } = input;
  // The payload must carry the project this command is bound to: it names the project, the action takes it from the call.
  if (project_id !== actions.project_id) {
    throw new ActionError("actions.scope_mismatch", "CLI request outside the bound project", { text_key: "workbench.cli.protocol-scope-mismatch" });
  }
  const action = operation === "review-request" ? trustedReviewActions.read : trustedReviewActions.decide;
  printCliJson(await actions.invoke(action, payload));
  return 0;
}

export async function dispatchCli(args: string[], ports: CliCommandPorts): Promise<number> {
  try {
    if (args[0] === "plugin") return await ports.plugin(args.slice(1));
    if (args[0] === "home") return await ports.home(args.slice(1));
    if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
      console.log(`${cliText("workbench.cli.help-commands", { commands: HELP_COMMANDS })}\n`);
      printV1Help();
      return 0;
    }
    if (args[0] === "install") return await ports.install(args);
    if (args[0] === "service") return await ports.service(args);
    if (args[0] === "uninstall") return await ports.uninstall(args);
    if (args[0] !== "v1") {
      throw new ActionError("actions.input_invalid", "Unknown CLI command", {
        text_key: "workbench.cli.unknown-command", text_args: { command: args[0] ?? "", commands: AVAILABLE_COMMANDS },
      });
    }
    return await ports.v1(args.slice(1));
  } catch (error) {
    console.error(cliText("workbench.cli.error-prefix", { message: cliErrorMessage(error) }));
    return 1;
  }
}
