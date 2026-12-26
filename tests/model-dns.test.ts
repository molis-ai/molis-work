import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolveHostWithFakeIpFallback, resolveSystemAddressRecords } from "@molis-ai/molis-work-host-base";
import { resolveModelHostname } from "@molis-ai/molis-work-service-agent-host";

test("D-19 ordinary DNS and private answers do not trigger a second lookup", async () => {
  for (const [addresses, proxy] of [[["198.18.0.10"], false], [["127.0.0.1"], true], [["10.2.0.1", "1.1.1.1"], true]] as const) {
    const actual = await resolveModelHostname("example.test", { lookup: async () => addresses, hasProxy: () => proxy,
      records: async () => assert.fail("unexpected DNS query") });
    assert.deepEqual(actual, addresses);
  }
});

test("D-19 the system resolves only the requested name, and mixed private addresses reach the SDK guard", async t => {
  const seen: string[] = [];
  t.mock.method(dns, "resolve4", async (name: string) => { seen.push(name); return ["1.1.1.1"]; });
  t.mock.method(dns, "resolve6", async (name: string) => { seen.push(name); return ["fd00::5"]; });
  t.mock.method(globalThis, "fetch", async () => assert.fail("DNS must not contact an HTTP resolver"));
  syncBuiltinESMExports();
  try {
    const actual = await resolveModelHostname("example.test", { lookup: async () => ["198.18.0.10", "fdfe:dcba:9876::10", "127.0.0.1"],
      hasProxy: () => true, records: resolveSystemAddressRecords });
    assert.deepEqual(actual, ["1.1.1.1", "fd00::5", "127.0.0.1"]);
    assert.deepEqual(seen, ["example.test", "example.test"]);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("D-19 under a fake-IP proxy the placeholder stands for the name; real records replace it; an unavailable DNS is reported", async () => {
  const resolver = (records: () => Promise<string[]>) => resolveModelHostname("example.test", {
    lookup: async () => ["198.18.0.10"], hasProxy: () => true, records });
  for (const answer of [[], ["198.19.0.3"], ["fdfe:dcba:9876::1"]]) {
    assert.deepEqual(await resolver(async () => answer), ["198.18.0.10"], "the system DNS is the proxy's: keep its answer, as without a proxy");
  }
  assert.deepEqual(await resolver(async () => ["198.19.0.3", "1.1.1.1"]), ["1.1.1.1"], "a real record replaces the placeholders");
  const offline = new Error("offline");
  await assert.rejects(resolver(async () => { throw offline; }), error => error === offline);
  assert.deepEqual(await resolver(async () => ["10.1.2.3"]), ["10.1.2.3"], "a private record still reaches the SDK guard");
});

test("D-19 a missing record family is allowed and a DNS transport failure is reported", async t => {
  t.mock.method(dns, "resolve4", async () => ["1.1.1.1"]);
  let code = "ENODATA";
  t.mock.method(dns, "resolve6", async () => { throw Object.assign(new Error(code), { code }); });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await resolveSystemAddressRecords("example.test"), ["1.1.1.1"]);
    for (const failure of ["ENOTFOUND", "ESERVFAIL"]) {
      code = failure;
      await assert.rejects(resolveSystemAddressRecords("example.test"), { code });
    }
    code = "ENOTFOUND";
    assert.deepEqual(await resolveSystemAddressRecords("example.test", { ignoreNotFound: true }), ["1.1.1.1"]);
    code = "ESERVFAIL";
    await assert.rejects(resolveSystemAddressRecords("example.test", { ignoreNotFound: true }), { code: "ESERVFAIL" });
    assert.deepEqual(await resolveHostWithFakeIpFallback("example.test", {
      lookup: async () => ["198.18.0.10"], hasProxy: () => true, records: async () => ["1.1.1.1"],
    }), ["1.1.1.1"]);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
