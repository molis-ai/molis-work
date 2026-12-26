import { lookup as dnsLookup, resolve4, resolve6 } from "node:dns/promises";
import { isIP } from "node:net";
import { isLoopbackHostname, isPersonalNetworkAddress } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isProxyPlaceholderAddress, isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";

export interface SystemAddressRecordOptions {
  /** Treat `ENOTFOUND` the same as `ENODATA` (empty list) instead of throwing; used by the plugin network forwarder process. */
  readonly ignoreNotFound?: boolean;
}

/** Query only the requested name, using the DNS servers configured on this machine. */
export async function resolveSystemAddressRecords(hostname: string, options: SystemAddressRecordOptions = {}): Promise<string[]> {
  const noRecords = (error: NodeJS.ErrnoException): string[] => {
    if (error.code === "ENODATA" || (options.ignoreNotFound && error.code === "ENOTFOUND")) return [];
    throw error;
  };
  const [v4, v6] = await Promise.all([resolve4(hostname).catch(noRecords), resolve6(hostname).catch(noRecords)]);
  return [...v4, ...v6];
}

export interface HostFakeIpFallbackPorts {
  lookup(hostname: string): Promise<readonly string[]>;
  records(hostname: string): Promise<readonly string[]>;
  hasProxy(): boolean;
}

const defaultFakeIpFallbackPorts: HostFakeIpFallbackPorts = {
  lookup: async hostname => (await dnsLookup(hostname, { all: true })).map(entry => entry.address),
  records: resolveSystemAddressRecords,
  hasProxy: () => ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"].some(name => Boolean(process.env[name])),
};

/**
 * Mode `prefer-records-when-proxied` (models, Prologue SDK, AnySearch): behind an HTTPS/ALL proxy, prefer real configured-DNS records
 * over IPv4 fake-IP placeholders (`198.18.0.0/15`), keeping placeholders when system DNS answers only placeholders or empty (user decision
 * 2026-09-27). Never filters private addresses itself so callers and the SDK guard inspect every address returned.
 */
export async function resolveHostWithFakeIpFallback(
  hostname: string,
  ports: HostFakeIpFallbackPorts = defaultFakeIpFallbackPorts,
): Promise<readonly string[]> {
  const addresses = await ports.lookup(hostname);
  if (!ports.hasProxy() || !addresses.some(address => !address.includes(":") && isProxyPlaceholderAddress(address))) return addresses;
  const records = (await ports.records(hostname)).filter(address => !isProxyPlaceholderAddress(address));
  if (!records.length) return addresses;
  const retained = addresses.filter(address => !isProxyPlaceholderAddress(address));
  return [...new Set([...records, ...retained])];
}

export interface ResolvedHostAddress {
  readonly address: string;
  readonly family: number;
}

/**
 * Explicit fake-IP policy for public-address resolution (S-10 + user decision 2026-09-27):
 * - `"allow-placeholder"`: accept IPv4 `198.18.0.0/15` directly for approved/allowlisted hostnames without querying system DNS (still
 *   refusing IPv6 fake-IP `fdfe:dcba:9876::/48` and all non-public ranges).
 * - `"allow-ipv4-or-reverify-all"`: for allowlisted material reads — accept IPv4 `198.18.0.0/15` (and public / allowed personal-network
 *   addresses) directly without querying system DNS, while still falling back to configured DNS when every system answer is a fake-IP
 *   placeholder containing non-IPv4 placeholders (such as dual-stack `[198.18.x.x, fdfe:dcba:9876::*]` or IPv6-only `fdfe:dcba:9876::*`),
 *   failing closed with `"proxy_placeholder"` when configured DNS still returns any placeholder.
 * - `"reverify-all-placeholder"`: for arbitrary untrusted URLs in the material reader — query configured DNS only when every system
 *   lookup answer is a fake-IP placeholder (refusing mixed `[placeholder, public]` without DNS), and fail closed with
 *   `"proxy_placeholder"` when configured DNS still returns any placeholder.
 * - `"reverify-any-placeholder"`: for untrusted plugin network traffic — when all lookup answers are public or placeholder (including
 *   mixed public + placeholder), query configured DNS and dial only the verified public DNS records.
 */
export type FakeIpPolicy =
  | "allow-placeholder"
  | "allow-ipv4-or-reverify-all"
  | "reverify-all-placeholder"
  | "reverify-any-placeholder";

export type PublicAddressRejection =
  | "lookup_failed"
  | "records_failed"
  | "empty"
  | "proxy_placeholder"
  | "private_address";

export type PublicAddressResolution<T extends ResolvedHostAddress = ResolvedHostAddress> =
  | { readonly ok: true; readonly addresses: readonly T[] }
  | { readonly ok: false; readonly reason: PublicAddressRejection; readonly cause?: unknown };

export interface ResolvePublicAddressesOptions<T extends ResolvedHostAddress = ResolvedHostAddress> {
  readonly fakeIp: FakeIpPolicy;
  readonly signal?: AbortSignal;
  readonly allowPersonalNetwork?: boolean;
  readonly beforeDispatch?: () => void | Promise<void>;
  readonly lookup?: (hostname: string) => Promise<readonly T[]>;
  readonly lookupRecords?: (hostname: string, signal?: AbortSignal) => Promise<readonly ResolvedHostAddress[]>;
  readonly ignoreNotFound?: boolean;
}

function raceWithSignal<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work();
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (rejected: boolean, error: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (rejected) reject(error);
      else resolve(value!);
    };
    const onAbort = () => finish(true, signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void Promise.resolve().then(() => { signal.throwIfAborted(); return work(); })
      .then(value => finish(false, undefined, value), error => finish(true, error));
    if (signal.aborted) onAbort();
  });
}

function defaultLookup(hostname: string): Promise<readonly ResolvedHostAddress[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

/**
 * Resolves and validates the addresses a public outbound connection may pin to under an explicit `FakeIpPolicy`.
 * Preserves extra fields on `lookup` entries (such as test route bindings) when returning `lookup` answers directly.
 */
export async function resolvePublicAddresses<T extends ResolvedHostAddress = ResolvedHostAddress>(
  hostname: string,
  options: ResolvePublicAddressesOptions<T>,
): Promise<PublicAddressResolution<T>> {
  const { signal, fakeIp, allowPersonalNetwork = false } = options;
  const literal = isIP(hostname);
  const loopbackHost = isLoopbackHostname(hostname);
  const allowedAddress = (address: string, allowFakeIp: boolean) =>
    isLoopbackHostname(address, { numeric: true }) === loopbackHost
    && (isPublicAddress(address, { fakeIpProxy: allowFakeIp }) || (allowPersonalNetwork && isPersonalNetworkAddress(address)));

  if (literal !== 0) {
    await options.beforeDispatch?.();
    signal?.throwIfAborted();
    if (!allowedAddress(hostname, false)) return { ok: false, reason: "private_address" };
    return { ok: true, addresses: [{ address: hostname, family: literal } as T] };
  }

  await options.beforeDispatch?.();
  signal?.throwIfAborted();

  let system: readonly T[];
  try {
    const resolve = options.lookup ?? (defaultLookup as (name: string) => Promise<readonly T[]>);
    system = await raceWithSignal(() => resolve(hostname), signal);
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    return { ok: false, reason: "lookup_failed", cause: error };
  }

  await options.beforeDispatch?.();
  signal?.throwIfAborted();

  if (!system.length) return { ok: false, reason: "empty" };
  if (system.some(item => item.family === 0 || isIP(item.address) !== item.family)) return { ok: false, reason: "private_address" };

  if (fakeIp === "allow-placeholder") {
    if (system.some(item => !allowedAddress(item.address, true))) return { ok: false, reason: "private_address" };
    return { ok: true, addresses: system };
  }

  const fetchRecords = async (): Promise<{ readonly ok: true; readonly records: readonly ResolvedHostAddress[] } | { readonly ok: false; readonly cause: unknown }> => {
    try {
      const records = options.lookupRecords
        ? await raceWithSignal(() => options.lookupRecords!(hostname, signal), signal)
        : await raceWithSignal(async () => (await resolveSystemAddressRecords(hostname, { ignoreNotFound: options.ignoreNotFound }))
          .map(address => ({ address, family: isIP(address) })), signal);
      return { ok: true, records };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      return { ok: false, cause: error };
    }
  };

  if (fakeIp === "reverify-all-placeholder" || fakeIp === "allow-ipv4-or-reverify-all") {
    const allowDirectFakeIp = fakeIp === "allow-ipv4-or-reverify-all";
    if (system.every(item => isProxyPlaceholderAddress(item.address))
      && !(allowDirectFakeIp && system.every(item => isPublicAddress(item.address, { fakeIpProxy: true })))) {
      const fetched = await fetchRecords();
      if (!fetched.ok) return { ok: false, reason: "records_failed", cause: fetched.cause };
      signal?.throwIfAborted();
      if (fetched.records.some(item => isProxyPlaceholderAddress(item.address))) return { ok: false, reason: "proxy_placeholder" };
      if (!fetched.records.length || fetched.records.some(item => item.family === 0 || isIP(item.address) !== item.family || !allowedAddress(item.address, false))) {
        return { ok: false, reason: "private_address" };
      }
      return { ok: true, addresses: fetched.records as readonly T[] };
    }
    if (system.some(item => !allowedAddress(item.address, allowDirectFakeIp))) return { ok: false, reason: "private_address" };
    return { ok: true, addresses: system };
  }

  // `reverify-any-placeholder`: public answers pass directly; mixed public + placeholder re-verifies against configured DNS.
  if (system.every(item => allowedAddress(item.address, false))) return { ok: true, addresses: system };
  if (!system.every(item => allowedAddress(item.address, false) || isProxyPlaceholderAddress(item.address))) {
    return { ok: false, reason: "private_address" };
  }
  const fetched = await fetchRecords();
  if (!fetched.ok) return { ok: false, reason: "records_failed", cause: fetched.cause };
  signal?.throwIfAborted();
  if (!fetched.records.length || fetched.records.some(item => item.family === 0 || isIP(item.address) !== item.family || !allowedAddress(item.address, false))) {
    return { ok: false, reason: "private_address" };
  }
  return { ok: true, addresses: fetched.records as readonly T[] };
}
