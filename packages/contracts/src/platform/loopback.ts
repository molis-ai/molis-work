import ports from "./local-service-ports.json" with { type: "json" };

/**
 * "Is this address this machine?", written once. The control entry, the sockets, the action gateway, the OAuth return
 * addresses and the endpoint checks of the connectors all ask it; before, each wrote its own list and the lists differed
 * (specs/archive/repository-anti-corruption §6, security invariant S-09). These checks perform no I/O.
 *
 * It answers about names only. It never resolves DNS: `localhost` is accepted where a caller allows names, because the
 * browser and the desktop shell address the host by it, and refused where a caller asks for `numeric` (a process talking
 * to the host, which has no reason to trust a resolver).
 *
 * It also keeps the one list of names public DNS never answers for ({@link isLocalOnlyHostname}): the connector declarations,
 * the material reader and the release sync origin refuse them by name.
 *
 * It also writes this machine's addresses once: the address the Host listens on, its default port and the origin of a service here
 * ({@link loopbackOrigin}); nothing else spells out `127.0.0.1` by hand.
 */
/** The spellings of this machine that count, as `URL.hostname` writes them. */
export type LoopbackHostname = "127.0.0.1" | "localhost" | "[::1]";

/** Every spelling {@link isLoopbackHostname} accepts in `URL.hostname` form, numeric IPv4 first. */
export const LOOPBACK_HOSTNAMES: readonly LoopbackHostname[] = Object.freeze(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The address the Host and the local services it runs listen on and are reached at: numeric IPv4 loopback, never a name a resolver
 * answers, never a wildcard (S-01).
 */
export const LOOPBACK_BIND_HOST = "127.0.0.1" satisfies LoopbackHostname;

/** R8: resident Host default (RES-07). The port the Host listens on when nothing else is configured or recorded (it falls back to the next free port when this one is taken). */
export const DEFAULT_HOST_PORT = 4173;

/** R8: E5 local service presets. Explicit Host/CLI configuration selects another port. */
export const DEFAULT_LOCAL_SERVICE_PORTS = Object.freeze(ports);

export interface LoopbackOriginOptions {
  /** Which spelling of this machine; {@link LOOPBACK_BIND_HOST} when not given. */
  readonly hostname?: LoopbackHostname;
  /** `http` when not given; `ws` for a DevTools or socket endpoint on this machine. */
  readonly scheme?: "http" | "ws";
}

/**
 * The origin of a service on this machine, `http://127.0.0.1:<port>` unless told otherwise: no credentials, path, query or trailing slash.
 * Throws a `RangeError` for a port outside 1–65535, so a missing or garbled port never becomes an address.
 */
export function loopbackOrigin(port: number, options: LoopbackOriginOptions = {}): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError(`Not a TCP port: ${port}`);
  return `${options.scheme ?? "http"}://${options.hostname ?? LOOPBACK_BIND_HOST}:${port}`;
}

export interface LoopbackOptions {
  /** Only the numeric loopback addresses (127.0.0.1 and ::1); `localhost` is refused. */
  readonly numeric?: boolean;
}

/** `URL.hostname` without the brackets it keeps round an IPv6 address: what a resolver, a socket and `isIP` take. */
export const bareHostname = (hostname: string): string => hostname.replace(/^\[|\]$/gu, "");

/**
 * Whether a hostname is a loopback address. Takes the spelling of `URL.hostname` (an IPv6 address keeps its brackets) and
 * the bare IPv6 form that people write in configuration. Nothing else counts: not 127.0.0.2, not 0.0.0.0, not
 * `localhost.` or `foo.localhost`, not an IPv4-mapped IPv6 address.
 */
export function isLoopbackHostname(hostname: string, options: LoopbackOptions = {}): boolean {
  // Self-contained: the Workbench browser program carries this function's source as is, so it reads no module-level name.
  const name = hostname.toLowerCase();
  return name === "127.0.0.1" || name === "[::1]" || name === "::1" || (!options.numeric && name === "localhost");
}

// C-04 safety floor (R8): the names public DNS never answers for. `localhost` and its subdomains are this machine (RFC 6761);
// the rest name the person's own network or no network at all: mDNS `.local` (RFC 6762), `.internal` (reserved for private use),
// `.home.arpa` (RFC 8375) under the infrastructure zone `.arpa`, the never-delegated `.lan`, `.home` and `.corp`, and Tor's `.onion` (RFC 7686).
const MACHINE_SUFFIXES = Object.freeze(["localhost"]);
const LOCAL_ONLY_SUFFIXES = Object.freeze([...MACHINE_SUFFIXES, "local", "internal", "arpa", "lan", "home", "corp", "onion"]);

export interface LocalOnlyHostnameOptions {
  /** Only the names of this machine: the loopback spellings, `localhost` and its subdomains. The person's network names are not counted. */
  readonly machineOnly?: boolean;
}

/**
 * Whether a hostname names this machine or a network public DNS does not reach, so that a public-only address can refuse it by
 * name before anything is looked up (C-04). True for every {@link isLoopbackHostname} spelling and for a name that is, or ends
 * in a label of, a local-only suffix; case and trailing dots do not matter (`Printer.Local.` counts). It answers about names only:
 * an address literal such as 10.0.0.1 is the public-address table's to judge, and a public name that resolves to a private address
 * is the resolver check's. A `false` never means "public": it means "not local by its name".
 */
export function isLocalOnlyHostname(hostname: string, options: LocalOnlyHostnameOptions = {}): boolean {
  const name = hostname.toLowerCase().replace(/\.+$/u, "");
  if (isLoopbackHostname(name)) return true;
  return (options.machineOnly ? MACHINE_SUFFIXES : LOCAL_ONLY_SUFFIXES).some(suffix => name === suffix || name.endsWith(`.${suffix}`));
}

// URL.hostname normalizes IPv6 spellings and includes the brackets. These exact ULAs serve cloud metadata or workload credentials.
const CLOUD_METADATA_HOSTS = Object.freeze(["[fd00:ec2::254]", "[fd20:ce::254]", "[fd00:c1::a9fe:a9fe]", "[fd00:ec2::23]"]);

/** Numeric loopback, RFC 1918 or IPv6 unique-local unicast on a person's network (C-04).
 * Link-local and cloud metadata addresses stay outside this set. */
export function isPersonalNetworkAddress(address: string): boolean {
  if (isLoopbackHostname(address, { numeric: true })) return true;
  if (address.includes(":")) {
    if (!/^[0-9a-f:]+$/iu.test(address)) return false;
    try {
      const host = new URL(`http://[${address}]/`).hostname;
      return /^\[f[cd][0-9a-f]{2}:/u.test(host) && !CLOUD_METADATA_HOSTS.includes(host);
    } catch { return false; }
  }
  const octets = address.split(".");
  if (octets.length !== 4 || !octets.every(octet => /^(?:0|[1-9]\d{0,2})$/u.test(octet) && Number(octet) <= 255)) return false;
  const first = Number(octets[0]), second = Number(octets[1]);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

/** A URL that is plain HTTP on a loopback host. Credentials, path, query and fragment are the caller's own rules. */
export function isLoopbackHttpUrl(url: URL, options: LoopbackOptions = {}): boolean {
  return url.protocol === "http:" && isLoopbackHostname(url.hostname, options);
}

/**
 * A loopback HTTP origin and nothing more: plain HTTP, a loopback host, no credentials, no path, no query, no fragment.
 * What a service address, an OAuth return address or a gateway destination has to be.
 */
export function isLoopbackHttpOrigin(url: URL, options: LoopbackOptions = {}): boolean {
  return isLoopbackHttpUrl(url, options) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash;
}

/**
 * Whether a URL carries a credential: a user name or password, or a query parameter named like one.
 * Word list: guards C-02; a match only refuses the address, never lets one through.
 */
export function urlCarriesCredentials(url: URL): boolean {
  return Boolean(url.username || url.password)
    || [...url.searchParams.keys()].some(key => /^(auth|authorization|password|secret|token|access_token|refresh_token|api[_-]?key)$/iu.test(key));
}

/** A canonical HTTP origin pinned to the numeric IPv4 listener (S-125); port zero cannot identify a listening service. */
export function isLocalServiceOrigin(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && url.origin === value && url.protocol === "http:" && url.hostname === LOOPBACK_BIND_HOST
    && url.port !== "0";
}

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}|0))?$/iu;

/**
 * The `host:port` a request's Host header names when it names this machine, else null (a missing, malformed or foreign
 * Host). A server that answers only these cannot be reached through a DNS name an attacker controls (DNS rebinding).
 */
export function loopbackHost(hostHeader: string | undefined | null): string | null {
  const value = hostHeader?.trim();
  if (!value) return null;
  const match = LOOPBACK_HOST.exec(value);
  if (!match) return null;
  if (match[1] !== undefined && Number(match[1]) > 65535) return null;
  try {
    const parsed = new URL(`http://${value}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return isLoopbackHostname(parsed.hostname) ? parsed.host : null;
  } catch {
    return null;
  }
}
