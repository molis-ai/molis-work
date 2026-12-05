import type { Server } from "node:http";
import type { AccountEnvironmentConfig } from "@molis-ai/molis-work-contracts/services/account";

export function trialAccountConfig(
  authOrigin: string,
  productOrigin: string,
  applicationId?: string,
  clientId?: string,
): AccountEnvironmentConfig;

type TrialHook = (userId: string) => void | Promise<void>;

export function createTrialAuthPeer(options: {
  configuration: () => AccountEnvironmentConfig;
  user?: () => string;
  stateFile?: string;
  waits?: { identity?: TrialHook; token?: TrialHook };
}): { fetch: typeof fetch };

export function createTrialAuthServer(options: { webOrigin: string; stateFile?: string }): Server;
