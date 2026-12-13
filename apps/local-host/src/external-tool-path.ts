import { isAbsolute, join, resolve } from "node:path";
import type { ExternalToolPath } from "@molis-ai/molis-work-contracts/platform/external-tools";

/** A register path on this machine. An environment value counts only when it is absolute. */
export function externalToolPath(path: ExternalToolPath, home: string, env: NodeJS.ProcessEnv): string {
  const override = path.env === undefined ? undefined : env[path.env];
  if (override && isAbsolute(override)) return resolve(override);
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? resolve(env.XDG_CONFIG_HOME) : join(home, ".config");
  return join(path.base === "home" ? home : configHome, ...path.segments);
}
