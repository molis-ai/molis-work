import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import assert from "node:assert/strict";
import test from "node:test";
import { callImageTool as call, openImagesMcp } from "./fixtures/images-mcp.js";

test("Images standard MCP generates and retrieves real bytes, then preserves them across process restart", { timeout: 90_000 }, async t => {
  const { connect, saveService, generate, providerCalls } = await openImagesMcp(t);
  let client = await connect("a");
  const names = (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith("images."));
  // Generating is unavailable until a service exists.
  assert.ok(!names.includes("images.jobs.start"));
  for (const version of ["v1", "v2", "v3", "v4"]) assert.ok(!names.includes(`images.jobs.start__${version}`));
  assert.equal(providerCalls(), 0);
  for (const name of ["get", "list", "cancel"]) {
    assert.ok(names.includes(`images.jobs.${name}`));
    assert.ok(!names.includes(`images.jobs.${name}__v2`));
    assert.equal((await client.callTool({ name: `images.jobs.${name}__v2`, arguments: {} })).isError, true);
  }
  assert.ok(!names.includes("images.models.list"), "which image models the person has is not shown to a client");

  await client.close();
  const model = await saveService();
  client = await connect("a");
  const configured = (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith("images."));
  assert.deepEqual(configured.sort(), [...names, "images.jobs.start"].sort(), "the saved service makes generating available");
  assert.ok(!configured.includes("images.jobs.start__v2"));
  assert.ok(!configured.includes("images.jobs.start__v3"));
  assert.equal((await client.callTool({ name: "images.jobs.start__v3", arguments: {} })).isError, true, "the superseded generation contract cannot be invoked");
  assert.equal((await client.callTool({ name: "images.models.list", arguments: {} })).isError, true, "nor can the client ask for the list by name");

  const { jobId, input, query, image } = await generate(client);
  assert.equal((await call<{ job: { model: string } }>(client, "jobs.get", { id: jobId })).job.model, model.model_id, "the person's default image model made it");
  await client.close();
  const restarted = await connect("a");
  assert.equal((await call<{ job: { id: string } }>(restarted, "jobs.start", input)).job.id, jobId);
  assert.deepEqual(await call(restarted, "images.read", query), image);
  assert.equal(providerCalls(), 1);
  await call(restarted, "jobs.delete", { id: jobId });
  assert.deepEqual(await call<Page<unknown>>(restarted, "jobs.list"), { items: [], next_cursor: null });
});

test("Images standard MCP hides another project's jobs", { timeout: 90_000 }, async t => {
  const { connect, saveService, generate } = await openImagesMcp(t);
  await saveService();
  const owner = await connect("a");
  const { jobId } = await generate(owner);
  await owner.close();

  const other = await connect("b");
  assert.deepEqual(await call<Page<unknown>>(other, "jobs.list"), { items: [], next_cursor: null });
  assert.equal((await other.callTool({ name: "images.jobs.get", arguments: { id: jobId } })).isError, true);
});

test("Images standard MCP lets a reader retrieve the bytes and refuses generation", { timeout: 90_000 }, async t => {
  const { connect, saveService, generate } = await openImagesMcp(t);
  await saveService();
  const owner = await connect("a");
  const { input, query, image } = await generate(owner);
  await owner.close();

  const reader = await connect("a", "read");
  assert.equal((await reader.callTool({ name: "images.jobs.start", arguments: input })).isError, true);
  assert.deepEqual(await call(reader, "images.read", query), image);
});
