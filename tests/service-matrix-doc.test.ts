import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { homeConnectorDirectory } from "@molis-ai/molis-work-service-connectors";
import { openTestHome } from "./fixtures/test-home.js";

/**
 * The service matrix (docs/platform/service-matrix.md, batch 61 item 1) is a projection of the service directory:
 * every service the directory lists has its row, and the row's methods, uses and skill categories match the declarations. A service
 * added or a declaration changed without the matrix makes this fail.
 */
const USE_COLUMNS = ["source_pull", "document_import", "assistant_read", "web_search"] as const;
const METHOD_CODES = { oauth: "O", token: "T", cli: "C", mcp: "M" } as const;

test("ASC-38 ASC-54 BL-917: the service matrix lists every directory service with its declared uses and categories", { timeout: 60_000 }, async t => {
  const fixture = await openTestHome(t);
  const directory = await homeConnectorDirectory(fixture.home);
  const doc = await readFile(new URL("../docs/platform/service-matrix.md", import.meta.url), "utf8");
  const rows = new Map<string, string[]>();
  for (const line of doc.split("\n")) {
    const cells = line.split("|").slice(1, -1).map(cell => cell.trim());
    const id = /^`([a-z0-9-]+)`$/u.exec(cells[1] ?? "")?.[1];
    if (!id) continue;
    assert.equal(cells.length, 11, `${id}: column count`);
    assert.equal(rows.has(id), false, `${id}: duplicate service`);
    rows.set(id, cells);
  }
  assert.deepEqual([...rows.keys()].sort(), directory.map(entry => entry.connector_id).sort(), "one row per directory service, none extra");
  for (const entry of directory) {
    const cells = rows.get(entry.connector_id)!;
    const methods = entry.method_options ?? [];
    assert.deepEqual(cells[2]!.split("、").sort(), methods.map(option => METHOD_CODES[option.kind]).sort(), `${entry.connector_id}: methods`);
    const setup = [];
    if (methods.some(option => option.kind === "mcp" && option.login_ready && option.mcp?.client_registration === "dynamic")) setup.push("MCP 登录");
    if (methods.some(option => option.kind === "token" && option.support === "paste")) setup.push("贴密钥");
    if (methods.some(option => option.kind === "cli" && option.cli)) setup.push("本机 CLI");
    assert.deepEqual(cells[3]!.split("、").filter(Boolean).sort(), setup.sort(), `${entry.connector_id}: setup`);
    const uses = new Set(entry.uses ?? []);
    assert.deepEqual(cells.slice(4, 8), USE_COLUMNS.map(use => uses.has(use) ? "✓" : ""), `${entry.connector_id}: uses`);
    const categories = [...cells[8]!.matchAll(/`([a-z-]+)`/gu)].map(match => match[1]);
    assert.deepEqual(categories, [...(entry.categories ?? [])], `${entry.connector_id}: categories`);
  }
});
