import fs from "node:fs";
import path from "node:path";

import { absoluteSearchPath } from "@molis-ai/molis-work-contracts/platform/local-process";

/** The search path syntax of the machine the Host runs on, for `@molis-ai/molis-work-contracts/platform/local-process`. */
export const LOCAL_SEARCH_PATH_SYNTAX = { delimiter: path.delimiter } as const;

/**
 * C-06 (`shell: false`): every external process the Host starts is spawned directly by the OS without a shell
 * (`CreateProcessW` on Windows). Windows `PATHEXT` defaults to `.COM;.EXE;.BAT;.CMD;...`, where `.bat`/`.cmd` batch
 * files and script-host associations (`.vbs`, `.js`, `.ps1`, `.msc`, etc.) require `cmd.exe /c` / `ShellExecuteEx` and
 * deterministically fail (or violate `C-06`) under `shell: false`. Only native binary images (`.exe`, `.com`) are
 * directly spawnable by `CreateProcessW` and eligible for resolution on `win32`.
 */
export const WINDOWS_DIRECT_EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set([".exe", ".com"]);

export interface ResolveLocalExecutableOptions {
  /** Target OS rules (defaults to `process.platform`; injectable so `win32` `C-06` filtering is unit-tested on macOS/Linux). */
  readonly platform?: NodeJS.Platform;
  /** Windows `PATHEXT` list when `platform === "win32"` (defaults to `process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD"`). */
  readonly pathext?: string;
}

/** Whether `filePath` carries an extension the OS can launch directly under `C-06` (`shell: false`) on `platform`. */
export function isDirectExecutableForPlatform(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return true;
  const ext = path.win32.extname(filePath).toLowerCase();
  return WINDOWS_DIRECT_EXECUTABLE_EXTENSIONS.has(ext);
}

/** Filters a Windows `PATHEXT` value down to extensions `CreateProcessW` can start directly under `C-06` (`shell: false`), preserving order. */
export function windowsDirectPathext(pathext = ".COM;.EXE;.BAT;.CMD"): string[] {
  const seen = new Set<string>();
  const allowed: string[] = [];
  for (const entry of pathext.split(";")) {
    const trimmed = entry.trim();
    if (!trimmed.startsWith(".")) continue;
    const lower = trimmed.toLowerCase();
    if (!WINDOWS_DIRECT_EXECUTABLE_EXTENSIONS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    allowed.push(trimmed);
  }
  return allowed;
}

const WINDOWS_SHELL_EXTENSIONS: ReadonlySet<string> = new Set([
  ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".msc",
]);

/**
 * Candidate filenames to probe in each `PATH` directory for a bare `command`.
 * - On POSIX (`platform !== "win32"`): `[command]` verbatim.
 * - On Windows (`platform === "win32"`, `C-06` `shell: false`):
 *   - Explicit shell/script extensions (`.bat`, `.cmd`, `.ps1`, `.vbs`, etc.) are rejected (`[]`).
 *   - Explicit `.exe`/`.com` names probe that binary name (plus lowercase/uppercase extension variant for case-sensitive test filesystems).
 *   - Bare names probe only `windowsDirectPathext(pathext)` suffixes (never bare extensionless POSIX wrappers or `.bat`/`.cmd`).
 */
export function executableCandidateNames(command: string, options?: ResolveLocalExecutableOptions): string[] {
  const platform = options?.platform ?? process.platform;
  if (platform !== "win32") return [command];
  const ext = path.win32.extname(command);
  const lowerExt = ext.toLowerCase();
  if (WINDOWS_SHELL_EXTENSIONS.has(lowerExt)) return [];
  const candidates: string[] = [];
  const pushUnique = (name: string) => {
    if (!candidates.includes(name)) candidates.push(name);
  };
  if (WINDOWS_DIRECT_EXECUTABLE_EXTENSIONS.has(lowerExt)) {
    const stem = command.slice(0, -ext.length);
    pushUnique(command);
    pushUnique(stem + lowerExt);
    pushUnique(stem + lowerExt.toUpperCase());
    return candidates;
  }
  const pathext = options?.pathext ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  for (const suffix of windowsDirectPathext(pathext)) {
    // Probe both lowercase and PATHEXT's original casing so `win32` simulations on case-sensitive Linux filesystems match `tool.exe` and `tool.EXE`.
    pushUnique(command + suffix.toLowerCase());
    pushUnique(command + suffix);
    pushUnique(command + suffix.toUpperCase());
  }
  return candidates;
}

export function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!isDirectExecutableForPlatform(filePath, platform)) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    // On Windows NTFS, `libuv` synthesizes `0o111` solely from `.exe`/`.com`/`.bat`/`.cmd` extensions; direct-extension check above already gated `win32`.
    return platform === "win32" ? true : (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

const isWindowsDriveOrUnc = (value: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value);

function isAbsoluteForPlatform(command: string, platform: NodeJS.Platform): boolean {
  if (platform !== "win32") return path.isAbsolute(command);
  // Real Windows drive/UNC paths (`C:\...`, `\\server\...`), plus POSIX temp paths when `win32` rules are simulated on macOS/Linux.
  return isWindowsDriveOrUnc(command) || (process.platform !== "win32" && path.posix.isAbsolute(command));
}

function searchDirectoriesForPlatform(searchPath: string, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") {
    return absoluteSearchPath(searchPath, { delimiter: ":" }).split(":").filter(Boolean);
  }
  if (process.platform === "win32" || /[A-Za-z]:[\\/]|\\\\/.test(searchPath)) {
    return absoluteSearchPath(searchPath, { delimiter: ";" }).split(";").filter(Boolean);
  }
  const delimiter = searchPath.includes(";") ? ";" : ":";
  return searchPath
    .split(delimiter)
    .flatMap((entry) => {
      const cleaned = absoluteSearchPath(entry, { delimiter: ":" });
      return cleaned ? [cleaned] : [];
    });
}

/**
 * How a program name becomes a file to run for the places that start or look for a local program (C-06): an absolute path names itself
 * (on Windows only if directly spawnable under `shell: false`, rejecting `.bat`/`.cmd`); a bare name is looked up on `searchPath`
 * (usually `localSearchPath()`), skipping `.`, empty and relative entries. Anything else (a relative path, a separator or NUL inside a
 * name) finds nothing, as does a name with no regular directly spawnable executable file behind it.
 */
export function resolveLocalExecutable(name: string, searchPath: string, options?: ResolveLocalExecutableOptions): string | null {
  const command = name.trim();
  if (!command || command.includes("\0")) return null;
  const platform = options?.platform ?? process.platform;
  if (isAbsoluteForPlatform(command, platform)) {
    return isExecutableFile(command, platform) ? command : null;
  }
  if (command.includes("/") || command.includes("\\") || command === "." || command === "..") return null;
  const names = executableCandidateNames(command, options);
  if (!names.length) return null;
  for (const directory of searchDirectoriesForPlatform(searchPath, platform)) {
    const joinPath = isWindowsDriveOrUnc(directory) ? path.win32.join : path.join;
    for (const file of names) {
      const candidate = joinPath(directory, file);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return null;
}
