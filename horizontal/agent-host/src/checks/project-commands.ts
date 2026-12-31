import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** The commands a project already has for looking at a change, each with what it looks for. */
export type ProjectCommand = NonNullable<AgentChecksView["suggested"]>[number];

const SCRIPTS: readonly { readonly kind: ProjectCommand["kind"]; readonly names: readonly string[] }[] = [
  { kind: "types", names: ["typecheck", "type-check", "check-types", "check:types", "tsc"] }, { kind: "lint", names: ["lint"] }, { kind: "test", names: ["test"] }];
const LOCKS: readonly (readonly [file: string, runner: string])[] = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun run"], ["bun.lockb", "bun run"]];
/** The script `npm init` writes: it only fails. */
const NO_TEST = /no test specified/u;

/** The files at a project's root these are read from; only `package.json` is read, the rest are looked at by name. */
export const PROJECT_COMMAND_FILES: readonly string[] = ["package.json", ...LOCKS.map(([file]) => file), "Cargo.toml", "go.mod"];

/**
 * By the names its package file or its language gives them: `has` says which of `PROJECT_COMMAND_FILES` are at the root, `manifest` is what its
 * `package.json` says. `from` is the file that names them.
 */
export function projectCommands(has: (file: string) => boolean, manifest: unknown): { readonly from: string; readonly commands: readonly ProjectCommand[] } | undefined {
  const scripts = isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {}, runner = LOCKS.find(([file]) => has(file))?.[1] ?? "npm run";
  const found = SCRIPTS.flatMap(({ kind, names }): ProjectCommand[] => {
    const name = names.find(one => typeof scripts[one] === "string" && !NO_TEST.test(scripts[one] as string));
    return name ? [{ command: `${runner} ${name}`, kind }] : [];
  });
  if (found.length) return { from: "package.json", commands: found };
  if (has("Cargo.toml")) return { from: "Cargo.toml", commands: [{ command: "cargo check", kind: "types" }, { command: "cargo test", kind: "test" }] };
  return has("go.mod") ? { from: "go.mod", commands: [{ command: "go vet ./...", kind: "lint" }, { command: "go test ./...", kind: "test" }] } : undefined;
}
