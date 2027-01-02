#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import type { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { createDesktopWebHost } from "@molis-ai/molis-work-app-desktop";
import { DEFAULT_WEB_LOCALE, finishMcpWebStartup, HOST_CANDIDATE_PORTS, HOST_PORT_SPAN, hostInstaller, installHostUiText, isLoopbackPortAvailable, lastUsedLocale, reportMcpWebStartupFailure, reportSqliteVersion, resolveConfiguredHome, selectAvailableHostPort, watchMcpWebStartup } from "@molis-ai/molis-work-app-local-host";
import { hostLog, runWithLocale } from "@molis-ai/molis-work-host-base";
import { say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { completeServiceEnvironment } from "@molis-ai/molis-work-service-runtime-host";
import { LOOPBACK_BIND_HOST, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
export type { WebServerOptions } from "@molis-ai/molis-work-app-local-host";
export { resolveWebControlToken, WEB_CONTROL_TOKEN_RELATIVE_PATH } from "@molis-ai/molis-work-app-local-host";

export const createMolisWorkWebServer = createDesktopWebHost({ ptyClientFilePath });

function ptyClientFilePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "pty-client.js"),
    path.resolve(here, "../../../../dist/web/pty-client.js"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

/** Missing flags use the defaults. A flag without its own value must not select a different Home or port. */
function flag(args: string[], name: string): string | null | undefined {
  let value: string | undefined;
  for (const [index, arg] of args.entries()) {
    if (arg !== name && !arg.startsWith(name + "=")) continue;
    if (value !== undefined) return null;
    value = arg === name ? args[index + 1] : arg.slice(name.length + 1);
    if (!value?.trim() || (arg === name && value.startsWith("--"))) return null;
  }
  return value;
}

function resolveLauncherLocale(home: string): string {
  try {
    return lastUsedLocale(home);
  } catch {
    // Missing or unreadable preference falls back to the platform default.
    return DEFAULT_WEB_LOCALE;
  }
}

function launcherText(locale: string) {
  installHostUiText();
  const read = (key: string, args?: Record<string, string>) =>
    say.text({ owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) }, { locale });
  return {
    unsupportedFlag: (arg: string) => read("workbench.web-launcher.unsupported-flag", { flag: arg }),
    portsOccupied: read("workbench.web-launcher.ports-occupied", { addresses: `${LOOPBACK_BIND_HOST}:${HOST_PORT_SPAN}` }),
    invalidHome: read("workbench.web-launcher.invalid-home"),
    invalidPort: read("workbench.web-launcher.invalid-port"),
    invalidMcpConfig: read("workbench.web-launcher.invalid-mcp-config"),
    projectListNote: read("workbench.web-launcher.project-list-note"),
  };
}

const modulePath = fileURLToPath(import.meta.url);
const requestedModulePath = process.argv[1] ? path.resolve(process.argv[1]) : null;
const isMain = requestedModulePath != null && (() => {
  try {
    return fs.realpathSync(modulePath) === fs.realpathSync(requestedModulePath);
  } catch {
    return modulePath === requestedModulePath;
  }
})();
if (isMain) {
  const args = process.argv.slice(2);
  const homeArgument = flag(args, "--home");
  const explicitPort = flag(args, "--port");
  const home = homeArgument === null ? null : resolveConfiguredHome(homeArgument ? path.resolve(homeArgument) : undefined);
  const locale = home === null ? DEFAULT_WEB_LOCALE : resolveLauncherLocale(home);
  const words = launcherText(locale);
  const unsupported = ["--db", "--project-id", "--demo"].find(name => args.some(arg => arg === name || arg.startsWith(name + "=")));
  const badPort = explicitPort !== undefined && (explicitPort === null || !/^\d+$/u.test(explicitPort) || Number(explicitPort) > 65535);
  if (!home || badPort || unsupported) {
    const reason = unsupported ? words.unsupportedFlag(unsupported) : !home ? words.invalidHome : words.invalidPort;
    if (!reportMcpWebStartupFailure(new Error(reason))) console.error(reason);
    process.exitCode = 1;
  } else {
    try {
    // Whoever started this service, it goes by the person's own setup: their search path, proxy and certificates.
    await completeServiceEnvironment();
    const port = explicitPort !== undefined ? Number(explicitPort) : await selectAvailableHostPort();
    if (port === null) throw new Error(words.portsOccupied);
    const mcpStartup = process.env.MOLIS_WORK_MCP_WEB_STARTUP === "1";
    if (mcpStartup && (!homeArgument || !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error(words.invalidMcpConfig);
    if (homeArgument && process.env.MOLIS_WORK_DESKTOP_PID && args.includes("--desktop-bootstrap")) {
      await hostInstaller.prepareDesktopHome(home);
    }
    const server = createMolisWorkWebServer({
      ...(homeArgument ? { homeDirectory: path.resolve(homeArgument) } : {}),
    });
    const connections = new Map<Socket, Promise<void>>();
    server.on("connection", socket => {
      const closed = new Promise<void>(resolve => {
        socket.once("close", () => { connections.delete(socket); resolve(); });
      });
      connections.set(socket, closed);
    });
    let shutdownStarted = false;
    let stopStartupWatch = () => {};
    const shutdown = () => {
      if (shutdownStarted) return;
      shutdownStarted = true;
      stopStartupWatch();
      const deadline = setTimeout(() => {
        hostLog.error("web", "shutdown_timed_out", undefined, { deadline_ms: 12_000, remaining_cleanup_skipped: true });
        process.exit(1);
      }, 12_000);
      let drain: NodeJS.Immediate | undefined;
      const finish = (success: boolean, error?: unknown) => {
        clearTimeout(deadline);
        clearImmediate(drain);
        if (!success) hostLog.error("web", "shutdown_failed", error);
        process.exit(success ? 0 : 1);
      };
      try {
        server.close((error) => {
          if (error) { finish(false, error); return; }
          // Node's listener-close callback may precede the sockets' cancellation/close hooks.
          void Promise.all(connections.values()).then(() => finish(true), error => finish(false, error));
        });
        server.closeIdleConnections();
        // Let the owners' early stream stops finish first. Active HTTP and upgraded sockets must not block close/Host cleanup.
        drain = setImmediate(() => {
          try {
            server.closeAllConnections();
            for (const socket of connections.keys()) socket.destroy();
          } catch (error) { finish(false, error); }
        });
      } catch (error) {
        finish(false, error);
      }
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    const listenWithRetry = async (preferred: number, allowFallback: boolean): Promise<number> => {
      const candidates = allowFallback
        ? [preferred, ...HOST_CANDIDATE_PORTS.filter(candidate => candidate !== preferred)]
        : [preferred];
      let lastError: unknown;
      for (const candidate of candidates) {
        if (allowFallback && !(await isLoopbackPortAvailable(candidate))) continue;
        try {
          await new Promise<void>((resolveListen, rejectListen) => {
            const onError = (error: NodeJS.ErrnoException) => {
              server.off("listening", onListening);
              rejectListen(error);
            };
            const onListening = () => {
              server.off("error", onError);
              resolveListen();
            };
            server.once("error", onError);
            server.once("listening", onListening);
            // Loopback only (security invariant S-01).
            server.listen(candidate, LOOPBACK_BIND_HOST);
          });
          return candidate;
        } catch (error) {
          lastError = error;
          if (!allowFallback || (error as NodeJS.ErrnoException)?.code !== "EADDRINUSE") throw error;
        }
      }
      throw lastError ?? new Error(words.portsOccupied);
    };
    const listeningPort = await listenWithRetry(port, explicitPort === undefined);
    if (mcpStartup) {
      server.once("error", error => { reportMcpWebStartupFailure(error); shutdown(); });
      stopStartupWatch = watchMcpWebStartup(path.resolve(homeArgument!), loopbackOrigin(listeningPort), shutdown);
      finishMcpWebStartup();
    }
    // The line below names the address the socket really got, so a launcher that ever bound wider
    // would say so, and tests/security-invariants-local-entry.test.ts reads it.
    const bound = server.address();
    const host = bound && typeof bound === "object" ? (bound.family === "IPv6" ? `[${bound.address}]` : bound.address) : LOOPBACK_BIND_HOST;
    console.log(`Molis Work Web: http://${host}:${bound && typeof bound === "object" ? bound.port : listeningPort}`);
    console.log(words.projectListNote);
    // Said beside the start lines, once; it does not change what the Host does (the plugin statement check refuses on its own).
    const sqliteNotice = runWithLocale(locale, () => reportSqliteVersion());
    if (sqliteNotice) console.log(sqliteNotice);
    } catch (error) {
      if (!reportMcpWebStartupFailure(error)) throw error;
      process.exitCode = 1;
    }
  }
}
