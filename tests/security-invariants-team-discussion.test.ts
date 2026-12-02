import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import "@molis-ai/molis-work-app-local-host";
import { CloudImClient, CloudImFailure } from "../apps/local-host/dist/cloud-im-client.js";

test("S-team-discussion a delayed submit after revocation cannot enqueue or send", async () => {
  const home = mkdtempSync(join(tmpdir(), "im-revoked-"));
  const client = new CloudImClient(home, "https://worker.invalid", {
    userId: "author", authOrigin: "https://auth.invalid", applicationId: "work",
    signal: new AbortController().signal, assertCurrent() {},
    async accessToken() { assert.fail("a revoked submit cannot request a token"); },
  });
  try {
    const captured = client.cache(cache => {
      cache.bind("project", { id: "room", projectId: "remote", tenantId: "team", title: "Shared", lastSequence: 0 });
      cache.enqueue("room", "prior", "messages", { body: "my draft", quoteId: "private" }, "my draft");
      const link = cache.link("project")!;
      cache.revoke("room");
      return link;
    });
    await assert.rejects(client.submit(captured, "messages", "late", { body: "late" }, "late"),
      error => error instanceof CloudImFailure && error.status === 403);
    client.cache(cache => {
      assert.deepEqual(cache.pending("room"), []);
      assert.deepEqual(cache.drafts("room"), ["my draft"]);
    });
  } finally {
    client.close();
    releaseHeldHomeSqlite(home);
    rmSync(home, { recursive: true, force: true });
  }
});
