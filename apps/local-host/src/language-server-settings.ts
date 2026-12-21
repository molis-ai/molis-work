import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BUILTIN_LANGUAGE_SERVERS, languageServerSettings } from "@molis-ai/molis-work-service-code-intelligence";

/**
 * The language servers the person configured for code intelligence, from `<Home>/language-servers.json`.
 *
 * R8 catalog data: the optional Home configuration and managed installation directory are shared by all consumers.
 * Without the file, the built-in language service catalog applies.
 * A file that is there but unreadable or invalid is an error, not a silent "no servers" — a typo in a command should be
 * visible at start, not leave a file type without intelligence forever.
 */
export function codeIntelligenceConfig(homeDirectory: string | undefined): {
  readonly servers: readonly import("@molis-ai/molis-work-service-code-intelligence").LanguageServerSpec[];
  readonly downloadsAllowed: boolean;
  readonly registry?: string;
  readonly toolsRoot: string;
  /** Set when the optional file exists but cannot be used; the Agent still starts and the symbol tool reports this. */
  readonly problem?: string;
} | undefined {
  if (homeDirectory === undefined) return undefined;
  const file = path.join(homeDirectory, "language-servers.json");
  const toolsRoot = path.join(homeDirectory, "tools", "language-servers");
  // Without the person's file, the built-in servers found on this machine still answer (A4); nothing is downloaded.
  if (!existsSync(file)) return { servers: BUILTIN_LANGUAGE_SERVERS, downloadsAllowed: false, toolsRoot };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
    const settings = languageServerSettings(parsed);
    return {
      // The person's entries first: theirs win for an extension they name.
      servers: [...settings.servers, ...BUILTIN_LANGUAGE_SERVERS],
      downloadsAllowed: settings.downloads,
      // The isolated tools root belongs to this Home, never to a project or a global prefix (Q5).
      toolsRoot,
      ...(settings.registry === undefined ? {} : { registry: settings.registry }),
    };
  } catch {
    /*
     * The file is optional and hand-written: a typo in it disables code intelligence and says why, but must not stop the
     * whole Agent Host — every other action would be unavailable until the person found and fixed it.
     */
    // The readiness port takes display text. Never echo a parser exception containing the file's contents.
    const problem = isRecord(parsed) && parsed.downloads === "allow" && parsed.registry === undefined
      ? readWorkbenchText("workbench.language-server.error.download-source")
      : readWorkbenchText("workbench.language-server.error.settings-invalid");
    return { servers: [], downloadsAllowed: false, toolsRoot, problem };
  }
}
