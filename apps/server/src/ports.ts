import type { ActionClient, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
export interface ServerCompositionPorts {
  homeHostUrl(homeDirectory: string): string;
  pageLocale: NonNullable<import("@molis-ai/molis-work-module-local-collab").ServerOptions["pageLocale"]>;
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
