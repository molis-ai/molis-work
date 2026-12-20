import path from "node:path";
import { codeIntelligenceReadiness, documentSymbols, installedLanguageServer, serverFor } from "@molis-ai/molis-work-service-code-intelligence";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { workspaceReadActions, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { ProjectWorkspaceFiles } from "./project-capabilities.js";
import { codeIntelligenceConfig } from "./language-server-settings.js";
import { confinedLanguageServer } from "./workspace-language-server.js";

export function workspaceLanguageHandlers(home: string | undefined, files: ProjectWorkspaceFiles) {
  const config = () => codeIntelligenceConfig(home);
  const findProgram = (name: string) => resolveLocalExecutable(name, process.env.PATH ?? "");
  return [
    bindActionHandler(workspaceReadActions.readiness, async ({ workspace_id }, caller) => {
      const settings = config();
      if (settings?.problem) throw new Error("Language readiness unavailable");
      return codeIntelligenceReadiness({ servers: settings?.servers ?? [], findProgram,
        tools: settings && { root: settings.toolsRoot, registry: settings.registry },
        listFiles: async sub => {
          const result = await files.read(caller.project_id!, { workspace_id, path: sub ? [sub] : [], kind: "directory" }, caller);
          caller.assert_authority_current?.();
          if (sub && (result.outcome === "missing" || result.outcome === "unsupported")) return [];
          if (result.outcome !== "directory" || result.truncated) throw new Error("Language readiness unavailable");
          return result.entries.filter(entry => entry.kind === "file").map(entry => entry.name);
        },
      });
    }),
    bindActionHandler(workspaceReadActions.symbols, async ({ workspace_id, path: segments }, caller): Promise<WorkspaceSymbols> => {
      const file = await files.read(caller.project_id!, { workspace_id, path: segments, kind: "text" }, caller);
      if (file.outcome !== "text") return { outcome: "unreadable" };
      const settings = config();
      if (settings?.problem) return { outcome: "service-unavailable" };
      const document = path.join("/", ...segments);
      const found = serverFor(settings?.servers ?? [], document);
      if (!found || !settings) return { outcome: "no-service" };
      const installed = await installedLanguageServer(found.spec, findProgram, { root: settings.toolsRoot, registry: settings.registry });
      if (!installed) return { outcome: "no-service" };
      caller.assert_authority_current?.();
      try {
        const client = await confinedLanguageServer(installed.command, found.spec, caller);
        try {
          const symbols = await documentSymbols(client, found.spec, { path: document, text: file.text, languageId: found.languageId });
          return { outcome: "symbols", fingerprint: file.fingerprint, symbols };
        } finally { await client.close(); }
      } catch {
        return { outcome: "service-unavailable" };
      } finally { caller.signal?.throwIfAborted(); caller.assert_authority_current?.(); }
    }),
  ];
}
