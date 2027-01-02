import { continuityLocales } from "@molis-ai/molis-work-app-local-host";
import { errorCode } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import type { ActionClient, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  createLocalCollabService,
  ContinuityService,
  startServer,
  memberClientId,
  CONTINUITY_BASE_ACTIONS,
  type ProjectScope,
  type ServerOptions,
} from "@molis-ai/molis-work-module-local-collab";

export interface ServerCompositionPorts {
  homeHostUrl(homeDirectory: string): string;
  pageLocale: NonNullable<ServerOptions["pageLocale"]>;
  locales?: ServerOptions["locales"];
  continuityActions?: readonly ActionReference[];
  createActionGatewayClient(options: { url: string; homeDirectory: string; clientId: string; projectId: string }): ActionClient;
  restoreWorkAssets(bundle: unknown, destination: string): Promise<unknown>;
  readRestoredAssets(destination: string, projectId: string): Promise<unknown>;
  diagnostics: {
    debug(event: string, fields: Record<string, unknown>): void;
    warn(event: string, fields: Record<string, unknown>): void;
    error(event: string, error: unknown, fields: Record<string, unknown>): void;
  };
}

export async function runServer(args: string[], ports: ServerCompositionPorts): Promise<"serving" | "done" | "usage_error"> {
  const { createActionGatewayClient, restoreWorkAssets, readRestoredAssets, diagnostics } = ports;
  // A closed pipe is an expected consumer decision; other output failures must remain visible.
  const onOutputError = (error: NodeJS.ErrnoException) => { if (error.code !== "EPIPE") throw error; };
  process.stdout.on("error", onOutputError);
  try {
    // Keep the error listener until the actual write completes, including the early return from serve.
    function writeOutput(text: string): Promise<void> {
      return new Promise((resolve, reject) => process.stdout.write(text, error => {
        if (error && (!("code" in error) || error.code !== "EPIPE")) reject(error);
        else resolve();
      }));
    }

    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        state: { type: "string" },
        config: { type: "string" },
        "host-home": { type: "string" },
        "host-url": { type: "string" },
        port: { type: "string" },
        hostname: { type: "string" },
        origin: { type: "string" },
        cert: { type: "string" },
        key: { type: "string" },
        bundle: { type: "string" },
        destination: { type: "string" },
        project: { type: "string" },
        name: { type: "string" },
      },
    });
    const command = positionals[0] ?? "help";
    if (command === "members") {
      if (!values.state) throw Error("members requires --state");
      const collab = createLocalCollabService({ directory: resolve(values.state) });
      try { await writeOutput(JSON.stringify(collab.identity.memberAccess(), null, 2) + "\n"); }
      finally { collab.close(); }
    } else if (command === "restore") {
      if (!values.bundle || !values.destination) throw Error("restore requires --bundle and --destination");
      await writeOutput(JSON.stringify(await restoreWorkAssets(JSON.parse(await readFile(resolve(values.bundle), "utf8")), resolve(values.destination)), null, 2) + "\n");
    } else if (command === "read-assets") {
      if (!values.destination || !values.project) throw Error("read-assets requires --destination and --project");
      await writeOutput(JSON.stringify(await readRestoredAssets(resolve(values.destination), values.project), null, 2) + "\n");
    } else if (command === "serve") {
      if (!values.state || !values.config || !values["host-home"]) throw Error("serve requires --state, --config and --host-home");
      const config: unknown = JSON.parse(await readFile(resolve(values.config), "utf8"));
      if (!config || typeof config !== "object" || !("projects" in config) || !Array.isArray(config.projects)) {
        throw Error("config.projects must list explicitly selected project/artifact references");
      }
      const listenPort = values.port === undefined ? ("port" in config ? config.port : undefined) : Number(values.port);
      // R8: TCP ports are unsigned 16-bit values. Zero asks the OS for an available listener.
      if (listenPort !== undefined && (typeof listenPort !== "number" || !Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535)) {
        throw Error("Invalid collaboration server port");
      }
      const configuredProjects = config.projects;
      for (const project of configuredProjects) ContinuityService.validateProject(project as ProjectScope);
      if (Boolean(values.cert) !== Boolean(values.key)) throw Error("serve requires both --cert and --key");
      const tls = values.cert && values.key ? { cert: await readFile(resolve(values.cert), "utf8"), key: await readFile(resolve(values.key), "utf8") } : undefined;
      const state = resolve(values.state);
      await mkdir(state, { recursive: true, mode: 0o700 });
      const continuityActions = ports.continuityActions ?? CONTINUITY_BASE_ACTIONS;
      const hostHome = resolve(values["host-home"]);
      const collab = createLocalCollabService({
        directory: state,
        actions: ({ projectId, memberId, validate, signal }) => {
          const clientId = memberClientId(memberId);
          return {
            client: createActionGatewayClient({ url: values["host-url"] ?? ports.homeHostUrl(hostHome), homeDirectory: hostHome, clientId, projectId }),
            caller: {
              actor_id: clientId, project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId },
              permissions: [], allowed_actions: continuityActions, validate_authority: validate, signal,
            },
          };
        },
      });
      let transport: Awaited<ReturnType<typeof startServer>> | undefined;
      try {
        const { identity, continuity } = collab;
        const ownerFile = join(state, "owner.json");
        let owner: { id: string; display_name: string };
        try {
          owner = JSON.parse(await readFile(ownerFile, "utf8"));
          if (!identity.hasMember(owner.id)) throw Error("owner record does not match server database");
        } catch (error) {
          if (errorCode(error) !== "ENOENT") throw error;
          owner = identity.createMember(values.name ?? "Owner");
          await writeFile(ownerFile, JSON.stringify(owner), { mode: 0o600, flag: "wx" });
        }
        collab.transaction(() => {
          const allowed = new Set<string>();
          for (const project of configuredProjects) {
            continuity.registerProject(project as ProjectScope, owner.id);
            allowed.add((project as ProjectScope).id);
          }
          // Configuration is the current transport allowlist, not an append-only registry.
          // Keep receipts/history, but removed projects cannot be reached through old devices or invitations.
          continuity.closeProjectsExcept(allowed);
        });
        const bootstrap = identity.code("bootstrap", owner.id);
        await writeFile(join(state, "connect.json"), JSON.stringify(bootstrap, null, 2), { mode: 0o600 });
        const running = await startServer({
          pageLocale: ports.pageLocale, locales: ports.locales ?? continuityLocales, ...collab.serverOptions(),
          port: listenPort, hostname: values.hostname, publicOrigin: values.origin, tls,
        });
        transport = running;
        const address = running.server.address();
        if (address && typeof address === "object") diagnostics.debug("listening", { address: address.address, port: address.port, tls: Boolean(tls) });
        await writeOutput(`Molis Work Server: ${running.origin}/continuity\nOwner pairing code: ${join(state, "connect.json")} (10 minutes)\nHost action client: ${memberClientId(owner.id)}\nRequired action grants: ${continuityActions.map(a => a.capability_id).join(", ")}\n`);
        let closing = false;
        const close = async (signal: "SIGINT" | "SIGTERM") => {
          if (closing) {
            diagnostics.warn("shutdown_forced", { signal, remaining_cleanup_skipped: true });
            process.exit(signal === "SIGINT" ? 130 : 143);
          }
          closing = true;
          let exitCode = 0;
          try { await running.close(); }
          catch (error) { exitCode = 1; diagnostics.error("shutdown_failed", error, { phase: "transport" }); }
          try { collab.close(); }
          catch (error) { exitCode = 1; diagnostics.error("shutdown_failed", error, { phase: "storage" }); }
          process.exit(exitCode);
        };
        process.on("SIGINT", () => close("SIGINT"));
        process.on("SIGTERM", () => close("SIGTERM"));
        return "serving";
      } catch (error) {
        try { await transport?.close(); } finally { collab.close(); }
        throw error;
      }
    } else {
      await writeOutput(`serve --state DIR --config FILE --host-home DIR [--host-url URL] [--port PORT]\nFor LAN add --hostname ADDRESS --origin https://ADDRESS:PORT --cert FILE --key FILE\nmembers --state DIR\nrestore --bundle FILE --destination DIR\nread-assets --destination DIR --project SOURCE_PROJECT_ID\n`);
    }

    return ["help", "members", "restore", "read-assets"].includes(command) ? "done" : "usage_error";
  } finally {
    process.stdout.off("error", onOutputError);
  }
}
