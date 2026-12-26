import { resolve4, resolve6 } from "node:dns/promises";

/** Query only the requested name, using the DNS servers configured on this machine. */
export async function resolveSystemAddressRecords(hostname: string): Promise<string[]> {
  const noRecords = (error: NodeJS.ErrnoException): string[] => {
    if (error.code === "ENODATA") return [];
    throw error;
  };
  const [v4, v6] = await Promise.all([resolve4(hostname).catch(noRecords), resolve6(hostname).catch(noRecords)]);
  return [...v4, ...v6];
}
