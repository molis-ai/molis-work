import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectLanguageServer, type LanguageServerSpec } from "@molis-ai/molis-work-service-code-intelligence";
import { seatbeltProfile } from "./extension-host/launch.js";

/** R8 C-03/C-04/C-06: only installed program code and OS libraries are mounted.
 * The document crosses stdin after a workspace read. No workspace or Home is mounted. */
export async function confinedLanguageServer(command: string, spec: LanguageServerSpec, control: Pick<ActionExecutionContext, "signal" | "assert_authority_current">): Promise<ReturnType<typeof connectLanguageServer>> {
  let executable = await realpath(command);
  const args = [...(spec.args ?? [])];
  const files: string[] = [], packages: string[] = [];
  // R8: the kernel shebang format. Run an installed Node entry point directly, without env or a shell.
  const file = await open(executable, "r");
  try {
    const prefix = Buffer.alloc(256); // Linux BINPRM_BUF_SIZE, only the interpreter line is needed.
    await file.read(prefix);
    if (/^#!(?:\/usr\/bin\/env\s+node|[^\n ]*\/node)\r?\n/u.test(prefix.toString())) {
      args.unshift(executable);
      executable = await realpath(process.execPath);
    }
  } finally { await file.close(); }
  // A Node server may be configured as "node /absolute/server.mjs ...".
  // Only its entry point receives read access. Other argv values grant no filesystem access.
  const entry = args[0];
  if (entry && path.isAbsolute(entry) && executable === await realpath(process.execPath) && (await stat(entry)).isFile()) {
    const code = await realpath(entry);
    files.push(code);
    // R8: npm's installed package layout, including scoped packages.
    const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(code);
    if (match) packages.push(match[1]!);
  }
  let launcher: string, launchArgs: string[];
  if (process.platform === "darwin") {
    launcher = "/usr/bin/sandbox-exec";
    launchArgs = ["-p", seatbeltProfile({ node: executable, roots: packages, libraries: files }), executable, ...args];
  } else if (process.platform === "linux") {
    // R8 C-03/C-04/C-06: empty read-only mount namespace, private network and PID namespaces,
    // no capabilities, and a seccomp listener authorizes only the first exec.
    launcher = "/usr/bin/bwrap";
    const restrict = fileURLToPath(new URL("./language-server-sandbox", import.meta.url));
    const mounts = [...new Set([executable, restrict, ...files, ...packages,
      ...["/lib", "/lib64", "/usr/lib", "/etc/ld.so.cache", "/dev/urandom"].filter(p => existsSync(p))])];
    // --unshare-all only tries a user namespace; --disable-userns requires the outer one explicitly.
    launchArgs = ["--unshare-all", "--unshare-user", "--die-with-parent", "--new-session", "--disable-userns", "--cap-drop", "ALL",
      ...mounts.flatMap(source => ["--ro-bind", source, source]), "--proc", "/proc", "--remount-ro", "/proc",
      "--remount-ro", "/", "--", restrict, executable, ...args];
  } else {
    throw new Error("Read-only language services are unavailable on this platform");
  }
  const { signal } = control;
  signal?.throwIfAborted();
  control.assert_authority_current?.();
  return connectLanguageServer(spawn(launcher, launchArgs, { cwd: "/", env: {}, stdio: ["pipe", "pipe", "pipe"], signal, killSignal: "SIGKILL" }));
}
