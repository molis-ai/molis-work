import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { endProgram, startProgram } from "@molis-ai/molis-work-host-base";
import { isExecutableFile } from "./local-executable.js";

/** Where a Unix system and Homebrew keep their programs. */
export const UNIX_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

const FALLBACK_LOGIN_SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh"] as const;
/** What one environment may take (L5), and how long a profile may work on it. */
const LOGIN_BYTES = 1024 * 1024, LOGIN_WAIT_MS = 8_000;

function accountShell(): string | undefined {
  try { return os.userInfo().shell ?? undefined; } catch { return undefined; }
}

/** Resolves an absolute, executable login shell (`SHELL`, else the account's own, else the standard ones), so a Linux host without `/bin/zsh` works too. */
export function resolveLoginShell(configured: string | undefined = process.env.SHELL?.trim() || accountShell(), exists: (candidate: string) => boolean = isExecutableFile): string {
  const trimmed = configured?.trim();
  for (const candidate of [trimmed, ...FALLBACK_LOGIN_SHELLS]) {
    if (candidate && path.isAbsolute(candidate) && exists(candidate)) return candidate;
  }
  return "/bin/sh";
}

function accountUsername(): string | undefined {
  try { return os.userInfo().username || undefined; }
  catch { return process.env.USER?.trim() || process.env.LOGNAME?.trim() || undefined; }
}

function accountHome(): string | undefined {
  try { return os.homedir() || undefined; }
  catch { return process.env.HOME?.trim() || undefined; }
}

export function loginProbeEnvironment(shell: string): NodeJS.ProcessEnv {
  const username = accountUsername();
  const home = accountHome();
  return {
    ...(home ? { HOME: home } : {}),
    ...(username ? { USER: username, LOGNAME: username } : {}),
    SHELL: shell,
    TERM: "dumb",
    PATH: UNIX_PATH,
    LANG: process.env.LANG?.trim() || "C.UTF-8",
  };
}

function parseNulEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const chunk of raw.split("\0")) {
    if (!chunk) continue;
    const separator = chunk.indexOf("=");
    if (separator <= 0) continue;
    env[chunk.slice(0, separator)] = chunk.slice(separator + 1);
  }
  return env;
}

/**
 * Asks the shell, which says a word of ours before its environment and after it: what a profile prints as it runs, or as it ends, is not part of
 * it. A profile that leaves something running in the background keeps the output open for as long as that runs, so the answer is complete at the
 * second word, not at the end of the output. What the profile started for this one question ends with it.
 */
function askLoginShell(shell: string): Promise<Record<string, string> | null> {
  return new Promise(resolve => {
    const word = randomUUID(), said = `\0${word}\0`, tell = `printf '\\0%s\\0' '${word}'`, chunks: Buffer[] = [];
    let size = 0, settled = false;
    const child = startProgram(shell, ["-l", "-c", `${tell} && env -0 && ${tell}`], { env: loginProbeEnvironment(shell), stdio: ["ignore", "pipe", "ignore"] });
    const settle = (env: Record<string, string> | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(env);
      void endProgram(child);
    };
    const deadline = setTimeout(() => settle(null), LOGIN_WAIT_MS);
    deadline.unref();
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (settled) return;
      if (size > LOGIN_BYTES) { settle(null); return; }
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      const from = text.indexOf(said), to = from < 0 ? -1 : text.indexOf(said, from + said.length);
      if (to >= 0) settle(parseNulEnv(text.slice(from + said.length, to)));
    });
    child.on("error", () => settle(null));
    child.on("close", () => settle(null));
  });
}

let cached: Record<string, string> | null = null;
let pending: Promise<Record<string, string> | null> | null = null;

/**
 * Reads the person's login shell environment once, off the Host's thread: a success is kept for the process, a failure (no shell, a slow
 * profile, a non-zero exit) is not, so the next one who needs it tries again instead of living with an empty environment until restart.
 */
export function readLoginEnvironment(): Promise<Record<string, string> | null> {
  if (cached) return Promise.resolve(cached);
  pending ??= askLoginShell(resolveLoginShell()).then(env => {
    pending = null;
    if (env) cached = env;
    return env;
  });
  return pending;
}

/** What has been read of it so far; the first who asks starts the reading. */
export function loginEnvironmentNow(): Record<string, string> {
  if (!cached) void readLoginEnvironment();
  return cached ?? {};
}
