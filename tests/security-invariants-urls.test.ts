// Security invariants S-09 .. S-11 (docs/system/SECURITY-INVARIANTS.md): what the host accepts as an address or a path from outside.
//   S-09  "is this the local machine?" is one function; every place that asks it refuses the spellings that are not
//   S-10  an address a plugin or a feed asks the host to fetch is a public one: private, mapped and transition spellings are refused
//   S-11  a path an outside party names stays inside the directory it was given
// Public entries only (tests may not reach into package sources: pnpm health:check).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ModelProviderStore, createModelProviderTables } from "@molis-ai/molis-work-service-models";
import { readProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { isLocalOnlyHostname, isLoopbackHostname, isLoopbackHttpOrigin, isLoopbackHttpUrl, LOOPBACK_BIND_HOST, LOOPBACK_HOSTNAMES, loopbackHost, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { ConnectorConnectionStore } from "@molis-ai/molis-work-service-connectors";
import { CONNECTOR_CONNECTIONS_SCHEMA } from "@molis-ai/molis-work-service-connectors/testing";
import { isDisallowedResolvedAddress, normalizeCustomRssFeedUrl } from "@molis-ai/molis-work-integration-catalog";
import { ADDRESSES_NEVER_PUBLIC, ADDRESSES_PUBLIC } from "./fixtures/public-address-policy.js";

// ---- S-09 ------------------------------------------------------------------------------------------------------

test("S-09 only the loopback spellings count as the local machine; names that merely contain one, other loopback numbers and mapped forms do not", () => {
  for (const name of ["127.0.0.1", "localhost", "LOCALHOST", "[::1]", "::1"]) assert.equal(isLoopbackHostname(name), true, name);
  for (const name of ["127.0.0.1", "[::1]", "::1"]) assert.equal(isLoopbackHostname(name, { numeric: true }), true, `${name} (numeric)`);
  assert.equal(isLoopbackHostname("localhost", { numeric: true }), false, "a process that talks to the host does not trust a resolver");
  for (const name of ["127.0.0.2", "127.1", "0.0.0.0", "[::]", "::", "10.0.0.1", "192.168.1.1", "localhost.", "foo.localhost", "localhost.evil.example", "127.0.0.1.evil.example", "evil.example",
    "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "0:0:0:0:0:0:0:1", " 127.0.0.1", "127.0.0.1 ", "127.0.0.1:4173", "", "2130706433"]) {
    assert.equal(isLoopbackHostname(name), false, JSON.stringify(name));
  }
  // The WHATWG parser turns the numeric spellings of 127.0.0.1 into the dotted form before anything is asked.
  assert.equal(isLoopbackHttpUrl(new URL("http://2130706433/")), true);
  assert.equal(isLoopbackHttpUrl(new URL("http://0x7f.0.0.1/")), true);
  assert.equal(isLoopbackHttpUrl(new URL("http://[0:0:0:0:0:0:0:1]/")), true);
  assert.equal(isLoopbackHttpUrl(new URL("http://[::ffff:127.0.0.1]/")), false);
});

test("S-09 C-04 a name public DNS never answers for is local-only by its name, whatever its case or trailing dots; look-alike public names are not", () => {
  for (const name of ["127.0.0.1", "localhost", "LOCALHOST", "[::1]", "::1", "localhost.", "Localhost..", "foo.localhost", "A.B.LOCALHOST.", "printer.local", "Printer.Local.",
    "metadata.google.internal", "router.home.arpa", "1.0.0.127.in-addr.arpa", "nas.lan", "box.home", "intranet.corp", "hidden.onion", "local", "internal"]) {
    assert.equal(isLocalOnlyHostname(name), true, name);
  }
  for (const name of ["example.com", "example.com.", "localhost.evil.example", "local.example.com", "internal.example", "home.arpa.example", "notlocal", "mylocalhost",
    "evil-localhost", "printer-local", "arpa-mirror.example", "127.0.0.1.evil.example", "127.0.0.2", "10.0.0.1", "0.0.0.0", "[::ffff:127.0.0.1]", ""]) {
    assert.equal(isLocalOnlyHostname(name), false, JSON.stringify(name));
  }
  // This machine alone: the loopback spellings and `localhost` with its subdomains; the person's network names are not counted.
  for (const name of ["127.0.0.1", "[::1]", "LOCALHOST.", "foo.localhost"]) assert.equal(isLocalOnlyHostname(name, { machineOnly: true }), true, name);
  for (const name of ["printer.local", "router.home.arpa", "metadata.google.internal", "nas.lan", "example.com"]) assert.equal(isLocalOnlyHostname(name, { machineOnly: true }), false, name);
});

test("S-09 a loopback origin is plain HTTP on a loopback host with no credentials, path, query or fragment", () => {
  for (const value of ["http://127.0.0.1", "http://127.0.0.1:4173", "http://127.0.0.1:4173/", "http://[::1]:4173/", "http://localhost:4173"]) assert.equal(isLoopbackHttpOrigin(new URL(value)), true, value);
  for (const value of ["https://127.0.0.1", "http://127.0.0.1/path", "http://127.0.0.1/?q=1", "http://127.0.0.1/#x", "http://user@127.0.0.1", "http://user:pass@127.0.0.1", "http://127.0.0.1.evil.example",
    "http://evil.example", "http://evil.example@127.0.0.1.evil.example", "http://0.0.0.0", "ws://127.0.0.1"]) assert.equal(isLoopbackHttpOrigin(new URL(value)), false, value);
  assert.equal(isLoopbackHttpOrigin(new URL("http://localhost:4173"), { numeric: true }), false);
  assert.equal(isLoopbackHttpOrigin(new URL("http://127.0.0.1:4173"), { numeric: true }), true);
});

test("S-09 the origin builder writes only loopback origins: numeric by default, every accepted spelling on request, never a bad port", () => {
  assert.equal(loopbackOrigin(4173), "http://127.0.0.1:4173");
  assert.equal(isLoopbackHostname(LOOPBACK_BIND_HOST, { numeric: true }), true, "the Host listens on a numeric loopback address");
  assert.equal(new URL(loopbackOrigin(4173)).origin, loopbackOrigin(4173), "an origin and nothing more");
  for (const hostname of LOOPBACK_HOSTNAMES) {
    assert.equal(isLoopbackHostname(hostname), true, hostname);
    assert.equal(isLoopbackHttpOrigin(new URL(loopbackOrigin(65_535, { hostname }))), true, hostname);
  }
  assert.equal(loopbackOrigin(9222, { scheme: "ws" }), "ws://127.0.0.1:9222");
  for (const port of [0, -1, 65_536, 1.5, Number.NaN]) assert.throws(() => loopbackOrigin(port), RangeError, String(port));
});

test("S-09 a Host header names this machine or nothing: foreign, malformed, userinfo and prefix tricks all give null", () => {
  assert.equal(loopbackHost("127.0.0.1:4173"), "127.0.0.1:4173");
  assert.equal(loopbackHost("LOCALHOST:4173"), "localhost:4173");
  assert.equal(loopbackHost("[::1]:4173"), "[::1]:4173");
  assert.equal(loopbackHost(" 127.0.0.1:4173 "), "127.0.0.1:4173");
  for (const value of [
    undefined, null, "", "   ", "evil.example", "evil.example:4173", "127.0.0.1@evil.example", "127.0.0.1.evil.example",
    "localhost.evil.example:4173", "[::1", "127.0.0.1:99999", "http://127.0.0.1", "0.0.0.0:4173", "[::ffff:127.0.0.1]:4173",
    "evil@127.0.0.1:4173", "127.0.0.1:4173/evil", "127.0.0.1:4173?x=1", "127.0.0.1:4173#frag", "127.0.0.1:4173\\@evil.com",
    "127.1:4173", "0177.0.0.1:4173", "0x7f000001:4173", "2130706433:4173", "[0:0:0:0:0:0:0:1]:4173", "127.0.0.1\t:4173",
    "127.0.0.1:", "127.0.0.1:080",
  ]) {
    assert.equal(loopbackHost(value as string | null | undefined), null, JSON.stringify(value));
  }
});

test("S-09 a model provider's address is HTTPS or plain HTTP on the local machine, with no credentials, query or fragment", () => {
  const db = new DatabaseSync(":memory:");
  createModelProviderTables(db);
  const store = new ModelProviderStore({ db, secrets: { get: () => null } });
  const input = (base_url: string) => ({ provider_id: "probe", display_name: "Probe", base_url, api_format: "anthropic-messages" as const, models: [{ model_id: "m", enabled: true }] });
  try {
    for (const base_url of ["https://models.example/v1", "http://localhost:11434/v1", "http://127.0.0.1:11434/v1", "http://[::1]:11434/v1"]) assert.doesNotThrow(() => store.check(input(base_url)), base_url);
    for (const base_url of ["http://models.example/v1", "http://127.0.0.1.evil.example/v1", "http://0.0.0.0:11434/v1", "ftp://127.0.0.1/", "https://user:pass@models.example/v1", "http://user@localhost:11434/v1",
      "https://models.example/v1?key=secret", "https://models.example/v1#fragment", "file:///etc/passwd", "not a url"]) {
      assert.throws(() => store.check(input(base_url)), (error: unknown) => (error instanceof ActionError && ["model_provider.invalid"].includes(error.code)), base_url);
    }
  } finally { db.close(); }
});

test("S-09 a credential is bound to its first destination: plain HTTP elsewhere, embedded credentials and another host are refused", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(CONNECTOR_CONNECTIONS_SCHEMA);
  const values = new Map<string, string>();
  const store = new ConnectorConnectionStore(db, { get: ref => values.get(ref) ?? null, put: (ref, value) => { values.set(ref, value); }, delete: ref => { values.delete(ref); } });
  try {
    const connection = store.createToken({ serviceId: "model-api", displayName: "Probe", token: "token-value-that-never-leaves" });
    for (const address of ["http://models.example/v1", "http://127.0.0.1.evil.example/v1", "https://user:pass@models.example/v1", "http://user@localhost:1/", "ftp://models.example/", "not a url"]) {
      assert.throws(() => store.assertTarget(connection.connection_id, "model-api", address), (error: unknown) => (error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code)), address);
    }
    assert.equal(store.assertTarget(connection.connection_id, "model-api", "http://localhost:11434/v1"), "http://localhost:11434", "the first destination is pinned…");
    assert.throws(() => store.assertTarget(connection.connection_id, "model-api", "http://localhost:11435/v1"), (error: unknown) => (error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code)), "…with its port");
    assert.throws(() => store.assertTarget(connection.connection_id, "model-api", "https://models.example/v1"), (error: unknown) => (error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code)), "…and its scheme");
  } finally { db.close(); }
});

// ---- S-10 ------------------------------------------------------------------------------------------------------

test("S-10 the platform's public-address table and the custom RSS fetch refuse every address that is not public, and keep the public ones; MR21-11 both answer alike", () => {
  assert.deepEqual(["198.18.0.1", "198.19.255.1"].map(address => [isPublicAddress(address), isPublicAddress(address, { fakeIpProxy: true }), isDisallowedResolvedAddress(address)]),
    [[false, true, false], [false, true, false]], "the fake-IP block is public only to a caller that reaches sites by an approved name");
  assert.deepEqual(["192.0.78.1", "192.0.1.1"].map(address => isPublicAddress(address)), [true, true], "only 192.0.0.0/24 and 192.0.2.0/24 of 192.0/16 are reserved");
  for (const address of ADDRESSES_NEVER_PUBLIC) {
    assert.equal(isPublicAddress(address), false, `public-address table: ${address}`);
    assert.equal(isDisallowedResolvedAddress(address), true, `custom RSS: ${address}`);
  }
  for (const address of ADDRESSES_PUBLIC) {
    assert.equal(isPublicAddress(address), true, `public-address table: ${address}`);
    assert.equal(isDisallowedResolvedAddress(address), false, `custom RSS: ${address}`);
  }
  // F-cf-04 / F-TEST-22: malformed IPv6 strings carrying brackets, paths, ports or control characters must return false.
  for (const malformed of [
    "2001:4860::8888]/evil",
    "2001:4860::8888]:443/foo#",
    "2001:4860::]:443/foo#",
    "2001:4860::\t8888",
    "2001:4860::\n8888",
  ]) {
    assert.equal(isPublicAddress(malformed), false, `public-address table: ${JSON.stringify(malformed)}`);
  }
});

test("S-10 a custom RSS address is HTTPS to a public DNS name: addresses, local names, credentials and odd ports are refused", () => {
  assert.doesNotThrow(() => normalizeCustomRssFeedUrl("https://example.com/feed.xml"));
  for (const url of ["http://example.com/feed.xml", "https://127.0.0.1/feed.xml", "https://[::1]/feed.xml", "https://10.0.0.5/feed", "https://localhost/feed", "https://printer.local/feed", "https://intranet/feed",
    "https://user:pass@example.com/feed", "https://metadata.google.internal/computeMetadata", "file:///etc/passwd", "https://169.254.169.254/latest/meta-data"]) {
    assert.throws(() => normalizeCustomRssFeedUrl(url), (error: unknown) => error instanceof ActionError && error.code === "rss.custom_url_invalid", url);
  }
});

// ---- S-11 ------------------------------------------------------------------------------------------------------

test("S-11 a project reference stays inside the project: parents, absolute paths, schemes, NUL, links out and directories are refused", async t => {
  const base = await mkdtemp(join(os.tmpdir(), "security-invariants-paths-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project"), outside = join(base, "outside");
  await mkdir(join(root, "docs"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "docs", "plan.md"), "# plan\n");
  await writeFile(join(outside, "secret.txt"), "outside the project");
  await symlink(join(outside, "secret.txt"), join(root, "docs", "link.txt"));
  await symlink(outside, join(root, "linked-directory"));
  const read = (locator: string) => readProjectReference(root, locator);
  assert.equal(read("project://docs/plan.md").content.toString("utf8"), "# plan\n", "the control: a file inside is read");
  const refused = (locator: string, status: number) => assert.throws(() => read(locator), (error: unknown) => error instanceof ActionError && error.code.startsWith("host.project_reference_") && actionHttpStatus(error) === status, locator);
  for (const locator of ["project://../outside/secret.txt", "project://docs/../../outside/secret.txt", "project://docs\\..\\..\\outside\\secret.txt", "../outside/secret.txt", "project://..", "project://docs/.."]) refused(locator, 400);
  for (const locator of ["project:///etc/passwd", "project://\\etc\\passwd", "/etc/passwd", "file:///etc/passwd", "https://example.com/x", "C:\\Windows\\win.ini", "project://docs/plan.md\0.png", ""]) refused(locator, 400);
  refused("project://docs/link.txt", 400);
  refused("project://linked-directory/secret.txt", 400);
  refused("project://docs", 400);
  refused("project://docs/missing.md", 404);
  assert.throws(() => readProjectReference(join(base, "no-such-root"), "project://docs/plan.md"), (error: unknown) => error instanceof ActionError && error.code === "host.project_reference_not_found" && actionHttpStatus(error) === 404, "a root that is not there reads nothing");
});
