import { isAbsolute, join, resolve } from "node:path";
import type { ExternalToolPath } from "@molis-ai/molis-work-contracts/platform/external-tools";

/** A register path on this machine. An environment value counts only when it is absolute. */
export function externalToolPath(target: ExternalToolPath, home: string, env: NodeJS.ProcessEnv): string {
  const override = target.env === undefined ? undefined : env[target.env];
  if (override && isAbsolute(override)) return resolve(override);
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? resolve(env.XDG_CONFIG_HOME) : join(home, ".config");
  return join(target.base === "home" ? home : configHome, ...target.segments);
}
