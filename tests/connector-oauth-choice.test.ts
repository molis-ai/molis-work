import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFileSecretStore, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { startService } from "./fixtures/integration-plugins.js";
import { cliConnectionApi, readConnectorAccount } from "@molis-ai/molis-work-service-connectors/testing";
import { connectCli, listConnectorSettingsCards } from "@molis-ai/molis-work-service-connectors";
import { renderConnectorsSettings } from "../apps/workbench/dist/settings-connectors.js";
import { openTestHome } from "./fixtures/test-home.js";

async function isolated<T>(run: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "connector-oauth-choice-"));
  const keys = ["MOLIS_WORK_HOME", "MOLIS_WORK_SECRET_BACKEND", "MOLIS_WORK_ENCRYPTION_KEY", "PATH"] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.MOLIS_WORK_HOME = directory;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
  resetSecretStoreCache();
  try { return await run(directory); }
  finally {
    resetSecretStoreCache();
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(directory, { recursive: true, force: true });
  }
}

test("Feishu CLI mode reads identity and document through the driver's read-only API bridge without copying its user token", async () => isolated(async (directory) => {
  const executable = join(directory, "lark-cli");
  await writeFile(executable, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "auth" && args[1] === "status") console.log(JSON.stringify({ok:true,brand:"feishu",appId:"fixture",identities:{user:{available:true,verified:true,openId:"user",userName:"Ada"}}}));
else if (args[0] === "calendar") console.log("[]");
else if (args[0] === "api" && args[1] === "GET") {
 const path = args[2];
 if (path.endsWith("/documents/secretprobe")) { console.log(JSON.stringify({ok:true,data:{code:0,data:{title:"Bearer private-credential"}}})); process.exit(0); }
 if (path.endsWith("/wiki/v2/spaces/get_node")) { console.log(JSON.stringify({ok:true,data:{code:99991672,msg:"permission denied"}})); process.exit(0); }
 const data = path.endsWith("/user_info") ? {name:"Ada"} : path.endsWith("/raw_content") ? {content:"Document body"} : path.includes("/documents/") ? {document:{document_id:"abcdefghij",title:"Notes"}} : {items:[{chat_id:"chat1",name:"Team"}]};
 console.log(JSON.stringify({ok:true,data:{code:0,data}}));
} else process.exit(1);
`);
  await chmod(executable, 0o755);
  process.env.PATH = `${directory}:${process.env.PATH ?? ""}`;
  await startService(directory, "feishu");
  const { connection } = await connectCli(directory, { serviceId: "feishu", displayName: "Ada" });
  assert.equal((await readConnectorAccount(directory, connection.connection_id, connectorControl())).login, "Ada");
  const { fetchImpl: feishuCliFetch } = await cliConnectionApi(directory, connection.connection_id, "feishu");
  const { homeIntegrationRegistry } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { withAccount, resolveApiConnection } = await import("@molis-ai/molis-work-service-connectors");
  const providerRead = (await homeIntegrationRegistry(directory)).accountRead("documents", "feishu-documents");
  const access = await resolveApiConnection(directory, connection.connection_id, connectorControl(), "feishu");
  const document = await withAccount(directory, providerRead.service.declaration, { kind: "document_import", access },
    providerRead.scope, connectorControl(), call => providerRead.reader.read({ url: "https://example.feishu.cn/docx/abcdefghij" }, call));
  assert.equal(document.content, "Document body");
  const denied = await feishuCliFetch("https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=abcdefghij");
  assert.deepEqual([denied.status, await denied.json()], [200, { code: 99991672, msg: "permission denied" }], "the service's own code reaches the reader that knows it");
  await assert.rejects(feishuCliFetch("https://open.feishu.cn/open-apis/docx/v1/documents/secretprobe"),
    error => error instanceof Error && !error.message.includes("private-credential"));
  await assert.rejects(() => feishuCliFetch("https://open.feishu.cn/open-apis/im/v1/messages", { method: "POST" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-read-only" });
  assert.equal(createFileSecretStore().get("connector:feishu:token"), null, "the CLI's user token is never copied");
}));

test("a document the Feishu CLI cannot read is refused for its own reason, and only a sign-in problem asks to sign in", async () => isolated(async (directory) => {
  const answer = join(directory, "answer.json"), account = (openId: string) => ({ brand: "feishu", appId: "fixture", identities: { user: { available: true, verified: true, openId, userName: "Ada" } } });
  const say = (value: { openId?: string; exit?: number; error?: object; content?: number }) => writeFile(answer, JSON.stringify({ identity: account(value.openId ?? "user"), ...value }));
  // Failures as lark-cli's error contract prints them: one JSON object on standard error, the exit code by category.
  await writeFile(join(directory, "lark-cli"), `#!/usr/bin/env node
const args = process.argv.slice(2), answer = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(answer)}, "utf8"));
if (args[0] === "auth") console.log(JSON.stringify(answer.identity));
else if (args[0] === "calendar") console.log("[]");
else if (answer.error) { console.error("A new version is available"); console.error(JSON.stringify({ ok: false, identity: "user", error: { message: "private detail", ...answer.error } }, null, 2)); process.exitCode = answer.exit; }
else console.log(JSON.stringify({ ok: true, data: args[2].endsWith("/raw_content") ? { content: "x".repeat(answer.content) } : { document: { document_id: "abcdefghij", title: "Notes" } } }));
`);
  await chmod(join(directory, "lark-cli"), 0o755);
  process.env.PATH = `${directory}:${process.env.PATH ?? ""}`;
  await startService(directory, "feishu");
  await say({ content: 10 });
  const { connection } = await connectCli(directory, { serviceId: "feishu", displayName: "Ada" });
  const { homeIntegrationRegistry } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { withAccount, resolveApiConnection } = await import("@molis-ai/molis-work-service-connectors");
  const documents = (await homeIntegrationRegistry(directory)).accountRead("documents", "feishu-documents");
  const access = await resolveApiConnection(directory, connection.connection_id, connectorControl(), "feishu");
  const read = () => withAccount(directory, documents.service.declaration, { kind: "document_import", access },
    documents.scope, connectorControl(), call => documents.reader.read({ url: "https://example.feishu.cn/docx/abcdefghij" }, call));
  assert.equal((await read()).content, "x".repeat(10));
  const refusals: [Parameters<typeof say>[0], { code: string; text_key: string }][] = [
    [{ exit: 3, error: { type: "authorization", subtype: "missing_scope", code: 99991679 } }, { code: "catalog_integration.permission_denied", text_key: "feishu.import.error.read-permission" }],
    [{ exit: 3, error: { type: "authorization", subtype: "missing_scope" } }, { code: "catalog_integration.permission_denied", text_key: "feishu.import.error.read-permission" }],
    [{ exit: 1, error: { type: "api", subtype: "not_found", code: 1770002 } }, { code: "catalog_integration.not_found", text_key: "feishu.import.error.not-found" }],
    [{ exit: 1, error: { type: "api", subtype: "rate_limit", code: 99991400 } }, { code: "catalog_integration.rate_limited", text_key: "common.service.rate-limited" }],
    [{ exit: 4, error: { type: "network", subtype: "timeout" } }, { code: "catalog_integration.network", text_key: "feishu.import.error.network" }],
    [{ exit: 5, error: { type: "internal" } }, { code: "catalog_integration.provider", text_key: "common.error.upstream" }],
    [{ content: 4 * 1024 * 1024 }, { code: "catalog_integration.too_large", text_key: "feishu.import.error.too-large" }],
    [{ openId: "someone-else", content: 10 }, { code: "connector.plugin_requests.connection_unavailable", text_key: "workbench.connectors.error.cli-changed" }],
    [{ exit: 3, error: { type: "authentication", subtype: "token_expired", code: 99991677 } }, { code: "catalog_integration.needs_auth", text_key: "common.service.reauth-required" }],
  ];
  for (const [said, refused] of refusals) {
    await say(said);
    await assert.rejects(read(), refused, JSON.stringify(said));
  }
}));

test("settings show the available method choices for Gmail, Notion, and Feishu", async t => {
  const { home } = await openTestHome(t);
  const directory = await listConnectorSettingsCards(home);
  const cards = [
    { connector_id: "gmail", title: "Gmail", auth_kind: "oauth", group_id: "mail" },
    { connector_id: "notion", title: "Notion", auth_kind: "oauth", group_id: "files" },
    { connector_id: "feishu", title: "飞书", auth_kind: "token", group_id: "chat" },
  ] as const;
  const html = renderConnectorsSettings({ connectors: cards.map((card) => ({
    ...card, ...(({ method_options, card: declared }) => ({ method_options, card: declared }))(directory.find(row => row.connector_id === card.connector_id)!), availability: "live" as const, summary: card.title,
  })) }, { readText: (value) => value, escapeHtml: (value) => String(value ?? ""), icon: () => "" });
  for (const marker of ["data-protocol-start=\"oauth\"", "data-connector-token=\"gmail\"", "data-connector-token=\"notion\"", "data-cli-login", 'data-connector-auth="feishu" data-credential-separator=":"']) assert.ok(html.includes(marker), marker);
  assert.match(html, /data-credential-part type="text"[^>]*placeholder="cli_…"/);
  assert.match(html, /应用密钥<\/span><input[^>]+data-credential-part type="password"/);
});
