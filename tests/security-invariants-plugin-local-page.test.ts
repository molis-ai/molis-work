import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { readMaterialLocalPage } from "@molis-ai/molis-work-service-materials";
import { isHostEndpointPort, trackHostChildEndpoint, trackHostPort } from "@molis-ai/molis-work-host-base";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { grantPartitionFixture, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { createExtractablePdf } from "@molis-ai/molis-work-module-shelf";
import { grantLocalOriginal, localOriginalProbe } from "./fixtures/materials-local-original.js";

/** The probes run in each partition (batch 109-3: no Home runtime runs an ordinary plugin); their actions are called as the person in one project. */
async function serve(t: TestContext, definitions: PluginDefinition[]) {
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: definitions } });
  const space = await served.project("Local pages");
  return { ...served, space, client: served.host.actionClient(space.reference), as: (permissions: readonly string[]) => person(permissions, space.project_id) };
}

const PAGE = `<html><head><title>本机页面</title></head><body><article><p>${"这是一个只在本机提供的页面，正文足够长，用来检查读取。".repeat(6)}</p></article></body></html>`;

/** A page server on this machine's loopback that counts every request it receives. */
async function listen(t: TestContext, route: (path: string) => { status?: number; headers?: Record<string, string>; body?: string | Buffer } = () => ({})) {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url ?? "");
    const answer = route(request.url ?? "/");
    response.writeHead(answer.status ?? 200, answer.headers ?? { "content-type": "text/html; charset=utf-8" });
    response.end(answer.body ?? PAGE);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { hits, port: (server.address() as AddressInfo).port };
}

test("S-44 a plugin that did not declare materials:fetch_local has the local-page method but reads no local page, and one that declared only materials:fetch still reads public addresses only", { timeout: 60_000 }, async t => {
  const none = localOriginalProbe("localnone", { permissions: [] }), fetchOnly = localOriginalProbe("localfetchonly", { permissions: ["materials:fetch"] });
  const { host, space, client, as } = await serve(t, [none.definition, fetchOnly.definition]);
  await grantLocalOriginal(host, space, none); await grantLocalOriginal(host, space, fetchOnly);
  const page = await listen(t);
  // Batch 113 P3 (统筹 12-05 裁定 5): the material methods are given to every enabled plugin (was: none without a declaration, and only
  // `readSource` to a plugin that declared only `materials:fetch`); each call is held to what its action names, so neither reads a page here.
  for (const probe of [none, fetchOnly]) {
    assert.equal(typeof probe.contexts.at(-1)!.services!.materials!.readLocalPage, "function");
    await assert.rejects(client.invoke(as(probe.permissions), probe.local, { url: `http://127.0.0.1:${page.port}/page` }), { code: "plugin.materials_permission_undeclared" }, probe.name);
  }
  // The public reader, which the plugin did declare, is as before: this machine's address is not public.
  for (const [url, code] of [["http://127.0.0.1/", "material.source.private_address"], [`http://127.0.0.1:${page.port}/page`, "material.source.invalid_url"], [`http://localhost:${page.port}/page`, "material.source.invalid_url"]] as const) {
    await assert.rejects(client.invoke(as(fetchOnly.permissions), fetchOnly.source, { url }), { code }, url);
  }
  assert.deepEqual(page.hits, [], "nothing reached the local server");
});

test("S-44 a plugin that declared materials:fetch_local but was not granted it is refused before any request", { timeout: 60_000 }, async t => {
  const probe = localOriginalProbe("localungranted"), { host, space, client, as } = await serve(t, [probe.definition]);
  await grantLocalOriginal(host, space, probe);
  const page = await listen(t), url = `http://127.0.0.1:${page.port}/page`;
  assert.equal(((await client.invoke(as(probe.permissions), probe.local, { url })) as { text: string }).text.includes("只在本机提供"), true, "granted: the page is read");
  assert.equal(page.hits.length, 1);
  // The person turns reading local pages off (batch 113 P3: a held service, answered by the permission service's stored allow).
  await grantPartitionFixture(host, space, probe.id, ["storage:private", "materials:fetch"]);
  await assert.rejects(client.invoke(as(probe.permissions), probe.local, { url }), { code: "actions.plugin_permission" });
  assert.equal(page.hits.length, 1, "revoked: no second request");
});

test("S-44 only plain http to 127.0.0.1, [::1] or localhost without credentials is a local page; every other address is refused before anything is sent", { timeout: 60_000 }, async t => {
  const probe = localOriginalProbe("localrange"), { host, space, client, as } = await serve(t, [probe.definition]);
  await grantLocalOriginal(host, space, probe);
  const page = await listen(t), caller = as(probe.permissions);
  const refused = [
    "http://192.168.1.10/", "http://10.0.0.5/", "http://172.16.0.1/", "http://169.254.169.254/latest/meta-data/", "http://100.64.0.1/",
    `http://127.0.0.2:${page.port}/page`, `http://127.1.2.3:${page.port}/page`, `http://0.0.0.0:${page.port}/page`,
    `http://[::ffff:127.0.0.1]:${page.port}/page`, "http://[fe80::1]/", "http://[fd00::1]/", "http://[::]/",
    `http://foo.localhost:${page.port}/page`, `http://localhost.example.com:${page.port}/page`, "http://example.com/", "http://93.184.216.34/",
    `https://127.0.0.1:${page.port}/page`, `http://user:secret@127.0.0.1:${page.port}/page`, `http://user@localhost:${page.port}/page`,
    "ftp://127.0.0.1/", "file:///etc/hosts", "javascript:void(0)",
  ];
  for (const url of refused) await assert.rejects(client.invoke(caller, probe.local, { url }), { code: "material.local_page.not_local" }, url);
  await assert.rejects(client.invoke(caller, probe.local, { url: "not a url" }), { code: "material.url" });
  assert.deepEqual(page.hits, [], "not one of them reached the local server");
  for (const url of [`http://127.0.0.1:${page.port}/page`, `http://localhost:${page.port}/page`]) {
    const read = await client.invoke(caller, probe.local, { url }) as { text: string };
    assert.ok(read.text.includes("只在本机提供"), url);
  }
  assert.equal(page.hits.length, 2);
});

test("S-44 the Host's own port is refused under every loopback spelling, while another local port is read", { timeout: 60_000 }, async t => {
  const probe = localOriginalProbe("localown"), { host, origin, space, client, as } = await serve(t, [probe.definition]);
  await grantLocalOriginal(host, space, probe);
  const own = new URL(origin).port, page = await listen(t), caller = as(probe.permissions);
  assert.equal(isHostEndpointPort(Number(own)), true, "the Host's web entry is recorded while it listens");
  assert.equal(isHostEndpointPort(page.port), false);
  for (const spelling of ["127.0.0.1", "localhost", "[::1]"]) {
    for (const path of ["/", "/api/projects", "/assets/workbench.js"]) {
      await assert.rejects(client.invoke(caller, probe.local, { url: `http://${spelling}:${own}${path}` }), { code: "material.local_page.own_endpoint" }, `${spelling}${path}`);
    }
  }
  assert.equal(((await client.invoke(caller, probe.local, { url: `http://127.0.0.1:${page.port}/page` })) as { text: string }).text.includes("只在本机提供"), true);
});

test("S-44 a Host port stops being the Host's when its server closes, and a port two owners hold is kept until both release", () => {
  const port = 61_234 + (process.pid % 1000);
  assert.equal(isHostEndpointPort(port), false);
  const first = trackHostPort(port), second = trackHostPort(port);
  assert.equal(isHostEndpointPort(port), true);
  first(); first();
  assert.equal(isHostEndpointPort(port), true, "releasing twice does not drop the other owner's entry");
  second();
  assert.equal(isHostEndpointPort(port), false);
  for (const bad of [0, -1, 70_000, 1.5, Number.NaN]) { trackHostPort(bad)(); assert.equal(isHostEndpointPort(bad), false); }
});

test("S-44 the debugging port of a browser the Host started is the Host's own until that process exits", { timeout: 30_000 }, async t => {
  const port = 62_345 + (process.pid % 1000);
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  trackHostChildEndpoint(`ws://127.0.0.1:${port}/devtools/browser/${randomUUID()}`, child);
  assert.equal(isHostEndpointPort(port), true);
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.kill(); await exited;
  assert.equal(isHostEndpointPort(port), false);
  trackHostChildEndpoint("not an endpoint", child); trackHostChildEndpoint(`ws://127.0.0.1:${port}/x`, child);
  assert.equal(isHostEndpointPort(port), false, "a process that already exited holds no port");
});

test("S-44 a redirect from a local page is held to the same rules, so a page cannot lead the reader anywhere else", { timeout: 60_000 }, async t => {
  const probe = localOriginalProbe("localredirect"), { host, origin, space, client, as } = await serve(t, [probe.definition]);
  await grantLocalOriginal(host, space, probe);
  const target = await listen(t), own = new URL(origin).port;
  const to = (location: string) => ({ status: 302, headers: { location, "content-type": "text/html" }, body: "" });
  const start = await listen(t, path => ({
    "/to-other": to(`http://127.0.0.1:${target.port}/landed`), "/to-public": to("http://example.com/"), "/to-https": to(`https://127.0.0.1:${target.port}/landed`),
    "/to-127-2": to(`http://127.0.0.2:${target.port}/landed`), "/to-own": to(`http://127.0.0.1:${own}/api/projects`), "/to-credentials": to(`http://user:pw@127.0.0.1:${target.port}/landed`),
    "/to-private": to("http://192.168.1.10/"), "/loop": to("/loop"),
  } as Record<string, ReturnType<typeof to>>)[path] ?? {});
  const caller = as(probe.permissions), read = (path: string) => client.invoke(caller, probe.local, { url: `http://127.0.0.1:${start.port}${path}` });
  const followed = await read("/to-other") as { text: string };
  assert.ok(followed.text.includes("只在本机提供")); assert.deepEqual(target.hits, ["/landed"]);
  target.hits.length = 0;
  for (const path of ["/to-public", "/to-https", "/to-127-2", "/to-credentials", "/to-private"]) await assert.rejects(read(path), { code: "material.local_page.not_local" }, path);
  await assert.rejects(read("/to-own"), { code: "material.local_page.own_endpoint" });
  await assert.rejects(read("/loop"), { code: "material.redirect" });
  assert.deepEqual(target.hits, [], "no redirect reached a server the rules refuse");
});

test("S-44 localhost is connected only at loopback addresses its resolver returns, and any other answer refuses the page", async t => {
  const page = await listen(t), url = `http://localhost:${page.port}/page`;
  for (const answers of [[{ address: "192.168.1.9", family: 4 }], [{ address: "127.0.0.1", family: 4 }, { address: "10.1.2.3", family: 4 }], [{ address: "::ffff:127.0.0.1", family: 6 }], [{ address: "localhost", family: 4 }], []]) {
    await assert.rejects(readMaterialLocalPage(url, { lookup: async () => answers }), { code: "material.local_page.not_local" }, JSON.stringify(answers));
  }
  await assert.rejects(readMaterialLocalPage(url, { lookup: async () => { throw new Error("no such host"); } }), { code: "material.local_page.not_local" });
  assert.deepEqual(page.hits, []);
  const read = await readMaterialLocalPage(url, { lookup: async () => [{ address: "127.0.0.1", family: 4 }] });
  assert.ok(read.text.includes("只在本机提供")); assert.equal(page.hits.length, 1);
});

test("S-44 a cancelled call, or one the Runtime stops at the last check, sends nothing to the local server", async t => {
  const page = await listen(t), url = `http://127.0.0.1:${page.port}/page`, aborted = new AbortController();
  aborted.abort();
  await assert.rejects(readMaterialLocalPage(url, { signal: aborted.signal }), { name: "AbortError" });
  await assert.rejects(readMaterialLocalPage(url, { beforeDispatch: () => { throw Object.assign(new Error("revoked"), { code: "actions.forbidden" }); } }), { code: "actions.forbidden" });
  assert.deepEqual(page.hits, []);
});

test("C-04 D-19 only a trusted paste reads the exact local document and returns its HTTP status", async t => {
  const probe = localOriginalProbe("pastedlinks", { permissions: ["materials:fetch"] });
  const { host, origin, space, request, client, as } = await serve(t, [probe.definition]);
  await grantLocalOriginal(host, space, probe);
  const pluginActions = probe.contexts.findLast(context => context.project_id === space.project_id)!.services!.actions!;
  const page = await listen(t, path => {
    if (path === "/guide.md") return { status: 203, headers: { "content-type": "application/octet-stream" }, body: "# Local guide" };
    if (path === "/data.json") return { headers: { "content-type": "application/json" }, body: '{"team":"local"}' };
    if (path === "/report.pdf") return { headers: { "content-type": "application/pdf" }, body: createExtractablePdf("Local PDF evidence") };
    return { status: 404 };
  });
  const root = `http://127.0.0.1:${page.port}`, route = `/projects/${space.project_id}/api/plugins/${probe.id}/source`;
  const submit = (body: object, field?: string) => request(route, { method: "POST", body, headers: field ? { "x-molis-work-pasted-field": field } : {} });
  for (const [path, text, status] of [["/guide.md", "# Local guide", 203], ["/data.json", '{"team":"local"}', 200], ["/report.pdf", "Local PDF evidence", 200]] as const) {
    const result = await submit({ url: root + path }, "url");
    const contents = await result.json();
    assert.equal(result.status, 200, `${path}: ${contents.code ?? result.statusText}`);
    assert.equal(contents.status, status);
    assert.ok(contents.text.includes(text));
  }
  const missing = await submit({ url: root + "/missing" }, "url");
  assert.equal((await missing.json()).details.status, 404);
  const url = root + "/guide.md", fake = { url, principal: { kind: "human", entry: "workbench" }, pastedLink: url, material_link: url };
  const own = await submit({ url: origin + "/health" }, "url");
  assert.equal((await own.json()).code, "material.source.private_address");
  const caller = as(probe.permissions);
  const refusal = { code: "material.source.invalid_url" };
  for (const input of [{ url }, fake]) {
    await assert.rejects(client.invoke({ ...caller, audience: "agent", principal: { kind: "assistant" } }, probe.source, input), refusal);
    await assert.rejects(pluginActions.invoke(probe.source, input), refusal);
    await assert.rejects(client.invoke(caller, probe.source, input), refusal);
  }
  for (const response of [await submit(fake), await submit({ ...fake, picked: root + "/data.json" }, "picked")]) {
    assert.equal((await response.json()).code, refusal.code);
  }
  const readSource = probe.behavior[probe.source.capability_id]!;
  let nestedParent: string | undefined;
  probe.behavior[probe.source.capability_id] = (context, input, caller) => {
    if (input.key === "nested") {
      nestedParent = caller.parent_action?.capability_id;
      return readSource(context, input, caller);
    }
    return context.services!.actions!.invoke(probe.source, { url: input.url, key: "nested" }, caller);
  };
  const nested = await submit({ url }, "url");
  assert.equal((await nested.json()).code, refusal.code);
  assert.equal(nestedParent, probe.source.capability_id);
  assert.deepEqual(page.hits, ["/guide.md", "/data.json", "/report.pdf", "/missing"]);
});
