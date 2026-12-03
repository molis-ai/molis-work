/**
 * What is left of the per-plugin sandbox after batch 113 X-2a ①: every installed plugin is a code package that runs in the Home's one
 * ExtensionHost, so the runner, broker, worker and Seatbelt profile are gone. The installed-package Host's capability and network ports
 * (`installed-plugin-catalog.ts`, `installed-plugin-network.ts`) still answer in these shapes until X-2b merges them into the main Host.
 */
import type { SandboxIdentity, SandboxJson, SandboxNetworkRequest, SandboxNetworkResponse } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';

/** A refusal from the Host's own ports. Only trusted Host errors carry `outcome`. */
export class SandboxError extends Error {
  constructor(readonly code: string, message: string, readonly outcome?: 'unknown') { super(message); this.name = 'SandboxError'; }
}

export interface SandboxServiceContext {
  readonly identity: Readonly<SandboxIdentity>; readonly signal: AbortSignal; readonly operationId: string;
  /** Recheck the original Host invocation after waits and immediately before a side effect. */
  beforeEffect?(): Promise<void>;
}

export interface SandboxServices {
  capability?: { call(context: SandboxServiceContext, id: string, input: SandboxJson): Promise<SandboxJson> };
  network?: { request(context: SandboxServiceContext, request: SandboxNetworkRequest, authorization: { domains: string[]; secretRefs: string[] }): Promise<SandboxNetworkResponse> };
}
