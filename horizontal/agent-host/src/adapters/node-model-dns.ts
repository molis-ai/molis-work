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

/** Replace a proxy's placeholder answers only. The SDK checks every remaining and replacement address. */
export async function resolveModelHostname(hostname: string, ports: ModelDnsPorts = nodeDns): Promise<readonly string[]> {
  const addresses = await ports.lookup(hostname);
  if (!ports.hasProxy() || !addresses.some(address => !address.includes(":") && isProxyPlaceholderAddress(address))) return addresses;
  const records = await ports.records(hostname);
  if (!records.length || records.some(isProxyPlaceholderAddress)) throw new Error("系统 DNS 没有返回可验证的地址");
  const retained = addresses.filter(address => !isProxyPlaceholderAddress(address));
  return [...new Set([...records, ...retained])];
}
