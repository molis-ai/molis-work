// Route budget reading and isolated asset measurement.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUDGETS_FILE, parsePageAssetBudgets } from "./page-assets-policy.mjs";

const MEASURER = fileURLToPath(new URL("./page-assets-measure.mjs", import.meta.url));
export const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 << 20 }).trim();

export function readBudgets(root, customFile) {
  const file = customFile ? path.resolve(customFile) : path.join(root, BUDGETS_FILE);
  if (!existsSync(file)) throw new Error(`${customFile ?? BUDGETS_FILE} is missing`);
  return parsePageAssetBudgets(readFileSync(file, "utf8"), customFile ?? BUDGETS_FILE);
}

function command(commandName, args, { cwd, signal, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("page asset measurement cancelled")); return; }
    const child = spawn(commandName, args, { cwd, detached: process.platform !== "win32", stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"] });
    let stdout = "", stderr = "", killTimer;
    const kill = kind => {
      try { process.kill(process.platform === "win32" ? child.pid : -child.pid, kind); } catch (error) { if (error.code !== "ESRCH") reject(error); }
    };
    const abort = () => { kill("SIGTERM"); killTimer = setTimeout(() => kill("SIGKILL"), 2_000); };
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", data => { stdout += data; }); child.stderr?.on("data", data => { stderr += data; });
    child.on("error", reject);
    child.on("close", code => {
      clearTimeout(killTimer); signal?.removeEventListener("abort", abort);
      if (signal?.aborted) { kill("SIGKILL"); reject(new Error("page asset measurement cancelled")); }
      else if (code !== 0) reject(new Error(`${commandName} ${args.join(" ")} failed (${code}): ${stderr.trim()}`));
      else resolve(stdout);
    });
  });
}

export async function measure(root, probe, signal) {
  const temporary = mkdtempSync(path.join(tmpdir(), "molis-asset-probe-"));
  try {
    const file = path.join(temporary, "paths.json"); writeFileSync(file, JSON.stringify(probe));
    return JSON.parse(await command(process.execPath, [MEASURER, root, file], { cwd: root, signal, capture: true }));
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
