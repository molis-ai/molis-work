import { isProxyPlaceholderAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { lookup, resolve4, resolve6 } from "node:dns/promises";

interface ModelDnsPorts {
  lookup(hostname: string): Promise<readonly string[]>;
  records(hostname: string): Promise<readonly string[]>;
  hasProxy(): boolean;
}

/** Query only the requested name, using the DNS servers configured on this machine. */
export async function resolveSystemAddressRecords(hostname: string): Promise<string[]> {
  const noRecords = (error: NodeJS.ErrnoException): string[] => {
    if (error.code === "ENODATA") return [];
    throw error;
  };
  const [v4, v6] = await Promise.all([resolve4(hostname).catch(noRecords), resolve6(hostname).catch(noRecords)]);
  return [...v4, ...v6];
}

const nodeDns: ModelDnsPorts = {
  lookup: async hostname => (await lookup(hostname, { all: true })).map(entry => entry.address),
  records: resolveSystemAddressRecords,
  hasProxy: () => ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"].some(name => Boolean(process.env[name])),
};

/**
 * Behind a proxy, prefer the name's real addresses to a proxy's placeholder answers. Under a fake-IP proxy the system DNS answers with
 * placeholders too; they then stand for the name and are kept, as without a proxy (user decision 2026-09-27: 198.18.0.0/15 is an
 * ordinary address here). The SDK checks every address returned.
 */
export async function resolveModelHostname(hostname: string, ports: ModelDnsPorts = nodeDns): Promise<readonly string[]> {
  const addresses = await ports.lookup(hostname);
  if (!ports.hasProxy() || !addresses.some(address => !address.includes(":") && isProxyPlaceholderAddress(address))) return addresses;
  const records = (await ports.records(hostname)).filter(address => !isProxyPlaceholderAddress(address));
  if (!records.length) return addresses;
  const retained = addresses.filter(address => !isProxyPlaceholderAddress(address));
  return [...new Set([...records, ...retained])];
}
