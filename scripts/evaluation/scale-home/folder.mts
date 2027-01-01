import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { code, markdown, seeded } from "./content.mts";
import type { ScalePlan } from "./plan.mts";

export const LARGE_FILE = "src/inventory/ledger.ts";
/** A file a Coding round reads, by its number. */
export const sourceFile = (index: number) => `src/part-${String(index % 20).padStart(2, "0")}/module-${String(index).padStart(4, "0")}.ts`;

/** The repository the Coding conversations work in: one commit, then a rewrite of two lines in five of the large file left uncommitted. */
export function writeRepository(directory: string, plan: ScalePlan["folder"]): void {
  const random = seeded("repository");
  const write = (path: string, text: string) => { mkdirSync(dirname(join(directory, path)), { recursive: true }); writeFileSync(join(directory, path), text); };
  for (let index = 0; index < plan.files; index += 1) write(sourceFile(index), `${code(random, 40 + random.below(160)).join("\n")}\n`);
  const large = code(random, plan.large_file_lines);
  write(LARGE_FILE, `${large.join("\n")}\n`);
  write("README.md", `# 仓库工具\n\n${markdown(random, 6)}`);
  // The person's own git settings, signing and hooks stay out of a folder that has to come out the same everywhere.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Scale Home", GIT_AUTHOR_EMAIL: "scale@example.invalid",
    GIT_COMMITTER_NAME: "Scale Home", GIT_COMMITTER_EMAIL: "scale@example.invalid", GIT_AUTHOR_DATE: "2026-12-01T09:00:00Z", GIT_COMMITTER_DATE: "2026-12-01T09:00:00Z" };
  for (const args of [["init", "--quiet", "--initial-branch=main"], ["add", "--all"], ["commit", "--quiet", "--message", "Start"]]) execFileSync("git", args, { cwd: directory, env, stdio: "pipe" });
  write(LARGE_FILE, `${large.map((line, index) => index % 5 < 2 && line.trim() ? `${line} // ${index}` : line).join("\n")}\n`);
}

/** A folder of reference material, added read-only. */
export function writeReferences(directory: string, files: number): void {
  const random = seeded("references");
  for (let index = 0; index < files; index += 1) {
    const path = join(directory, `资料 ${String(index + 1).padStart(3, "0")}.md`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `# 资料 ${index + 1}\n\n${markdown(random, 3)}`);
  }
}
