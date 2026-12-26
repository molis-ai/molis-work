import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindManagedAccount } from "@molis-ai/molis-work-service-models";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

test("Work subscription shares the account lease and forwards only allowlisted Billing operations", async t => {
  const home = await mkdtemp(join(tmpdir(), "work-subscription-"));
  const controlToken = randomUUID();
  const server = createSingleHomeTestWebServer({ homeDirectory: home, controlToken });
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"];
  const saved = keys.map(key => process.env[key]);
  const native = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = native;
    keys.forEach((key,i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home,{ recursive:true, force:true });
  });
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.test";
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const endpoint = origin + "/api/settings/subscription/";
  const page = await (await native(origin + "/settings/subscription")).text();
  assert.match(page, /data-subscription-settings/u);
  const noLease = await (await native(endpoint+"subscriptions")).json();
  assert.equal(noLease.error,"login");
  const lease = { userId:"alice", applicationId:"work", authOrigin:"https://auth.test",
    signal: new AbortController().signal, assertCurrent() {}, async accessToken(old?: string) { return old ? "refreshed" : "initial"; } };
  const release = bindManagedAccount(home,{ lease, assertCurrent: lease.assertCurrent });
  t.after(release);
  const calls: Array<{path:string; headers: Headers; body: string}> = [];
  let ownerId = "alice";
  globalThis.fetch = async (input,init) => {
    const url = new URL(String(input));
    assert.equal(url.origin,process.env.MOLIS_WORK_SYNC_ORIGIN);
    calls.push({path: url.pathname+url.search,headers: new Headers(init?.headers),body:String(init?.body)});
    if (calls.length === 1) return new Response("",{ status:401 });
    return Response.json({ data:{ product:"WORK",ownerId,ownerKind:"USER", status:"PENDING_PAYMENT" } });
  };
  const result = await (await native(endpoint+"subscriptions?ownerId=bob")).json();
  assert.equal(result.data.ownerId,"alice");
  assert.equal(calls.length,2);
  assert.equal(calls[1]?.headers.get("authorization"),"Bearer refreshed");
  assert.equal(calls[1]?.path,"/v1/billing/subscriptions");
  assert.ok(!JSON.stringify(result).includes("refreshed"));
  ownerId = "bob";
  assert.equal((await (await native(endpoint+"credits/balance")).json()).error,"forbidden");
  const post = async (account: string, key: string) => (await native(endpoint+"orders",{
    method:"POST",headers:{ origin, "content-type":"application/json", "x-molis-work-control-token":controlToken,
      "x-molis-work-idempotency-key":randomUUID() },
    body: JSON.stringify({key,ownerId:account,planId:"basic",interval:"MONTH",amountMinor:"1"}),
  })).json();
  const key = randomUUID();
  assert.equal((await post("bob",key)).error,"forbidden");
  ownerId = "alice";
  assert.equal((await post("alice",key)).data.status,"PENDING_PAYMENT");
  assert.equal(calls.length,4);
  assert.equal(calls[3]?.headers.get("Idempotency-Key"),key);
  assert.equal(calls[3]?.path,"/v1/billing/orders");
  assert.equal(JSON.parse(calls[3]!.body).amountMinor,undefined);
  await native(endpoint+"admin");
  assert.equal(calls.length,4);
});
