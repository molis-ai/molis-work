import { oauthNetwork } from "./fixtures/oauth-network.js";
import { startService } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ArtifactsModule, createArtifactsSchema, type ArtifactsSqliteDatabase } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { importLocalArtifactDocument } from "../apps/local-host/dist/artifact-document-import.js";

test("document import reads only the selected account, preserves provenance and blocks revoked reads", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-document-account-"));
  await startService(home, "notion", "board");
  const db = openTestSqlite(":memory:");
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES('board');");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const artifacts = new ArtifactsModule({ db: db as unknown as ArtifactsSqliteDatabase, appendEvent: () => 1, eventCursor: () => 1 });
  const ports = { projectId: "board", actorId: "fixture", ownerActorId: "fixture", routePrefix: "", artifacts };
  const calls: string[] = [];
  let revoke: (() => void) | undefined;
  let revokeAtMetadata = false;
  let beforeSave: (() => void | Promise<void>) | undefined;
  const guardedPorts = { ...ports, beforeSave: () => beforeSave?.() };
  let reflect = false;
  oauthNetwork(t, async (url, init) => {
    const auth = new Headers(init?.headers).get("authorization")!; calls.push(auth);
    if (!String(url).endsWith("/markdown")) {
      if (revokeAtMetadata) revoke?.();
      return Response.json({ object: "page", properties: {} });
    }
    revoke?.();
    return Response.json({ object: "page_markdown", markdown: reflect ? auth : "Selected account document", truncated: false, unknown_block_ids: [] });
  });
  try {
    await runWithMolisWorkHome(home, async () => {
      const [a, b] = withConnectorConnections(home, store => [
        store.createToken({ serviceId: "notion", displayName: "A", token: "fixture-account-a" }),
        store.createToken({ serviceId: "notion", displayName: "B", token: "fixture-account-b" }),
      ]);
      const input = { source: "notion", url: "https://notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
      await assert.rejects(importLocalArtifactDocument(input, ports), { code: "artifacts.document.connection_required", text_key: "workbench.artifacts.error.choose-connection" });
      assert.equal(calls.length, 0);
      const imported = await importLocalArtifactDocument({ ...input, connection_id: b!.connection_id }, ports);
      assert.deepEqual(calls, ["Bearer fixture-account-b", "Bearer fixture-account-b"]);
      const saved = artifacts.query.getArtifactVersion("board", imported)!;
      assert.equal(saved.metadata.connection_id, b!.connection_id);
      const before = artifacts.query.listArtifacts("board"), kept = openAssetBlobStore(home).bytesByOwner();
      assert.deepEqual(kept.map(row => [row.owner, row.partition_id]), [["system.artifacts", "board"]], "the version's body is the 成果库's asset (batch 111-3b)");
      reflect = true;
      await assert.rejects(importLocalArtifactDocument({ ...input, connection_id: b!.connection_id }, ports),
        error => !String(error).includes("fixture-account-b"));
      assert.deepEqual(artifacts.query.listArtifacts("board"), before);
      reflect = false;
      revoke = () => withConnectorConnections(home, store => { store.disconnect(b!.connection_id); });
      await assert.rejects(importLocalArtifactDocument({ ...input, connection_id: b!.connection_id }, ports), { code: "artifacts.document.connection_revoked", text_key: "workbench.artifacts.error.connection-changed", recovery: "reconnect" });
      assert.deepEqual(artifacts.query.listArtifacts("board"), before);
      revoke = undefined;
      await assert.rejects(importLocalArtifactDocument({ ...input, connection_id: b!.connection_id }, ports), { code: "artifacts.document.credentials_unavailable", text_key: "workbench.artifacts.error.reauthorize", recovery: "reconnect" });
      assert.equal(withConnectorConnections(home, store => store.state(store.require(a!.connection_id))), "connected");
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      beforeSave = async () => { entered.resolve(); await release.promise; };
      const pending = importLocalArtifactDocument({ ...input, connection_id: a!.connection_id }, guardedPorts);
      const rejected = assert.rejects(pending, { code: "artifacts.document.connection_revoked" });
      try {
        await entered.promise;
        withConnectorConnections(home, store => store.disconnect(a!.connection_id));
      } finally { release.resolve(); }
      await rejected;
      assert.deepEqual(artifacts.query.listArtifacts("board"), before, "connection changes during the final asynchronous guard must not commit");
      assert.deepEqual(openAssetBlobStore(home).bytesByOwner(), kept, "nor keep a body");
      beforeSave = undefined;
      const c = withConnectorConnections(home, store => store.createToken({ serviceId: "notion", displayName: "C", token: "fixture-account-c" }));
      revokeAtMetadata = true;
      revoke = () => withConnectorConnections(home, store => store.disconnect(c.connection_id));
      const count = calls.length;
      await assert.rejects(importLocalArtifactDocument({ ...input, connection_id: c.connection_id }, guardedPorts), { code: "artifacts.document.connection_revoked" });
      assert.equal(calls.length, count + 1, "disconnect after metadata prevents the following body request");
      assert.deepEqual(artifacts.query.listArtifacts("board"), before);
      assert.deepEqual(openAssetBlobStore(home).bytesByOwner(), kept);
    });
  } finally { db.close(); rmSync(home, { recursive: true, force: true }); }
});

test("an OAuth document retries the entire read once on a structured refusal and never saves a second refusal", async t => {
  const { startApiOAuth, completeApiOAuth } = await import("@molis-ai/molis-work-service-connectors");
  const home = mkdtempSync(join(tmpdir(), "notion-doc-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await startService(home, "notion");
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES('personal');");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const artifacts = new ArtifactsModule({ db: db as unknown as ArtifactsSqliteDatabase, appendEvent: () => 1, eventCursor: () => 1 });
  const ports = { projectId: "personal", actorId: "fixture", ownerActorId: "fixture", routePrefix: "", artifacts };
  const origin = "http://127.0.0.1:19358";
  let issued = 0, alwaysRefuse = false;
  const reads: string[] = [];
  oauthNetwork(t, (url, init) => {
    if (url.endsWith("/oauth/token")) {
      issued++;
      return Response.json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, workspace_id: "ws", workspace_name: "Acme", bot_id: "bot" });
    }
    if (url.endsWith("/users/me")) return Response.json({ object: "user", id: "bot", type: "bot", bot: { workspace_name: "Acme" } });
    reads.push(new Headers(init.headers).get("authorization")!);
    if (!url.endsWith("/markdown")) return Response.json({ object: "page", properties: {} });
    if (alwaysRefuse || issued === 1) return Response.json({}, { status: 401 });
    return Response.json({ object: "page_markdown", markdown: "Workspace notes", truncated: false, unknown_block_ids: [] });
  });
  await runWithMolisWorkHome(home, async () => {
    const login = await startApiOAuth(home, { serviceId: "notion", origin, displayName: "Acme", clientId: "app", clientSecret: "app-secret" });
    await completeApiOAuth(home, { origin, callback: "http://localhost:19358/api/settings/connectors/notion/oauth/callback",
      state: new URL(login.authorization_url).searchParams.get("state")!, code: "approved" });
    const input = { source: "notion", url: "https://notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
    await importLocalArtifactDocument(input, ports);
    assert.deepEqual(reads, ["Bearer access-1", "Bearer access-1", "Bearer access-2", "Bearer access-2"]);
    const before = artifacts.query.listArtifacts("personal");
    alwaysRefuse = true;
    await assert.rejects(importLocalArtifactDocument(input, ports), { code: "catalog_integration.needs_auth" });
    assert.equal(issued, 3);
    assert.deepEqual(artifacts.query.listArtifacts("personal"), before);
  });
});

test("an import that cannot renew its sign-in asks to sign in again only when the service refused it", async t => {
  const { startApiOAuth, completeApiOAuth } = await import("@molis-ai/molis-work-service-connectors");
  const home = mkdtempSync(join(tmpdir(), "notion-renew-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await startService(home, "notion");
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES('personal');");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const artifacts = new ArtifactsModule({ db: db as unknown as ArtifactsSqliteDatabase, appendEvent: () => 1, eventCursor: () => 1 });
  const ports = { projectId: "personal", actorId: "fixture", ownerActorId: "fixture", routePrefix: "", artifacts };
  const origin = "http://127.0.0.1:19359";
  let renewal: () => Response = () => Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 1, workspace_id: "ws", workspace_name: "Acme", bot_id: "bot" });
  oauthNetwork(t, url => url.endsWith("/oauth/token") ? renewal() : Response.json({ object: "user", id: "bot", type: "bot", bot: { workspace_name: "Acme" } }));
  await runWithMolisWorkHome(home, async () => {
    const login = await startApiOAuth(home, { serviceId: "notion", origin, displayName: "Acme", clientId: "app", clientSecret: "app-secret" });
    await completeApiOAuth(home, { origin, callback: "http://localhost:19359/api/settings/connectors/notion/oauth/callback",
      state: new URL(login.authorization_url).searchParams.get("state")!, code: "approved" });
    const refused = async () => importLocalArtifactDocument({ source: "notion", url: "https://notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, ports).then(() => assert.fail("imported"), error => error);
    const unreachable = { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", recovery: undefined };
    const seen = ({ code, text_key, recovery }: { code: string; text_key: string; recovery?: string }) => ({ code, text_key, recovery });
    renewal = () => { throw new Error("offline"); };
    assert.deepEqual(seen(await refused()), unreachable);
    renewal = () => Response.json({}, { status: 503 });
    assert.deepEqual(seen(await refused()), unreachable);
    renewal = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    assert.deepEqual(seen(await refused()), { code: "artifacts.document.credentials_unavailable", text_key: "workbench.artifacts.error.reauthorize", recovery: "reconnect" });
  });
});
