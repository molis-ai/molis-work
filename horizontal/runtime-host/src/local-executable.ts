import fs from "node:fs";
import path from "node:path";

import { absoluteSearchPath } from "@molis-ai/molis-work-contracts/platform/local-process";

/** The search path syntax of the machine the Host runs on, for `@molis-ai/molis-work-contracts/platform/local-process`. */
export const LOCAL_SEARCH_PATH_SYNTAX = { delimiter: path.delimiter } as const;

export function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** On Windows a bare name is also tried with each extension `PATHEXT` lists (`.EXE`, `.CMD`…); elsewhere only as written. */
function candidateNames(command: string): string[] {
  if (process.platform !== "win32") return [command];
  const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((extension) => extension.startsWith("."));
  return [command, ...extensions.map((extension) => command + extension)];
}

/**
 * How a program name becomes a file to run for the places that start or look for a local program (C-06): an absolute path names itself;
 * a bare name is looked up on `searchPath` (usually `localSearchPath()`), skipping `.`, empty and relative entries. Anything else (a
 * relative path, a separator or NUL inside a name) finds nothing, as does a name with no regular executable file behind it.
 */
export function resolveLocalExecutable(name: string, searchPath: string): string | null {
  const command = name.trim();
  if (!command || command.includes("\0")) return null;
  if (path.isAbsolute(command)) return isExecutableFile(command) ? command : null;
  if (command.includes("/") || command.includes("\\") || command === "." || command === "..") return null;
  for (const directory of absoluteSearchPath(searchPath, LOCAL_SEARCH_PATH_SYNTAX).split(path.delimiter)) {
    if (!directory) continue;
    for (const candidate of candidateNames(command).map((file) => path.join(directory, file))) {
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}
