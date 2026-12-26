import { resolveHostWithFakeIpFallback, type HostFakeIpFallbackPorts } from "@molis-ai/molis-work-host-base";

/**
 * Behind a proxy, prefer the name's real addresses to a proxy's placeholder answers. Under a fake-IP proxy the system DNS answers with
 * placeholders too; they then stand for the name and are kept, as without a proxy (user decision 2026-09-27: 198.18.0.0/15 is an
 * ordinary address here). The SDK checks every address returned.
 */
export function resolveModelHostname(hostname: string, ports?: HostFakeIpFallbackPorts): Promise<readonly string[]> {
  return resolveHostWithFakeIpFallback(hostname, ports);
}
