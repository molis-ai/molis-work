import path from "node:path";
import { NODE_LAUNCHER_HEADER, BUNDLED_NODE_LAUNCHER_HEADER, INSTALLER_ID, SCHEMA_VERSION,
  isCurrentInstallManifest, isCurrentReleaseManifest, installationMatchesRelease } from "./home-contract.js";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function launcherSource(
  entry: "cli" | "mcp" | "web",
  releaseDirectory: string,
  useBundledNode: boolean,
): string {
  const target =
    entry === "cli"
      ? "dist/cli/main.js"
      : entry === "mcp"
        ? "dist/mcp/server.js"
        : "dist/web/server.js";
  if (useBundledNode) {
    const nodePath = path.join(releaseDirectory, "runtime", "node");
    const entryPath = path.join(releaseDirectory, target);
    const homeDirectory = path.resolve(releaseDirectory, "..", "..");
    const envVars = [
      ...(entry === "web" ? ["MOLIS_WORK_WEB_SERVICE_PROCESS_ID=$$"] : []),
      `MOLIS_WORK_HOME=${shellQuote(homeDirectory)}`,
    ];
    const environment = `/usr/bin/env ${envVars.join(" ")} `;
    return `${BUNDLED_NODE_LAUNCHER_HEADER}
exec ${environment}${shellQuote(nodePath)} ${shellQuote(entryPath)} "$@"
`;
  }
  const childEnvironment = entry === "web"
    ? `{
    ...process.env,
    MOLIS_WORK_WEB_SERVICE_PROCESS_ID: String(process.pid),
  }`
    : entry === "mcp"
      ? `{
    ...process.env,
    PWD: process.cwd(),
  }`
      : "process.env";
  return `${NODE_LAUNCHER_HEADER}
import { spawn } from "node:child_process";
import { ${entry === "web" ? "closeSync, " : ""}readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const homeDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER_ID = ${JSON.stringify(INSTALLER_ID)};
const SCHEMA_VERSION = ${SCHEMA_VERSION};
const isCurrentInstallManifest = ${isCurrentInstallManifest.toString()};
const isCurrentReleaseManifest = ${isCurrentReleaseManifest.toString()};
const installationMatchesRelease = ${installationMatchesRelease.toString()};
const invalidMetadata = () => Object.assign(new Error("Unsupported installation metadata"), {
  code: "installer.release.conflict", text_key: "common.error.invalid",
});
const installation = JSON.parse(readFileSync(path.join(homeDirectory, "config", "installation.json"), "utf8"));
if (!isCurrentInstallManifest(installation)) throw invalidMetadata();
const release = JSON.parse(readFileSync(path.resolve(homeDirectory, installation.release_path, "release.json"), "utf8"));
if (!isCurrentReleaseManifest(release) || !installationMatchesRelease(installation, release)) throw invalidMetadata();
const entry = path.resolve(homeDirectory, installation.release_path, "${target}");
${entry === "web" ? 'const mcpStartup = process.env.MOLIS_WORK_MCP_WEB_STARTUP === "1";\n' : ""}\
const child = spawn(process.execPath, [entry, ...process.argv.slice(2)], {
  cwd: ${entry === "mcp" ? "process.cwd()" : "path.dirname(entry)"},
  env: ${childEnvironment},
  stdio: ${entry === "web" ? 'mcpStartup ? [0, 1, 2, 3] : "inherit"' : '"inherit"'},
});
${entry === "web" ? `if (mcpStartup) child.once("spawn", () => {
  delete process.env.MOLIS_WORK_MCP_WEB_STARTUP;
  try { closeSync(3); }
  catch { /* The child now owns the private diagnostic channel. */ }
});
` : ""}\
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
child.once("exit", (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  }
  else process.exitCode = code ?? 1;
});
`;
}

