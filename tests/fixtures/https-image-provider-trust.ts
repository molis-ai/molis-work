import dnsPromises, { type LookupAddress } from "node:dns/promises";
import type { LookupOptions } from "node:dns";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

/** Every fixture image service lives under this test-only domain; the fixture's DNS answers it, and only it, with 127.0.0.1. */
export const IMAGE_FIXTURE_DOMAIN = "fixture.example";
/** Names the isolated CA file for a child process that runs a Host (preloaded with `--import` of this module). */
export const IMAGE_FIXTURE_CA_ENV = "IMAGE_FIXTURE_CA_FILE";

/** The fixture's DNS: `<name>.fixture.example` is 127.0.0.1 (IPv4 only); every other name or family is not found. */
export async function fixtureLookup(host: string, options: number | LookupOptions = {}): Promise<LookupAddress | LookupAddress[]> {
  if (!host.endsWith("." + IMAGE_FIXTURE_DOMAIN) || (typeof options === "number" ? options : options.family) === 6) throw Object.assign(new Error("fixture DNS refuses this name or family"), { code: "ENOTFOUND" });
  return typeof options === "object" && options.all ? [{ address: "127.0.0.1", family: 4 }] : { address: "127.0.0.1", family: 4 };
}

// Preloaded into a child process that runs a Host (an MCP launcher, a seed): the same process-local trust and DNS as the test's own
// process, for the life of that child. Without the variable this module only exports.
const caFile = process.env[IMAGE_FIXTURE_CA_ENV];
if (caFile) {
  setDefaultCACertificates([...getCACertificates("default"), readFileSync(caFile, "utf8")]);
  (dnsPromises as { lookup: typeof fixtureLookup }).lookup = fixtureLookup;
  syncBuiltinESMExports();
}
