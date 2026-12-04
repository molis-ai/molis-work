import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import dnsPromises from "node:dns/promises";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { TestContext } from "node:test";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fixtureLookup, IMAGE_FIXTURE_CA_ENV, IMAGE_FIXTURE_DOMAIN } from "./https-image-provider-trust.js";

export { IMAGE_FIXTURE_DOMAIN };

interface Trust { cert: { key: Buffer; cert: Buffer }; caFile: string }
const trusted = new WeakMap<TestContext, Trust>();

/**
 * Process-local trust and exact DNS for one test: an isolated CA the test's process trusts until the test ends, a `*.fixture.example`
 * certificate it signed, and a DNS lookup that answers `<name>.fixture.example` with 127.0.0.1 (IPv4 only) and refuses every other name.
 * Fetch, TLS, the address check and Prologue stay production code; nothing in the product opens loopback for a fixture (decision 98).
 */
function trust(t: TestContext): Trust {
  const held = trusted.get(t);
  if (held) return held;
  const directory = mkdtempSync(join(tmpdir(), "image-fixture-tls-")), priorCAs = getCACertificates("default");
  t.after(() => { setDefaultCACertificates(priorCAs); rmSync(directory, { recursive: true, force: true }); });
  const run = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
  run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=Image fixture isolated CA", "-addext", "basicConstraints=critical,CA:TRUE");
  run("req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=*." + IMAGE_FIXTURE_DOMAIN);
  writeFileSync(join(directory, "extensions"), `subjectAltName=DNS:*.${IMAGE_FIXTURE_DOMAIN}\nextendedKeyUsage=serverAuth\n`);
  run("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.pem", "-days", "1", "-extfile", "extensions");
  rmSync(join(directory, "ca.key"));
  const caFile = join(directory, "ca.pem");
  setDefaultCACertificates([...priorCAs, readFileSync(caFile, "utf8")]);
  const lookup = t.mock.method(dnsPromises, "lookup", fixtureLookup);
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); syncBuiltinESMExports(); });
  const made = { cert: { key: readFileSync(join(directory, "server.key")), cert: readFileSync(join(directory, "server.pem")) }, caFile };
  trusted.set(t, made);
  return made;
}

/**
 * For a child process that runs a Host (an MCP launcher, a seed): Node arguments and environment that give it the same trust and DNS
 * as this test's process, until the test ends.
 */
export function imageFixtureChild(t: TestContext): { execArgv: string[]; env: Record<string, string> } {
  const { caFile } = trust(t);
  return { execArgv: ["--import", new URL("./https-image-provider-trust.ts", import.meta.url).href], env: { [IMAGE_FIXTURE_CA_ENV]: caFile } };
}

/**
 * A keyed HTTPS image service for a test: `handle` answers each request. Returns its `origin` (`https://<name>.fixture.example:<port>`),
 * which a person pins an `image-api` account to through the connection card. Closed when the test ends.
 */
export async function httpsImageProvider(t: TestContext, handle: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>, name = "images"): Promise<{ origin: string; server: Server; close: () => Promise<void> }> {
  const { cert } = trust(t), sockets = new Set<Duplex>();
  const server = createServer(cert, (request, response) => { void Promise.resolve(handle(request, response)).catch(error => { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }); });
  server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    server.closeAllConnections(); for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  };
  t.after(close);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  return { origin: `https://${name}.${IMAGE_FIXTURE_DOMAIN}:${address.port}`, server, close };
}

type Page = { evaluate: <T = unknown>(expression: string) => Promise<T>; waitFor: (expression: string) => Promise<unknown> };

/**
 * As a person would on the Images page: bring the platform's connection card in the generate area wholly into view and let it hold still
 * past its steady time (framed-area §3.3), since a press while it still moves or is partly hidden is refused.
 */
export async function holdImageCardStill(browser: Page, images: Page): Promise<void> {
  const card = JSON.stringify("[data-connection-need-area]");
  await images.evaluate("document.querySelector('[data-images-connection-need]').scrollIntoView({ block: 'center' })");
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await browser.waitFor(`(() => { const area = document.querySelector(${card}); if (!area || area.hasAttribute("data-unready")) return false;
    const box = area.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && box.height > 0; })()`);
}

/** Picks `account` on the connection card once it asks to choose (`holdImageCardStill` first), and waits for Images to put the card away. */
export async function pickImageAccountOnCard(browser: Page & { click: (selector: string) => Promise<unknown> }, images: Page, account: string): Promise<void> {
  await browser.waitFor(`document.querySelector(${JSON.stringify("[data-connection-need-area]")})?.dataset.stage === "choose"`);
  await holdImageCardStill(browser, images);
  await browser.click(`[data-connection-need-area] [data-framed-control="use:${account}"]`);
  await images.waitFor("document.querySelector('[data-images-connection-need]').hidden");
}
