// C-04 (specs/slimming-and-unified-permissions/spec.md §1.3) and S-10 (docs/system/security-invariants/S-10.md): the Host's one
// door to a public HTTPS address, `apps/local-host/src/public-https.ts`. Every way a plugin reaches the network on the Host's side
// (connection slots, the generated plugins' network door, remote MCP and OAuth discovery, and the extension process after
// `packages/plugin-sandbox` is removed) leaves through it, so its refusals are asserted here on the module itself rather than
// through a door that a batch-113 line deletes.
//
// Each test asserts the refusal and that nothing was sent: a plain TCP listener stands in for the site and counts every
// connection made to it. The listener speaks no TLS, so a request that is let through fails its handshake there; that is the
// control that the counter sees a connection when one is made.
import assert from "node:assert/strict";
import type { LookupAddress } from "node:dns";
import { createServer, type AddressInfo, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { sendPublicHttps, sendPublicHttpsResponse, type PublicHttpsFailure, type PublicLookup } from "../apps/local-host/src/public-https.js";

/**
 * Addresses no plugin request may reach, in each spelling a resolver can hand back. 198.18.0.0/15 is deliberately absent: the Host
 * treats it as an ordinary address for fake-IP proxies (the user's decision, 2026-09-27; see `publicAddress`).
 */
const NOT_PUBLIC: readonly (readonly LookupAddress[])[] = [
  [{ address: "127.0.0.1", family: 4 }],
  [{ address: "10.0.0.1", family: 4 }],
  [{ address: "172.16.0.1", family: 4 }],
  [{ address: "192.168.1.1", family: 4 }],
  [{ address: "100.64.0.1", family: 4 }],
  [{ address: "169.254.169.254", family: 4 }],
  [{ address: "0.0.0.0", family: 4 }],
  [{ address: "224.0.0.1", family: 4 }],
  [{ address: "::1", family: 6 }],
  [{ address: "::", family: 6 }],
  [{ address: "::ffff:127.0.0.1", family: 6 }],
  [{ address: "::ffff:169.254.169.254", family: 6 }],
  [{ address: "fe80::1", family: 6 }],
  [{ address: "fd00::1", family: 6 }],
  [{ address: "64:ff9b::7f00:1", family: 6 }],
  [{ address: "2002:7f00:1::", family: 6 }],
  // One private answer among public ones refuses the whole request: the connection could pick any of them.
  [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }],
  // No answer at all is not a public address either.
  [],
];

class Refused extends Error {
  constructor(readonly reason: PublicHttpsFailure, detail: string) { super(detail); }
}
const failure = (reason: PublicHttpsFailure, detail: string) => new Refused(reason, detail);
const refusedAs = (reason: PublicHttpsFailure) => (error: unknown) => error instanceof Refused && error.reason === reason;

/** A listener on 127.0.0.1 that counts the connections it accepts and closes each one. */
async function site(t: TestContext): Promise<{ port: number; connections(): number }> {
  let connections = 0;
  const sockets = new Set<Socket>();
  const server = createServer(socket => { connections += 1; sockets.add(socket); socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }));
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

/** A resolver that answers `answers[n]` to its n-th question (the last one after that) and counts the questions. */
function resolver(...answers: (readonly LookupAddress[])[]): PublicLookup & { asked(): number } {
  let asked = 0;
  const lookup = ((_hostname: string, callback: (error: Error | null, addresses: LookupAddress[]) => void) => {
    const answer = answers[Math.min(asked, answers.length - 1)]!;
    asked += 1;
    callback(null, [...answer]);
  }) as PublicLookup & { asked(): number };
  lookup.asked = () => asked;
  return lookup;
}

const LOCAL_ONLY = (address: string) => address === "127.0.0.1";
const LOOPBACK: readonly LookupAddress[] = [{ address: "127.0.0.1", family: 4 }];

test("C-04 S-10 sendPublicHttps refuses a name that resolves to any address that is not public, before anything is connected or rechecked", async t => {
  const { port, connections } = await site(t);
  for (const answer of NOT_PUBLIC) {
    let rechecked = 0;
    await assert.rejects(sendPublicHttps({
      url: new URL("https://plugin-api.example/v1"), method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      signal: new AbortController().signal, lookup: resolver(answer), testServer: { port, ca: "" },
      beforeEffect: async () => { rechecked += 1; }, current: () => undefined, failure,
    }), refusedAs("private_address"), JSON.stringify(answer));
    assert.equal(rechecked, 0, `${JSON.stringify(answer)}: the call is not even rechecked`);
  }
  assert.equal(connections(), 0, "no refused request opened a connection");
});

test("C-04 S-10 sendPublicHttpsResponse refuses the same answers, and an address written into the URL, before anything is connected", async t => {
  const { port, connections } = await site(t);
  for (const answer of NOT_PUBLIC) {
    await assert.rejects(sendPublicHttpsResponse({
      url: new URL(`https://mcp.example:${port}/sse`), method: "GET", headers: {}, signal: new AbortController().signal,
      lookup: resolver(answer), current: () => undefined, failure,
    }), refusedAs("private_address"), JSON.stringify(answer));
  }
  // A literal address is checked as it is: no resolver is asked, and the metadata, loopback and mapped spellings are refused.
  for (const literal of ["169.254.169.254", "127.0.0.1", "[::1]", "[::ffff:7f00:1]", "[fd00::1]"]) {
    const lookup = resolver([{ address: "93.184.216.34", family: 4 }]);
    await assert.rejects(sendPublicHttpsResponse({
      url: new URL(`https://${literal}:${port}/`), method: "GET", headers: {}, signal: new AbortController().signal,
      lookup, current: () => undefined, failure,
    }), refusedAs("private_address"), literal);
    assert.equal(lookup.asked(), 0, `${literal}: a literal address is not resolved again`);
  }
  assert.equal(connections(), 0, "no refused request opened a connection");
});

test("C-04 S-10 the connection is pinned to the answer that was checked: the name is resolved once, and a second, private answer is never asked for", async t => {
  const { port, connections } = await site(t);
  // The first answer is the stand-in site (let through for this test only); any later one would be a private address.
  const rebinding = resolver(LOOPBACK, [{ address: "10.0.0.1", family: 4 }]);
  await assert.rejects(sendPublicHttps({
    url: new URL("https://plugin-api.example/"), method: "GET", headers: {}, signal: new AbortController().signal,
    lookup: rebinding, allowAddress: LOCAL_ONLY, testServer: { port, ca: "" }, current: () => undefined, failure,
  }), refusedAs("connect"), "the stand-in speaks no TLS, so the request fails after connecting");
  assert.equal(rebinding.asked(), 1, "the name was resolved once");
  assert.equal(connections(), 1, "the one connection went to the checked address");

  const streamed = resolver(LOOPBACK, [{ address: "10.0.0.1", family: 4 }]);
  await assert.rejects(sendPublicHttpsResponse({
    url: new URL(`https://mcp.example:${port}/`), method: "GET", headers: {}, signal: new AbortController().signal,
    lookup: streamed, allowAddress: LOCAL_ONLY, current: () => undefined, failure,
  }), refusedAs("connect"));
  assert.equal(streamed.asked(), 1);
  assert.equal(connections(), 2);
});

test("C-04 C-09 S-10 a call that loses its authority or is cancelled after DNS is never sent, on either door", async t => {
  const { port, connections } = await site(t);
  const revoked = new Error("authority taken back");
  const losses: Array<{ name: string; beforeEffect?: () => Promise<void>; current?: () => () => void; abort?: boolean }> = [
    { name: "the recheck after DNS refuses", beforeEffect: async () => { throw revoked; } },
    { name: "the call is no longer current before the request is built", current: () => () => { throw revoked; } },
    // Current at the last check before the request, gone by the time the connection asks for its pinned address.
    { name: "the call is no longer current when the connection resolves", current: () => { let checks = 0; return () => { if (checks++ > 0) throw revoked; }; } },
    { name: "the caller cancels during the recheck", abort: true },
  ];
  for (const loss of losses) {
    for (const door of ["sendPublicHttps", "sendPublicHttpsResponse"] as const) {
      const controller = new AbortController();
      const beforeEffect = loss.abort ? async () => { controller.abort(revoked); } : loss.beforeEffect;
      const common = { method: "POST", headers: {}, signal: controller.signal, lookup: resolver(LOOPBACK), allowAddress: LOCAL_ONLY,
        ...(beforeEffect ? { beforeEffect } : {}), current: loss.current?.() ?? (() => undefined), failure };
      const sent = door === "sendPublicHttps"
        ? sendPublicHttps({ ...common, url: new URL("https://plugin-api.example/"), body: "{}", testServer: { port, ca: "" } })
        : sendPublicHttpsResponse({ ...common, url: new URL(`https://mcp.example:${port}/`), body: new TextEncoder().encode("{}") });
      await assert.rejects(sent, (error: unknown) => error === revoked, `${door}: ${loss.name}`);
      assert.equal(connections(), 0, `${door}: ${loss.name}, and nothing was connected`);
    }
  }
  // Control: the same request with its authority intact does reach the stand-in.
  await assert.rejects(sendPublicHttps({ url: new URL("https://plugin-api.example/"), method: "GET", headers: {}, signal: new AbortController().signal,
    lookup: resolver(LOOPBACK), allowAddress: LOCAL_ONLY, testServer: { port, ca: "" }, current: () => undefined, failure }), refusedAs("connect"));
  assert.equal(connections(), 1);
});
